import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SMTPServer } from 'smtp-server';
import { simpleParser } from 'mailparser';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kokal-setup-'));
process.env.DATA_DIR = dir;
process.env.DB_PATH = path.join(dir, 'test.sqlite');
process.env.DISABLE_WORKERS = '1';
process.env.KOKAL_NO_DNS = '1';
process.env.ADMIN_PASSWORD = '';

const received = [];
let smtp, server, base, db, queue, setup, inbox, classify;

before(async () => {
  smtp = new SMTPServer({
    authOptional: true, disabledCommands: ['STARTTLS'],
    onAuth(auth, s, cb) { cb(null, { user: auth.username }); },
    onData(stream, s, cb) {
      const chunks = [];
      stream.on('data', (c) => chunks.push(c));
      stream.on('end', async () => { received.push({ envelope: s.envelope, mail: await simpleParser(Buffer.concat(chunks)) }); cb(); });
    },
  });
  await new Promise((r) => smtp.listen(0, '127.0.0.1', r));
  const { createApp } = await import('../src/server.js');
  db = await import('../src/db.js');
  queue = await import('../src/mail/queue.js');
  setup = await import('../src/setup.js');
  inbox = await import('../src/mail/inbox.js');
  classify = await import('../src/mail/classify.js');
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

test('replies that ask something or show interest need a person', () => {
  const { needsReply } = classify;
  assert.equal(needsReply('Could you send your rates for FCL to Rotterdam').needed, true);
  assert.equal(needsReply('What are your transit times?').needed, true);
  assert.equal(needsReply("Sounds good, we're interested. Call me Thursday.").needed, true);
  assert.equal(needsReply("Thanks, but we're not interested at the moment.").needed, false);
  assert.equal(needsReply('Noted, thanks.').needed, false);
});

test('main domain in, DNS out; one password connects every subdomain mailbox', async () => {
  const ov = await api('POST', '/setup/domains', { main_domain: 'https://www.KokalLogistics.com/', provider: 'hostinger', count: 3, sender_name: 'Kokal Logistics' });
  assert.equal(ov.main_domain, 'kokallogistics.com');
  assert.equal(ov.subdomains.length, 3);
  assert.ok(ov.subdomains.every((d) => d.domain.endsWith('.kokallogistics.com') && d.domain !== 'kokallogistics.com'));
  const first = ov.subdomains[0];
  const host = first.domain.split('.')[0];
  // Hosts are what a DNS editor asks for, relative to the main domain.
  assert.deepEqual(first.records.map((r) => [r.type, r.host]).sort(), [
    ['CNAME', `hostingermail-a._domainkey.${host}`], ['CNAME', `hostingermail-b._domainkey.${host}`], ['CNAME', `hostingermail-c._domainkey.${host}`],
    ['MX', host], ['MX', host], ['TXT', host], ['TXT', `_dmarc.${host}`],
  ].sort());
  assert.match(ov.dns_text, new RegExp(`TXT\\t${host}\\tv=spf1 include:_spf.mail.hostinger.com`));
  // Asking again doesn't add more; asking for 4 adds one.
  assert.equal((await api('POST', '/setup/domains', { main_domain: 'kokallogistics.com', provider: 'hostinger', count: 3 })).subdomains.length, 3);

  await assert.rejects(api('POST', '/setup/domains', { main_domain: 'not a domain' }), /main domain/);
  assert.throws(() => setup.connectMailboxes({ mainEmail: 'me@other.com', mainPassword: 'x', password: 'pw' }), /must be on kokallogistics\.com/);

  const r = setup.connectMailboxes({ password: 'Secret#1', mainEmail: 'rahul@kokallogistics.com', mainPassword: 'Main#1', timezone: 'Asia/Kolkata' });
  assert.equal(r.created.length, 4);
  const accs = db.all('SELECT * FROM mail_accounts ORDER BY id');
  const outreach = accs.filter((a) => a.role === 'outreach');
  assert.equal(outreach.length, 3);
  assert.ok(outreach.every((a) => a.from_email.startsWith('hello@') && a.smtp_host === 'smtp.hostinger.com' && a.smtp_port === 465
    && a.imap_host === 'imap.hostinger.com' && a.smtp_user === a.from_email && a.from_name === 'Kokal Logistics' && a.timezone === 'Asia/Kolkata'));
  const main = accs.find((a) => a.role === 'main');
  assert.equal(main.from_email, 'rahul@kokallogistics.com');
  assert.equal(main.imap_host, null, 'Kokal never reads the main inbox');
  assert.equal(r.ready, true);
  assert.equal(r.main_mailbox.email, 'rahul@kokallogistics.com');

  // Point every mailbox at the local test SMTP server.
  db.run('UPDATE mail_accounts SET smtp_host = ?, smtp_port = ?, smtp_secure = 0, imap_host = NULL, min_delay_sec = 0, max_delay_sec = 0, per_minute = 6000, daily_limit = 1000, warmup_enabled = 0, window_start = ?, window_end = ?, send_days = ?, provider_caps = ?',
    '127.0.0.1', smtp.server.address().port, '00:00', '23:59', '0,1,2,3,4,5,6', JSON.stringify({ microsoft: 1000, google: 1000, other: 1000 }));
});

test('outreach never uses the main domain and spreads across subdomains', async () => {
  const main = queue.mainAccount();
  const outreach = queue.outreachAccounts();
  assert.equal(outreach.length, 3);
  assert.ok(!outreach.some((a) => a.id === main.id));
  const tpl = await api('POST', '/templates', { name: 'Intro', subject: 'Hi {{first_name}}', body: 'Freight idea for {{company}}' });
  const ids = [];
  for (let i = 0; i < 6; i++) ids.push((await api('POST', '/contacts', { email: `buyer${i}@company${i}.com`, first_name: `B${i}` })).id);
  ids.push((await api('POST', '/contacts', { email: 'second@company0.com', first_name: 'Second' })).id);

  // Choosing the main mailbox for outreach is refused.
  await assert.rejects(api('POST', '/send', { contact_ids: ids, template_id: tpl.id, account_id: main.id }), /main domain/);
  // No account chosen = rotate. Six companies over three subdomains: two each; same company, same sender.
  const r = await api('POST', '/send', { contact_ids: ids, template_id: tpl.id });
  assert.equal(r.queued, 7);
  const per = db.all("SELECT account_id, COUNT(*) n FROM messages WHERE status IN ('queued','sending','sent') GROUP BY account_id ORDER BY account_id");
  assert.equal(per.length, 3);
  assert.deepEqual(per.map((x) => x.n).sort(), [2, 2, 3]);
  const sameCo = db.all("SELECT DISTINCT account_id FROM messages WHERE to_email LIKE '%@company0.com'");
  assert.equal(sameCo.length, 1);

  // Something queued on the main mailbox some other way is moved to a subdomain before sending.
  db.run("INSERT INTO messages (token, contact_id, account_id, template_id, kind, to_email) VALUES ('mainqueued000000000000aa', ?, ?, ?, 'initial', 'buyer5@company5.com')", ids[5], main.id, tpl.id);
  await queue.processQueue();
  for (let k = 0; k < 10 && received.length < 8; k++) { await queue.processQueue(); await new Promise((res) => setTimeout(res, 100)); }
  assert.ok(await waitFor(() => received.length >= 8));
  assert.ok(received.every((m) => !m.mail.from.value[0].address.endsWith('@kokallogistics.com') || m.mail.from.value[0].address.startsWith('hello@')));
  assert.equal(db.get("SELECT COUNT(*) n FROM messages WHERE account_id = ? AND sent_at IS NOT NULL", main.id).n, 0);
});

test('a reply with a question lands in Needs reply; answer it from the main domain', async () => {
  const sent = db.get("SELECT m.*, a.from_email via FROM messages m JOIN mail_accounts a ON a.id = m.account_id WHERE m.to_email = 'buyer1@company1.com'");
  const account = db.get('SELECT * FROM mail_accounts WHERE id = ?', sent.account_id);
  const raw = [
    'From: "Buyer One" <buyer1@company1.com>', `To: <${sent.via}>`, `Subject: Re: ${sent.subject}`, 'Message-ID: <their-1@company1.com>',
    `In-Reply-To: ${sent.message_id}`, `References: ${sent.message_id}`, 'Date: Mon, 07 Dec 2026 10:00:00 +0000', 'Content-Type: text/plain; charset=utf-8', '',
    'Hi, could you send rates for 10 containers a month to Hamburg?', '', 'On Mon, Kokal wrote:', '> Freight idea',
  ].join('\r\n');
  const r = inbox.handleInbound(await simpleParser(raw), raw, account);
  assert.equal(r.classification.type, 'reply');
  const plain = [
    'From: <buyer2@company2.com>', `To: <x@y.com>`, 'Subject: Re: hi', 'Message-ID: <their-2@company2.com>', 'Content-Type: text/plain', '', 'No thanks.',
  ].join('\r\n');
  inbox.handleInbound(await simpleParser(plain), plain, account);

  const stats = await api('GET', '/stats');
  assert.equal(stats.needs_reply, 1);
  const list = await api('GET', '/inbound?needs=1');
  assert.equal(list.length, 1);
  assert.equal(list[0].response_reason, 'Asked a question');
  const detail = await api('GET', `/inbound/${list[0].id}`);
  assert.equal(detail.reply_from.email, 'rahul@kokallogistics.com');
  assert.match(detail.body, /10 containers/);
  assert.doesNotMatch(detail.body, /Freight idea/, 'quoted text is stripped');
  assert.equal(detail.sent.subject, sent.subject);

  const before = received.length;
  const out = await api('POST', `/inbound/${list[0].id}/reply`, { body: 'Hi, attached are our rates. Rahul' });
  assert.equal(out.from, 'rahul@kokallogistics.com');
  assert.ok(await waitFor(() => received.length === before + 1));
  const m = received.at(-1).mail;
  assert.equal(m.from.value[0].address, 'rahul@kokallogistics.com');
  assert.equal(m.to.value[0].address, 'buyer1@company1.com');
  assert.equal(m.inReplyTo, '<their-1@company1.com>');
  assert.match(m.subject, /^Re: /);
  assert.match(m.text, /attached are our rates[\s\S]*> Hi, could you send rates/);
  assert.doesNotMatch(m.html || '', /\/t\/o\//, 'no tracking pixel on a personal reply');
  assert.equal((await api('GET', '/stats')).needs_reply, 0);
  assert.equal((await api('GET', '/inbound?needs=done'))[0].handled_how, 'kokal');

  // Reopen, then mark as answered in Outlook.
  await api('POST', `/inbound/${list[0].id}/reopen`);
  assert.equal((await api('GET', '/inbound/counts')).needs_reply, 1);
  await api('POST', `/inbound/${list[0].id}/handled`, { how: 'outlook' });
  assert.equal((await api('GET', '/inbound/counts')).needs_reply, 0);
});
