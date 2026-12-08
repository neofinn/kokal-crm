// node:dns/promises for the demo. Sending domains "publish" their records about 30 seconds
// after you add them (like DNS propagation); blocklists say "not listed"; recipient MX
// answers are made up from the domain name so pacing sees a mix of Microsoft and Google.
import { all, getSettings } from '../../src/db.js';
import { recordsFor } from '../../src/domains/domains.js';

const nodata = () => Promise.reject(Object.assign(new Error('queryTxt ENODATA'), { code: 'ENODATA' }));
const notfound = () => Promise.reject(Object.assign(new Error('ENOTFOUND'), { code: 'ENOTFOUND' }));
const hash = (s) => { let h = 7; for (const c of s) h = (h * 31 + c.charCodeAt(0)) >>> 0; return h; };

function published(name, type) {
  const out = [];
  for (const row of all('SELECT * FROM sending_domains')) {
    const age = (Date.now() - new Date(`${row.created_at.replace(' ', 'T')}Z`)) / 1000;
    if (age < 30) continue;
    for (const rec of recordsFor(row)) {
      if (rec.type === type && rec.name.toLowerCase() === name.toLowerCase() && !rec.manual) out.push(rec);
    }
  }
  return out;
}

export async function resolveTxt(name) {
  const recs = published(name, 'TXT');
  return recs.length ? recs.map((r) => [r.value]) : nodata();
}
export async function resolveCname(name) {
  const recs = published(name, 'CNAME');
  return recs.length ? recs.map((r) => r.value) : nodata();
}
export async function resolveMx(name) {
  const recs = published(name, 'MX');
  if (recs.length) return recs.map((r) => ({ exchange: r.value, priority: r.priority || 10 }));
  const pick = hash(name) % 3;
  const host = pick === 0 ? `${name.replace(/\./g, '-')}.mail.protection.outlook.com` : pick === 1 ? 'aspmx.l.google.com' : `mx1.${name}`;
  return [{ exchange: host, priority: 10 }];
}
export async function resolve4(name) {
  const recs = published(name, 'A');
  return recs.length ? recs.map((r) => r.value) : notfound();   // blocklist lookups: not listed
}
export async function reverse(ip) {
  const recs = published(ip, 'PTR');
  return recs.length ? recs.map((r) => r.value) : notfound();
}
export async function resolveNs(name) {
  return hash(name) % 3 === 0 ? notfound() : [`ns1.${name}`];
}
// Public resolvers asked about your subdomains: handed to Kokal's DNS about 30 seconds after they're created.
export class Resolver {
  setServers() {}
  async resolveNs(name) {
    const row = all('SELECT created_at FROM sending_domains WHERE domain = ?', String(name).toLowerCase())[0];
    const age = row ? (Date.now() - new Date(`${row.created_at.replace(' ', 'T')}Z`)) / 1000 : 0;
    return row && age >= 30 && getSettings().mail_host ? [getSettings().mail_host] : notfound();
  }
}
export default { resolveTxt, resolveCname, resolveMx, resolve4, reverse, resolveNs, Resolver };
