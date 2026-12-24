// Dashboard numbers by the office's day: today's sends and address checks, the last 30 days, and one day in
// detail (every email sent that day with its campaign, sender, hour, response and type, for the drill-down page).
import { all, get } from './db.js';
import { officeTimeZone } from './mail/queue.js';
import { dateRange, responseRows } from './responses.js';

const zoneOk = (tz) => { try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return tz; } catch { return 'UTC'; } };
/** The office's date (YYYY-MM-DD) and hour of a UTC SQL time or Date. */
export function localParts(t, tz) {
  const d = t instanceof Date ? t : new Date(`${String(t).replace(' ', 'T')}Z`);
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' })
    .formatToParts(d).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour) };
}
const addDays = (date, n) => { const [y, m, d] = date.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10); };

/** Sends, opens, replies, bounces and address checks per office day, for the last `days` days (oldest first). */
export function dailySeries(days = 30, now = new Date()) {
  const tz = zoneOk(officeTimeZone());
  const today = localParts(now, tz).date;
  const first = addDays(today, -(days - 1));
  const from = dateRange(first, first, tz).from;
  const out = new Map();
  for (let i = 0; i < days; i++) { const d = addDays(first, i); out.set(d, { d, sent: 0, opened: 0, replied: 0, bounced: 0, verified: 0, checked: 0 }); }
  for (const r of all(`SELECT sent_at, first_opened_at IS NOT NULL o, replied_at IS NOT NULL r, label IN ('bounced','blocked') b
    FROM messages WHERE sent_at >= ? AND status = 'sent'`, from)) {
    const day = out.get(localParts(r.sent_at, tz).date);
    if (!day) continue;
    day.sent++; day.opened += r.o; day.replied += r.r; day.bounced += r.b;
  }
  for (const r of all("SELECT checked_at, status FROM email_checks WHERE checked_at >= ? AND status != 'pending'", from)) {
    const day = out.get(localParts(r.checked_at, tz).date);
    if (!day) continue;
    day.checked++; if (r.status === 'valid') day.verified++;
  }
  return { tz, today, days: [...out.values()] };
}

/** Today so far, in the office's day: sent, opened, replied, bounced, and addresses checked and confirmed. */
export function todayTotals(now = new Date()) {
  const tz = zoneOk(officeTimeZone());
  const today = localParts(now, tz).date;
  const { from } = dateRange(today, today, tz);
  const m = get(`SELECT COUNT(*) sent, COALESCE(SUM(first_opened_at IS NOT NULL),0) opened, COALESCE(SUM(replied_at IS NOT NULL),0) replied,
      COALESCE(SUM(label IN ('bounced','blocked')),0) bounced FROM messages WHERE sent_at >= ? AND status = 'sent'`, from);
  const k = get(`SELECT COUNT(*) checked, COALESCE(SUM(status = 'valid'),0) verified, COALESCE(SUM(status = 'invalid'),0) invalid,
      COALESCE(SUM(status IN ('catch_all','unknown')),0) unconfirmed FROM email_checks WHERE checked_at >= ? AND status != 'pending'`, from);
  return { date: today, tz, ...m, ...k, queued: get("SELECT COUNT(*) n FROM messages WHERE status IN ('queued','sending')").n };
}

/**
 * One office day in detail: every email sent that day (up to `limit`) with what the drill-down page filters and
 * groups by, and that day's address checks. The page does the grouping, so a click on any part filters the rest.
 */
export function dayDetail(date, { limit = 5000 } = {}) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date))) return null;
  const tz = zoneOk(officeTimeZone());
  const range = dateRange(date, date, tz);
  const rows = responseRows({ range });
  const extra = new Map(all(`SELECT m.id, m.sent_at, m.first_opened_at, m.replied_at, m.click_count, a.from_email
    FROM messages m LEFT JOIN mail_accounts a ON a.id = m.account_id WHERE m.sent_at >= ? AND m.sent_at < ? AND m.status = 'sent'`, range.from, range.to)
    .map((r) => [r.id, r]));
  const emails = rows.slice(0, limit).map((r) => {
    const x = extra.get(r.id) || {};
    return {
      id: r.id, contact_id: r.contact_id, name: [r.first_name, r.last_name].filter(Boolean).join(' '), email: r.email, company: r.company || '',
      campaign: r.campaign || 'No campaign', sender: (x.from_email || '').split('@')[1] || x.from_email || 'Unknown',
      hour: x.sent_at ? localParts(x.sent_at, tz).hour : null, response: r.response, response_key: r.response_key, type: r.type, type_key: r.type_key,
      opened: x.first_opened_at ? 1 : 0, clicked: x.click_count ? 1 : 0, replied: x.replied_at ? 1 : 0,
      bounced: r.response_key === 'bounced' ? 1 : 0, detail: r.detail || '',
    };
  });
  const checks = all(`SELECT status, COUNT(*) n FROM email_checks WHERE checked_at >= ? AND checked_at < ? AND status != 'pending' GROUP BY status`, range.from, range.to);
  return { date, today: localParts(new Date(), tz).date, tz, total: rows.length, emails, checks: Object.fromEntries(checks.map((c) => [c.status, c.n])) };
}
