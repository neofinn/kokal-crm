// Mail for other apps on this server (Mailflare, set up by deploy/apps.sh). The CRM keeps port 25 and passes
// mail for those domains on, unchanged, to the app inside Docker. One "domain host:port" per line in the routes
// file, read again whenever it changes.
import fs from 'node:fs';
import SMTPConnection from 'nodemailer/lib/smtp-connection/index.js';

const file = () => process.env.MAIL_ROUTES_FILE || '/app/mail-routes/routes';
let cache = { at: -1, path: '', map: new Map() };

/** domain → { host, port }, from the routes file (empty when there is none). */
export function mailRoutes() {
  const p = file();
  let at;
  try { at = fs.statSync(p).mtimeMs; } catch { return new Map(); }
  if (at === cache.at && p === cache.path) return cache.map;
  const map = new Map();
  for (const line of fs.readFileSync(p, 'utf8').split('\n')) {
    const m = line.trim().match(/^([a-z0-9.-]+\.[a-z0-9-]+)\s+([a-z0-9][a-z0-9._-]*):(\d{1,5})$/i);
    if (m) map.set(m[1].toLowerCase(), { host: m[2], port: Number(m[3]) });
  }
  cache = { at, path: p, map };
  return map;
}

/** Where mail for this address's domain goes instead of the CRM, or null. */
export function routeFor(address) {
  const domain = String(address).split('@')[1]?.toLowerCase();
  return domain ? mailRoutes().get(domain) || null : null;
}

/** Hands one message, as received, to the app. Resolves when it took it; rejects so the sender retries. */
export function passOn(route, from, to, raw, timeout = 30000) {
  return new Promise((resolve, reject) => {
    const c = new SMTPConnection({ host: route.host, port: route.port, secure: false, ignoreTLS: true, name: 'kokal-crm',
      connectionTimeout: timeout, greetingTimeout: timeout, socketTimeout: timeout });
    let done = false;
    const end = (e) => { if (done) return; done = true; try { c.close(); } catch { /* closed */ } e ? reject(e) : resolve(); };
    c.on('error', end);
    c.connect(() => c.send({ from: from || '', to }, raw, (e) => end(e)));
  });
}
