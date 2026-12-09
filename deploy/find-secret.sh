#!/usr/bin/env bash
# Finds the APP_SECRET that opens the DKIM keys and passwords stored in the CRM's data, after deploy/.env
# was lost and made again with a new one. It tries every key the server still has: deploy/.env, the
# data's own .secret, and the env and .secret of every backup in /var/backups/kokal. It never prints a key.
#   sudo bash /opt/kokal-crm/deploy/find-secret.sh          report, and put back a key that opens everything
# Run it with bash <(curl ...) or from a file, not with curl | bash.
set -uo pipefail
main() {
  local DIR="${KOKAL_DIR:-/opt/kokal-crm}" ENV CANDS="" f s n=0 best
  ENV="$DIR/deploy/.env"
  cd "$DIR/deploy" || { echo "No CRM in $DIR"; exit 1; }
  add() { [[ "$2" =~ ^[A-Za-z0-9+/=_-]{8,}$ ]] && CANDS+="$1"$'\t'"$2"$'\n'; }
  add "deploy/.env (now)" "$(grep -E '^APP_SECRET=' "$ENV" | head -1 | cut -d= -f2-)"
  add "data/.secret (now)" "$(docker compose exec -T kokal cat /app/data/.secret </dev/null 2>/dev/null | tr -d '\r\n')"
  for f in $(ls -1dt /var/backups/kokal/kokal-* 2>/dev/null); do
    [ -f "$f/env" ] && add "$(basename "$f") env" "$(grep -E '^APP_SECRET=' "$f/env" | head -1 | cut -d= -f2-)"
    [ -f "$f/.secret" ] && add "$(basename "$f") .secret" "$(tr -d '\r\n' < "$f/.secret")"
  done
  for f in /opt/kokal-crm.old/deploy/.env /root/.env /opt/kokal-crm/.env; do
    [ -f "$f" ] && add "$f" "$(grep -E '^APP_SECRET=' "$f" | head -1 | cut -d= -f2-)"
  done
  echo "Keys found on this server: $(printf '%s' "$CANDS" | grep -c .)"
  best="$(docker compose exec -T -e CANDS="$CANDS" kokal node --disable-warning=ExperimentalWarning --input-type=module - <<'JS'
import fs from 'node:fs'; import path from 'node:path'; import crypto from 'node:crypto'; import { DatabaseSync } from 'node:sqlite';
const opens = (stored, k) => { const [v, iv, tag, data] = String(stored).split(':'); if (v !== 'v1') return true;
  try { const d = crypto.createDecipheriv('aes-256-gcm', k, Buffer.from(iv, 'base64')); d.setAuthTag(Buffer.from(tag, 'base64'));
    Buffer.concat([d.update(Buffer.from(data, 'base64')), d.final()]); return true; } catch { return false; } };
const rows = [];
for (const f of fs.readdirSync('/app/data', { recursive: true }).map(String).filter((f) => f.endsWith('.sqlite') && !f.includes('.snapshot'))) {
  let db; try { db = new DatabaseSync(path.join('/app/data', f), { readOnly: true });
    try { for (const r of db.prepare("SELECT domain n, dkim_private v FROM sending_domains WHERE dkim_private LIKE 'v1:%'").all()) rows.push({ what: `DKIM ${r.n}`, v: r.v }); } catch {}
    try { for (const r of db.prepare("SELECT from_email n, smtp_pass v FROM mail_accounts WHERE smtp_pass LIKE 'v1:%'").all()) rows.push({ what: `password ${r.n}`, v: r.v }); } catch {}
  } catch {} finally { db?.close(); } }
const cands = process.env.CANDS.split('\n').filter(Boolean).map((l) => l.split('\t'));
let best = null;
for (const [label, s] of cands) {
  const k = crypto.createHash('sha256').update(`kokal:${s}`).digest();
  const ok = rows.filter((r) => opens(r.v, k));
  console.error(`  ${label}: opens ${ok.length} of ${rows.length}`);
  if (rows.length && ok.length === rows.length && !best) best = s;
}
const now = crypto.createHash('sha256').update(`kokal:${cands[0]?.[1]}`).digest();
const opensAny = (r) => cands.some(([, s]) => opens(r.v, crypto.createHash('sha256').update(`kokal:${s}`).digest()));
for (const r of rows) console.error(`  ${r.what}: ${opens(r.v, now) ? 'opens now' : opensAny(r) ? 'opens with an older key' : 'no key opens it'}`);
if (best) process.stdout.write(best);
JS
)"
  if [ -z "$best" ]; then
    echo "No key opens everything. Send this output to whoever looks after the CRM."; exit 3
  fi
  if [ "$best" = "$(grep -E '^APP_SECRET=' "$ENV" | head -1 | cut -d= -f2-)" ]; then
    echo "deploy/.env already has the right key."; exit 0
  fi
  cp -p "$ENV" "$ENV.before-find-secret"
  sed -i "s#^APP_SECRET=.*#APP_SECRET=$best#" "$ENV"
  docker compose up -d >/dev/null 2>&1
  echo "Put back the key that opens everything (the old .env is in deploy/.env.before-find-secret). Emails start again within 10 minutes."
}
main "$@"
