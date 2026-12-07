import dns from 'node:dns/promises';
import { get, run } from '../db.js';
import { providerFromDomain, providerFromMx } from './pacing.js';

const memo = new Map();

/** Which mailbox provider hosts this recipient? (microsoft, google, yahoo, …) Cached for 30 days. */
export async function recipientProvider(email) {
  const domain = String(email || '').split('@')[1]?.toLowerCase();
  if (!domain) return 'unknown';
  const quick = providerFromDomain(domain);
  if (quick) return quick;
  if (memo.has(domain)) return memo.get(domain);
  if (process.env.KOKAL_NO_DNS === '1') return 'other';
  const cached = get("SELECT provider FROM mx_cache WHERE domain = ? AND checked_at > datetime('now', '-30 days')", domain);
  if (cached) { memo.set(domain, cached.provider); return cached.provider; }
  let hosts = [];
  try {
    const mx = await Promise.race([dns.resolveMx(domain), new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 4000))]);
    hosts = mx.sort((a, b) => a.priority - b.priority).map((m) => m.exchange);
  } catch { /* NXDOMAIN, timeout: treat as unknown */ }
  const provider = providerFromMx(hosts);
  run(`INSERT INTO mx_cache (domain, provider, mx) VALUES (?, ?, ?)
       ON CONFLICT(domain) DO UPDATE SET provider = excluded.provider, mx = excluded.mx, checked_at = datetime('now')`, domain, provider, hosts.join(' '));
  memo.set(domain, provider);
  return provider;
}

/** Test hook. */
export function setProvider(domain, provider) {
  memo.set(domain, provider);
}
