#!/usr/bin/env bash
# Brings the CRM up on this (standby) server from the newest backup copy the main server sent here.
# Use it when the main server is gone or switched off. Run as root:
#   sudo bash restore.sh                 the newest copy in /srv/kokal-standby/copies
#   sudo bash restore.sh <backup folder> a given one (a kokal-YYYY-MM-DD-HHMM folder)
# It refuses while the main server still answers, because two CRMs would send the same emails twice.
# Afterwards point crm.<domain> and mail.<domain> at this server's IP, and set its reverse DNS.
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "Run it as root: sudo bash $0"; exit 1; }
COPIES="${KOKAL_STANDBY_DIR:-/srv/kokal-standby}/copies"
DIR="${KOKAL_DIR:-/opt/kokal-crm}"
SRC="${1:-$(ls -1d "$COPIES"/*/kokal-* 2>/dev/null | sort -t- -k2 | tail -1)}"
[ -n "$SRC" ] && [ -f "$SRC/env" ] || { echo "No backup copy found in $COPIES. Is this the standby server, and did the main server send one (offsite.sh test)?"; exit 1; }
DOMAIN="$(grep -E '^DOMAIN=' "$SRC/env" | head -1 | cut -d= -f2-)"
echo "Backup: $SRC (CRM at $DOMAIN)"

# Two CRMs must never run at once.
if [ "${KOKAL_FORCE:-}" != 1 ] && curl -fsS -m 10 -o /dev/null "https://$DOMAIN/api/brand" 2>/dev/null; then
  HERE_IP="$(curl -4 -fsS -m 10 https://api.ipify.org 2>/dev/null || true)"
  THERE_IP="$(getent ahostsv4 "$DOMAIN" | awk 'NR==1 {print $1}')"
  if [ "$HERE_IP" != "$THERE_IP" ]; then
    echo "The CRM at $DOMAIN ($THERE_IP) still answers. Switch the main server off first: two CRMs would send the same emails twice."
    echo "If it really is gone, run again with KOKAL_FORCE=1."
    exit 1
  fi
fi

# The code, with the main server's settings (APP_SECRET must stay the same, or stored passwords won't open).
if [ ! -f "$DIR/deploy/install.sh" ]; then
  REF="$(grep -E '^KOKAL_REF=' "$SRC/env" | head -1 | cut -d= -f2- || true)"
  curl -fsSL "https://raw.githubusercontent.com/neofinn/kokal-crm/${REF:-main}/get.sh" | KOKAL_REF="${REF:-main}" KOKAL_DOWNLOAD_ONLY=1 KOKAL_DIR="$DIR" bash
fi
install -m 600 "$SRC/env" "$DIR/deploy/.env"
bash "$DIR/deploy/install.sh" "$DOMAIN"

# The data: stop the app, put the backup's databases in place of the new empty ones, start it.
cd "$DIR/deploy"
docker compose stop kokal
docker compose run --rm --no-deps -T --entrypoint sh kokal -c 'find /app/data -name "*.sqlite" -o -name "*.sqlite-wal" -o -name "*.sqlite-shm" | xargs -r rm -f' </dev/null
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
cp -a "$SRC/." "$TMP/"; rm -f "$TMP/env"
docker compose cp "$TMP/." kokal:/app/data/ </dev/null
docker compose start kokal
echo
echo "The CRM runs here now, with the data from $(basename "$SRC")."
echo "Next: point crm and mail of your domain at this server's IP ($(curl -4 -fsS -m 10 https://api.ipify.org 2>/dev/null || echo 'its IP')),"
echo "and ask the provider to set its reverse DNS to the mail host shown in Email setup."
