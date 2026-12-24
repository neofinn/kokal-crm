import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ExcelJS from 'exceljs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kokal-resp-'));
process.env.DATA_DIR = dir;
process.env.DB_PATH = path.join(dir, 't.sqlite');
process.env.DISABLE_WORKERS = '1';
process.env.KOKAL_NO_DNS = '1';
process.env.KOKAL_NO_AUTH = '1';

let db, resp, server, base;
before(async () => {
  db = await import('../src/db.js');
  resp = await import('../src/responses.js');
  const { createApp } = await import('../src/server.js');
  server = createApp().listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
  seed();
});
after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

let n = 0;
function seed() {
  const co = Number(db.run("INSERT INTO companies (name, domain, industry, size, location) VALUES ('Acme Freight', 'acme.test', 'Logistics', '51-200', 'Chicago')").lastInsertRowid);
  const cid = Number(db.run("INSERT INTO campaigns (name) VALUES ('Spring push')").lastInsertRowid);
  const other = Number(db.run("INSERT INTO campaigns (name) VALUES ('Other')").lastInsertRowid);
  const contact = (email, first) => Number(db.run('INSERT INTO contacts (email, first_name, last_name, title, company_id) VALUES (?, ?, ?, ?, ?)', email, first, 'Smith', 'Buyer', co).lastInsertRowid);
  const msg = (email, label, extra = {}) => {
    const c = contact(email, email.split('@')[0]);
    const v = { token: `t${++n}`, campaign_id: extra.campaign || cid, contact_id: c, to_email: email, subject: 'Quick question', status: 'sent', label,
      kind: extra.kind || 'initial', step: extra.step || 0, parent_id: extra.parent || null, sent_at: '2026-12-01 10:00:00', open_count: extra.opens || 0 };
    const k = Object.keys(v);
    return Number(db.run(`INSERT INTO messages (${k}) VALUES (${k.map(() => '?')})`, ...k.map((x) => v[x])).lastInsertRowid);
  };
  const inbound = (m, cls, extra = {}) => db.run(`INSERT INTO inbound (message_id, rfc_message_id, classification, sentiment, snippet, return_date, received_at)
    VALUES (?, ?, ?, ?, ?, ?, '2026-12-02 09:00:00')`, m, `<in${++n}@x>`, cls, extra.sentiment || null, extra.snippet || null, extra.back || null);

  inbound(msg('ann@acme.test', 'replied'), 'reply', { sentiment: 'positive', snippet: 'Yes, call me' });
  msg('bob@acme.test', 'opened_no_reply', { opens: 3 });
  const ooo = msg('cat@acme.test', 'auto_reply');
  inbound(ooo, 'out_of_office', { back: '2026-12-20', snippet: 'Away, ask dan@acme.test' });
  msg('dan@acme.test', 'replied', { kind: 'referral', parent: ooo });
  msg('cat2@acme.test', 'sent', { kind: 'return_followup', parent: ooo });
  const auto = msg('eve@acme.test', 'auto_reply');
  inbound(auto, 'auto_reply', { snippet: 'Ticket #1 received' });
  msg('fay@acme.test', 'opened', { kind: 'referral', parent: auto });
  msg('gus@acme.test', 'ignored', { kind: 'followup', step: 3 });
  msg('hal@acme.test', 'bounced');
  msg('ivy@acme.test', 'opened', { campaign: other });
  db.run("INSERT INTO messages (token, campaign_id, to_email, status, label) VALUES ('q1', ?, 'queued@acme.test', 'queued', 'queued')", cid);
}

test('responses: each email sent, bundled by response and by email type, with contact and company', () => {
  const rows = resp.responseRows();
  const by = Object.fromEntries(rows.map((r) => [r.email, r]));
  assert.equal(rows.length, 10, 'queued emails are left out');
  assert.equal(by['ann@acme.test'].response, 'Replied');
  assert.equal(by['ann@acme.test'].detail, 'Positive');
  assert.equal(by['ann@acme.test'].response_text, 'Yes, call me');
  assert.equal(by['ann@acme.test'].company, 'Acme Freight');
  assert.equal(by['ann@acme.test'].industry, 'Logistics');
  assert.equal(by['ann@acme.test'].title, 'Buyer');
  assert.equal(by['bob@acme.test'].response, 'Opened');
  assert.equal(by['bob@acme.test'].detail, 'Opened, no reply');
  assert.equal(by['cat@acme.test'].response, 'Out of office');
  assert.equal(by['cat@acme.test'].back_on, '2026-12-20');
  assert.equal(by['eve@acme.test'].response, 'Auto-reply');
  assert.equal(by['dan@acme.test'].type, 'Referral from an out-of-office reply');
  assert.equal(by['dan@acme.test'].referred_by, 'cat@acme.test');
  assert.equal(by['fay@acme.test'].type, 'Referral from an auto-reply');
  assert.equal(by['cat2@acme.test'].type, 'Follow-up after out of office');
  assert.equal(by['gus@acme.test'].type, 'Follow-up');
  assert.equal(by['gus@acme.test'].step, '3rd follow-up');
  assert.equal(by['gus@acme.test'].response, 'No response');
  assert.equal(by['hal@acme.test'].response, 'Bounced or blocked');

  const cid = db.get("SELECT id FROM campaigns WHERE name = 'Spring push'").id;
  assert.equal(resp.responseRows({ campaign: cid }).length, 9, 'one campaign');
  assert.deepEqual(resp.responseRows({ responses: ['opened'] }).map((r) => r.email).sort(), ['bob@acme.test', 'fay@acme.test', 'ivy@acme.test']);
  assert.deepEqual(resp.responseRows({ types: ['referral_ooo', 'referral_auto'] }).map((r) => r.email).sort(), ['dan@acme.test', 'fay@acme.test']);
});

test('responses download: Excel has a summary and a sheet per response and type; CSV is safe in a spreadsheet', async () => {
  const x = await fetch(`${base}/api/responses.xlsx`);
  assert.equal(x.status, 200);
  assert.match(x.headers.get('content-disposition'), /kokal-responses-.*\.xlsx/);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(Buffer.from(await x.arrayBuffer()));
  const names = wb.worksheets.map((w) => w.name);
  for (const s of ['Summary', 'All responses', 'Replied', 'Opened', 'Out of office', 'Auto-reply', 'No response', 'Bounced or blocked',
    'Follow-ups', 'Referrals - out of office', 'Referrals - auto-reply', 'Back-in-office follow-ups']) assert.ok(names.includes(s), s);
  assert.ok(!names.includes('Unsubscribed'), 'empty categories get no sheet');
  assert.equal(wb.getWorksheet('Opened').rowCount, 4);
  assert.equal(wb.getWorksheet('Opened').getRow(1).getCell(1).value, 'Response');

  const opts = await (await fetch(`${base}/api/responses/options`)).json();
  assert.ok(opts.responses.some((r) => r.key === 'out_of_office') && opts.types.some((t) => t.key === 'referral_ooo'));

  db.run("UPDATE contacts SET title = '=HYPERLINK(\"x\")' WHERE email = 'ann@acme.test'");
  const c = await fetch(`${base}/api/responses.csv?responses=replied&types=outreach`);
  const text = await c.text();
  const lines = text.replace(/^\ufeff/, '').split('\n');
  assert.match(lines[0], /^Response,Detail,Email type/);
  assert.equal(lines.length, 2, 'only replied first emails');
  assert.match(lines[1], /"'=HYPERLINK\(""x""\)"/, 'a formula is written as text');
  assert.equal((await fetch(`${base}/api/responses.pdf`)).status, 404);
});

test('responses download: pick the columns; addresses for the contact and the company', async () => {
  db.run("UPDATE contacts SET city = 'Austin', state = 'TX', country = 'United States' WHERE email = 'bob@acme.test'");
  db.run("UPDATE companies SET location = '1 Main St, Chicago, IL 60601, United States' WHERE name = 'Acme Freight'");
  const bob = resp.responseRows({ responses: ['opened'] }).find((r) => r.email === 'bob@acme.test');
  assert.equal(bob.address, 'Austin, TX, United States', 'put together from city, state and country');
  assert.equal(bob.company_address, '1 Main St, Chicago, IL 60601, United States');

  const text = await (await fetch(`${base}/api/responses.csv?responses=opened&columns=company,email,first_name,address`)).text();
  const lines = text.replace(/^\ufeff/, '').split('\n');
  assert.equal(lines[0], 'First name,Email,Company,Address', 'in the usual order');
  assert.ok(lines.includes('bob,bob@acme.test,Acme Freight,"Austin, TX, United States"'));
  const opts = await (await fetch(`${base}/api/responses/options`)).json();
  assert.ok(opts.columns.find((c) => c.key === 'company_address').on, 'addresses are ticked by default');
  assert.equal(opts.columns.find((c) => c.key === 'linkedin').on, false);
});

test('periods are the office\'s days: today, yesterday, last 7 and 30 days', () => {
  const now = new Date('2026-12-23T02:30:00Z');   // still 22 December in New York
  assert.deepEqual(resp.periodRange('today', 'America/New_York', now), { from: '2026-12-22 05:00:00', to: null });
  assert.deepEqual(resp.periodRange('yesterday', 'America/New_York', now), { from: '2026-12-21 05:00:00', to: '2026-12-22 05:00:00' });
  assert.deepEqual(resp.periodRange('7d', 'UTC', now), { from: '2026-12-17 00:00:00', to: null });
  assert.deepEqual(resp.periodRange('today', 'Asia/Kolkata', now), { from: '2026-12-22 18:30:00', to: null });
  assert.equal(resp.periodRange('', 'UTC', now), null);
  assert.equal(resp.periodRange('today', 'Not/AZone', now).from, '2026-12-23 00:00:00', 'a bad zone falls back to UTC');
});

test('today\'s sends, and the address checks list with results, contact and company', async () => {
  db.setSettings({ shift_timezone: 'UTC' });
  db.run("UPDATE messages SET sent_at = datetime('now', '-60 days')");
  db.run("UPDATE messages SET sent_at = datetime('now') WHERE to_email = 'ann@acme.test'");
  assert.deepEqual(resp.responseRows({ period: 'today' }).map((r) => r.email), ['ann@acme.test']);
  assert.equal(resp.responseRows({ period: '30d' }).length, 1, 'the rest were sent two months ago');

  db.run("INSERT INTO email_checks (email, status, reason, checked_at) VALUES ('ann@acme.test', 'valid', 'accepted', datetime('now'))");
  db.run("INSERT INTO email_checks (email, status, reason, checked_at) VALUES ('nope@acme.test', 'invalid', 'mailbox_missing', datetime('now'))");
  db.run("INSERT INTO email_checks (email, status, reason, checked_at) VALUES ('bob@acme.test', 'valid', 'accepted', datetime('now', '-3 days'))");
  db.run("INSERT INTO email_checks (email, status) VALUES ('later@acme.test', 'pending')");
  const today = resp.checkRows({ period: 'today' });
  assert.deepEqual(today.map((r) => r.email).sort(), ['ann@acme.test', 'nope@acme.test'], 'checked today, not still waiting');
  const ann = today.find((r) => r.email === 'ann@acme.test');
  assert.equal(ann.result, 'Verified');
  assert.equal(ann.company, 'Acme Freight');
  assert.equal(ann.emailed, 'Yes');
  assert.deepEqual(resp.checkRows({ period: '7d', results: ['valid'] }).map((r) => r.email).sort(), ['ann@acme.test', 'bob@acme.test']);

  const text = await (await fetch(`${base}/api/address-checks.csv?period=today&results=valid`)).text();
  const lines = text.replace(/^\ufeff/, '').split('\n');
  assert.match(lines[0], /^Result,Why,Checked,Emailed/);
  assert.equal(lines.length, 2);
  assert.match(lines[1], /^Verified,The mail server confirmed this address,/);
  const x = await fetch(`${base}/api/address-checks.xlsx?period=7d`);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(Buffer.from(await x.arrayBuffer()));
  assert.deepEqual(wb.worksheets.map((w) => w.name), ['Summary', 'All checks', 'Verified', "Doesn't exist"]);
  const sent = await (await fetch(`${base}/api/responses.csv?period=today`)).text();
  assert.equal(sent.trim().split('\n').length, 2, 'responses download takes the period too');
});

test('chosen dates, and "Since the last download" never gives the same rows twice', async () => {
  db.setSettings({ shift_timezone: 'UTC', last_download_responses: '' });
  assert.deepEqual(resp.dateRange('2026-12-01', '2026-12-03', 'UTC'), { from: '2026-12-01 00:00:00', to: '2026-12-04 00:00:00' }, 'both days included');
  assert.deepEqual(resp.dateRange('2026-12-03', '2026-12-01', 'UTC'), { from: '2026-12-01 00:00:00', to: '2026-12-04 00:00:00' }, 'swapped dates are put right');
  assert.deepEqual(resp.dateRange('2026-12-01', '', 'Asia/Kolkata'), { from: '2026-11-30 18:30:00', to: null });
  assert.equal(resp.dateRange('', 'nonsense', 'UTC'), null);

  db.run("UPDATE messages SET sent_at = '2026-11-10 10:00:00'");
  db.run("UPDATE messages SET sent_at = '2026-11-12 10:00:00' WHERE to_email = 'ann@acme.test'");
  const rows = async (q) => (await (await fetch(`${base}/api/responses.csv?columns=email&${q}`)).text()).replace(/^\ufeff/, '').split('\n').slice(1).filter(Boolean);
  assert.deepEqual(await rows('period=custom&from=2026-11-12&to=2026-11-12'), ['ann@acme.test']);

  const first = await rows('period=since_last');
  assert.equal(first.length, 10, 'the first time, everything');
  assert.deepEqual(await rows('period=since_last'), [], 'nothing new since');
  db.run("UPDATE messages SET sent_at = datetime('now') WHERE to_email = 'bob@acme.test'");
  await new Promise((r) => setTimeout(r, 1100));
  assert.deepEqual(await rows('period=since_last'), ['bob@acme.test'], 'only what was sent after');
  const mark = db.getSettings().last_download_responses;
  await rows('period=custom&from=2026-11-01&to=2026-11-30');
  await rows('period=today');
  assert.equal(db.getSettings().last_download_responses, mark, 'a chosen day or dates do not move it');
  const opts = await (await fetch(`${base}/api/responses/options`)).json();
  assert.ok(opts.last_download.responses);
  assert.ok(opts.periods.some((p) => p.key === 'custom') && opts.periods.some((p) => p.key === 'since_last'));
});
