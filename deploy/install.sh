#!/usr/bin/env bash
# Installs Kokal CRM on a fresh Ubuntu/Debian server (e.g. a Hostinger VPS) with HTTPS.
# Run from the repository folder on the server:
#   sudo bash deploy/install.sh crm.kokallogistics.com you@kokallogistics.com
# The email is the platform admin: the person who sees every company using this Kokal.
set -euo pipefail

DOMAIN="${1:-crm.kokallogistics.com}"
OWNER="${2:-}"
# The shared mail server name: mail.<main domain of the CRM address>, e.g. mail.kokallogistics.com
MAILHOST="mail.${DOMAIN#*.}"
HERE="$(cd "$(dirname "$0")" && pwd)"

if ! command -v docker >/dev/null 2>&1; then
  echo "Installing Docker…"
  curl -fsSL https://get.docker.com | sh
fi

if [ ! -f "$HERE/.env" ]; then
  SECRET="$(openssl rand -hex 32)"
  SERVERIP="$(curl -fsS https://api.ipify.org || true)"
  cat > "$HERE/.env" <<EOF
DOMAIN=$DOMAIN
PUBLIC_URL=https://$DOMAIN
PLATFORM_ADMINS=$OWNER
MAIL_HOST=$MAILHOST
SERVER_IP=$SERVERIP
APP_SECRET=$SECRET
EOF
  chmod 600 "$HERE/.env"
  echo "Created deploy/.env (mail server name $MAILHOST, IP ${SERVERIP:-unknown: set SERVER_IP})."
  echo "Open https://$DOMAIN and create your account with ${OWNER:-your company email}."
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
