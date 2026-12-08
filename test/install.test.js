// A company's own Kokal: first-run setup with the installer's code, its branding, and
// sign-up only for the company's own domain.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SMTPServer } from 'smtp-server';
import { simpleParser } from 'mailparser';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kokal-install-'));
Object.assign(process.env, { DATA_DIR: dir, DB_PATH: path.join(dir, 'kokal.sqlite'), DISABLE_WORKERS: '1', KOKAL_NO_DNS: '1', SETUP_CODE: 'AB12CD34EF', UPDATE_DIR: path.join(dir, 'update') });
fs.mkdirSync(path.join(dir, 'update'));
for (const k of ['KOKAL_NO_AUTH', 'MULTI_COMPANY', 'PLATFORM_ADMINS', 'MAIL_HOST', 'SERVER_IP']) delete process.env[k];

const mails = [];
let internet, server, base;
before(async () => {
  internet = new SMTPServer({ authOptional: true, disabledCommands: ['STARTTLS'],
    onData(st, s, cb) { const c = []; st.on('data', (x) => c.push(x)); st.on('end', async () => { mails.push(await simpleParser(Buffer.concat(c))); cb(); }); } });
  await new Promise((r) => internet.listen(0, '127.0.0.1', r));
  process.env.KOKAL_MX_OVERRIDE = `127.0.0.1:${internet.server.address().port}`;
  const { createApp } = await import('../src/server.js');
  server = createApp().listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server?.close(); internet?.close(); fs.rmSync(dir, { recursive: true, force: true }); });

let cookie = '';
const api = async (method, url, body) => {
  const r = await fetch(`${base}/api${url}`, { method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const set = r.headers.get('set-cookie');
  if (set) cookie = set.split(';')[0];
  const j = await r.json();
  if (!r.ok) throw Object.assign(new Error(j.error), { status: r.status });
  return j;
};
const LOGO = `data:image/png;base64,${Buffer.from('fake-png').toString('base64')}`;
const first = { setup_code: 'ab12cd34ef', company: 'Kokal Logistics', domain: 'https://www.kokallogistics.com', brand_name: 'Kokal CRM', color: '#0a7d5a', logo: LOGO,
  name: 'Rahul', email: 'rahul@kokallogistics.com', password: 'correct horse 1', office_location: ' Mumbai, India ' };

test('a fresh install asks for the setup code, then the first person is the admin', async () => {
  const me = await api('GET', '/me');
  assert.equal(me.install_required, true);
  assert.equal(me.authenticated, false);
  await assert.rejects(api('POST', '/auth/signup', { email: 'x@kokallogistics.com', name: 'X', password: 'longenough1' }), /not set up yet/);
  await assert.rejects(api('POST', '/install', { ...first, setup_code: 'WRONG00000' }), /Wrong setup code/);
  await assert.rejects(api('POST', '/install', { ...first, email: 'rahul@gmail.com' }), /must be on kokallogistics\.com/);
  await api('POST', '/install', first);
  const after = await api('GET', '/me');
  assert.equal(after.install_required, false);
  assert.equal(after.user.role, 'admin');
  assert.equal(after.workspace.domain, 'kokallogistics.com');
  assert.equal(after.platform_admin, false, 'no All companies page on a company install');
  assert.equal((await api('GET', '/settings')).primary_domain, 'kokallogistics.com');
  // The office location sets the time zone of the sending hours.
  assert.equal((await api('GET', '/settings')).office_location, 'Mumbai, India');
  const shift = await api('GET', '/shift');
  assert.deepEqual([shift.office_tz, shift.office_tz_from, shift.byRecipient], ['Asia/Kolkata', 'office', false]);
  await assert.rejects(api('POST', '/install', first), /already set up/);
  // The single-company database is the default file, so an older install keeps its data.
  assert.ok(fs.existsSync(path.join(dir, 'kokal.sqlite')));
  assert.ok(!fs.existsSync(path.join(dir, 'workspaces', 'kokallogistics.com.sqlite')));
});

test('the branding is the company\'s own, shown before sign-in and changeable by admins', async () => {
  assert.deepEqual(await api('GET', '/brand'), { name: 'Kokal CRM', color: '#0a7d5a', logo: LOGO });
  await api('PUT', '/brand', { name: 'Kokal Freight Desk', color: '#123456' });
  assert.equal((await api('GET', '/brand')).name, 'Kokal Freight Desk');
  assert.equal((await api('GET', '/brand')).logo, LOGO, 'unchanged fields stay');
  await assert.rejects(api('PUT', '/brand', { logo: 'data:text/html;base64,PHNjcmlwdD4=' }), /PNG, JPG/);
  await assert.rejects(api('PUT', '/brand', { color: 'red' }), /colour/);
});

test('only the company\'s own domain can sign up, and joins after approval', async () => {
  const admin = cookie;
  cookie = '';
  await assert.rejects(api('POST', '/auth/signup', { email: 'ceo@acme.com', name: 'Ana', password: 'longenough1' }), /Only @kokallogistics\.com/);
  await api('POST', '/auth/signup', { email: 'priya@kokallogistics.com', name: 'Priya', password: 'longenough1' });
  const ok = () => mails.some((m) => m.to.value[0].address === 'priya@kokallogistics.com');
  for (let i = 0; i < 80 && !ok(); i++) await new Promise((r) => setTimeout(r, 25));
  const m = mails.find((x) => x.to.value[0].address === 'priya@kokallogistics.com');
  assert.equal(m.from.value[0].name, 'Kokal Freight Desk', 'account emails carry the brand');
  assert.match(m.subject, /Kokal Freight Desk/);
  const link = new URL(m.text.match(/http\S+/)[0]);
  const r = await fetch(`${base}${link.pathname}${link.search}`, { redirect: 'manual' });
  assert.equal(r.headers.get('location'), '/#/login?verified=pending');
  cookie = admin;
  const p = (await api('GET', '/users')).find((u) => u.email === 'priya@kokallogistics.com');
  assert.equal(p.status, 'pending');
  await api('POST', `/users/${p.id}/approve`);
  cookie = '';
  await api('POST', '/auth/login', { email: 'priya@kokallogistics.com', password: 'longenough1' });
  await assert.rejects(api('PUT', '/brand', { name: 'Mine' }), /company admins/);
});

test('Email setup is for admins only, and once locked it needs the admin\'s password to change', async () => {
  // Priya is a member: Email setup is closed to her, other settings are not.
  cookie = '';
  await api('POST', '/auth/login', { email: 'priya@kokallogistics.com', password: 'longenough1' });
  await assert.rejects(api('GET', '/setup'), { status: 403, message: /company admins/ });
  await assert.rejects(api('PUT', '/settings', { forward_replies_to: 'me@kokallogistics.com' }), { status: 403 });
  await assert.rejects(api('POST', '/setup/unlock', { password: 'longenough1' }), { status: 403 });
  await api('PUT', '/settings', { shift_start: '10:00' });

  cookie = '';
  await api('POST', '/auth/login', { email: 'rahul@kokallogistics.com', password: 'correct horse 1' });
  assert.equal((await api('GET', '/setup')).lock.locked, false);
  await api('PUT', '/settings', { forward_replies_to: 'sales@kokallogistics.com' });

  const locked = (await api('POST', '/setup/lock')).lock;
  assert.deepEqual([locked.locked, locked.open, locked.locked_by], [true, false, 'Rahul']);
  await assert.rejects(api('PUT', '/settings', { forward_replies_to: 'other@kokallogistics.com' }), { status: 423, message: /locked/ });
  await assert.rejects(api('POST', '/setup/domains', { main_domain: 'kokallogistics.com' }), { status: 423 });
  await assert.rejects(api('DELETE', '/accounts/1'), { status: 423 });
  await api('PUT', '/settings', { email_locked: '0', shift_end: '18:00' });   // the lock can't be switched off through settings
  assert.equal((await api('GET', '/setup')).lock.open, false);
  assert.equal((await api('GET', '/settings')).forward_replies_to, 'sales@kokallogistics.com');

  await assert.rejects(api('POST', '/setup/unlock', { password: 'wrong password' }), { status: 403, message: /password is wrong/ });
  const open = (await api('POST', '/setup/unlock', { password: 'correct horse 1' })).lock;
  assert.equal(open.open, true);
  assert.ok(Math.abs(Date.parse(open.unlocked_until) - Date.now() - 15 * 60_000) < 60_000, 'open for 15 minutes');
  await api('PUT', '/settings', { forward_replies_to: 'deals@kokallogistics.com' });

  // After 15 minutes it locks again by itself.
  const db = await import('../src/db.js');
  db.setSettings({ email_unlocked_until: new Date(Date.now() - 1000).toISOString() });
  await assert.rejects(api('PUT', '/settings', { forward_replies_to: 'late@kokallogistics.com' }), { status: 423 });
  assert.equal((await api('GET', '/settings')).forward_replies_to, 'deals@kokallogistics.com');
});

test('admins update the CRM from Settings: the server\'s updater picks the request up', async () => {
  const upd = path.join(dir, 'update');
  fs.writeFileSync(path.join(upd, 'status.json'), JSON.stringify({ ref: 'main', installed: 'a'.repeat(40), latest: 'b'.repeat(40), state: 'idle', message: '', at: '2026-12-08T03:30:00Z' }));
  cookie = '';
  await api('POST', '/auth/login', { email: 'priya@kokallogistics.com', password: 'longenough1' });
  await assert.rejects(api('GET', '/updates'), { status: 403 });
  await assert.rejects(api('POST', '/updates/update'), { status: 403 });
  cookie = '';
  await api('POST', '/auth/login', { email: 'rahul@kokallogistics.com', password: 'correct horse 1' });
  const u = await api('GET', '/updates');
  assert.deepEqual([u.available, u.newer, u.auto, u.requested], [true, true, true, null]);
  assert.equal((await api('POST', '/updates/update')).requested, 'update');
  assert.equal(fs.readFileSync(path.join(upd, 'request'), 'utf8'), 'update');
  await api('POST', '/updates/check');
  assert.equal(fs.readFileSync(path.join(upd, 'request'), 'utf8'), 'check');
  assert.equal((await api('PUT', '/updates/auto', { auto: false })).auto, false);
  assert.equal(fs.readFileSync(path.join(upd, 'auto'), 'utf8'), '0');
});
