// Kokal's built-in reply inbox. Every outreach email says Reply-To: replies@reply.<your domain>
// and bounces go to bounce+<token>@reply.<your domain>; that domain's MX points at Kokal, so all
// of it arrives here (see inbound-server.js) and goes through the same classifier as IMAP mail.
import { simpleParser } from 'mailparser';
import { all, get, run, getSettings, setSettings, wsKey } from '../db.js';
import { handleInbound } from './inbox.js';
import { createDirectTransport, waitTurn } from './direct.js';
import { decrypt } from '../crypto.js';
import { brandName } from '../brand.js';
import { quoteText, transportFor } from './sender.js';
import { htmlToText } from '../util.js';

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
 * How a forward leaves. Through the company's main mailbox when it has a login (its provider's SMTP, port
 * 465/587): no port 25 needed, and it doesn't take a turn from outreach. Otherwise Kokal delivers it on
 * port 25 itself, waiting for a turn like any outreach email (one at a time for the whole server).
 */
function forwardRoute(s, fromName) {
  const main = get("SELECT * FROM mail_accounts WHERE role = 'main' AND transport = 'smtp' AND smtp_host IS NOT NULL AND smtp_pass IS NOT NULL ORDER BY id LIMIT 1");
  if (main) {
    return { mailbox: true, transport: transportFor(main), from: { name: fromName, address: main.from_email }, envelope: (to) => ({ from: main.from_email, to: [to] }) };
  }
  const reply = s.reply_domain;
  const dom = reply && get("SELECT * FROM sending_domains WHERE domain = ? AND dkim_private IS NOT NULL", reply);
  const dkim = dom ? { domainName: dom.domain, keySelector: dom.dkim_selector, privateKey: decrypt(dom.dkim_private) } : undefined;
  const key = `${wsKey()}:${s.mail_host}:${dom?.domain}:${dom?.dkim_selector}`;
  if (!forwarders.has(key)) forwarders.set(key, createDirectTransport({ heloName: s.mail_host || undefined, dkim }));
  return { mailbox: false, transport: forwarders.get(key), from: { name: fromName, address: s.reply_to_address || `replies@${reply}` }, envelope: (to) => ({ from: `bounce@${reply}`, to: [to] }) };
}
async function sendForward(route, mail) {
  if (!route.mailbox) await waitTurn('send', 120_000, getSettings().send_gap_sec);
  return route.transport.sendMail(mail);
}
/** Where replies that need a person go: the address set in Email setup, else the main mailbox. */
export function forwardAddress(s = getSettings()) {
  const set = String(s.forward_replies_to || '').trim();
  if (set) return set;
  return get("SELECT from_email FROM mail_accounts WHERE role = 'main' AND active = 1 ORDER BY id LIMIT 1")?.from_email || '';
}

/**
 * Forward a reply that needs a person (written by a human, asking something or showing interest) to your
 * main mailbox, e.g. in Outlook, the moment it arrives. It stays in the same email chain: same subject,
 * In-Reply-To and References from their reply, and your outreach email quoted under it. Reply-To is the
 * prospect, so pressing Reply answers them in the thread they already have. Nothing internal is written
 * in the body, because it would be quoted back to them. Everything else (auto-replies, out of office,
 * bounces, "no thanks", unsubscribes) stays in Kokal, sorted by type.
 */
export async function forwardReply(inboundId) {
  const s = getSettings();
  const to = forwardAddress(s);
  if (!to) return null;
  const i = get('SELECT * FROM inbound WHERE id = ?', inboundId);
  if (!i || !i.needs_response) return null;
  const who = i.from_name || i.from_email;
  const route = forwardRoute(s, `${who} via ${brandName()}`);
  // The email they answered, quoted under their reply the way a mail app does.
  const sent = i.message_id ? get('SELECT m.subject, m.body, m.sent_at, a.from_name, a.from_email FROM messages m LEFT JOIN mail_accounts a ON a.id = m.account_id WHERE m.id = ?', i.message_id) : null;
  const when = (t) => { const d = new Date(`${String(t || '').replace(' ', 'T')}Z`); return isNaN(d) ? 'earlier' : d.toUTCString(); };
  const sentText = sent?.body && (/<[a-z][\s\S]*>/i.test(sent.body) ? htmlToText(sent.body) : sent.body);
  const quoted = sentText ? `\n\n${quoteText(sentText, sent.from_name ? `${sent.from_name} <${sent.from_email}>` : sent.from_email, when(sent.sent_at))}` : '';
  const refs = [...String(i.references_hdr || '').split(/\s+/).filter(Boolean), i.rfc_message_id].filter(Boolean);
  const subject = i.subject || (sent?.subject ? `Re: ${sent.subject}` : '(no subject)');
  await sendForward(route, {
    from: route.from,
    to,
    replyTo: i.from_name ? { name: i.from_name, address: i.from_email } : i.from_email,
    subject,
    text: `${(i.body || i.snippet || '').trim()}${quoted}`,
    ...(i.rfc_message_id ? { inReplyTo: i.rfc_message_id, references: refs } : {}),
    headers: { 'X-Kokal-Needs-Reply': String(i.response_reason || 'yes').replace(/[\r\n]+/g, ' ').slice(0, 200) },
    envelope: route.envelope(to),
  });
  run("UPDATE inbound SET forwarded_to = ?, forwarded_at = datetime('now') WHERE id = ?", to, i.id);
  return to;
}
/** Forward now, in the background; if the main mailbox's server can't be reached, retryForwards tries again. */
function forwardOrRetryLater(id) {
  return forwardReply(id).catch((e) => {
    run('UPDATE inbound SET forward_tries = forward_tries + 1 WHERE id = ?', id);
    console.error('[forward]', e.message);
  });
}

/** Forwards that failed: try again every 10 minutes, 6 tries in all. */
export async function retryForwards() {
  const due = all(`SELECT id FROM inbound WHERE needs_response = 1 AND forwarded_at IS NULL AND handled_at IS NULL
    AND forward_tries BETWEEN 1 AND 5 AND created_at > datetime('now', '-1 day') ORDER BY id LIMIT 20`);
  for (const { id } of due) await forwardOrRetryLater(id);
  return due.length;
}

/** The reply inbox test email arrived (see testInbox in setup.js): note it, then try a forward. Never filed as a reply. */
async function inboxTestArrived(token) {
  const s = getSettings();
  let t;
  try { t = JSON.parse(s.inbox_test || 'null'); } catch { t = null; }
  if (!t || t.token !== token) return { ignored: 'old inbox test' };
  const save = (x) => { t = { ...t, ...x }; setSettings({ inbox_test: JSON.stringify(t) }); };
  save({ state: 'arrived', arrived_at: new Date().toISOString() });
  const to = forwardAddress(s);
  if (!to) { save({ state: 'done', forward: null }); return { ignored: 'inbox test' }; }
  try {
    const route = forwardRoute(s, `${brandName()} inbox test`);
    const info = await sendForward(route, {
      from: route.from, to,
      subject: `${brandName()} inbox test: replies that need you arrive here`,
      text: `Your reply inbox works. Replies that need you are forwarded to ${to} like this one, in the same email chain as the prospect's reply.`,
      envelope: route.envelope(to),
    });
    save({ state: 'done', forward: { to, ok: true, response: String(info.response || '').slice(0, 200) } });
  } catch (e) {
    save({ state: 'done', forward: { to, ok: false, error: String(e.response || e.message).slice(0, 300) } });
  }
  return { ignored: 'inbox test' };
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
  const test = parsed.headers.get('x-kokal-inbox-test');
  if (test) return inboxTestArrived(String(test).trim());
  const r = handleInbound(parsed, text, account);
  if (r?.id && r.classification?.type === 'reply' && r.classification.needsResponse) {
    forwardOrRetryLater(r.id);
  }
  return r || { ignored: 'duplicate or our own message' };
}
