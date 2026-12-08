// The DNS zones Kokal answers for itself: each sending subdomain (go.acme.com) and the reply domain
// (reply.acme.com), once their NS records at your DNS host point to Kokal. Inside them Kokal serves
// the same SPF, DKIM, DMARC and MX records it would otherwise ask you to add by hand.
import { all, getSettings } from '../db.js';
import { recordsFor } from '../domains/domains.js';
import { normaliseDomain } from '../domains/plan.js';
import { dnsSelfCheck } from './live.js';

const TYPES = new Set(['A', 'AAAA', 'TXT', 'MX', 'CNAME']);
const placeholder = (v) => /[()]|YOUR\.SERVER|yourtenant/i.test(String(v));

/** The name server for your zones: the mail host (mail.acme.com), which already points at this server. */
export const nameServer = (s = getSettings()) => normaliseDomain(s.mail_host) || null;

/**
 * This company's zones: [{ zone, ns, records: [{ name, type, value, priority }] }]. A zone is served
 * only once Kokal knows its name server and the server's IP.
 */
export function companyZones(s = getSettings()) {
  const ns = nameServer(s);
  if (!ns || !s.server_ip) return [];
  const rows = all("SELECT * FROM sending_domains WHERE kind = 'reply' OR mail_provider = 'kokal' ORDER BY id");
  return rows.map((row) => {
    const zone = normaliseDomain(row.domain);
    const records = recordsFor(row, s)
      .filter((r) => TYPES.has(r.type) && !r.manual && !placeholder(r.value))
      .map((r) => ({ name: normaliseDomain(r.name), type: r.type, value: r.value, priority: r.priority }))
      .filter((r) => r.name === zone || r.name.endsWith(`.${zone}`));
    return { zone, ns, records };
  });
}

/** The records to add once at your DNS host so Kokal answers for these zones: one NS record each. */
export function delegationRecords(s = getSettings()) {
  const ns = nameServer(s);
  if (!ns) return [];
  return companyZones(s).map((z) => ({ type: 'NS', name: z.zone, value: ns, purpose: `Hands ${z.zone} to Kokal: it answers for every record under it`, required: true, delegation: true }));
}

/** Kokal's DNS: 'kokal' (it answers for your subdomains) or 'host' (you add every record at your DNS host). */
export const dnsAvailable = () => !!process.env.DNS_PORT;
export function dnsMode(s = getSettings()) {
  if (!dnsAvailable()) return 'host';
  return s.dns_mode === 'host' ? 'host' : 'kokal';
}

const withTimeout = (p, ms = 5000) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(Object.assign(new Error('timeout'), { code: 'ETIMEOUT' })), ms))]);

/**
 * Are the zones handed to Kokal? Asks public resolvers for each zone's NS records.
 * Returns [{ type: 'NS', name, status: ok|different|missing, found }].
 */
export async function checkDelegation(s = getSettings()) {
  const ns = nameServer(s);
  if (!ns || process.env.KOKAL_NO_DNS === '1') return [];
  const { Resolver } = await import('node:dns/promises');
  const r = new Resolver({ timeout: 4000, tries: 2 });
  r.setServers(['1.1.1.1', '8.8.8.8']);
  return Promise.all(companyZones(s).map(async (z) => {
    let found = [];
    try { found = (await withTimeout(r.resolveNs(z.zone))).map((x) => x.toLowerCase().replace(/\.$/, '')); } catch { found = []; }
    return { type: 'NS', name: z.zone, found, status: found.includes(ns) ? 'ok' : found.length ? 'different' : 'missing' };
  }));
}

/** Does Kokal's own DNS server answer for your first zone? */
export const selfCheck = (s = getSettings()) => { const z = companyZones(s)[0]?.zone; return z ? dnsSelfCheck(z) : Promise.resolve(null); };
