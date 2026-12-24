import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kokal-ins-'));
process.env.DATA_DIR = dir;
process.env.DB_PATH = path.join(dir, 't.sqlite');
process.env.DISABLE_WORKERS = '1';
process.env.KOKAL_NO_DNS = '1';
process.env.KOKAL_NO_AUTH = '1';

let db, ins, server, base;
before(async () => {
  db = await import('../src/db.js');
  ins = await import('../src/insights.js');
  const { createApp } = await import('../src/server.js');
  server = createApp().listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('office days, today\'s sends and checks, and one day in detail for the drill-down', async () => {
  db.setSettings({ shift_timezone: 'America/New_York' });
  assert.deepEqual(ins.localParts('2026-12-24 03:30:00', 'America/New_York'), { date: '2026-12-23', hour: 22 }, 'late evening in New York is still the 23rd');

  const acc = Number(db.run("INSERT INTO mail_accounts (name, from_email, smtp_host) VALUES ('a', 'sales@go.acme.test', 'x')").lastInsertRowid);
  const co = Number(db.run("INSERT INTO companies (name) VALUES ('Acme')").lastInsertRowid);
  const camp = Number(db.run("INSERT INTO campaigns (name) VALUES ('Spring')").lastInsertRowid);
  const msg = (email, sentAt, label, extra = '') => {
    const c = Number(db.run('INSERT INTO contacts (email, first_name, company_id) VALUES (?, ?, ?)', email, email.split('@')[0], co).lastInsertRowid);
    db.run(`INSERT INTO messages (token, campaign_id, contact_id, account_id, to_email, status, label, sent_at${extra ? ', first_opened_at' : ''})
      VALUES (?, ?, ?, ?, ?, 'sent', ?, ?${extra ? ', ?' : ''})`, email, camp, c, acc, email, label, sentAt, ...(extra ? [extra] : []));
  };
  const nowSql = (ms = 0) => new Date(Date.now() + ms).toISOString().replace('T', ' ').slice(0, 19);
  msg('a@x.test', nowSql(-60e3), 'opened', nowSql(-30e3));
  msg('b@x.test', nowSql(-120e3), 'bounced');
  msg('c@x.test', '2026-01-05 15:00:00', 'opened', '2026-01-05 16:00:00');   // long ago
  db.run("INSERT INTO email_checks (email, status, checked_at) VALUES ('a@x.test', 'valid', ?), ('z@x.test', 'invalid', ?), ('w@x.test', 'pending', NULL)", nowSql(-60e3), nowSql(-60e3));

  const t = ins.todayTotals();
  assert.equal(t.sent, 2);
  assert.equal(t.opened, 1);
  assert.equal(t.bounced, 1);
  assert.equal(t.verified, 1);
  assert.equal(t.checked, 2);
  assert.equal(t.invalid, 1);

  const s = ins.dailySeries(30);
  assert.equal(s.days.length, 30);
  assert.equal(s.days.at(-1).d, t.date, 'ends today');
  assert.equal(s.days.at(-1).sent, 2);
  assert.equal(s.days.at(-1).verified, 1);
  assert.equal(s.days.reduce((a, d) => a + d.sent, 0), 2, 'older sends are outside the 30 days');

  const stats = await (await fetch(`${base}/api/stats`)).json();
  assert.equal(stats.today.sent, 2);
  assert.equal(stats.today_date, t.date);

  const day = await (await fetch(`${base}/api/day/${t.date}`)).json();
  assert.equal(day.total, 2);
  const a = day.emails.find((e) => e.email === 'a@x.test');
  assert.equal(a.campaign, 'Spring');
  assert.equal(a.sender, 'go.acme.test');
  assert.equal(a.company, 'Acme');
  assert.equal(a.opened, 1);
  assert.equal(a.response, 'Opened');
  assert.equal(typeof a.hour, 'number');
  assert.equal(day.emails.find((e) => e.email === 'b@x.test').bounced, 1);
  assert.deepEqual(day.checks, { valid: 1, invalid: 1 });
  assert.equal((await fetch(`${base}/api/day/yesterday`)).status, 400);
});
