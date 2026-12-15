import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import nodemailer from 'nodemailer';
import { SMTPServer } from 'smtp-server';
import { simpleParser } from 'mailparser';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kokal-setup-'));
process.env.DATA_DIR = dir;
process.env.DB_PATH = path.join(dir, 'test.sqlite');
process.env.DISABLE_WORKERS = '1';
process.env.KOKAL_NO_DNS = '1';
process.env.KOKAL_NO_AUTH = '1';

// "The internet": every recipient's mail server. Direct delivery is pointed at it.
const received = [];
let internet, inbound, server, base, db, queue, setup, classify;

before(async () => {
  internet = new SMTPServer({
    authOptional: true, disabledCommands: ['STARTTLS'],
    onAuth(auth, s, cb) { cb(null, { user: auth.username }); },
    onData(stream, s, cb) {
      const chunks = [];
      stream.on('data', (c) => chunks.push(c));
      stream.on('end', async () => { const raw = Buffer.concat(chunks); received.push({ envelope: s.envelope, helo: s.hostNameAppearsAs, raw: raw.toString(), mail: await simpleParser(raw) }); cb(); });
    },
  });
  await new Promise((r) => internet.listen(0, '127.0.0.1', r));
  process.env.KOKAL_MX_OVERRIDE = `127.0.0.1:${internet.server.address().port}`;
  const { createApp } = await import('../src/server.js');
  db = await import('../src/db.js');
  db.setSettings({ shift_start: '00:00', shift_end: '00:00', shift_first_day: '0', shift_last_day: '6' }); // send at any hour in tests
  queue = await import('../src/mail/queue.js');
  setup = await import('../src/setup.js');
  classify = await import('../src/mail/classify.js');
  inbound = (await import('../src/mail/inbound-server.js')).startInboundServer(0, '127.0.0.1');
  await new Promise((r) => (inbound.server.listening ? r() : inbound.server.once('listening', r)));
  server = createApp().listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  (await import('../src/mail/sender.js')).closeTransports();
  server?.close(); internet?.close(); inbound?.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const api = async (method, url, body) => {
  const r = await fetch(`${base}/api${url}`, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json();
  if (!r.ok) throw new Error(`${method} ${url}: ${j.error}`);
  return j;
};
const waitFor = async (fn, ms = 4000) => { const end = Date.now() + ms; while (Date.now() < end) { if (fn()) return true; await new Promise((r) => setTimeout(r, 25)); } return false; };
/** Someone on the internet sends mail to Kokal's reply inbox. */
const deliverToKokal = (mail) => nodemailer.createTransport({ host: '127.0.0.1', port: inbound.server.address().port, secure: false, ignoreTLS: true, tls: { rejectUnauthorized: false } }).sendMail(mail);

test('replies that ask something or show interest need a person', () => {
  const { needsReply } = classify;
  assert.equal(needsReply('Could you send your rates for FCL to Rotterdam').needed, true);
  assert.equal(needsReply('What are your transit times?').needed, true);
  assert.equal(needsReply("Sounds good, we're interested. Call me Thursday.").needed, true);
  assert.equal(needsReply("Thanks, but we're not interested at the moment.").needed, false);
  assert.equal(needsReply('Noted, thanks.').needed, false);
});

test('main domain in: subdomains, senders, one reply inbox and every DNS record out; no mailboxes or passwords', async () => {
  const ov = await api('POST', '/setup/domains', { main_domain: 'https://www.AcmeFreight.com/', count: 3, sender_name: 'Acme Freight', server_ip: '203.0.113.7', timezone: 'Asia/Kolkata' });
  assert.equal(ov.main_domain, 'acmefreight.com');
  assert.equal(ov.subdomains.length, 3);
  assert.ok(ov.subdomains.every((d) => d.domain.endsWith('.acmefreight.com') && !/^(reply|mail)\./.test(d.domain)));
  assert.equal(ov.server.reply_to, 'replies@reply.acmefreight.com');
  assert.equal(ov.server.mail_host, 'mail.acmefreight.com');
  assert.equal(ov.ready, true);

  const first = ov.subdomains[0];
  const host = first.domain.split('.')[0];
  const sel = `kokal${new Date().getFullYear()}`;
  assert.deepEqual(first.records.map((r) => [r.type, r.host]).sort(), [['MX', host], ['TXT', host], ['TXT', `${sel}._domainkey.${host}`], ['TXT', `_dmarc.${host}`]].sort());
  assert.equal(first.records.find((r) => r.type === 'MX').value, 'mail.acmefreight.com');
  assert.match(first.records.find((r) => r.type === 'TXT' && r.host === host).value, /^v=spf1 ip4:203\.0\.113\.7 /);
  assert.match(first.records.find((r) => r.host === `_dmarc.${host}`).value, /rua=mailto:dmarc@reply\.acmefreight\.com/);
  const srv = Object.fromEntries(ov.server.records.map((r) => [`${r.type} ${r.host}`, r.value]));
  assert.equal(srv['A mail'], '203.0.113.7');
  assert.equal(srv['PTR 203.0.113.7'], 'mail.acmefreight.com');
  assert.equal(srv['MX reply'], 'mail.acmefreight.com');
  // Nothing on the main domain itself: its Outlook records stay untouched.
  assert.ok([...ov.server.records, ...ov.subdomains.flatMap((d) => d.records)].every((r) => r.host !== '@' && r.host !== '_dmarc'));
  assert.match(ov.dns_text, /Do not change your existing records for acmefreight\.com/);

  const accs = db.all('SELECT * FROM mail_accounts ORDER BY id');
  const outreach = accs.filter((a) => a.role === 'outreach');
  assert.equal(outreach.length, 3);
  assert.ok(outreach.every((a) => a.transport === 'direct' && !a.smtp_pass && !a.imap_host && a.from_email.startsWith('hello@') && a.from_name === 'Acme Freight' && a.timezone === 'Asia/Kolkata'));
  const box = accs.filter((a) => a.role === 'inbox');
  assert.equal(box.length, 1);
  assert.equal(box[0].from_email, 'replies@reply.acmefreight.com');

  // New subdomains hold their emails until their DKIM record is in DNS.
  const keys = await import('../src/domains/renew.js');
  assert.equal(keys.waitingKeys().length, 3);
  const live = Object.fromEntries(keys.waitingKeys().map((k) => [k.name, [[k.value]]]));
  assert.equal((await keys.checkWaitingKeys(async (n) => { if (live[n]) return live[n]; throw new Error('NXDOMAIN'); })).length, 3);
  assert.equal(keys.waitingKeys().length, 0);

  // Running it again changes nothing; asking for 4 adds one.
  assert.equal((await api('POST', '/setup/domains', { main_domain: 'acmefreight.com', count: 3 })).subdomains.length, 3);
  assert.equal(db.get("SELECT COUNT(*) n FROM mail_accounts WHERE role = 'inbox'").n, 1);
  await assert.rejects(api('POST', '/setup/domains', { main_domain: 'not a domain' }), /main domain/);
  await assert.rejects(api('POST', '/setup/domains', { main_domain: 'acmefreight.com', server_ip: '999.1.1.1' }), /server IP/);
  assert.throws(() => setup.connectMainMailbox({ email: 'me@other.com', password: 'x' }), /must be on acmefreight\.com/);

  // Let everything send right away in the test.
  db.run("UPDATE mail_accounts SET min_delay_sec = 0, max_delay_sec = 0, per_minute = 6000, daily_limit = 1000, warmup_enabled = 0, window_start = '00:00', window_end = '23:59', send_days = '0,1,2,3,4,5,6', provider_caps = ? WHERE role = 'outreach'",
    JSON.stringify({ microsoft: 1000, google: 1000, other: 1000 }));
});

test('Kokal sends directly, signed, with one Reply-To; never from the main domain', async () => {
  const outreach = queue.outreachAccounts();
  assert.equal(outreach.length, 3);
  const tpl = await api('POST', '/templates', { name: 'Intro', subject: 'Hi {{first_name}}', body: 'Freight idea for {{company}}' });
  const ids = [];
  for (let i = 0; i < 6; i++) ids.push((await api('POST', '/contacts', { email: `buyer${i}@company${i}.com`, first_name: `B${i}` })).id);
  ids.push((await api('POST', '/contacts', { email: 'second@company0.com', first_name: 'Second' })).id);

  // No account chosen = rotate. Six companies over three subdomains; same company, same sender.
  const r = await api('POST', '/send', { contact_ids: ids, template_id: tpl.id });
  assert.equal(r.queued, 7);
  const per = db.all("SELECT account_id, COUNT(*) n FROM messages GROUP BY account_id");
  assert.deepEqual(per.map((x) => x.n).sort(), [2, 2, 3]);
  assert.equal(db.all("SELECT DISTINCT account_id FROM messages WHERE to_email LIKE '%@company0.com'").length, 1);

  for (let k = 0; k < 20 && received.length < 7; k++) { await queue.processQueue(); await new Promise((res) => setTimeout(res, 100)); }
  assert.ok(await waitFor(() => received.length >= 7), `sent ${received.length}`);
  for (const { mail, envelope, helo, raw } of received) {
    const from = mail.from.value[0].address;
    const msg = db.get('SELECT * FROM messages WHERE to_email = ?', mail.to.value[0].address);
    assert.match(from, /^hello@[a-z]+\.acmefreight\.com$/);
    assert.equal(mail.replyTo.value[0].address, 'replies@reply.acmefreight.com');
    assert.equal(envelope.mailFrom.address, `bounce+${msg.token}@reply.acmefreight.com`);
    assert.equal(helo, 'mail.acmefreight.com');
    assert.match(raw, new RegExp(`DKIM-Signature:[^]*d=${from.split('@')[1].replace(/\./g, '\\.')}`));
  }
  assert.equal(db.get("SELECT COUNT(*) n FROM messages WHERE status = 'sent'").n, 7);
});

test('the reply inbox receives replies and bounces, flags questions, and forwards them to Outlook', async () => {
  await api('POST', '/setup/domains', { main_domain: 'acmefreight.com', forward_to: 'alex@acmefreight.com' });
  const sent = db.get("SELECT * FROM messages WHERE to_email = 'buyer1@company1.com'");
  const before = received.length;

  await deliverToKokal({
    envelope: { from: 'buyer1@company1.com', to: ['replies@reply.acmefreight.com'] },
    from: '"Buyer One" <buyer1@company1.com>', to: 'replies@reply.acmefreight.com', subject: `Re: ${sent.subject}`,
    messageId: '<their-1@company1.com>', inReplyTo: sent.message_id, references: sent.message_id,
    text: 'Hi, could you send rates for 10 containers a month to Hamburg?\n\nOn Mon, Kokal wrote:\n> Freight idea',
  });
  assert.ok(await waitFor(() => db.get('SELECT 1 FROM inbound WHERE from_email = ?', 'buyer1@company1.com')));
  const list = await api('GET', '/inbound?needs=1');
  assert.equal(list.length, 1);
  assert.equal(list[0].response_reason, 'Asked a question');
  assert.equal(db.get('SELECT label FROM messages WHERE id = ?', sent.id).label, 'replied');

  // Forwarded to the main mailbox right away, in the same email chain; pressing Reply there answers
  // the prospect in the thread they already have.
  assert.ok(await waitFor(() => received.length === before + 1));
  const fwd = received.at(-1);
  assert.deepEqual(fwd.envelope.rcptTo.map((x) => x.address), ['alex@acmefreight.com']);
  assert.equal(fwd.mail.replyTo.value[0].address, 'buyer1@company1.com');
  assert.equal(fwd.mail.subject, `Re: ${sent.subject}`, 'the same subject, so it threads');
  assert.equal(fwd.mail.inReplyTo, '<their-1@company1.com>');
  assert.deepEqual([].concat(fwd.mail.references), [sent.message_id, '<their-1@company1.com>']);
  assert.match(fwd.mail.text, /^Hi, could you send rates for 10 containers/);
  assert.match(fwd.mail.text, /wrote:\n> Freight idea for Company1/);
  assert.doesNotMatch(fwd.mail.text, /flagged|Press Reply|#\/inbox/, 'nothing internal that would be quoted back to them');
  assert.equal(fwd.mail.headers.get('x-kokal-needs-reply'), 'Asked a question');
  assert.ok(await waitFor(() => db.get("SELECT forwarded_to FROM inbound WHERE from_email = 'buyer1@company1.com'").forwarded_to === 'alex@acmefreight.com'));

  // A bounce comes back to bounce+<token>@: matched by the address alone.
  const victim = db.get("SELECT * FROM messages WHERE to_email = 'buyer2@company2.com'");
  const dsn = fs.readFileSync(new URL('./fixtures/bounce.eml', import.meta.url), 'utf8')
    .replaceAll('nobody@acme.com', 'buyer2@company2.com').replace(/Message-ID: <kokal\.[^\n]+\n/, '');
  await deliverToKokal({ envelope: { from: '', to: [`bounce+${victim.token}@reply.acmefreight.com`] }, raw: dsn });
  assert.ok(await waitFor(() => db.get('SELECT label FROM messages WHERE id = ?', victim.id).label === 'bounced'));
  assert.ok(db.get("SELECT 1 FROM suppressions WHERE email = 'buyer2@company2.com'"));
  assert.equal(received.length, before + 1, 'bounces are not forwarded');

  // A human "no thanks" and an out-of-office are filed in Kokal, not forwarded.
  const s3 = db.get("SELECT * FROM messages WHERE to_email = 'buyer3@company3.com'");
  await deliverToKokal({ from: 'buyer3@company3.com', to: 'replies@reply.acmefreight.com', subject: `Re: ${s3.subject}`, inReplyTo: s3.message_id, text: "Thanks, but we're not interested at the moment." });
  const s4 = db.get("SELECT * FROM messages WHERE to_email = 'buyer4@company4.com'");
  await deliverToKokal({ from: 'buyer4@company4.com', to: 'replies@reply.acmefreight.com', subject: `Automatic reply: ${s4.subject}`, inReplyTo: s4.message_id,
    headers: { 'Auto-Submitted': 'auto-replied' }, text: 'I am out of the office until Monday 14 December with limited access to email.' });
  assert.ok(await waitFor(() => db.get("SELECT COUNT(*) n FROM inbound WHERE from_email IN ('buyer3@company3.com','buyer4@company4.com')").n === 2));
  assert.equal(db.get("SELECT classification FROM inbound WHERE from_email = 'buyer4@company4.com'").classification, 'out_of_office');
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(received.length, before + 1, 'only replies that need a person are forwarded');

  // Not an open relay.
  await assert.rejects(deliverToKokal({ from: 'x@spam.com', to: 'someone@gmail.com', subject: 'relay', text: 'x' }), /Relay access denied/);
});

test('answer a reply from the main mailbox, or mark it answered in Outlook', async () => {
  const id = setup.connectMainMailbox({ email: 'alex@acmefreight.com', password: 'Main#1', name: 'Alex' });
  db.run('UPDATE mail_accounts SET smtp_host = ?, smtp_port = ?, smtp_secure = 0 WHERE id = ?', '127.0.0.1', internet.server.address().port, id);
  assert.equal(queue.mainAccount().id, id);
  assert.ok(!queue.outreachAccounts().some((a) => a.id === id));
  // Choosing the main mailbox for outreach is refused.
  const tpl = db.get('SELECT id FROM templates LIMIT 1');
  await assert.rejects(api('POST', '/send', { contact_ids: [db.get('SELECT id FROM contacts LIMIT 1').id], template_id: tpl.id, account_id: id }), /main domain/);

  const [item] = await api('GET', '/inbound?needs=1');
  const detail = await api('GET', `/inbound/${item.id}`);
  assert.equal(detail.reply_from.email, 'alex@acmefreight.com');
  assert.doesNotMatch(detail.body, /Freight idea/, 'quoted text is stripped');

  const before = received.length;
  const out = await api('POST', `/inbound/${item.id}/reply`, { body: 'Hi, attached are our rates. Alex' });
  assert.equal(out.from, 'alex@acmefreight.com');
  assert.ok(await waitFor(() => received.length === before + 1));
  const m = received.at(-1).mail;
  assert.equal(m.from.value[0].address, 'alex@acmefreight.com');
  assert.equal(m.to.value[0].address, 'buyer1@company1.com');
  assert.equal(m.inReplyTo, '<their-1@company1.com>');
  assert.match(m.text, /attached are our rates[\s\S]*> Hi, could you send rates/);
  assert.equal((await api('GET', '/stats')).needs_reply, 0);
  // the Inbox filter counts
  const counts = await api('GET', '/inbound/counts');
  assert.equal(counts.needs_reply, 0);
  assert.ok(counts.answered >= 1);
  assert.equal(counts.all, db.get('SELECT COUNT(*) n FROM inbound').n);
  assert.equal(counts.by_type.out_of_office, 1);
  assert.ok('contact_status' in detail && 'campaign_name' in detail);

  await api('POST', `/inbound/${item.id}/reopen`);
  assert.equal((await api('GET', '/inbound/counts')).needs_reply, 1);
  await api('POST', `/inbound/${item.id}/handled`, { how: 'outlook' });
  assert.equal((await api('GET', '/inbound/counts')).needs_reply, 0);
});

test('with no forwarding address, replies that need a person go to the main mailbox; failed forwards are retried', async () => {
  db.setSettings({ forward_replies_to: '' });
  const { forwardAddress, retryForwards } = await import('../src/mail/receive.js');
  assert.equal(forwardAddress(), 'alex@acmefreight.com');            // the main mailbox from the test above
  const sent = db.get("SELECT * FROM messages WHERE to_email = 'buyer5@company5.com'");
  const before = received.length;
  await deliverToKokal({ from: 'buyer5@company5.com', to: 'replies@reply.acmefreight.com', subject: `Re: ${sent.subject}`,
    messageId: '<their-5@company5.com>', inReplyTo: sent.message_id, references: sent.message_id, text: 'Interested. Can we talk on Thursday?' });
  assert.ok(await waitFor(() => received.length === before + 1));
  assert.deepEqual(received.at(-1).envelope.rcptTo.map((x) => x.address), ['alex@acmefreight.com']);
  assert.equal(received.at(-1).mail.inReplyTo, '<their-5@company5.com>');
  // A forward that failed is sent again by the background retry; one that never failed is left alone.
  db.run("UPDATE inbound SET forwarded_at = NULL, forward_tries = 1 WHERE from_email = 'buyer5@company5.com'");
  assert.equal(await retryForwards(), 1);
  assert.ok(await waitFor(() => received.length === before + 2));
  assert.equal(await retryForwards(), 0);
});

test('reply inbox test: an email to the reply address arrives, is never filed as a reply, and a test forward goes out', async () => {
  await api('POST', '/setup/domains', { main_domain: 'acmefreight.com', forward_to: 'alex@acmefreight.com' });
  const replies = db.get('SELECT COUNT(*) n FROM inbound').n;
  const before = received.length;
  let ov = await api('POST', '/setup/test-inbox');
  assert.equal(ov.inbox_test.state, 'sent');
  assert.ok(await waitFor(() => received.length === before + 1));
  const test = received.at(-1);
  assert.deepEqual(test.envelope.rcptTo.map((r) => r.address), ['replies@reply.acmefreight.com']);
  // What reached "the internet" is what the reply domain's MX would hand to Kokal.
  await deliverToKokal({ envelope: { from: 'bounce@reply.acmefreight.com', to: ['replies@reply.acmefreight.com'] }, raw: test.raw });
  assert.ok(await waitFor(() => received.length === before + 2));
  assert.deepEqual(received.at(-1).envelope.rcptTo.map((r) => r.address), ['alex@acmefreight.com']);
  assert.match(received.at(-1).mail.subject, /inbox test/);
  ov = await api('GET', '/setup');
  assert.equal(ov.inbox_test.state, 'done');
  assert.equal(ov.inbox_test.forward.ok, true);
  assert.equal(db.get('SELECT COUNT(*) n FROM inbound').n, replies, 'not filed in the Inbox');
});

test('more than 8 sending subdomains, and one sending pace for all of them', async () => {
  let ov = await api('POST', '/setup/domains', { main_domain: 'acmefreight.com', count: 12 });
  assert.equal(ov.subdomains.length, 12);
  assert.equal(ov.max_subdomains, 20);
  assert.equal(new Set(ov.subdomains.map((d) => d.domain)).size, 12);
  assert.ok(ov.subdomains.every((d) => d.account), 'a sender on each');

  assert.equal(ov.pace.senders, 12);
  ov = await api('POST', '/setup/pace', { preset: 'balanced' });
  assert.equal(ov.pace.preset, 'balanced');
  assert.equal(ov.pace.daily_limit, 250);
  ov = await api('POST', '/setup/pace', { preset: 'custom', daily_limit: 60, min_delay_sec: 120, max_delay_sec: 300, warmup_enabled: true });
  assert.deepEqual([ov.pace.preset, ov.pace.daily_limit, ov.pace.min_delay_sec, ov.pace.max_delay_sec, ov.pace.warmup_enabled, ov.pace.mixed], ['custom', 60, 120, 300, true, false]);
  const accs = db.all("SELECT * FROM mail_accounts WHERE role = 'outreach' AND transport = 'direct'");
  assert.ok(accs.every((a) => a.daily_limit === 60 && a.min_delay_sec === 120));
  await assert.rejects(api('POST', '/setup/pace', { preset: 'custom', daily_limit: 5000 }), /between 1 and 500/);
  await assert.rejects(api('POST', '/setup/pace', { preset: 'custom', min_delay_sec: 300, max_delay_sec: 100 }), /at least the shortest/);
  ov = await api('POST', '/setup/pace', { preset: 'custom', daily_limit: 60, min_delay_sec: 120, max_delay_sec: 300, warmup_enabled: false });
  assert.ok(ov.pace.warnings.some((w) => /Warm-up is off/.test(w)));

  // Automatic pauses end after 5 minutes by default; it can be set longer.
  assert.equal(ov.pace.resume_after_minutes, 5);
  ov = await api('POST', '/setup/pace', { preset: 'balanced', resume_after_minutes: 60 });
  assert.equal(ov.pace.resume_after_minutes, 60);
  await assert.rejects(api('POST', '/setup/pace', { preset: 'balanced', resume_after_minutes: 7 }), /Resume after/);

  // Pause and resume one subdomain by hand.
  const id = ov.subdomains[0].account.id;
  await api('POST', `/accounts/${id}/pause`);
  ov = await api('GET', '/setup');
  assert.deepEqual([ov.subdomains[0].account.paused, ov.subdomains[0].account.pause_manual], [true, true]);
  assert.equal(ov.subdomains[1].account.paused, false);
  await api('POST', `/accounts/${id}/resume`);
  ov = await api('GET', '/setup');
  assert.equal(ov.subdomains[0].account.paused, false);

  // Warm-up, one subdomain at a time: off sends the full daily limit; on starts low again.
  let w = (await api('POST', `/accounts/${id}/warmup`, { on: false })).warmup;
  assert.deepEqual([w.on, w.today, w.days_left], [false, w.full, 0]);
  w = (await api('POST', `/accounts/${id}/warmup`, { on: true })).warmup;
  assert.equal(w.on, true);
  assert.ok(w.today < w.full && w.days_left > 0);
  assert.equal(db.get('SELECT warmup_started_at FROM mail_accounts WHERE id = ?', id).warmup_started_at, null);
  ov = await api('GET', '/setup');
  assert.equal(ov.subdomains[0].account.warmup.on, true);
  assert.equal(ov.subdomains[1].account.warmup.on, true);
  await assert.rejects(api('POST', '/accounts/99999/warmup', { on: true }), /No such sender/);
});

test('while Email setup is locked, record values are hidden: no DKIM keys, no copy-all text, nothing to download', async () => {
  const open = await api('GET', '/setup');
  assert.ok(open.subdomains[0].records.some((r) => /^v=DKIM1/.test(r.value)));
  db.setSettings({ email_locked: '1', email_unlocked_until: '' });
  try {
    const ov = await api('GET', '/setup');
    assert.equal(ov.records_hidden, true);
    assert.equal(ov.dns_text, '');
    const all = [...ov.server.records, ...ov.subdomains.flatMap((d) => d.records)];
    assert.ok(all.length && all.every((r) => r.value === '' && r.hidden));
    assert.ok(all.some((r) => /_domainkey/.test(r.name)), 'names stay, so you can see what exists');
    const body = JSON.stringify(ov) + JSON.stringify(await api('GET', '/domains'));
    assert.doesNotMatch(body, /v=DKIM1|v=spf1|p=MIIB/);
    const waiting = await (await fetch(`${base}/api/dkim-waiting`)).json();
    assert.ok(waiting.every((k) => k.value === ''));
  } finally {
    db.setSettings({ email_locked: '0' });
  }
  assert.equal((await api('GET', '/setup')).records_hidden, undefined);
});

test('the app\'s page and scripts are never cached stale: an update shows without a hard refresh', async () => {
  for (const p of ['/', '/app.js', '/styles.css', '/setup']) {
    const r = await fetch(base + p);
    assert.equal(r.status, 200, p);
    assert.equal(r.headers.get('cache-control'), 'no-cache', p);
  }
  assert.match(await (await fetch(base + '/app.js')).text(), /id="rebalance"[^]*Rebalance queue[^]*onRebalance\(renderDashboard\)/);
});
