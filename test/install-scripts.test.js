// The one-line installers and the AI install commands stay consistent with each other.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';

const read = (f) => fs.readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');

test('the install scripts are valid bash', () => {
  for (const f of ['get.sh', 'ai-install.sh', 'install.sh', 'deploy/install.sh', 'deploy/update.sh', 'deploy/backup.sh', 'deploy/ports.sh']) {
    execFileSync('bash', ['-n', new URL(`../${f}`, import.meta.url).pathname]);
  }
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
