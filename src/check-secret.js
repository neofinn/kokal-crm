// Does APP_SECRET open the passwords and DKIM keys stored in the databases? The installer runs this
// after every install and update: if deploy/.env was lost and made again with a new APP_SECRET, it
// tries the APP_SECRET of each backup until one opens the data, and puts that one back.
//   node src/check-secret.js   exit 0: it opens them (or nothing is stored yet), 3: it doesn't
// It only reads: every database is opened read-only, so it is safe while the CRM runs.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

const dataDir = path.resolve(process.env.DATA_DIR || 'data');
const secret = process.env.APP_SECRET || (fs.existsSync(path.join(dataDir, '.secret')) ? fs.readFileSync(path.join(dataDir, '.secret'), 'utf8').trim() : '');
const key = crypto.createHash('sha256').update(`kokal:${secret}`).digest();

/** Can this key open one stored value ("v1:iv:tag:data")? */
export function opens(stored, k = key) {
  const [v, iv, tag, data] = String(stored).split(':');
  if (v !== 'v1') return true;
  try {
    const d = crypto.createDecipheriv('aes-256-gcm', k, Buffer.from(iv, 'base64'));
    d.setAuthTag(Buffer.from(tag, 'base64'));
    Buffer.concat([d.update(Buffer.from(data, 'base64')), d.final()]);
    return true;
  } catch { return false; }
}

/** Stored encrypted values, a few from each database. */
export function storedSamples(dir = dataDir) {
  const out = [];
  const files = fs.existsSync(dir) ? fs.readdirSync(dir, { recursive: true }).map(String).filter((f) => f.endsWith('.sqlite') && !f.includes('.snapshot')) : [];
  for (const f of files) {
    let db;
    try {
      db = new DatabaseSync(path.join(dir, f), { readOnly: true });
      for (const [table, col] of [['sending_domains', 'dkim_private'], ['mail_accounts', 'smtp_pass']]) {
        try { for (const r of db.prepare(`SELECT ${col} v FROM ${table} WHERE ${col} LIKE 'v1:%' LIMIT 3`).all()) out.push(r.v); } catch { /* no such table */ }
      }
    } catch { /* not a Kokal database */ } finally { db?.close(); }
  }
  return out;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const samples = storedSamples();
  const ok = samples.every((s) => opens(s));
  console.log(ok ? `APP_SECRET opens the stored data (${samples.length} checked)` : 'APP_SECRET does not open the stored passwords and DKIM keys');
  process.exit(ok ? 0 : 3);
}
