import { ImapFlow } from 'imapflow';
import { imapAuth } from './oauth.js';
import { simpleParser } from 'mailparser';
import { all, get, run, logEvent, getSettings, sqlTime } from '../db.js';
import { decrypt } from '../crypto.js';
import { classify, addressGone } from './classify.js';
import { applyLabel } from './lifecycle.js';
import { enqueue } from './queue.js';
import { upsertContact } from '../import/importer.js';
import { splitName } from '../util.js';

const TOKEN_RE = /kokal\.([a-f0-9]{24})@/gi;
const HEADER_TOKEN_RE = /X-Kokal-Token:\s*([a-f0-9]{24})/gi;

/** Find which of our outgoing messages an inbound email refers to. */
export function matchOutbound(parsed, raw, cls) {
  const hay = [parsed.inReplyTo, [].concat(parsed.references || []).join(' '), raw].join('\n');
  const tokens = new Set();
  for (const re of [TOKEN_RE, HEADER_TOKEN_RE]) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(hay))) tokens.add(m[1].toLowerCase());
  }
  for (const t of tokens) {
    const msg = get('SELECT * FROM messages WHERE token = ?', t);
    if (msg) return msg;
  }
  // Fallbacks: bounced recipient, or the sender's latest outreach message.
  const email = (cls.type === 'bounce' || cls.type === 'blocked') ? cls.failedRecipient : cls.from;
  if (email) {
    return get(`SELECT * FROM messages WHERE lower(to_email) = lower(?) AND status = 'sent'
                ORDER BY sent_at DESC LIMIT 1`, email);
  }
  return null;
}

function fmtReturn(dateStr) {
  // Follow up at 09:00 (server time) on the return day... plus one day, so they've cleared their inbox.
  const d = new Date(`${dateStr}T09:00:00`);
  d.setDate(d.getDate() + 1);
  return sqlTime(d);
}

/** Process one parsed inbound email for an account. Returns the inbound record. */
export function handleInbound(parsed, raw, account) {
  const ours = all('SELECT lower(from_email) e FROM mail_accounts').map((r) => r.e);
  const rfcId = parsed.messageId || null;
  if (rfcId && get('SELECT 1 FROM inbound WHERE account_id = ? AND rfc_message_id = ?', account.id, rfcId)) return null;
  const from = (parsed.from?.value?.[0]?.address || '').toLowerCase();
  if (ours.includes(from) && !/mailer-daemon|postmaster/i.test(from)) return null; // our own sent copy

  const pre = classify(parsed, { ourAddresses: ours });
  const msg = matchOutbound(parsed, raw, pre);
  // Re-run with knowledge of who we originally wrote to (excluded from alternates).
  const cls = msg ? classify(parsed, { ourAddresses: ours, originalRecipient: msg.to_email }) : pre;
  const contactId = msg?.contact_id ?? get('SELECT id FROM contacts WHERE email = ?', from)?.id ?? null;

  // A human reply that asks something or shows interest goes to the "Needs reply" queue.
  const needs = cls.type === 'reply' && cls.needsResponse ? 1 : 0;
  const refs = [].concat(parsed.references || []).join(' ');
  const ins = run(`INSERT INTO inbound (account_id, message_id, contact_id, rfc_message_id, from_email, from_name, subject,
      classification, sentiment, snippet, return_date, alternate_emails, received_at, needs_response, response_reason, body, references_hdr)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  account.id, msg?.id ?? null, contactId, rfcId, from, cls.fromName, cls.subject, cls.type, cls.sentiment,
  cls.type === 'bounce' || cls.type === 'blocked' ? (cls.diagnostic || cls.snippet) : cls.snippet,
  cls.returnDate, JSON.stringify(cls.alternates), sqlTime(parsed.date || new Date()),
  needs, needs ? cls.responseReason : null, cls.type === 'reply' ? (cls.body || '').slice(0, 8000) : null, refs || null);
  if (needs) logEvent('needs_reply', { messageId: msg?.id ?? null, contactId, detail: cls.responseReason });
  const inboundId = Number(ins.lastInsertRowid);
  if (!msg) return { id: inboundId, classification: cls, matched: false };

  const settings = getSettings();
  const actions = [];
  switch (cls.type) {
    case 'bounce':
      applyLabel(msg.id, 'bounced', { detail: `${cls.statusCode || ''} ${cls.diagnostic || ''}`.trim() });
      break;
    case 'blocked':
      applyLabel(msg.id, 'blocked', { detail: `${cls.statusCode || ''} ${cls.diagnostic || ''}`.trim() });
      break;
    case 'delayed':
      logEvent('delivery_delayed', { messageId: msg.id, contactId: msg.contact_id });
      break;
    case 'unsubscribe':
      applyLabel(msg.id, 'unsubscribed', { detail: cls.snippet });
      break;
    case 'reply':
      applyLabel(msg.id, 'replied', { detail: cls.snippet });
      if (contactId && cls.sentiment === 'positive') run("UPDATE contacts SET status='interested' WHERE id = ? AND status = 'replied'", contactId);
      if (contactId && cls.sentiment === 'negative') run("UPDATE contacts SET status='not_interested' WHERE id = ? AND status = 'replied'", contactId);
      break;
    case 'left_company':
      actions.push(...addressIsGone(msg, cls, contactId, settings));
      break;
    case 'out_of_office':
    case 'auto_reply': {
      applyLabel(msg.id, 'auto_reply', { detail: cls.returnDate ? `away until ${cls.returnDate}` : cls.snippet });
      if (contactId && cls.returnDate) run('UPDATE contacts SET returns_at = ? WHERE id = ?', cls.returnDate, contactId);
      if (settings.follow_alternates === '1' && cls.type === 'out_of_office') {
        actions.push(...reachAlternates(msg, cls, settings, 'out of office'));
      }
      if (settings.followup_on_return === '1' && cls.type === 'out_of_office' && contactId) {
        const already = get(`SELECT 1 FROM messages WHERE contact_id = ? AND kind = 'return_followup' AND status IN ('queued','sending','sent')
                             AND created_at >= datetime('now', '-60 days')`, contactId);
        if (!already) {
          const when = cls.returnDate ? fmtReturn(cls.returnDate) : sqlTime(new Date(Date.now() + 7 * 864e5));
          const tpl = Number(settings.return_template_id) || msg.template_id;
          try {
            const r = enqueue({
              contactIds: [contactId], templateId: tpl, accountId: msg.account_id, kind: 'return_followup',
              parentId: msg.id, scheduledAt: when, allowRepeat: true,
              campaignName: 'Back-in-office follow-ups',
              ...(tpl ? {} : { subject: msg.subject, body: msg.body }),
            });
            if (r.queued) actions.push(`follow-up scheduled ${when}`);
          } catch (e) { actions.push(`follow-up not scheduled: ${e.message}`); }
        }
      }
      break;
    }
    default:
      break;
  }
  if (actions.length) {
    logEvent('auto_action', { messageId: msg.id, contactId: msg.contact_id, detail: actions.join('; ') });
    run('UPDATE inbound SET actions = ? WHERE id = ?', actions.join('; '), inboundId);
  }
  return { id: inboundId, classification: cls, matched: true, message_id: msg.id, actions };
}

/** The person left, or the address isn't read any more: stop emailing it, and email the address they gave instead. */
function addressIsGone(msg, cls, contactId, settings) {
  applyLabel(msg.id, 'left_company', { detail: cls.snippet });
  if (contactId) run("UPDATE contacts SET status='left_company', updated_at=datetime('now') WHERE id = ?", contactId);
  const actions = [`stopped emailing ${msg.to_email}`];
  if (settings.follow_alternates === '1') actions.push(...reachAlternates(msg, cls, settings, 'left the company'));
  return actions;
}

/**
 * Auto-replies filed as "nothing to do" that say the address is dead ("will no longer be responded to"):
 * file them again as left the company, and email the address they give. For replies that came in before
 * the classifier knew the wording. Returns how many.
 */
export function refileDeadAddresses(days = 14) {
  const rows = all(`SELECT i.*, m.to_email FROM inbound i JOIN messages m ON m.id = i.message_id
    WHERE i.classification IN ('auto_reply', 'out_of_office') AND i.received_at >= datetime('now', ?)`, `-${days} days`);
  const settings = getSettings();
  let n = 0;
  for (const i of rows) {
    if (!addressGone(i.snippet, i.subject)) continue;
    const msg = get('SELECT * FROM messages WHERE id = ?', i.message_id);
    const cls = { snippet: i.snippet, alternates: JSON.parse(i.alternate_emails || '[]') };
    run("UPDATE inbound SET classification = 'left_company' WHERE id = ?", i.id);
    const actions = addressIsGone(msg, cls, i.contact_id, settings);
    run('UPDATE inbound SET actions = ? WHERE id = ?', actions.join('; '), i.id);
    logEvent('auto_action', { messageId: msg.id, contactId: msg.contact_id, detail: actions.join('; ') });
    n++;
  }
  return n;
}

/** Create contacts for alternates named in an auto-reply and queue the outreach to them. */
function reachAlternates(msg, cls, settings, reason) {
  const original = msg.contact_id ? get('SELECT * FROM contacts WHERE id = ?', msg.contact_id) : null;
  const company = original?.company_id ? get('SELECT * FROM companies WHERE id = ?', original.company_id) : null;
  const actions = [];
  const origDomain = msg.to_email.split('@')[1];
  // Prefer people at the same company; take the top 2 at most so a signature full of
  // addresses doesn't fan out to the whole org.
  const picks = cls.alternates
    .filter((a) => a.email.split('@')[1] === origDomain || (company?.domain && a.email.endsWith(`@${company.domain}`)) || a.score >= 3)
    .slice(0, 2);
  for (const alt of picks) {
    const { first, last } = splitName(alt.name || '');
    const res = upsertContact({
      email: alt.email,
      contact: { first_name: first, last_name: last, full_name: alt.name || '' },
      company: company ? { name: company.name, website: company.domain } : {},
      extra: {
        referred_by_name: original?.full_name || original?.first_name || '',
        referred_by_email: msg.to_email,
        referral_reason: reason,
      },
    }, { source: `auto-reply from ${msg.to_email}`, referredBy: original?.id ?? null });
    if (res.error) continue;
    const tpl = Number(settings.referral_template_id) || msg.template_id;
    try {
      const r = enqueue({
        contactIds: [res.id], templateId: tpl, accountId: msg.account_id, kind: 'referral', parentId: msg.id,
        campaignName: 'Referrals from auto-replies',
        ...(tpl ? {} : { subject: msg.subject, body: msg.body }),
      });
      actions.push(r.queued ? `queued email to alternate ${alt.email}` : `alternate ${alt.email} skipped (${r.skipped[0]?.reason})`);
    } catch (e) { actions.push(`alternate ${alt.email} not emailed: ${e.message}`); }
  }
  return actions;
}

// ---- IMAP polling

const busy = new Set();

export async function pollAccount(account) {
  if (!account.imap_host || busy.has(account.id)) return { skipped: true };
  busy.add(account.id);
  let auth;
  try { auth = await imapAuth(account); } catch (e) {
    busy.delete(account.id);
    run('UPDATE mail_accounts SET imap_error = ?, imap_last_check = datetime(\'now\') WHERE id = ?', e.message, account.id);
    return { error: e.message };
  }
  const client = new ImapFlow({
    host: account.imap_host,
    port: Number(account.imap_port) || 993,
    secure: account.imap_secure == null ? true : !!account.imap_secure,
    auth,
    logger: false,
    tls: process.env.SMTP_ALLOW_SELF_SIGNED === '1' ? { rejectUnauthorized: false } : undefined,
  });
  let processed = 0;
  try {
    await client.connect();
    const box = await client.mailboxOpen(account.imap_mailbox || 'INBOX', { readOnly: true });
    let lastUid = Number(account.imap_last_uid) || 0;
    if (account.imap_uidvalidity && String(box.uidValidity) !== account.imap_uidvalidity) lastUid = 0;

    let range;
    if (lastUid === 0) {
      // First run: look back to when the account was added (minus a day), not the whole mailbox.
      const since = new Date(`${account.created_at.replace(' ', 'T')}Z`);
      since.setDate(since.getDate() - 1);
      const uids = await client.search({ since }, { uid: true });
      range = uids.length ? uids : null;
    } else {
      range = `${lastUid + 1}:*`;
    }
    let maxUid = lastUid;
    if (range) {
      for await (const m of client.fetch(range, { uid: true, source: true }, { uid: true })) {
        if (m.uid <= lastUid) continue;
        maxUid = Math.max(maxUid, m.uid);
        try {
          const parsed = await simpleParser(m.source);
          if (handleInbound(parsed, m.source.toString('utf8'), account)) processed++;
        } catch (e) {
          console.error(`[inbox] failed to process uid ${m.uid}:`, e.message);
        }
      }
    }
    if (maxUid === 0) maxUid = Math.max(0, (box.uidNext || 1) - 1);
    run("UPDATE mail_accounts SET imap_last_uid = ?, imap_uidvalidity = ?, imap_last_check = datetime('now'), imap_error = NULL WHERE id = ?",
      maxUid, String(box.uidValidity), account.id);
    return { processed };
  } catch (e) {
    run("UPDATE mail_accounts SET imap_error = ?, imap_last_check = datetime('now') WHERE id = ?", String(e.responseText || e.message).slice(0, 300), account.id);
    throw e;
  } finally {
    busy.delete(account.id);
    try { await client.logout(); } catch { /* ignore */ }
  }
}

export async function pollAll() {
  const accounts = all("SELECT * FROM mail_accounts WHERE active = 1 AND imap_host IS NOT NULL AND imap_host != ''");
  const out = {};
  for (const a of accounts) {
    try { out[a.id] = await pollAccount(a); } catch (e) { out[a.id] = { error: e.message }; }
  }
  return out;
}

export function startInboxWorker(intervalMs = 120000) {
  const tick = () => pollAll().catch((e) => console.error('[inbox]', e));
  setTimeout(tick, 5000).unref();
  const t = setInterval(tick, intervalMs);
  t.unref();
  return t;
}
