// Runs one command as root on the server for the AI technician, through deploy/exec.sh (systemd kokal-exec.path).
// The CRM leaves UPDATE_DIR/exec/<id>.cmd (first line: timeout in seconds, then the command) and waits for
// <id>.done and <id>.out. The server refuses what is never allowed, whatever the CRM asked.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { redact } from './risk.js';

const queue = () => (process.env.UPDATE_DIR ? path.join(process.env.UPDATE_DIR, 'exec') : '');
export const hostAvailable = () => !!queue() && fs.existsSync(process.env.UPDATE_DIR);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** { code, output } once the server ran it; throws when the server's helper isn't there or doesn't answer. */
export async function runOnHost(command, timeoutSec = 60) {
  if (!hostAvailable()) throw Object.assign(new Error('The AI technician\'s terminal needs the installer\'s helper. Press Update now in Settings, or run the install line again on the server.'), { status: 400 });
  const q = queue();
  fs.mkdirSync(q, { recursive: true });
  const id = crypto.randomBytes(8).toString('hex');
  const t = Math.min(600, Math.max(1, Number(timeoutSec) || 60));
  fs.writeFileSync(path.join(q, `${id}.cmd.tmp`), `${t}\n${String(command).slice(0, 8000)}\n`);
  fs.renameSync(path.join(q, `${id}.cmd.tmp`), path.join(q, `${id}.cmd`));
  const until = Date.now() + (t + 20) * 1000;
  while (Date.now() < until) {
    await sleep(Number(process.env.KOKAL_EXEC_POLL_MS) || 700);
    if (fs.existsSync(path.join(q, `${id}.done`))) {
      const code = Number(fs.readFileSync(path.join(q, `${id}.done`), 'utf8').trim());
      let output = '';
      try { output = fs.readFileSync(path.join(q, `${id}.out`), 'utf8'); } catch { /* none */ }
      for (const f of ['done', 'out']) fs.rmSync(path.join(q, `${id}.${f}`), { force: true });
      return { code, output: redact(output) };
    }
  }
  // Nobody took it: withdraw it, so it doesn't run later by surprise.
  fs.rmSync(path.join(q, `${id}.cmd`), { force: true });
  throw new Error('The server didn\'t run the command (its helper isn\'t answering). Press Update now in Settings so the installer sets it up.');
}
