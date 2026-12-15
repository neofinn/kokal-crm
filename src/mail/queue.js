import { all, get, run, tx, logEvent, getSettings, wsKey, sqlTime } from '../db.js';
import { token } from '../crypto.js';
import { FREE_DOMAINS } from '../util.js';
import { sendQueued, isSuppressed } from './sender.js';
import { connectionRoom, myTurn, takeTurn } from './direct.js';
import { sendGate, verifyMode } from '../verify.js';
import { markContactStatus } from './lifecycle.js';
import { recipientProvider } from './mx.js';
import { capBucket, dailyAllowance, nextDelayMs, providerCap, simulate, shiftFrom, inShift, scheduleInShift } from './pacing.js';
import { guessTimeZone, isTimeZone } from '../timezones.js';

/**
 * A main-domain mailbox: marked 'main', or its address is on the main domain itself
 * (you@acme.com, not hello@go.acme.com). These are never used for outreach, with no
 * fallback: they only send manual replies and team notes.
 */
export function isMainAccount(acc, settings = getSettings()) {
  if (!acc) return false;
  if (acc.role === 'main') return true;
  const primary = String(settings.primary_domain || '').toLowerCase().trim();
  return !!primary && String(acc.from_email || '').toLowerCase().endsWith(`@${primary}`);
}

/** Active sending-subdomain mailboxes that may send outreach. */
export function outreachAccounts() {
  const s = getSettings();
  return all("SELECT * FROM mail_accounts WHERE active = 1 AND role = 'outreach' ORDER BY id").filter((a) => !isMainAccount(a, s));
}

export function defaultAccount() {
  return outreachAccounts()[0];
}

/** The main-domain mailbox used for manual replies (and team notes), if one is set up. */
export function mainAccount() {
  const s = getSettings();
  const accs = all('SELECT * FROM mail_accounts WHERE active = 1 ORDER BY id');
  return accs.find((a) => a.role === 'main') || accs.find((a) => a.role === 'outreach' && isMainAccount(a, s)) || null;
}

// ---- Sending hours

/**
 * Your office's time zone, and where it came from: set by hand in Settings → Sending hours, else
 * worked out from your office location (or the postal address in your emails), else your mailboxes'.
 */
export function officeZone(s = getSettings()) {
  if (isTimeZone(s.shift_timezone)) return { tz: s.shift_timezone, from: 'manual' };
  if (s.office_location && isTimeZone(s.office_location_tz)) return { tz: s.office_location_tz, from: 'office' };
  for (const [key, from] of [['office_location', 'office'], ['physical_address', 'address']]) {
    const g = s[key] && guessTimeZone({ location: s[key] });
    if (g) return { tz: g.tz, from };
  }
  const acc = get("SELECT timezone FROM mail_accounts WHERE role = 'outreach' AND timezone IS NOT NULL AND timezone != 'UTC' ORDER BY id LIMIT 1");
  return acc?.timezone ? { tz: acc.timezone, from: 'mailbox' } : { tz: 'UTC', from: 'default' };
}
export const officeTimeZone = (s = getSettings()) => officeZone(s).tz;
export const currentShift = (s = getSettings()) => shiftFrom(s, officeTimeZone(s));

/**
 * A company's time zone: the one saved on it, else worked out from its office location (or its
 * website's country domain) and saved, so it shows on the company page and can be corrected there.
 */
export function companyTimeZone(companyId) {
  const co = companyId ? get('SELECT id, timezone, location, website, domain FROM companies WHERE id = ?', companyId) : null;
  if (!co) return null;
  if (isTimeZone(co.timezone)) return co.timezone;
  const contact = get(`SELECT city, state, country, location FROM contacts WHERE company_id = ?
    AND (country IS NOT NULL OR city IS NOT NULL OR location IS NOT NULL) ORDER BY id LIMIT 1`, co.id) || {};
  const g = guessTimeZone({ location: co.location, ...contact, website: co.website || co.domain })
    || guessTimeZone({ location: co.location, website: co.website || co.domain });
  if (g) run('UPDATE companies SET timezone = ?, timezone_from = ? WHERE id = ?', g.tz, g.from, co.id);
  return g?.tz || null;
}

/** The time zone to send to this contact in: their company's, else their own location's, else your office's. */
export function recipientTimeZone(contact, shift) {
  if (!shift.byRecipient) return shift.tz;
  return companyTimeZone(contact.company_id)
    || guessTimeZone({ city: contact.city, state: contact.state, country: contact.country, location: contact.location, email: contact.email })?.tz
    || shift.tz;
}

const fromSql = (s) => new Date(`${String(s).replace(' ', 'T').replace(/Z?$/, 'Z')}`);

const isPaused = (a) =>!!(a.paused_until && new Date(`${a.paused_until.replace(' ', 'T')}Z`) > new Date());

/**
 * Room left on each mailbox: today's allowance (warm-up aware) minus what it already sent
 * today and what is already queued for it. Rotation always hands the next company to the
 * mailbox with the most room, so no single subdomain runs hot.
 */
function mailboxLoad(pool) {
  const load = new Map();
  for (const a of pool) {
    const used = get(`SELECT
        (SELECT COUNT(*) FROM messages WHERE account_id = ? AND sent_at >= date('now')) +
        (SELECT COUNT(*) FROM messages WHERE account_id = ? AND status IN ('queued','sending')) n`, a.id, a.id).n;
    load.set(a.id, { allowance: Math.max(1, dailyAllowance(a)), used, paused: isPaused(a) });
  }
  return load;
}

/**
 * Spread the queued emails over every sending subdomain that can send, e.g. after new subdomains were added:
 * emails queued earlier were all given to the old ones. Each subdomain gets a share in proportion to what it
 * may send a day (warm-up included), so all of them finish about together. Everyone at one company stays with
 * one sender, and a company that already heard from a sender stays with it. Follow-ups in a thread stay put.
 * Returns { moved, senders: [{ email, before, after }] }.
 */
export function rebalanceQueue() {
  const ready = (a) => !(a.pause_manual && isPaused(a))
    && !get("SELECT 1 FROM sending_domains WHERE domain = ? AND dkim_waiting = 1", String(a.from_email).split('@')[1] || '');
  const pool = outreachAccounts().filter(ready);
  if (!pool.length) throw new Error('No sending subdomain can send right now');
  const inPool = new Set(pool.map((a) => a.id));
  const msgs = all("SELECT id, account_id, to_email FROM messages WHERE status IN ('queued', 'held') AND parent_id IS NULL ORDER BY scheduled_at, id");
  const before = new Map(pool.map((a) => [a.id, 0]));
  for (const m of msgs) if (before.has(m.account_id)) before.set(m.account_id, before.get(m.account_id) + 1);
  const keyOf = (email) => { const e = String(email).toLowerCase(); const d = e.split('@')[1] || e; return FREE_DOMAINS.has(d) ? e : d; };
  const groups = new Map();
  for (const m of msgs) { const k = keyOf(m.to_email); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(m); }
  const allowance = new Map(pool.map((a) => [a.id, Math.max(1, dailyAllowance(a))]));
  const load = new Map(pool.map((a) => [a.id, 0]));
  const target = new Map();
  const free = [];
  for (const [k, list] of groups) {
    // A company that already got an email keeps its sender (if that sender can still send).
    const prior = get(`SELECT account_id FROM messages WHERE sent_at IS NOT NULL AND (lower(to_email) = ? OR lower(to_email) LIKE ?)
      ORDER BY sent_at DESC LIMIT 1`, k, k.includes('@') ? k : `%@${k}`);
    if (prior && inPool.has(prior.account_id)) { target.set(k, prior.account_id); load.set(prior.account_id, load.get(prior.account_id) + list.length); } else free.push([k, list]);
  }
  free.sort((a, b) => b[1].length - a[1].length);
  for (const [k, list] of free) {
    let best = null;
    for (const a of pool) {
      const score = (load.get(a.id) + list.length) / allowance.get(a.id);
      if (!best || score < best.score || (score === best.score && list.some((m) => m.account_id === a.id))) best = { id: a.id, score };
    }
    target.set(k, best.id);
    load.set(best.id, load.get(best.id) + list.length);
  }
  let moved = 0;
  tx(() => {
    for (const [k, list] of groups) {
      const to = target.get(k);
      for (const m of list) if (m.account_id !== to) { run('UPDATE messages SET account_id = ? WHERE id = ?', to, m.id); moved++; }
    }
  });
  resetPacing();
  logEvent('queue_rebalanced', { detail: `${moved} emails moved over ${pool.length} subdomains` });
  return { moved, senders: pool.map((a) => ({ email: a.from_email, before: before.get(a.id), after: load.get(a.id) })) };
}

/**
 * Queue a template to many contacts in one go ("one click send").
 * accountId: an account id, 'rotate' (spread over all outreach accounts), or null (default account).
 * Skips suppressed (bounced / unsubscribed / blocked) addresses and, unless allowRepeat,
 * contacts who already received this template.
 */
export function enqueue({
  contactIds, templateId, accountId = null, campaignName = null, listId = null, kind = 'initial',
  parentId = null, scheduledAt = null, allowRepeat = false, subject = null, body = null, anyTime = false,
}) {
  const template = templateId ? get('SELECT * FROM templates WHERE id = ?', templateId) : null;
  if (!template && !(subject && body)) throw new Error('Choose an email template');
  // No account given means rotate across every sending subdomain.
  const rotate = accountId === 'rotate' || accountId == null;
  const chosen = rotate ? null : get('SELECT * FROM mail_accounts WHERE id = ?', accountId);
  if (chosen && isMainAccount(chosen)) throw new Error(`${chosen.from_email} is on your main domain. Kokal never sends outreach from it: use a sending subdomain.`);
  const pool = rotate ? outreachAccounts() : [chosen].filter(Boolean);
  if (!pool.length) throw new Error('Set up your sending subdomains first (Email setup)');
  const account = pool[0];
  // Rotation is "sticky" per company domain (everyone at one company hears from the same
  // sender) and load-balanced: each new company goes to the mailbox with the most room today.
  const byDomain = new Map();
  const load = pool.length > 1 ? mailboxLoad(pool) : null;
  const pick = (email) => {
    if (pool.length === 1) return pool[0];
    const dom = email.split('@')[1];
    const d = FREE_DOMAINS.has(dom) ? email : dom;   // gmail.com etc. is not one company
    if (!byDomain.has(d)) {
      const best = [...pool].sort((x, y) => {
        const a = load.get(x.id); const b = load.get(y.id);
        return (a.paused - b.paused) || (a.used / a.allowance - b.used / b.allowance) || (a.used - b.used);
      })[0];
      byDomain.set(d, best);
    }
    const acc = byDomain.get(d);
    load.get(acc.id).used++;
    return acc;
  };

  return tx(() => {
    const c = run('INSERT INTO campaigns (name, template_id, account_id, list_id) VALUES (?, ?, ?, ?)',
      campaignName || `${template?.name || subject} · ${new Date().toISOString().slice(0, 16).replace('T', ' ')}`,
      template?.id ?? null, pool.length > 1 ? null : account.id, listId);
    const campaignId = Number(c.lastInsertRowid);
    const result = { campaign_id: campaignId, queued: 0, later: 0, skipped: [], accounts: pool.map((a) => a.from_email) };
    const shift = currentShift();
    const notBefore = scheduledAt ? fromSql(scheduledAt) : new Date(Math.floor(Date.now() / 1000) * 1000);
    const ids = [...new Set(contactIds.map(Number))];
    for (const id of ids) {
      const contact = get(`SELECT c.id, c.email, c.status, c.company_id, c.city, c.state, c.country, c.location, co.name company_name, m.name manager_name,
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
      // Inside the recipient's sending hours, in their own time zone.
      const tz = recipientTimeZone(contact, shift);
      // Send now: as soon as the pace and warm-up limits allow, sending hours or not.
      const when = anyTime ? notBefore : scheduleInShift(shift, tz, notBefore);
      run(`INSERT INTO messages (token, campaign_id, contact_id, account_id, template_id, parent_id, kind, to_email, subject, body, scheduled_at, recipient_tz, any_time)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      token(), campaignId, id, pick(contact.email).id, template?.id ?? null, parentId, kind, contact.email, subject, body, sqlTime(when), tz, anyTime ? 1 : 0);
      if (when > notBefore) result.later++;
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

const nextAt = new Map();      // `${workspace}:${account}` → earliest next send
const lastTurn = new Map();    // `${workspace}:${account}` → when it last sent (subdomains take turns, longest-waiting first)
const running = new Set();     // workspaces whose queue is being processed

export function resetPacing() { nextAt.clear(); lastTurn.clear(); }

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
  // Only emails sent since the last pause count, so a resumed account isn't paused again for the same bounces.
  const recent = all("SELECT label FROM messages WHERE account_id = ? AND sent_at IS NOT NULL AND (? IS NULL OR sent_at > ?) ORDER BY sent_at DESC LIMIT 50",
    acc.id, acc.paused_at || null, acc.paused_at || null);
  if (recent.length < 20) return false;
  const bad = recent.filter((m) => m.label === 'bounced' || m.label === 'blocked').length;
  if (bad / recent.length <= limit) return false;
  pauseAccount(acc.id, 24 * 60, `Bounce rate ${Math.round((bad / recent.length) * 100)}% on the last ${recent.length} emails. Clean the list before resuming.`);
  return true;
}

/** How long an automatic pause lasts at most (Settings → resume_after_minutes, 5 by default). */
export function resumeAfterMinutes(st = getSettings()) {
  const n = Math.round(Number(st.resume_after_minutes));
  return n >= 1 ? Math.min(n, 7 * 24 * 60) : 5;
}

/** An automatic pause: it ends by itself after at most resume_after_minutes. */
export function pauseAccount(id, minutes, reason, extra = {}) {
  const m = Math.max(1, Math.min(Math.round(minutes), resumeAfterMinutes()));
  run("UPDATE mail_accounts SET paused_until = datetime('now', ?), paused_at = datetime('now'), pause_reason = ?, pause_manual = 0 WHERE id = ?", `+${m} minutes`, reason, id);
  logEvent('account_paused', { messageId: extra.messageId, contactId: extra.contactId, detail: { account_id: id, minutes: m, reason } });
  return m;
}

/** Paused by a person: no end time, until someone presses Resume. */
export function pauseByHand(id, who) {
  run("UPDATE mail_accounts SET paused_until = datetime('now', '+100 years'), paused_at = datetime('now'), pause_reason = ?, pause_manual = 1 WHERE id = ?",
    who ? `Paused by ${who}` : 'Paused by hand', id);
  logEvent('account_paused', { detail: { account_id: id, manual: true, by: who || null } });
}

export function resumeAccount(id) {
  run('UPDATE mail_accounts SET paused_until = NULL, pause_reason = NULL, pause_manual = 0 WHERE id = ?', id);
  logEvent('account_resumed', { detail: { account_id: id } });
  resetPacing();
}

/** Automatic pauses longer than the setting (e.g. 24 hours from before) are shortened to it. */
export function capPauses(st = getSettings()) {
  const m = `+${resumeAfterMinutes(st)} minutes`;
  return run("UPDATE mail_accounts SET paused_until = datetime(COALESCE(paused_at, datetime('now')), ?) WHERE pause_manual = 0 AND paused_until > datetime(COALESCE(paused_at, datetime('now')), ?)", m, m).changes;
}

export async function processQueue({ maxPerTick = 50 } = {}) {
  const ws = wsKey();
  if (running.has(ws)) return 0;
  running.add(ws);
  let sent = 0;
  try {
    // Nothing is mid-send when a tick starts, so any "sending" row is left over from a crash.
    run("UPDATE messages SET status='queued' WHERE status='sending'");
    const orphan = defaultAccount();
    if (orphan) run("UPDATE messages SET account_id = ? WHERE status='queued' AND account_id IS NULL", orphan.id);
    // Anything queued on a main-domain mailbox (e.g. from before it was marked main) moves to a subdomain.
    const st = getSettings();
    capPauses(st);
    const mains = all('SELECT * FROM mail_accounts').filter((a) => isMainAccount(a, st)).map((a) => a.id);
    if (mains.length) {
      const list = mains.join(',');
      if (orphan) run(`UPDATE messages SET account_id = ? WHERE status='queued' AND account_id IN (${list})`, orphan.id);
      else run(`UPDATE messages SET status='cancelled', label='cancelled', error='Main-domain mailboxes never send outreach; add a sending subdomain' WHERE status='queued' AND account_id IN (${list})`);
    }

    const shift = currentShift(st);
    const vmode = verifyMode(st);
    const recipientTz = (m) => {
      const contact = m.contact_id ? get('SELECT id, email, company_id, city, state, country, location FROM contacts WHERE id = ?', m.contact_id) : null;
      const tz = contact ? recipientTimeZone(contact, shift) : shift.tz;
      run('UPDATE messages SET recipient_tz = ? WHERE id = ?', tz, m.id);
      return tz;
    };

    let progress = true;
    while (progress && sent < maxPerTick) {
      progress = false;
      // Port 25 (Kokal's own mail server): one subdomain at a time, in turn, one email per gap for the whole
      // server (direct.js TURNS). Mailboxes at a provider (SMTP login) send side by side at their own pace.
      const batch = [];
      let directTurn = false;
      const accs = all("SELECT * FROM mail_accounts WHERE active = 1 AND (paused_until IS NULL OR paused_until <= datetime('now'))")
        .sort((a, b) => (lastTurn.get(`${ws}:${a.id}`) || 0) - (lastTurn.get(`${ws}:${b.id}`) || 0));
      for (const acc of accs) {
        if (sent + batch.length >= maxPerTick) break;
        if ((nextAt.get(`${ws}:${acc.id}`) || 0) > Date.now()) continue;
        const direct = acc.transport === 'direct';
        if (direct && (directTurn || !connectionRoom(batch.length))) continue;   // the server's mail connections a minute
        const today = get("SELECT COUNT(*) n FROM messages WHERE account_id = ? AND sent_at >= datetime('now', '-1 day')", acc.id).n;
        if (today >= dailyAllowance(acc)) continue;
        if (checkBounceRate(acc)) continue;

        const hourly = hourlyByBucket(acc.id);
        const candidates = all(`SELECT * FROM messages WHERE status='queued' AND account_id = ? AND scheduled_at <= datetime('now')
                                ORDER BY scheduled_at, id LIMIT 40`, acc.id);
        let msg = null;
        for (const c of candidates) {
          // Email verification: only addresses that exist (or, by choice, only confirmed ones) are emailed.
          const gate = sendGate(c.to_email, vmode);
          if (gate === 'wait') { run("UPDATE messages SET scheduled_at = datetime('now', '+5 minutes') WHERE id = ?", c.id); continue; }
          if (gate.cancel) { run("UPDATE messages SET status = 'cancelled', label = 'cancelled', error = ? WHERE id = ?", gate.cancel, c.id); continue; }
          if (gate.hold) { run("UPDATE messages SET status = 'held', label = 'held', error = ? WHERE id = ?", gate.hold, c.id); continue; }
          // Sending hours: an email whose recipient is outside their office hours waits for the next opening.
          const tz = !shift.byRecipient ? shift.tz : c.recipient_tz || recipientTz(c);
          if (!c.any_time && !inShift(shift, tz)) {
            run('UPDATE messages SET scheduled_at = ? WHERE id = ?', sqlTime(scheduleInShift(shift, tz)), c.id);
            continue;
          }
          const provider = c.provider || await recipientProvider(c.to_email);
          if (!c.provider) run('UPDATE messages SET provider = ? WHERE id = ?', provider, c.id);
          if (hourly[capBucket(provider)] < providerCap(acc, provider)) { msg = { ...c, provider }; break; }
        }
        if (!msg) continue;
        if (direct) {
          if (!myTurn('send')) continue;    // not yet: another email (or an address check) went out less than the gap ago
          takeTurn('send', st.send_gap_sec);
          directTurn = true;
        }
        lastTurn.set(`${ws}:${acc.id}`, Date.now());

        if (!acc.warmup_started_at) run("UPDATE mail_accounts SET warmup_started_at = datetime('now') WHERE id = ?", acc.id);
        nextAt.set(`${ws}:${acc.id}`, Date.now() + nextDelayMs(acc));
        batch.push(sendQueued(msg).then((r) => { if (msg.contact_id) markContactStatus(msg.contact_id); return r; }, (e) => { console.error('[send]', e); return 'error'; }));
        progress = true;
      }
      for (const r of await Promise.all(batch)) if (r === 'sent') sent++;
    }
  } finally {
    running.delete(ws);
  }
  return sent;
}

/**
 * Send now: these queued emails go out as soon as the pace and each subdomain's warm-up limit allow,
 * without waiting for sending hours. where: { campaignId } or { messageId }. Returns how many.
 */
export function sendNow({ campaignId = null, messageId = null } = {}) {
  const [cond, arg] = messageId ? ['id = ?', messageId] : ['campaign_id = ?', campaignId];
  return run(`UPDATE messages SET any_time = 1, scheduled_at = datetime('now') WHERE status = 'queued' AND ${cond}`, arg).changes;
}

/** Rough "when will this finish" for the send dialog. */
export function estimate(count, accountIds) {
  const accs = accountIds.map((id) => get('SELECT * FROM mail_accounts WHERE id = ?', id)).filter(Boolean);
  if (!accs.length || !count) return null;
  const share = Math.ceil(count / accs.length);
  // Estimated in your sending hours (office time zone); recipients elsewhere shift it a little.
  const shift = currentShift();
  const hours = { window_start: shift.start, window_end: shift.end, send_days: shift.days.join(','), timezone: shift.tz };
  const runs = accs.map((a) => simulate({ ...a, ...hours }, { count: share, alreadySentDays: a.warmup_started_at ? Math.floor((Date.now() - new Date(`${a.warmup_started_at.replace(' ', 'T')}Z`)) / 864e5) : 0 }));
  const finish = new Date(Math.max(...runs.map((r) => r.finish.getTime())));
  return { finish: finish.toISOString(), days: Math.max(...runs.map((r) => r.days)) };
}

export function startQueueWorker(intervalMs = 2000) {
  const t = setInterval(() => processQueue().catch((e) => console.error('[queue]', e)), intervalMs);
  t.unref();
  return t;
}
