import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

// Minimal .env loader (no dependency): KEY=value lines, # comments.
const envFile = path.resolve(process.cwd(), '.env');
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/i);
    if (m && process.env[m[1]] === undefined) {
      process.env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
    }
  }
}

const dataDir = path.resolve(process.env.DATA_DIR || 'data');
fs.mkdirSync(dataDir, { recursive: true });

// APP_SECRET encrypts stored SMTP/IMAP passwords and signs login cookies.
// If not provided we generate one and persist it next to the database.
function loadSecret() {
  if (process.env.APP_SECRET) return process.env.APP_SECRET;
  const f = path.join(dataDir, '.secret');
  if (!fs.existsSync(f)) fs.writeFileSync(f, crypto.randomBytes(32).toString('hex'), { mode: 0o600 });
  return fs.readFileSync(f, 'utf8').trim();
}

const port = Number(process.env.PORT || 3000);
const adminPassword = process.env.ADMIN_PASSWORD || '';

export const config = {
  port,
  // Without a password the UI is only exposed on localhost.
  host: process.env.HOST || (adminPassword ? '0.0.0.0' : '127.0.0.1'),
  dataDir,
  dbPath: process.env.DB_PATH || path.join(dataDir, 'kokal.sqlite'),
  secret: loadSecret(),
  adminPassword,
  // Public URL used in tracking pixels / click links / unsubscribe links.
  // Must be reachable by recipients' mail clients for open/click tracking to work.
  publicUrl: (process.env.PUBLIC_URL || `http://localhost:${port}`).replace(/\/+$/, ''),
  workers: process.env.DISABLE_WORKERS !== '1',
};
