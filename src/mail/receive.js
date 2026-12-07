// Kokal's built-in reply inbox. Every outreach email says Reply-To: replies@reply.<your domain>
// and bounces go to bounce+<token>@reply.<your domain>; that domain's MX points at Kokal, so all
// of it arrives here (see inbound-server.js) and goes through the same classifier as IMAP mail.
import { simpleParser } from 'mailparser';
import { all, get, run, getSettings, wsKey } from '../db.js';
import { handleInbound } from './inbox.js';
import { createDirectTransport } from './direct.js';
import { decrypt } from '../crypto.js';
import { config } from '../config.js';
import { brandName } from '../brand.js';

/** The mail_accounts row that stands for the reply inbox (inbound mail is filed under it). */
export function inboxAccount() {
  const s = getSettings();
  const email = (s.reply_to_address || (s.reply_domain ? `replies@${s.reply_domain}` : '')).toLowerCase();
  if (!email) return null;
  let acc = get("SELECT * FROM mail_accounts WHERE role = 'inbox' ORDER BY id LIMIT 1");
  if (!acc) {
    const r = run("INSERT INTO mail_accounts (name, role, transport, from_name, from_email, smtp_host, active) VALUES (?, 'inbox', 'direct', ?, ?, 'kokal', 1)",
      'Reply inbox (built in)', s.company_name || null, email);
    acc = get('SELECT * FROM mail_accounts WHERE id = ?', Number(r.lastInsertRowid));
  } else if (acc.from_email !== email) {
    run('UPDATE mail_accounts SET from_email = ? WHERE id = ?', email, acc.id);
    acc.from_email = email;
  }
  return acc;
}

/** Domains Kokal accepts mail for: the reply domain, the mail host and every sending subdomain. */
export function ourMailDomains() {
  const s = getSettings();
  const set = new Set([s.reply_domain, s.mail_host].filter(Boolean).map((d) => d.toLowerCase()));
  for (const r of all("SELECT domain FROM sending_domains WHERE mail_provider = 'kokal' OR kind = 'reply'")) set.add(r.domain.toLowerCase());
  return set;
}

const forwarders = new Map();
/**
 * Forward a reply that needs a person (written by a human, asking something or showing interest) to your
 * team mailbox, e.g. in Outlook. Reply-To is the prospect, so pressing Reply answers them. Everything else
 * (auto-replies, out of office, bounces, "no thanks", unsubscribes) stays in Kokal, sorted by type.
 */
async function forwardReply(inboundId) {
  const s = getSettings();
  const to = String(s.forward_replies_to || '').trim();
  if (!to) return null;
  const i = get('SELECT * FROM inbound WHERE id = ?', inboundId);
  if (!i || !i.needs_response) return null;
  const reply = s.reply_domain;
  const dom = reply && get("SELECT * FROM sending_domains WHERE domain = ? AND dkim_private IS NOT NULL", reply);
  const dkim = dom ? { domainName: dom.domain, keySelector: dom.dkim_selector, privateKey: decrypt(dom.dkim_private) } : undefined;
  const key = `${wsKey()}:${s.mail_host}:${dom?.domain}:${dom?.dkim_selector}`;
  if (!forwarders.has(key)) forwarders.set(key, createDirectTransport({ heloName: s.mail_host || undefined, dkim }));
  const who = i.from_name || i.from_email;
  const tag = '[Needs reply] ';
  const text = `${i.body || i.snippet || ''}\n\n---\n${who} <${i.from_email}> replied to your outreach. ${brandName()} flagged it: ${i.response_reason}.\nPress Reply to answer them directly from your mailbox.\nIn ${brandName()}: ${config.publicUrl}/#/inbox?needs=1`;
  return forwarders.get(key).sendMail({
    from: { name: `${who} via ${brandName()}`, address: s.reply_to_address || `replies@${reply}` },
    to,
    replyTo: i.from_name ? { name: i.from_name, address: i.from_email } : i.from_email,
    subject: `${tag}${i.subject || '(no subject)'}`,
    text,
    envelope: { from: `bounce@${reply}`, to: [to] },
  });
}

/**
 * Take one raw message delivered to Kokal. rcpt: the envelope recipients.
 * Returns what handleInbound returned (or { ignored }).
 */
export async function receiveMessage(raw, { rcpt = [] } = {}) {
  const rcpts = rcpt.map((r) => String(r).toLowerCase());
  if (rcpts.length && rcpts.every((r) => r.startsWith('dmarc@'))) return { ignored: 'DMARC report' };
  let text = typeof raw === 'string' ? raw : Buffer.from(raw).toString('utf8');
  // A bounce to bounce+<token>@ names the exact email it is about.
  const verp = rcpts.map((r) => r.match(/^bounce\+([a-f0-9]{24})@/)?.[1]).find(Boolean);
  if (verp) text = `X-Kokal-Token: ${verp}\r\n${text}`;
  const account = inboxAccount();
  if (!account) return { ignored: 'reply inbox not set up' };
  const parsed = await simpleParser(text);
  const r = handleInbound(parsed, text, account);
  if (r?.id && r.classification?.type === 'reply' && r.classification.needsResponse) {
    forwardReply(r.id).catch((e) => console.error('[forward]', e.message));
  }
  return r || { ignored: 'duplicate or our own message' };
}
