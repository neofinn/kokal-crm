// The DNS settings PDF from Email setup: a well-formed file that carries every record in full.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dnsPdf } from '../public/dnspdf.js';

const dkim = `v=DKIM1; k=rsa; p=${'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA'.repeat(8)}IDAQAB`;
const ov = {
  main_domain: 'kokallogistics.com',
  server: { mail_host: 'mail.kokallogistics.com', ip: '72.61.10.20', reply_to: 'replies@reply.kokallogistics.com', records: [
    { type: 'A', host: 'mail', name: 'mail.kokallogistics.com', value: '72.61.10.20', purpose: 'Your mail server' },
    { type: 'PTR', host: '72.61.10.20', name: '72.61.10.20', value: 'mail.kokallogistics.com', purpose: 'Set in your VPS panel → Reverse DNS', panel: true },
    { type: 'MX', host: 'reply', name: 'reply.kokallogistics.com', value: 'mail.kokallogistics.com', priority: 10, purpose: 'Replies (and bounces)' },
  ] },
  subdomains: Array.from({ length: 8 }, (_, i) => ({ domain: `s${i}.kokallogistics.com`, mailbox: `hello@s${i}.kokallogistics.com`, records: [
    { type: 'TXT', host: `kokal._domainkey.s${i}`, name: `kokal._domainkey.s${i}.kokallogistics.com`, value: dkim, purpose: 'DKIM' },
    { type: 'TXT', host: `s${i}`, name: `s${i}.kokallogistics.com`, value: 'v=spf1 ip4:72.61.10.20 -all', purpose: 'SPF' },
  ] })),
};

test('the DNS PDF is a well-formed, multi-page A4 file', () => {
  const bytes = dnsPdf(ov, { brand: 'Kokal CRM', color: '#0a7d5a' });
  const s = Buffer.from(bytes).toString('latin1');
  assert.ok(s.startsWith('%PDF-1.4') && s.trimEnd().endsWith('%%EOF'));
  const xref = Number(s.match(/startxref\n(\d+)/)[1]);
  assert.ok(s.startsWith('xref', xref), 'startxref points at the table');
  const offsets = [...s.slice(xref).matchAll(/^(\d{10}) 00000 n $/gm)].map((m) => Number(m[1]));
  offsets.forEach((o, i) => assert.ok(s.startsWith(`${i + 1} 0 obj`, o), `object ${i + 1} is where the table says`));
  for (const m of s.matchAll(/<< \/Length (\d+) >>\nstream\n/g)) {
    const start = m.index + m[0].length;
    assert.ok(s.startsWith('\nendstream', start + Number(m[1])), 'stream length is exact');
  }
  assert.ok(Number(s.match(/\/Count (\d+)/)[1]) >= 2, 'eight subdomains run onto more pages');
  assert.match(s, /\/MediaBox \[0 0 595\.28 841\.89\]/);
});

test('every record is in the PDF in full, and long DKIM keys are only wrapped', () => {
  const s = Buffer.from(dnsPdf(ov)).toString('latin1');
  const shown = [...s.matchAll(/\((.*?)(?<!\\)\) Tj/g)].map((m) => m[1].replace(/\\([\\()])/g, '$1')).join('');
  assert.ok(shown.includes(dkim.replace(/ /g, '')) || shown.replace(/ /g, '').includes(dkim.replace(/ /g, '')), 'DKIM value complete');
  assert.ok(shown.includes('10 mail.kokallogistics.com'));
  assert.ok(shown.includes('Reverse DNS'), 'PTR step is spelled out');
  assert.ok(!/[^\x00-\xff]/.test(s), 'only single-byte characters');
});
