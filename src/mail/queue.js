import { all, get, run, tx, logEvent, getSettings } from '../db.js';
import { token } from '../crypto.js';
import { sendQueued, isSuppressed } from './sender.js';
import { markContactStatus } from './lifecycle.js';
import { recipientProvider } from './mx.js';
import { capBucket, dailyAllowance, inSendWindow, nextDelayMs, providerCap, simulate } from './pacing.js';

function primaryDomainAccounts() {
  const st = getSettings();
  const primary = String(st.primary_domain || '').toLowerCase().trim();
  if (!primary || st.protect_primary_domain !== '1') return new Set();
  return new Set(all('SELECT id, from_email FROM mail_accounts').filter((a) => a.from_email.toLowerCase().endsWith(`@${primary}`)).map((a) => a.id));
}

/** Active accounts that may send outreach (primary-domain accounts excluded when protected, if others exist). */
export function outreachAccounts() {
  const active = all('SELECT * FROM mail_accounts WHERE active = 1 ORDER BY id');
  const protectedIds = primaryDomainAccounts();
  const safe = active.filter((a) => !protectedIds.has(a.id));
  return safe.length ? safe : active;
}

export function defaultAccount() {
  return outreachAccounts()[0];
}

/**
 * Queue a template to many contacts in one go ("one click send").
 * accountId: an account id, 'rotate' (spread over all outreach accounts), or null (default account).
 * Skips suppressed (bounced / unsubscribed / blocked) addresses and, unless allowRepeat,
 * contacts who already received this template.
 */
export function enqueue({
  contactIds, templateId, accountId = null, campaignName = null, listId = null, kind = 'initial',
  parentId = null, scheduledAt = null, allowRepeat = false, subject = null, body = null,
}) {
  const template = templateId ? get('SELECT * FROM templates WHERE id = ?', templateId) : null;
  if (!template && !(subject && body)) throw new Error('Choose an email template');
  const pool = accountId === 'rotate' ? outreachAccounts() : [accountId ? get('SELECT * FROM mail_accounts WHERE id = ?', accountId) : defaultAccount()].filter(Boolean);
  if (!pool.length) throw new Error('Add a sending (SMTP) account in Settings first');
  const account = pool[0];
  // Rotation is "sticky" per company domain: everyone at one company hears from the same sender.
  const byDomain = new Map();
  let rr = 0;
  const pick = (email) => {
    if (pool.length === 1) return pool[0];
    const d = email.split('@')[1];
    if (!byDomain.has(d)) byDomain.set(d, pool[rr++ % pool.length]);
    return byDomain.get(d);
  };

  return tx(() => {
    const c = run('INSERT INTO campaigns (name, template_id, account_id, list_id) VALUES (?, ?, ?, ?)',
      campaignName || `${template?.name || subject} · ${new Date().toISOString().slice(0, 16).replace('T', ' ')}`,
      template?.id ?? null, pool.length > 1 ? null : account.id, listId);
    const campaignId = Number(c.lastInsertRowid);
    const result = { campaign_id: campaignId, queued: 0, skipped: [], accounts: pool.map((a) => a.from_email) };
    const ids = [...new Set(contactIds.map(Number))];
    for (const id of ids) {
      const contact = get(`SELECT c.id, c.email, c.status, co.name company_name, m.name manager_name,
          (co.stage = 'active' OR co.account_manager_id IS NOT NULL) managed
        FROM contacts c LEFT JOIN companies co ON co.id = c.company_id LEFT JOIN team_members m ON m.id = co.account_manager_id WHERE c.id = ?`, id);
      if (!contact) continue;
      if (contact.managed) {
        result.skipped.push({ id, email: contact.email, reason: `active account${contact.manager_name ? ` (handled by ${contact.manager_name})` : ''}` });
        continue;
      }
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
      token(), campaignId, id, pick(contact.email).id, template?.id ?? null, parentId, kind, contact.email, subject, body, scheduledAt);
      if (contact.status === 'new') run("UPDATE contacts SET status='queued' WHERE id = ?", id);
      result.queued++;
    }
    logEvent('campaign_queued', { detail: { campaign_id: campaignId, queued: result.queued, skipped: result.skipped.length } });
    if (!result.queued) run('DELETE FROM campaigns WHERE id = ?', campaignId);
    return result;
  });
}

// ---- Worker: drains the queue with human-like pacing. Per account it respects
// the send window, the warm-up allowance, a random gap between emails, and an hourly cap per
// recipient provider (Microsoft / Google / other). Throttle answers pause the account.

const nextAt = new Map();
let running = false;

export function resetPacing() { nextAt.clear(); }

function hourlyByBucket(accountId) {
  const out = { microsoft: 0, google: 0, other: 0 };
  for (const r of all("SELECT provider, COUNT(*) n FROM messages WHERE account_id = ? AND sent_at >= datetime('now', '-1 hour') GROUP BY provider", accountId)) {
    out[capBucket(r.provider)] += r.n;
  }
  return out;
}

/** Pause an account whose recent bounce rate says the list (or the domain) has a problem. */
function checkBounceRate(acc) {
  const limit = Number(getSettings().bounce_pause_rate) || 0.08;
  const recent = all("SELECT label FROM messages WHERE account_id = ? AND sent_at IS NOT NULL ORDER BY sent_at DESC LIMIT 50", acc.id);
  if (recent.length < 20) return false;
  const bad = recent.filter((m) => m.label === 'bounced' || m.label === 'blocked').length;
  if (bad / recent.length <= limit) return false;
  pauseAccount(acc.id, 24 * 60, `Bounce rate ${Math.round((bad / recent.length) * 100)}% on the last ${recent.length} emails. Clean the list before resuming.`);
  return true;
}

export function pauseAccount(id, minutes, reason) {
  run("UPDATE mail_accounts SET paused_until = datetime('now', ?), pause_reason = ? WHERE id = ?", `+${Math.round(minutes)} minutes`, reason, id);
  logEvent('account_paused', { detail: { account_id: id, minutes, reason } });
}

export async function processQueue({ maxPerTick = 50 } = {}) {
  if (running) return 0;
  running = true;
  let sent = 0;
  try {
    // Nothing is mid-send when a tick starts, so any "sending" row is left over from a crash.
    run("UPDATE messages SET status='queued' WHERE status='sending'");
    const orphan = defaultAccount();
    if (orphan) run("UPDATE messages SET account_id = ? WHERE status='queued' AND account_id IS NULL", orphan.id);

    let progress = true;
    while (progress && sent < maxPerTick) {
      progress = false;
      for (const acc of all("SELECT * FROM mail_accounts WHERE active = 1 AND (paused_until IS NULL OR paused_until <= datetime('now'))")) {
        if (sent >= maxPerTick) break;
        if ((nextAt.get(acc.id) || 0) > Date.now()) continue;
        if (!inSendWindow(acc)) continue;
        const today = get("SELECT COUNT(*) n FROM messages WHERE account_id = ? AND sent_at >= datetime('now', '-1 day')", acc.id).n;
        if (today >= dailyAllowance(acc)) continue;
        if (checkBounceRate(acc)) continue;

        const hourly = hourlyByBucket(acc.id);
        const candidates = all(`SELECT * FROM messages WHERE status='queued' AND account_id = ? AND scheduled_at <= datetime('now')
                                ORDER BY scheduled_at, id LIMIT 40`, acc.id);
        let msg = null;
        for (const c of candidates) {
          const provider = c.provider || await recipientProvider(c.to_email);
          if (!c.provider) run('UPDATE messages SET provider = ? WHERE id = ?', provider, c.id);
          if (hourly[capBucket(provider)] < providerCap(acc, provider)) { msg = { ...c, provider }; break; }
        }
        if (!msg) continue;

        if (!acc.warmup_started_at) run("UPDATE mail_accounts SET warmup_started_at = datetime('now') WHERE id = ?", acc.id);
        nextAt.set(acc.id, Date.now() + nextDelayMs(acc));
        const r = await sendQueued(msg);
        if (msg.contact_id) markContactStatus(msg.contact_id);
        if (r === 'sent') sent++;
        progress = true;
      }
    }
  } finally {
    running = false;
  }
  return sent;
}

/** Rough "when will this finish" for the send dialog. */
export function estimate(count, accountIds) {
  const accs = accountIds.map((id) => get('SELECT * FROM mail_accounts WHERE id = ?', id)).filter(Boolean);
  if (!accs.length || !count) return null;
  const share = Math.ceil(count / accs.length);
  const runs = accs.map((a) => simulate(a, { count: share, alreadySentDays: a.warmup_started_at ? Math.floor((Date.now() - new Date(`${a.warmup_started_at.replace(' ', 'T')}Z`)) / 864e5) : 0 }));
  const finish = new Date(Math.max(...runs.map((r) => r.finish.getTime())));
  return { finish: finish.toISOString(), days: Math.max(...runs.map((r) => r.days)) };
}

export function startQueueWorker(intervalMs = 2000) {
  const t = setInterval(() => processQueue().catch((e) => console.error('[queue]', e)), intervalMs);
  t.unref();
  return t;
}
