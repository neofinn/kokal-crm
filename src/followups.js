// Follow-ups: up to five more emails in the same thread to people who haven't answered a campaign:
// 1st, 2nd, 3rd and 4th follow-up, then a final reminder. Each step has its own template, waits a number of
// days after the previous email, and goes to everyone without a reply, only those who opened, or only those who
// didn't. It stops for anyone who replied (or anyone at their company did), bounced, unsubscribed or left.
// Same sender as the first email, inside sending hours, through the same queue (pace, warm-up, address checks).
import { all, get, run, tx, logEvent, sqlTime } from './db.js';
import { token } from './crypto.js';
import { isSuppressed } from './mail/sender.js';
import { currentShift, recipientTimeZone } from './mail/queue.js';
import { scheduleInShift } from './mail/pacing.js';

export const STEPS = [
  { step: 1, name: '1st follow-up', wait: 3 },
  { step: 2, name: '2nd follow-up', wait: 4 },
  { step: 3, name: '3rd follow-up', wait: 5 },
  { step: 4, name: '4th follow-up', wait: 7 },
  { step: 5, name: 'Final reminder', wait: 10 },
];
export const AUDIENCES = {
  no_reply: 'Everyone who hasn\'t replied',
  opened_no_reply: 'Opened, no reply',
  not_opened: 'Didn\'t open',
};
const STOP_LABELS = ['bounced', 'blocked', 'unsubscribed', 'left_company', 'replied'];
const STOP_STATUS = ['bounced', 'blocked', 'unsubscribed', 'do_not_contact', 'left_company', 'replied', 'interested', 'not_interested', 'meeting_booked', 'customer'];

/** A campaign's five steps, with what each sent so far. */
export function followupView(campaignId) {
  const saved = new Map(all('SELECT * FROM followup_steps WHERE campaign_id = ?', campaignId).map((r) => [r.step, r]));
  const counts = new Map(all(`SELECT step, COUNT(*) total, SUM(status = 'queued') queued, SUM(sent_at IS NOT NULL) sent,
      SUM(first_opened_at IS NOT NULL) opened, SUM(replied_at IS NOT NULL) replied
    FROM messages WHERE campaign_id = ? AND step > 0 GROUP BY step`, campaignId).map((r) => [r.step, r]));
  return STEPS.map((s) => {
    const r = saved.get(s.step) || {};
    const c = counts.get(s.step) || {};
    return { step: s.step, name: s.name, template_id: r.template_id ?? null, wait_days: r.wait_days ?? s.wait, audience: r.audience || 'no_reply',
      active: !!r.active, queued: c.queued || 0, sent: c.sent || 0, opened: c.opened || 0, replied: c.replied || 0 };
  });
}

/** Saves a campaign's steps: [{ step, template_id, wait_days, audience, active }]. A step needs a template to be on. */
export function saveFollowups(campaignId, steps) {
  if (!get('SELECT 1 FROM campaigns WHERE id = ?', campaignId)) throw Object.assign(new Error('Campaign not found'), { status: 404 });
  const list = (Array.isArray(steps) ? steps : []).filter((x) => STEPS.some((s) => s.step === Number(x.step)));
  for (const x of list) {
    const name = STEPS.find((s) => s.step === Number(x.step)).name;
    const wait = Math.round(Number(x.wait_days));
    if (!(wait >= 1 && wait <= 60)) throw Object.assign(new Error(`${name}: wait between 1 and 60 days.`), { status: 400 });
    if (!AUDIENCES[x.audience || 'no_reply']) throw Object.assign(new Error(`${name}: choose who gets it.`), { status: 400 });
    if (x.active && !(x.template_id && get('SELECT 1 FROM templates WHERE id = ?', Number(x.template_id)))) throw Object.assign(new Error(`${name}: choose a template to turn it on.`), { status: 400 });
  }
  const on = new Set(list.filter((x) => x.active).map((x) => Number(x.step)));
  for (const n of on) if (n > 1 && !on.has(n - 1)) throw Object.assign(new Error(`Turn on ${STEPS[n - 2].name} before ${STEPS[n - 1].name}: they go out in order.`), { status: 400 });
  tx(() => {
    for (const x of list) {
      run(`INSERT INTO followup_steps (campaign_id, step, template_id, wait_days, audience, active) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT (campaign_id, step) DO UPDATE SET template_id = excluded.template_id, wait_days = excluded.wait_days,
        audience = excluded.audience, active = excluded.active`,
      campaignId, Number(x.step), x.template_id ? Number(x.template_id) : null, Math.round(Number(x.wait_days)), x.audience || 'no_reply', x.active ? 1 : 0);
    }
    // A step turned off: what it queued and hasn't sent is cancelled.
    for (const s of STEPS) {
      if (!on.has(s.step)) run("UPDATE messages SET status = 'cancelled', label = 'cancelled', error = 'Follow-up turned off' WHERE campaign_id = ? AND step = ? AND status = 'queued'", campaignId, s.step);
    }
  });
  logEvent('followups_saved', { detail: { campaign_id: campaignId, on: [...on] } });
  return followupView(campaignId);
}

/** One round: queue each due follow-up. Returns how many were queued. */
export function followupRound({ now = new Date(), max = 500 } = {}) {
  const nowSql = sqlTime(now);
  const steps = all('SELECT * FROM followup_steps WHERE active = 1 AND template_id IS NOT NULL ORDER BY campaign_id, step');
  const shift = currentShift();
  let queued = 0;
  for (const s of steps) {
    if (queued >= max) break;
    if (s.step > 1 && !steps.some((x) => x.campaign_id === s.campaign_id && x.step === s.step - 1)) continue;
    const audience = s.audience === 'opened_no_reply'
      ? 'AND EXISTS (SELECT 1 FROM messages o WHERE o.campaign_id = m.campaign_id AND o.contact_id = m.contact_id AND o.first_opened_at IS NOT NULL)'
      : s.audience === 'not_opened'
        ? 'AND NOT EXISTS (SELECT 1 FROM messages o WHERE o.campaign_id = m.campaign_id AND o.contact_id = m.contact_id AND o.first_opened_at IS NOT NULL)'
        : '';
    const due = all(`SELECT m.id, m.contact_id, m.account_id, m.to_email, m.campaign_id
      FROM messages m JOIN contacts c ON c.id = m.contact_id
      WHERE m.campaign_id = ? AND m.step = ? AND m.status = 'sent' AND m.sent_at <= datetime(?, ?)
        AND m.label NOT IN (${STOP_LABELS.map(() => '?').join(',')})
        AND c.status NOT IN (${STOP_STATUS.map(() => '?').join(',')})
        AND NOT EXISTS (SELECT 1 FROM messages x WHERE x.campaign_id = m.campaign_id AND x.contact_id = m.contact_id AND x.step >= ?)
        AND NOT EXISTS (SELECT 1 FROM messages r JOIN contacts rc ON rc.id = r.contact_id
          WHERE r.campaign_id = m.campaign_id AND r.replied_at IS NOT NULL
            AND (r.contact_id = m.contact_id OR (c.company_id IS NOT NULL AND rc.company_id = c.company_id)))
        AND NOT EXISTS (SELECT 1 FROM messages q WHERE q.contact_id = m.contact_id AND q.kind = 'return_followup' AND q.status IN ('queued','sending'))
        ${audience}
      ORDER BY m.sent_at LIMIT ?`,
    s.campaign_id, s.step - 1, nowSql, `-${s.wait_days} days`, ...STOP_LABELS, ...STOP_STATUS, s.step, max - queued);
    for (const m of due) {
      if (isSuppressed(m.to_email)) continue;
      const contact = get(`SELECT c.id, c.email, c.company_id, c.city, c.state, c.country, c.location FROM contacts c WHERE c.id = ?`, m.contact_id);
      const tz = recipientTimeZone(contact, shift);
      run(`INSERT INTO messages (token, campaign_id, contact_id, account_id, template_id, parent_id, kind, step, to_email, scheduled_at, recipient_tz)
        VALUES (?, ?, ?, ?, ?, ?, 'followup', ?, ?, ?, ?)`,
      token(), m.campaign_id, m.contact_id, m.account_id, s.template_id, m.id, s.step, m.to_email, sqlTime(scheduleInShift(shift, tz, now)), tz);
      queued++;
    }
  }
  if (queued) logEvent('followups_queued', { detail: `${queued} queued` });
  return queued;
}
