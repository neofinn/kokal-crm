// Sign in with Google / Microsoft: the company's own app, the sign-in, encrypted tokens, renewal, and sending with them.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SMTPServer } from 'smtp-server';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kokal-oauth-'));
process.env.DATA_DIR = dir;
process.env.DB_PATH = path.join(dir, 't.sqlite');
process.env.DISABLE_WORKERS = '1';
process.env.KOKAL_NO_DNS = '1';
process.env.KOKAL_NO_AUTH = '1';
process.env.PUBLIC_URL = 'https://crm.acme.test';

let db, oauth, server, base;
const calls = [];
let next = [];   // token answers, in order
globalThis.__kokalOauthFetch = async (url, init) => {
  calls.push({ url, body: Object.fromEntries(new URLSearchParams(init.body)) });
  const [status, body] = next.shift() || [500, {}];
  return { ok: status < 300, status, json: async () => body };
};
const idToken = (claims) => `x.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.y`;

before(async () => {
  db = await import('../src/db.js');
  oauth = await import('../src/mail/oauth.js');
  const { createApp } = await import('../src/server.js');
  server = createApp().listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

const j = async (method, url, body) => {
  const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined, redirect: 'manual' });
  return { status: r.status, location: r.headers.get('location'), body: r.headers.get('content-type')?.includes('json') ? await r.json() : null };
};

test('an admin adds the Microsoft app; signing in adds the mailbox as a sender with its tokens encrypted', async () => {
  assert.equal((await j('GET', '/api/oauth/microsoft/start')).status, 400, 'not set up yet');
  let r = await j('PUT', '/api/oauth/microsoft', { client_id: '11111111-2222-3333-4444-555555555555', client_secret: 'very-secret-value' });
  assert.equal(r.status, 200);
  assert.equal(r.body.redirect_uri, 'https://crm.acme.test/api/oauth/callback');
  assert.equal(r.body.providers.find((p) => p.key === 'microsoft').ready, true);
  assert.ok(!JSON.stringify(r.body).includes('very-secret-value'), 'the secret never comes back');
  assert.ok(!db.getSettings().microsoft_client_secret.includes('very-secret'), 'stored encrypted');
  assert.equal((await j('GET', '/api/settings')).body.microsoft_client_secret, '••••••••');

  r = await j('GET', '/api/oauth/microsoft/start');
  const u = new URL(r.body.url);
  assert.equal(u.origin + u.pathname, 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize');
  assert.match(u.searchParams.get('scope'), /offline_access .*SMTP\.Send .*IMAP\.AccessAsUser\.All/);
  assert.equal(u.searchParams.get('code_challenge_method'), 'S256');
  const state = u.searchParams.get('state');

  next.push([200, { access_token: 'AT1', refresh_token: 'RT1', expires_in: 3600, id_token: idToken({ email: 'Sam@Acme.test', name: 'Sam Lee' }) }]);
  r = await j('GET', `/api/oauth/callback?state=${state}&code=abc`);
  assert.equal(r.status, 302);
  assert.equal(r.location, '/#/settings?connected=sam%40acme.test');
  assert.equal(calls.at(-1).body.code_verifier.length > 20, true, 'PKCE verifier sent');
  assert.equal(calls.at(-1).body.redirect_uri, 'https://crm.acme.test/api/oauth/callback');
  const a = db.get("SELECT * FROM mail_accounts WHERE from_email = 'sam@acme.test'");
  assert.equal(a.transport, 'oauth'); assert.equal(a.oauth_provider, 'microsoft');
  assert.equal(a.smtp_host, 'smtp.office365.com'); assert.equal(a.imap_host, 'outlook.office365.com');
  assert.equal(a.from_name, 'Sam Lee'); assert.equal(a.role, 'outreach'); assert.equal(a.warmup_enabled, 1);
  assert.ok(!a.oauth_refresh.includes('RT1'), 'refresh token encrypted');
  const listed = (await j('GET', '/api/accounts')).body.find((x) => x.id === a.id);
  assert.equal(listed.oauth, 'microsoft'); assert.equal(listed.oauth_refresh, undefined); assert.equal(listed.oauth_access, undefined);

  // A state works once; a made-up one doesn't.
  r = await j('GET', `/api/oauth/callback?state=${state}&code=abc`);
  assert.match(new URLSearchParams(r.location.split('?')[1]).get('oauth_error'), /That sign-in expired/);
  // Editing it keeps its servers: the form can't turn it into a password sender.
  await j('PUT', `/api/accounts/${a.id}`, { provider: 'brevo', smtp_host: 'evil.test', daily_limit: 50 });
  const e = db.get('SELECT * FROM mail_accounts WHERE id = ?', a.id);
  assert.equal(e.transport, 'oauth'); assert.equal(e.smtp_host, 'smtp.office365.com'); assert.equal(e.daily_limit, 50);
});

test('tokens are renewed before they run out, the new refresh token is kept, and a revoked sign-in says so', async () => {
  const a = db.get("SELECT * FROM mail_accounts WHERE from_email = 'sam@acme.test'");
  assert.equal(await oauth.accessToken(a), 'AT1', 'still fresh: no call');
  db.run('UPDATE mail_accounts SET oauth_expires = ? WHERE id = ?', Date.now() + 10_000, a.id);
  next.push([200, { access_token: 'AT2', refresh_token: 'RT2', expires_in: 3600 }]);
  assert.equal(await oauth.accessToken(a), 'AT2');
  assert.equal(calls.at(-1).body.grant_type, 'refresh_token'); assert.equal(calls.at(-1).body.refresh_token, 'RT1');
  next.push([200, { access_token: 'AT3', expires_in: 3600 }]);
  assert.equal(await oauth.accessToken(a, true), 'AT3');
  assert.equal(calls.at(-1).body.refresh_token, 'RT2', 'Microsoft\'s rotated refresh token was kept');
  assert.deepEqual(await oauth.imapAuth(db.get('SELECT * FROM mail_accounts WHERE id = ?', a.id)), { user: 'sam@acme.test', accessToken: 'AT3' });

  next.push([400, { error: 'invalid_grant', error_description: 'AADSTS70000: token revoked' }]);
  await assert.rejects(oauth.accessToken(a, true), /Signed out: sign in to this mailbox again/);
  assert.equal(db.get('SELECT oauth_error FROM mail_accounts WHERE id = ?', a.id).oauth_error, 'Signed out: sign in to this mailbox again.');
});

test('a signed-in mailbox sends over SMTP with XOAUTH2, never a password', async () => {
  const seen = [];
  const smtp = new SMTPServer({ authMethods: ['XOAUTH2'], disabledCommands: ['STARTTLS'], logger: false,
    onAuth(auth, session, cb) { seen.push(auth); return auth.accessToken === 'AT9' ? cb(null, { user: auth.username }) : cb(new Error('bad')); },
    onData(stream, session, cb) { stream.resume(); stream.on('end', cb); } });
  await new Promise((r) => smtp.listen(0, '127.0.0.1', r));
  const id = Number(db.run(`INSERT INTO mail_accounts (name, from_email, smtp_host, smtp_port, smtp_secure, smtp_user, transport, oauth_provider, oauth_access, oauth_refresh, oauth_expires)
    VALUES ('g', 'kim@acme.test', '127.0.0.1', ?, 0, 'kim@acme.test', 'oauth', 'google', ?, ?, ?)`, smtp.server.address().port,
  (await import('../src/crypto.js')).encrypt('AT9'), (await import('../src/crypto.js')).encrypt('RTg'), Date.now() + 3_600_000).lastInsertRowid);
  const { transportFor } = await import('../src/mail/sender.js');
  const t = transportFor(db.get('SELECT * FROM mail_accounts WHERE id = ?', id));
  await t.sendMail({ from: 'kim@acme.test', to: 'lead@buyer.test', subject: 'Hi', text: 'Hello' });
  assert.equal(seen[0].method, 'XOAUTH2'); assert.equal(seen[0].username, 'kim@acme.test'); assert.equal(seen[0].accessToken, 'AT9');
  t.close(); smtp.close();
});

test('a Google sign-in without offline access is refused with a plain reason', async () => {
  await j('PUT', '/api/oauth/google', { client_id: '123-abc.apps.googleusercontent.com', client_secret: 'g-secret' });
  const state = new URL((await j('GET', '/api/oauth/google/start')).body.url).searchParams.get('state');
  next.push([200, { access_token: 'x', expires_in: 3600, id_token: idToken({ email: 'kim@gmail.test' }) }]);
  const r = await j('GET', `/api/oauth/callback?state=${state}&code=c`);
  assert.match(new URLSearchParams(r.location.split('?')[1]).get('oauth_error'), /didn't allow offline access/);
  assert.equal(db.get("SELECT id FROM mail_accounts WHERE from_email = 'kim@gmail.test'"), undefined);
});
