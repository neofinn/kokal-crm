// Recipient simulator: plays the people Kokal emails. Opens and clicks go through Kokal's
// real tracking routes; replies, out-of-office notices, auto-replies and bounces are written
// as real RFC 822 messages into the simulated IMAP mailbox, then Kokal's real inbox poller
// reads and classifies them. Nothing leaves the browser.
import { run, get } from '../src/db.js';
import { pollAll } from '../src/mail/inbox.js';
import { receiveMessage, ourMailDomains } from '../src/mail/receive.js';
import { htmlToText } from '../src/util.js';

const hash = (s) => { let h = 2166136261; for (const c of s) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0; return h; };
const later = (sec, fn) => setTimeout(() => { Promise.resolve().then(fn).catch((e) => console.error('[demo sim]', e)); }, sec * 1000);
const rnd = (a, b) => a + Math.random() * (b - a);
const fmtDate = (d) => d.toUTCString().replace('GMT', '+0000');
const longDate = (d) => d.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });

// Scripted outcomes for the sample contacts; everyone else gets a believable random mix.
export const FATES = {};

function fateFor(to, previousSends) {
  if (/@kokallogistics\.com$/.test(to)) return 'internal';
  const f = FATES[to];
  if (previousSends > 0) return f === 'ooo' || f === 'auto' ? 'reply_yes' : (hash(to + previousSends) % 3 ? 'open' : 'reply_yes');
  if (f) return f;
  const h = hash(to) % 100;
  return h < 4 ? 'bounce_smtp' : h < 8 ? 'bounce_dsn' : h < 16 ? 'ooo' : h < 21 ? 'auto' : h < 33 ? 'reply_yes' : h < 39 ? 'reply_no' : h < 42 ? 'unsub' : h < 60 ? 'click' : h < 85 ? 'open' : 'none';
}

const nameOf = (email) => {
  const c = get('SELECT first_name, last_name, full_name FROM contacts WHERE email = ?', email);
  const local = email.split('@')[0].split(/[._-]/).map((p) => p[0]?.toUpperCase() + p.slice(1));
  return { first: c?.first_name || local[0] || 'there', full: c?.full_name || [c?.first_name, c?.last_name].filter(Boolean).join(' ') || local.join(' ') };
};
const companyOf = (email) => get('SELECT co.name FROM contacts c JOIN companies co ON co.id = c.company_id WHERE c.email = ?', email)?.name
  || email.split('@')[1].split('.')[0].replace(/^\w/, (c) => c.toUpperCase());

function quoted(mail) {
  const text = mail.text || htmlToText(mail.html || '');
  return `\n\nOn ${longDate(new Date())}, ${mail.from?.name || ''} <${mail.fromAddr}> wrote:\n${text.split('\n').slice(0, 12).map((l) => `> ${l}`).join('\n')}`;
}

function rawMessage({ from, fromName, to, subject, body, inReplyTo, headers = {} }) {
  const domain = from.split('@')[1];
  const lines = [
    `From: ${fromName ? `"${fromName}" ` : ''}<${from}>`,
    `To: <${to}>`,
    `Subject: ${subject}`,
    `Date: ${fmtDate(new Date())}`,
    `Message-ID: <${Date.now().toString(36)}.${Math.random().toString(36).slice(2)}@${domain}>`,
    ...(inReplyTo ? [`In-Reply-To: ${inReplyTo}`, `References: ${inReplyTo}`] : []),
    ...Object.entries(headers).map(([k, v]) => `${k}: ${v}`),
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: 8bit',
    '',
    body,
  ];
  return lines.join('\r\n');
}

function dsn(mail, to) {
  const host = `mx1.${to.split('@')[1]}`;
  const b = `b${Date.now().toString(36)}`;
  return [
    `From: Mail Delivery System <MAILER-DAEMON@${host}>`,
    `To: <${mail.fromAddr}>`,
    'Subject: Undelivered Mail Returned to Sender',
    `Date: ${fmtDate(new Date())}`,
    `Message-ID: <dsn.${Date.now().toString(36)}@${host}>`,
    'Auto-Submitted: auto-replied',
    'MIME-Version: 1.0',
    `Content-Type: multipart/report; report-type=delivery-status; boundary="${b}"`,
    '',
    `--${b}`,
    'Content-Type: text/plain; charset=utf-8',
    '',
    `This is the mail system at host ${host}.`,
    '',
    "I'm sorry to have to inform you that your message could not be delivered to one or more recipients.",
    '',
    `<${to}>: host ${host} said: 550 5.1.1 <${to}>: Recipient address rejected: User unknown in virtual mailbox table`,
    '',
    `--${b}`,
    'Content-Type: message/delivery-status',
    '',
    `Reporting-MTA: dns; ${host}`,
    '',
    `Final-Recipient: rfc822; ${to}`,
    'Action: failed',
    'Status: 5.1.1',
    'Diagnostic-Code: smtp; 550 5.1.1 User unknown',
    '',
    `--${b}`,
    'Content-Type: text/rfc822-headers',
    '',
    `From: <${mail.fromAddr}>`,
    `To: <${to}>`,
    `Subject: ${mail.subject}`,
    `Message-ID: ${mail.messageId}`,
    '',
    `--${b}--`,
  ].join('\r\n');
}

export function createSim({ request, notify }) {
  let pollTimer = null;
  const pollSoon = () => {
    clearTimeout(pollTimer);
    pollTimer = setTimeout(() => pollAll().then(() => notify({ type: 'poll' })).catch((e) => console.error('[demo poll]', e)), 800);
  };
  // Mail for Kokal's reply domain goes to its built-in reply inbox (as over SMTP on port 25);
  // anything else to the simulated IMAP mailbox of a hand-added account.
  const deliver = (target, raw) => {
    if (ourMailDomains().has(String(target).split('@')[1])) {
      receiveMessage(raw, { rcpt: [target] }).then(() => notify({ type: 'poll' })).catch((e) => console.error('[demo inbox]', e));
      return;
    }
    run('INSERT INTO demo_mailbox (mailbox, raw) VALUES (?, ?)', target, raw); pollSoon();
  };
  const tokenOf = (mail) => (String(mail.messageId || '').match(/kokal\.([a-f0-9]{24})@/) || [])[1];
  const open = (mail, sec) => {
    const t = tokenOf(mail);
    if (t) later(sec, async () => { await request('GET', `/t/o/${t}.gif`, null, { 'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_4) AppleWebKit/605.1.15 (KHTML, like Gecko)' }); notify({ type: 'open', to: mail.toList[0] }); });
  };
  const click = (mail, sec) => {
    const t = tokenOf(mail);
    const u = (String(mail.html || '').match(/\/t\/c\/[a-f0-9]+\?u=([^"'&\s>]+)/) || [])[1];
    if (t && u) later(sec, () => request('GET', `/t/c/${t}?u=${u}`, null, { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' }));
  };

  async function onSend(mail) {
    const to = mail.toList[0];
    const prev = get("SELECT COUNT(*) n FROM messages WHERE lower(to_email) = ? AND status = 'sent'", to)?.n || 0;
    const fate = fateFor(to, prev);
    const who = nameOf(to);
    const co = companyOf(to);
    const reply = (subject, body, headers, fromAddr = to, fromName = who.full) => deliver(mail.replyAddr || mail.mailbox, rawMessage({
      from: fromAddr, fromName, to: mail.fromAddr, subject, body, inReplyTo: mail.messageId, headers,
    }));
    const re = `Re: ${String(mail.subject).replace(/^re:\s*/i, '')}`;

    switch (fate) {
      case 'internal':
        notify({ type: 'internal', to, subject: mail.subject });
        break;
      case 'bounce_smtp':
        throw Object.assign(new Error(`550 5.1.1 <${to}>: Recipient address rejected: User unknown`), {
          responseCode: 550, response: `550 5.1.1 <${to}>: Recipient address rejected: User unknown in virtual mailbox table`, rejectedRecipient: to,
        });
      case 'bounce_dsn':
        later(rnd(4, 8), () => deliver(mail.envelopeFrom || mail.mailbox, dsn(mail, to)));
        break;
      case 'ooo':
      case 'ooo_alt': {
        const back = new Date(Date.now() + 3 * 864e5);
        const alt = FATES[`${to}#alt`] || `operations@${to.split('@')[1]}`;
        const altName = nameOf(alt).full;
        later(rnd(5, 9), () => reply(`Automatic reply: ${mail.subject}`,
          `Hello,\n\nThank you for your message. I am out of the office until ${longDate(back)} with limited access to email.\n\nFor anything urgent please contact my colleague ${altName} at ${alt}, who is covering for me.\n\nKind regards,\n${who.full}\n${co}`,
          { 'Auto-Submitted': 'auto-replied', 'X-Auto-Response-Suppress': 'All' }));
        break;
      }
      case 'left': {
        const alt = FATES[`${to}#alt`] || `info@${to.split('@')[1]}`;
        later(rnd(5, 9), () => reply(`Automatic reply: ${mail.subject}`,
          `Thank you for your email. ${who.full} is no longer with ${co}. Please contact ${alt} for anything related to freight and logistics.\n\nThis mailbox is no longer monitored.`,
          { 'Auto-Submitted': 'auto-replied' }));
        break;
      }
      case 'auto':
        later(rnd(4, 8), () => reply(`[Ticket #${48000 + (hash(to) % 1000)}] ${mail.subject}`,
          `Thank you for contacting ${co}. This is an automated response: we have received your message and a member of our team will get back to you within 2 business days.\n\nPlease do not reply to this email.`,
          { 'Auto-Submitted': 'auto-generated', Precedence: 'auto_reply' }, `noreply@${to.split('@')[1]}`, `${co} Support`));
        break;
      case 'reply_yes':
        open(mail, rnd(6, 10));
        later(rnd(14, 26), () => reply(re,
          `Hi,\n\nThanks for reaching out, the timing is good and we're interested. We are reviewing our freight partners this quarter. Could you share rates for FCL Nhava Sheva to Rotterdam, roughly 12 containers a month?\n\nHappy to talk on Thursday afternoon.\n\nBest regards,\n${who.full}${quoted(mail)}`));
        break;
      case 'reply_no':
        open(mail, rnd(6, 10));
        later(rnd(14, 26), () => reply(re,
          `Hi,\n\nThanks, but we're not interested at the moment. We are locked into a contract with our current forwarder until next year.\n\n${who.first}${quoted(mail)}`));
        break;
      case 'unsub': {
        open(mail, rnd(6, 10));
        const t = tokenOf(mail);
        if (t) later(rnd(12, 18), () => request('POST', `/u/${t}`, {}, {}));
        break;
      }
      case 'click':
        open(mail, rnd(6, 12));
        click(mail, rnd(14, 20));
        break;
      case 'open':
        open(mail, rnd(6, 16));
        break;
      default:
        break;
    }
    notify({ type: 'sent', to, subject: mail.subject });
    return { messageId: mail.messageId, accepted: [to], rejected: [], response: '250 2.0.0 Ok: queued (demo)' };
  }
  return { onSend };
}
