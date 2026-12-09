import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SMTPServer } from 'smtp-server';
import { simpleParser } from 'mailparser';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kokal-team-'));
process.env.DATA_DIR = dir;
process.env.DB_PATH = path.join(dir, 'test.sqlite');
process.env.DISABLE_WORKERS = '1';
process.env.KOKAL_NO_DNS = '1';
process.env.PUBLIC_URL = 'https://crm.acmefreight.com';
process.env.KOKAL_NO_AUTH = '1';

const received = [];
let smtp, server, base, db, queue;

before(async () => {
  smtp = new SMTPServer({
    authOptional: true, disabledCommands: ['STARTTLS'],
    onData(stream, s, cb) {
      const chunks = [];
      stream.on('data', (c) => chunks.push(c));
      stream.on('end', async () => { received.push(await simpleParser(Buffer.concat(chunks))); cb(); });
    },
  });
  await new Promise((r) => smtp.listen(0, '127.0.0.1', r));
  const { createApp } = await import('../src/server.js');
  db = await import('../src/db.js');
  db.setSettings({ shift_start: '00:00', shift_end: '00:00', shift_first_day: '0', shift_last_day: '6' }); // send at any hour in tests
  queue = await import('../src/mail/queue.js');
  server = createApp().listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { (await import('../src/mail/sender.js')).closeTransports(); server?.close(); smtp?.close(); fs.rmSync(dir, { recursive: true, force: true }); });

const api = async (method, url, body) => {
  const r = await fetch(`${base}/api${url}`, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json();
  if (!r.ok) throw new Error(`${method} ${url}: ${j.error}`);
  return j;
};
const waitFor = async (fn, ms = 3000) => { const end = Date.now() + ms; while (Date.now() < end) { if (fn()) return true; await new Promise((r) => setTimeout(r, 25)); } return false; };
const to = (addr) => received.filter((m) => m.to.text.includes(addr));

test('manual conversion and assignment; active accounts get no email from Kokal', async () => {
  const acc = await api('POST', '/accounts', {
    name: 'Ops', from_name: 'Kokal Ops', from_email: 'ops@acmefreight.com', smtp_host: '127.0.0.1', smtp_port: smtp.server.address().port, smtp_secure: false,
    per_minute: 6000, daily_limit: 1000, speed_preset: 'custom', min_delay_sec: 0, max_delay_sec: 0, window_start: '00:00', window_end: '23:59',
    send_days: '0,1,2,3,4,5,6', warmup_enabled: false, provider_caps: { microsoft: 1000, google: 1000, other: 1000 },
  });
  const tpl = await api('POST', '/templates', { name: 'Intro', subject: 'Hi {{first_name}}', body: 'Quick idea for {{company}}' });
  const tpl2 = await api('POST', '/templates', { name: 'Follow-up', subject: 'Following up', body: 'Any thoughts?' });
  const olivia = await api('POST', '/contacts', { email: 'olivia@northwind.io', first_name: 'Olivia', last_name: 'Bennett', company: 'Northwind Logistics' });
  const marcus = await api('POST', '/contacts', { email: 'marcus@northwind.io', first_name: 'Marcus', last_name: 'Reed', company: 'Northwind Logistics' });
  const dev = await api('POST', '/contacts', { email: 'dev.patel@gmail.com', first_name: 'Dev', last_name: 'Patel' });

  // A follow-up is scheduled for later, then the lead buys.
  const later = new Date(Date.now() + 864e5).toISOString();
  const q = await api('POST', '/send', { contact_ids: [olivia.id, marcus.id], template_id: tpl.id, account_id: acc.id, scheduled_at: later });
  assert.equal(q.queued, 2);

  // Marking a contact Interested converts or assigns nothing (Customer does: see the test below).
  await api('PATCH', `/contacts/${olivia.id}`, { status: 'interested' });
  let co = await api('GET', `/companies/${(await api('GET', `/contacts/${olivia.id}`)).company_id}`);
  assert.equal(co.stage, 'lead');
  assert.equal(co.account_manager_id, null);

  // Adding a manager assigns nothing automatically either.
  const maya = await api('POST', '/team', { name: 'Maya Chen', email: 'maya@acmefreight.com', capacity: 2 });
  assert.equal((await api('GET', '/team')).accounts.length, 0);

  // Manual conversion: the queued emails to everyone at the company are cancelled.
  let r = await api('POST', `/companies/${co.id}/convert`, {});
  assert.equal(r.company.stage, 'active');
  assert.equal(r.member, null);
  assert.equal(r.cancelled, 2);
  assert.equal(db.get("SELECT COUNT(*) n FROM messages WHERE status = 'queued'").n, 0);

  // Sending to an active account is refused at queue time, with a clear reason.
  r = await api('POST', '/send', { contact_ids: [olivia.id, marcus.id, dev.id], template_id: tpl2.id, account_id: acc.id });
  assert.equal(r.queued, 1);
  assert.deepEqual(r.skipped.map((x) => x.reason), ['active account', 'active account']);
  await queue.processQueue();
  assert.ok(await waitFor(() => to('dev.patel@gmail.com').length === 1));

  // And at send time, even if something slipped into the queue another way.
  const tok = 'manualtoken1';
  db.run("INSERT INTO messages (token, contact_id, account_id, template_id, kind, to_email, scheduled_at) VALUES (?, ?, ?, ?, 'initial', ?, datetime('now', '-1 minute'))",
    tok, marcus.id, acc.id, tpl.id, 'marcus@northwind.io');
  await queue.processQueue();
  const m = db.get('SELECT status, error FROM messages WHERE token = ?', tok);
  assert.equal(m.status, 'cancelled');
  assert.match(m.error, /active account/);

  // Manual assignment: the handover note goes to the manager only.
  r = await api('POST', `/companies/${co.id}/assign`, { member_id: maya.id });
  assert.equal(r.member.name, 'Maya Chen');
  assert.ok(await waitFor(() => to('maya@').length === 1), 'handover delivered');
  const h = to('maya@')[0];
  assert.equal(h.subject, 'New account for you: Northwind Logistics');
  assert.match(h.html, /stopped all automated email/);
  assert.match(h.html, /https:\/\/crm\.acmefreight\.com\/#\/company\//);
  await new Promise((res) => setTimeout(res, 200));
  assert.equal(to('northwind.io').length, 0, 'nothing ever reached the customer');

  // Contact list and detail expose the managed state for the UI.
  const list = await api('GET', '/contacts?q=northwind');
  assert.ok(list.items.every((x) => x.managed === 1 && x.manager_name === 'Maya Chen'));
  assert.equal((await api('GET', `/contacts/${marcus.id}`)).company.manager_name, 'Maya Chen');

  // A free-mail customer converts from the contact page, with a manager in one step.
  r = await api('POST', `/contacts/${dev.id}/convert`, { member_id: maya.id });
  assert.equal(r.company.name, 'Dev Patel');
  assert.equal(r.member.name, 'Maya Chen');

  // Deactivating the manager: accounts wait for a new manager but stay active and blocked.
  r = await api('PATCH', `/team/${maya.id}`, { active: false });
  assert.equal(r.released, 2);
  const team = await api('GET', '/team');
  assert.equal(team.accounts.length, 2);
  assert.ok(team.accounts.every((a) => !a.account_manager_id));
  assert.equal((await api('POST', '/send', { contact_ids: [marcus.id], template_id: tpl2.id, account_id: acc.id, allow_repeat: true })).queued, 0);
  await assert.rejects(api('POST', `/companies/${co.id}/assign`, { member_id: maya.id }), /inactive/);

  // Stage filter and history.
  assert.equal((await api('GET', '/companies?stage=active')).total, 2);
  const hist = await api('GET', `/companies/${co.id}`);
  assert.deepEqual(hist.assignments.map((a) => [a.member_name, !!a.ended_at]), [['Maya Chen', true]]);
});

test('marking one person Customer makes their whole company the active account, colleagues included', async () => {
  const co = Number(db.run("INSERT INTO companies (name, name_key, domain) VALUES ('Cole Hardwood', 'cole hardwood', 'colehardwood.test')").lastInsertRowid);
  const brian = Number(db.run("INSERT INTO contacts (email, full_name, company_id) VALUES ('brian@colehardwood.test', 'Brian', ?)", co).lastInsertRowid);
  const amy = Number(db.run("INSERT INTO contacts (email, full_name, company_id) VALUES ('amy@colehardwood.test', 'Amy', ?)", co).lastInsertRowid);
  // A colleague added without the company (e.g. from an auto-reply) still belongs to it by their address.
  const ops = Number(db.run("INSERT INTO contacts (email, full_name) VALUES ('ops@colehardwood.test', 'Ops')").lastInsertRowid);
  const other = Number(db.run("INSERT INTO contacts (email, full_name) VALUES ('sam@elsewhere.test', 'Sam')").lastInsertRowid);
  const q = queue.enqueue({ contactIds: [amy], subject: 'Hi', body: 'Hello', scheduledAt: db.sqlTime(new Date(Date.now() + 864e5)) });
  assert.equal(q.queued, 1);

  const r = await api('PATCH', `/contacts/${brian}`, { status: 'customer' });
  assert.equal(r.status, 'customer');
  assert.deepEqual(r.account, { company: 'Cole Hardwood', converted: true, cancelled: 1 });
  assert.equal(db.get('SELECT stage FROM companies WHERE id = ?', co).stage, 'active');
  assert.equal(db.get('SELECT company_id FROM contacts WHERE id = ?', ops).company_id, co);
  assert.equal(db.get('SELECT company_id FROM contacts WHERE id = ?', other).company_id, null);
  for (const id of [amy, ops]) {
    const again = queue.enqueue({ contactIds: [id], subject: 'Hi', body: 'Hello' });
    assert.equal(again.queued, 0);
    assert.match(again.skipped[0].reason, /active account/);
  }
});
