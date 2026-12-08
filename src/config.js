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

// One-time code that lets whoever installed Kokal create the first admin account in the browser.
function loadSetupCode() {
  if (process.env.SETUP_CODE) return process.env.SETUP_CODE.trim();
  const f = path.join(dataDir, '.setup-code');
  if (!fs.existsSync(f)) fs.writeFileSync(f, crypto.randomBytes(5).toString('hex').toUpperCase(), { mode: 0o600 });
  return fs.readFileSync(f, 'utf8').trim();
}
// KOKAL_NO_AUTH=1: one company, no sign-in (local development, tests). Only ever on localhost.
const noAuth = process.env.KOKAL_NO_AUTH === '1';

export const config = {
  port,
  noAuth,
  // Each company normally runs its own Kokal on its own server: one company per install.
  // MULTI_COMPANY=1 lets any company sign up with its own domain (hosted for several companies).
  multiCompany: process.env.MULTI_COMPANY === '1',
  setupCode: loadSetupCode(),
  // Without sign-in the UI is only exposed on localhost.
  host: process.env.HOST || (noAuth ? '127.0.0.1' : '0.0.0.0'),
  dataDir,
  dbPath: process.env.DB_PATH || path.join(dataDir, 'kokal.sqlite'),
  secret: loadSecret(),
  // People who run this Kokal for every company: they see the Platform page (companies, suspend).
  platformAdmins: String(process.env.PLATFORM_ADMINS || '').toLowerCase().split(/[\s,;]+/).filter(Boolean),
  // The shared mail server: its name (A record + reverse DNS) and public IPv4. Every company's
  // sending subdomains point their SPF at this IP and their reply domain's MX at this name.
  mailHost: String(process.env.MAIL_HOST || '').toLowerCase().trim(),
  serverIp: String(process.env.SERVER_IP || '').trim(),
  // Public URL used in tracking pixels / click links / unsubscribe links.
  // Must be reachable by recipients' mail clients for open/click tracking to work.
  publicUrl: (process.env.PUBLIC_URL || `http://localhost:${port}`).replace(/\/+$/, ''),
  workers: process.env.DISABLE_WORKERS !== '1',
};
