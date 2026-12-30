// The AI technician (Settings → Health checks → AI technician): a chat with the AI model that looks after the server,
// like RelayDock's technician. It runs commands as root on the server (deploy/exec.sh) and reads the health report.
// Mode (setting ai_tech_mode): off — no commands; ask — read-only commands run, changes wait for an admin;
// auto — changes run too, destructive ones still wait. Kokal's own rules are never broken (src/ai/risk.js, exec.sh).
// The watchdog hands it new urgent problems (handOver), so it diagnoses them with the model.
import { getSettings, get } from '../db.js';
import { healthReport } from '../health.js';
import { classifyHostCommand, runsWithoutAsking } from './risk.js';
import { runOnHost } from './host.js';
import { defineAgent, threadFor, sendMessage } from './agent.js';
import { aiReady } from './llm.js';

const mode = () => (['ask', 'auto'].includes(getSettings().ai_tech_mode) ? getSettings().ai_tech_mode : 'off');
const dir = () => process.env.KOKAL_HOST_DIR || '/opt/kokal-crm';

function hostClassify(command) {
  if (mode() === 'off') return { risk: 'blocked', reason: 'the AI technician\'s terminal is off (Settings → Health checks)' };
  const c = classifyHostCommand(command);
  return { ...c, auto: c.risk !== 'blocked' && runsWithoutAsking(c.risk, mode()) };
}

defineAgent('technician', {
  system: () => `You are the technician of a Kokal CRM server: a self-hosted outreach CRM that is its own mail server.
You talk to the company's admin. Be brief and plain. Diagnose with read-only commands first, then propose or make the smallest fix.

The server: Ubuntu/Debian with Docker. The CRM is in ${dir()} (Compose project in ${dir()}/deploy: services kokal and caddy; run
"cd ${dir()}/deploy && docker compose ps"). Other Kokal apps are in /opt/kokal-apps/<app>. Caddy sites of other apps: /etc/kokal/caddy-sites.
Helpers: ${dir()}/deploy/watchdog.sh (runs every 5 minutes), commands.sh, update.sh, backup.sh, limits.sh. Logs: "docker compose logs --tail 100 kokal".
Updates: systemd kokal-update.timer. Backups: /var/backups/kokal. Port 25 out is needed to send; port 25 in receives replies.

Your terminal mode is "${mode()}". ${mode() === 'off' ? 'Commands are switched off: only read the health report and advise.' : mode() === 'ask'
    ? 'Read-only commands run at once; every change waits for the admin\'s approval.' : 'Read-only commands and changes run at once; destructive ones wait for the admin.'}
Never: delete or move the company's data (Docker volume kokal-data, /var/lib/kokal-crm, /var/backups/kokal), delete Docker volumes, turn off the firewall,
open ports other than 22, 80, 443, 25, 53, read or change deploy/.env (APP_SECRET encrypts stored passwords; only "grep SETUP_CODE deploy/.env"),
write the CRM's SQLite databases while it runs, or raise sending speed or turn off warm-up: slow sending protects the IP. These are refused anyway.
Don't run commands that never end (no -f/--follow, no interactive editors); use timeouts. Output with secrets in it is hidden.`,
  tools: [
    { name: 'server_run_command', description: 'Run a shell command as root on the server (bash -c, in the CRM folder). Returns exit code and output (max 60 KB).',
      input_schema: { type: 'object', properties: { command: { type: 'string' }, timeout_sec: { type: 'integer', description: 'default 60, max 600' } }, required: ['command'] },
      classify: (i) => hostClassify(i.command),
      run: async (i) => { const r = await runOnHost(i.command, i.timeout_sec || 60); return `exit code ${r.code}\n${r.output || '(no output)'}`; } },
    { name: 'server_read_file', description: 'Read a text file on the server (the first lines).',
      input_schema: { type: 'object', properties: { path: { type: 'string' }, lines: { type: 'integer', description: 'default 200' } }, required: ['path'] },
      classify: (i) => {
        if (!/^\/[\w./@+-]+$/.test(String(i.path || ''))) return { risk: 'blocked', reason: 'give an absolute path' };
        return hostClassify(`head -n ${Math.min(2000, Number(i.lines) || 200)} ${i.path}`);
      },
      run: async (i) => (await runOnHost(`head -n ${Math.min(2000, Number(i.lines) || 200)} '${i.path}'`, 30)).output },
    { name: 'health_report', description: 'The CRM\'s health report: server rules (port 25, firewall), queue, senders, replies, backups, problems.',
      input_schema: { type: 'object', properties: {} },
      classify: () => ({ risk: 'read', auto: true }),
      run: async () => { const r = healthReport(); return { problems: r.problems, server_rules: r.server_rules, server: r.server, company: r.company }; } },
  ],
});

export const techMode = mode;

/** The watchdog's hand-over: new urgent problems go to the AI technician's chat, which diagnoses them. */
export function handOver(problems) {
  if (mode() === 'off' || !aiReady() || !problems.length) return false;
  const t = threadFor('technician');
  if (t.status === 'running' || t.status === 'waiting') return false;   // busy, or waiting for the admin: don't pile on
  const recent = get("SELECT id FROM ai_messages WHERE thread_id = ? AND role = 'user' AND content LIKE '%The watchdog found%' AND created_at > datetime('now', '-1 hour')", t.id);
  if (recent) return false;
  try {
    sendMessage(t.id, `The watchdog found ${problems.length === 1 ? 'a new urgent problem' : 'new urgent problems'}:\n${problems.map((p) => `- ${p.text}${p.fix ? ` (fix: ${p.fix})` : ''}`).join('\n')}\nDiagnose it and fix what is safe to fix.`);
    return true;
  } catch { return false; }
}
