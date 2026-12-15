import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SMTPServer } from 'smtp-server';
import {
  throttleSignal, inSendWindow, dailyAllowance, nextDelayMs, simulate, providerFromMx, speedWarnings, SPEED_PRESETS,
} from '../src/mail/pacing.js';
import { suggestSubdomains, suggestLookalikes, buildRecords, recordStatus, healthScore } from '../src/domains/plan.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kokal-pacing-'));
process.env.DATA_DIR = dir;
process.env.DB_PATH = path.join(dir, 't.sqlite');
process.env.DISABLE_WORKERS = '1';
process.env.KOKAL_NO_DNS = '1';

// ---------------------------------------------------------------- pure rules
test('recognises Outlook / Gmail throttles and blocks', () => {
  assert.equal(throttleSignal(451, '451 4.7.500 Server busy. Please try again later from [1.2.3.4]').pauseMinutes, 45);
  assert.equal(throttleSignal(550, '550 5.7.1 Unfortunately, messages from [1.2.3.4] weren\'t sent. (S3150)').pauseMinutes, 1440);
  assert.equal(throttleSignal(550, '550 5.7.708 Service unavailable. Access denied, traffic not accepted from this IP').pauseMinutes, 1440);
  assert.equal(throttleSignal(550, '550 5.4.5 Daily user sending quota exceeded').pauseMinutes, 720);
  assert.equal(throttleSignal(421, '421 4.7.0 Try again later, closing connection').pauseMinutes, 45);
  assert.equal(throttleSignal(550, '550 5.1.1 The email account that you tried to reach does not exist'), null);
});

test('send window respects days, hours and time zone', () => {
  const a = { send_days: '1,2,3,4,5', window_start: '08:00', window_end: '17:00', timezone: 'America/New_York' };
  assert.equal(inSendWindow(a, new Date('2026-12-07T14:00:00Z')), true);   // Mon 09:00 NY
  assert.equal(inSendWindow(a, new Date('2026-12-07T23:30:00Z')), false);  // Mon 18:30 NY
  assert.equal(inSendWindow(a, new Date('2026-12-06T15:00:00Z')), false);  // Sunday
});

test('warm-up ramps the daily allowance', () => {
  const a = { daily_limit: 120, warmup_enabled: 1, warmup_start: 10, warmup_increment: 5, warmup_started_at: '2026-12-01 00:00:00' };
  assert.equal(dailyAllowance(a, new Date('2026-12-01T12:00:00Z')), 10);
  assert.equal(dailyAllowance(a, new Date('2026-12-05T12:00:00Z')), 30);
  assert.equal(dailyAllowance(a, new Date('2027-03-01T12:00:00Z')), 120);
  assert.equal(dailyAllowance({ ...a, warmup_enabled: 0 }), 120);
});

test('random gaps stay inside min/max and never beat per_minute', () => {
  const a = { min_delay_sec: 90, max_delay_sec: 240, per_minute: 1 };
  for (let i = 0; i < 200; i++) { const d = nextDelayMs(a); assert.ok(d >= 90000 && d <= 240000); }
  assert.equal(nextDelayMs({ min_delay_sec: 0, max_delay_sec: 0, per_minute: 2 }), 30000);
});

test('simulation honours hourly provider caps and daily allowance', () => {
  const acc = { ...SPEED_PRESETS['outlook-safe'], timezone: 'UTC' };
  const r = simulate(acc, { count: 300, mix: { microsoft: 1 }, start: new Date('2026-12-07T08:00:00Z'), alreadySentDays: 30 });
  assert.equal(r.unsent, 0);
  // never more than 12 to Microsoft in any rolling hour
  for (let i = 0; i < r.sends.length; i++) {
    const inHour = r.sends.filter((x) => x.t > r.sends[i].t - 3600e3 && x.t <= r.sends[i].t).length;
    assert.ok(inHour <= 12, `hour window had ${inHour}`);
  }
  assert.ok(r.perDay.every((d) => d.n <= 120));
  assert.ok(r.days >= 3);
});

test('provider detection and warnings', () => {
  assert.equal(providerFromMx(['acme-com.mail.protection.outlook.com']), 'microsoft');
  assert.equal(providerFromMx(['aspmx.l.google.com']), 'google');
  assert.equal(providerFromMx(['mx1.example.net']), 'other');
  assert.ok(speedWarnings({ min_delay_sec: 5, max_delay_sec: 8, daily_limit: 800, warmup_enabled: 0, provider_caps: '{"microsoft":100}' }).length >= 4);
  assert.deepEqual(speedWarnings({ ...SPEED_PRESETS['outlook-safe'], speed_preset: 'outlook-safe' }), []);
});

test('domain planner', () => {
  const subs = suggestSubdomains('https://www.acme.com/');
  assert.ok(subs.every((s) => s.domain.endsWith('.acme.com')));
  assert.ok(!subs.some((s) => /outreach|sales/.test(s.domain)));
  const looks = suggestLookalikes('acme.co.uk');
  assert.ok(looks.some((l) => l.domain === 'getacme.co.uk'));
  const recs = buildRecords('hello.acme.com', { provider: 'microsoft', msTenant: 'acme', reportEmail: 'dmarc@acme.com' });
  assert.equal(recs.find((r) => r.type === 'MX').value, 'hello-acme-com.mail.protection.outlook.com');
  assert.match(recs[0].value, /^v=spf1 include:spf\.protection\.outlook\.com ~all$/);
  const spf = recs[0];
  assert.equal(recordStatus(spf, ['v=spf1 include:spf.protection.outlook.com -all']), 'ok');
  assert.equal(recordStatus(spf, ['v=spf1 include:_spf.google.com ~all']), 'different');
  assert.equal(recordStatus(spf, ['v=spf1 a ~all', 'v=spf1 mx ~all']), 'different'); // two SPF records = invalid
  const custom = buildRecords('go.acme.com', { provider: 'custom', dkimSelector: 'k1', dkimPublic: 'MIIBIjANBg', spfExtra: 'include:mailgun.org' });
  assert.equal(custom.find((r) => r.name === 'k1._domainkey.go.acme.com').value, 'v=DKIM1; k=rsa; p=MIIBIjANBg');
  const h = healthScore(custom.map((rec) => ({ rec, status: 'ok' })), { sent: 100, bounced: 1, ageDays: 30 });
  assert.equal(h.score, 100); // spf20+dkim25+dmarc15+mx10+bl15+bounce10+age5
  assert.ok(healthScore(custom.map((rec) => ({ rec, status: rec.type === 'TXT' && rec.value.startsWith('v=DKIM1') ? 'missing' : 'ok' })), { ageDays: 30 }).score <= 75);
});

// ---------------------------------------------------------------- queue behaviour against a real SMTP server
let smtp, db, queue, api;
const got = [];
before(async () => {
  smtp = new SMTPServer({
    authOptional: true, disabledCommands: ['STARTTLS'],
    onRcptTo(addr, s, cb) {
      if (addr.address.startsWith('busy')) return cb(Object.assign(new Error('4.7.500 Server busy. Please try again later'), { responseCode: 451 }));
      cb();
    },
    onData(stream, s, cb) { stream.resume(); stream.on('end', () => { got.push(s.envelope.rcptTo[0].address); cb(); }); },
  });
  await new Promise((r) => smtp.listen(0, '127.0.0.1', r));
  db = await import('../src/db.js');
  db.setSettings({ shift_start: '00:00', shift_end: '00:00', shift_first_day: '0', shift_last_day: '6' }); // send at any hour in tests
  queue = await import('../src/mail/queue.js');
  api = await import('../src/domains/domains.js');
});
after(async () => { (await import('../src/mail/sender.js')).closeTransports(); smtp.close(); fs.rmSync(dir, { recursive: true, force: true }); });

function addAccount(email, extra = {}) {
  const fast = { min_delay_sec: 0, max_delay_sec: 0, per_minute: 6000, daily_limit: 1000, window_start: '00:00', window_end: '23:59', send_days: '0,1,2,3,4,5,6', warmup_enabled: 0, provider_caps: '{"microsoft":1000,"google":1000,"other":1000}' };
  const v = { name: email, from_email: email, smtp_host: '127.0.0.1', smtp_port: smtp.server.address().port, smtp_secure: 0, ...fast, ...extra };
  const k = Object.keys(v);
  return Number(db.run(`INSERT INTO mail_accounts (${k}) VALUES (${k.map(() => '?')})`, ...k.map((x) => v[x])).lastInsertRowid);
}
const contact = (email) => Number(db.run('INSERT INTO contacts (email) VALUES (?)', email).lastInsertRowid);

test('throttle answer pauses the account and keeps the email queued', async () => {
  const acc = addAccount('a@go.kokal.test');
  const tpl = Number(db.run("INSERT INTO templates (name, subject, body) VALUES ('t','s','b')").lastInsertRowid);
  const c1 = contact('busy@corp.test');
  const c2 = contact('fine@corp2.test');
  queue.enqueue({ contactIds: [c1, c2], templateId: tpl, accountId: acc });
  await queue.processQueue();
  const busy = db.get("SELECT * FROM messages WHERE to_email = 'busy@corp.test'");
  assert.equal(busy.status, 'queued');               // not failed, not bounced
  assert.equal(db.get('SELECT status FROM contacts WHERE id = ?', c1).status, 'queued');
  const a = db.get('SELECT * FROM mail_accounts WHERE id = ?', acc);
  assert.ok(a.paused_until && /slow down/.test(a.pause_reason));
  assert.ok(!got.includes('fine@corp2.test'), 'paused account sends nothing else');
  db.run('UPDATE mail_accounts SET active = 0 WHERE id = ?', acc);
});

test('hourly cap per provider holds back Microsoft-hosted recipients', async () => {
  const acc = addAccount('b@go.kokal.test', { provider_caps: '{"microsoft":2,"google":1000,"other":1000}' });
  const tpl = Number(db.run("INSERT INTO templates (name, subject, body) VALUES ('t2','s','b')").lastInsertRowid);
  const ids = ['m1@outlook.com', 'm2@hotmail.com', 'm3@live.com', 'g1@gmail.com'].map(contact);
  queue.resetPacing();
  queue.enqueue({ contactIds: ids, templateId: tpl, accountId: acc });
  for (let i = 0; i < 6; i++) { await queue.processQueue(); await new Promise((r) => setTimeout(r, 25)); }
  const sentMs = db.all("SELECT to_email FROM messages WHERE account_id = ? AND status = 'sent' AND provider = 'microsoft'", acc);
  assert.equal(sentMs.length, 2);
  assert.equal(db.get("SELECT status FROM messages WHERE to_email = 'g1@gmail.com'").status, 'sent');
  assert.equal(db.get("SELECT status FROM messages WHERE to_email = 'm3@live.com'").status, 'queued');
  db.run('UPDATE mail_accounts SET active = 0 WHERE id = ?', acc);
});

test('rotation spreads companies across accounts and protects the primary domain', () => {
  db.run("UPDATE mail_accounts SET active = 0");
  const main = addAccount('ceo@kokal.test');
  const s1 = addAccount('x@hello.kokal.test');
  const s2 = addAccount('y@go.kokal.test');
  db.setSettings({ primary_domain: 'kokal.test', protect_primary_domain: '1' });
  const tpl = Number(db.run("INSERT INTO templates (name, subject, body) VALUES ('t3','s','b')").lastInsertRowid);
  const ids = ['a@one.test', 'b@one.test', 'c@two.test', 'd@three.test'].map(contact);
  const r = queue.enqueue({ contactIds: ids, templateId: tpl, accountId: 'rotate' });
  assert.equal(r.queued, 4);
  const rows = db.all('SELECT to_email, account_id FROM messages WHERE template_id = ?', tpl);
  assert.ok(rows.every((m) => m.account_id !== main), 'primary-domain account not used');
  const of = (e) => rows.find((m) => m.to_email === e).account_id;
  assert.equal(of('a@one.test'), of('b@one.test'), 'same company → same sender');
  assert.deepEqual(new Set(rows.map((m) => m.account_id)), new Set([s1, s2]));
});

test('domain wizard stores an encrypted DKIM key and builds records', () => {
  const d = api.createDomain({ domain: 'hello.kokal.test', provider: 'custom', parent: 'kokal.test' });
  assert.ok(d.dkim_public.length > 300);
  assert.equal(d.dkim_private, undefined); // never sent to the browser
  assert.match(db.get('SELECT dkim_private FROM sending_domains WHERE id = ?', d.id).dkim_private, /^v1:/);
  assert.ok(d.records.some((r) => r.name === `${d.dkim_selector}._domainkey.hello.kokal.test`));
  assert.ok(d.records.some((r) => r.name === '_dmarc.hello.kokal.test' && /rua=mailto:dmarc@kokal\.test/.test(r.value)));
  assert.throws(() => api.createDomain({ domain: 'hello.kokal.test' }), /already/);
  assert.throws(() => api.createDomain({ domain: 'not a domain' }), /valid/);
});

test('Hostinger Email DNS plan', async () => {
  const { buildRecords } = await import('../src/domains/plan.js');
  const recs = buildRecords('getacmefreight.com', { provider: 'hostinger' });
  const spf = recs.find((r) => r.type === 'TXT' && r.value.startsWith('v=spf1'));
  assert.match(spf.value, /include:_spf\.mail\.hostinger\.com/);
  assert.deepEqual(recs.filter((r) => r.type === 'MX').map((r) => [r.priority, r.value]), [[5, 'mx1.hostinger.com'], [10, 'mx2.hostinger.com']]);
  assert.equal(recs.filter((r) => r.type === 'CNAME' && /hostingermail-[abc]\._domainkey/.test(r.name)).length, 3);
});

test('automatic pauses end after resume_after_minutes; a pause by hand stays until Resume', async () => {
  const minsLeft = (id) => (new Date(`${db.get('SELECT paused_until FROM mail_accounts WHERE id = ?', id).paused_until.replace(' ', 'T')}Z`) - Date.now()) / 60e3;
  const acc = addAccount('p@go.kokal.test', { active: 0 });
  // A 24-hour pause asked for is cut to 5 minutes (the default).
  assert.equal(queue.pauseAccount(acc, 24 * 60, 'Bounce rate 30%'), 5);
  assert.ok(minsLeft(acc) <= 5 && minsLeft(acc) > 4);
  // An old 24-hour pause, from before this setting, is cut down on the next queue run.
  db.run("UPDATE mail_accounts SET paused_until = datetime('now', '+1440 minutes'), paused_at = datetime('now', '-1 minutes') WHERE id = ?", acc);
  assert.equal(queue.capPauses(), 1);
  assert.ok(minsLeft(acc) <= 4.1 && minsLeft(acc) > 3);
  // A longer setting gives longer pauses.
  db.setSettings({ resume_after_minutes: '60' });
  assert.equal(queue.pauseAccount(acc, 24 * 60, 'x'), 60);
  db.setSettings({ resume_after_minutes: '5' });
  // By hand: no end, and capPauses leaves it alone.
  queue.pauseByHand(acc, 'Alex');
  queue.capPauses();
  const a = db.get('SELECT * FROM mail_accounts WHERE id = ?', acc);
  assert.equal(a.pause_manual, 1);
  assert.equal(a.pause_reason, 'Paused by Alex');
  assert.ok(minsLeft(acc) > 60 * 24 * 365);
  queue.resumeAccount(acc);
  const r = db.get('SELECT * FROM mail_accounts WHERE id = ?', acc);
  assert.equal(r.paused_until, null);
  assert.equal(r.pause_manual, 0);
});

test('after a bounce pause, only emails sent since then count toward the next one', async () => {
  const acc = addAccount('q@go.kokal.test');
  const c = contact('someone@corp9.test');
  for (let i = 0; i < 30; i++) {
    db.run("INSERT INTO messages (token, contact_id, account_id, to_email, subject, status, label, sent_at) VALUES (?, ?, ?, ?, 's', 'failed', 'bounced', datetime('now', '-2 hours'))", `bp${i}`, c, acc, `x${i}@corp9.test`);
  }
  // Paused an hour ago for those bounces, then resumed: the same bounces don't pause it again.
  db.run("UPDATE mail_accounts SET paused_at = datetime('now', '-1 hour') WHERE id = ?", acc);
  await queue.processQueue();
  assert.equal(db.get('SELECT paused_until FROM mail_accounts WHERE id = ?', acc).paused_until, null);
  // Paused before them: they count, and it pauses (for 5 minutes).
  db.run("UPDATE mail_accounts SET paused_at = datetime('now', '-3 hours') WHERE id = ?", acc);
  await queue.processQueue();
  assert.match(db.get('SELECT pause_reason FROM mail_accounts WHERE id = ?', acc).pause_reason, /Bounce rate 100%/);
  db.run('UPDATE mail_accounts SET active = 0 WHERE id = ?', acc);
});

test('subdomains send side by side: a slow receiving server holds up only its own sender', async () => {
  for (const a of db.all('SELECT id FROM mail_accounts')) db.run('UPDATE mail_accounts SET active = 0 WHERE id = ?', a.id);
  let slowDone = 0;
  const slow = new SMTPServer({
    authOptional: true, disabledCommands: ['STARTTLS'],
    onData(stream, s, cb) { stream.resume(); stream.on('end', () => setTimeout(() => { slowDone = Date.now(); cb(); }, 1500)); },
  });
  await new Promise((r) => slow.listen(0, '127.0.0.1', r));
  const a = addAccount('s@go.kokal.test', { smtp_port: slow.server.address().port });
  const b = addAccount('f@go2.kokal.test');
  const tpl = Number(db.run("INSERT INTO templates (name, subject, body) VALUES ('t2','s','b')").lastInsertRowid);
  queue.enqueue({ contactIds: [contact('one@slowcorp.test')], templateId: tpl, accountId: a });
  queue.enqueue({ contactIds: [contact('two@fastcorp.test')], templateId: tpl, accountId: b });
  const t0 = Date.now();
  let fastAt = 0;
  const watch = setInterval(() => { if (!fastAt && got.includes('two@fastcorp.test')) fastAt = Date.now(); }, 20);
  await queue.processQueue();
  clearInterval(watch);
  slow.close();
  assert.ok(fastAt && fastAt - t0 < 1000, 'the fast one went out without waiting');
  assert.ok(slowDone >= fastAt, 'while the slow one was still being handed over');
  assert.equal(db.get("SELECT COUNT(*) n FROM messages WHERE to_email IN ('one@slowcorp.test', 'two@fastcorp.test') AND status = 'sent'").n, 2);
});

test('a failed lookup of the recipient\'s mail server retries that email later and doesn\'t pause the sender', async () => {
  const { mock } = await import('node:test');
  const dnsp = (await import('node:dns/promises')).default;
  for (const x of db.all('SELECT id FROM mail_accounts')) db.run('UPDATE mail_accounts SET active = 0 WHERE id = ?', x.id);
  const acc = addAccount('d@go3.kokal.test', { transport: 'direct', smtp_host: 'kokal' });
  const tpl = Number(db.run("INSERT INTO templates (name, subject, body) VALUES ('t3','s','b')").lastInsertRowid);
  queue.enqueue({ contactIds: [contact('x@nodns.test')], templateId: tpl, accountId: acc });
  const m = mock.method(dnsp, 'resolveMx', async () => { throw Object.assign(new Error('servfail'), { code: 'ESERVFAIL' }); });
  try { await queue.processQueue(); } finally { m.mock.restore(); }
  const msg = db.get("SELECT * FROM messages WHERE to_email = 'x@nodns.test'");
  assert.equal(msg.status, 'queued');
  assert.match(msg.error, /Couldn't look up the mail server for nodns\.test/);
  assert.equal(db.get('SELECT paused_until FROM mail_accounts WHERE id = ?', acc).paused_until, null, 'sender not paused');
});

test('a receiving server that doesn\'t answer: the email is tried again for about a day, the sender isn\'t paused', async () => {
  const net = (await import('node:net')).default;
  const { UNREACHABLE_RETRY_MIN, requeueUnreachable } = await import('../src/mail/sender.js');
  const closed = await new Promise((r) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
  for (const x of db.all('SELECT id FROM mail_accounts')) db.run('UPDATE mail_accounts SET active = 0 WHERE id = ?', x.id);
  const acc = addAccount('u@go4.kokal.test', { transport: 'direct', smtp_host: 'kokal' });
  const tpl = Number(db.run("INSERT INTO templates (name, subject, body) VALUES ('t4','s','b')").lastInsertRowid);
  queue.enqueue({ contactIds: [contact('x@silent.test')], templateId: tpl, accountId: acc });
  const saved = process.env.KOKAL_MX_OVERRIDE;
  process.env.KOKAL_MX_OVERRIDE = `127.0.0.1:${closed}`;
  // Due again now (and past the sender's short gap between sends).
  const due = async () => { await new Promise((r) => setTimeout(r, 30)); db.run("UPDATE messages SET scheduled_at = datetime('now', '-1 minute') WHERE to_email = 'x@silent.test'"); };
  try {
    await queue.processQueue();
    let msg = db.get("SELECT * FROM messages WHERE to_email = 'x@silent.test'");
    assert.equal(msg.status, 'queued');
    assert.match(msg.error, /Could not reach the mail server for silent\.test \(127\.0\.0\.1: E[A-Z]+\)/);
    assert.equal(db.get("SELECT (julianday(scheduled_at) - julianday('now')) * 1440 AS m FROM messages WHERE id = ?", msg.id).m > 25, true, 'waits about 30 minutes');
    assert.equal(db.get('SELECT paused_until FROM mail_accounts WHERE id = ?', acc).paused_until, null, 'sender not paused');
    for (let i = 1; i < UNREACHABLE_RETRY_MIN.length; i++) { await due(); await queue.processQueue(); }
    assert.equal(db.get("SELECT status FROM messages WHERE to_email = 'x@silent.test'").status, 'queued', 'still trying after 4 tries');
    await due(); await queue.processQueue();
    msg = db.get("SELECT * FROM messages WHERE to_email = 'x@silent.test'");
    assert.equal(msg.status, 'failed');
    assert.match(msg.error, /Gave up after trying for about a day/);
    // Emails that failed this way before get one more day of tries, once.
    assert.equal(requeueUnreachable(), 1);
    assert.equal(db.get("SELECT status FROM messages WHERE to_email = 'x@silent.test'").status, 'queued');
    assert.equal(requeueUnreachable(), 0);
  } finally {
    if (saved === undefined) delete process.env.KOKAL_MX_OVERRIDE; else process.env.KOKAL_MX_OVERRIDE = saved;
  }
});

test('port 25: one subdomain sends at a time, in turn, one email per gap for the whole server (20 s at least)', async () => {
  const { TURNS, resetTurns, sendGapSec } = await import('../src/mail/direct.js');
  assert.equal(sendGapSec(5), 20, 'never under 20 seconds');
  assert.equal(sendGapSec(45), 45);
  for (const x of db.all('SELECT id FROM mail_accounts')) db.run('UPDATE mail_accounts SET active = 0 WHERE id = ?', x.id);
  const a = addAccount('t1@go5.kokal.test', { transport: 'direct', smtp_host: 'kokal' });
  const b = addAccount('t2@go6.kokal.test', { transport: 'direct', smtp_host: 'kokal' });
  const tpl = Number(db.run("INSERT INTO templates (name, subject, body) VALUES ('t5','s','b')").lastInsertRowid);
  queue.enqueue({ contactIds: [contact('r1@turns.test'), contact('r2@turns.test')], templateId: tpl, accountId: a });
  queue.enqueue({ contactIds: [contact('r3@turns.test')], templateId: tpl, accountId: b });
  const savedEnv = { gap: process.env.KOKAL_TEST_NO_GAP, mx: process.env.KOKAL_MX_OVERRIDE };
  delete process.env.KOKAL_TEST_NO_GAP;
  process.env.KOKAL_MX_OVERRIDE = `127.0.0.1:${smtp.server.address().port}`;
  const sentTo = () => db.all("SELECT to_email, account_id FROM messages WHERE to_email LIKE '%@turns.test' AND status = 'sent' ORDER BY sent_at, id");
  try {
    resetTurns(); queue.resetPacing();
    await queue.processQueue();
    assert.equal(sentTo().length, 1, 'one email, then the gap');
    await queue.processQueue();
    assert.equal(sentTo().length, 1, 'nothing more inside the gap');
    assert.ok(TURNS.nextAt - Date.now() > 15_000, 'the next turn is about 20 seconds away');
    TURNS.nextAt = 0;   // the gap has passed
    await queue.processQueue();
    const s = sentTo();
    assert.equal(s.length, 2);
    assert.notEqual(s[0].account_id, s[1].account_id, 'the other subdomain went next');
  } finally {
    if (savedEnv.gap !== undefined) process.env.KOKAL_TEST_NO_GAP = savedEnv.gap;
    if (savedEnv.mx === undefined) delete process.env.KOKAL_MX_OVERRIDE; else process.env.KOKAL_MX_OVERRIDE = savedEnv.mx;
    resetTurns();
  }
});

test('Rebalance queue: emails queued on old subdomains are spread over new ones; companies and threads stay together', () => {
  for (const x of db.all('SELECT id FROM mail_accounts')) db.run('UPDATE mail_accounts SET active = 0 WHERE id = ?', x.id);
  db.run("UPDATE messages SET status = 'cancelled' WHERE status IN ('queued', 'held')");
  const old = addAccount('r@old.kokal.test', { role: 'outreach', daily_limit: 50 });
  const tpl = Number(db.run("INSERT INTO templates (name, subject, body) VALUES ('rb','s','b')").lastInsertRowid);
  const emails = [];
  for (let i = 0; i < 12; i++) emails.push(`p${i}@co${i}.rb.test`);
  emails.push('second@co0.rb.test');   // same company as p0
  queue.enqueue({ contactIds: emails.map(contact), templateId: tpl, accountId: old });
  // co1 already heard from the old subdomain: it stays there.
  db.run("INSERT INTO messages (token, contact_id, account_id, to_email, status) SELECT 'rb-prior', contact_id, account_id, to_email, 'sent' FROM messages WHERE to_email = 'p1@co1.rb.test'");
  db.run("UPDATE messages SET sent_at = datetime('now', '-1 day') WHERE token = 'rb-prior'");
  const parent = db.get("SELECT id FROM messages WHERE to_email = 'p2@co2.rb.test'").id;
  db.run("INSERT INTO messages (token, account_id, to_email, parent_id, kind, status) VALUES ('rb-thread', ?, 'p2@co2.rb.test', ?, 'return_followup', 'queued')", old, parent);
  const n1 = addAccount('r@new1.kokal.test', { role: 'outreach', daily_limit: 50 });
  const n2 = addAccount('r@new2.kokal.test', { role: 'outreach', daily_limit: 50 });
  const r = queue.rebalanceQueue();
  const on = (id) => db.get("SELECT COUNT(*) n FROM messages WHERE status = 'queued' AND parent_id IS NULL AND account_id = ? AND to_email LIKE '%.rb.test'", id).n;
  assert.ok(r.moved >= 7, `moved ${r.moved}`);
  for (const id of [old, n1, n2]) assert.ok(on(id) >= 4 && on(id) <= 5, `each subdomain has its share (${on(id)})`);
  const acc = (e) => db.get("SELECT account_id FROM messages WHERE to_email = ? AND status = 'queued' AND parent_id IS NULL", e).account_id;
  assert.equal(acc('p0@co0.rb.test'), acc('second@co0.rb.test'), 'one company, one sender');
  assert.equal(acc('p1@co1.rb.test'), old, 'a company that already heard from a sender keeps it');
  assert.equal(db.get("SELECT account_id FROM messages WHERE token = 'rb-thread'").account_id, old, 'a follow-up in a thread stays with its sender');
  assert.equal(r.senders.find((x) => x.email === 'r@new1.kokal.test').before, 0);
});
