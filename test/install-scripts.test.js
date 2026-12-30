// The one-line installers and the AI install commands stay consistent with each other.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
const require_ = createRequire(import.meta.url);

const read = (f) => fs.readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');

test('the install scripts are valid bash', () => {
  for (const f of ['get.sh', 'ai-install.sh', 'install.sh', 'deploy/install.sh', 'deploy/update.sh', 'deploy/backup.sh', 'deploy/ports.sh', 'deploy/updater.sh', 'deploy/find-secret.sh', 'deploy/watchdog.sh', 'deploy/offsite.sh', 'deploy/standby.sh', 'deploy/restore.sh', 'deploy/limits.sh', 'deploy/commands.sh', 'deploy/exec.sh']) {
    execFileSync('bash', ['-n', new URL(`../${f}`, import.meta.url).pathname]);
  }
});

test('find-secret tries every key the server has, matches the app\'s key, and never prints one', () => {
  const sh = fs.readFileSync(new URL('../deploy/find-secret.sh', import.meta.url), 'utf8');
  for (const where of ['/var/backups/kokal/kokal-*', '/app/data/.secret', '.secret', 'kokal-crm.old']) assert.ok(sh.includes(where), where);
  assert.ok(sh.includes('`kokal:${s}`'), 'same key derivation as src/crypto.js');
  assert.ok(sh.includes('.env.before-find-secret'), 'keeps the old .env');
  assert.doesNotMatch(sh, /echo[^\n]*\$best/);
});

test('the AI install prompt has every placeholder ai-install.sh fills in, and no others', () => {
  const prompt = read('deploy/ai-install-prompt.txt');
  const used = new Set(prompt.match(/\{\{\w+\}\}/g));
  assert.deepEqual([...used].sort(), ['{{CRM}}', '{{DIR}}', '{{DOMAIN}}']);
  const sh = read('ai-install.sh');
  for (const p of used) assert.ok(sh.includes(`s#${p}#`), `ai-install.sh fills ${p}`);
  assert.match(prompt, /install\.sh \{\{CRM\}\}/);
  assert.match(prompt, /AGENTS\.md/);
});

test('every /install-kokal command points at the same prompt and explains its placeholders', () => {
  for (const f of ['.claude/commands/install-kokal.md', '.github/prompts/install-kokal.prompt.md', '.cursor/commands/install-kokal.md']) {
    const s = read(f);
    assert.ok(s.includes('deploy/ai-install-prompt.txt'), f);
    for (const p of ['{{CRM}}', '{{DOMAIN}}', '{{DIR}}']) assert.ok(s.includes(p), `${f} explains ${p}`);
  }
  assert.match(read('.claude/commands/install-kokal.md'), /\$ARGUMENTS/);
  assert.match(read('.github/prompts/install-kokal.prompt.md'), /\$\{input:crm/);
});

test('ai-install.sh downloads with get.sh and only downloads', () => {
  const sh = read('ai-install.sh');
  assert.match(sh, /get\.sh" \| .*KOKAL_DOWNLOAD_ONLY=1 bash/);
  assert.match(read('get.sh'), /KOKAL_DOWNLOAD_ONLY:-\}" = 1 \]; then .*exit 0/);
});

test('an unattended install can be given its setup code; anything else gets a random one', () => {
  const sh = read('deploy/install.sh');
  const block = sh.slice(sh.indexOf('SETUP="'), sh.indexOf('\n', sh.indexOf('KOKAL_SETUP_CODE:-')) + 1);
  const run = (code) => execFileSync('bash', ['-c', `set -euo pipefail; ${block} echo "$SETUP"`], { env: { ...process.env, KOKAL_SETUP_CODE: code } }).toString().trim();
  assert.equal(run('ab12cd34ef'), 'AB12CD34EF');
  assert.match(run('bad code; rm -rf /'), /^[0-9A-F]{10}$/);
  assert.match(run(''), /^[0-9A-F]{10}$/);
});

test('every file the app imports is in git, so the server and the Docker image have it', async () => {
  const { execFileSync } = await import('node:child_process');
  const fsm = await import('node:fs');
  const pathm = await import('node:path');
  const tracked = new Set(execFileSync('git', ['ls-files', 'src', 'public'], { encoding: 'utf8' }).split('\n').filter(Boolean));
  const missing = [];
  for (const file of tracked) {
    if (!file.endsWith('.js')) continue;
    const text = fsm.readFileSync(file, 'utf8');
    for (const [, spec] of text.matchAll(/(?:from|import\()\s*['"](\.{1,2}\/[^'"]+)['"]/g)) {
      const target = pathm.posix.normalize(pathm.posix.join(pathm.posix.dirname(file), spec));
      if (!tracked.has(target)) missing.push(`${file} → ${target}`);
    }
  }
  assert.deepEqual(missing, []);
});

test('the updater: checks GitHub, updates through get.sh with the branch and exact commit, and says how it went', async () => {
  const os = await import('node:os');
  const p = await import('node:path');
  const root = fs.mkdtempSync(p.join(os.tmpdir(), 'kokal-updater-'));
  const dir = p.join(root, 'opt'), st = p.join(root, 'state'), bin = p.join(root, 'bin');
  for (const d of [p.join(dir, 'deploy'), st, bin]) fs.mkdirSync(d, { recursive: true });
  const OLD = 'a'.repeat(40), NEW = 'b'.repeat(40);
  fs.writeFileSync(p.join(dir, 'deploy/.env'), 'DOMAIN=crm.acme.com\nKOKAL_REF=acme\n');
  fs.writeFileSync(p.join(dir, 'VERSION'), `${OLD}\n`);
  // A stand-in for get.sh: records how it was called and installs the commit it was given.
  fs.writeFileSync(p.join(dir, 'get.sh'), `echo "$KOKAL_REF $KOKAL_SHA $KOKAL_DIR" >> "${root}/calls"; [ -f "${root}/fail" ] && exit 1; echo "$KOKAL_SHA" > "$KOKAL_DIR/VERSION"`);
  // A stand-in for curl that answers GitHub's "latest commit of this branch" with NEW.
  fs.writeFileSync(p.join(bin, 'curl'), `#!/bin/sh\necho "$@" >> "${root}/urls"\n[ -f "${root}/offline" ] && exit 7\nprintf '${NEW}'`, { mode: 0o755 });
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, KOKAL_DIR: dir, KOKAL_UPDATE_DIR: st };
  const updater = new URL('../deploy/updater.sh', import.meta.url).pathname;
  const runIt = (...args) => { try { execFileSync('bash', [updater, ...args], { env }); } catch { /* status.json says why */ } };
  const status = () => JSON.parse(fs.readFileSync(p.join(st, 'status.json'), 'utf8'));
  const calls = () => (fs.existsSync(p.join(root, 'calls')) ? fs.readFileSync(p.join(root, 'calls'), 'utf8').trim().split('\n') : []);

  runIt('check');
  assert.deepEqual([status().ref, status().installed, status().latest, status().state], ['acme', OLD, NEW, 'idle']);
  assert.match(fs.readFileSync(p.join(root, 'urls'), 'utf8'), /repos\/neofinn\/kokal-crm\/commits\/acme/);
  assert.equal(calls().length, 0, 'a check never installs anything');

  fs.writeFileSync(p.join(st, 'auto'), '0');
  runIt();   // the nightly run, with automatic updates off
  assert.equal(calls().length, 0);

  fs.writeFileSync(p.join(st, 'request'), 'update');   // an admin pressed Update now
  runIt();
  assert.ok(!fs.existsSync(p.join(st, 'request')));
  assert.deepEqual(calls(), [`acme ${NEW} ${dir}`]);
  assert.deepEqual([status().installed, status().state], [NEW, 'done']);

  fs.writeFileSync(p.join(st, 'auto'), '1');
  runIt();   // nightly, already up to date
  assert.equal(calls().length, 1);
  assert.equal(status().state, 'idle');

  fs.writeFileSync(p.join(dir, 'VERSION'), OLD);
  fs.writeFileSync(p.join(root, 'fail'), '');
  runIt('update');
  assert.equal(status().state, 'failed');
  assert.equal(status().installed, OLD);
  assert.match(status().message, /did not finish/);

  fs.writeFileSync(p.join(root, 'offline'), '');
  runIt('check');
  assert.equal(status().state, 'failed');
  assert.match(status().message, /Could not reach GitHub/);
  fs.rmSync(root, { recursive: true, force: true });
});

test('the installer sets up the updater, and an update follows the branch the server was installed from', () => {
  const install = read('deploy/install.sh');
  assert.match(install, /kokal-update\.path/);
  assert.match(install, /kokal-update\.timer/);
  assert.match(install, /OnCalendar=\*-\*-\* 03:30/);
  assert.match(install, /echo "KOKAL_REF=\$KOKAL_REF" >> "\$ENV"/);
  assert.match(read('deploy/docker-compose.yml'), /\/var\/lib\/kokal-update:\/app\/update/);
  const get = read('get.sh');
  assert.match(get, /grep -E '\^KOKAL_REF=' "\$DIR\/deploy\/\.env"/);
  assert.ok(get.indexOf('KOKAL_REF=') < get.indexOf('REF="${KOKAL_REF:-main}"'), 'the saved branch is read before the default');
  assert.match(get, /echo "\$SHA" > "\$DIR\/VERSION"/);
});

test('other Kokal apps (Kokal TMS) can add their site to Caddy, and CRM updates keep it', () => {
  // The sites live in /etc/kokal/caddy-sites, outside /opt/kokal-crm, which an update replaces.
  assert.match(read('deploy/Caddyfile'), /^import \/etc\/caddy\/sites\/\*\.caddy$/m);
  const compose = read('deploy/docker-compose.yml');
  assert.match(compose, /\/etc\/kokal\/caddy-sites:\/etc\/caddy\/sites:ro/);
  assert.match(compose, /networks: \[default, web\]/);
  assert.match(compose, /name: kokal-web/);
});

test('the watchdog starts what stopped, frees disk, reports the firewall, and never touches data', () => {
  const os = require_('node:os'); const path = require_('node:path');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kokal-wd-'));
  const bin = path.join(tmp, 'bin'); const st = path.join(tmp, 'state'); const dep = path.join(tmp, 'app', 'deploy');
  fs.mkdirSync(bin); fs.mkdirSync(st); fs.mkdirSync(dep, { recursive: true });
  fs.writeFileSync(path.join(dep, '.env'), 'DOMAIN=crm.example.test\n');
  const calls = path.join(tmp, 'calls');
  const stub = (name, body) => fs.writeFileSync(path.join(bin, name), `#!/bin/bash\necho "${name} $*" >> ${calls}\n${body}\n`, { mode: 0o755 });
  // kokal isn't running until "docker compose up -d kokal"; caddy is.
  stub('docker', `if [ "$2" = ps ]; then echo caddy; [ -f ${tmp}/up ] && echo kokal; exit 0; fi
if [ "$2" = exec ]; then echo blocked; exit 0; fi
if [ "$2" = up ]; then touch ${tmp}/up; fi; exit 0`);
  stub('curl', 'exit 0');
  stub('ss', 'echo "LISTEN 0 4096 0.0.0.0:25 0.0.0.0:*"');
  stub('timeout', 'exit 0');
  stub('sleep', 'exit 0');
  stub('df', 'echo "Filesystem 1M-blocks Used Available Use% Mounted"; echo "/dev/sda1 50000 49000 1000 98% /"');
  stub('journalctl', 'exit 0');
  stub('ufw', 'echo "Status: inactive"');
  stub('systemctl', 'exit 0');
  execFileSync('bash', [new URL('../deploy/watchdog.sh', import.meta.url).pathname], {
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, KOKAL_DIR: path.join(tmp, 'app'), KOKAL_UPDATE_DIR: st },
  });
  const out = JSON.parse(fs.readFileSync(path.join(st, 'watchdog.json'), 'utf8'));
  assert.equal(out.checks.firewall, 'inactive');
  assert.equal(out.checks.app, 'ok');
  assert.equal(out.checks.port25_out_app, 'blocked', 'port 25 is checked from inside the CRM too');
  const texts = out.actions.map((a) => a.text).join('\n');
  assert.match(texts, /Started kokal, which wasn't running/);
  assert.match(texts, /Disk was low \(1000 MB free\)/);
  const log = fs.readFileSync(calls, 'utf8');
  assert.match(log, /docker image prune -af --filter until=72h/);
  assert.match(log, /systemctl restart docker/, 'the server reaches port 25 but the container can\'t: Docker is restarted');
  assert.match(texts, /Restarting Docker didn't fix it/);
  execFileSync('bash', [new URL('../deploy/watchdog.sh', import.meta.url).pathname], {
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, KOKAL_DIR: path.join(tmp, 'app'), KOKAL_UPDATE_DIR: st },
  });
  assert.equal(fs.readFileSync(calls, 'utf8').match(/systemctl restart docker/g).length, 1, 'at most once an hour');
  assert.doesNotMatch(log, /volume|down -v|ufw (disable|--force|enable)/, 'never removes data or changes the firewall');
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('the watchdog looks after Caddy and every site it serves, and never edits another app\'s site', () => {
  const os = require_('node:os'); const path = require_('node:path');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kokal-caddy-'));
  const bin = path.join(tmp, 'bin'); const st = path.join(tmp, 'state'); const dep = path.join(tmp, 'app', 'deploy'); const sites = path.join(tmp, 'sites');
  for (const d of [bin, st, dep, sites]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(dep, '.env'), 'DOMAIN=crm.example.test\n');
  const tms = 'tms.example.test {\n\treverse_proxy kokal-tms:3100\n}\n';
  fs.writeFileSync(path.join(sites, 'tms.caddy'), tms);
  const calls = path.join(tmp, 'calls');
  const stub = (name, body) => fs.writeFileSync(path.join(bin, name), `#!/bin/bash\necho "${name} $*" >> ${calls}\n${body}\n`, { mode: 0o755 });
  // Both containers run. The TMS app doesn't answer Caddy; the CRM's HTTPS is stuck until Caddy reloads.
  stub('docker', `if [ "$1" = stats ]; then echo 'kokal-kokal-1|0.50%|120MiB / 512MiB|23.44%'; echo 'kokal-tms-1|0.10%|90MiB / 31.2GiB|0.28%'; exit 0; fi
if [ "$1" = inspect ]; then case "$*" in *kokal-kokal-1*) echo 1000000000;; *) echo 0;; esac; exit 0; fi
if [ "$2" = ps ]; then echo kokal; echo caddy; exit 0; fi
if [ "$2" = exec ]; then
  case "$*" in *"wget"*"kokal-tms"*) echo "wget: can't connect to remote host: Connection refused" >&2; exit 1;;
    *"caddy reload"*) touch ${tmp}/reloaded; exit 0;; *wget*) exit 0;; *validate*) exit 0;; *) echo ok; exit 0;; esac
fi; exit 0`);
  stub('curl', `case "$*" in *crm.example.test*) [ -f ${tmp}/reloaded ] && { printf 200; exit 0; }; exit 7;; *tms.example.test*) printf 502; exit 0;; esac; exit 0`);
  stub('ss', 'echo "LISTEN 0 4096 0.0.0.0:25 0.0.0.0:*"');
  stub('timeout', 'exit 0'); stub('sleep', 'exit 0'); stub('systemctl', 'exit 0'); stub('journalctl', 'exit 0');
  stub('df', 'echo "Filesystem 1M-blocks Used Available Use% Mounted"; echo "/dev/sda1 50000 9000 41000 18% /"');
  stub('ufw', 'echo "Status: active"');
  const runWd = () => execFileSync('bash', [new URL('../deploy/watchdog.sh', import.meta.url).pathname], {
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, KOKAL_DIR: path.join(tmp, 'app'), KOKAL_UPDATE_DIR: st, KOKAL_CADDY_SITES: sites },
  });
  runWd();
  const out = JSON.parse(fs.readFileSync(path.join(st, 'watchdog.json'), 'utf8'));
  assert.equal(out.caddy.config, 'ok');
  assert.deepEqual(out.containers, [
    { name: 'kokal-kokal-1', cpu_pct: '0.50%', mem: '120MiB / 512MiB', mem_pct: '23.44%', cpus: 1 },
    { name: 'kokal-tms-1', cpu_pct: '0.10%', mem: '90MiB / 31.2GiB', mem_pct: '0.28%', cpus: 0 },
  ], 'every project on the server, with its share');
  assert.deepEqual(out.caddy.sites.map((x) => [x.host, x.https, x.app]), [['crm.example.test', 'ok', 'ok'], ['tms.example.test', 'down', 'down']]);
  const texts = out.actions.map((a) => a.text).join('\n');
  assert.match(texts, /answered Caddy but not over HTTPS: reloaded Caddy/, 'Caddy alone was stuck: reloaded, the app left alone');
  assert.match(texts, /tms\.example\.test: Caddy can't reach its app \(kokal-tms:3100\)/);
  const log = fs.readFileSync(calls, 'utf8');
  assert.doesNotMatch(log, /restart kokal/, 'the CRM answered Caddy, so it wasn\'t restarted');
  assert.doesNotMatch(log, /kokal-tms (restart|up|stop)|docker (restart|stop|start) /, 'another app is only reported');
  assert.equal(fs.readFileSync(path.join(sites, 'tms.caddy'), 'utf8'), tms, 'another app\'s site file is never edited');
  runWd();
  const again = JSON.parse(fs.readFileSync(path.join(st, 'watchdog.json'), 'utf8')).actions.map((a) => a.text).join('\n');
  assert.equal(again.match(/Caddy can't reach its app/g).length, 1, 'said once an hour, not every 5 minutes');
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('the standby server: backups are copied there, its key reaches one folder only, and restore never runs two CRMs', () => {
  const os = require_('node:os'); const path = require_('node:path');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kokal-standby-'));
  const bin = path.join(tmp, 'bin'); const dep = path.join(tmp, 'app', 'deploy'); const out = path.join(tmp, 'backups'); const st = path.join(tmp, 'state');
  for (const d of [bin, dep, out, st]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(dep, '.env'), 'DOMAIN=crm.example.test\nAPP_SECRET=x\n');
  for (const f of ['backup.sh', 'offsite.sh', 'standby.sh', 'restore.sh']) fs.copyFileSync(new URL(`../deploy/${f}`, import.meta.url), path.join(dep, f));
  const calls = path.join(tmp, 'calls');
  const stub = (name, body = 'exit 0') => fs.writeFileSync(path.join(bin, name), `#!/bin/bash\necho "${name} $*" >> ${calls}\n${body}\n`, { mode: 0o755 });
  stub('docker'); stub('rsync');
  stub('ssh-keygen', 'f="${@: -1}"; echo "ssh-ed25519 AAAATESTKEY kokal-backup@main" > "$f.pub"; touch "$f"');
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, KOKAL_BACKUP_DIR: out, KOKAL_UPDATE_DIR: st,
    KOKAL_OFFSITE_CONF: path.join(tmp, 'offsite'), KOKAL_OFFSITE_KEY: path.join(tmp, 'key', 'kokal_offsite'), KOKAL_DIR: dep };
  const sh = (f, args = [], extra = {}) => execFileSync('bash', [path.join(dep, f), ...args], { env: { ...env, ...extra }, encoding: 'utf8' });

  // Without a standby, backups stay local and the CRM is told "off".
  sh('backup.sh');
  assert.equal(JSON.parse(fs.readFileSync(path.join(st, 'backup.json'), 'utf8')).offsite, 'off');
  assert.doesNotMatch(fs.readFileSync(calls, 'utf8'), /^rsync/m);

  // offsite.sh: makes a key, saves the setting, prints the one line for the standby server.
  const said = sh('offsite.sh', ['203.0.113.9']);
  assert.match(said, /standby\.sh \| sudo bash -s -- "ssh-ed25519 AAAATESTKEY kokal-backup@main"/);
  assert.match(fs.readFileSync(path.join(tmp, 'offsite'), 'utf8'), /OFFSITE_HOST=203\.0\.113\.9/);
  assert.throws(() => sh('offsite.sh', ['bad host;rm']), (e) => /doesn't look like a server address/.test(e.stdout));

  // Each backup is then copied to the standby, into a folder named after the CRM.
  sh('backup.sh');
  assert.match(fs.readFileSync(calls, 'utf8'), /rsync -a --delete .*-o BatchMode=yes.* kokal-backup@203\.0\.113\.9:crm\.example\.test\//);
  let b = JSON.parse(fs.readFileSync(path.join(st, 'backup.json'), 'utf8'));
  assert.equal(b.offsite, 'ok'); assert.ok(b.offsite_at);
  // A failed copy keeps the time of the last good one, so its age keeps growing.
  stub('rsync', 'exit 12');
  sh('backup.sh');
  const failed = JSON.parse(fs.readFileSync(path.join(st, 'backup.json'), 'utf8'));
  assert.equal(failed.offsite, 'failed'); assert.equal(failed.offsite_at, b.offsite_at);

  // The standby only accepts a real key line, and a key that can copy into one folder: no shell.
  assert.throws(() => execFileSync('bash', ['-c', `KOKAL_STANDBY_DIR=${tmp}/sb bash ${path.join(dep, 'standby.sh')} "rm -rf /"`], { encoding: 'utf8', env: { ...env, EUID: '0' } }));
  const standby = fs.readFileSync(path.join(dep, 'standby.sh'), 'utf8');
  assert.match(standby, /command=\\"\$RRSYNC \$ROOT\/copies\\",restrict \$KEYLINE/);

  // Restore refuses while the main CRM still answers from another IP.
  const restore = fs.readFileSync(path.join(dep, 'restore.sh'), 'utf8');
  assert.match(restore, /still answers\. Switch the main server off first: two CRMs would send the same emails twice/);
  assert.match(restore, /install -m 600 "\$SRC\/env" "\$DIR\/deploy\/\.env"/, 'the main server\'s APP_SECRET comes along');
  assert.doesNotMatch(restore + standby + fs.readFileSync(path.join(dep, 'offsite.sh'), 'utf8'), /down -v|volume rm|ufw (disable|--force)/);
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('each project gets its own share of the server: the CRM 1 CPU and 512 MB by default, changeable, never too small', () => {
  const os = require_('node:os'); const path = require_('node:path');
  const compose = fs.readFileSync(new URL('../deploy/docker-compose.yml', import.meta.url), 'utf8');
  assert.match(compose, /cpus: \$\{KOKAL_CPUS:-1\}\n\s+mem_limit: \$\{KOKAL_MEMORY:-512m\}/);
  assert.match(compose, /cpus: \$\{CADDY_CPUS:-0\.5\}\n\s+mem_limit: \$\{CADDY_MEMORY:-256m\}/);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kokal-limits-'));
  const bin = path.join(tmp, 'bin'); fs.mkdirSync(bin);
  const calls = path.join(tmp, 'calls');
  for (const [n, body] of [['docker', 'exit 0'], ['nproc', 'echo 12'], ['free', 'echo "Mem: 32000 1000 31000"']]) {
    fs.writeFileSync(path.join(bin, n), `#!/bin/bash\necho "${n} $*" >> ${calls}\n${body}\n`, { mode: 0o755 });
  }
  fs.writeFileSync(path.join(tmp, '.env'), 'DOMAIN=crm.example.test\nAPP_SECRET=keep\nKOKAL_CPUS=3\n');
  const run = (...a) => execFileSync('bash', [new URL('../deploy/limits.sh', import.meta.url).pathname, ...a],
    { env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, KOKAL_DIR: tmp }, encoding: 'utf8' });
  assert.match(run('1', '512m'), /The CRM now has 1 CPU and 512m memory/);
  const env = fs.readFileSync(path.join(tmp, '.env'), 'utf8');
  assert.match(env, /APP_SECRET=keep/, 'the secrets stay');
  assert.equal(env.match(/^KOKAL_CPUS=/gm).length, 1); assert.match(env, /^KOKAL_CPUS=1$/m); assert.match(env, /^KOKAL_MEMORY=512m$/m);
  assert.match(fs.readFileSync(calls, 'utf8'), /docker compose up -d kokal/);
  const no = (a, re) => assert.throws(() => run(...a), (e) => re.test(e.stdout));
  no(['1', '256m'], /at least 384m/);
  no(['20', '1g'], /from 0\.25 to 12/);
  no(['1', 'lots'], /with m or g/);
  assert.match(run(), /This server: 12 CPUs, 32000 MB memory/);
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('deletes on the server: a project with its data and websites, backed up first; never the CRM', () => {
  const os = require_('node:os'); const path = require_('node:path');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kokal-del-'));
  const bin = path.join(tmp, 'bin'); const dep = path.join(tmp, 'app', 'deploy'); const st = path.join(tmp, 'st');
  const sites = path.join(tmp, 'sites'); const deleted = path.join(tmp, 'deleted');
  for (const d of [bin, dep, st, sites]) fs.mkdirSync(d, { recursive: true });
  const calls = path.join(tmp, 'calls');
  // A fake Docker: the CRM is project "deploy" (container kokal1); Kokal TMS is project "tms".
  fs.writeFileSync(path.join(bin, 'docker'), `#!/bin/bash
echo "docker $*" >> ${calls}
case "$*" in
  "compose ps -q kokal") echo kokal1 ;;
  *'com.docker.compose.project"}} kokal1') echo deploy ;;
  *'com.docker.compose.project"}} tms-old') echo tms ;;
  *'.Config.Image}} kokal1') echo kokal:latest ;;
  "ps -aq --filter label=com.docker.compose.project=tms") echo tms1 ;;
  "ps -aq --filter label=com.docker.compose.project=deploy") echo kokal1 ;;
  "volume ls -q --filter label=com.docker.compose.project=tms") echo tms_db ;;
  "volume ls -q --filter label=com.docker.compose.project=deploy") echo deploy_kokal-data ;;
  *"project=tms --format {{.Names}}") echo tms-app ;;
  *'.Mounts}}'*) echo "/srv/tms/uploads " ;;
  *'.State.Status}} live') echo running ;;
  *'.State.Status}} tms-old') echo exited ;;
  *'.State.Status}}'*) exit 1 ;;
  *"caddy validate"*) [ -f ${tmp}/broken ] && exit 1; exit 0 ;;
esac
exit 0
`, { mode: 0o755 });
  fs.writeFileSync(path.join(sites, 'tms.caddy'), 'tms.example.test {\n  reverse_proxy tms-app:3000\n}\n');
  fs.writeFileSync(path.join(sites, 'other.caddy'), 'other.example.test {\n  reverse_proxy other-app:8080\n}\n');
  const run = (line) => {
    fs.writeFileSync(path.join(st, 'command'), `${line}\n`);
    execFileSync('bash', [new URL('../deploy/commands.sh', import.meta.url).pathname], { env: { ...process.env, PATH: `${bin}:${process.env.PATH}`,
      KOKAL_DIR: path.join(tmp, 'app'), KOKAL_UPDATE_DIR: st, KOKAL_CADDY_SITES: sites, KOKAL_DELETED_DIR: deleted } });
    return JSON.parse(fs.readFileSync(path.join(st, 'commands.jsonl'), 'utf8').split('\n')[0]);
  };
  let r = run('del001 delete-project deploy');
  assert.equal(r.ok, false); assert.match(r.output, /the CRM itself/);
  assert.doesNotMatch(fs.readFileSync(calls, 'utf8'), /volume rm|rm -f/, 'nothing of the CRM touched');
  r = run('del002 delete-project tms');
  assert.equal(r.ok, true, r.output);
  const log = fs.readFileSync(calls, 'utf8');
  assert.ok(log.indexOf('tar kokal:latest czf /b/tms_db.tar.gz') < log.indexOf('volume rm tms_db'), 'backed up before deleted');
  assert.match(log, /docker rm -f tms1/); assert.match(log, /docker volume rm tms_db/); assert.match(log, /caddy reload/);
  assert.ok(!fs.existsSync(path.join(sites, 'tms.caddy')), 'its website removed');
  assert.ok(fs.existsSync(path.join(sites, 'other.caddy')), 'other websites stay');
  const bk = fs.readdirSync(deleted).find((d) => d.startsWith('tms-'));
  assert.ok(fs.existsSync(path.join(deleted, bk, 'tms.caddy')), 'the site file is kept in the backup');
  assert.match(r.output, /Folders on the server it used, left as they are: \/srv\/tms\/uploads/);
  // A website whose removal breaks Caddy's settings goes back.
  fs.writeFileSync(path.join(tmp, 'broken'), '');
  r = run('del003 delete-site other.caddy');
  assert.equal(r.ok, false); assert.ok(fs.existsSync(path.join(sites, 'other.caddy')), 'put back');
  fs.rmSync(path.join(tmp, 'broken'));
  r = run('del004 delete-site other.caddy');
  assert.equal(r.ok, true); assert.ok(!fs.existsSync(path.join(sites, 'other.caddy')));
  r = run('del005 delete-site ../../etc/passwd');
  assert.equal(r.ok, false);
  r = run('del006 delete-container live');
  assert.equal(r.ok, false); assert.match(r.output, /only stopped containers/);
  r = run('del007 delete-container tms-old');
  assert.equal(r.ok, true); assert.match(fs.readFileSync(calls, 'utf8'), /docker rm tms-old/);
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('server commands on the server: only the fixed list, output kept safely, newest first', () => {
  const os = require_('node:os'); const path = require_('node:path');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kokal-cmd-'));
  const bin = path.join(tmp, 'bin'); const dep = path.join(tmp, 'app', 'deploy'); const st = path.join(tmp, 'st');
  for (const d of [bin, dep, st]) fs.mkdirSync(d, { recursive: true });
  const calls = path.join(tmp, 'calls');
  const stub = (n, body = 'exit 0') => fs.writeFileSync(path.join(bin, n), `#!/bin/bash\necho "${n} $*" >> ${calls}\n${body}\n`, { mode: 0o755 });
  stub('docker', 'echo \'line with "quotes" and a \\ backslash\'; printf "tab\\there\\n"');
  stub('systemctl'); stub('ufw', 'echo "Status: active"');
  fs.writeFileSync(path.join(dep, 'limits.sh'), `echo "limits $*" >> ${calls}`);
  const run = (line) => {
    fs.writeFileSync(path.join(st, 'command'), `${line}\n`);
    execFileSync('bash', [new URL('../deploy/commands.sh', import.meta.url).pathname],
      { env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, KOKAL_DIR: path.join(tmp, 'app'), KOKAL_UPDATE_DIR: st } });
    assert.ok(!fs.existsSync(path.join(st, 'command')), 'the request is taken');
    return fs.readFileSync(path.join(st, 'commands.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  };
  let r = run('abc123 restart-app');
  assert.equal(r[0].command, 'restart-app'); assert.equal(r[0].ok, true);
  assert.match(r[0].output, /line with "quotes" and a \\ backslash/, 'output is JSON-safe');
  r = run('abc124 reboot-now');
  assert.equal(r[0].ok, false); assert.match(r[0].output, /Not a command the CRM may run: reboot-now/);
  assert.equal(r.length, 2, 'newest first, the older one kept');
  r = run('abc125 set-share 2 1g');
  assert.match(fs.readFileSync(calls, 'utf8'), /^limits 2 1g$/m, 'set-share goes through limits.sh and its checks');
  r = run('abc126 logs /etc/shadow');
  assert.equal(r[0].ok, false); assert.match(r[0].output, /Logs of: kokal or caddy/);
  run('abc127 fix-docker-network');
  const log = fs.readFileSync(calls, 'utf8');
  assert.match(log, /ufw default allow routed/); assert.doesNotMatch(log, /ufw (disable|allow [0-9])/, 'the firewall stays on, no port opened');
  const before = fs.readFileSync(path.join(st, 'commands.jsonl'), 'utf8');
  fs.writeFileSync(path.join(st, 'command'), 'BAD ID restart-app\n');
  execFileSync('bash', [new URL('../deploy/commands.sh', import.meta.url).pathname], { env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, KOKAL_DIR: path.join(tmp, 'app'), KOKAL_UPDATE_DIR: st } });
  assert.equal(fs.readFileSync(path.join(st, 'commands.jsonl'), 'utf8'), before, 'a malformed request is dropped');
  for (let i = 0; i < 25; i++) run(`id${String(i).padStart(4, '0')} shares`);
  assert.equal(fs.readFileSync(path.join(st, 'commands.jsonl'), 'utf8').split('\n').filter(Boolean).length, 20, 'last 20 kept');
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('apps on the CRM server: Mailflare and OpenClaw in their own projects, behind Caddy, mail passed on by the CRM', () => {
  const os = require_('node:os'); const path = require_('node:path');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kokal-apps-'));
  const bin = path.join(tmp, 'bin'); const dep = path.join(tmp, 'crm', 'deploy'); const apps = path.join(tmp, 'apps');
  const sites = path.join(tmp, 'sites'); const routes = path.join(tmp, 'mail', 'routes'); const calls = path.join(tmp, 'calls');
  for (const d of [bin, dep, sites]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(dep, '.env'), 'DOMAIN=crm.acme.test\n');
  fs.writeFileSync(path.join(bin, 'docker'), `#!/bin/bash\necho "docker $*" >> ${calls}\ncase "$*" in *"caddy validate"*) [ -f ${tmp}/broken ] && exit 1 ;; esac\nexit 0\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'chown'), '#!/bin/bash\nexit 0\n', { mode: 0o755 });
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, KOKAL_DIR: path.join(tmp, 'crm'), KOKAL_APPS_DIR: apps, KOKAL_CADDY_SITES: sites, KOKAL_MAIL_ROUTES: routes };
  const run = (...a) => { try { return { ok: true, out: execFileSync('bash', [new URL('../deploy/apps.sh', import.meta.url).pathname, ...a], { env, encoding: 'utf8' }) }; } catch (e) { return { ok: false, out: String(e.stdout) }; } };

  let r = run('install', 'mailflare', 'mail.acme.test');
  assert.equal(r.ok, true, r.out);
  const compose = fs.readFileSync(path.join(apps, 'mailflare', 'docker-compose.yml'), 'utf8');
  assert.match(compose, /mem_limit: \$\{MAILFLARE_MEMORY:-768m\}/); assert.match(compose, /name: kokal-web\n {4}external: true/);
  assert.doesNotMatch(compose, /ports:/, 'no ports of its own: port 25 stays the CRM\'s');
  const envFile = fs.readFileSync(path.join(apps, 'mailflare', '.env'), 'utf8');
  assert.match(envFile, /APP_URL=https:\/\/mail\.acme\.test/); assert.match(envFile, /SMTP_INBOUND_PORT=2525/);
  const secret = envFile.match(/BACKUP_RECOVERY_SECRET=(\w+)/)[1];
  assert.equal(fs.statSync(path.join(apps, 'mailflare', '.env')).mode & 0o777, 0o600, 'its secrets are root\'s only');
  assert.match(fs.readFileSync(path.join(sites, 'mailflare.caddy'), 'utf8'), /mail\.acme\.test \{\n\treverse_proxy kokal-mailflare:3000\n\}/);
  assert.equal(fs.readFileSync(routes, 'utf8'), 'acme.test kokal-mailflare:2525\n');
  assert.match(r.out, /MX record acme\.test -> crm\.acme\.test/);
  assert.match(fs.readFileSync(calls, 'utf8'), /caddy reload/);
  // Again: the secret and what was added (sending) are kept, the route isn't doubled.
  fs.appendFileSync(path.join(apps, 'mailflare', '.env'), 'SMTP_URL=smtps://u:p@relay.test:465\n');
  assert.equal(run('install', 'mailflare', 'mail.acme.test').ok, true);
  const again = fs.readFileSync(path.join(apps, 'mailflare', '.env'), 'utf8');
  assert.ok(again.includes(`BACKUP_RECOVERY_SECRET=${secret}`)); assert.match(again, /SMTP_URL=smtps/);
  assert.equal(fs.readFileSync(routes, 'utf8'), 'acme.test kokal-mailflare:2525\n');

  r = run('install', 'openclaw', 'claw.acme.test');
  assert.equal(r.ok, true, r.out);
  assert.match(fs.readFileSync(path.join(apps, 'openclaw', '.env'), 'utf8'), /^OPENCLAW_GATEWAY_TOKEN=[0-9a-f]{64}$/m);
  assert.match(fs.readFileSync(path.join(apps, 'openclaw', 'state', 'openclaw.json'), 'utf8'), /"publicOrigin": "https:\/\/claw\.acme\.test"/);
  assert.doesNotMatch(fs.readFileSync(path.join(apps, 'openclaw', 'docker-compose.yml'), 'utf8'), /ports:/);
  assert.match(r.out, /openclaw-cli onboard/);

  // Refused: the CRM's own address, an address another website has, odd input. A website that breaks Caddy is taken out.
  assert.match(run('install', 'openclaw', 'crm.acme.test').out, /the CRM's own address/);
  fs.writeFileSync(path.join(sites, 'tms.caddy'), 'tms.acme.test {\n\treverse_proxy tms:3000\n}\n');
  assert.match(run('install', 'openclaw', 'tms.acme.test').out, /already a website/);
  assert.equal(run('install', 'openclaw', 'x;reboot').ok, false);
  assert.equal(run('install', 'wordpress', 'w.acme.test').ok, false);
  fs.rmSync(path.join(sites, 'openclaw.caddy'));
  fs.writeFileSync(path.join(tmp, 'broken'), '');
  r = run('install', 'openclaw', 'claw.acme.test');
  assert.equal(r.ok, false); assert.ok(!fs.existsSync(path.join(sites, 'openclaw.caddy')), 'taken out again');
  fs.rmSync(tmp, { recursive: true, force: true });
});
