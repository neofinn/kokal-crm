// One-step email setup: you give the main domain (and later one mailbox password); Kokal
// picks the sending subdomains, lists every DNS record for them, fills in SMTP/IMAP from the
// mail provider, and creates one outreach mailbox per subdomain. The main domain itself
// never sends outreach: its mailbox (optional) is only used for your manual replies.
import { all, get, run, tx, getSettings, setSettings } from './db.js';
import { encrypt, decrypt } from './crypto.js';
import { createDomain, getDomain } from './domains/domains.js';
import { suggestSubdomains, normaliseDomain, isValidDomain } from './domains/plan.js';
import { SPEED_PRESETS, dailyAllowance } from './mail/pacing.js';
import { isMainAccount } from './mail/queue.js';

export const MAIL_HOSTS = {
  hostinger: {
    label: 'Hostinger Email',
    smtp_host: 'smtp.hostinger.com', smtp_port: 465, smtp_secure: 1, imap_host: 'imap.hostinger.com', imap_port: 993, imap_secure: 1,
    steps: [
      'In hPanel, open Emails and add each sending subdomain below as an email domain.',
      'On each one, create the mailbox shown, all with the same password.',
      'If your DNS is managed at Hostinger, hPanel adds the records for you. If not, add the records below where your DNS is hosted.',
    ],
  },
  google: {
    label: 'Google Workspace',
    smtp_host: 'smtp.gmail.com', smtp_port: 465, smtp_secure: 1, imap_host: 'imap.gmail.com', imap_port: 993, imap_secure: 1,
    steps: [
      'In Google Admin, add each sending subdomain as a secondary domain (or user alias domain) and verify it.',
      'Create the mailbox shown on each one and turn on 2-step verification, then make one App Password per mailbox (they can share it if you set the same one).',
      'Add the records below at your DNS host. Copy each DKIM key from Admin → Apps → Gmail → Authenticate email.',
    ],
  },
  microsoft: {
    label: 'Microsoft 365',
    smtp_host: 'smtp.office365.com', smtp_port: 587, smtp_secure: 0, imap_host: 'outlook.office365.com', imap_port: 993, imap_secure: 1,
    steps: [
      'In the Microsoft 365 admin centre, add each sending subdomain as a domain.',
      'Create the mailbox shown on each one, and turn on Authenticated SMTP for it.',
      'Add the records below at your DNS host.',
    ],
  },
};

const SPEED = 'outlook-safe';   // every new mailbox warms up slowly and stays under Outlook's limits
const MAX_SUBDOMAINS = 8;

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

/** Everything the setup page shows. */
export function overview() {
  const s = getSettings();
  const main = normaliseDomain(s.primary_domain);
  const provider = MAIL_HOSTS[s.mail_provider] ? s.mail_provider : 'hostinger';
  const accounts = all('SELECT * FROM mail_accounts ORDER BY id');
  const domains = main ? sendingDomains(main) : [];
  const rows = domains.map((d) => {
    const acc = accounts.find((a) => a.from_email.toLowerCase().endsWith(`@${d.domain}`) && !isMainAccount(a, s));
    return {
      domain: d.domain, id: d.id, health: d.health, last_check: d.last_check, stats: d.stats,
      mailbox: acc?.from_email || `${s.setup_mailbox || 'hello'}@${d.domain}`,
      account: acc ? {
        id: acc.id, active: !!acc.active, paused_until: acc.paused_until, pause_reason: acc.pause_reason, imap_error: acc.imap_error, imap_last_check: acc.imap_last_check,
        paused: !!(acc.paused_until && new Date(`${acc.paused_until.replace(' ', 'T')}Z`) > new Date()),
        allowance: dailyAllowance(acc), sent_today: get("SELECT COUNT(*) n FROM messages WHERE account_id = ? AND sent_at >= date('now')", acc.id).n,
        queued: get("SELECT COUNT(*) n FROM messages WHERE account_id = ? AND status = 'queued'", acc.id).n,
      } : null,
      records: d.records.filter((r) => !r.name.startsWith('track.')).map((r) => ({ ...r, host: hostName(r.name, main) })),
    };
  });
  const mainAcc = accounts.find((a) => a.role === 'main') || accounts.find((a) => isMainAccount(a, s));
  return {
    main_domain: main, provider, provider_label: MAIL_HOSTS[provider].label, steps: MAIL_HOSTS[provider].steps,
    sender_name: s.company_name || '',
    subdomains: rows,
    main_mailbox: mainAcc ? { id: mainAcc.id, email: mainAcc.from_email, name: mainAcc.from_name } : null,
    ready: rows.length > 0 && rows.every((r) => r.account),
  };
}

/**
 * Step 1: main domain in, sending subdomains out (with their DNS records).
 * Creates subdomains until there are `count` of them; never removes any.
 */
export function planDomains({ mainDomain, provider = 'hostinger', count = 3, senderName } = {}) {
  const main = normaliseDomain(mainDomain);
  if (!isValidDomain(main)) throw new Error('Enter your main domain, like kokallogistics.com');
  if (main.split('.').length > 3) throw new Error('Enter the main domain itself (kokallogistics.com), not a subdomain');
  if (!MAIL_HOSTS[provider]) throw new Error('Choose who hosts your email');
  const n = Math.max(1, Math.min(MAX_SUBDOMAINS, Number(count) || 3));
  setSettings({ primary_domain: main, protect_primary_domain: '1', mail_provider: provider, ...(senderName ? { company_name: senderName } : {}) });
  const existing = sendingDomains(main).map((d) => d.domain);
  const taken = all('SELECT domain FROM sending_domains').map((r) => r.domain);
  const fresh = suggestSubdomains(main, taken).map((x) => x.domain);
  tx(() => {
    for (let i = existing.length; i < n && fresh.length; i++) createDomain({ domain: fresh.shift(), provider, parent: main });
    // Keep every subdomain on the chosen provider.
    run("UPDATE sending_domains SET mail_provider = ? WHERE kind = 'subdomain' AND parent_domain = ?", provider, main);
  });
  return overview();
}

function insertAccount(values) {
  const keys = Object.keys(values);
  const r = run(`INSERT INTO mail_accounts (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`, ...keys.map((k) => values[k]));
  return Number(r.lastInsertRowid);
}

/**
 * Step 2: one password connects every outreach mailbox (one per subdomain); SMTP and IMAP
 * come from the provider. Optionally the main-domain mailbox, for manual replies only.
 * Without a password, a new mailbox reuses the password the existing ones have.
 */
export function connectMailboxes({ password = '', senderName = '', mailboxName = '', timezone = '', mainEmail = '', mainPassword = '', mainName = '' } = {}) {
  const s = getSettings();
  const main = normaliseDomain(s.primary_domain);
  if (!main) throw new Error('Enter your main domain first');
  const host = MAIL_HOSTS[s.mail_provider] || MAIL_HOSTS.hostinger;
  const local = String(mailboxName || s.setup_mailbox || 'hello').trim().toLowerCase().replace(/@.*/, '');
  if (!/^[a-z0-9][a-z0-9._-]{0,40}$/.test(local)) throw new Error('Mailbox name can use letters, numbers, dots, dashes and underscores');
  const name = String(senderName || s.company_name || '').trim();
  const accounts = all('SELECT * FROM mail_accounts ORDER BY id');
  const outreach = accounts.filter((a) => !isMainAccount(a, s));
  const known = outreach.find((a) => a.smtp_pass);
  const pass = password ? encrypt(password) : known ? encrypt(decrypt(known.smtp_pass)) : '';
  const preset = SPEED_PRESETS[SPEED];
  const created = [];
  const updated = [];
  tx(() => {
    for (const d of sendingDomains(main)) {
      const acc = outreach.find((a) => a.from_email.toLowerCase().endsWith(`@${d.domain}`));
      if (acc) {
        if (password) { run('UPDATE mail_accounts SET smtp_pass = ?, imap_pass = NULL, imap_user = NULL WHERE id = ?', pass, acc.id); updated.push(acc.from_email); }
        if (name) run('UPDATE mail_accounts SET from_name = ? WHERE id = ?', name, acc.id);
        continue;
      }
      if (!pass) throw new Error('Enter the mailbox password');
      const email = `${local}@${d.domain}`;
      insertAccount({
        name: email, role: 'outreach', from_name: name || null, from_email: email,
        smtp_host: host.smtp_host, smtp_port: host.smtp_port, smtp_secure: host.smtp_secure, smtp_user: email, smtp_pass: pass,
        imap_host: host.imap_host, imap_port: host.imap_port, imap_secure: host.imap_secure, imap_mailbox: 'INBOX',
        min_delay_sec: preset.min_delay_sec, max_delay_sec: preset.max_delay_sec, per_minute: preset.per_minute, daily_limit: preset.daily_limit,
        warmup_enabled: preset.warmup_enabled, warmup_start: preset.warmup_start, warmup_increment: preset.warmup_increment,
        provider_caps: JSON.stringify(preset.provider_caps), window_start: preset.window_start, window_end: preset.window_end,
        send_days: preset.send_days, speed_preset: SPEED, ...(timezone ? { timezone } : {}),
      });
      created.push(email);
    }
    if (mainEmail) {
      const email = String(mainEmail).trim().toLowerCase();
      if (!email.endsWith(`@${main}`)) throw new Error(`Your main mailbox must be on ${main}, like you@${main}`);
      const existing = accounts.find((a) => a.from_email.toLowerCase() === email);
      if (existing) {
        run("UPDATE mail_accounts SET role = 'main', from_name = COALESCE(?, from_name) WHERE id = ?", mainName || name || null, existing.id);
        if (mainPassword) run('UPDATE mail_accounts SET smtp_pass = ? WHERE id = ?', encrypt(mainPassword), existing.id);
      } else {
        if (!mainPassword) throw new Error('Enter the password of your main mailbox');
        // Sends replies only: no IMAP (Kokal doesn't read your main inbox), no outreach pacing needed.
        insertAccount({
          name: `${email} (main)`, role: 'main', from_name: mainName || name || null, from_email: email,
          smtp_host: host.smtp_host, smtp_port: host.smtp_port, smtp_secure: host.smtp_secure, smtp_user: email, smtp_pass: encrypt(mainPassword),
          imap_host: null, ...(timezone ? { timezone } : {}),
        });
        created.push(email);
      }
    }
    setSettings({ ...(name ? { company_name: name } : {}) });
    if (local !== (s.setup_mailbox || 'hello')) setSettings({ setup_mailbox: local });
  });
  return { created, updated, ...overview() };
}

/** All DNS records as text, ready to paste into a ticket or a DNS import box. */
export function dnsText(ov = overview()) {
  const lines = [`; DNS records for Kokal sending subdomains of ${ov.main_domain}`, '; Type  Host  Value', ''];
  for (const sd of ov.subdomains) {
    lines.push(`; ${sd.domain} (mailbox ${sd.mailbox})`);
    for (const r of sd.records) lines.push(`${r.type}\t${r.host}\t${r.priority != null ? `${r.priority} ` : ''}${r.value}`);
    lines.push('');
  }
  return lines.join('\n');
}
