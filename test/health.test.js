import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kokal-health-'));
process.env.DATA_DIR = dir;
process.env.DB_PATH = path.join(dir, 't.sqlite');
process.env.DISABLE_WORKERS = '1';
process.env.KOKAL_NO_AUTH = '1';
process.env.KOKAL_NO_DNS = '1';
process.env.UPDATE_DIR = path.join(dir, 'update');
fs.mkdirSync(process.env.UPDATE_DIR);

let server, base, db, health;
before(async () => {
  const { createApp } = await import('../src/server.js');
  db = await import('../src/db.js');
  health = await import('../src/health.js');
  server = createApp().listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server?.close(); fs.rmSync(dir, { recursive: true, force: true }); });

const call = (url, opts = {}) => fetch(`${base}/api${url}`, opts).then(async (r) => ({ status: r.status, body: await r.json() }));

test('the health report needs the health key, and lists problems in plain words', async () => {
  assert.equal((await call('/health')).status, 401);
  assert.equal((await call('/health', { headers: { Authorization: 'Bearer nope' } })).status, 401, 'no key made yet');

  const made = await call('/health-key', { method: 'POST' });
  assert.match(made.body.key, /^kh_/);
  assert.equal(made.body.on, true);
  assert.equal(db.getSettings().health_key_hash.includes(made.body.key), false, 'stored hashed');
  assert.equal((await call('/health', { headers: { Authorization: 'Bearer kh_wrong' } })).status, 401);

  // A paused sender, a backup two days old and emails stuck in "sending" show up as problems.
  db.run("INSERT INTO mail_accounts (name, from_email, smtp_host, role, transport, paused_until, paused_at, pause_reason) VALUES ('s', 'hello@go.acme.test', 'kokal', 'outreach', 'direct', datetime('now', '+4 minutes'), datetime('now'), 'Bounce rate 12%')");
  db.run("INSERT INTO messages (token, to_email, subject, status) VALUES ('h1', 'a@b.test', 's', 'sending')");
  fs.writeFileSync(path.join(process.env.UPDATE_DIR, 'backup.json'), JSON.stringify({ at: new Date(Date.now() - 48 * 36e5).toISOString(), size_mb: 12 }));
  const r = await call('/health', { headers: { Authorization: `Bearer ${made.body.key}` } });
  assert.equal(r.status, 200);
  assert.equal(r.body.ok, false);
  const texts = r.body.problems.map((p) => p.text).join('\n');
  assert.match(texts, /The last backup is 48 hours old/);
  assert.match(texts, /hello@go\.acme\.test is paused \(Bounce rate 12%\); resumes in [3-4] min/);
  assert.ok(Array.isArray(r.body.company.sending_now) && Array.isArray(r.body.company.recent_errors));
  assert.equal(r.body.problems[0].level, 'urgent', 'worst first');
  assert.equal(r.body.server.backup.size_mb, 12);
  assert.ok(r.body.server.disk.free_gb > 0);
  assert.equal(r.body.company.senders[0].email, 'hello@go.acme.test');
  assert.ok(health.healthKeyView().last_read_at);

  // A new key replaces the old one; turning off stops it.
  const again = await call('/health-key', { method: 'POST' });
  assert.equal((await call('/health', { headers: { Authorization: `Bearer ${made.body.key}` } })).status, 401);
  assert.equal((await call('/health', { headers: { Authorization: `Bearer ${again.body.key}` } })).status, 200);
  await call('/health-key', { method: 'DELETE' });
  assert.equal((await call('/health', { headers: { Authorization: `Bearer ${again.body.key}` } })).status, 401);
});

test('a worker that stopped is reported', () => {
  const p = health.problems({ memory: { free_mb: 500 }, disk: { free_gb: 1.5 }, workers_seconds_since_last_round: { queue: 900, inbox: 30 }, backup: { age_hours: 2 } }, null);
  assert.deepEqual(p.map((x) => x.level), ['urgent', 'urgent']);
  assert.match(p.map((x) => x.text).join(' '), /1\.5 GB of disk left.*queue worker hasn't finished a round in 15 minutes/s);
});

test('server rules are checked first; a broken one stands in for the symptoms it causes', () => {
  const server = { memory: { free_mb: 500 }, disk: { free_gb: 40 }, backup: { age_hours: 2 }, workers_seconds_since_last_round: { queue: 1200 },
    watchdog: { age_min: 1, checks: { port25_out: 'ok', port25_out_app: 'blocked', port25_in: 'ok', firewall: 'active', fw_routed: 'deny' } } };
  const co = { queue: { due_now: 300, last_sent_min_ago: 90, sent_last_24h: 0, bounced_last_24h: 0 }, in_sending_hours: true,
    senders: [{ email: 'a@go.x', paused: false, dkim_waiting: false, sent_today: 0, allowance: 50, in_sending_window: true }],
    dkim_waiting: [], replies: {}, tms: {}, port25: { gap_sec: 20, timeouts_last_hour: 0, sent_last_hour: 0 } };
  const rules = health.serverRules(server, co);
  assert.deepEqual(rules.map((r) => r.rule), ['port25_out', 'port25_out_app', 'port25_in', 'firewall', 'send_gap', 'provider_dropping']);
  assert.match(rules.find((r) => r.rule === 'send_gap').text, /every 20 seconds.*at most 3 a minute/);
  const p = health.problems(server, co);
  assert.match(p[0].text, /^Server rule: The server reaches port 25 but the CRM inside Docker can't.*restart docker/);
  assert.ok(!p.some((x) => /nothing was sent|queue worker/.test(x.text)), 'not repeated as separate problems');
  // Receiving servers time out more often than emails go out: the provider is dropping connections.
  server.watchdog.checks.port25_out_app = 'ok';
  co.port25 = { gap_sec: 20, timeouts_last_hour: 12, sent_last_hour: 3 };
  assert.match(health.problems(server, co)[0].text, /provider is probably dropping.*try 40 seconds/);
});

test('Caddy and every site it serves: settings, HTTPS, the app behind each site, certificates', () => {
  const server = { memory: { free_mb: 500 }, disk: { free_gb: 40 }, backup: { age_hours: 2 }, workers_seconds_since_last_round: {},
    watchdog: { age_min: 1, checks: {}, caddy: { config: 'invalid', error: 'unrecognized directive: revers_proxy', sites: [
      { host: 'crm.x.test', https: 'ok', app: 'ok', cert_days: 60 },
      { host: 'tms.x.test', https: 'down', app: 'down', cert_days: 50 },
      { host: 'track.x.test', https: 'down', app: 'ok', cert_days: 10 },
      { host: 'old.x.test', https: 'ok', app: 'ok', cert_days: 3 },
    ] } } };
  const t = health.problems(server, null).map((x) => `${x.level}: ${x.text}`).join('\n');
  assert.match(t, /urgent: Caddy's settings don't load \(unrecognized directive: revers_proxy\)\. .*don't restart it/);
  assert.match(t, /urgent: tms\.x\.test is down: Caddy can't reach the app behind it/);
  assert.match(t, /urgent: track\.x\.test doesn't answer over HTTPS, though the app behind it does/);
  assert.match(t, /warn: The HTTPS certificate of track\.x\.test runs out in 10 days/);
  assert.match(t, /urgent: The HTTPS certificate of old\.x\.test runs out in 3 days/);
  assert.doesNotMatch(t, /crm\.x\.test/, 'a healthy site raises nothing');
});

test('the backup copy on the standby server: quiet when it works, urgent when it fails', () => {
  const base = { memory: { free_mb: 500 }, disk: { free_gb: 40 }, workers_seconds_since_last_round: {} };
  const p = (backup) => health.problems({ ...base, backup }, null).map((x) => `${x.level}: ${x.text}`).join('\n');
  assert.equal(p({ age_hours: 2, offsite: 'off' }), '', 'no standby set up: nothing to say');
  assert.equal(p({ age_hours: 2, offsite: 'ok', offsite_host: '203.0.113.9', offsite_age_hours: 2 }), '');
  assert.match(p({ age_hours: 2, offsite: 'failed', offsite_host: '203.0.113.9', offsite_age_hours: 26 }), /^urgent: The backup copy on the standby server 203\.0\.113\.9 is 26 hours old: the last copy failed\..*offsite\.sh test/);
  assert.match(p({ age_hours: 2, offsite: 'failed', offsite_host: '203.0.113.9', offsite_age_hours: null }), /is missing/);
});

test('the CRM\'s share of the server (container limits) is read and watched', () => {
  const fs2 = fs; const os2 = os; const path2 = path;
  const dir = fs2.mkdtempSync(path2.join(os2.tmpdir(), 'kokal-cg-'));
  fs2.writeFileSync(path2.join(dir, 'memory.max'), String(512 * 1048576));
  fs2.writeFileSync(path2.join(dir, 'memory.current'), String(480 * 1048576));
  fs2.writeFileSync(path2.join(dir, 'cpu.max'), '100000 100000');
  assert.deepEqual(health.containerShare(dir), { limit_mb: 512, used_mb: 480, cpus: 1 });
  fs2.writeFileSync(path2.join(dir, 'memory.max'), 'max'); fs2.writeFileSync(path2.join(dir, 'cpu.max'), 'max 100000');
  assert.deepEqual(health.containerShare(dir), {}, 'no limit: nothing to report');
  fs2.rmSync(dir, { recursive: true, force: true });
  const base = { disk: { free_gb: 40 }, backup: { age_hours: 2 }, workers_seconds_since_last_round: {} };
  const p = (memory) => health.problems({ ...base, memory }, null).map((x) => `${x.level}: ${x.text}`).join('\n');
  assert.equal(p({ free_mb: 9000, limit_mb: 512, used_mb: 200, cpus: 1 }), '');
  assert.match(p({ free_mb: 9000, limit_mb: 512, used_mb: 480, cpus: 1 }), /^warn: The CRM uses 480 MB of its 512 MB share\. Give it more: sudo bash .*limits\.sh 1 768m/);
  assert.match(p({ free_mb: 9000, limit_mb: 512, used_mb: 505, cpus: 1 }), /^urgent:/);
});
