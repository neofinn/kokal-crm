import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kokal-conn-'));
process.env.DATA_DIR = dir;
process.env.DB_PATH = path.join(dir, 't.sqlite');
process.env.DISABLE_WORKERS = '1';
process.env.KOKAL_NO_AUTH = '1';
process.env.KOKAL_NO_DNS = '1';

// A stand-in for SMTPProvider: the Send Mail API and the bounce report, as documented.
const sent = [];
let answer = 200;
let bounces = [];
const fake = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const body = Buffer.concat(chunks).toString();
  const json = (status, data) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(data)); };
  if (req.method === 'POST' && url.pathname === '/api/send-mail') {
    const field = (n) => body.match(new RegExp(`name="${n}"\\r\\n\\r\\n([\\s\\S]*?)\\r\\n--`))?.[1];
    if (field('token') !== 'tok-123') return json(403, { success: false, data: { message: 'Invalid API token' } });
    if (answer !== 200) return json(answer, { success: false, data: { message: 'Slow down' } });
    sent.push({ to: field('to'), from: field('from'), from_name: field('from_name'), subject: field('subject'), body: field('body') });
    return json(200, { success: 1, message_id: `mid-${sent.length}@smtpprovider.test` });
  }
  if (req.method === 'GET' && (url.pathname === '/api/bounce-report' || url.pathname === '/api/transaction-report')) {
    if (url.searchParams.get('token') !== 'tok-123') return json(403, { success: false, data: { message: 'Invalid API token' } });
    const rows = url.pathname === '/api/bounce-report' ? bounces : [];
    return json(200, { success: true, data: { current_page: 1, per_page: 100, total: rows.length, has_more_pages: false, data: rows } });
  }
  json(404, { success: false });
});

let db, queue, conn, server, base;
before(async () => {
  await new Promise((r) => fake.listen(0, '127.0.0.1', r));
  process.env.KOKAL_SMTPPROVIDER_URL = `http://127.0.0.1:${fake.address().port}`;
  const { createApp } = await import('../src/server.js');
  db = await import('../src/db.js');
  db.setSettings({ shift_start: '00:00', shift_end: '00:00', shift_first_day: '0', shift_last_day: '6', verify_before_send: '0' });
  queue = await import('../src/mail/queue.js');
  conn = await import('../src/mail/connectors.js');
  server = createApp().listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}/api`;
});
after(() => { server?.close(); fake.close(); fs.rmSync(dir, { recursive: true, force: true }); });

const call = async (method, url, body) => {
  const r = await fetch(base + url, { method, headers: { 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
  return { status: r.status, data: await r.json() };
};
const fast = { speed_preset: 'custom', min_delay_sec: 0, max_delay_sec: 0, per_minute: 600, daily_limit: 500, warmup_enabled: false,
  send_days: '0,1,2,3,4,5,6', window_start: '00:00', window_end: '23:59', provider_caps: { microsoft: 500, google: 500, other: 500 } };

test('the connectors list has SMTPProvider (SMTP and HTTPS API) and the usual relays, never on port 25', async () => {
  const { data } = await call('GET', '/connectors');
  const keys = data.map((c) => c.key);
  for (const k of ['smtpprovider', 'smtpprovider_api', 'brevo', 'sendgrid', 'mailgun', 'ses']) assert.ok(keys.includes(k), k);
  assert.equal(data.find((c) => c.key === 'smtpprovider').smtp_host, 'smtp.smtpprovider.com');
  assert.ok(data.every((c) => c.smtp_port !== 25));
});

test('an SMTPProvider API sender: token kept encrypted and hidden, email sent over HTTPS with the API fields', async () => {
  const { data: acc } = await call('POST', '/accounts', { ...fast, provider: 'smtpprovider_api', from_email: 'hello@go1.acme.test', from_name: 'Ana',
    smtp_host: 'app.smtpprovider.com', smtp_port: 443, api_token: 'tok-123' });
  assert.equal(acc.transport, 'smtpprovider');
  assert.equal(acc.connector, 'SMTPProvider Send Mail API');
  assert.equal(acc.api_token, '••••••••', 'never sent back');
  const raw = db.get('SELECT api_token FROM mail_accounts WHERE id = ?', acc.id).api_token;
  assert.ok(raw && !raw.includes('tok-123'), 'stored encrypted');
  const test1 = await call('POST', `/accounts/${acc.id}/test`);
  assert.equal(test1.data.smtp, 'ok');

  const tpl = Number(db.run("INSERT INTO templates (name, subject, body) VALUES ('t', 'Hello {{first_name}}', 'Hi {{first_name}}, a quick one.')").lastInsertRowid);
  const c = Number(db.run("INSERT INTO contacts (email, first_name) VALUES ('lee@client.test', 'Lee')").lastInsertRowid);
  queue.enqueue({ contactIds: [c], templateId: tpl, accountId: acc.id });
  queue.resetPacing();
  await queue.processQueue();
  const m = db.get('SELECT * FROM messages WHERE contact_id = ?', c);
  assert.equal(m.status, 'sent', m.error || '');
  assert.equal(sent.length, 1);
  assert.deepEqual([sent[0].to, sent[0].from, sent[0].from_name, sent[0].subject], ['lee@client.test', 'hello@go1.acme.test', 'Ana', 'Hello Lee']);
  assert.match(sent[0].body, /Hi Lee, a quick one/);

  // A refused token pauses the sender and keeps the email, rather than failing every email one by one.
  db.run("UPDATE mail_accounts SET api_token = ? WHERE id = ?", (await import('../src/crypto.js')).encrypt('wrong'), acc.id);
  const c2 = Number(db.run("INSERT INTO contacts (email) VALUES ('kim@client.test')").lastInsertRowid);
  queue.enqueue({ contactIds: [c2], templateId: tpl, accountId: acc.id });
  queue.resetPacing();
  await queue.processQueue();
  const m2 = db.get('SELECT * FROM messages WHERE contact_id = ?', c2);
  assert.equal(m2.status, 'queued');
  assert.match(m2.error, /refused the API token/);
  assert.ok(db.get('SELECT paused_until FROM mail_accounts WHERE id = ?', acc.id).paused_until, 'sender paused');
  const bad = await call('POST', `/accounts/${acc.id}/test`);
  assert.match(bad.data.smtp, /refused the API token/);
});

test('bounces in the SMTPProvider report are labelled, suppressed, and read once', async () => {
  const { data: acc } = await call('POST', '/accounts', { ...fast, provider: 'smtpprovider', from_email: 'hi@go2.acme.test', smtp_host: 'smtp.smtpprovider.com',
    smtp_port: 587, smtp_user: 'u', smtp_pass: 'p', api_token: 'tok-123' });
  assert.equal(acc.transport, 'smtp', 'the SMTP relay sends over SMTP');
  const c = Number(db.run("INSERT INTO contacts (email) VALUES ('gone@client.test')").lastInsertRowid);
  const mid = Number(db.run(`INSERT INTO messages (token, contact_id, account_id, to_email, status, label, sent_at)
    VALUES ('b1', ?, ?, 'gone@client.test', 'sent', 'sent', datetime('now', '-1 hour'))`, c, acc.id).lastInsertRowid);
  bounces = [{ id: 1, recipient: 'Gone@client.test', status: 'bounced', bounce_reason: '550 5.1.1 user unknown', bounce_cat: 'bad-mailbox' }];
  assert.equal(await conn.syncBounces(), 1);
  assert.equal(db.get('SELECT label FROM messages WHERE id = ?', mid).label, 'bounced');
  assert.ok(db.get("SELECT 1 FROM suppressions WHERE email = 'gone@client.test'"));
  assert.equal(await conn.syncBounces(), 0, 'not twice');
  assert.ok(db.get('SELECT bounce_sync_at FROM mail_accounts WHERE id = ?', acc.id).bounce_sync_at);
});

test('editing a sender on Kokal\'s own mail server never turns it into SMTP', async () => {
  const id = Number(db.run("INSERT INTO mail_accounts (name, from_email, smtp_host, transport) VALUES ('d', 'x@go3.acme.test', 'kokal', 'direct')").lastInsertRowid);
  const { data } = await call('PUT', `/accounts/${id}`, { provider: '', signature: 'Best' });
  assert.equal(data.transport, 'direct');
});
