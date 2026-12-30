#!/usr/bin/env bash
# Other apps on the CRM's server, each in its own folder and Compose project with its own share of the server,
# behind the CRM's Caddy (HTTPS) and never on a port of their own.
#
#   sudo bash deploy/apps.sh install mailflare mail.example.com [mail domain]
#   sudo bash deploy/apps.sh install openclaw  claw.example.com
#
# mailflare  Email, calendar and drive (github.com/coworkinc/mailflare). The CRM keeps port 25: mail for the
#            mail domain (default: the address without its first label) is passed on to Mailflare through
#            /etc/kokal/mail/routes. Mailflare sends through an SMTP relay you add in its Admin, never port 25.
# openclaw   An AI assistant you talk to on Telegram, WhatsApp and more (github.com/openclaw/openclaw).
#
# Safe to run again: secrets already made are kept. Remove an app in Settings → Health checks → Delete.
set -uo pipefail
APPS="${KOKAL_APPS_DIR:-/opt/kokal-apps}"
SITES="${KOKAL_CADDY_SITES:-/etc/kokal/caddy-sites}"
ROUTES="${KOKAL_MAIL_ROUTES:-/etc/kokal/mail/routes}"
CRM="${KOKAL_DIR:-/opt/kokal-crm}/deploy"
DOCKER="${KOKAL_DOCKER:-docker}"

die() { echo "$*"; exit 1; }
domain_ok() { [[ "$1" =~ ^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$ ]] && [ ${#1} -le 200 ]; }
secret() { head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n'; }
keep() { [ -f "$2" ] && sed -n "s/^$1=//p" "$2" | head -1; }   # a value already in an .env file

CMD="${1:-}"; APP="${2:-}"; HOST="$(printf '%s' "${3:-}" | tr 'A-Z' 'a-z')"; MAILDOM="$(printf '%s' "${4:-}" | tr 'A-Z' 'a-z')"
[ "$CMD" = install ] || die "Usage: apps.sh install mailflare|openclaw <address> [mail domain]"
[[ "$APP" =~ ^(mailflare|openclaw)$ ]] || die "Apps: mailflare or openclaw."
domain_ok "$HOST" || die "Give the app's address, e.g. mail.example.com."
CRM_DOMAIN="$(sed -n 's/^DOMAIN=//p' "$CRM/.env" 2>/dev/null | head -1)"
[ "$HOST" != "$CRM_DOMAIN" ] || die "$HOST is the CRM's own address. Pick another, e.g. mail.${HOST#*.}."
for f in "$SITES"/*.caddy; do
  [ -f "$f" ] && [ "$(basename "$f")" != "$APP.caddy" ] && grep -qE "^(https://)?$HOST[ ,{]" "$f" && die "$HOST is already a website on this server ($(basename "$f"))."
done

D="$APPS/$APP"
mkdir -p "$D" "$SITES" && chmod 755 "$APPS"
case "$APP" in
  mailflare)
    [ -n "$MAILDOM" ] || MAILDOM="${HOST#*.}"
    domain_ok "$MAILDOM" || die "Give the mail domain, e.g. example.com."
    BK="$(keep BACKUP_RECOVERY_SECRET "$D/.env")"; BK="${BK:-$(secret)}"
    MORE="$(grep -E '^(SMTP_URL|AI_BASE_URL|AI_API_KEY|AI_MODEL|RESEND_API_KEY)=' "$D/.env" 2>/dev/null)"   # what you added, kept
    umask 077
    cat > "$D/.env" <<EOF
# Mailflare's settings (written by Kokal's deploy/apps.sh). Add sending (an SMTP relay) in Mailflare's Admin, or as SMTP_URL here.
APP_URL=https://$HOST
TRUST_PROXY=1
# Mail reaches the CRM on port 25 and is passed on here; Mailflare listens only inside Docker.
SMTP_INBOUND_PORT=2525
MAIL_HOSTNAME=$HOST
BACKUP_RECOVERY_SECRET=$BK
$MORE
EOF
    umask 022
    cat > "$D/docker-compose.yml" <<'EOF'
# Mailflare on a Kokal server: its own share, reached only through the CRM's Caddy (web) and the CRM (mail).
name: mailflare
services:
  mailflare:
    image: ${MAILFLARE_IMAGE:-ghcr.io/coworkinc/mailflare:latest}
    restart: unless-stopped
    env_file: .env
    volumes:
      - mailflare-data:/data
    cpus: ${MAILFLARE_CPUS:-1}
    mem_limit: ${MAILFLARE_MEMORY:-768m}
    memswap_limit: ${MAILFLARE_MEMORY:-768m}
    networks:
      web:
        aliases: [kokal-mailflare]
volumes:
  mailflare-data:
networks:
  web:
    name: kokal-web
    external: true
EOF
    UP="kokal-mailflare:3000" ;;
  openclaw)
    TOKEN="$(keep OPENCLAW_GATEWAY_TOKEN "$D/.env")"; TOKEN="${TOKEN:-$(secret)}"
    umask 077
    { echo "# OpenClaw's settings (written by Kokal's deploy/apps.sh). The token signs you in to its dashboard."
      echo "OPENCLAW_GATEWAY_TOKEN=$TOKEN"
      grep -vE '^(#|OPENCLAW_GATEWAY_TOKEN=|$)' "$D/.env" 2>/dev/null || true; } > "$D/.env.new" && mv "$D/.env.new" "$D/.env"
    umask 022
    mkdir -p "$D/state/workspace" "$D/auth"
    [ -f "$D/state/openclaw.json" ] || printf '{\n  "gateway": { "publicOrigin": "https://%s" }\n}\n' "$HOST" > "$D/state/openclaw.json"
    chown -R 1000:1000 "$D/state" "$D/auth" 2>/dev/null; chmod 700 "$D/state" "$D/auth"
    cat > "$D/docker-compose.yml" <<'EOF'
# OpenClaw on a Kokal server: its own share, reached only through the CRM's Caddy. No ports of its own.
# First time: docker compose run --rm openclaw-cli onboard   (asks for your AI provider's key)
name: openclaw
x-env: &env
  HOME: /home/node
  OPENCLAW_HOME: /home/node
  OPENCLAW_STATE_DIR: /home/node/.openclaw
  OPENCLAW_CONFIG_PATH: /home/node/.openclaw/openclaw.json
  OPENCLAW_WORKSPACE_DIR: /home/node/.openclaw/workspace
  OPENCLAW_GATEWAY_PORT: "18789"
  OPENCLAW_GATEWAY_TOKEN: ${OPENCLAW_GATEWAY_TOKEN}
  TZ: ${OPENCLAW_TZ:-UTC}
x-vol: &vol
  - ./state:/home/node/.openclaw
  - ./auth:/home/node/.config/openclaw
services:
  openclaw-gateway:
    image: ${OPENCLAW_IMAGE:-ghcr.io/openclaw/openclaw:latest}
    restart: unless-stopped
    init: true
    env_file: .env
    environment: *env
    volumes: *vol
    command: ["node", "dist/index.js", "gateway", "--bind", "lan", "--port", "18789"]
    cap_drop: [NET_RAW, NET_ADMIN]
    security_opt: ["no-new-privileges:true"]
    cpus: ${OPENCLAW_CPUS:-1}
    mem_limit: ${OPENCLAW_MEMORY:-1g}
    memswap_limit: ${OPENCLAW_MEMORY:-1g}
    networks:
      web:
        aliases: [kokal-openclaw]
  openclaw-cli:
    image: ${OPENCLAW_IMAGE:-ghcr.io/openclaw/openclaw:latest}
    profiles: [cli]
    network_mode: "service:openclaw-gateway"
    pid: "service:openclaw-gateway"
    env_file: .env
    environment: *env
    volumes: *vol
    cap_drop: [NET_RAW, NET_ADMIN]
    security_opt: ["no-new-privileges:true"]
    stdin_open: true
    tty: true
    entrypoint: ["node", "dist/index.js"]
    depends_on: [openclaw-gateway]
networks:
  web:
    name: kokal-web
    external: true
EOF
    UP="kokal-openclaw:18789" ;;
esac

# Start it, then its website. The network is the CRM's (its Caddy joins it); made here if the CRM's is older.
"$DOCKER" network inspect kokal-web >/dev/null 2>&1 || "$DOCKER" network create kokal-web >/dev/null || die "Docker's kokal-web network couldn't be made."
( cd "$D" && "$DOCKER" compose pull -q && "$DOCKER" compose up -d ) || die "$APP didn't start. Look at: cd $D && docker compose logs --tail 80"
echo "$APP is running ($D)."

SITE="$SITES/$APP.caddy"; OLD="$(cat "$SITE" 2>/dev/null)"
printf '# %s (written by Kokal'"'"'s deploy/apps.sh)\n%s {\n\treverse_proxy %s\n}\n' "$APP" "$HOST" "$UP" > "$SITE"
if ( cd "$CRM" && "$DOCKER" compose exec -T caddy caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null 2>&1 ); then
  ( cd "$CRM" && "$DOCKER" compose exec -T caddy caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null 2>&1 ) \
    && echo "Website https://$HOST added: Caddy gets its certificate in a minute once $HOST points at this server."
else
  if [ -n "$OLD" ]; then printf '%s\n' "$OLD" > "$SITE"; else rm -f "$SITE"; fi
  die "Caddy's settings didn't load with the new website, so it was taken out again. Look at: cd $CRM && docker compose exec caddy caddy validate --config /etc/caddy/Caddyfile"
fi

if [ "$APP" = mailflare ]; then
  mkdir -p "$(dirname "$ROUTES")"; touch "$ROUTES"
  grep -vE "^$MAILDOM[[:space:]]" "$ROUTES" > "$ROUTES.new"; echo "$MAILDOM kokal-mailflare:2525" >> "$ROUTES.new"
  mv "$ROUTES.new" "$ROUTES" && chmod 644 "$ROUTES"
  echo "Mail for @$MAILDOM reaching this server on port 25 now goes to Mailflare."
  echo
  echo "Next:"
  echo "  1. DNS: A record $HOST -> this server; MX record $MAILDOM -> $CRM_DOMAIN (priority 10)."
  echo "     Moving the MX moves @$MAILDOM mail off its current mailboxes: do it once Mailflare is set up."
  echo "  2. Open https://$HOST/setup, make the admin account and add $MAILDOM."
  echo "  3. In Mailflare's Admin, add sending: an SMTP relay (e.g. your SMTPProvider login). It never uses port 25."
else
  echo
  echo "Next:"
  echo "  1. DNS: A record $HOST -> this server."
  echo "  2. On the server: cd $D && sudo docker compose run --rm openclaw-cli onboard"
  echo "     It asks for your AI provider's key (e.g. Anthropic) and the chat apps to connect (Telegram, WhatsApp...)."
  echo "  3. Open https://$HOST and sign in with the token: sudo grep OPENCLAW_GATEWAY_TOKEN $D/.env"
fi
