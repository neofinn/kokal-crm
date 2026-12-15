#!/usr/bin/env bash
# Copies the CRM's data out of Docker into /var/backups/kokal (keeps 14 days).
# install.sh schedules it nightly; run it by hand any time:  sudo kokal-backup
set -euo pipefail
DIR="${KOKAL_DIR:-$(cd "$(dirname "$0")" && pwd)}"
OUT="${KOKAL_BACKUP_DIR:-/var/backups/kokal}"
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
# A copy on the standby server (set up with deploy/offsite.sh): the last 14 days, over SSH, to a folder only.
OFFSITE=""; OFFSITE_AT=""
CONF="${KOKAL_OFFSITE_CONF:-/etc/kokal/offsite}"
if [ -f "$CONF" ]; then
  # shellcheck disable=SC1090
  . "$CONF"
  NAME="$(grep -E '^DOMAIN=' "$DIR/.env" 2>/dev/null | head -1 | cut -d= -f2-)"; NAME="${NAME:-kokal}"
  if rsync -a --delete --timeout=120 -e "ssh -i ${OFFSITE_KEY:-/root/.ssh/kokal_offsite} -p ${OFFSITE_PORT:-22} -o BatchMode=yes -o StrictHostKeyChecking=accept-new -o ConnectTimeout=20" \
      "$OUT/" "${OFFSITE_USER:-kokal-backup}@$OFFSITE_HOST:$NAME/" </dev/null; then
    OFFSITE=ok; OFFSITE_AT="$(date -u +%FT%TZ)"; echo "Copied to the standby server $OFFSITE_HOST"
  else
    OFFSITE=failed; echo "Couldn't copy to the standby server $OFFSITE_HOST. Test it: sudo bash $DIR/offsite.sh test" >&2
  fi
fi
# Tell the CRM when the last backup was made (its health report shows it).
ST_DIR="${KOKAL_UPDATE_DIR:-/var/lib/kokal-update}"
if [ -d "$ST_DIR" ]; then
  PREV_AT="$(sed -n 's/.*"offsite_at":"\([^"]*\)".*/\1/p' "$ST_DIR/backup.json" 2>/dev/null || true)"
  [ "$OFFSITE" = ok ] || OFFSITE_AT="$PREV_AT"
  printf '{"at":"%s","size_mb":%s,"offsite":"%s","offsite_host":"%s","offsite_at":"%s"}\n' "$(date -u +%FT%TZ)" "$(du -sm "$DEST" | cut -f1)" \
    "${OFFSITE:-off}" "${OFFSITE_HOST:-}" "$OFFSITE_AT" > "$ST_DIR/backup.json"
fi
echo "Backup saved: $DEST"
echo "Restore: stop the CRM, copy the files back into the kokal-data volume, start it."
