// Many companies on one Kokal: sign-up by work email, verification, admin approval,
// each company's data kept apart, mail and tracking routed to the right company.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import nodemailer from 'nodemailer';
import { SMTPServer } from 'smtp-server';
import { simpleParser } from 'mailparser';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kokal-auth-'));
process.env.DATA_DIR = dir;
process.env.DB_PATH = path.join(dir, 'default.sqlite');
process.env.DISABLE_WORKERS = '1';
process.env.KOKAL_NO_DNS = '1';
delete process.env.KOKAL_NO_AUTH;
process.env.MULTI_COMPANY = '1';
process.env.PLATFORM_ADMINS = 'rahul@kokallogistics.com';
process.env.MAIL_HOST = 'mail.kokallogistics.com';
process.env.SERVER_IP = '203.0.113.7';

const mails = [];
let internet, inbound, server, base, db, platform;

before(async () => {
  internet = new SMTPServer({
    authOptional: true, disabledCommands: ['STARTTLS'],
    onData(stream, s, cb) {
      const chunks = [];
      stream.on('data', (c) => chunks.push(c));
      stream.on('end', async () => { mails.push(await simpleParser(Buffer.concat(chunks))); cb(); });
    },
  });
  await new Promise((r) => internet.listen(0, '127.0.0.1', r));
  process.env.KOKAL_MX_OVERRIDE = `127.0.0.1:${internet.server.address().port}`;
  const { createApp } = await import('../src/server.js');
  db = await import('../src/db.js');
  platform = await import('../src/platform.js');
  inbound = (await import('../src/mail/inbound-server.js')).startInboundServer(0, '127.0.0.1');
  await new Promise((r) => (inbound.server.listening ? r() : inbound.server.once('listening', r)));
  server = createApp().listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server?.close(); internet?.close(); inbound?.close(); fs.rmSync(dir, { recursive: true, force: true }); });

/** A browser: keeps its own session cookie. */
function browser() {
  let cookie = '';
  const call = async (method, url, body, { raw = false } = {}) => {
    const r = await fetch(`${base}${url}`, { method, redirect: 'manual', headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const set = r.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0].endsWith('=') ? '' : set.split(';')[0];
    if (raw) return r;
    const j = await r.json();
    if (!r.ok) throw Object.assign(new Error(j.error), { status: r.status });
    return j;
  };
  return { call, api: (m, u, b) => call(m, `/api${u}`, b) };
}
const waitFor = async (fn, ms = 4000) => { const end = Date.now() + ms; while (Date.now() < end) { if (fn()) return true; await new Promise((r) => setTimeout(r, 25)); } return false; };
const linkIn = async (to, re) => {
  assert.ok(await waitFor(() => mails.some((m) => m.to.value[0].address === to && re.test(m.text))), `no email to ${to}`);
  return mails.filter((m) => m.to.value[0].address === to && re.test(m.text)).at(-1).text.match(re)[0];
};
async function signUpAndVerify(b, email, name, company) {
  await b.api('POST', '/auth/signup', { email, name, password: 'correct horse 1', company });
  const link = await linkIn(email, /http\S+\/verify\?token=\S+/);
  const r = await b.call('GET', new URL(link).pathname + new URL(link).search, null, { raw: true });
  return r.headers.get('location');
}

const rahul = browser();
const priya = browser();
const acme = browser();
const anon = browser();

test('only work emails can sign up; the first person of a company becomes its admin after confirming', async () => {
  await assert.rejects(anon.api('POST', '/auth/signup', { email: 'someone@gmail.com', name: 'X', password: 'longenough1' }), /company email/);
  await assert.rejects(anon.api('POST', '/auth/signup', { email: 'a@b.com', name: 'X', password: 'short' }), /8 characters/);
  await assert.rejects(anon.api('GET', '/contacts'), (e) => e.status === 401);

  await rahul.api('POST', '/auth/signup', { email: 'Rahul@KokalLogistics.com', name: 'Rahul', password: 'correct horse 1', company: 'Kokal Logistics' });
  await assert.rejects(rahul.api('POST', '/auth/login', { email: 'rahul@kokallogistics.com', password: 'correct horse 1' }), /Confirm your email/);
  const link = await linkIn('rahul@kokallogistics.com', /http\S+\/verify\?token=\S+/);
  const r = await rahul.call('GET', new URL(link).pathname + new URL(link).search, null, { raw: true });
  assert.equal(r.headers.get('location'), '/#/login?verified=active');
  await assert.rejects(rahul.api('POST', '/auth/login', { email: 'rahul@kokallogistics.com', password: 'wrong password' }), /Wrong email or password/);
  await rahul.api('POST', '/auth/login', { email: 'rahul@kokallogistics.com', password: 'correct horse 1' });
  const me = await rahul.api('GET', '/me');
  assert.equal(me.user.role, 'admin');
  assert.equal(me.workspace.domain, 'kokallogistics.com');
  assert.equal(me.platform_admin, true);
  assert.equal((await rahul.api('GET', '/settings')).company_name, 'Kokal Logistics');
});

test('a colleague waits for an admin to approve them', async () => {
  assert.equal(await signUpAndVerify(priya, 'priya@kokallogistics.com', 'Priya'), '/#/login?verified=pending');
  await linkIn('rahul@kokallogistics.com', /Priya \(priya@kokallogistics\.com\)/);
  await assert.rejects(priya.api('POST', '/auth/login', { email: 'priya@kokallogistics.com', password: 'correct horse 1' }), /needs to approve/);
  const users = await rahul.api('GET', '/users');
  const p = users.find((u) => u.email === 'priya@kokallogistics.com');
  assert.equal(p.status, 'pending');
  await rahul.api('POST', `/users/${p.id}/approve`);
  await priya.api('POST', '/auth/login', { email: 'priya@kokallogistics.com', password: 'correct horse 1' });
  assert.equal((await priya.api('GET', '/me')).user.role, 'member');
  await assert.rejects(priya.api('GET', '/users'), /company admins/);
  await assert.rejects(priya.api('GET', '/platform/workspaces'), /platform admins/);
  await assert.rejects(rahul.api('POST', `/users/${(await rahul.api('GET', '/me')).user.id}/make_member`), /at least one admin/);
  // Turning someone off signs them out at once.
  await rahul.api('POST', `/users/${p.id}/disable`);
  await assert.rejects(priya.api('GET', '/contacts'), (e) => e.status === 401);
  await rahul.api('POST', `/users/${p.id}/enable`);
});

test("each company sees only its own data and sets up only its own domain", async () => {
  await signUpAndVerify(acme, 'ceo@acme.com', 'Ana', 'Acme Freight');
  await acme.api('POST', '/auth/login', { email: 'ceo@acme.com', password: 'correct horse 1' });
  assert.equal((await acme.api('GET', '/me')).user.role, 'admin');
  await acme.api('POST', '/contacts', { email: 'buyer@shipper.com', first_name: 'Buyer' });
  await rahul.api('POST', '/contacts', { email: 'lead@importer.com', first_name: 'Lead' });
  const emails = async (b) => { const r = await b.api('GET', '/contacts'); return r.items.map((c) => c.email); };
  assert.deepEqual(await emails(acme), ['buyer@shipper.com']);
  assert.deepEqual(await emails(rahul), ['lead@importer.com']);
  assert.ok(fs.existsSync(path.join(dir, 'workspaces', 'acme.com.sqlite')));

  await assert.rejects(acme.api('POST', '/setup/domains', { main_domain: 'kokallogistics.com' }), /signed up with acme\.com/);
  const a = await acme.api('POST', '/setup/domains', { main_domain: 'acme.com', count: 2 });
  assert.equal(a.server.mail_host, 'mail.kokallogistics.com');
  assert.equal(a.server.shared, true);
  assert.deepEqual(a.server.records.map((r) => `${r.type} ${r.host}`).sort(), ['MX reply', 'TXT _dmarc.reply', 'TXT kokal' + new Date().getFullYear() + '._domainkey.reply', 'TXT reply'].sort());
  assert.equal(a.server.records.find((r) => r.type === 'MX').value, 'mail.kokallogistics.com');
  assert.match(a.subdomains[0].records.find((r) => r.type === 'TXT' && /^v=spf1/.test(r.value)).value, /ip4:203\.0\.113\.7/);
  const k = await rahul.api('POST', '/setup/domains', { main_domain: 'kokallogistics.com', count: 2 });
  assert.ok(k.server.records.some((r) => r.type === 'PTR'), 'the company that owns the server name sets its A and reverse DNS');
});

test('replies, bounces and tracking land in the company that sent the email', async () => {
  const acmeWs = platform.workspaceByDomain('acme.com');
  const kokalWs = platform.workspaceByDomain('kokallogistics.com');
  const token = 'abcdef0123456789abcdef01';
  db.inWorkspace(acmeWs, () => {
    const c = db.get("SELECT id FROM contacts WHERE email = 'buyer@shipper.com'");
    db.run("INSERT INTO messages (token, contact_id, kind, to_email, subject, status, sent_at, message_id) VALUES (?, ?, 'initial', 'buyer@shipper.com', 'Hello', 'sent', datetime('now', '-1 hour'), ?)", token, c.id, `<kokal.${token}@acme.com>`);
  });
  const send = (mail) => nodemailer.createTransport({ host: '127.0.0.1', port: inbound.server.address().port, secure: false, ignoreTLS: true }).sendMail(mail);
  await send({ from: 'buyer@shipper.com', to: 'replies@reply.acme.com', subject: 'Re: Hello', inReplyTo: `<kokal.${token}@acme.com>`, text: 'What are your rates to Hamburg?' });
  const inAcme = () => db.inWorkspace(acmeWs, () => db.get("SELECT * FROM inbound WHERE from_email = 'buyer@shipper.com'"));
  assert.ok(await waitFor(() => inAcme()));
  assert.equal(inAcme().needs_response, 1);
  assert.equal(db.inWorkspace(kokalWs, () => db.get('SELECT COUNT(*) n FROM inbound').n), 0);
  await assert.rejects(send({ from: 'x@spam.com', to: 'someone@unknown-company.com', subject: 'relay', text: 'x' }), /Relay access denied/);

  await fetch(`${base}/t/o/${token}.gif`, { headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0)' } });
  assert.ok(await waitFor(() => db.inWorkspace(acmeWs, () => db.get('SELECT open_count FROM messages WHERE token = ?', token)).open_count === 1));
});

test('platform admins see every company and can suspend one', async () => {
  const r = await rahul.api('GET', '/platform/workspaces');
  assert.deepEqual(r.workspaces.map((w) => w.domain).sort(), ['acme.com', 'kokallogistics.com']);
  const a = r.workspaces.find((w) => w.domain === 'acme.com');
  assert.equal(a.contacts, 1);
  assert.deepEqual(a.admins, ['ceo@acme.com']);
  await assert.rejects(rahul.api('POST', `/platform/workspaces/${platform.workspaceByDomain('kokallogistics.com').id}/suspended`), /own company/);
  await rahul.api('POST', `/platform/workspaces/${a.id}/suspended`, { reason: 'spam complaints' });
  await assert.rejects(acme.api('GET', '/contacts'), (e) => e.status === 401);
  await assert.rejects(acme.api('POST', '/auth/login', { email: 'ceo@acme.com', password: 'correct horse 1' }), /suspended/);
  assert.ok(!platform.activeWorkspaces().some((w) => w.domain === 'acme.com'), 'background sending skips it');
  await rahul.api('POST', `/platform/workspaces/${a.id}/active`);
  await acme.api('POST', '/auth/login', { email: 'ceo@acme.com', password: 'correct horse 1' });
});

test('forgotten password', async () => {
  await anon.api('POST', '/auth/forgot', { email: 'nobody@acme.com' });   // no hint whether the account exists
  await anon.api('POST', '/auth/forgot', { email: 'priya@kokallogistics.com' });
  const link = await linkIn('priya@kokallogistics.com', /http\S+#\/reset\?token=\S+/);
  const token = new URL(link.replace('#/', '')).searchParams.get('token');
  await priya.api('POST', '/auth/reset', { token, password: 'a new password 2' });
  await assert.rejects(priya.api('POST', '/auth/reset', { token, password: 'again again 3' }), /expired or was already used/);
  await assert.rejects(anon.api('POST', '/auth/login', { email: 'priya@kokallogistics.com', password: 'correct horse 1' }), /Wrong/);
  await anon.api('POST', '/auth/login', { email: 'priya@kokallogistics.com', password: 'a new password 2' });
});
