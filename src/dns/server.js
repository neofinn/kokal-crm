// Kokal's own DNS server, authoritative only. It answers for the zones in zones.js (your sending
// subdomains and reply domain, once their NS records point here) and refuses every other name: it
// never looks anything up for anyone, so it can't be used as an open resolver. UDP and TCP.
import dgram from 'node:dgram';
import net from 'node:net';
import crypto from 'node:crypto';
import packet from 'dns-packet';
import { companyZones } from './zones.js';
import { setDnsHooks } from './live.js';

const TTL = 300;
const RCODE = { NOERROR: 0, FORMERR: 1, NXDOMAIN: 3, NOTIMP: 4, REFUSED: 5 };
let index = new Map();          // zone → { zone, ns, serial, names: Map(name → [{ type, data }]) }
const serials = new Map();      // zone → { hash, serial }: the serial goes up whenever a zone's records change

const chunks = (v) => { const b = Buffer.from(String(v)); const out = []; for (let i = 0; i < b.length; i += 255) out.push(b.subarray(i, i + 255)); return out.length ? out : [Buffer.alloc(0)]; };
function toRR(r) {
  if (r.type === 'MX') return { type: 'MX', data: { preference: Number(r.priority ?? 10), exchange: r.value } };
  if (r.type === 'TXT') return { type: 'TXT', data: chunks(r.value) };
  return { type: r.type, data: r.value };
}

/** Load zones: [{ zone, ns, records: [{ name, type, value, priority }] }]. */
export function setZones(list) {
  const next = new Map();
  for (const z of list) {
    const names = new Map();
    for (const r of z.records) { if (!names.has(r.name)) names.set(r.name, []); names.get(r.name).push(toRR(r)); }
    const hash = crypto.createHash('sha1').update(JSON.stringify([z.ns, z.records])).digest('hex');
    let s = serials.get(z.zone);
    if (!s || s.hash !== hash) { s = { hash, serial: Math.max((s?.serial || 0) + 1, Math.floor(Date.now() / 1000)) >>> 0 }; serials.set(z.zone, s); }
    next.set(z.zone, { zone: z.zone, ns: z.ns, serial: s.serial, names });
  }
  index = next;
  return next.size;
}

/** Every company's zones. eachWorkspace runs fn once per company (or once, on a single-company install). */
export async function refreshZones(eachWorkspace = (fn) => fn()) {
  const list = [];
  await eachWorkspace(() => { list.push(...companyZones()); });
  return setZones(list);
}

function findZone(name) {
  for (let n = name; n;) {
    if (index.has(n)) return index.get(n);
    const i = n.indexOf('.');
    n = i < 0 ? '' : n.slice(i + 1);
  }
  return null;
}
const soaRR = (z) => ({ name: z.zone, type: 'SOA', ttl: TTL, data: { mname: z.ns, rname: `hostmaster.${z.zone}`, serial: z.serial, refresh: 3600, retry: 600, expire: 1209600, minimum: TTL } });

/** The answer to one decoded query, as a dns-packet response object. */
export function answer(query) {
  const res = { id: query.id, type: 'response', flags: 0, questions: query.questions || [], answers: [], authorities: [], additionals: [] };
  const done = (rcode, aa = false) => { res.flags = (query.flags & packet.RECURSION_DESIRED) | (aa ? packet.AUTHORITATIVE_ANSWER : 0) | rcode; return res; };
  if (query.additionals?.some((a) => a.type === 'OPT')) res.additionals.push({ name: '.', type: 'OPT', udpPayloadSize: 1232 });
  if (query.opcode !== 'QUERY') return done(RCODE.NOTIMP);
  if (res.questions.length !== 1) return done(RCODE.FORMERR);
  const q = res.questions[0];
  const name = String(q.name || '').toLowerCase().replace(/\.$/, '');
  const z = (q.class || 'IN') === 'IN' ? findZone(name) : null;
  if (!z || q.type === 'AXFR' || q.type === 'IXFR') return done(RCODE.REFUSED);   // not ours: never look it up elsewhere

  const at = (rrs) => rrs.map((r) => ({ name: q.name, ttl: TTL, ...r }));
  const own = z.names.get(name) || [];
  const here = name === z.zone ? [...own, { type: 'NS', data: z.ns }, { type: 'SOA', data: soaRR(z).data }] : own;
  const below = here.length || [...z.names.keys()].some((n) => n.endsWith(`.${name}`));
  if (!below) { res.authorities.push(soaRR(z)); return done(RCODE.NXDOMAIN, true); }
  const cname = own.find((r) => r.type === 'CNAME');
  if (cname && q.type !== 'CNAME') { res.answers.push(...at([cname])); return done(RCODE.NOERROR, true); }
  const match = q.type === 'ANY' ? [] : here.filter((r) => r.type === q.type);   // ANY gets no answer (RFC 8482)
  if (match.length) res.answers.push(...at(match));
  else res.authorities.push(soaRR(z));
  return done(RCODE.NOERROR, true);
}

/** Encode a reply, truncated (TC) if it is too big for UDP so the asker retries over TCP. */
export function respond(buf, { udp = false } = {}) {
  let query;
  try { query = packet.decode(buf); } catch { return null; }
  if (query.type !== 'query') return null;
  const res = answer(query);
  let out = packet.encode(res);
  if (udp) {
    const opt = query.additionals?.find((a) => a.type === 'OPT');
    const limit = opt ? Math.max(512, Math.min(opt.udpPayloadSize || 512, 1232)) : 512;
    if (out.length > limit) { res.answers = []; res.authorities = []; res.flags |= packet.TRUNCATED_RESPONSE; out = packet.encode(res); }
  }
  return out;
}

/** Start the server on `port` (UDP and TCP). Returns { close }. */
export function startDnsServer(port, { host = '0.0.0.0', eachWorkspace, refreshMs = 60_000 } = {}) {
  const refresh = () => refreshZones(eachWorkspace).catch((e) => console.error('[dns] zones:', e.message));
  refresh();
  const timer = setInterval(refresh, refreshMs);
  timer.unref();

  // A little rate limit per address, so nobody can use it to flood a third party.
  const seen = new Map();
  const allowed = (ip) => { const now = Date.now(); const s = seen.get(ip); if (!s || now - s.t > 1000) { seen.set(ip, { t: now, n: 1 }); return true; } return ++s.n <= 50; };
  const sweep = setInterval(() => { const old = Date.now() - 5000; for (const [k, v] of seen) if (v.t < old) seen.delete(k); }, 10_000);
  sweep.unref();

  const udp = dgram.createSocket('udp4');
  udp.on('message', (msg, rinfo) => {
    if (!allowed(rinfo.address)) return;
    const out = respond(msg, { udp: true });
    if (out) udp.send(out, rinfo.port, rinfo.address);
  });
  udp.on('error', (e) => console.error('[dns] udp:', e.message));
  udp.bind(port, host);

  const tcp = net.createServer((sock) => {
    sock.setTimeout(10_000, () => sock.destroy());
    let buf = Buffer.alloc(0);
    sock.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      if (buf.length > 65537) return sock.destroy();
      while (buf.length >= 2 && buf.length >= 2 + buf.readUInt16BE(0)) {
        const len = buf.readUInt16BE(0);
        const msg = buf.subarray(2, 2 + len);
        buf = buf.subarray(2 + len);
        if (!allowed(sock.remoteAddress)) return sock.destroy();
        const out = respond(msg);
        if (!out) return sock.destroy();
        const head = Buffer.alloc(2);
        head.writeUInt16BE(out.length);
        sock.write(Buffer.concat([head, out]));
      }
    });
    sock.on('error', () => {});
  });
  tcp.listen(port, host);
  console.log(`DNS server (authoritative for your sending subdomains) on port ${port}`);
  // Email setup asks the server itself, over the network on this machine, whether it answers.
  const self = (zone) => new Promise((resolve) => {
    const sock = dgram.createSocket('udp4');
    const end = (v) => { clearTimeout(t); sock.close(); resolve(v); };
    const t = setTimeout(() => end('no answer'), 2000);
    sock.on('message', (m) => { try { end(packet.decode(m).answers.some((a) => a.type === 'SOA') ? 'answering' : 'no answer'); } catch { end('no answer'); } });
    sock.on('error', () => end('no answer'));
    sock.send(packet.encode({ type: 'query', id: 1, questions: [{ type: 'SOA', name: zone }] }), port, '127.0.0.1');
  });
  setDnsHooks({ refresh, self });
  return {
    udp, tcp, refresh, self,
    close: () => { clearInterval(timer); clearInterval(sweep); udp.close(); tcp.close(); setDnsHooks({ refresh: null, self: null }); },
  };
}
