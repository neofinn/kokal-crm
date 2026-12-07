#!/usr/bin/env bash
# Installs Kokal CRM on a fresh Ubuntu/Debian server (e.g. a Hostinger VPS) with HTTPS.
# Run from the repository folder on the server:  sudo bash deploy/install.sh crm.kokallogistics.com
set -euo pipefail

DOMAIN="${1:-crm.kokallogistics.com}"
HERE="$(cd "$(dirname "$0")" && pwd)"

if ! command -v docker >/dev/null 2>&1; then
  echo "Installing Docker…"
  curl -fsSL https://get.docker.com | sh
fi

if [ ! -f "$HERE/.env" ]; then
  PASS="$(openssl rand -base64 18 | tr -d '/+=' | cut -c1-20)"
  SECRET="$(openssl rand -hex 32)"
  cat > "$HERE/.env" <<EOF
DOMAIN=$DOMAIN
PUBLIC_URL=https://$DOMAIN
ADMIN_PASSWORD=$PASS
APP_SECRET=$SECRET
EOF
  chmod 600 "$HERE/.env"
  echo "Created deploy/.env with a new admin password: $PASS"
  echo "(It is stored in deploy/.env. Change it there and re-run 'docker compose up -d' any time.)"
fi

# Open the web ports and the mail port (25) if ufw is active.
if command -v ufw >/dev/null 2>&1 && ufw status | grep -q active; then
  ufw allow 80/tcp && ufw allow 443/tcp && ufw allow 25/tcp   # 25: replies and bounces reach Kokal's reply inbox
fi

IP="$(curl -fsS https://api.ipify.org || true)"
RESOLVED="$(getent hosts "$DOMAIN" | awk '{print $1}' | head -1 || true)"
if [ -n "$IP" ] && [ "$RESOLVED" != "$IP" ]; then
  echo
  echo "WARNING: $DOMAIN resolves to '${RESOLVED:-nothing}', but this server is $IP."
  echo "Add an A record in Hostinger (hPanel → Domains → DNS / Nameservers): name 'crm', value $IP."
  echo "HTTPS starts working a few minutes after the record is live."
  echo
fi

cd "$HERE"
docker compose up -d --build
echo
echo "Kokal CRM is starting at https://$DOMAIN"
echo "Logs: cd $HERE && docker compose logs -f kokal"
