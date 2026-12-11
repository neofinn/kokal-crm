import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kokal-tech-'));
process.env.DATA_DIR = dir;
process.env.DB_PATH = path.join(dir, 't.sqlite');
process.env.DISABLE_WORKERS = '1';
process.env.KOKAL_NO_AUTH = '1';
process.env.KOKAL_NO_DNS = '1';
process.env.UPDATE_DIR = path.join(dir, 'update');
fs.mkdirSync(process.env.UPDATE_DIR);

let db, setup, tech;
before(async () => {
  db = await import('../src/db.js');
  setup = await import('../src/setup.js');
  tech = await import('../src/technician.js');
  await setup.setupDomain({ mainDomain: 'acmefreight.invalid', count: 1, serverIp: '203.0.113.24' });
});
after(() => fs.rmSync(dir, { recursive: true, force: true }));

test('Hostinger records are sent relative to the zone, MX with its priority, never overwriting', async () => {
  let sent;
  const fetchImpl = async (url, opts) => { sent = { url, ...opts, body: JSON.parse(opts.body) }; return { ok: true, json: async () => ({ message: 'Request accepted' }) }; };
  const n = await tech.addAtHostinger([
    { type: 'TXT', name: 'go.acme.com', value: 'v=spf1 ip4:1.2.3.4 ~all' },
    { type: 'MX', name: 'go.acme.com', value: 'mail.acme.com', priority: 10 },
    { type: 'TXT', name: 'other.org', value: 'x' },
  ], { token: 't', zone: 'acme.com', fetchImpl });
  assert.equal(n, 2, 'a name outside the zone is skipped');
  assert.equal(sent.url, 'https://developers.hostinger.com/api/dns/v1/zones/acme.com');
  assert.equal(sent.method, 'PUT');
  assert.equal(sent.body.overwrite, false);
  assert.deepEqual(sent.body.zone.map((z) => [z.name, z.type, z.records[0].content]), [['go', 'TXT', 'v=spf1 ip4:1.2.3.4 ~all'], ['go', 'MX', '10 mail.acme.com.']]);
  await assert.rejects(tech.addAtHostinger([{ type: 'TXT', name: 'go.acme.com', value: 'x' }], { token: 't', zone: 'acme.com', fetchImpl: async () => ({ ok: false, status: 401, json: async () => ({ message: 'Unauthenticated' }) }) }), /Hostinger refused the records \(401: Unauthenticated\)/);
});

test('the technician finds missing DNS records, adds them with a Hostinger token, and changes no settings', async () => {
  const before = { ...db.getSettings() };
  // No token: it reports what's missing.
  let r = await tech.technicianRound({ now: Date.now() });
  let view = tech.technicianView();
  assert.ok(view.last_round);
  assert.match(view.actions[0].text, /Missing DNS records: .*acmefreight\.invalid.*give the technician a Hostinger API token/);
  assert.ok(Array.isArray(r.problems));

  // With a token: it adds them at Hostinger (only the ones it can make itself).
  db.setSettings({ hostinger_api_token: 'tok' });
  let body = null;
  const fetchImpl = async (url, opts) => { body = JSON.parse(opts.body); return { ok: true, json: async () => ({}) }; };
  await tech.technicianRound({ now: Date.now(), fetchImpl });
  assert.equal(body, null, 'DNS is checked every 30 minutes, not every round');
  await tech.technicianRound({ now: Date.now() + 31 * 60e3, fetchImpl });
  assert.ok(body.zone.some((z) => z.type === 'TXT' && /^kokal\d+\._domainkey\./.test(z.name)), 'DKIM');
  assert.ok(body.zone.some((z) => z.type === 'MX' && z.name === 'reply'), 'reply domain MX');
  view = tech.technicianView();
  assert.match(view.actions[0].text, /^Added \d+ missing DNS records at Hostinger/);
  assert.equal(view.dns_fix, true);

  const after = db.getSettings();
  for (const k of ['resume_after_minutes', 'primary_domain', 'dns_mode']) assert.equal(after[k], before[k], k);
  assert.ok(db.all("SELECT * FROM mail_accounts WHERE role = 'outreach'").every((a) => a.paused_until == null));
});

test('what the server\'s watchdog did shows in the report and the technician\'s log', async () => {
  fs.writeFileSync(path.join(process.env.UPDATE_DIR, 'watchdog.json'), JSON.stringify({
    at: new Date().toISOString(), checks: { firewall: 'inactive', port25_out: 'ok', port25_out_app: 'blocked', https: 'ok' },
    actions: [{ at: '2026-12-11T10:00:00Z', text: "Started kokal, which wasn't running." }],
  }));
  const r = await tech.technicianRound({ now: Date.now() + 40 * 60e3, fetchImpl: async () => ({ ok: true, json: async () => ({}) }) });
  assert.ok(r.problems.some((p) => /firewall \(ufw\) is off/.test(p.text)));
  assert.ok(r.problems.some((p) => p.level === 'urgent' && /the CRM inside Docker can't/.test(p.text)));
  assert.ok(tech.technicianView().actions.some((a) => a.text === "Server: Started kokal, which wasn't running."));
});
