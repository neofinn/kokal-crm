import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SMTPServer } from 'smtp-server';
import { simpleParser } from 'mailparser';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kokal-test-'));
process.env.DATA_DIR = dir;
process.env.DB_PATH = path.join(dir, 'test.sqlite');
process.env.DISABLE_WORKERS = '1';
process.env.KOKAL_NO_DNS = '1';
process.env.PUBLIC_URL = 'http://track.test';
process.env.KOKAL_NO_AUTH = '1';

const received = [];
let smtp, server, base;
let db, queue, inbox, lifecycle;

before(async () => {
  smtp = new SMTPServer({
    authOptional: true, disabledCommands: ['STARTTLS'],
    onRcptTo(addr, s, cb) { return /reject/.test(addr.address) ? cb(Object.assign(new Error('5.1.1 User unknown'), { responseCode: 550 })) : cb(); },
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
  inbox = await import('../src/mail/inbox.js');
  lifecycle = await import('../src/mail/lifecycle.js');
  server = createApp().listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => { (await import('../src/mail/sender.js')).closeTransports(); server?.close(); smtp?.close(); fs.rmSync(dir, { recursive: true, force: true }); });

const api = async (method, url, body) => {
  const r = await fetch(base + url, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json();
  if (!r.ok) throw new Error(`${method} ${url}: ${j.error}`);
  return j;
};

async function drain() {
  // per_minute is high in the test account so the queue empties quickly
  for (let i = 0; i < 20; i++) {
    await queue.processQueue();
    if (!db.get("SELECT 1 FROM messages WHERE status IN ('queued','sending') AND scheduled_at <= datetime('now')")) return;
    await new Promise((r) => setTimeout(r, 30));
  }
}

test('import → group by company → one-click send → tracking → auto-reply handling', async () => {
  const account = await api('POST', '/api/accounts', {
    name: 'Test', from_name: 'Sam Sender', from_email: 'sam@kokal.test', smtp_host: '127.0.0.1',
    smtp_port: smtp.server.address().port, smtp_secure: false, per_minute: 6000, daily_limit: 1000,
    speed_preset: 'custom', min_delay_sec: 0, max_delay_sec: 0, window_start: '00:00', window_end: '23:59', send_days: '0,1,2,3,4,5,6',
    warmup_enabled: false, provider_caps: { microsoft: 1000, google: 1000, other: 1000 },
  });
  const tpl = await api('POST', '/api/templates', { name: 'Intro', subject: 'Quick idea for {{company}}', body: 'Hi {{first_name|there}},\n\nSaw that you are {{title}} at {{company}}. Details: https://kokal.test/deck?a=1&b=2\n\nCheers' });

  // --- upload a messy CSV
  const csv = [
    'Full Name;E-mail Address;Job Title;Organisation;Website;Mobile',
    'JOHN SMITH;john@acme.com;CTO;Acme Inc;https://www.acme.com;+1 555 0100',
    'Jane Roe;jane@acme.com;VP Sales;ACME, Inc.;;',
    'No Email Person;;CEO;Nothing Ltd;;',
    'Bob Gone;bob@acme.com;Engineer;Acme;;',
    'Rita Reject;reject@beta.io;Founder;Beta;beta.io;',
    'Pat Free;pat@gmail.com;Consultant;;;',
    'John Again;JOHN@acme.com;;;;+1 555 0199',
  ].join('\n');
  const fd = new FormData();
  fd.append('file', new Blob([csv]), 'leads.csv');
  const prev = await (await fetch(`${base}/api/import/preview`, { method: 'POST', body: fd })).json();
  assert.equal(prev.total, 7);
  assert.equal(prev.mapping['E-mail Address'], 'contact.email');
  assert.equal(prev.mapping['Organisation'], 'company.name');
  assert.equal(prev.mapping['Job Title'], 'contact.title');
  // the preview says what will be saved: 5 people, 1 without email, 1 repeat, companies acme.com, beta.io (gmail is no company)
  assert.deepEqual(prev.summary, { rows: 7, new: 5, existing: 0, companies: 2, no_email: 1, repeats: 1, suppressed: 0, with_timezone: 0 });
  db.run("INSERT INTO suppressions (email, reason) VALUES ('pat@gmail.com', 'test')");
  const noEmailCol = { ...prev.mapping, 'E-mail Address': 'ignore' };
  assert.equal((await api('POST', '/api/import/summary', { upload_id: prev.upload_id, mapping: noEmailCol })).no_email, 7);
  assert.equal((await api('POST', '/api/import/summary', { upload_id: prev.upload_id, mapping: prev.mapping })).suppressed, 1);
  db.run("DELETE FROM suppressions WHERE email = 'pat@gmail.com'");

  const imp = await api('POST', '/api/import/commit', { upload_id: prev.upload_id, mapping: prev.mapping, list_name: 'Leads', send_template_id: tpl.id, account_id: account.id });
  assert.equal(imp.created, 5);
  assert.equal(imp.skipped.length, 2); // no email + duplicate john
  assert.equal(imp.send.queued, 5);

  const acme = db.get("SELECT * FROM companies WHERE domain = 'acme.com'");
  assert.equal(acme.name, 'Acme Inc');
  assert.equal(db.get('SELECT COUNT(*) n FROM contacts WHERE company_id = ?', acme.id).n, 3);
  assert.equal(db.get("SELECT company_id FROM contacts WHERE email = 'pat@gmail.com'").company_id, null);
  const john = db.get("SELECT * FROM contacts WHERE email = 'john@acme.com'");
  assert.equal(john.first_name, 'John');
  assert.equal(john.mobile, '+1 555 0100'); // kept first value, didn't overwrite

  // --- send
  await drain();
  assert.equal(received.length, 4); // reject@ refused at RCPT
  const toJohn = received.find((m) => m.to.value[0].address === 'john@acme.com');
  assert.equal(toJohn.subject, 'Quick idea for Acme Inc');
  assert.match(toJohn.html, /Hi John,/);
  assert.match(toJohn.html, /http:\/\/track\.test\/t\/o\/[a-f0-9]{24}\.gif/);
  assert.match(toJohn.headerLines.find((l) => l.key === 'list-unsubscribe').line, /track\.test\/u\//);
  assert.equal(db.get("SELECT label FROM messages WHERE to_email = 'reject@beta.io'").label, 'bounced');
  assert.equal(db.get("SELECT status FROM contacts WHERE email = 'reject@beta.io'").status, 'bounced');

  // --- open + click tracking
  const jm = db.get("SELECT * FROM messages WHERE to_email = 'john@acme.com'");
  db.run("UPDATE messages SET sent_at = datetime('now', '-1 minute') WHERE id = ?", jm.id); // not a scanner pre-fetch
  await fetch(`${base}/t/o/${jm.token}.gif`, { headers: { 'User-Agent': 'Mozilla/5.0' } });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(db.get('SELECT label FROM messages WHERE id = ?', jm.id).label, 'opened');
  const link = toJohn.html.match(/href="(http:\/\/track\.test\/t\/c\/[^"]+)"/)[1].replace('http://track.test', base);
  const click = await fetch(link, { redirect: 'manual' });
  assert.equal(click.status, 302);
  assert.equal(click.headers.get('location'), 'https://kokal.test/deck?a=1&b=2');
  const evil = await fetch(`${base}/t/c/${jm.token}?u=${encodeURIComponent('https://evil.test')}`, { redirect: 'manual' });
  assert.equal(evil.status, 404);

  // --- out-of-office reply from John naming a colleague
  const acc = db.get('SELECT * FROM mail_accounts WHERE id = ?', account.id);
  const oooRaw = `From: John Smith <john@acme.com>\r\nTo: sam@kokal.test\r\nSubject: Automatic reply: ${toJohn.subject}\r\nAuto-Submitted: auto-replied\r\n` +
    `In-Reply-To: ${toJohn.messageId}\r\nMessage-ID: <ooo1@acme.com>\r\nDate: ${new Date().toUTCString()}\r\n\r\n` +
    'I am out of the office until 2099-01-01... just kidding, I will be back on ' + new Date(Date.now() + 10 * 864e5).toDateString() +
    '.\r\nFor anything urgent please contact Mary Major (mary.major@acme.com).\r\n';
  const r1 = inbox.handleInbound(await simpleParser(oooRaw), oooRaw, acc);
  assert.equal(r1.classification.type, 'out_of_office');
  assert.equal(r1.message_id, jm.id);
  assert.equal(db.get('SELECT label FROM messages WHERE id = ?', jm.id).label, 'auto_reply');
  const mary = db.get("SELECT * FROM contacts WHERE email = 'mary.major@acme.com'");
  assert.ok(mary, 'alternate contact created');
  assert.equal(mary.company_id, acme.id);
  assert.equal(mary.first_name, 'Mary');
  assert.equal(mary.referred_by_contact_id, john.id);
  assert.ok(db.get("SELECT 1 FROM messages WHERE contact_id = ? AND kind = 'referral' AND status = 'queued'", mary.id));
  const follow = db.get("SELECT * FROM messages WHERE contact_id = ? AND kind = 'return_followup'", john.id);
  assert.ok(follow && follow.scheduled_at > db.sqlTime(), 'follow-up scheduled for after return');
  // same email processed twice is ignored
  assert.equal(inbox.handleInbound(await simpleParser(oooRaw), oooRaw, acc), null);

  await drain();
  const toMary = received.find((m) => m.to.value[0].address === 'mary.major@acme.com');
  assert.match(toMary.html, /Hi Mary,/);

  // --- human reply from Jane cancels her pending follow-ups and marks replied
  const janeMsg = db.get("SELECT * FROM messages WHERE to_email = 'jane@acme.com'");
  const replyRaw = `From: Jane <jane@acme.com>\r\nTo: sam@kokal.test\r\nSubject: Re: hi\r\nIn-Reply-To: <kokal.${janeMsg.token}@kokal.test>\r\nMessage-ID: <r1@acme.com>\r\n\r\nSounds great, let's talk Thursday.\r\n`;
  inbox.handleInbound(await simpleParser(replyRaw), replyRaw, acc);
  assert.equal(db.get('SELECT label FROM messages WHERE id = ?', janeMsg.id).label, 'replied');
  assert.equal(db.get("SELECT status FROM contacts WHERE email = 'jane@acme.com'").status, 'interested');

  // --- an async bounce (DSN) for Bob
  const bobMsg = db.get("SELECT * FROM messages WHERE to_email = 'bob@acme.com'");
  const dsn = fs.readFileSync(new URL('./fixtures/bounce.eml', import.meta.url), 'utf8')
    .replaceAll('nobody@acme.com', 'bob@acme.com').replace('0123456789abcdef01234567', bobMsg.token);
  inbox.handleInbound(await simpleParser(dsn), dsn, acc);
  assert.equal(db.get('SELECT label FROM messages WHERE id = ?', bobMsg.id).label, 'bounced');
  assert.ok(db.get("SELECT 1 FROM suppressions WHERE email = 'bob@acme.com'"));

  // --- unsubscribe via one-click POST
  const patMsg = db.get("SELECT * FROM messages WHERE to_email = 'pat@gmail.com'");
  await fetch(`${base}/u/${patMsg.token}`, { method: 'POST' });
  assert.equal(db.get("SELECT status FROM contacts WHERE email = 'pat@gmail.com'").status, 'unsubscribed');

  // --- one click "send to whole list" again skips suppressed + already-emailed
  const again = await api('POST', '/api/send', { template_id: tpl.id, filter: { list_id: imp.list_id } });
  assert.equal(again.queued, 0);
  assert.ok(again.skipped.length >= 4);

  // --- time-based labels
  const ign = db.get("SELECT * FROM messages WHERE to_email = 'mary.major@acme.com'");
  db.run("UPDATE messages SET sent_at = datetime('now', '-10 days') WHERE id = ?", ign.id);
  db.run("UPDATE messages SET sent_at = datetime('now', '-10 days') WHERE id = ?", jm.id);
  const s = lifecycle.sweep();
  assert.equal(s.ignored, 1);
  assert.equal(db.get('SELECT label FROM messages WHERE id = ?', ign.id).label, 'ignored');
  assert.equal(db.get('SELECT label FROM messages WHERE id = ?', jm.id).label, 'auto_reply'); // not downgraded

  const stats = await api('GET', '/api/stats');
  assert.equal(stats.contacts, 6);
  assert.ok(stats.sent >= 5);
  // the dashboard's week comparison, senders and latest campaigns
  const total = db.get('SELECT COUNT(*) n FROM messages WHERE sent_at IS NOT NULL').n;
  const older = db.get("SELECT COUNT(*) n FROM messages WHERE sent_at < datetime('now','-7 days') AND sent_at >= datetime('now','-14 days')").n;
  assert.equal(stats.week.last.sent, older);
  assert.equal(stats.week.this.sent + stats.week.last.sent, total);
  assert.ok(stats.week.this.open_rate >= 0 && stats.week.this.open_rate <= 1);
  assert.ok(stats.senders.length >= 1);
  for (const s of stats.senders) assert.ok(s.from_email && typeof s.allowance === 'number' && typeof s.sent_today === 'number');
  assert.ok(stats.campaigns.length >= 1 && 'sent' in stats.campaigns[0] && 'replied' in stats.campaigns[0]);
  assert.equal(typeof stats.handled_auto, 'number');

  // --- an auto-reply filed as "nothing to do" that says the address is dead is filed again: stop, and email the address it gives
  const dead = Number(db.run(`INSERT INTO inbound (account_id, message_id, contact_id, from_email, subject, classification, snippet, alternate_emails, received_at)
    VALUES (?, ?, ?, 'john@acme.com', 'New email address Re: hi', 'auto_reply', ?, ?, datetime('now'))`, acc.id, jm.id, john.id,
  'This email address will no longer be responded to. Please contact Acme at 555-0100 or email info@acme.com for more information.',
  JSON.stringify([{ email: 'info@acme.com', name: '', score: 2 }])).lastInsertRowid);
  assert.equal(inbox.refileDeadAddresses(), 1);
  const refiled = db.get('SELECT * FROM inbound WHERE id = ?', dead);
  assert.equal(refiled.classification, 'left_company');
  assert.match(refiled.actions, /stopped emailing john@acme\.com; queued email to alternate info@acme\.com/);
  assert.equal(db.get("SELECT status FROM contacts WHERE email = 'john@acme.com'").status, 'left_company');
  const info = db.get("SELECT * FROM contacts WHERE email = 'info@acme.com'");
  assert.equal(info.company_id, acme.id);
  assert.ok(db.get("SELECT 1 FROM messages WHERE contact_id = ? AND kind = 'referral' AND status = 'queued'", info.id));
  assert.equal(inbox.refileDeadAddresses(), 0, 'only once');
});
