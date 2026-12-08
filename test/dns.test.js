// Kokal's own DNS server: it answers for your sending subdomains and reply domain, and refuses
// everything else.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import dgram from 'node:dgram';
import { Resolver } from 'node:dns/promises';
import packet from 'dns-packet';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kokal-dns-'));
Object.assign(process.env, { DATA_DIR: dir, DB_PATH: path.join(dir, 't.sqlite'), DISABLE_WORKERS: '1', KOKAL_NO_DNS: '1', KOKAL_NO_AUTH: '1' });

const freePort = () => new Promise((r) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
let port, dns, setup, db, resolver;
before(async () => {
  port = await freePort();
  process.env.DNS_PORT = String(port);
  db = await import('../src/db.js');
  setup = await import('../src/setup.js');
  await setup.setupDomain({ mainDomain: 'kokallogistics.com', count: 2, serverIp: '203.0.113.24' });
  dns = (await import('../src/dns/server.js')).startDnsServer(port, { host: '127.0.0.1' });
  await new Promise((r) => setTimeout(r, 100));
  resolver = new Resolver({ timeout: 2000, tries: 1 });
  resolver.setServers([`127.0.0.1:${port}`]);
});
after(() => { dns?.close(); fs.rmSync(dir, { recursive: true, force: true }); });

const udpQuery = (q) => new Promise((resolve, reject) => {
  const sock = dgram.createSocket('udp4');
  const t = setTimeout(() => { sock.close(); reject(new Error('no answer')); }, 2000);
  sock.on('message', (m) => { clearTimeout(t); sock.close(); resolve(packet.decode(m)); });
  sock.send(packet.encode({ type: 'query', id: 9, flags: packet.RECURSION_DESIRED, ...q }), port, '127.0.0.1');
});

test('answers for each sending subdomain and the reply domain with the records Kokal planned', async () => {
  const ov = setup.overview();
  const [go] = ov.subdomains;
  const spf = go.records.find((r) => r.type === 'TXT' && r.name === go.domain).value;
  const dkim = go.records.find((r) => r.name.includes('._domainkey.'));
  assert.deepEqual((await resolver.resolveTxt(go.domain)).map((x) => x.join('')), [spf]);
  // A 2048-bit DKIM key is longer than one TXT string (255 bytes): split and joined back whole.
  assert.deepEqual((await resolver.resolveTxt(dkim.name)).map((x) => x.join('')), [dkim.value]);
  assert.deepEqual(await resolver.resolveMx(go.domain), [{ exchange: 'mail.kokallogistics.com', priority: 10 }]);
  assert.deepEqual(await resolver.resolveNs(go.domain), ['mail.kokallogistics.com']);
  assert.equal((await resolver.resolveSoa('reply.kokallogistics.com')).nsname, 'mail.kokallogistics.com');
  assert.deepEqual(await resolver.resolveMx('reply.kokallogistics.com'), [{ exchange: 'mail.kokallogistics.com', priority: 10 }]);
  assert.match((await resolver.resolveTxt('_dmarc.reply.kokallogistics.com'))[0].join(''), /^v=DMARC1/);
  // Names that don't exist inside a zone: NXDOMAIN, authoritatively.
  await assert.rejects(resolver.resolveTxt(`nothing.${go.domain}`), { code: 'ENOTFOUND' });
  // A name that exists but has no record of that type: no data.
  await assert.rejects(resolver.resolve4(go.domain), { code: 'ENODATA' });
});

test('is not an open resolver, and big answers over UDP are truncated so they come again over TCP', async () => {
  const other = await udpQuery({ questions: [{ type: 'A', name: 'google.com' }] });
  assert.equal(other.rcode, 'REFUSED');
  assert.equal(other.flag_ra, false);
  assert.equal((await udpQuery({ questions: [{ type: 'TXT', name: 'kokallogistics.com' }] })).rcode, 'REFUSED', 'the main domain stays with your DNS host');
  const go = setup.overview().subdomains[0];
  const dkim = go.records.find((r) => r.name.includes('._domainkey.')).name;
  const plain = await udpQuery({ questions: [{ type: 'TXT', name: dkim }] });
  assert.equal(plain.flag_aa, true);
  assert.equal(plain.flag_tc, true, 'over 512 bytes without EDNS');
  const edns = await udpQuery({ questions: [{ type: 'TXT', name: dkim }], additionals: [{ type: 'OPT', name: '.', udpPayloadSize: 1232 }] });
  assert.equal(edns.flag_tc, false);
  assert.equal(edns.answers.length, 1);
  assert.equal((await udpQuery({ questions: [{ type: 'AXFR', name: go.domain }] })).rcode, 'REFUSED');
});

test('Email setup: with Kokal\'s DNS you add only the mail server records and one NS record per subdomain', async () => {
  let ov = setup.overview();
  assert.equal(ov.dns.mode, 'kokal');
  assert.equal(ov.dns.ns, 'mail.kokallogistics.com');
  const types = ov.server.records.map((r) => `${r.type} ${r.host}`);
  assert.deepEqual(types.filter((t) => !t.startsWith('NS')), ['A mail', 'PTR 203.0.113.24', 'TXT mail']);
  assert.deepEqual(types.filter((t) => t.startsWith('NS')).sort(), [...ov.subdomains.map((d) => `NS ${d.domain.split('.')[0]}`), 'NS reply'].sort());
  assert.ok(ov.subdomains.every((d) => d.served));
  assert.ok(ov.server.served.some((r) => r.type === 'MX' && r.name === 'reply.kokallogistics.com'));
  assert.match(ov.dns_text ?? setup.dnsText(ov), /NS\tgo|served by Kokal's DNS/);
  assert.doesNotMatch(setup.dnsText(ov), /Outlook/, 'the mail provider is not always Microsoft');
  assert.equal(await (await import('../src/dns/zones.js')).selfCheck(), 'answering');
  // Changing the SPF of a subdomain changes what Kokal serves, with a new serial, and nothing to do at your DNS host.
  const go = ov.subdomains[0];
  const before = await resolver.resolveSoa(go.domain);
  db.run('UPDATE sending_domains SET dkim_selector = ? WHERE domain = ?', 'kokal2027', go.domain);
  await dns.refresh();
  assert.ok((await resolver.resolveTxt(`kokal2027._domainkey.${go.domain}`)).length);
  assert.ok((await resolver.resolveSoa(go.domain)).serial > before.serial);
  // Or add every record at your DNS host yourself.
  db.setSettings({ dns_mode: 'host' });
  ov = setup.overview();
  assert.equal(ov.dns.mode, 'host');
  assert.ok(!ov.server.records.some((r) => r.type === 'NS'));
  assert.ok(ov.server.records.some((r) => r.type === 'MX'));
  assert.ok(ov.subdomains.every((d) => !d.served));
});
