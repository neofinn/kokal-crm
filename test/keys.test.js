// If deploy/.env is lost and made again with a new APP_SECRET, the stored DKIM keys can't be opened.
// Emails then wait in the queue (they don't fail), the installer finds the old APP_SECRET in a backup,
// and once it's back the emails go out.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kokal-keys-'));
const SECRET = 'a'.repeat(64);
Object.assign(process.env, { DATA_DIR: dir, DB_PATH: path.join(dir, 'kokal.sqlite'), DISABLE_WORKERS: '1', KOKAL_NO_DNS: '1', KOKAL_NO_AUTH: '1', APP_SECRET: SECRET });
let db, setup, sender;
before(async () => {
  db = await import('../src/db.js');
  setup = await import('../src/setup.js');
  sender = await import('../src/mail/sender.js');
  await setup.setupDomain({ mainDomain: 'acmefreight.com', count: 1, serverIp: '203.0.113.24' });
  db.run('UPDATE sending_domains SET dkim_waiting = 0');   // its DKIM record is in DNS
});
after(() => fs.rmSync(dir, { recursive: true, force: true }));

/** A value encrypted the way Kokal does it, with another APP_SECRET. */
function encryptedWith(secret, plain) {
  const key = crypto.createHash('sha256').update(`kokal:${secret}`).digest();
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return `v1:${iv.toString('base64')}:${c.getAuthTag().toString('base64')}:${enc.toString('base64')}`;
}
const checkSecret = (secret) => {
  try { execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', 'src/check-secret.js'], { env: { ...process.env, APP_SECRET: secret }, stdio: 'pipe' }); return 0; }
  catch (e) { return e.status; }
};

test('check-secret: the right APP_SECRET opens the stored keys, another one does not', () => {
  assert.equal(checkSecret(SECRET), 0);
  assert.equal(checkSecret('b'.repeat(64)), 3);
});

test('an email whose DKIM key can\'t be opened waits in the queue, then goes back once the key opens', async () => {
  const acc = db.get("SELECT * FROM mail_accounts WHERE role = 'outreach'");
  const dom = db.get('SELECT * FROM sending_domains WHERE domain = ?', acc.from_email.split('@')[1]);
  const good = dom.dkim_private;
  db.run('UPDATE sending_domains SET dkim_private = ? WHERE id = ?', encryptedWith('b'.repeat(64), 'not the key'), dom.id);
  const id = Number(db.run("INSERT INTO messages (token, account_id, to_email, subject, body) VALUES ('t1', ?, 'buyer@example.org', 'Hi', 'Hello')", acc.id).lastInsertRowid);

  assert.equal(await sender.sendQueued(db.get('SELECT * FROM messages WHERE id = ?', id)), 'retry');
  let m = db.get('SELECT * FROM messages WHERE id = ?', id);
  assert.equal(m.status, 'queued', 'not failed');
  assert.equal(m.attempts, 0, 'its tries are not used up');
  assert.match(m.error, /APP_SECRET changed/);
  assert.equal(sender.requeueKeyFailures(), 0, 'nothing to do while the key still can\'t open');

  // An email that failed for good with the old message before this fix is picked up too.
  const old = Number(db.run("INSERT INTO messages (token, account_id, to_email, subject, body, status, label, attempts, error) VALUES ('t2', ?, 'ops@example.org', 'Hi', 'Hello', 'failed', 'failed', 3, 'Unsupported state or unable to authenticate data')", acc.id).lastInsertRowid);
  db.run('UPDATE sending_domains SET dkim_private = ? WHERE id = ?', good, dom.id);
  assert.equal(sender.requeueKeyFailures(), 2);
  for (const x of [id, old]) {
    m = db.get('SELECT * FROM messages WHERE id = ?', x);
    assert.deepEqual([m.status, m.label, m.attempts, m.error], ['queued', 'queued', 0, null]);
  }
});

test('the one-line update reads all of get.sh before running it, and keeps .env before anything else', () => {
  const get = fs.readFileSync(new URL('../get.sh', import.meta.url), 'utf8');
  const lines = get.trim().split('\n');
  assert.equal(lines.at(-1), 'main "$@"');
  assert.ok(lines.indexOf('main() {') > 0 && lines.indexOf('main() {') < lines.findIndex((l) => l.includes('curl -fsSL "https://codeload')), 'everything runs inside main()');
  assert.ok(get.indexOf('.env.keep') < get.indexOf('kokal-backup </dev/null'), '.env is kept before the backup runs');
  const backup = fs.readFileSync(new URL('../deploy/backup.sh', import.meta.url), 'utf8');
  for (const l of backup.split('\n').filter((x) => /docker compose (exec|cp)/.test(x))) assert.match(l, /<<'JS'|<\/dev\/null/, `no input for: ${l}`);
  const install = fs.readFileSync(new URL('../deploy/install.sh', import.meta.url), 'utf8');
  assert.match(install, /check-secret\.js/);
  assert.match(install, /\/var\/backups\/kokal\/kokal-\*\/env/);
});

test('no backup has the old key: new DKIM keys with a new selector, and emails wait until DNS has the record', async () => {
  const renew = await import('../src/domains/renew.js');
  const acc = db.get("SELECT * FROM mail_accounts WHERE role = 'outreach'");
  const dom = db.get('SELECT * FROM sending_domains WHERE domain = ?', acc.from_email.split('@')[1]);
  db.run('UPDATE sending_domains SET dkim_private = ? WHERE id = ?', encryptedWith('b'.repeat(64), 'lost'), dom.id);
  assert.ok(renew.unreadableKeys().domains.some((d) => d.id === dom.id));

  const r = renew.renewUnreadableKeys(new Date('2026-12-09T01:00:00Z'));
  const row = db.get('SELECT * FROM sending_domains WHERE id = ?', dom.id);
  assert.equal(row.dkim_selector, 'kokal20261209');
  assert.notEqual(row.dkim_public, dom.dkim_public);
  assert.equal(row.dkim_waiting, 1);
  assert.deepEqual(renew.unreadableKeys().domains, [], 'the new key opens');
  assert.ok(r.renewed.some((x) => x.name === `kokal20261209._domainkey.${dom.domain}` && x.value.endsWith(row.dkim_public)));
  assert.equal(renew.newSelector('kokal20261209', new Date('2026-12-09T05:00:00Z')), 'kokal20261209b', 'a second renewal the same day gets another selector');

  // Not in DNS yet: the email waits, without using up its tries.
  const id = Number(db.run("INSERT INTO messages (token, account_id, to_email, subject, body) VALUES ('t3', ?, 'buyer2@example.org', 'Hi', 'Hello')", acc.id).lastInsertRowid);
  assert.equal(await sender.sendQueued(db.get('SELECT * FROM messages WHERE id = ?', id)), 'retry');
  assert.match(db.get('SELECT error FROM messages WHERE id = ?', id).error, /Waiting for the new DKIM record/);
  assert.equal(sender.requeueKeyFailures(), 0);
  assert.deepEqual(await renew.checkWaitingKeys(async () => [['v=DKIM1; k=rsa; p=OLD']]), []);
  assert.equal(renew.waitingKeys().length >= 1, true);

  // The record is live (long TXT values come in parts): emails go again.
  const ready = await renew.checkWaitingKeys(async (n) => { assert.equal(n, `kokal20261209._domainkey.${dom.domain}`); return [[`v=DKIM1; k=rsa; p=${row.dkim_public.slice(0, 200)}`, row.dkim_public.slice(200)]]; });
  assert.deepEqual(ready, [dom.domain]);
  assert.equal(db.get('SELECT dkim_waiting FROM sending_domains WHERE id = ?', dom.id).dkim_waiting, 0);
  assert.ok(sender.requeueKeyFailures() >= 1);
  assert.equal(db.get('SELECT error FROM messages WHERE id = ?', id).error, null);
});

test('a mailbox password that can\'t be opened is cleared, to be typed again', async () => {
  const renew = await import('../src/domains/renew.js');
  const id = Number(db.run("INSERT INTO mail_accounts (name, from_email, smtp_host, smtp_user, smtp_pass) VALUES ('Old', 'me@acmefreight.com', 'smtp.example.com', 'me', ?)", encryptedWith('b'.repeat(64), 'pw')).lastInsertRowid);
  assert.deepEqual(renew.unreadableKeys().accounts.map((a) => a.id), [id]);
  renew.renewUnreadableKeys();
  assert.equal(db.get('SELECT smtp_pass FROM mail_accounts WHERE id = ?', id).smtp_pass, null);
});

test('once, after the update: subdomains whose DKIM record was never found wait for it', async () => {
  const renew = await import('../src/domains/renew.js');
  db.run('UPDATE sending_domains SET dkim_waiting = 0');
  const doms = db.all("SELECT * FROM sending_domains WHERE kind = 'subdomain'");
  const found = { checks: [{ type: 'TXT', name: `${doms[0].dkim_selector}._domainkey.${doms[0].domain}`, status: 'ok' }] };
  db.run('UPDATE sending_domains SET last_check = ? WHERE id = ?', JSON.stringify(found), doms[0].id);
  const late = Number(db.run("INSERT INTO sending_domains (domain, parent_domain, kind, dkim_selector, dkim_public, dkim_private) VALUES ('hey.acmefreight.com', 'acmefreight.com', 'subdomain', 'kokal2026', 'PUB', 'x')").lastInsertRowid);
  db.setSettings({ dkim_hold_done: '' });
  assert.equal(renew.holdUncheckedKeys(), 1);
  assert.equal(db.get('SELECT dkim_waiting FROM sending_domains WHERE id = ?', late).dkim_waiting, 1);
  assert.equal(db.get('SELECT dkim_waiting FROM sending_domains WHERE id = ?', doms[0].id).dkim_waiting, 0);
  assert.ok(renew.waitingKeys().some((k) => k.name === 'kokal2026._domainkey.hey.acmefreight.com' && k.value === 'v=DKIM1; k=rsa; p=PUB'));
  db.run('UPDATE sending_domains SET dkim_waiting = 0 WHERE id = ?', late);
  assert.equal(renew.holdUncheckedKeys(), 0, 'only once');
  db.run('DELETE FROM sending_domains WHERE id = ?', late);
});
