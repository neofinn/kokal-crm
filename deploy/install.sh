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
MAIN="${DOMAIN#*.}"                       # crm.kokallogistics.com -> kokallogistics.com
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
  if docker compose exec -T kokal wget -qO- http://127.0.0.1:3000/api/brand >/dev/null 2>&1; then READY=1; break; fi
  sleep 2
done
[ "${READY:-}" = 1 ] && ok "The CRM is running" || warn "It is still starting. Check: cd $HERE && docker compose logs kokal"

# ---- 9. Nightly backup at 02:30 (keeps 14 days in /var/backups/kokal)
printf '#!/bin/sh\nKOKAL_DIR="%s" exec bash "%s/backup.sh" "$@"\n' "$HERE" "$HERE" > /usr/local/bin/kokal-backup
chmod 755 /usr/local/bin/kokal-backup
echo "30 2 * * * root /usr/local/bin/kokal-backup >/var/log/kokal-backup.log 2>&1" > /etc/cron.d/kokal-backup
ok "Nightly backups to /var/backups/kokal"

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

  Update to the latest version:      curl -fsSL https://raw.githubusercontent.com/neofinn/kokal-crm/main/get.sh | sudo bash
  Logs:                              cd $HERE && docker compose logs -f kokal
EOF
