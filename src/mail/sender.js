import nodemailer from 'nodemailer';
import { get, run, logEvent, getSettings, sqlTime } from '../db.js';
import { decrypt } from '../crypto.js';
import { renderEmail } from './render.js';
import { htmlToText } from '../util.js';
import { applyLabel, markContactStatus } from './lifecycle.js';
import { throttleSignal } from './pacing.js';

const transports = new Map();

/** DKIM key Kokal generated for this sender's domain (custom SMTP only; Google/Microsoft sign themselves). */
function dkimFor(account) {
  const domain = String(account.from_email).split('@')[1]?.toLowerCase();
  const d = domain && get("SELECT * FROM sending_domains WHERE domain = ? AND mail_provider = 'custom' AND dkim_private IS NOT NULL", domain);
  return d ? { domainName: d.domain, keySelector: d.dkim_selector, privateKey: decrypt(d.dkim_private) } : undefined;
}

export function transportFor(account) {
  const dkim = dkimFor(account);
  const key = `${account.id}:${account.smtp_host}:${account.smtp_port}:${account.smtp_user}:${account.smtp_pass}:${account.smtp_secure}:${dkim?.keySelector || ''}`;
  const cached = transports.get(account.id);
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
  transports.set(account.id, { key, transport });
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

/** Send one queued message row. Returns the final status. */
export async function sendQueued(msg) {
  const contact = msg.contact_id ? get('SELECT * FROM contacts WHERE id = ?', msg.contact_id) : null;
  const account = get('SELECT * FROM mail_accounts WHERE id = ?', msg.account_id);
  if (!account) return fail(msg, 'No sending account configured', true);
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
    'List-Unsubscribe': `<${unsubscribeUrl}>, <mailto:${account.reply_to || account.from_email}?subject=unsubscribe>`,
    'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
  };
  const mail = {
    from: account.from_name ? { name: account.from_name, address: account.from_email } : account.from_email,
    to: recipient.full_name ? { name: recipient.full_name, address: msg.to_email } : msg.to_email,
    replyTo: account.reply_to || undefined,
    subject,
    html,
    text: htmlToText(stripPixel(html)),
    messageId,
    headers,
  };
  // Return follow-ups thread onto the original conversation.
  if (msg.kind === 'return_followup' && parent?.message_id) {
    mail.inReplyTo = parent.message_id;
    mail.references = [parent.message_id];
    if (!/^re:/i.test(parent.subject || '')) mail.subject = subject = `Re: ${parent.subject || subject}`;
  }

  run("UPDATE messages SET status='sending', attempts = attempts + 1 WHERE id = ?", msg.id);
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
    const code = Number(err.responseCode) || 0;
    const text = `${err.response || err.message}`;
    // "Slow down" / "your sender is blocked": not the recipient's fault. Put the email back in the
    // queue untouched and pause the whole account, so we don't turn a throttle into a block.
    const signal = throttleSignal(code, text);
    if (signal) {
      run("UPDATE messages SET status='queued', attempts = MAX(0, attempts - 1), error=? WHERE id = ?", `Paused: ${text.slice(0, 300)}`, msg.id);
      run("UPDATE mail_accounts SET paused_until = datetime('now', ?), pause_reason = ? WHERE id = ?",
        `+${signal.pauseMinutes} minutes`, `${signal.reason}: ${text.slice(0, 160)}`, account.id);
      logEvent('account_paused', { messageId: msg.id, contactId: msg.contact_id, detail: `${signal.reason} (${signal.pauseMinutes} min)` });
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

export function closeTransports() {
  for (const { transport } of transports.values()) transport.close();
  transports.clear();
}
