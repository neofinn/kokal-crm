import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import { all, get, run, getSettings } from '../db.js';
import { encrypt } from '../crypto.js';
import { config } from '../config.js';
import { buildRecords, serverRecords, recordStatus, healthScore, normaliseDomain, isValidDomain } from './plan.js';

/** Generate a 2048-bit RSA DKIM key pair. Public key is base64 SPKI (what goes in DNS). */
export function generateDkim() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'der' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  return { publicKey: publicKey.toString('base64'), privateKey };
}

export function trackingTarget() {
  try { return new URL(config.publicUrl).hostname; } catch { return null; }
}

export function createDomain({ domain, provider = 'custom', parent = null, spfExtra = '' }) {
  const d = normaliseDomain(domain);
  const p = normaliseDomain(parent || getSettings().primary_domain);
  const kind = p && d === p ? 'primary' : p && d.endsWith(`.${p}`) ? 'subdomain' : 'lookalike';
  if (!isValidDomain(d)) throw new Error(`"${domain}" is not a valid domain name`);
  if (get('SELECT 1 FROM sending_domains WHERE domain = ?', d)) throw new Error(`${d} is already set up`);
  const selector = `kokal${new Date().getFullYear()}`;
  const { publicKey, privateKey } = generateDkim();
  const r = run(`INSERT INTO sending_domains (domain, parent_domain, kind, mail_provider, dkim_selector, dkim_public, dkim_private, spf_extra, tracking_host)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`, d, parent ? normaliseDomain(parent) : null, kind, provider, selector, publicKey, encrypt(privateKey), spfExtra || null, trackingTarget());
  return getDomain(Number(r.lastInsertRowid));
}

export function recordsFor(row, s = getSettings()) {
  const primary = normaliseDomain(s.primary_domain);
  const local = trackingTarget();
  const reply = normaliseDomain(s.reply_domain);
  // DMARC reports go to Kokal's own reply domain when there is one (no mailbox needed).
  const reportEmail = reply ? `dmarc@${reply}` : primary ? `dmarc@${primary}` : null;
  if (row.kind === 'reply') {
    // On a company's own server the mail server is theirs; only a server hosting several companies is shared.
    const ownServer = !config.multiCompany || !primary || !s.mail_host || String(s.mail_host).endsWith(`.${primary}`);
    return serverRecords({ serverIp: s.server_ip, mailHost: s.mail_host, replyDomain: row.domain, reportEmail, dkimSelector: row.dkim_selector, dkimPublic: row.dkim_public, ownServer });
  }
  if (row.mail_provider === 'kokal') {
    return buildRecords(row.domain, { provider: 'kokal', dkimSelector: row.dkim_selector, dkimPublic: row.dkim_public, reportEmail, serverIp: s.server_ip, mailHost: s.mail_host });
  }
  return buildRecords(row.domain, {
    provider: row.mail_provider,
    dkimSelector: row.dkim_selector,
    dkimPublic: row.dkim_public,
    spfExtra: row.spf_extra,
    reportEmail: primary ? `dmarc@${primary}` : null,
    // Only offer a branded tracking CNAME if Kokal runs on a real public host.
    trackingTarget: local && !/^(localhost|127\.|0\.0\.0\.0)/.test(local) ? local : null,
    msTenant: row.ms_tenant,
  });
}

export function getDomain(id) {
  const row = get('SELECT * FROM sending_domains WHERE id = ?', id);
  if (!row) return null;
  const { dkim_private, ...pub } = row;
  void dkim_private;
  const stats = domainStats(row.domain);
  return { ...pub, records: recordsFor(row), last_check: row.last_check ? JSON.parse(row.last_check) : null, stats,
    accounts: all("SELECT id, from_email, active, paused_until, pause_reason FROM mail_accounts WHERE lower(from_email) LIKE ?", `%@${row.domain}`) };
}

export function listDomains() {
  return all('SELECT id FROM sending_domains ORDER BY id').map((r) => getDomain(r.id));
}

function domainStats(domain) {
  const r = get(`SELECT COUNT(*) sent, SUM(m.label IN ('bounced','blocked')) bounced, SUM(m.replied_at IS NOT NULL) replied
    FROM messages m JOIN mail_accounts a ON a.id = m.account_id WHERE m.sent_at IS NOT NULL AND lower(a.from_email) LIKE ?`, `%@${domain}`);
  return { sent: r.sent || 0, bounced: r.bounced || 0, replied: r.replied || 0 };
}

async function lookup(rec) {
  const withTimeout = (p) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 5000))]);
  try {
    if (rec.type === 'TXT') return (await withTimeout(dns.resolveTxt(rec.name))).map((chunks) => chunks.join(''));
    if (rec.type === 'MX') return (await withTimeout(dns.resolveMx(rec.name))).map((m) => m.exchange);
    if (rec.type === 'CNAME') return await withTimeout(dns.resolveCname(rec.name));
    if (rec.type === 'A') return await withTimeout(dns.resolve4(rec.name));
    if (rec.type === 'PTR') return await withTimeout(dns.reverse(rec.name));
  } catch { return []; }
  return [];
}

// Domain blocklists queried over DNS. A 127.0.0.x answer means "listed";
// 127.255.255.x means the list refused the query (e.g. through public resolvers): not counted.
const DBLS = ['dbl.spamhaus.org', 'multi.uribl.com', 'multi.surbl.org'];
async function blocklists(domain) {
  const listed = [];
  await Promise.all(DBLS.map(async (bl) => {
    try {
      const a = await Promise.race([dns.resolve4(`${domain}.${bl}`), new Promise((_, rej) => setTimeout(() => rej(new Error('t')), 4000))]);
      if (a.some((ip) => /^127\.0\.\d+\.\d+$/.test(ip) && ip !== '127.0.0.1')) listed.push(bl);
    } catch { /* NXDOMAIN = not listed */ }
  }));
  return listed;
}

/** Look up every record and score the domain. */
export async function checkDomain(id) {
  const row = get('SELECT * FROM sending_domains WHERE id = ?', id);
  if (!row) throw new Error('Domain not found');
  const recs = recordsFor(row);
  const checks = await Promise.all(recs.map(async (rec) => {
    const found = await lookup(rec);
    // An SPF answer can contain other TXT records too: keep only the relevant ones for display.
    const shown = rec.type === 'TXT' && rec.name === row.domain ? found.filter((v) => /^v=spf1/i.test(v)) : found;
    return { rec, found: shown, status: recordStatus(rec, shown) };
  }));
  const blacklisted = await blocklists(row.domain);
  const stats = domainStats(row.domain);
  const ageDays = Math.floor((Date.now() - new Date(`${row.created_at.replace(' ', 'T')}Z`)) / 864e5);
  const health = healthScore(checks, { ...stats, blacklisted, ageDays });
  const result = { checks: checks.map((c) => ({ name: c.rec.name, type: c.rec.type, status: c.status, found: c.found })), blacklisted, ...health, checked_at: new Date().toISOString() };
  run("UPDATE sending_domains SET last_check = ?, health = ?, checked_at = datetime('now') WHERE id = ?", JSON.stringify(result), health.score, id);
  return getDomain(id);
}

/** Does a lookalike domain look unregistered? (No NS records → probably available.) */
export async function availability(domain) {
  try {
    await Promise.race([dns.resolveNs(domain), new Promise((_, rej) => setTimeout(() => rej(Object.assign(new Error('t'), { code: 'ETIMEOUT' })), 4000))]);
    return 'taken';
  } catch (e) {
    return e.code === 'ENOTFOUND' || e.code === 'ENODATA' ? 'likely available' : 'unknown';
  }
}

/** Create the records in Cloudflare (optional; needs an API token with DNS:Edit on the zone). */
export async function pushToCloudflare(id, token) {
  const row = get('SELECT * FROM sending_domains WHERE id = ?', id);
  if (!row) throw new Error('Domain not found');
  if (!token) throw new Error('Add a Cloudflare API token in Settings first');
  const cf = async (path, opts = {}) => {
    const r = await fetch(`https://api.cloudflare.com/client/v4${path}`, { ...opts, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...(opts.headers || {}) } });
    const j = await r.json().catch(() => ({}));
    if (!j.success) throw new Error(j.errors?.map((e) => e.message).join('; ') || `Cloudflare error ${r.status}`);
    return j.result;
  };
  // Find the zone: try the domain, then each parent (hello.acme.com → acme.com).
  const parts = row.domain.split('.');
  let zone = null;
  for (let i = 0; i < parts.length - 1 && !zone; i++) {
    const res = await cf(`/zones?name=${encodeURIComponent(parts.slice(i).join('.'))}`);
    zone = res[0] || null;
  }
  if (!zone) throw new Error(`No Cloudflare zone found for ${row.domain}. Is the domain on this Cloudflare account?`);
  const out = [];
  for (const rec of recordsFor(row)) {
    if (rec.manual) { out.push({ name: rec.name, result: 'skipped: needs a value from your mail provider' }); continue; }
    const existing = await cf(`/zones/${zone.id}/dns_records?type=${rec.type}&name=${encodeURIComponent(rec.name)}`);
    const strip = (v) => String(v).replace(/^"|"$/g, '').replace(/\.$/, '');
    const body = { type: rec.type, name: rec.name, content: rec.value, ttl: 1, ...(rec.type === 'MX' ? { priority: rec.priority } : {}), ...(rec.type === 'CNAME' ? { proxied: false } : {}) };
    if (existing.some((e) => strip(e.content) === rec.value)) { out.push({ name: rec.name, result: 'already correct' }); continue; }
    // Replace the record of the same kind (one SPF, one DMARC, one DKIM per selector, one CNAME).
    const same = rec.type === 'MX' ? null : existing.find((e) => rec.type === 'CNAME' || /_domainkey/.test(rec.name)
      || (rec.name.startsWith('_dmarc.') && /^v=DMARC1/i.test(strip(e.content)))
      || (rec.value.startsWith('v=spf1') && /^v=spf1/i.test(strip(e.content))));
    if (same) {
      await cf(`/zones/${zone.id}/dns_records/${same.id}`, { method: 'PUT', body: JSON.stringify(body) });
      out.push({ name: rec.name, result: `updated (was: ${strip(same.content).slice(0, 60)})` });
    } else {
      await cf(`/zones/${zone.id}/dns_records`, { method: 'POST', body: JSON.stringify(body) });
      out.push({ name: rec.name, result: rec.type === 'MX' && existing.length ? 'created (other MX records still exist: check them)' : 'created' });
    }
  }
  return out;
}

/** The server's public IPv4, from the A record of the address Kokal runs at (crm.acme.com). */
export async function detectServerIp() {
  const host = trackingTarget();
  if (!host || /^(localhost|127\.)/.test(host)) return null;
  try { return (await Promise.race([dns.resolve4(host), new Promise((_, rej) => setTimeout(() => rej(new Error('t')), 4000))]))[0] || null; } catch { return null; }
}

// IP blocklists. A listed sending IP gets mail rejected or junked no matter how good the domain is.
const IPBLS = ['zen.spamhaus.org', 'b.barracudacentral.org', 'bl.spamcop.net'];
export async function ipBlocklists(ip) {
  if (!/^\d+\.\d+\.\d+\.\d+$/.test(ip || '')) return [];
  const rev = ip.split('.').reverse().join('.');
  const listed = [];
  await Promise.all(IPBLS.map(async (bl) => {
    try {
      const a = await Promise.race([dns.resolve4(`${rev}.${bl}`), new Promise((_, rej) => setTimeout(() => rej(new Error('t')), 4000))]);
      if (a.some((x) => /^127\.0\.0\.(?!1$)\d+$/.test(x) || (bl !== 'zen.spamhaus.org' && x === '127.0.0.2'))) listed.push(bl);
    } catch { /* not listed */ }
  }));
  return listed;
}

/** Reverse DNS (PTR) of the server IP. */
export async function reverseName(ip) {
  try { return (await Promise.race([dns.reverse(ip), new Promise((_, rej) => setTimeout(() => rej(new Error('t')), 4000))])).map((h) => h.toLowerCase().replace(/\.$/, '')); } catch { return []; }
}
