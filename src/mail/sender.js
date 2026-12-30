import nodemailer from 'nodemailer';
import { all, get, run, logEvent, getSettings, setSettings, sqlTime, wsKey, inWorkspace, currentWorkspace } from '../db.js';
import { decrypt } from '../crypto.js';
import { renderEmail } from './render.js';
import { htmlToText } from '../util.js';
import { applyLabel, markContactStatus } from './lifecycle.js';
import { throttleSignal } from './pacing.js';
import { isMainAccount, defaultAccount, pauseAccount } from './queue.js';
import { createDirectTransport } from './direct.js';
import { smtpProviderTransport } from './connectors.js';
import { accessToken } from './oauth.js';

const transports = new Map();
/** Waits between tries when no receiving server answers: 5 tries over about 21 hours. */
export const UNREACHABLE_RETRY_MIN = [30, 120, 360, 720];

/** DKIM key Kokal generated for this sender's domain (custom SMTP only; Google/Microsoft sign themselves). */
function dkimFor(account) {
  const domain = String(account.from_email).split('@')[1]?.toLowerCase();
  const d = domain && get("SELECT * FROM sending_domains WHERE domain = ? AND mail_provider IN ('custom', 'kokal') AND dkim_private IS NOT NULL", domain);
  if (d?.dkim_waiting) throw Object.assign(new Error(`Waiting for the new DKIM record of ${d.domain} in DNS. Emails go out once it is there.`), { code: 'KOKAL_KEY' });
  return d ? { domainName: d.domain, keySelector: d.dkim_selector, privateKey: decrypt(d.dkim_private) } : undefined;
}

export function transportFor(account) {
  if (account.transport === 'smtpprovider') return smtpProviderTransport(account);   // HTTPS API, signs itself
  const dkim = dkimFor(account);
  if (account.transport === 'direct') {
    const helo = getSettings().mail_host || undefined;
    const key = `direct:${helo}:${dkim?.domainName || ''}:${dkim?.keySelector || ''}`;
    const cached = transports.get(`${wsKey()}:${account.id}`);
    if (cached && cached.key === key) return cached.transport;
    const transport = createDirectTransport({ heloName: helo, dkim });
    transports.set(`${wsKey()}:${account.id}`, { key, transport });
    return transport;
  }
  if (account.transport === 'oauth') return oauthTransport(account);
  const key = `${account.id}:${account.smtp_host}:${account.smtp_port}:${account.smtp_user}:${account.smtp_pass}:${account.smtp_secure}:${dkim?.keySelector || ''}`;
  const cached = transports.get(`${wsKey()}:${account.id}`);
  if (cached && cached.key === key) return cached.transport;
  if (cached) cached.transport.close();
  const transport = nodemailer.createTransport({
    host: account.smtp_host,
    port: Number(account.smtp_port),
    secure: !!account.smtp_secure, // true for 465, false for 587/25 (STARTTLS upgraded automatically)
    auth: account.smtp_user ? { user: account.smtp_user, pass: decrypt(account.smtp_pass) } : undefined,
    pool: true,
    maxConnections: 1,
    dkim,
    connectionTimeout: 20000,
    greetingTimeout: 15000,
    socketTimeout: 30000,
    tls: process.env.SMTP_ALLOW_SELF_SIGNED === '1' ? { rejectUnauthorized: false } : undefined,
  });
  transports.set(`${wsKey()}:${account.id}`, { key, transport });
  return transport;
}

/** Gmail or Outlook after "Sign in with ...": SMTP with a short-lived token (XOAUTH2), renewed when it runs out. */
function oauthTransport(account) {
  const key = `oauth:${account.id}:${account.smtp_host}:${account.smtp_user}`;
  const cached = transports.get(`${wsKey()}:${account.id}`);
  if (cached && cached.key === key) return cached.transport;
  if (cached) cached.transport.close();
  const transport = nodemailer.createTransport({
    host: account.smtp_host, port: Number(account.smtp_port), secure: !!account.smtp_secure,
    auth: { type: 'OAuth2', user: account.smtp_user || account.from_email },
    pool: true, maxConnections: 1, connectionTimeout: 20000, greetingTimeout: 15000, socketTimeout: 30000,
  });
  const ws = currentWorkspace();
  transport.set('oauth2_provision_cb', (user, renew, cb) => {
    const job = () => accessToken(account, !!renew);
    (ws ? inWorkspace(ws, job) : job()).then((t) => cb(null, t), (e) => cb(e));
  });
  transports.set(`${wsKey()}:${account.id}`, { key, transport });
  return transport;
}

export async function verifyAccount(account) {
  await transportFor(account).verify();
  return true;
}

export function isSuppressed(email) {
  return !!get('SELECT 1 FROM suppressions WHERE email = ?', email);
}

export function stripPixel(html) {
  return String(html || '').replace(/<img[^>]*\/t\/o\/[^>]*>/g, '');
}

function fromDomain(account) {
  return String(account.from_email).split('@')[1] || 'kokal.local';
}

/** Emails being handed over right now (for the health report): id → { to_domain, from, since }. */
export const inFlight = new Map();

/** Send one queued message row. Returns the final status. */
export async function sendQueued(msg) {
  const contact = msg.contact_id ? get('SELECT * FROM contacts WHERE id = ?', msg.contact_id) : null;
  let account = get('SELECT * FROM mail_accounts WHERE id = ?', msg.account_id);
  if (!account) return fail(msg, 'No sending account configured', true);
  if (isMainAccount(account)) {
    // Never from the main domain: hand it to a sending subdomain, or don't send at all.
    const alt = defaultAccount();
    if (!alt) {
      run("UPDATE messages SET status='cancelled', label='cancelled', error='Main-domain mailboxes never send outreach; add a sending subdomain' WHERE id = ?", msg.id);
      return 'cancelled';
    }
    run('UPDATE messages SET account_id = ? WHERE id = ?', alt.id, msg.id);
    account = alt;
  }
  if (isSuppressed(msg.to_email)) {
    run("UPDATE messages SET status='cancelled', label='unsubscribed', error='Recipient is on the suppression list' WHERE id = ?", msg.id);
    return 'cancelled';
  }
  const company = contact?.company_id ? get('SELECT * FROM companies WHERE id = ?', contact.company_id) : null;
  if (company && (company.stage === 'active' || company.account_manager_id)) {
    run("UPDATE messages SET status='cancelled', label='cancelled', error='Cancelled: active account, handled by its account manager outside Kokal' WHERE id = ?", msg.id);
    return 'cancelled';
  }
  const template = msg.template_id ? get('SELECT * FROM templates WHERE id = ?', msg.template_id) : null;
  const settings = getSettings();
  const parent = msg.parent_id ? get('SELECT * FROM messages WHERE id = ?', msg.parent_id) : null;

  const source = {
    subject: msg.subject ?? template?.subject ?? '',
    body: msg.body ?? template?.body ?? '',
  };
  const recipient = contact || { email: msg.to_email };
  const { subject: renderedSubject, html, unsubscribeUrl } = renderEmail({ template: source, contact: recipient, company, account, token: msg.token, settings });
  let subject = renderedSubject;

  const messageId = `<kokal.${msg.token}@${fromDomain(account)}>`;
  const headers = {
    'X-Kokal-Token': msg.token,
    'List-Unsubscribe': `<${unsubscribeUrl}>, <mailto:${account.reply_to || settings.reply_to_address || account.from_email}?subject=unsubscribe>`,
    'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
  };
  const mail = {
    from: account.from_name ? { name: account.from_name, address: account.from_email } : account.from_email,
    to: recipient.full_name ? { name: recipient.full_name, address: msg.to_email } : msg.to_email,
    // One reply address for every email, so every reply lands in one inbox.
    replyTo: account.reply_to || settings.reply_to_address || undefined,
    subject,
    html,
    text: htmlToText(stripPixel(html)),
    messageId,
    headers,
  };
  // Kokal's own server: bounces come back to bounce+<token>@<reply domain>, already matched.
  if (account.transport === 'direct' && settings.reply_domain) {
    mail.envelope = { from: `bounce+${msg.token}@${settings.reply_domain}`, to: [msg.to_email] };
  }
  // Follow-ups (campaign steps and back-in-office ones) thread onto the original conversation: "Re: <first subject>",
  // In-Reply-To the email before, References the whole chain.
  if ((msg.kind === 'return_followup' || msg.kind === 'followup') && parent?.message_id) {
    const chain = [];
    for (let p = parent, n = 0; p && n < 10; p = p.parent_id ? get('SELECT id, parent_id, message_id FROM messages WHERE id = ?', p.parent_id) : null, n++) {
      if (p.message_id) chain.unshift(p.message_id);
    }
    mail.inReplyTo = parent.message_id;
    mail.references = chain;
    if (!/^re:/i.test(parent.subject || '')) mail.subject = subject = `Re: ${parent.subject || subject}`;
    else mail.subject = subject = parent.subject;
  }

  run("UPDATE messages SET status='sending', attempts = attempts + 1 WHERE id = ?", msg.id);
  inFlight.set(msg.id, { to_domain: String(msg.to_email).split('@')[1] || '', from: account.from_email, since: Date.now() });
  try {
    const info = await transportFor(account).sendMail(mail);
    const rejected = (info.rejected || []).map(String);
    if (rejected.length && !(info.accepted || []).length) {
      throw Object.assign(new Error(`Recipient rejected: ${info.response || rejected.join(', ')}`), { responseCode: 550, rejectedRecipient: true });
    }
    // Store what was actually sent (minus the tracking pixel, so viewing it in Kokal doesn't count as an open).
    run(`UPDATE messages SET status='sent', label='sent', sent_at=?, message_id=?, subject=?, body=?, error=NULL WHERE id = ?`,
      sqlTime(), messageId, subject, stripPixel(html), msg.id);
    if (contact) {
      run("UPDATE contacts SET last_contacted_at = datetime('now'), updated_at = datetime('now') WHERE id = ?", contact.id);
      markContactStatus(contact.id);
    }
    logEvent('sent', { messageId: msg.id, contactId: msg.contact_id, detail: subject });
    return 'sent';
  } catch (err) {
    // We couldn't look up the recipient's mail server (our DNS): only this email waits, the sender isn't paused.
    if (err.dnsFailure) {
      run("UPDATE messages SET status='queued', attempts = MAX(0, attempts - 1), error=?, scheduled_at=datetime('now', '+30 minutes') WHERE id = ?", err.message, msg.id);
      logEvent('send_retry', { messageId: msg.id, contactId: msg.contact_id, detail: err.message.slice(0, 300) });
      return 'retry';
    }
    // No receiving server answered. Usually temporary (busy, greylisting, a network hiccup): like any
    // mail server, keep trying for about a day before giving up. The sender isn't paused.
    if (err.unreachable) {
      const wait = UNREACHABLE_RETRY_MIN[msg.attempts];
      if (wait) {
        run("UPDATE messages SET status='queued', error=?, scheduled_at=datetime('now', ?) WHERE id = ?", err.message.slice(0, 500), `+${wait} minutes`, msg.id);
        logEvent('send_retry', { messageId: msg.id, contactId: msg.contact_id, detail: `${err.message.slice(0, 250)} Trying again in ${wait} min.` });
        return 'retry';
      }
      return fail(msg, `${err.message} Gave up after trying for about a day.`, true);
    }
    // The DKIM key can't be opened (APP_SECRET changed): not the email's fault. It waits, without
    // using up its tries, and goes out once the key is back.
    // This server's own limit on mail connections a minute: not the email's fault, try again shortly.
    if (err.code === 'KOKAL_BUSY') {
      run("UPDATE messages SET status='queued', attempts = MAX(0, attempts - 1), error=?, scheduled_at=datetime('now', '+2 minutes') WHERE id = ?", err.message, msg.id);
      return 'retry';
    }
    // The service refused the sender's login or token, or its hourly limit is reached: not the email's fault.
    // The email waits, untouched, and the sender pauses so the rest don't fail one by one.
    if (err.code === 'KOKAL_ACCOUNT') {
      run("UPDATE messages SET status='queued', attempts = MAX(0, attempts - 1), error=? WHERE id = ?", `Paused: ${err.message.slice(0, 300)}`, msg.id);
      pauseAccount(account.id, err.pauseMinutes || 60, err.message.slice(0, 200), { messageId: msg.id, contactId: msg.contact_id });
      return 'throttled';
    }
    if (err.code === 'KOKAL_KEY') {
      run("UPDATE messages SET status='queued', attempts = MAX(0, attempts - 1), error=?, scheduled_at=datetime('now', '+15 minutes') WHERE id = ?", err.message, msg.id);
      return 'retry';
    }
    const code = Number(err.responseCode) || 0;
    const text = `${err.response || err.message}`;
    // "Slow down" / "your sender is blocked": not the recipient's fault. Put the email back in the
    // queue untouched and pause the whole account, so we don't turn a throttle into a block.
    const signal = throttleSignal(code, text);
    if (signal) {
      run("UPDATE messages SET status='queued', attempts = MAX(0, attempts - 1), error=? WHERE id = ?", `Paused: ${text.slice(0, 300)}`, msg.id);
      pauseAccount(account.id, signal.pauseMinutes, `${signal.reason}: ${text.slice(0, 160)}`, { messageId: msg.id, contactId: msg.contact_id });
      return 'throttled';
    }
    // A synchronous 5xx at RCPT TO means the mailbox doesn't exist or we're blocked.
    if (code >= 500 && code < 600 && (err.rejectedRecipient || /recipient|mailbox|user|address|RCPT|5\.1\.|5\.7\./i.test(text))) {
      const blocked = /5\.7\.|block|blacklist|spam|policy|denied|reputation|spamhaus/i.test(text);
      run("UPDATE messages SET status='failed', error=? WHERE id = ?", text.slice(0, 500), msg.id);
      applyLabel(msg.id, blocked ? 'blocked' : 'bounced', { detail: text.slice(0, 300) });
      return 'failed';
    }
    return fail(msg, text, code >= 500 || msg.attempts + 1 >= 3);
  } finally {
    inFlight.delete(msg.id);
  }
}

function fail(msg, error, permanent) {
  if (permanent) {
    run("UPDATE messages SET status='failed', label='failed', error=? WHERE id = ?", String(error).slice(0, 500), msg.id);
    logEvent('send_failed', { messageId: msg.id, contactId: msg.contact_id, detail: String(error).slice(0, 300) });
    return 'failed';
  }
  // transient: retry with backoff (5, 20 min)
  const delayMin = 5 * 4 ** Math.max(0, msg.attempts);
  run("UPDATE messages SET status='queued', error=?, scheduled_at=datetime('now', ?) WHERE id = ?",
    String(error).slice(0, 500), `+${delayMin} minutes`, msg.id);
  return 'retry';
}

/**
 * Emails that failed because the DKIM keys couldn't be opened go back in the queue once they can,
 * with their tries reset. Returns how many.
 */
export function requeueKeyFailures() {
  const stuck = all("SELECT id FROM messages WHERE status IN ('failed', 'queued') AND (error LIKE 'Unsupported state or unable to authenticate data%' OR error LIKE 'Can''t open the stored DKIM keys%' OR error LIKE 'Waiting for the new DKIM record%')");
  if (!stuck.length) return 0;
  const d = get("SELECT dkim_private FROM sending_domains WHERE dkim_private IS NOT NULL LIMIT 1");
  try { if (d) decrypt(d.dkim_private); } catch { return 0; }
  if (get('SELECT 1 FROM sending_domains WHERE dkim_waiting = 1')) return 0;
  for (const { id } of stuck) run("UPDATE messages SET status='queued', label='queued', attempts=0, error=NULL, scheduled_at=datetime('now') WHERE id = ?", id);
  return stuck.length;
}

/**
 * Once: emails that failed only because the receiving server didn't answer (when Kokal gave up after
 * 25 minutes) get another full day of tries. Returns how many.
 */
export function requeueUnreachable() {
  if (getSettings().unreachable_requeue_done === '1') return 0;
  const ids = all("SELECT id FROM messages WHERE status = 'failed' AND error LIKE 'Could not reach the mail server for %' AND sent_at IS NULL");
  for (const { id } of ids) run("UPDATE messages SET status='queued', label='queued', attempts=0, scheduled_at=datetime('now') WHERE id = ?", id);
  setSettings({ unreachable_requeue_done: '1' });
  return ids.length;
}

export function closeTransports() {
  for (const { transport } of transports.values()) transport.close();
  transports.clear();
}

/** Quote text the way mail clients do: "On <date>, <name> wrote:" then "> " lines. */
export function quoteText(text, who, when) {
  const lines = String(text || '').trim().split(/\r?\n/).slice(0, 40).map((l) => `> ${l}`).join('\n');
  return `On ${when}, ${who} wrote:\n${lines}`;
}

/**
 * Answer a reply by hand from the main-domain mailbox. Threads onto their message
 * (In-Reply-To / References), plain text, no tracking pixel and no unsubscribe footer:
 * this is a personal email, not outreach.
 */
export async function sendManualReply({ inbound, body, account }) {
  if (!account) throw new Error('Add your main mailbox (Email setup) to reply from your main domain, or use Reply in Outlook');
  if (!String(body || '').trim()) throw new Error('Write a reply first');
  const subject = /^re:/i.test(inbound.subject || '') ? inbound.subject : `Re: ${inbound.subject || ''}`.trim();
  const refs = [...String(inbound.references_hdr || '').split(/\s+/).filter(Boolean), inbound.rfc_message_id].filter(Boolean);
  const messageId = `<kokal.manual.${Date.now().toString(36)}.${Math.random().toString(36).slice(2, 10)}@${fromDomain(account)}>`;
  const when = new Date(`${String(inbound.received_at || '').replace(' ', 'T')}Z`);
  const quoted = inbound.body ? `\n\n${quoteText(inbound.body, inbound.from_name || inbound.from_email, isNaN(when) ? 'earlier' : when.toUTCString())}` : '';
  const text = `${String(body).trim()}${account.signature ? `\n\n${account.signature}` : ''}${quoted}`;
  const mail = {
    from: account.from_name ? { name: account.from_name, address: account.from_email } : account.from_email,
    to: inbound.from_name ? { name: inbound.from_name, address: inbound.from_email } : inbound.from_email,
    subject,
    text,
    messageId,
    ...(inbound.rfc_message_id ? { inReplyTo: inbound.rfc_message_id, references: refs } : {}),
  };
  await transportFor(account).sendMail(mail);
  const r = run('INSERT INTO manual_replies (inbound_id, contact_id, account_id, to_email, subject, body, message_id) VALUES (?, ?, ?, ?, ?, ?, ?)',
    inbound.id, inbound.contact_id, account.id, inbound.from_email, subject, String(body).trim(), messageId);
  run("UPDATE inbound SET handled_at = datetime('now'), handled_how = 'kokal' WHERE id = ?", inbound.id);
  logEvent('manual_reply', { messageId: inbound.message_id, contactId: inbound.contact_id, detail: `from ${account.from_email}` });
  return { id: Number(r.lastInsertRowid), from: account.from_email, subject };
}
