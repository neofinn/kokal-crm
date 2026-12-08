import { all, get, run, tx, logEvent, getSettings } from '../db.js';

/**
 * Outreach labels, in order of how "far" a conversation has progressed. A message's label
 * only moves forward (an open never overwrites a reply), except where noted.
 *
 *  queued           waiting in the send queue
 *  sent             delivered to the recipient's mail server
 *  ignored          sent N days ago, never opened                       (automatic, see sweep)
 *  opened           tracking pixel loaded
 *  opened_no_reply  opened, but no reply after N days ("opened & ignored/deleted")  (automatic)
 *  clicked          a tracked link was clicked
 *  auto_reply       automatic reply / out-of-office received
 *  left_company     auto-reply says the person no longer works there
 *  replied          a human replied
 *  unsubscribed     unsubscribe link / "remove me" reply
 *  bounced          hard bounce: address doesn't exist
 *  blocked          rejected as spam / by policy / blocklisted
 *  failed           could not be sent (SMTP/config error)
 */
export const LABELS = ['queued', 'sent', 'ignored', 'opened', 'opened_no_reply', 'clicked', 'auto_reply', 'left_company',
  'replied', 'unsubscribed', 'bounced', 'blocked', 'failed', 'cancelled'];

const RANK = {
  queued: 0, cancelled: 0, sent: 1, ignored: 2, opened: 3, opened_no_reply: 4, clicked: 5, auto_reply: 6, left_company: 7,
  replied: 8, unsubscribed: 9, bounced: 9, blocked: 9, failed: 9,
};

// Contact statuses a user set by hand; automatic tracking won't overwrite these
// (except for terminal delivery problems).
const STICKY = new Set(['interested', 'not_interested', 'do_not_contact', 'meeting_booked', 'customer']);
const TERMINAL = new Set(['bounced', 'blocked', 'unsubscribed']);

export function rank(label) { return RANK[label] ?? 0; }

/** Apply an outcome label to a sent message (only moves forward). Returns true if changed. */
export function applyLabel(messageId, label, { detail = null, force = false } = {}) {
  return tx(() => {
    const m = get('SELECT * FROM messages WHERE id = ?', messageId);
    if (!m) return false;
    const stamp = {
      replied: 'replied_at', bounced: 'bounced_at', blocked: 'bounced_at',
    }[label];
    if (stamp && !m[stamp]) run(`UPDATE messages SET ${stamp} = datetime('now') WHERE id = ?`, m.id);

    const changed = force || rank(label) > rank(m.label);
    if (changed) run('UPDATE messages SET label = ? WHERE id = ?', label, m.id);
    logEvent(label, { messageId: m.id, contactId: m.contact_id, detail });

    if (TERMINAL.has(label)) {
      run('INSERT OR IGNORE INTO suppressions (email, reason) VALUES (?, ?)', m.to_email, label);
      cancelQueued({ email: m.to_email }, `recipient ${label}`);
    }
    if (label === 'replied' && m.contact_id) {
      cancelQueued({ contactId: m.contact_id }, 'contact replied');
    }
    if (m.contact_id) markContactStatus(m.contact_id);
    return changed;
  });
}

export function cancelQueued({ contactId = null, email = null }, reason) {
  const where = contactId ? 'contact_id = ?' : 'to_email = ?';
  return run(`UPDATE messages SET status='cancelled', label='cancelled', error=? WHERE status='queued' AND ${where}`,
    `Cancelled: ${reason}`, contactId ?? email).changes;
}

/** Recompute a contact's pipeline status from its messages. */
export function markContactStatus(contactId) {
  const c = get('SELECT id, status, email FROM contacts WHERE id = ?', contactId);
  if (!c) return;
  const labels = all("SELECT label FROM messages WHERE contact_id = ? AND status NOT IN ('cancelled')", contactId).map((r) => r.label);
  let best = null;
  for (const l of labels) if (!best || rank(l) > rank(best)) best = l;
  let status = !best ? 'new' : best === 'sent' ? 'contacted' : best === 'queued' ? 'queued' : best;
  if (get('SELECT reason FROM suppressions WHERE email = ?', c.email)) {
    const s = get('SELECT reason FROM suppressions WHERE email = ?', c.email).reason;
    if (TERMINAL.has(s)) status = s;
  }
  if (STICKY.has(c.status) && !TERMINAL.has(status)) return;
  if (c.status === 'left_company' && !TERMINAL.has(status) && status !== 'replied') return;
  if (status !== c.status) run("UPDATE contacts SET status = ?, updated_at = datetime('now') WHERE id = ?", status, contactId);
}

/** Time-based labels: ignored (never opened) and opened_no_reply. Run periodically. */
export function sweep(now = new Date()) {
  const s = getSettings();
  const ignoreDays = Math.max(1, Number(s.ignore_after_days) || 5);
  const noReplyDays = Math.max(1, Number(s.no_reply_after_days) || 4);
  const nowIso = now.toISOString().replace('T', ' ').slice(0, 19);
  return tx(() => {
    const ignored = all(`SELECT id, contact_id FROM messages WHERE status='sent' AND label='sent'
      AND sent_at <= datetime(?, ?)`, nowIso, `-${ignoreDays} days`);
    const noReply = all(`SELECT id, contact_id FROM messages WHERE status='sent' AND label='opened'
      AND sent_at <= datetime(?, ?)`, nowIso, `-${noReplyDays} days`);
    for (const m of ignored) {
      run("UPDATE messages SET label='ignored' WHERE id = ?", m.id);
      logEvent('ignored', { messageId: m.id, contactId: m.contact_id, detail: `no open after ${ignoreDays} days` });
    }
    for (const m of noReply) {
      run("UPDATE messages SET label='opened_no_reply' WHERE id = ?", m.id);
      logEvent('opened_no_reply', { messageId: m.id, contactId: m.contact_id, detail: `opened, no reply after ${noReplyDays} days` });
    }
    const contacts = new Set([...ignored, ...noReply].map((m) => m.contact_id).filter(Boolean));
    for (const id of contacts) markContactStatus(id);
    return { ignored: ignored.length, opened_no_reply: noReply.length };
  });
}
