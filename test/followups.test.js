import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SMTPServer } from 'smtp-server';
import { simpleParser } from 'mailparser';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kokal-fu-'));
process.env.DATA_DIR = dir;
process.env.DB_PATH = path.join(dir, 't.sqlite');
process.env.DISABLE_WORKERS = '1';
process.env.KOKAL_NO_DNS = '1';

let smtp, db, queue, fu;
const got = [];
before(async () => {
  smtp = new SMTPServer({
    authOptional: true, disabledCommands: ['STARTTLS'],
    onData(stream, s, cb) { simpleParser(stream).then((m) => { got.push(m); cb(); }, cb); },
  });
  await new Promise((r) => smtp.listen(0, '127.0.0.1', r));
  db = await import('../src/db.js');
  db.setSettings({ shift_start: '00:00', shift_end: '00:00', shift_first_day: '0', shift_last_day: '6' });
  queue = await import('../src/mail/queue.js');
  fu = await import('../src/followups.js');
});
after(async () => { (await import('../src/mail/sender.js')).closeTransports(); smtp.close(); fs.rmSync(dir, { recursive: true, force: true }); });

function addAccount(email) {
  const v = { name: email, from_email: email, smtp_host: '127.0.0.1', smtp_port: smtp.server.address().port, smtp_secure: 0, min_delay_sec: 0, max_delay_sec: 0,
    per_minute: 6000, daily_limit: 1000, window_start: '00:00', window_end: '23:59', send_days: '0,1,2,3,4,5,6', warmup_enabled: 0,
    provider_caps: '{"microsoft":1000,"google":1000,"other":1000}' };
  const k = Object.keys(v);
  return Number(db.run(`INSERT INTO mail_accounts (${k}) VALUES (${k.map(() => '?')})`, ...k.map((x) => v[x])).lastInsertRowid);
}
const company = (name) => Number(db.run('INSERT INTO companies (name) VALUES (?)', name).lastInsertRowid);
const contact = (email, companyId = null) => Number(db.run('INSERT INTO contacts (email, company_id) VALUES (?, ?)', email, companyId).lastInsertRowid);
const tpl = (name, subject, body) => Number(db.run('INSERT INTO templates (name, subject, body) VALUES (?, ?, ?)', name, subject, body).lastInsertRowid);

/** A campaign whose first emails went out `daysAgo` days ago. */
function campaign(name, emails, daysAgo = 4) {
  const acc = addAccount(`s@${name}.kokal.test`);
  const t = tpl(`${name}-first`, 'Quick question', 'Hi there');
  const cid = Number(db.run('INSERT INTO campaigns (name, template_id, account_id) VALUES (?, ?, ?)', name, t, acc).lastInsertRowid);
  const ids = {};
  for (const [email, co] of emails) {
    const c = contact(email, co);
    ids[email] = Number(db.run(`INSERT INTO messages (token, campaign_id, contact_id, account_id, template_id, to_email, subject, status, label, sent_at, message_id)
      VALUES (?, ?, ?, ?, ?, ?, 'Quick question', 'sent', 'sent', datetime('now', ?), ?)`,
    `${name}-${email}`, cid, c, acc, t, email, `-${daysAgo} days`, `<first.${email}@kokal.test>`).lastInsertRowid);
  }
  return { cid, acc, ids };
}
const queuedFor = (cid, step) => db.all("SELECT * FROM messages WHERE campaign_id = ? AND step = ? AND status = 'queued' ORDER BY to_email", cid, step);

test('a step is automatic, a chosen template, or off; steps go out in order', () => {
  const { cid } = campaign('order', [['a@order.test']]);
  const t = tpl('f1', 'x', 'Following up');
  assert.deepEqual(fu.followupView(cid).map((x) => x.mode), ['auto', 'auto', 'auto', 'auto', 'auto'], 'automatic by default');
  assert.throws(() => fu.saveFollowups(cid, [{ step: 1, mode: 'template', wait_days: 3, audience: 'no_reply' }]), /choose a template/);
  assert.throws(() => fu.saveFollowups(cid, [{ step: 1, mode: 'off' }, { step: 2, mode: 'template', template_id: t, wait_days: 3, audience: 'no_reply' }]), /Turn on 1st follow-up before 2nd follow-up/);
  assert.throws(() => fu.saveFollowups(cid, [{ step: 1, mode: 'template', template_id: t, wait_days: 0, audience: 'no_reply' }]), /between 1 and 60 days/);
  assert.throws(() => fu.saveFollowups(cid, [{ step: 1, mode: 'template', template_id: t, wait_days: 3, audience: 'everyone' }]), /choose who gets it/);
  const v = fu.saveFollowups(cid, [{ step: 1, mode: 'template', template_id: t, wait_days: 3, audience: 'no_reply' }, { step: 2, mode: 'template', template_id: t, wait_days: 4, audience: 'opened_no_reply' }, { step: 4, mode: 'off' }]);
  assert.deepEqual(v.map((x) => [x.name, x.mode]), [['1st follow-up', 'template'], ['2nd follow-up', 'template'], ['3rd follow-up', 'auto'], ['4th follow-up', 'off'], ['Final reminder', 'auto']]);
  assert.equal(v[1].audience, 'opened_no_reply');
  assert.throws(() => fu.saveFollowups(cid, [{ step: 5, mode: 'template', template_id: t, wait_days: 3, audience: 'no_reply' }]), /Turn on 4th follow-up before Final reminder/, 'the saved steps count too');
});

test('a follow-up is queued only when due, for people who did not reply, from the same sender, as a reply to the first email', () => {
  const co = company('Acme');
  const { cid, acc, ids } = campaign('due', [['quiet@due.test'], ['answered@due.test'], ['colleague@acme.test', co], ['boss@acme.test', co], ['bounced@due.test']]);
  db.run("UPDATE messages SET replied_at = datetime('now'), label = 'replied' WHERE id = ?", ids['answered@due.test']);
  db.run("UPDATE messages SET replied_at = datetime('now'), label = 'replied' WHERE id = ?", ids['boss@acme.test']);
  db.run("UPDATE messages SET label = 'bounced' WHERE id = ?", ids['bounced@due.test']);
  const t = tpl('due-f1', 'unused', 'Just checking in');
  fu.saveFollowups(cid, [{ step: 1, active: true, template_id: t, wait_days: 5, audience: 'no_reply' }]);
  fu.followupRound();
  assert.equal(queuedFor(cid, 1).length, 0, 'sent 4 days ago, the step waits 5');
  fu.saveFollowups(cid, [{ step: 1, active: true, template_id: t, wait_days: 3, audience: 'no_reply' }]);
  fu.followupRound();
  assert.equal(queuedFor(cid, 1).length, 1);
  const [m] = queuedFor(cid, 1);
  assert.equal(m.to_email, 'quiet@due.test', 'not the one who replied, not their colleague, not the bounce');
  assert.equal(m.kind, 'followup');
  assert.equal(m.account_id, acc);
  assert.equal(m.parent_id, ids['quiet@due.test']);
  assert.equal(m.template_id, t);
  fu.followupRound();
  assert.equal(db.all('SELECT 1 FROM messages WHERE campaign_id = ? AND step = 1', cid).length, 1, 'never twice');
});

test('who gets it: opened with no reply, or did not open', () => {
  const { cid, ids } = campaign('aud', [['opener@aud.test'], ['sleeper@aud.test']]);
  db.run("UPDATE messages SET first_opened_at = datetime('now', '-1 day'), open_count = 2 WHERE id = ?", ids['opener@aud.test']);
  const t = tpl('aud-f1', 'x', 'b');
  fu.saveFollowups(cid, [{ step: 1, active: true, template_id: t, wait_days: 3, audience: 'opened_no_reply' }]);
  fu.followupRound();
  assert.deepEqual(queuedFor(cid, 1).map((m) => m.to_email), ['opener@aud.test']);
  fu.saveFollowups(cid, [{ step: 1, mode: 'off' }]);
  assert.equal(queuedFor(cid, 1).length, 0, 'turning a step off cancels what it queued');
  db.run("DELETE FROM messages WHERE campaign_id = ? AND step = 1", cid);
  fu.saveFollowups(cid, [{ step: 1, active: true, template_id: t, wait_days: 3, audience: 'not_opened' }]);
  fu.followupRound();
  assert.deepEqual(queuedFor(cid, 1).map((m) => m.to_email), ['sleeper@aud.test']);
});

test('the next step waits for the one before, and the email threads as Re: with References', async () => {
  const { cid, ids } = campaign('chain', [['pat@chain.test']]);
  const t1 = tpl('chain-f1', 'ignored subject', 'First nudge');
  const t2 = tpl('chain-f2', 'ignored subject', 'Second nudge');
  fu.saveFollowups(cid, [{ step: 1, active: true, template_id: t1, wait_days: 3, audience: 'no_reply' }, { step: 2, active: true, template_id: t2, wait_days: 2, audience: 'no_reply' }]);
  fu.followupRound();
  assert.equal(queuedFor(cid, 1).length, 1);
  assert.equal(queuedFor(cid, 2).length, 0, 'step 2 waits for step 1 to be sent');

  queue.resetPacing();
  await queue.processQueue();
  const f1 = db.get('SELECT * FROM messages WHERE campaign_id = ? AND step = 1', cid);
  assert.equal(f1.status, 'sent', f1.error || '');
  const mail1 = got.find((m) => m.messageId === f1.message_id);
  assert.equal(mail1.subject, 'Re: Quick question');
  assert.equal(mail1.inReplyTo, `<first.pat@chain.test@kokal.test>`);
  assert.match(mail1.text, /First nudge/);

  db.run("UPDATE messages SET sent_at = datetime('now', '-3 days') WHERE id = ?", f1.id);
  fu.followupRound();
  const [f2q] = queuedFor(cid, 2);
  assert.equal(f2q.parent_id, f1.id);
  await queue.processQueue();
  const f2 = db.get('SELECT * FROM messages WHERE id = ?', f2q.id);
  const mail2 = got.find((m) => m.messageId === f2.message_id);
  assert.equal(mail2.subject, 'Re: Quick question', 'no Re: Re:');
  assert.deepEqual([mail2.references].flat(), [`<first.pat@chain.test@kokal.test>`, f1.message_id]);

  const v = fu.followupView(cid);
  assert.equal(v[0].sent, 1);
  assert.equal(v[1].sent, 1);
  assert.ok(ids['pat@chain.test']);
});

test('automatic: a template with a follow-up category goes out as soon as the email before is labelled', async () => {
  const { sweep } = await import('../src/mail/lifecycle.js');
  const { cid, ids } = campaign('auto', [['opener@auto.test'], ['sleeper@auto.test'], ['fresh@auto.test'], ['quiet@auto.test']], 6);
  db.run("UPDATE messages SET first_opened_at = datetime('now', '-5 days'), open_count = 1, label = 'opened' WHERE id = ?", ids['opener@auto.test']);
  db.run("UPDATE messages SET sent_at = datetime('now', '-1 day') WHERE id = ?", ids['fresh@auto.test']);
  fu.saveFollowups(cid, [{ step: 1, mode: 'auto' }, { step: 2, mode: 'off' }]);
  const off = campaign('autooff', [['nobody@autooff.test']], 6).cid;
  fu.saveFollowups(off, [{ step: 1, mode: 'off' }]);
  const opened = Number(db.run("INSERT INTO templates (name, subject, body, followup_step, followup_when) VALUES ('Saw it?', 'x', 'You opened it', 1, 'opened')").lastInsertRowid);
  const silent = Number(db.run("INSERT INTO templates (name, subject, body, followup_step, followup_when) VALUES ('Bump', 'x', 'Bumping this', 1, 'not_opened')").lastInsertRowid);
  db.run("INSERT INTO templates (name, subject, body, followup_step, followup_when) VALUES ('Second', 'x', 'Again', 2, 'any')");
  fu.followupRound();
  assert.equal(queuedFor(cid, 1).length, 0, 'nothing before the label');
  sweep();   // labels: opener -> Opened, no reply; sleeper and quiet -> Ignored; fresh is too new
  fu.followupRound();
  const q = queuedFor(cid, 1);
  assert.deepEqual(q.map((m) => [m.to_email, m.template_id]), [['opener@auto.test', opened], ['quiet@auto.test', silent], ['sleeper@auto.test', silent]]);
  assert.ok(q.every((m) => m.kind === 'followup' && m.parent_id), 'replies in the thread');
  assert.equal(queuedFor(off, 1).length, 0, 'a campaign that turned the step off gets none');
  const v = fu.followupView(cid);
  assert.equal(v[0].auto.opened.name, 'Saw it?');
  assert.equal(v[0].auto.not_opened.name, 'Bump');
  assert.equal(v[1].mode, 'off');
  // 2nd follow-up: turned off here, so nothing more even once the 1st is labelled.
  db.run("UPDATE messages SET status = 'sent', sent_at = datetime('now', '-6 days'), label = 'ignored' WHERE campaign_id = ? AND step = 1", cid);
  fu.followupRound();
  assert.equal(queuedFor(cid, 2).length, 0);
  fu.saveFollowups(cid, [{ step: 2, mode: 'auto' }]);
  fu.followupRound();
  assert.equal(queuedFor(cid, 2).length, 3, 'the 2nd goes out with the "either" template once on');
});
