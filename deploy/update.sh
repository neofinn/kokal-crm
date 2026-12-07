#!/usr/bin/env bash
# After replacing the CRM's files with a newer version: back up, rebuild and restart. Data is kept.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
[ "$(id -u)" = 0 ] || { echo "Run it as root: sudo bash $0"; exit 1; }
KOKAL_DIR="$HERE" bash "$HERE/backup.sh" || echo "Backup failed; continuing with the update."
cd "$HERE"
docker compose up -d --build
echo "Updated. Logs: cd $HERE && docker compose logs -f kokal"
