// The technician: lives inside the CRM and runs every few minutes on the server. It reads the health
// report, fixes what is safe to fix on its own, and emails the company's admins about what needs a person.
// What it may do by itself:
//   - check every sending subdomain's DNS records (every 30 minutes);
//   - add missing DNS records at Hostinger, when an admin gave it a Hostinger API token (never edits or deletes one);
//   - read what the server's watchdog (deploy/watchdog.sh) did: restarts, disk clean-ups, backups;
//   - keep Caddy and every site it serves healthy (the CRM and other Kokal apps such as Kokal TMS): the watchdog
//     checks HTTPS, the app behind each site, certificates and Caddy's settings, reloads Caddy when only Caddy is
//     stuck, and the technician emails admins when a site is down or a certificate is close to running out.
// It never changes sending speed, warm-up, pauses or any setting.
import { all, get, getSettings, setSettings, currentWorkspace } from './db.js';
import { checkDomain, recordsFor } from './domains/domains.js';
import { normaliseDomain } from './domains/plan.js';
import { healthReport, dnsProbe } from './health.js';
import { requestCommand } from './server-commands.js';
import { handOver } from './ai/tech-agent.js';

const DNS_EVERY_MS = 30 * 60e3;
const ALERT_AGAIN_MS = 12 * 3600e3;
const HOSTINGER = 'https://developers.hostinger.com/api/dns/v1/zones';

const state = () => { try { return JSON.parse(getSettings().tech_state || '{}'); } catch { return {}; } };
const save = (st) => setSettings({ tech_state: JSON.stringify(st) });

/** What Settings → Health checks shows: last round, problems now, and the last things it did. */
export function technicianView() {
  const st = state();
  return { last_round: st.at || null, problems: st.problems || [], actions: (st.actions || []).slice(0, 20), dns_fix: !!getSettings().hostinger_api_token };
}

/** Add DNS records at Hostinger (zone = the main domain). Records: [{ type, name (full), value, priority }]. */
export async function addAtHostinger(records, { token = getSettings().hostinger_api_token, zone = normaliseDomain(getSettings().primary_domain), fetchImpl = fetch } = {}) {
  if (!token || !zone || !records.length) return 0;
  const rel = (name) => (name === zone ? '@' : name.endsWith(`.${zone}`) ? name.slice(0, -(zone.length + 1)) : null);
  const z = records.filter((r) => rel(r.name)).map((r) => ({
    name: rel(r.name), type: r.type, ttl: 300,
    records: [{ content: r.type === 'MX' ? `${r.priority ?? 10} ${String(r.value).replace(/\.$/, '')}.` : r.type === 'CNAME' ? `${String(r.value).replace(/\.$/, '')}.` : r.value }],
  }));
  if (!z.length) return 0;
  const res = await fetchImpl(`${HOSTINGER}/${zone}`, {
    method: 'PUT', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ overwrite: false, zone: z }),
  });
  if (!res.ok) {
    let msg = '';
    try { msg = (await res.json()).message || ''; } catch { /* no body */ }
    throw new Error(`Hostinger refused the records (${res.status}${msg ? `: ${msg}` : ''})`);
  }
  return z.length;
}

/** Check each sending subdomain (and the reply domain); add the records that are missing, if allowed. */
async function dnsRound(note, { fetchImpl } = {}) {
  const s = getSettings();
  const main = normaliseDomain(s.primary_domain);
  if (!main || s.dns_mode === 'kokal') return;   // with Kokal's own DNS, the CRM serves these records itself
  const missing = [];
  for (const d of all("SELECT id FROM sending_domains WHERE kind IN ('subdomain', 'reply') AND (parent_domain = ? OR domain LIKE ?)", main, `%.${main}`)) {
    let checked;
    try { checked = await checkDomain(d.id); } catch { continue; }
    const row = get('SELECT * FROM sending_domains WHERE id = ?', d.id);
    const status = Object.fromEntries((checked.last_check?.checks || []).map((c) => [`${c.type}:${c.name}`, c.status]));
    for (const rec of recordsFor(row)) {
      if (!rec.required || rec.manual || !['TXT', 'MX', 'CNAME'].includes(rec.type)) continue;
      if (status[`${rec.type}:${rec.name}`] === 'missing') missing.push(rec);
    }
  }
  if (!missing.length) return;
  if (!s.hostinger_api_token) {
    note(`Missing DNS records: ${[...new Set(missing.map((r) => r.name))].join(', ')}. Add them from Email setup, or give the technician a Hostinger API token.`, false);
    return;
  }
  try {
    const n = await addAtHostinger(missing, { fetchImpl });
    if (n) note(`Added ${n} missing DNS records at Hostinger: ${missing.map((r) => `${r.type} ${r.name}`).join(', ')}.`, true);
  } catch (e) {
    note(`Couldn't add the missing DNS records at Hostinger: ${e.message}`, false);
  }
}

async function alertAdmins(list, { send } = {}) {
  const ws = currentWorkspace();
  if (!ws || !list.length) return 0;
  const { adminEmails, sendSystemMail } = await import('./platform.js');
  const admins = adminEmails(ws.id);
  const text = `The technician on your CRM found:\n\n${list.map((p) => `- ${p.text}`).join('\n')}\n\nSee Settings → Health checks for details.`;
  for (const to of admins) await (send || sendSystemMail)({ to, subject: `${list.length === 1 ? 'A problem' : `${list.length} problems`} on your CRM`, text });
  return admins.length;
}

/**
 * Server commands the technician runs by itself (from the fixed list in server-commands.js), each at most so often:
 *   - the CRM can't reach port 25 though the server can, and the firewall drops Docker's routed traffic:
 *     allow routed traffic (the firewall stays on, no port opens) and restart Docker, once a day;
 *   - sending is blocked: test port 25 against Gmail, Outlook and Proofpoint, every 6 hours, so admins see which.
 */
export function serverCommands(report, st, now = Date.now(), note = () => {}) {
  const broken = new Set((report.server_rules || []).filter((r) => !r.ok).map((r) => r.rule));
  const wd = report.server?.watchdog?.checks || {};
  st.cmd_at = st.cmd_at || {};
  const asked = [];
  const ask = (name, everyMs, why) => {
    if (st.cmd_at[name] && now - st.cmd_at[name] < everyMs) return;
    try { requestCommand(name, [], 'technician'); st.cmd_at[name] = now; asked.push(name); note(why, true); } catch { /* not installed, or busy: next round */ }
  };
  if (broken.has('port25_out_app') && wd.firewall === 'active' && wd.fw_routed === 'deny') {
    ask('fix-docker-network', 864e5, 'The CRM couldn\'t reach port 25 because the firewall drops Docker\'s traffic: allowed it (the firewall stays on) and restarted Docker.');
  } else if (['port25_out', 'port25_out_app', 'provider_dropping'].some((r) => broken.has(r))) {
    ask('port25-test', 6 * 3600e3, 'Sending is blocked: tested port 25 against Gmail, Outlook and Proofpoint. The result is under Server commands.');
  }
  return asked;
}

/** One round: DNS (every 30 minutes), the health report, then an email for new urgent problems. */
export async function technicianRound({ now = Date.now(), fetchImpl, send } = {}) {
  const st = state();
  const actions = st.actions || [];
  const note = (text, fixed) => actions.unshift({ at: new Date(now).toISOString(), text, fixed: !!fixed });
  if (!st.dns_at || now - st.dns_at >= DNS_EVERY_MS) {
    await dnsRound(note, { fetchImpl });
    st.dns_at = now;
  }
  await dnsProbe();
  const report = healthReport();
  for (const a of report.server.watchdog?.actions || []) {
    const key = `${a.at} ${a.text}`;
    if (!actions.some((x) => `${x.at} ${x.text}` === key)) actions.unshift({ at: a.at, text: `Server: ${a.text}`, fixed: true });
  }
  serverCommands(report, st, now, note);
  const alerted = st.alerted || {};
  const fresh = report.problems.filter((p) => p.level === 'urgent' && !(alerted[p.text] && now - alerted[p.text] < ALERT_AGAIN_MS));
  if (fresh.length) {
    try { if (await alertAdmins(fresh, { send })) for (const p of fresh) alerted[p.text] = now; } catch { /* try again next round */ }
  }
  // The AI technician (when an admin turned its terminal on) diagnoses new urgent problems in its chat.
  if (fresh.length) { try { handOver(fresh); } catch { /* not set up */ } }
  for (const k of Object.keys(alerted)) if (now - alerted[k] > 7 * 864e5) delete alerted[k];
  actions.sort((a, b) => String(b.at).localeCompare(String(a.at)));
  save({ ...st, at: new Date(now).toISOString(), problems: report.problems, actions: actions.slice(0, 50), alerted });
  return { problems: report.problems, alerted: fresh.length };
}
