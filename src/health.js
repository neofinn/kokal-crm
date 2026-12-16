// The health report: what a technician (a person, or an agent on a schedule) checks to know the CRM,
// its mail and its server are well. Read with GET /api/health and the company's health key.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { all, get, getSettings, setSettings } from './db.js';
import { config } from './config.js';
import { dailyAllowance, inSendWindow, inShift } from './mail/pacing.js';
import { currentShift, isMainAccount } from './mail/queue.js';
import { waitingKeys } from './domains/renew.js';
import { updateStatus } from './updates.js';
import { inFlight } from './mail/sender.js';
import { sendGapSec, MIN_GAP_SEC } from './mail/direct.js';
import { verifySummary } from './verify.js';
import dns from 'node:dns/promises';

// ---- can the app look up mail servers? (recipients' MX records). Probed by the technician and /api/health.
let lastDns = null;
export async function dnsProbe(domains = ['gmail.com', 'outlook.com', 'yahoo.com']) {
  if (process.env.KOKAL_NO_DNS === '1') return (lastDns = { ok: true, ms: 0, failed: [], at: new Date().toISOString() });
  const t0 = Date.now();
  const failed = [];
  await Promise.all(domains.map(async (d) => {
    try { await Promise.race([dns.resolveMx(d), new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 5000))]); } catch { failed.push(d); }
  }));
  lastDns = { ok: failed.length === 0, ms: Date.now() - t0, failed, at: new Date().toISOString() };
  return lastDns;
}

// ---- background workers: when each last finished a round
const beats = new Map();
const started = Date.now();
export function beat(label) { beats.set(label, Date.now()); }
const EXPECTED = { technician: 5 * 60e3, queue: 2e3, inbox: 120e3, sweep: 15 * 60e3, forward: 10 * 60e3, keys: 120e3, tms: 60e3, verify: 10e3, followups: 5 * 60e3, connectors: 15 * 60e3 };

// ---- the health key: made by an admin in Settings, shown once, stored as a hash
const hash = (k) => crypto.createHash('sha256').update(`kokal-health:${k}`).digest('hex');
export function makeHealthKey() {
  const key = `kh_${crypto.randomBytes(24).toString('base64url')}`;
  setSettings({ health_key_hash: hash(key), health_key_made_at: new Date().toISOString() });
  return key;
}
export function dropHealthKey() { setSettings({ health_key_hash: '', health_key_made_at: '' }); }
export function healthKeyView() {
  const s = getSettings();
  return { on: !!s.health_key_hash, made_at: s.health_key_made_at || null, last_read_at: s.health_last_read_at || null };
}
/** Does this key open this company's health report? */
export function keyMatches(key) {
  const want = getSettings().health_key_hash;
  if (!want || !key) return false;
  const a = Buffer.from(hash(String(key)));
  const b = Buffer.from(want);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

const n = (sql, ...p) => get(sql, ...p)?.n || 0;
const ago = (t) => (t ? Math.round((Date.now() - new Date(`${String(t).replace(' ', 'T')}${/Z|[+-]\d\d:?\d\d$/.test(t) ? '' : 'Z'}`)) / 60e3) : null);
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };

/** The machine: memory, disk, load, the app's own uptime, backups and updates. */
export function serverReport() {
  let disk = null;
  try {
    const st = fs.statfsSync(config.dataDir || process.env.DATA_DIR || '.');
    disk = { free_gb: +(st.bavail * st.bsize / 1e9).toFixed(1), total_gb: +(st.blocks * st.bsize / 1e9).toFixed(1) };
  } catch { /* not available */ }
  const backup = process.env.UPDATE_DIR ? readJson(path.join(process.env.UPDATE_DIR, 'backup.json')) : null;
  const watchdog = process.env.UPDATE_DIR ? readJson(path.join(process.env.UPDATE_DIR, 'watchdog.json')) : null;
  const workers = config.workers === false ? null : Object.fromEntries(Object.keys(EXPECTED).map((k) => [k, beats.has(k) ? Math.round((Date.now() - beats.get(k)) / 1000) : null]));
  return {
    time: new Date().toISOString(), node: process.version, app_uptime_min: Math.round((Date.now() - started) / 60e3),
    memory: { free_mb: Math.round(os.freemem() / 1e6), total_mb: Math.round(os.totalmem() / 1e6), app_mb: Math.round(process.memoryUsage().rss / 1e6),
      ...containerShare() },
    load: os.loadavg().map((x) => +x.toFixed(2)), cpus: os.cpus().length, disk,
    workers_seconds_since_last_round: workers,
    dns: lastDns,
    backup: backup ? { at: backup.at, age_hours: backup.at ? Math.round((Date.now() - new Date(backup.at)) / 36e5) : null, size_mb: backup.size_mb ?? null,
      // The copy on the standby server (deploy/offsite.sh): 'off' when none is set up.
      offsite: backup.offsite || 'off', offsite_host: backup.offsite_host || null,
      offsite_age_hours: backup.offsite_at ? Math.round((Date.now() - new Date(backup.offsite_at)) / 36e5) : null } : null,
    update: updateStatus(),
    // What the server's watchdog (deploy/watchdog.sh, every 5 minutes) saw and did.
    watchdog: watchdog ? { at: watchdog.at, age_min: watchdog.at ? Math.round((Date.now() - new Date(watchdog.at)) / 60e3) : null,
      checks: watchdog.checks || {}, caddy: watchdog.caddy || null, containers: Array.isArray(watchdog.containers) ? watchdog.containers : [], actions: Array.isArray(watchdog.actions) ? watchdog.actions.slice(-20) : [] } : null,
  };
}

/** This company's mail: queue, senders, replies, DNS keys and links. */
export function companyReport() {
  const s = getSettings();
  const shift = currentShift(s);
  const accs = all("SELECT * FROM mail_accounts WHERE active = 1 ORDER BY id").filter((a) => !isMainAccount(a, s));
  const domainOf = (email) => String(email).split('@')[1] || '';
  const doms = Object.fromEntries(all('SELECT domain, health, dkim_waiting, checked_at FROM sending_domains').map((d) => [d.domain, d]));
  const senders = accs.filter((a) => a.role === 'outreach').map((a) => {
    const recent = all('SELECT label FROM messages WHERE account_id = ? AND sent_at IS NOT NULL ORDER BY sent_at DESC LIMIT 50', a.id);
    const bad = recent.filter((m) => m.label === 'bounced' || m.label === 'blocked').length;
    const paused = !!(a.paused_until && ago(a.paused_until) < 0);
    const d = doms[domainOf(a.from_email)] || {};
    return {
      email: a.from_email, paused, paused_by_hand: paused && !!a.pause_manual, pause_reason: paused ? a.pause_reason : null,
      resumes_in_min: paused && !a.pause_manual ? -ago(a.paused_until) : null,
      sent_today: n("SELECT COUNT(*) n FROM messages WHERE account_id = ? AND sent_at >= date('now')", a.id),
      allowance: dailyAllowance(a), warmup: !!a.warmup_enabled,
      queued: n("SELECT COUNT(*) n FROM messages WHERE account_id = ? AND status = 'queued'", a.id),
      bounce_rate_last_50: recent.length ? +(bad / recent.length).toFixed(3) : null,
      dns_health: d.health ?? null, dkim_waiting: !!d.dkim_waiting, last_checked_min_ago: ago(d.checked_at),
      in_sending_window: inSendWindow(a),
    };
  });
  const lastSent = get('SELECT MAX(sent_at) t FROM messages WHERE sent_at IS NOT NULL')?.t;
  const lastIn = get('SELECT MAX(created_at) t FROM inbound')?.t;
  let inboxTest = null;
  try { inboxTest = JSON.parse(s.inbox_test || 'null'); } catch { /* none */ }
  const mainBox = accs.find((a) => isMainAccount(a, s)) || all('SELECT * FROM mail_accounts').find((a) => isMainAccount(a, s));
  return {
    company: s.company_name || null, primary_domain: s.primary_domain || null, dns_mode: s.dns_mode || null,
    in_sending_hours: shift.byRecipient ? null : inShift(shift, shift.tz), sending_hours: `${s.shift_start}-${s.shift_end}`, resume_after_minutes: Number(s.resume_after_minutes) || 5,
    queue: {
      queued: n("SELECT COUNT(*) n FROM messages WHERE status = 'queued'"),
      due_now: n("SELECT COUNT(*) n FROM messages WHERE status = 'queued' AND scheduled_at <= datetime('now')"),
      stuck_sending: n("SELECT COUNT(*) n FROM messages WHERE status = 'sending'"),
      waiting_for_dkim: n("SELECT COUNT(*) n FROM messages WHERE status = 'queued' AND error LIKE 'Waiting for the new DKIM record%'"),
      sent_last_24h: n("SELECT COUNT(*) n FROM messages WHERE sent_at >= datetime('now', '-1 day')"),
      failed_last_24h: n("SELECT COUNT(*) n FROM events WHERE type = 'send_failed' AND created_at >= datetime('now', '-1 day')"),
      bounced_last_24h: n("SELECT COUNT(*) n FROM messages WHERE label IN ('bounced','blocked') AND sent_at >= datetime('now', '-1 day')"),
      last_sent_min_ago: ago(lastSent),
      top_errors_24h: all(`SELECT substr(detail, 1, 120) error, COUNT(*) n FROM events WHERE type IN ('send_failed', 'account_paused')
        AND created_at >= datetime('now', '-1 day') GROUP BY 1 ORDER BY n DESC LIMIT 5`),
    },
    senders,
    sending_now: [...inFlight.values()].map((x) => ({ to_domain: x.to_domain, from: x.from, seconds: Math.round((Date.now() - x.since) / 1000) })),
    recent_errors: all(`SELECT created_at at, type, substr(detail, 1, 200) detail FROM events WHERE type IN ('send_failed', 'send_retry', 'account_paused')
      ORDER BY id DESC LIMIT 15`),
    replies: {
      received_last_24h: n("SELECT COUNT(*) n FROM inbound WHERE created_at >= datetime('now', '-1 day')"),
      last_received_min_ago: ago(lastIn),
      need_you_unhandled: n('SELECT COUNT(*) n FROM inbound WHERE needs_response = 1 AND handled_at IS NULL'),
      forwards_failing: n("SELECT COUNT(*) n FROM inbound WHERE needs_response = 1 AND forwarded_at IS NULL AND forward_tries > 0 AND created_at > datetime('now', '-1 day')"),
      inbox_test: inboxTest ? { state: inboxTest.arrived_at ? 'arrived' : 'sent', at: inboxTest.arrived_at || inboxTest.sent_at || null } : null,
      main_mailbox_needs_password: !!(mainBox && mainBox.transport !== 'direct' && !mainBox.smtp_pass),
    },
    dkim_waiting: waitingKeys().map((k) => k.domain),
    port25: {
      gap_sec: sendGapSec(s.send_gap_sec),
      // Receiving mail servers that didn't answer in the last hour, against emails that went out: many
      // timeouts mean the server's provider is dropping outgoing mail connections (too fast), not the receivers.
      timeouts_last_hour: n(`SELECT COUNT(*) n FROM events WHERE type IN ('send_failed', 'send_retry') AND detail LIKE 'Could not reach the mail server%'
        AND created_at >= datetime('now', '-1 hour')`),
      sent_last_hour: n("SELECT COUNT(*) n FROM messages WHERE sent_at >= datetime('now', '-1 hour')"),
    },
    verify: verifySummary(),
    tms: { waiting: n('SELECT COUNT(*) n FROM tms_outbox WHERE sent_at IS NULL'), failing: n("SELECT COUNT(*) n FROM tms_outbox WHERE sent_at IS NULL AND tries >= 3") },
  };
}

/**
 * The CRM's own share of the server when it runs in a container with limits (deploy/limits.sh):
 * { limit_mb, used_mb, cpus }. Read from cgroup v2; empty when there is no limit.
 */
export function containerShare(root = process.env.KOKAL_CGROUP_DIR || '/sys/fs/cgroup') {
  const read = (f) => { try { return fs.readFileSync(path.join(root, f), 'utf8').trim(); } catch { return null; } };
  const out = {};
  const max = read('memory.max');
  if (max && /^\d+$/.test(max)) {
    out.limit_mb = Math.round(Number(max) / 1048576);
    const cur = read('memory.current');
    if (cur && /^\d+$/.test(cur)) out.used_mb = Math.round(Number(cur) / 1048576);
  }
  const cpu = read('cpu.max');
  const [quota, period] = String(cpu || '').split(/\s+/);
  if (/^\d+$/.test(quota) && /^\d+$/.test(period)) out.cpus = +(Number(quota) / Number(period)).toFixed(2);
  return out;
}

/** Plain problems found in a report, worst first: { level: 'urgent' | 'warn', text }. */
/**
 * The server's own rules for email, checked before anything else: when one is broken, most other alarms
 * (nothing sent, timeouts, a slow queue) are only its consequences. Returns [{ rule, ok, text }].
 */
export function serverRules(server, co) {
  const wd = server.watchdog?.checks || {};
  const rules = [];
  const rule = (name, ok, text) => rules.push({ rule: name, ok, text });
  if (wd.port25_out) rule('port25_out', wd.port25_out !== 'blocked', wd.port25_out === 'blocked'
    ? "The server can't reach other mail servers on port 25: emails can't go out. Ask your VPS provider to open outgoing port 25."
    : 'The server reaches other mail servers on port 25.');
  if (wd.port25_out_app && wd.port25_out_app !== 'unknown') rule('port25_out_app', wd.port25_out_app !== 'blocked' || wd.port25_out === 'blocked', wd.port25_out_app === 'blocked' && wd.port25_out !== 'blocked'
    ? (wd.firewall === 'active'
      ? "The server reaches port 25 but the CRM inside Docker can't. First run: sudo systemctl restart docker. If that doesn't help: sudo ufw default allow routed && sudo ufw reload"
      : "The server reaches port 25 but the CRM inside Docker can't. On the server run: sudo systemctl restart docker")
    : 'The CRM reaches other mail servers on port 25.');
  if (wd.port25_in) rule('port25_in', wd.port25_in !== 'closed', wd.port25_in === 'closed' ? "Port 25 isn't listening: replies and bounces can't come in." : 'Port 25 is open for replies and bounces.');
  if (wd.firewall) rule('firewall', wd.firewall !== 'inactive', wd.firewall === 'inactive'
    ? 'The firewall (ufw) is off. On the server run: sudo ufw allow 22/tcp && sudo ufw allow 80/tcp && sudo ufw allow 443/tcp && sudo ufw allow 25/tcp && sudo ufw --force enable'
    : `The firewall is on${wd.fw_routed ? ` (Docker traffic: ${wd.fw_routed})` : ''}.`);
  if (co?.port25) {
    const p = co.port25;
    rule('send_gap', p.gap_sec >= MIN_GAP_SEC, `One email (or address check) every ${p.gap_sec} seconds for the whole server: at most ${Math.floor(60 / p.gap_sec * 10) / 10} a minute, under the provider's limit (Hostinger: 5).`);
    const dropping = p.timeouts_last_hour >= 5 && p.timeouts_last_hour > p.sent_last_hour;
    rule('provider_dropping', !dropping, dropping
      ? `${p.timeouts_last_hour} receiving mail servers didn't answer in the last hour, more than the ${p.sent_last_hour} emails that went out: the server's provider is probably dropping outgoing mail connections. Raise the gap between emails in Email setup → Sending pace (try ${Math.min(120, p.gap_sec * 2)} seconds).`
      : 'Receiving mail servers are answering.');
  }
  return rules;
}

/** Caddy, the front door, and every site it serves (the CRM and other Kokal apps), as the watchdog saw them. */
export function caddyProblems(server) {
  const c = server.watchdog?.caddy;
  const out = [];
  if (!c) return out;
  if (c.config === 'invalid') out.push({ level: 'urgent', text: `Caddy's settings don't load${c.error ? ` (${c.error})` : ''}. Caddy keeps running on its last good settings, but don't restart it until the site file in /etc/kokal/caddy-sites is fixed.` });
  for (const x of c.sites || []) {
    if (x.https === 'down') out.push({ level: 'urgent', text: x.app === 'down'
      ? `${x.host} is down: Caddy can't reach the app behind it.`
      : `${x.host} doesn't answer over HTTPS, though the app behind it does. Look at Caddy's log: docker compose logs --tail 100 caddy` });
    if (x.cert_days != null && x.cert_days < 7) out.push({ level: 'urgent', text: `The HTTPS certificate of ${x.host} runs out in ${x.cert_days} days. Caddy renews it when ports 80 and 443 are open and the name points at this server.` });
    else if (x.cert_days != null && x.cert_days < 14) out.push({ level: 'warn', text: `The HTTPS certificate of ${x.host} runs out in ${x.cert_days} days; Caddy should renew it soon.` });
  }
  return out;
}

export function problems(server, co) {
  const out = [];
  const add = (level, text) => out.push({ level, text });
  // Server rules first: a broken one is the cause, so the symptoms it explains aren't repeated below.
  const broken = serverRules(server, co).filter((r) => !r.ok);
  for (const r of broken) add('urgent', `Server rule: ${r.text}`);
  const sendingBlocked = broken.some((r) => ['port25_out', 'port25_out_app', 'provider_dropping'].includes(r.rule));
  if (server.disk && server.disk.free_gb < 2) add('urgent', `Only ${server.disk.free_gb} GB of disk left.`);
  else if (server.disk && server.disk.free_gb < 5) add('warn', `${server.disk.free_gb} GB of disk left.`);
  if (server.memory.free_mb < 100) add('warn', `Only ${server.memory.free_mb} MB of memory free.`);
  const m = server.memory;
  if (m.limit_mb && m.used_mb != null && m.used_mb / m.limit_mb > 0.9) {
    add(m.used_mb / m.limit_mb > 0.97 ? 'urgent' : 'warn', `The CRM uses ${m.used_mb} MB of its ${m.limit_mb} MB share. Give it more: sudo bash /opt/kokal-crm/deploy/limits.sh ${m.cpus || 1} ${Math.ceil(m.limit_mb * 1.5 / 128) * 128}m`);
  }
  for (const [k, sec] of Object.entries(server.workers_seconds_since_last_round || {})) {
    if (sendingBlocked && k === 'queue') continue;   // a slow queue is what a port 25 block looks like
    if (sec != null && EXPECTED[k] && sec * 1000 > EXPECTED[k] * 5 + 60e3) add('urgent', `The ${k} worker hasn't finished a round in ${Math.round(sec / 60)} minutes.`);
  }
  if (server.dns && !server.dns.ok) add('urgent', `The server can't look up mail servers (${server.dns.failed.join(', ')}): emails can't go out. Check the server's DNS.`);
  else if (server.dns && server.dns.ms > 3000) add('warn', `Looking up mail servers is slow (${Math.round(server.dns.ms / 1000)} s).`);
  if (!server.backup) add('warn', 'No backup record found yet.');
  else if (server.backup.age_hours > 36) add('urgent', `The last backup is ${server.backup.age_hours} hours old.`);
  const b = server.backup;
  if (b && b.offsite && b.offsite !== 'off' && (b.offsite === 'failed' || b.offsite_age_hours == null || b.offsite_age_hours > 36)) {
    add('urgent', `The backup copy on the standby server ${b.offsite_host || ''} is ${b.offsite_age_hours == null ? 'missing' : `${b.offsite_age_hours} hours old`}: the last copy failed. On the main server run: sudo bash /opt/kokal-crm/deploy/offsite.sh test`);
  }
  for (const t of caddyProblems(server)) add(t.level, t.text);
  const wd = server.watchdog;
  if (wd && wd.age_min > 20) add('warn', `The server's watchdog last ran ${wd.age_min} minutes ago.`);
  if (wd?.checks?.https === 'down') add('urgent', 'The CRM doesn\'t answer over HTTPS, even after a restart.');
  if (server.update?.state === 'failed') add('warn', `The last update failed: ${server.update.message}`);
  if (co) {
    const q = co.queue;
    for (const x of co.sending_now || []) if (x.seconds > 300) add('urgent', `An email from ${x.from} to ${x.to_domain} has been sending for ${Math.round(x.seconds / 60)} minutes.`);
    const able = co.senders.filter((x) => !x.paused && !x.dkim_waiting && x.sent_today < x.allowance && x.in_sending_window);
    if (!sendingBlocked && co.in_sending_hours && q.due_now > 0 && able.length && (q.last_sent_min_ago == null || q.last_sent_min_ago > 30)) {
      add('urgent', `${q.due_now} emails are due and senders have room, but nothing was sent for ${q.last_sent_min_ago ?? 'ever'} minutes.`);
    }
    for (const x of co.senders) {
      if (x.paused_by_hand) add('warn', `${x.email} is paused by hand.`);
      else if (x.paused) add('warn', `${x.email} is paused (${x.pause_reason}); resumes in ${x.resumes_in_min} min.`);
      if (x.bounce_rate_last_50 != null && x.bounce_rate_last_50 > 0.05) add(x.bounce_rate_last_50 > 0.08 ? 'urgent' : 'warn', `${x.email}: ${Math.round(x.bounce_rate_last_50 * 100)}% of its last emails bounced.`);
      if (x.dns_health != null && x.dns_health < 80) add('warn', `${x.email}: DNS health ${x.dns_health}/100.`);
    }
    if (co.dkim_waiting.length) add('warn', `Waiting for DKIM records in DNS: ${co.dkim_waiting.join(', ')}.`);
    if (q.sent_last_24h >= 20 && q.bounced_last_24h / q.sent_last_24h > 0.05) add('urgent', `${q.bounced_last_24h} of ${q.sent_last_24h} emails bounced in the last 24 hours.`);
    if (co.replies.forwards_failing) add('warn', `${co.replies.forwards_failing} replies that need you couldn't be forwarded.`);
    if (co.replies.main_mailbox_needs_password) add('warn', 'The main mailbox password is missing: Send reply in the Inbox can\'t send.');
    if (q.sent_last_24h >= 100 && (co.replies.last_received_min_ago == null || co.replies.last_received_min_ago > 48 * 60)) add('warn', 'Emails are going out but nothing has come into the reply inbox for 2 days.');
    if (co.tms.failing) add('warn', `${co.tms.failing} accounts couldn't be sent to Kokal TMS.`);
  }
  return out.sort((a, b) => (a.level === b.level ? 0 : a.level === 'urgent' ? -1 : 1));
}

/** mark: read with the health key, so Settings shows when the technician last looked. */
export function healthReport({ mark = false } = {}) {
  const server = serverReport();
  const company = companyReport();
  if (mark) setSettings({ health_last_read_at: new Date().toISOString() });
  const list = problems(server, company);
  return { ok: !list.some((p) => p.level === 'urgent'), problems: list, server_rules: serverRules(server, company), server, company };
}
