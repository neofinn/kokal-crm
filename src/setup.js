// One-step email setup. You give the main domain; Kokal does the rest:
//  - picks sending subdomains (go.acme.com, …) and creates one sender on each,
//  - sends straight from this server (its own mail server, no mailboxes or passwords),
//  - puts the same Reply-To on every email (replies@reply.acme.com) and receives those
//    replies and all bounces itself, so there is one inbox for everything,
//  - lists every DNS record. Your main domain, its Outlook / Microsoft 365 mail and its
//    DNS records stay exactly as they are: Kokal only adds records for new subdomains.
import crypto from 'node:crypto';
import { all, get, run, tx, getSettings, setSettings } from './db.js';
import { encrypt, decrypt } from './crypto.js';
import { createDomain, getDomain, checkDomain, detectServerIp, ipBlocklists, reverseName } from './domains/domains.js';
import { suggestSubdomains, normaliseDomain, isValidDomain } from './domains/plan.js';
import { SPEED_PRESETS, dailyAllowance, speedWarnings } from './mail/pacing.js';
import { isMainAccount, resumeAfterMinutes } from './mail/queue.js';
import { inboxAccount } from './mail/receive.js';
import { createDirectTransport, MIN_GAP_SEC, sendGapSec } from './mail/direct.js';
import { config } from './config.js';
import { forwardAddress } from './mail/receive.js';
import { currentWorkspace } from './db.js';
import { companyZones, delegationRecords, dnsMode, dnsAvailable, nameServer, checkDelegation, selfCheck } from './dns/zones.js';

/** SMTP for your main mailbox, used only if you want to answer replies from inside Kokal. */
export const MAIL_HOSTS = {
  microsoft: { label: 'Microsoft 365 / Outlook', smtp_host: 'smtp.office365.com', smtp_port: 587, smtp_secure: 0 },
  google: { label: 'Google Workspace', smtp_host: 'smtp.gmail.com', smtp_port: 465, smtp_secure: 1 },
  hostinger: { label: 'Hostinger Email', smtp_host: 'smtp.hostinger.com', smtp_port: 465, smtp_secure: 1 },
};

const SPEED = 'outlook-safe';   // every new sender warms up slowly and stays under Outlook's limits
export const MAX_SUBDOMAINS = 20;
const IPV4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** The name a DNS editor asks for: relative to the main domain (go, _dmarc.go, …). */
export function hostName(name, main) {
  const n = String(name).toLowerCase();
  if (n === main) return '@';
  return n.endsWith(`.${main}`) ? n.slice(0, -(main.length + 1)) : n;
}

function sendingDomains(main) {
  return all("SELECT id FROM sending_domains WHERE kind = 'subdomain' AND (parent_domain = ? OR domain LIKE ?) ORDER BY id", main, `%.${main}`)
    .map((r) => getDomain(r.id));
}
const replyDomainRow = () => {
  const r = get("SELECT id FROM sending_domains WHERE kind = 'reply' ORDER BY id LIMIT 1");
  return r ? getDomain(r.id) : null;
};
const isPaused = (acc) => !!(acc.paused_until && new Date(`${acc.paused_until.replace(' ', 'T')}Z`) > new Date());
const json = (v, d) => { try { return v ? JSON.parse(v) : d; } catch { return d; } };

/** One sender's warm-up: on or off, today's allowance, its full daily limit and the days until it gets there. */
export function warmupView(acc) {
  const on = !!Number(acc.warmup_enabled);
  const today = dailyAllowance(acc);
  const full = Number(acc.daily_limit) || 0;
  return { on, today, full, days_left: on && full > today ? Math.ceil((full - today) / (Number(acc.warmup_increment) || 1)) : 0 };
}

/** Warm one sender up again from the start (low, then a few more each day), or let it send its full daily limit. */
export function setWarmup(id, on) {
  const acc = get('SELECT * FROM mail_accounts WHERE id = ?', id);
  if (!acc) { const e = new Error('No such sender'); e.status = 404; throw e; }
  if (on) run('UPDATE mail_accounts SET warmup_enabled = 1, warmup_started_at = NULL WHERE id = ?', id);
  else run('UPDATE mail_accounts SET warmup_enabled = 0 WHERE id = ?', id);
  return warmupView(get('SELECT * FROM mail_accounts WHERE id = ?', id));
}

/** Everything the setup page shows. */
export function overview() {
  const s = getSettings();
  const main = normaliseDomain(s.primary_domain);
  const accounts = all('SELECT * FROM mail_accounts ORDER BY id');
  const domains = main ? sendingDomains(main) : [];
  const rel = (r) => ({ ...r, host: r.type === 'PTR' ? r.name : hostName(r.name, main) });
  const rows = domains.map((d) => {
    const acc = accounts.find((a) => a.role === 'outreach' && a.from_email.toLowerCase().endsWith(`@${d.domain}`));
    return {
      domain: d.domain, id: d.id, health: d.health, last_check: d.last_check, stats: d.stats, dkim_waiting: !!d.dkim_waiting,
      mailbox: acc?.from_email || `${s.setup_mailbox || 'hello'}@${d.domain}`,
      account: acc ? {
        id: acc.id, active: !!acc.active, paused_until: acc.paused_until, pause_reason: acc.pause_reason, paused: isPaused(acc), pause_manual: !!acc.pause_manual,
        warmup: warmupView(acc),
        allowance: dailyAllowance(acc), sent_today: get("SELECT COUNT(*) n FROM messages WHERE account_id = ? AND sent_at >= date('now')", acc.id).n,
        queued: get("SELECT COUNT(*) n FROM messages WHERE account_id = ? AND status = 'queued'", acc.id).n,
      } : null,
      records: d.records.filter((r) => !r.name.startsWith('track.')).map(rel),
    };
  });
  const reply = replyDomainRow();
  // With Kokal's DNS, everything under the sending subdomains and the reply domain is served by
  // Kokal: at your DNS host you add only the mail server's own records and one NS record per zone.
  const mode = dnsMode(s);
  const zones = mode === 'kokal' ? companyZones(s).map((z) => z.zone) : [];
  const inZone = (name) => zones.some((z) => name === z || name.endsWith(`.${z}`));
  const dnsCheck = json(s.dns_check, null);
  const replyRecs = reply ? reply.records.map(rel) : [];
  const serverRecs = mode === 'kokal' ? [...replyRecs.filter((r) => !inZone(r.name)), ...delegationRecords(s).map(rel)] : replyRecs;
  const serverCheck = reply?.last_check ? { ...reply.last_check, checks: [...(reply.last_check.checks || []), ...(mode === 'kokal' ? dnsCheck?.checks || [] : [])] } : dnsCheck && mode === 'kokal' ? dnsCheck : null;
  for (const r of rows) r.served = inZone(r.domain);
  const mainAcc = accounts.find((a) => a.role === 'main') || accounts.find((a) => isMainAccount(a, s) && a.role !== 'inbox');
  const check = json(s.server_check, null);
  const ws = currentWorkspace();
  return {
    main_domain: main || ws?.domain || '',
    locked_domain: ws?.domain || null,      // a company can only set up the domain it signed up with
    sender_name: s.company_name || '',
    mailbox_name: s.setup_mailbox || 'hello',
    server: {
      ip: s.server_ip || '', mail_host: s.mail_host || '', reply_domain: s.reply_domain || '', reply_to: s.reply_to_address || '',
      forward_to: s.forward_replies_to || '',
      forward_effective: forwardAddress(s),   // blank forward_to: the main mailbox
      shared: !!(config.multiCompany && s.mail_host && main && !s.mail_host.endsWith(`.${main}`)),   // a Kokal server several companies use
      ip_fixed: !!config.serverIp,
      inbound_port: process.env.INBOUND_SMTP_PORT ? Number(process.env.INBOUND_SMTP_PORT) : null,
      records: serverRecs,
      served: mode === 'kokal' ? replyRecs.filter((r) => inZone(r.name)) : [],
      last_check: serverCheck,
      check,
    },
    subdomains: rows,
    dns: { available: dnsAvailable(), mode, ns: nameServer(s), zones, self: dnsCheck?.self || null, checked_at: dnsCheck?.checked_at || null },
    main_mailbox: mainAcc ? { id: mainAcc.id, email: mainAcc.from_email, name: mainAcc.from_name, needs_password: mainAcc.transport === 'smtp' && !mainAcc.smtp_pass } : null,
    max_subdomains: MAX_SUBDOMAINS,
    pace: paceView(),
    inbox_test: inboxTestView(),
    ready: rows.length > 0 && rows.every((r) => r.account) && !!s.server_ip,
  };
}

function insertAccount(values) {
  const keys = Object.keys(values);
  const r = run(`INSERT INTO mail_accounts (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`, ...keys.map((k) => values[k]));
  return Number(r.lastInsertRowid);
}

/**
 * The whole setup: main domain in; subdomains, senders, reply inbox and DNS records out.
 * Safe to run again: it adds subdomains up to `count`, never removes any, and updates the rest.
 */
export async function setupDomain({ mainDomain, count = 3, senderName, mailboxName, serverIp, forwardTo, timezone } = {}) {
  const s = getSettings();
  const ws = currentWorkspace();
  const main = normaliseDomain(mainDomain || s.primary_domain || ws?.domain);
  if (!isValidDomain(main)) throw new Error('Enter your main domain, like yourcompany.com');
  if (ws && main !== ws.domain) throw new Error(`You signed up with ${ws.domain}, so Kokal sends for ${ws.domain} only`);
  if (main.split('.').length > 3) throw new Error('Enter the main domain itself (yourcompany.com), not a subdomain');
  const local = String(mailboxName || s.setup_mailbox || 'hello').trim().toLowerCase().replace(/@.*/, '');
  if (!/^[a-z0-9][a-z0-9._-]{0,40}$/.test(local)) throw new Error('The sender name before @ can use letters, numbers, dots, dashes and underscores');
  let ip = config.serverIp || String(serverIp ?? '').trim() || s.server_ip || (await detectServerIp()) || '';
  if (ip && !IPV4.test(ip)) throw new Error('The server IP should look like 72.61.10.20');
  const fwd = forwardTo === undefined ? s.forward_replies_to : String(forwardTo || '').trim().toLowerCase();
  if (fwd && !EMAIL.test(fwd)) throw new Error('Enter the address to forward replies to, like you@' + main);
  const name = String(senderName ?? s.company_name ?? '').trim();
  const n = Math.max(1, Math.min(MAX_SUBDOMAINS, Number(count) || 3));
  const replyDomain = `reply.${main}`;

  setSettings({
    primary_domain: main, protect_primary_domain: '1', mail_provider: 'kokal', setup_mailbox: local,
    server_ip: ip, mail_host: config.mailHost || `mail.${main}`, reply_domain: replyDomain, reply_to_address: `replies@${replyDomain}`,
    forward_replies_to: fwd || '', ...(name ? { company_name: name } : {}),
  });
  const preset = SPEED_PRESETS[SPEED];
  const created = [];
  tx(() => {
    const taken = all('SELECT domain FROM sending_domains').map((r) => r.domain);
    // reply. is Kokal's inbox, mail. its server name: never send outreach from them.
    const fresh = suggestSubdomains(main, [...taken, replyDomain, `mail.${main}`, config.mailHost].filter(Boolean)).map((x) => x.domain);
    // A new subdomain waits for its DKIM record before it sends (checkWaitingKeys lets it go).
    for (let i = sendingDomains(main).length; i < n && fresh.length; i++) {
      const d = createDomain({ domain: fresh.shift(), provider: 'kokal', parent: main });
      run('UPDATE sending_domains SET dkim_waiting = 1 WHERE id = ?', d.id);
    }
    run("UPDATE sending_domains SET mail_provider = 'kokal' WHERE kind = 'subdomain' AND parent_domain = ?", main);
    if (!get('SELECT 1 FROM sending_domains WHERE domain = ?', replyDomain)) {
      const d = createDomain({ domain: replyDomain, provider: 'kokal', parent: main });
      run("UPDATE sending_domains SET kind = 'reply' WHERE id = ?", d.id);
    }
    const accounts = all('SELECT * FROM mail_accounts');
    for (const d of sendingDomains(main)) {
      const acc = accounts.find((a) => a.role === 'outreach' && a.from_email.toLowerCase().endsWith(`@${d.domain}`));
      if (acc) {
        run("UPDATE mail_accounts SET transport = 'direct', smtp_host = 'kokal', smtp_port = 25, smtp_secure = 0, smtp_user = NULL, smtp_pass = NULL, imap_host = NULL, reply_to = NULL, from_name = COALESCE(?, from_name) WHERE id = ?", name || null, acc.id);
        continue;
      }
      const email = `${local}@${d.domain}`;
      insertAccount({
        name: email, role: 'outreach', transport: 'direct', from_name: name || null, from_email: email,
        smtp_host: 'kokal', smtp_port: 25, smtp_secure: 0, imap_host: null,
        min_delay_sec: preset.min_delay_sec, max_delay_sec: preset.max_delay_sec, per_minute: preset.per_minute, daily_limit: preset.daily_limit,
        warmup_enabled: preset.warmup_enabled, warmup_start: preset.warmup_start, warmup_increment: preset.warmup_increment,
        provider_caps: JSON.stringify(preset.provider_caps), window_start: preset.window_start, window_end: preset.window_end,
        send_days: preset.send_days, speed_preset: SPEED, ...(timezone ? { timezone } : {}),
      });
      created.push(email);
    }
  });
  inboxAccount();   // the one reply inbox
  return { created, ...overview() };
}

/**
 * Optional: your own mailbox on the main domain (e.g. Outlook), so you can answer a reply from
 * inside Kokal. Never used for outreach, never read. Without it, "Reply in Outlook" works the same.
 */
export function connectMainMailbox({ email, password, name, provider = 'microsoft', timezone } = {}) {
  const s = getSettings();
  const main = normaliseDomain(s.primary_domain);
  if (!main) throw new Error('Enter your main domain first');
  const addr = String(email || '').trim().toLowerCase();
  if (!addr.endsWith(`@${main}`)) throw new Error(`Your main mailbox must be on ${main}, like you@${main}`);
  const host = MAIL_HOSTS[provider] || MAIL_HOSTS.microsoft;
  const existing = get('SELECT * FROM mail_accounts WHERE lower(from_email) = ?', addr);
  if (existing) {
    run("UPDATE mail_accounts SET role = 'main', transport = 'smtp', from_name = COALESCE(?, from_name), smtp_host = ?, smtp_port = ?, smtp_secure = ?, smtp_user = ? WHERE id = ?",
      name || s.company_name || null, host.smtp_host, host.smtp_port, host.smtp_secure, addr, existing.id);
    if (password) run('UPDATE mail_accounts SET smtp_pass = ? WHERE id = ?', encrypt(password), existing.id);
    return existing.id;
  }
  if (!password) throw new Error('Enter the password of your main mailbox');
  return insertAccount({
    name: `${addr} (main)`, role: 'main', transport: 'smtp', from_name: name || s.company_name || null, from_email: addr,
    smtp_host: host.smtp_host, smtp_port: host.smtp_port, smtp_secure: host.smtp_secure, smtp_user: addr, smtp_pass: encrypt(password),
    imap_host: null, ...(timezone ? { timezone } : {}),
  });
}

/** Check everything: DNS of every subdomain and the reply domain, reverse DNS, IP blocklists, port 25. */
export async function checkServer({ port25 = true } = {}) {
  const s = getSettings();
  const main = normaliseDomain(s.primary_domain);
  const reply = replyDomainRow();
  await Promise.all([...(main ? sendingDomains(main) : []), ...(reply ? [reply] : [])].map((d) => checkDomain(d.id).catch(() => null)));
  const out = { checked_at: new Date().toISOString(), ip: s.server_ip || null };
  if (s.server_ip) {
    const [ptr, listed] = await Promise.all([reverseName(s.server_ip), ipBlocklists(s.server_ip)]);
    out.ptr = { found: ptr, ok: ptr.includes(String(s.mail_host).toLowerCase()) };
    out.blocklists = listed;
  }
  if (port25) {
    try { await createDirectTransport({ heloName: s.mail_host || undefined }).verify(); out.port25 = 'ok'; } catch (e) { out.port25 = e.code === 'ETIMEDOUT' || /timeout|ECONNREFUSED/i.test(e.message) ? 'blocked' : (e.response || e.message); }
  }
  out.inbound = process.env.INBOUND_SMTP_PORT ? 'listening' : 'off';
  if (dnsMode(s) === 'kokal') {
    const [checks, self] = await Promise.all([checkDelegation(s), selfCheck(s)]);
    setSettings({ dns_check: JSON.stringify({ checked_at: out.checked_at, checks, self }) });
  }
  setSettings({ server_check: JSON.stringify(out) });
  return overview();
}

/** Send one test email from a sending subdomain, the way outreach goes out. */
export async function sendTest({ to, accountId } = {}) {
  const addr = String(to || '').trim();
  if (!EMAIL.test(addr)) throw new Error('Enter the address to send the test to');
  const s = getSettings();
  const acc = accountId ? get("SELECT * FROM mail_accounts WHERE id = ? AND role = 'outreach'", accountId)
    : get("SELECT * FROM mail_accounts WHERE role = 'outreach' AND active = 1 AND transport = 'direct' ORDER BY id LIMIT 1");
  if (!acc) throw new Error('Set up your sending subdomains first');
  const domain = acc.from_email.split('@')[1];
  const d = get('SELECT * FROM sending_domains WHERE domain = ?', domain);
  const dkim = d?.dkim_private ? { domainName: domain, keySelector: d.dkim_selector, privateKey: decrypt(d.dkim_private) } : undefined;
  const t = createDirectTransport({ heloName: s.mail_host || undefined, dkim });
  const info = await t.sendMail({
    from: { name: acc.from_name || s.company_name || '', address: acc.from_email },
    to: addr,
    replyTo: s.reply_to_address || undefined,
    subject: `Kokal test from ${domain}`,
    text: `This is a test from Kokal, sent directly by your Kokal server from ${acc.from_email}.\n\nReply to it: the reply goes to ${s.reply_to_address || 'your reply inbox'} and shows up in Kokal's Inbox${s.forward_replies_to ? ` and is forwarded to ${s.forward_replies_to}` : ''}.\n\nIf it landed in junk, open Email setup and fix anything not marked OK, then give the new subdomains a few weeks of slow sending.`,
    envelope: s.reply_domain ? { from: `bounce@${s.reply_domain}`, to: [addr] } : undefined,
  });
  return { from: acc.from_email, to: addr, response: info.response, mx: info.mx };
}

// ---- Sending pace: one setting for every sending subdomain (Settings, Mailboxes edits them one by one).
export const PACE_PRESETS = ['new-domain', 'outlook-safe', 'balanced'];
const PACE_FIELDS = ['min_delay_sec', 'max_delay_sec', 'per_minute', 'daily_limit', 'warmup_enabled', 'warmup_start', 'warmup_increment', 'provider_caps'];

/** The pace of the sending subdomains, as the first of them has it, and what it allows today in all. */
export function paceView() {
  const accs = all("SELECT * FROM mail_accounts WHERE role = 'outreach' AND transport = 'direct' ORDER BY id");
  if (!accs.length) return null;
  const a = accs[0];
  const same = accs.every((x) => PACE_FIELDS.every((k) => String(x[k] ?? '') === String(a[k] ?? '')));
  return {
    preset: same && PACE_PRESETS.includes(a.speed_preset) ? a.speed_preset : 'custom', mixed: !same,
    daily_limit: a.daily_limit, min_delay_sec: a.min_delay_sec, max_delay_sec: a.max_delay_sec, warmup_enabled: !!a.warmup_enabled,
    senders: accs.length, today: accs.filter((x) => x.active).reduce((n, x) => n + dailyAllowance(x), 0),
    full: accs.filter((x) => x.active).reduce((n, x) => n + (Number(x.daily_limit) || 0), 0),
    warnings: speedWarnings(a), resume_after_minutes: resumeAfterMinutes(), resume_choices: RESUME_CHOICES,
    send_gap_sec: sendGapSec(getSettings().send_gap_sec), min_gap_sec: MIN_GAP_SEC,
    presets: Object.fromEntries(PACE_PRESETS.map((k) => [k, { label: SPEED_PRESETS[k].label, daily_limit: SPEED_PRESETS[k].daily_limit, min_delay_sec: SPEED_PRESETS[k].min_delay_sec, max_delay_sec: SPEED_PRESETS[k].max_delay_sec }])),
  };
}

/**
 * Set the pace of every sending subdomain: a preset, or your own numbers on top of one. Sending hours and
 * days stay as they are (they are the company's office hours). Warm-up keeps its start date.
 */
export const RESUME_CHOICES = [5, 15, 60, 360, 1440];

export function setPace({ preset = 'outlook-safe', daily_limit, min_delay_sec, max_delay_sec, warmup_enabled, resume_after_minutes, send_gap_sec } = {}) {
  if (send_gap_sec !== undefined && send_gap_sec !== '') {
    const g = Math.round(Number(send_gap_sec));
    if (!Number.isFinite(g) || g > 3600) throw new Error('The gap between emails must be a number of seconds, at most 3600');
    if (g < MIN_GAP_SEC) throw new Error(`The gap between emails can't be under ${MIN_GAP_SEC} seconds: your server's provider limits outgoing email`);
    setSettings({ send_gap_sec: String(g) });
  }
  if (resume_after_minutes !== undefined) {
    const r = Math.round(Number(resume_after_minutes));
    if (!RESUME_CHOICES.includes(r)) throw new Error(`Resume after must be one of ${RESUME_CHOICES.join(', ')} minutes`);
    setSettings({ resume_after_minutes: String(r) });
  }
  const base = SPEED_PRESETS[PACE_PRESETS.includes(preset) ? preset : 'outlook-safe'];
  const custom = preset === 'custom';
  const v = {
    min_delay_sec: base.min_delay_sec, max_delay_sec: base.max_delay_sec, per_minute: base.per_minute, daily_limit: base.daily_limit,
    warmup_enabled: base.warmup_enabled, warmup_start: base.warmup_start, warmup_increment: base.warmup_increment,
    provider_caps: JSON.stringify(base.provider_caps), speed_preset: custom ? 'custom' : preset,
  };
  const num = (x, lo, hi, name) => {
    const n = Math.round(Number(x));
    if (!Number.isFinite(n) || n < lo || n > hi) throw new Error(`${name} must be between ${lo} and ${hi}`);
    return n;
  };
  if (custom) {
    if (daily_limit !== undefined) v.daily_limit = num(daily_limit, 1, 500, 'Emails a day per subdomain');
    if (min_delay_sec !== undefined) v.min_delay_sec = num(min_delay_sec, 10, 3600, 'Shortest gap');
    if (max_delay_sec !== undefined) v.max_delay_sec = num(max_delay_sec, 10, 7200, 'Longest gap');
    if (v.max_delay_sec < v.min_delay_sec) throw new Error('The longest gap must be at least the shortest gap');
    if (warmup_enabled !== undefined) v.warmup_enabled = warmup_enabled ? 1 : 0;
    v.per_minute = Math.max(1, Math.floor(60 / v.min_delay_sec));
  }
  const keys = Object.keys(v);
  const ids = all("SELECT id FROM mail_accounts WHERE role = 'outreach' AND transport = 'direct'").map((r) => r.id);
  tx(() => { for (const id of ids) run(`UPDATE mail_accounts SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`, ...keys.map((k) => v[k]), id); });
  return paceView();
}

// ---- Reply inbox test: an email from this server to the reply address, through DNS and port 25 like any reply,
// then a test forward to the mailbox replies are forwarded to. receive.js spots it by its header.
export async function testInbox() {
  const s = getSettings();
  if (!s.reply_domain) throw new Error('Set up your domain first');
  const token = crypto.randomBytes(8).toString('hex');
  const state = { token, sent_at: new Date().toISOString(), state: 'sent', to: s.reply_to_address || `replies@${s.reply_domain}` };
  setSettings({ inbox_test: JSON.stringify(state) });
  const d = get('SELECT * FROM sending_domains WHERE domain = ? AND dkim_private IS NOT NULL', s.reply_domain);
  const dkim = d ? { domainName: d.domain, keySelector: d.dkim_selector, privateKey: decrypt(d.dkim_private) } : undefined;
  try {
    await createDirectTransport({ heloName: s.mail_host || undefined, dkim }).sendMail({
      from: { name: 'Kokal inbox test', address: `inbox-test@${s.reply_domain}` }, to: state.to,
      subject: `Kokal inbox test ${token}`, text: 'A test of the reply inbox. Kokal files it away by itself.',
      headers: { 'X-Kokal-Inbox-Test': token }, envelope: { from: `bounce@${s.reply_domain}`, to: [state.to] },
    });
  } catch (e) {
    setSettings({ inbox_test: JSON.stringify({ ...state, state: 'failed', error: `Couldn't deliver to ${state.to}: ${e.response || e.message}` }) });
  }
  return inboxTestView();
}
export const inboxTestView = () => json(getSettings().inbox_test, null);

/** All DNS records as text, ready to paste into a ticket or a DNS import box. */
export function dnsText(ov = overview()) {
  const lines = [`; DNS records for Kokal on ${ov.main_domain}`, `; Add these. Do not change your existing records for ${ov.main_domain} (your existing email keeps working).`, '; Type  Host  Value', ''];
  if (ov.server.records.length) {
    lines.push(ov.dns?.mode === 'kokal' ? `; Kokal mail server, and the NS records that hand your subdomains to Kokal's DNS (add once)` : `; Kokal mail server and reply inbox (${ov.server.reply_to})`);
    for (const r of ov.server.records) lines.push(r.type === 'PTR' ? `; PTR ${r.name} → ${r.value}  (set in your VPS panel: Reverse DNS)` : `${r.type}\t${r.host}\t${r.priority != null ? `${r.priority} ` : ''}${r.value}`);
    lines.push('');
  }
  for (const sd of ov.subdomains) {
    if (sd.served) { lines.push(`; ${sd.domain} (sends as ${sd.mailbox}): served by Kokal's DNS, nothing to add`, ''); continue; }
    lines.push(`; ${sd.domain} (sends as ${sd.mailbox})`);
    for (const r of sd.records) lines.push(`${r.type}\t${r.host}\t${r.priority != null ? `${r.priority} ` : ''}${r.value}`);
    lines.push('');
  }
  return lines.join('\n');
}
