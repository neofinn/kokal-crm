#!/usr/bin/env bash
# Copies the CRM's data out of Docker into /var/backups/kokal (keeps 14 days).
# install.sh schedules it nightly; run it by hand any time:  sudo kokal-backup
set -euo pipefail
DIR="${KOKAL_DIR:-$(cd "$(dirname "$0")" && pwd)}"
OUT=/var/backups/kokal
DEST="$OUT/kokal-$(date +%F-%H%M)"
mkdir -p "$DEST"
cd "$DIR"
# A consistent snapshot of every database while the CRM keeps running (SQLite VACUUM INTO).
docker compose exec -T kokal node --disable-warning=ExperimentalWarning - <<'JS'
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
fs.rmSync('/app/data/.snapshot', { recursive: true, force: true });
for (const f of fs.readdirSync('/app/data', { recursive: true }).map(String).filter((f) => f.endsWith('.sqlite'))) {
  const to = path.join('/app/data/.snapshot', f);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  new DatabaseSync(path.join('/app/data', f)).exec(`VACUUM INTO '${to.replace(/'/g, "''")}'`);
}
for (const f of ['.secret', '.setup-code']) if (fs.existsSync(`/app/data/${f}`)) fs.copyFileSync(`/app/data/${f}`, `/app/data/.snapshot/${f}`);
JS
docker compose cp kokal:/app/data/.snapshot/. "$DEST/" </dev/null
docker compose exec -T kokal rm -rf /app/data/.snapshot </dev/null
cp "$DIR/.env" "$DEST/env"
chmod -R go-rwx "$DEST"
find "$OUT" -maxdepth 1 -name 'kokal-*' -mtime +14 -exec rm -rf {} +
# Tell the CRM when the last backup was made (its health report shows it).
if [ -d /var/lib/kokal-update ]; then
  printf '{"at":"%s","size_mb":%s}\n' "$(date -u +%FT%TZ)" "$(du -sm "$DEST" | cut -f1)" > /var/lib/kokal-update/backup.json
fi
echo "Backup saved: $DEST"
echo "Restore: stop the CRM, copy the files back into the kokal-data volume, start it."
