// Server commands from inside the CRM: a fixed list the technician or an admin may run on the server, never a
// free shell. The CRM writes one request to UPDATE_DIR/command; the server's deploy/commands.sh (systemd
// kokal-command.path, as root) checks it against the same list, runs it and writes the result to commands.jsonl.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { logEvent } from './db.js';

export const COMMANDS = {
  'port25-test': { label: 'Test port 25', text: 'Checks Gmail, Outlook and Proofpoint mail servers from the server and from inside the CRM.' },
  'restart-app': { label: 'Restart the CRM', text: 'About 10 seconds. Sending picks up where it stopped.' },
  'reload-caddy': { label: 'Reload Caddy', text: 'Only when its settings load. Every website stays up.' },
  'restart-docker': { label: 'Restart Docker', text: 'Puts back Docker\'s network rules when the CRM can\'t reach port 25 but the server can. About 30 seconds.' },
  'fix-docker-network': { label: 'Let the CRM reach the internet', text: 'Allows Docker\'s routed traffic in the firewall (it stays on, no port is opened), then restarts Docker.' },
  'backup-now': { label: 'Back up now', text: 'And copies it to the standby server, when one is set up.' },
  'free-disk': { label: 'Free disk space', text: 'Removes old Docker images, build cache and old system logs. Never data.' },
  shares: { label: 'Show each project\'s share', text: 'CPU and memory every container on the server uses.' },
  'set-share': { label: 'Change the CRM\'s share', text: 'CPUs and memory, e.g. 1 and 512m.', args: true },
  logs: { label: 'Show logs', text: 'The last 80 lines of the CRM (kokal) or Caddy.', args: true },
  projects: { label: 'List projects, websites and containers', text: 'What runs on this server, to choose what to delete.' },
  // Apps: an admin's choice, never the technician's.
  'install-app': { label: 'Install an app', text: 'Mailflare (email, calendar, drive) or OpenClaw (AI assistant), with its address. Its own share, behind Caddy.', args: true, adminOnly: true },
  // Deletes: only by an admin who typed the name again, never by the technician, never the CRM itself.
  'delete-project': { label: 'Delete a project', text: 'Its containers, data volumes and websites. Backed up first.', args: true, confirm: true },
  'delete-site': { label: 'Delete a website', text: 'Its Caddy site file. The app behind it keeps running.', args: true, confirm: true },
  'delete-container': { label: 'Delete a stopped container', text: 'Its volumes stay.', args: true, confirm: true },
};
const NAME_RULES = {
  'delete-project': [/^[a-z0-9][a-z0-9_-]{0,62}$/, 'Give a project\'s name.'],
  'delete-site': [/^[A-Za-z0-9][A-Za-z0-9._-]{0,100}\.caddy$/, 'Give a website file, e.g. tms.caddy.'],
  'delete-container': [/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/, 'Give a container\'s name.'],
};

const dir = () => process.env.UPDATE_DIR || '';
const file = (n) => path.join(dir(), n);

/** Checks a command and its arguments; returns the line for the server, or throws a plain error. */
export function commandLine(name, args = []) {
  const c = COMMANDS[name];
  if (!c) throw Object.assign(new Error('That isn\'t a command the CRM may run on the server.'), { status: 400 });
  const a = (Array.isArray(args) ? args : String(args || '').split(/\s+/)).map((x) => String(x).trim()).filter(Boolean);
  if (name === 'set-share') {
    if (a.length !== 2 || !/^\d+(\.\d+)?$/.test(a[0]) || !/^\d+[mMgG]$/.test(a[1])) throw Object.assign(new Error('Give CPUs and memory, e.g. 1 and 512m.'), { status: 400 });
  } else if (name === 'logs') {
    if (a.length !== 1 || !['kokal', 'caddy'].includes(a[0])) throw Object.assign(new Error('Logs of: kokal or caddy.'), { status: 400 });
  } else if (name === 'install-app') {
    const host = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/;
    a.forEach((x, i) => { if (i) a[i] = x.toLowerCase(); });
    if (a.length < 2 || a.length > 3 || !['mailflare', 'openclaw'].includes(a[0]) || !a.slice(1).every((x) => host.test(x) && x.length <= 200)
      || (a[0] === 'openclaw' && a.length > 2)) {
      throw Object.assign(new Error('Give the app (mailflare or openclaw) and its address, e.g. mail.example.com, and for Mailflare its mail domain if not the rest of the address.'), { status: 400 });
    }
  } else if (NAME_RULES[name]) {
    const [re, msg] = NAME_RULES[name];
    if (a.length !== 1 || !re.test(a[0])) throw Object.assign(new Error(msg), { status: 400 });
  } else if (a.length) throw Object.assign(new Error(`${c.label} takes no arguments.`), { status: 400 });
  return [name, ...a].join(' ');
}

/** What the server ran lately (newest first) and whether a request is still waiting. */
export function commandStatus() {
  if (!dir() || !fs.existsSync(dir())) return { available: false, commands: COMMANDS, results: [] };
  let results = [];
  try {
    results = fs.readFileSync(file('commands.jsonl'), 'utf8').split('\n').filter(Boolean)
      .map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean).slice(0, 20);
  } catch { /* none yet */ }
  let waiting = null;
  try { waiting = fs.readFileSync(file('command'), 'utf8').trim() || null; } catch { /* none */ }
  return { available: true, commands: COMMANDS, waiting, results };
}

/** Asks the server to run one command. by: who asked (an admin's email, or 'technician'). A delete needs its name typed again (confirm). */
export function requestCommand(name, args = [], by = 'admin', confirm = '') {
  const line = commandLine(name, args);
  if (COMMANDS[name].adminOnly && by === 'technician') throw Object.assign(new Error('Only an admin installs apps.'), { status: 403 });
  if (COMMANDS[name].confirm) {
    if (by === 'technician') throw Object.assign(new Error('The technician never deletes anything.'), { status: 403 });
    if (String(confirm).trim() !== line.split(' ')[1]) throw Object.assign(new Error('Type the name again to confirm the delete.'), { status: 400 });
  }
  if (!dir() || !fs.existsSync(dir())) throw Object.assign(new Error('Server commands need the installer\'s helper. Run the install line again on the server once.'), { status: 400 });
  if (fs.existsSync(file('command'))) throw Object.assign(new Error('The server is still running the last command. Try again in a minute.'), { status: 409 });
  const id = crypto.randomBytes(6).toString('hex');
  fs.writeFileSync(file('command'), `${id} ${line}\n`);
  logEvent('server_command', { detail: `${by}: ${line}` });
  return { id, ...commandStatus() };
}
