#!/usr/bin/env bash
# After replacing the CRM's files with a newer version: back up, rebuild and restart. Data is kept.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
[ "$(id -u)" = 0 ] || { echo "Run it as root: sudo bash $0"; exit 1; }
KOKAL_DIR="$HERE" bash "$HERE/backup.sh" || echo "Backup failed; continuing with the update."
ENV="$HERE/.env"
ok() { printf '  \033[32m✓\033[0m %s\n' "$*"; }
warn() { printf '  \033[33m!\033[0m %s\n' "$*"; }
. "$HERE/ports.sh"
kokal_dns_setup
cd "$HERE"
docker compose up -d --build
echo "Updated. Logs: cd $HERE && docker compose logs -f kokal"
