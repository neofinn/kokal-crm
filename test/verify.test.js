// Email verification before sending, and the prospect scout that finds addresses by name + company domain.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SMTPServer } from 'smtp-server';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kokal-verify-'));
process.env.DATA_DIR = dir;
process.env.DB_PATH = path.join(dir, 't.sqlite');
process.env.DISABLE_WORKERS = '1';
process.env.KOKAL_NO_DNS = '1';
process.env.KOKAL_TEST_NO_GAP = '1';

// A company mail server that knows a few mailboxes and refuses the rest, like Gmail or Microsoft 365.
const MAILBOXES = new Set(['jane.doe@acme.test', 'bob@acme.test', 'lee.smith@acme.test']);
let catchAll = false;
const asked = [];
let smtp, db, verify, scout;
before(async () => {
  smtp = new SMTPServer({
    authOptional: true, disabledCommands: ['STARTTLS'],
    onRcptTo(addr, s, cb) {
      asked.push(addr.address);
      if (catchAll || MAILBOXES.has(addr.address)) return cb();
      cb(Object.assign(new Error('5.1.1 The email account that you tried to reach does not exist'), { responseCode: 550 }));
    },
    onData(stream, s, cb) { stream.resume(); stream.on('end', () => cb()); },
  });
  await new Promise((r) => smtp.listen(0, '127.0.0.1', r));
  process.env.KOKAL_MX_OVERRIDE = `127.0.0.1:${smtp.server.address().port}`;
  db = await import('../src/db.js');
  db.setSettings({ verify_hours: 'any' });   // the off-hours rule has its own test
  verify = await import('../src/verify.js');
  scout = await import('../src/scout.js');
});
after(() => { smtp.close(); delete process.env.KOKAL_MX_OVERRIDE; fs.rmSync(dir, { recursive: true, force: true }); });

test('quick checks: syntax, throwaway domains, role addresses', () => {
  assert.deepEqual(verify.quickCheck('not an email'), { status: 'invalid', reason: 'bad_syntax' });
  assert.deepEqual(verify.quickCheck('x@mailinator.com'), { status: 'invalid', reason: 'disposable' });
  assert.equal(verify.quickCheck('jane@acme.test'), null, 'needs the mail server');
  assert.equal(verify.isRole('info@acme.test'), true);
  assert.equal(verify.isRole('jane@acme.test'), false);
});

test('what a mail server answer means', () => {
  assert.equal(verify.readAnswer({ code: 250 }).status, 'valid');
  assert.equal(verify.readAnswer({ code: 550, text: '5.1.1 user unknown' }).status, 'invalid');
  assert.equal(verify.readAnswer({ code: 550, text: '5.4.1 Recipient address rejected: Access denied' }).status, 'invalid');
  assert.equal(verify.readAnswer({ code: 451, text: 'try later' }).status, 'retry');
  assert.equal(verify.readAnswer({ code: 554, text: '5.7.1 Service unavailable; client host blocked using Spamhaus' }).status, 'retry', 'a block on us says nothing about the address');
});

test('the mail server confirms an address, refuses a missing one, and a catch-all domain can\'t be confirmed', async () => {
  assert.equal((await verify.verifyEmail('jane.doe@acme.test')).status, 'valid');
  assert.deepEqual(await verify.verifyEmail('nobody@acme.test').then((r) => [r.status, r.reason]), ['invalid', 'mailbox_missing']);
  assert.ok(asked.some((a) => /^kx[0-9a-f]+q@acme\.test$/.test(a)), 'asked about a made-up address to spot catch-all');
  catchAll = true;
  db.run('DELETE FROM domain_checks');
  assert.equal((await verify.verifyEmail('anyone@acme.test')).status, 'catch_all');
  catchAll = false;
  db.run('DELETE FROM domain_checks');
});

test('only confirmed addresses are emailed: missing ones are cancelled, unconfirmed ones held until sent anyway', async () => {
  db.setSettings({ verify_before_send: 'verified' });
  assert.equal(verify.sendGate('lee.smith@acme.test'), 'wait', 'not checked yet');
  verify.requestChecks(['ghost@acme.test', 'maybe@other.test']);
  db.run("INSERT INTO domain_checks (domain, catch_all, checked_at) VALUES ('other.test', 1, datetime('now'))");
  for (let i = 0; i < 3; i++) await verify.verifyRound({ max: 5 });
  assert.equal(verify.sendGate('lee.smith@acme.test'), 'send');
  assert.match(verify.sendGate('ghost@acme.test').cancel, /does not exist/);
  assert.match(verify.sendGate('maybe@other.test').hold, /accepts any address/);
  db.setSettings({ verify_before_send: 'not_invalid' });
  assert.equal(verify.sendGate('maybe@other.test'), 'send', 'skip-invalid mode sends unconfirmed ones');
  assert.ok(verify.sendGate('ghost@acme.test').cancel);
  db.setSettings({ verify_before_send: 'verified' });
  verify.sendHeldAnyway(['maybe@other.test']);
  assert.equal(verify.sendGate('maybe@other.test'), 'send', 'sent anyway when a person chose to');
  db.setSettings({ verify_before_send: 'off' });
});

test('the queue holds back emails to unconfirmed addresses and cancels ones that don\'t exist', async () => {
  db.setSettings({ verify_before_send: 'verified', shift_start: '00:00', shift_end: '00:00', shift_first_day: '0', shift_last_day: '6' });
  const queue = await import('../src/mail/queue.js');
  db.run(`INSERT INTO mail_accounts (name, from_email, smtp_host, smtp_port, smtp_secure, min_delay_sec, max_delay_sec, per_minute, daily_limit,
    window_start, window_end, send_days, warmup_enabled, provider_caps) VALUES ('q', 'q@go.kokal.test', '127.0.0.1', ?, 0, 0, 0, 6000, 1000, '00:00', '23:59', '0,1,2,3,4,5,6', 0,
    '{"microsoft":1000,"google":1000,"other":1000}')`, smtp.server.address().port);
  const tpl = Number(db.run("INSERT INTO templates (name, subject, body) VALUES ('t','s','b')").lastInsertRowid);
  const ids = ['bob@acme.test', 'gone@acme.test'].map((e) => Number(db.run('INSERT INTO contacts (email) VALUES (?)', e).lastInsertRowid));
  queue.enqueue({ contactIds: ids, templateId: tpl });
  await queue.processQueue();
  assert.equal(db.get("SELECT COUNT(*) n FROM messages WHERE status = 'sent'").n, 0, 'nothing goes out before the check');
  await verify.verifyRound({ max: 5 });
  db.run("UPDATE messages SET scheduled_at = datetime('now', '-1 minute') WHERE status = 'queued'");
  queue.resetPacing();
  await queue.processQueue();
  assert.equal(db.get("SELECT status FROM messages WHERE to_email = 'bob@acme.test'").status, 'sent');
  const gone = db.get("SELECT status, error FROM messages WHERE to_email = 'gone@acme.test'");
  assert.equal(gone.status, 'cancelled');
  assert.match(gone.error, /Not sent/);
  assert.equal(db.get("SELECT email_status FROM contacts WHERE email = 'gone@acme.test'").email_status, 'invalid');
  db.setSettings({ verify_before_send: 'off' });
});

test('email patterns, domains from websites, and a company\'s own pattern from colleagues', () => {
  assert.deepEqual(scout.candidates('José', "O'Brien", 'acme.test').slice(0, 4), ['jose.obrien@acme.test', 'joseobrien@acme.test', 'jobrien@acme.test', 'jose@acme.test']);
  assert.equal(scout.cleanDomain('https://www.Acme.com/about-us'), 'acme.com');
  assert.equal(scout.patternOf('jdoe@acme.test', 'Jane', 'Doe'), 'flast');
  db.run("INSERT INTO contacts (email, first_name, last_name, email_status) VALUES ('mjones@pattern.test', 'Mary', 'Jones', 'valid')");
  assert.equal(scout.companyPattern('pattern.test'), 'flast');
  assert.equal(scout.candidates('Tom', 'Hill', 'pattern.test', 'flast')[0], 'thill@pattern.test', 'colleagues\' pattern first');
});

test('the scout finds a confirmed address and saves the person with their fields', async () => {
  const r = scout.addScoutJobs([
    { 'First Name': 'Lee', 'Last Name': 'Smith', Company: 'Acme', Website: 'https://acme.test', Title: 'VP Operations', Seniority: 'VP', City: 'Houston' },
    { 'Full Name': 'Pat Nobody', Website: 'acme.test' },
    { 'First Name': 'No', 'Last Name': 'Domain' },
  ], { listName: 'Scouted' });
  assert.equal(r.added, 2);
  assert.equal(r.skipped, 1, 'no company and no website');
  for (let i = 0; i < 6; i++) await scout.scoutRound();
  const jobs = scout.scoutView().jobs;
  const lee = jobs.find((j) => j.first_name === 'Lee');
  assert.equal(lee.status, 'found');
  assert.equal(lee.email, 'lee.smith@acme.test');
  const c = db.get('SELECT * FROM contacts WHERE email = ?', 'lee.smith@acme.test');
  assert.equal(c.title, 'VP Operations');
  assert.equal(c.seniority, 'VP');
  assert.equal(c.email_status, 'valid');
  assert.equal(c.source, 'scout');
  assert.ok(db.get('SELECT 1 FROM list_contacts WHERE contact_id = ? AND list_id = ?', c.id, r.list_id));
  assert.equal(jobs.find((j) => j.first_name === 'Pat').status, 'not_found');
});

test('at a catch-all company the scout can only guess, and says so', async () => {
  catchAll = true;
  db.run('DELETE FROM domain_checks');
  scout.addScoutJobs([{ 'First Name': 'Ann', 'Last Name': 'Lane', Website: 'catchall.test' }]);
  for (let i = 0; i < 2; i++) await scout.scoutRound();
  const ann = scout.scoutView().jobs.find((j) => j.first_name === 'Ann');
  assert.equal(ann.status, 'guessed');
  assert.equal(ann.email, 'ann.lane@catchall.test');
  assert.match(ann.detail, /accepts every address/);
  assert.equal(db.get("SELECT email_status FROM contacts WHERE email = 'ann.lane@catchall.test'").email_status, 'catch_all');
  catchAll = false;
});

test('mail servers are asked only outside sending hours; port 25 is for sending in them', async () => {
  // Sending hours 09:00-17:00 Monday to Friday, in UTC. Wednesday 2026-12-23.
  db.setSettings({ verify_hours: '', shift_start: '09:00', shift_end: '17:00', shift_first_day: '1', shift_last_day: '5', shift_timezone: 'UTC' });
  try {
    const noon = new Date('2026-12-23T12:00:00Z');
    assert.deepEqual(verify.serverChecksNow(noon), { ok: false, until: '2026-12-23T17:00:00.000Z' });
    assert.equal(verify.serverChecksNow(new Date('2026-12-23T20:00:00Z')).ok, true, 'evening');
    assert.equal(verify.serverChecksNow(new Date('2026-12-26T12:00:00Z')).ok, true, 'Saturday');
    db.setSettings({ verify_hours: 'any' });
    assert.equal(verify.serverChecksNow(noon).ok, true, 'any time, when chosen');
    db.setSettings({ verify_hours: '', shift_start: '00:00', shift_end: '00:00', shift_first_day: '0', shift_last_day: '6' });
    assert.equal(verify.serverChecksNow(noon).ok, true, 'sending around the clock leaves no other hours, so checks take turns');

    // In sending hours the round does the cheap checks but asks no mail server.
    db.setSettings({ shift_start: '00:00', shift_end: '23:59', shift_first_day: '0', shift_last_day: '6' });
    verify.requestChecks(['night.owl@acme.test', 'x@mailinator.com'], { recheck: true });
    const before = asked.length;
    await verify.verifyRound({ max: 5 });
    assert.equal(asked.length, before, 'no mail server asked');
    assert.equal(db.get("SELECT status FROM email_checks WHERE email = 'x@mailinator.com'").status, 'invalid', 'cheap checks still run');
    assert.equal(db.get("SELECT status FROM email_checks WHERE email = 'night.owl@acme.test'").status, 'pending', 'checked tonight');
    assert.ok(verify.verifySummary().checks_from, 'Contacts says when checks start');
    assert.equal(await scout.scoutRound(), false, 'the scout waits too');
  } finally {
    db.setSettings({ verify_hours: 'any', shift_start: '00:00', shift_end: '00:00', shift_first_day: '0', shift_last_day: '6' });
  }
});
