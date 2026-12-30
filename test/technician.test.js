import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kokal-tech-'));
process.env.DATA_DIR = dir;
process.env.DB_PATH = path.join(dir, 't.sqlite');
process.env.DISABLE_WORKERS = '1';
process.env.KOKAL_NO_AUTH = '1';
process.env.KOKAL_NO_DNS = '1';
process.env.UPDATE_DIR = path.join(dir, 'update');
fs.mkdirSync(process.env.UPDATE_DIR);

let db, setup, tech;
before(async () => {
  db = await import('../src/db.js');
  setup = await import('../src/setup.js');
  tech = await import('../src/technician.js');
  await setup.setupDomain({ mainDomain: 'acmefreight.invalid', count: 1, serverIp: '203.0.113.24' });
});
after(() => fs.rmSync(dir, { recursive: true, force: true }));

test('Hostinger records are sent relative to the zone, MX with its priority, never overwriting', async () => {
  let sent;
  const fetchImpl = async (url, opts) => { sent = { url, ...opts, body: JSON.parse(opts.body) }; return { ok: true, json: async () => ({ message: 'Request accepted' }) }; };
  const n = await tech.addAtHostinger([
    { type: 'TXT', name: 'go.acme.com', value: 'v=spf1 ip4:1.2.3.4 ~all' },
    { type: 'MX', name: 'go.acme.com', value: 'mail.acme.com', priority: 10 },
    { type: 'TXT', name: 'other.org', value: 'x' },
  ], { token: 't', zone: 'acme.com', fetchImpl });
  assert.equal(n, 2, 'a name outside the zone is skipped');
  assert.equal(sent.url, 'https://developers.hostinger.com/api/dns/v1/zones/acme.com');
  assert.equal(sent.method, 'PUT');
  assert.equal(sent.body.overwrite, false);
  assert.deepEqual(sent.body.zone.map((z) => [z.name, z.type, z.records[0].content]), [['go', 'TXT', 'v=spf1 ip4:1.2.3.4 ~all'], ['go', 'MX', '10 mail.acme.com.']]);
  await assert.rejects(tech.addAtHostinger([{ type: 'TXT', name: 'go.acme.com', value: 'x' }], { token: 't', zone: 'acme.com', fetchImpl: async () => ({ ok: false, status: 401, json: async () => ({ message: 'Unauthenticated' }) }) }), /Hostinger refused the records \(401: Unauthenticated\)/);
});

test('the technician finds missing DNS records, adds them with a Hostinger token, and changes no settings', async () => {
  const before = { ...db.getSettings() };
  // No token: it reports what's missing.
  let r = await tech.technicianRound({ now: Date.now() });
  let view = tech.technicianView();
  assert.ok(view.last_round);
  assert.match(view.actions[0].text, /Missing DNS records: .*acmefreight\.invalid.*give the technician a Hostinger API token/);
  assert.ok(Array.isArray(r.problems));

  // With a token: it adds them at Hostinger (only the ones it can make itself).
  db.setSettings({ hostinger_api_token: 'tok' });
  let body = null;
  const fetchImpl = async (url, opts) => { body = JSON.parse(opts.body); return { ok: true, json: async () => ({}) }; };
  await tech.technicianRound({ now: Date.now(), fetchImpl });
  assert.equal(body, null, 'DNS is checked every 30 minutes, not every round');
  await tech.technicianRound({ now: Date.now() + 31 * 60e3, fetchImpl });
  assert.ok(body.zone.some((z) => z.type === 'TXT' && /^kokal\d+\._domainkey\./.test(z.name)), 'DKIM');
  assert.ok(body.zone.some((z) => z.type === 'MX' && z.name === 'reply'), 'reply domain MX');
  view = tech.technicianView();
  assert.match(view.actions[0].text, /^Added \d+ missing DNS records at Hostinger/);
  assert.equal(view.dns_fix, true);

  const after = db.getSettings();
  for (const k of ['resume_after_minutes', 'primary_domain', 'dns_mode']) assert.equal(after[k], before[k], k);
  assert.ok(db.all("SELECT * FROM mail_accounts WHERE role = 'outreach'").every((a) => a.paused_until == null));
});

test('what the server\'s watchdog did shows in the report and the technician\'s log', async () => {
  fs.writeFileSync(path.join(process.env.UPDATE_DIR, 'watchdog.json'), JSON.stringify({
    at: new Date().toISOString(), checks: { firewall: 'inactive', port25_out: 'ok', port25_out_app: 'blocked', https: 'ok' },
    actions: [{ at: '2026-12-11T10:00:00Z', text: "Started kokal, which wasn't running." }],
  }));
  const r = await tech.technicianRound({ now: Date.now() + 40 * 60e3, fetchImpl: async () => ({ ok: true, json: async () => ({}) }) });
  assert.ok(r.problems.some((p) => /firewall \(ufw\) is off/.test(p.text)));
  assert.ok(r.problems.some((p) => p.level === 'urgent' && /the CRM inside Docker can't/.test(p.text)));
  assert.ok(tech.technicianView().actions.some((a) => a.text === "Server: Started kokal, which wasn't running."));
});

test('server commands: a fixed list, checked on both sides, and the technician runs two by itself', async () => {
  const cmd = await import('../src/server-commands.js');
  const up = process.env.UPDATE_DIR;
  for (const f of ['command', 'commands.jsonl']) fs.rmSync(path.join(up, f), { force: true });
  // Only known commands, with checked arguments.
  assert.throws(() => cmd.commandLine('rm -rf /'), /isn't a command the CRM may run/);
  assert.throws(() => cmd.commandLine('restart-app', ['; reboot']), /takes no arguments/);
  assert.throws(() => cmd.commandLine('set-share', ['1;', '512m']), /e\.g\. 1 and 512m/);
  assert.throws(() => cmd.commandLine('logs', ['/etc/shadow']), /kokal or caddy/);
  assert.equal(cmd.commandLine('set-share', ['1', '512m']), 'set-share 1 512m');
  assert.equal(cmd.commandLine('install-app', ['mailflare', 'Mail.Acme.test']), 'install-app mailflare mail.acme.test');
  assert.equal(cmd.commandLine('install-app', ['mailflare', 'mail.acme.test', 'acme.test']), 'install-app mailflare mail.acme.test acme.test');
  assert.throws(() => cmd.commandLine('install-app', ['wordpress', 'x.acme.test']), /mailflare or openclaw/);
  assert.throws(() => cmd.commandLine('install-app', ['openclaw', 'claw.acme.test;reboot']), /mailflare or openclaw/);
  assert.throws(() => cmd.commandLine('install-app', ['openclaw', 'claw.acme.test', 'acme.test']), /mailflare or openclaw/);
  assert.throws(() => cmd.requestCommand('install-app', ['openclaw', 'claw.acme.test'], 'technician'), /Only an admin/);
  // A request is one line in UPDATE_DIR/command; a second waits until the server took the first.
  const r = cmd.requestCommand('port25-test', [], 'admin@acme.test');
  assert.match(fs.readFileSync(path.join(up, 'command'), 'utf8'), new RegExp(`^${r.id} port25-test\\n$`));
  assert.throws(() => cmd.requestCommand('restart-app'), /still running the last command/);
  assert.equal(cmd.commandStatus().waiting, `${r.id} port25-test`);
  fs.rmSync(path.join(up, 'command'));
  // Results come back one per line, newest first; a broken line doesn't hide the others.
  fs.writeFileSync(path.join(up, 'commands.jsonl'), `${JSON.stringify({ id: 'b', command: 'restart-app', ok: true, output: 'The CRM restarted.' })}\nnot json\n${JSON.stringify({ id: 'a', command: 'shares', ok: true, output: '' })}\n`);
  assert.deepEqual(cmd.commandStatus().results.map((x) => x.id), ['b', 'a']);

  // The technician: the firewall drops Docker's traffic → let it through, once a day.
  const report = (rules, checks) => ({ server_rules: rules.map((rule) => ({ rule, ok: false })), server: { watchdog: { checks } } });
  const st = {};
  const t0 = Date.parse('2026-12-15T10:00:00Z');
  assert.deepEqual(tech.serverCommands(report(['port25_out_app'], { firewall: 'active', fw_routed: 'deny' }), st, t0), ['fix-docker-network']);
  fs.rmSync(path.join(up, 'command'));
  assert.deepEqual(tech.serverCommands(report(['port25_out_app'], { firewall: 'active', fw_routed: 'deny' }), st, t0 + 3600e3), [], 'not again within a day');
  // Sending blocked otherwise → a port 25 test, at most every 6 hours; and nothing when all is well.
  assert.deepEqual(tech.serverCommands(report(['provider_dropping'], { firewall: 'active', fw_routed: 'allow' }), st, t0), ['port25-test']);
  fs.rmSync(path.join(up, 'command'));
  assert.deepEqual(tech.serverCommands(report(['provider_dropping'], {}), st, t0 + 3600e3), []);
  assert.deepEqual(tech.serverCommands(report(['provider_dropping'], {}), st, t0 + 7 * 3600e3), ['port25-test']);
  fs.rmSync(path.join(up, 'command'));
  assert.deepEqual(tech.serverCommands(report([], {}), {}, t0), []);
});

test('deletes: only what an admin names and types again, never by the technician, names checked', async () => {
  const cmd = await import('../src/server-commands.js');
  const up = process.env.UPDATE_DIR;
  fs.rmSync(path.join(up, 'command'), { force: true });
  assert.throws(() => cmd.commandLine('delete-project', ['tms; rm -rf /']), /project's name/);
  assert.throws(() => cmd.commandLine('delete-project', ['../etc']), /project's name/);
  assert.throws(() => cmd.commandLine('delete-site', ['/etc/caddy/Caddyfile']), /website file/);
  assert.throws(() => cmd.commandLine('delete-site', ['tms.conf']), /website file/);
  assert.throws(() => cmd.commandLine('delete-container', ['a b']), /container's name/);
  assert.throws(() => cmd.requestCommand('delete-project', ['tms'], 'admin@acme.test', 'tm'), /Type the name again/);
  assert.throws(() => cmd.requestCommand('delete-project', ['tms'], 'technician', 'tms'), /never deletes/);
  assert.ok(!fs.existsSync(path.join(up, 'command')), 'nothing asked');
  cmd.requestCommand('delete-site', ['tms.caddy'], 'admin@acme.test', 'tms.caddy');
  assert.match(fs.readFileSync(path.join(up, 'command'), 'utf8'), / delete-site tms\.caddy\n$/);
  fs.rmSync(path.join(up, 'command'));
});
