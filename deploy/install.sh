#!/usr/bin/env bash
# Sets up this CRM on a fresh Ubuntu / Debian VPS, by itself:
#   Docker, firewall, HTTPS (Caddy), the mail ports, secrets, nightly backups, and a one-time
#   setup code for the first admin. Run it from the unpacked folder:
#
#     sudo bash install.sh                       (asks for the address)
#     sudo bash install.sh crm.yourcompany.com   (no questions)
#
# Running it again is safe: it keeps deploy/.env (your secrets) and just updates and restarts.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
ENV="$HERE/.env"
say() { printf '\n\033[1m%s\033[0m\n' "$*"; }
ok() { printf '  \033[32m✓\033[0m %s\n' "$*"; }
warn() { printf '  \033[33m!\033[0m %s\n' "$*"; }

[ "$(id -u)" = 0 ] || { echo "Run it as root: sudo bash $0 $*"; exit 1; }
command -v apt-get >/dev/null || { echo "This installer is for Ubuntu or Debian."; exit 1; }

# ---- 1. The address people open the CRM at
existing() { [ -f "$ENV" ] && grep -E "^$1=" "$ENV" | head -1 | cut -d= -f2- || true; }
DOMAIN="${1:-$(existing DOMAIN)}"
if [ -z "$DOMAIN" ]; then
  # Ask on the terminal: when run as "curl ... | bash", standard input is the script itself.
  if [ -r /dev/tty ]; then read -rp "Address for the CRM (e.g. crm.yourcompany.com): " DOMAIN </dev/tty
  else echo "Give the address, e.g.:  sudo bash install.sh crm.yourcompany.com"; exit 1; fi
fi
DOMAIN="$(echo "$DOMAIN" | tr 'A-Z' 'a-z' | sed -E 's#^https?://##; s#/.*##')"
[[ "$DOMAIN" =~ ^([a-z0-9-]+\.)+[a-z]{2,}$ ]] || { echo "\"$DOMAIN\" is not a domain name."; exit 1; }
MAIN="${DOMAIN#*.}"                       # crm.yourcompany.com -> yourcompany.com
MAILHOST="$(existing MAIL_HOST)"; MAILHOST="${MAILHOST:-mail.$MAIN}"

say "Installing the CRM at https://$DOMAIN"

# ---- 2. Basics and Docker
apt-get update -qq
apt-get install -y -qq curl ca-certificates openssl dnsutils >/dev/null
if ! command -v docker >/dev/null 2>&1; then
  echo "  Installing Docker…"
  curl -fsSL https://get.docker.com | sh >/dev/null
fi
ok "Docker $(docker --version | awk '{print $3}' | tr -d ,)"

# ---- 3. This server's public IP
IP="$(existing SERVER_IP)"
[ -n "$IP" ] || IP="$(curl -4 -fsS --max-time 8 https://api.ipify.org || curl -4 -fsS --max-time 8 https://ifconfig.me || true)"
[[ "$IP" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]] || { warn "Couldn't find the public IP. Set SERVER_IP in $ENV later."; IP=""; }
[ -n "$IP" ] && ok "Server IP $IP"

# ---- 4. Firewall: SSH, web, mail (25 receives replies and bounces)
if command -v ufw >/dev/null 2>&1; then
  ufw allow 22/tcp >/dev/null; ufw allow 80/tcp >/dev/null; ufw allow 443/tcp >/dev/null; ufw allow 25/tcp >/dev/null
  ok "Firewall allows 22, 80, 443 and 25"
fi

# ---- 5. Can this server send email? (outgoing port 25)
if timeout 8 bash -c '</dev/tcp/gmail-smtp-in.l.google.com/25' 2>/dev/null; then
  ok "Outgoing port 25 is open: the CRM can deliver email itself"
else
  warn "Outgoing port 25 looks blocked. The CRM can't send email until your host opens it (VPS plans usually allow it; shared hosting doesn't)."
fi

# ---- 6. Secrets and settings (created once, kept on re-runs)
# KOKAL_SETUP_CODE: a setup code chosen in advance, for installs nobody watches (6–32 letters and digits).
SETUP="$(openssl rand -hex 5 | tr 'a-f' 'A-F')"
[[ "${KOKAL_SETUP_CODE:-}" =~ ^[A-Za-z0-9]{6,32}$ ]] && SETUP="$(echo "$KOKAL_SETUP_CODE" | tr 'a-z' 'A-Z')"
if [ ! -f "$ENV" ]; then
  cat > "$ENV" <<EOF
# Created by install.sh on $(date -u +%F). Keep this file private and backed up.
DOMAIN=$DOMAIN
PUBLIC_URL=https://$DOMAIN
APP_SECRET=$(openssl rand -hex 32)
SETUP_CODE=$SETUP
SERVER_IP=$IP
MAIL_HOST=$MAILHOST
EOF
  chmod 600 "$ENV"
  ok "Created deploy/.env with new secrets"
else
  sed -i -E "s#^DOMAIN=.*#DOMAIN=$DOMAIN#; s#^PUBLIC_URL=.*#PUBLIC_URL=https://$DOMAIN#" "$ENV"
  grep -q '^SERVER_IP=' "$ENV" || echo "SERVER_IP=$IP" >> "$ENV"
  grep -q '^MAIL_HOST=' "$ENV" || echo "MAIL_HOST=$MAILHOST" >> "$ENV"
  grep -q '^SETUP_CODE=' "$ENV" || echo "SETUP_CODE=$SETUP" >> "$ENV"
  ok "Kept the existing deploy/.env"
fi
# The branch updates follow (get.sh passes it on).
if [[ "${KOKAL_REF:-}" =~ ^[A-Za-z0-9._/-]+$ ]]; then
  sed -i '/^KOKAL_REF=/d' "$ENV"
  echo "KOKAL_REF=$KOKAL_REF" >> "$ENV"
fi

# ---- 6b. Port 53: the CRM's own DNS server for your sending subdomains (see ports.sh)
. "$HERE/ports.sh"
kokal_dns_setup

# ---- 7. DNS for the CRM address (HTTPS needs it)
RESOLVED="$(dig +short A "$DOMAIN" @1.1.1.1 | tail -1 || true)"
if [ -n "$IP" ] && [ "$RESOLVED" = "$IP" ]; then
  ok "$DOMAIN points to this server"
else
  warn "$DOMAIN points to '${RESOLVED:-nothing}', not ${IP:-this server}."
  echo "     Add these at your DNS host for $MAIN, then HTTPS starts by itself within minutes:"
  echo "       A   ${DOMAIN%%.$MAIN}   ${IP:-<server IP>}"
  echo "       A   ${MAILHOST%%.$MAIN}  ${IP:-<server IP>}"
fi

# ---- 8. Start (build, then run in the background; restarts on reboot)
say "Starting…"
cd "$HERE"
docker compose up -d --build
for _ in $(seq 1 60); do
  if docker compose exec -T kokal wget -qO- http://127.0.0.1:3000/api/brand </dev/null >/dev/null 2>&1; then READY=1; break; fi
  sleep 2
done
[ "${READY:-}" = 1 ] && ok "The CRM is running" || warn "It is still starting. Check: cd $HERE && docker compose logs kokal"

# ---- 8b. APP_SECRET must open the passwords and DKIM keys stored in the data. If deploy/.env was lost
# and made again, its new APP_SECRET can't: put back the one from the newest backup that can.
if [ "${READY:-}" = 1 ]; then
  RC=0; docker compose exec -T kokal node src/check-secret.js </dev/null >/dev/null 2>&1 || RC=$?
  if [ "$RC" = 3 ]; then
    FIXED=""
    for f in $(ls -1t /var/backups/kokal/kokal-*/env 2>/dev/null); do
      S="$(grep -E '^APP_SECRET=' "$f" | head -1 | cut -d= -f2-)"
      [[ "$S" =~ ^[A-Za-z0-9]+$ ]] || continue
      if docker compose exec -T -e APP_SECRET="$S" kokal node src/check-secret.js </dev/null >/dev/null 2>&1; then
        sed -i "s#^APP_SECRET=.*#APP_SECRET=$S#" "$ENV"; FIXED="$f"; break
      fi
    done
    if [ -n "$FIXED" ]; then
      docker compose up -d >/dev/null 2>&1
      ok "Put back APP_SECRET from the backup in $(dirname "$FIXED"): stored passwords and DKIM keys open again"
    else
      warn "APP_SECRET in deploy/.env doesn't open the stored passwords and DKIM keys, and no backup has one that does."
    fi
  fi
fi

# ---- 9. Nightly backup at 02:30 (keeps 14 days in /var/backups/kokal)
printf '#!/bin/sh\nKOKAL_DIR="%s" exec bash "%s/backup.sh" "$@"\n' "$HERE" "$HERE" > /usr/local/bin/kokal-backup
chmod 755 /usr/local/bin/kokal-backup
echo "30 2 * * * root /usr/local/bin/kokal-backup >/var/log/kokal-backup.log 2>&1" > /etc/cron.d/kokal-backup
ok "Nightly backups to /var/backups/kokal"

# ---- 10. Updates: every night, and "Update now" in the CRM (see updater.sh). A backup is taken first.
mkdir -p /var/lib/kokal-update /usr/local/lib/kokal
install -m 755 "$HERE/updater.sh" /usr/local/lib/kokal/updater.sh
cat > /etc/systemd/system/kokal-update.service <<UNIT
[Unit]
Description=Update Kokal CRM
After=network-online.target docker.service

[Service]
Type=oneshot
Environment=KOKAL_DIR=$(dirname "$HERE")
ExecStart=/usr/local/lib/kokal/updater.sh
UNIT
cat > /etc/systemd/system/kokal-update.path <<'UNIT'
[Unit]
Description=Update Kokal CRM when an admin asks for it in the CRM

[Path]
PathExists=/var/lib/kokal-update/request
Unit=kokal-update.service

[Install]
WantedBy=multi-user.target
UNIT
cat > /etc/systemd/system/kokal-update.timer <<'UNIT'
[Unit]
Description=Update Kokal CRM every night

[Timer]
OnCalendar=*-*-* 03:30
RandomizedDelaySec=30m
Persistent=true

[Install]
WantedBy=timers.target
UNIT
systemctl daemon-reload
systemctl enable --now kokal-update.path kokal-update.timer >/dev/null 2>&1 || warn "Couldn't switch on automatic updates (systemd)."
KOKAL_DIR="$(dirname "$HERE")" /usr/local/lib/kokal/updater.sh check >/dev/null 2>&1 || true
ok "Updates every night at 03:30, or from the CRM: Settings, Updates"

# ---- 10b. Server commands: a fixed list the CRM's technician or an admin may run (see commands.sh), never a shell
install -m 755 "$HERE/commands.sh" /usr/local/lib/kokal/commands.sh
cat > /etc/systemd/system/kokal-command.service <<UNIT
[Unit]
Description=Run a server command the Kokal CRM asked for (a fixed list)
After=docker.service

[Service]
Type=oneshot
Environment=KOKAL_DIR=$(dirname "$HERE")
ExecStart=/usr/local/lib/kokal/commands.sh
UNIT
cat > /etc/systemd/system/kokal-command.path <<'UNIT'
[Unit]
Description=Run server commands the Kokal CRM asks for

[Path]
PathExists=/var/lib/kokal-update/command
Unit=kokal-command.service

[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable --now kokal-command.path >/dev/null 2>&1 && ok "Server commands from the CRM (Settings, Health checks): a fixed list, never a shell" || warn "Couldn't switch on server commands (systemd)."

# ---- 10c. The AI technician's terminal (see exec.sh): runs as root what the CRM's AI technician asks, after an
# admin's approval where needed. Never: the company's data, backups, Docker volumes, the firewall, other ports,
# deploy/.env. Switch it off for good with: touch /etc/kokal/no-ai-terminal
install -m 755 "$HERE/exec.sh" /usr/local/lib/kokal/exec.sh
mkdir -p /var/lib/kokal-update/exec && chmod 755 /var/lib/kokal-update/exec
cat > /etc/systemd/system/kokal-exec.service <<UNIT
[Unit]
Description=Run a command the Kokal CRM's AI technician asked for
After=docker.service

[Service]
Type=oneshot
Environment=KOKAL_DIR=$(dirname "$HERE")
ExecStart=/usr/local/lib/kokal/exec.sh
UNIT
cat > /etc/systemd/system/kokal-exec.path <<'UNIT'
[Unit]
Description=Run commands the Kokal CRM's AI technician asks for

[Path]
PathExistsGlob=/var/lib/kokal-update/exec/*.cmd
Unit=kokal-exec.service

[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable --now kokal-exec.path >/dev/null 2>&1 && ok "AI technician's terminal (Settings, Health checks): off until an admin turns it on" || warn "Couldn't switch on the AI technician's terminal (systemd)."

# ---- 11. Watchdog: every 5 minutes, keeps the CRM running and tells its technician what it saw (see watchdog.sh)
install -m 755 "$HERE/watchdog.sh" /usr/local/lib/kokal/watchdog.sh
cat > /etc/systemd/system/kokal-watchdog.service <<UNIT
[Unit]
Description=Kokal CRM watchdog
After=network-online.target docker.service

[Service]
Type=oneshot
Environment=KOKAL_DIR=$(dirname "$HERE")
ExecStart=/usr/local/lib/kokal/watchdog.sh
UNIT
cat > /etc/systemd/system/kokal-watchdog.timer <<'UNIT'
[Unit]
Description=Check Kokal CRM every 5 minutes

[Timer]
OnBootSec=3min
OnUnitActiveSec=5min

[Install]
WantedBy=timers.target
UNIT
systemctl daemon-reload
systemctl enable --now kokal-watchdog.timer >/dev/null 2>&1 && ok "Watchdog every 5 minutes: restarts the CRM if it stops, frees disk, takes missed backups" || warn "Couldn't switch on the watchdog (systemd)."

CODE="$(existing SETUP_CODE)"
say "Done. Next:"
cat <<EOF
  1. Open https://$DOMAIN
  2. Enter the setup code   $CODE
     with your company name, domain, logo and colour. You become the first admin.
  3. Open Email setup: it lists the DNS records to add once, including these two for the mail server:
       A    ${MAILHOST%%.$MAIN}   ${IP:-<server IP>}
       PTR  ${IP:-<server IP>} → $MAILHOST   (in your VPS panel: Reverse DNS)
     With the CRM's DNS server, the rest is one NS record per sending subdomain; the CRM serves the others.
  Colleagues sign up at https://$DOMAIN/#/signup with their @$MAIN email; you approve them under Users.

  Updates:                           by itself every night, or in the CRM: Settings, Updates, Update now
  Logs:                              cd $HERE && docker compose logs -f kokal
EOF
