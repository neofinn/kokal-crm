import { all, get, run, tx, logEvent } from '../db.js';
import { token } from '../crypto.js';
import { sendQueued, isSuppressed } from './sender.js';
import { markContactStatus } from './lifecycle.js';

export function defaultAccount() {
  return get('SELECT * FROM mail_accounts WHERE active = 1 ORDER BY id LIMIT 1');
}

/**
 * Queue a template to many contacts in one go ("one click send").
 * Skips suppressed (bounced / unsubscribed / blocked) addresses and, unless allowRepeat,
 * contacts who already received this template.
 */
export function enqueue({
  contactIds, templateId, accountId = null, campaignName = null, listId = null, kind = 'initial',
  parentId = null, scheduledAt = null, allowRepeat = false, subject = null, body = null,
}) {
  const template = templateId ? get('SELECT * FROM templates WHERE id = ?', templateId) : null;
  if (!template && !(subject && body)) throw new Error('Choose an email template');
  const account = accountId ? get('SELECT * FROM mail_accounts WHERE id = ?', accountId) : defaultAccount();
  if (!account) throw new Error('Add a sending (SMTP) account in Settings first');

  return tx(() => {
    const c = run('INSERT INTO campaigns (name, template_id, account_id, list_id) VALUES (?, ?, ?, ?)',
      campaignName || `${template?.name || subject} · ${new Date().toISOString().slice(0, 16).replace('T', ' ')}`,
      template?.id ?? null, account.id, listId);
    const campaignId = Number(c.lastInsertRowid);
    const result = { campaign_id: campaignId, queued: 0, skipped: [] };
    const ids = [...new Set(contactIds.map(Number))];
    for (const id of ids) {
      const contact = get('SELECT id, email, status FROM contacts WHERE id = ?', id);
      if (!contact) continue;
      if (isSuppressed(contact.email) || ['bounced', 'blocked', 'unsubscribed', 'do_not_contact'].includes(contact.status)) {
        result.skipped.push({ id, email: contact.email, reason: contact.status === 'new' ? 'suppressed' : contact.status });
        continue;
      }
      if (!allowRepeat && template && get(`SELECT 1 FROM messages WHERE contact_id = ? AND template_id = ?
          AND status IN ('queued','sending','sent')`, id, template.id)) {
        result.skipped.push({ id, email: contact.email, reason: 'already sent this template' });
        continue;
      }
      run(`INSERT INTO messages (token, campaign_id, contact_id, account_id, template_id, parent_id, kind, to_email, subject, body, scheduled_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, COALESCE(?, datetime('now')))`,
      token(), campaignId, id, account.id, template?.id ?? null, parentId, kind, contact.email, subject, body, scheduledAt);
      if (contact.status === 'new') run("UPDATE contacts SET status='queued' WHERE id = ?", id);
      result.queued++;
    }
    logEvent('campaign_queued', { detail: { campaign_id: campaignId, queued: result.queued, skipped: result.skipped.length } });
    if (!result.queued) run('DELETE FROM campaigns WHERE id = ?', campaignId);
    return result;
  });
}

// ---- Worker: drains the queue while respecting each account's per-minute and daily limits.

const lastSendAt = new Map();
let running = false;

export async function processQueue({ maxPerTick = 50 } = {}) {
  if (running) return 0;
  running = true;
  let sent = 0;
  try {
    // Nothing is mid-send when a tick starts, so any "sending" row is left over from a crash.
    run("UPDATE messages SET status='queued' WHERE status='sending'");
    const accounts = all('SELECT * FROM mail_accounts WHERE active = 1');
    for (const acc of accounts) {
      const today = get("SELECT COUNT(*) n FROM messages WHERE account_id = ? AND sent_at >= datetime('now', '-1 day')", acc.id).n;
      let budget = Math.max(0, acc.daily_limit - today);
      const gapMs = 60000 / Math.max(1, acc.per_minute);
      while (budget > 0 && sent < maxPerTick) {
        const since = Date.now() - (lastSendAt.get(acc.id) || 0);
        if (since < gapMs) break; // next tick will continue
        const msg = get(`SELECT * FROM messages WHERE status='queued' AND account_id = ? AND scheduled_at <= datetime('now')
                         ORDER BY scheduled_at, id LIMIT 1`, acc.id);
        if (!msg) break;
        lastSendAt.set(acc.id, Date.now());
        const r = await sendQueued(msg);
        if (msg.contact_id) markContactStatus(msg.contact_id);
        if (r === 'sent') { sent++; budget--; }
      }
    }
    // Messages whose account was deleted: reassign to default account.
    const orphan = defaultAccount();
    if (orphan) run("UPDATE messages SET account_id = ? WHERE status='queued' AND account_id IS NULL", orphan.id);
  } finally {
    running = false;
  }
  return sent;
}

export function startQueueWorker(intervalMs = 2000) {
  const t = setInterval(() => processQueue().catch((e) => console.error('[queue]', e)), intervalMs);
  t.unref();
  return t;
}
