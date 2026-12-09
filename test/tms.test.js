// The Kokal TMS link: converting a company sends it to the TMS, signed; changes follow; churn deactivates it;
// a TMS that is down gets the change later.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kokal-tms-link-'));
process.env.DATA_DIR = dir;
process.env.DB_PATH = path.join(dir, 'test.sqlite');
process.env.DISABLE_WORKERS = '1';
process.env.KOKAL_NO_DNS = '1';
process.env.KOKAL_NO_AUTH = '1';

const SECRET = 'ktms_abcdefghijklmnopqrstuvwxyz0123456789';
const got = [];
let tmsDown = false;
let tms, server, base, db, link;

before(async () => {
  tms = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const ts = req.headers['x-kokal-timestamp'];
      const want = crypto.createHmac('sha256', SECRET).update(`${ts}.${raw}`).digest('hex');
      res.setHeader('content-type', 'application/json');
      if (tmsDown) { res.statusCode = 503; return res.end('{"error":"down"}'); }
      if (req.headers['x-kokal-signature'] !== `sha256=${want}`) { res.statusCode = 401; return res.end('{"error":"Bad signature"}'); }
      const body = JSON.parse(raw);
      got.push(body);
      res.end(JSON.stringify({ ok: true, customer_id: 500 + (body.company?.id || 0) }));
    });
  });
  await new Promise((r) => tms.listen(0, '127.0.0.1', r));
  const { createApp } = await import('../src/server.js');
  db = await import('../src/db.js');
  link = await import('../src/tms.js');
  server = createApp().listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server?.close(); tms?.close(); fs.rmSync(dir, { recursive: true, force: true }); });

const api = async (method, url, body) => {
  const r = await fetch(base + url, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, data: await r.json() };
};
const settle = () => new Promise((r) => setTimeout(r, 150));

test('nothing is queued until the link is set; a bad secret is refused', async () => {
  const co = Number(db.run("INSERT INTO companies (name, domain, location) VALUES ('Fresh Foods Inc', 'freshfoods.com', 'Fresno, CA')").lastInsertRowid);
  db.run("INSERT INTO contacts (company_id, email, full_name, title) VALUES (?, 'sam@freshfoods.com', 'Sam Shipper', 'Logistics manager')", co);
  db.run("INSERT INTO contacts (company_id, email, full_name, status) VALUES (?, 'gone@freshfoods.com', 'Gone', 'bounced')", co);
  assert.equal(link.queueCompany(co, 'company.active'), false);
  const bad = await api('PUT', '/api/tms', { url: `http://127.0.0.1:${tms.address().port}`, secret: 'hello' });
  assert.equal(bad.status, 400);
  const ok = await api('PUT', '/api/tms', { url: `http://127.0.0.1:${tms.address().port}/`, secret: SECRET });
  assert.equal(ok.data.connected, true);
  assert.equal((await api('GET', '/api/settings')).data.tms_secret, '••••••••', 'the secret is never shown');
  assert.equal((await api('POST', '/api/tms/test')).status, 200);
  assert.equal(got.pop().event, 'ping');
});

test('converting a company sends it to the TMS with its contacts and manager', async () => {
  const m = await api('POST', '/api/team', { name: 'Mia AM', email: 'mia@acme.com', role: 'account_manager' });
  const co = db.get("SELECT id FROM companies WHERE domain = 'freshfoods.com'").id;
  await api('POST', `/api/companies/${co}/convert`, { member_id: m.data.id });
  await settle();
  const last = got.at(-1);
  assert.equal(last.event, 'company.active', 'still "active" though a manager was set in the same step');
  assert.equal(last.company.name, 'Fresh Foods Inc');
  assert.equal(last.company.account_manager.email, 'mia@acme.com');
  assert.deepEqual(last.contacts.map((c) => c.email), ['sam@freshfoods.com'], 'bounced contacts are left out');
  assert.equal(got.filter((g) => g.event !== 'ping').length, 1, 'one request for the convert');
  assert.equal((await api('GET', `/api/companies/${co}/tms`)).data.url, `http://127.0.0.1:${tms.address().port}/#/customers/${500 + co}`);
});

test('edits follow; a TMS that is down gets them later; churn deactivates', async () => {
  const co = db.get("SELECT id FROM companies WHERE domain = 'freshfoods.com'").id;
  tmsDown = true;
  await api('PATCH', `/api/companies/${co}`, { name: 'Fresh Foods' });
  await settle();
  let s = (await api('GET', '/api/tms')).data;
  assert.equal(s.waiting, 1);
  assert.match(s.last_error, /down/);
  tmsDown = false;
  db.run("UPDATE tms_outbox SET next_try_at = NULL");
  await link.pushTms();
  assert.equal(got.at(-1).event, 'company.updated');
  assert.equal(got.at(-1).company.name, 'Fresh Foods');
  s = (await api('GET', '/api/tms')).data;
  assert.equal(s.waiting, 0);
  await api('POST', `/api/companies/${co}/stage`, { stage: 'churned' });
  await settle();
  assert.equal(got.at(-1).event, 'company.inactive');
  // A lead that was never sent is not announced when it churns.
  const lead = Number(db.run("INSERT INTO companies (name, stage) VALUES ('Never Active', 'lead')").lastInsertRowid);
  const before = got.length;
  await api('POST', `/api/companies/${lead}/stage`, { stage: 'churned' });
  await settle();
  assert.equal(got.length, before);
});

test('send all active accounts', async () => {
  db.run("INSERT INTO companies (name, stage) VALUES ('Old Customer A', 'active'), ('Old Customer B', 'active')");
  const r = await api('POST', '/api/tms/sync');
  assert.equal(r.data.queued, 2);
  assert.equal(r.data.sent, 2);
  assert.deepEqual(got.slice(-2).map((g) => g.company.name).sort(), ['Old Customer A', 'Old Customer B']);
});
