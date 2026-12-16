// Follow-ups: up to five more emails in the same thread to people who haven't answered a campaign:
// 1st, 2nd, 3rd and 4th follow-up, then a final reminder.
//
// Automatic (the default for every campaign): a template is given a follow-up category (which follow-up, and
// when: opened with no reply, no response, or either). As soon as the email before gets its label (Opened, no
// reply or Ignored, set by the sweep), the next follow-up is queued with the template of that category.
// A campaign can instead pick its own template for a step, with a wait in days, or turn a step off.
//
// It stops for anyone who replied (or anyone at their company did), bounced, unsubscribed or left.
// Same sender as the first email, inside sending hours, through the same queue (pace, warm-up, address checks).
import { all, get, run, tx, logEvent, sqlTime, getSettings } from './db.js';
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
/** When a template's follow-up category applies. */
export const WHEN = {
  any: 'Opened, no reply or no response',
  opened: 'Opened, no reply',
  not_opened: 'No response (not opened)',
};
const STOP_LABELS = ['bounced', 'blocked', 'unsubscribed', 'left_company', 'replied'];
const STOP_STATUS = ['bounced', 'blocked', 'unsubscribed', 'do_not_contact', 'left_company', 'replied', 'interested', 'not_interested', 'meeting_booked', 'customer'];
const err = (message, status = 400) => Object.assign(new Error(message), { status });

/** The newest template of each category: { [step]: { opened, not_opened } }, each { id, name } or null. */
export function categoryTemplates() {
  const rows = all("SELECT id, name, followup_step, followup_when FROM templates WHERE followup_step BETWEEN 1 AND 5 ORDER BY updated_at DESC, id DESC");
  const out = {};
  for (const s of STEPS) {
    const of = (w) => rows.find((t) => t.followup_step === s.step && t.followup_when === w);
    const any = of('any') || rows.find((t) => t.followup_step === s.step && !WHEN[t.followup_when]);
    const pick = (t) => (t ? { id: t.id, name: t.name } : null);
    out[s.step] = { opened: pick(of('opened') || any), not_opened: pick(of('not_opened') || any) };
  }
  return out;
}

/** A step's setting: off, automatic (template by category, as soon as the email before is labelled), or a template after a wait. */
const modeOf = (row) => (!row ? 'auto' : !row.active ? 'off' : row.template_id ? 'template' : 'auto');

/** A campaign's five steps, with what each sent so far. */
export function followupView(campaignId) {
  const saved = new Map(all('SELECT * FROM followup_steps WHERE campaign_id = ?', campaignId).map((r) => [r.step, r]));
  const counts = new Map(all(`SELECT step, COUNT(*) total, SUM(status = 'queued') queued, SUM(sent_at IS NOT NULL) sent,
      SUM(first_opened_at IS NOT NULL) opened, SUM(replied_at IS NOT NULL) replied
    FROM messages WHERE campaign_id = ? AND step > 0 GROUP BY step`, campaignId).map((r) => [r.step, r]));
  const cats = categoryTemplates();
  return STEPS.map((s) => {
    const r = saved.get(s.step);
    const c = counts.get(s.step) || {};
    const mode = modeOf(r);
    return { step: s.step, name: s.name, mode, active: mode !== 'off', template_id: r?.template_id ?? null, wait_days: r?.wait_days ?? s.wait,
      audience: r?.audience || 'no_reply', auto: cats[s.step], queued: c.queued || 0, sent: c.sent || 0, opened: c.opened || 0, replied: c.replied || 0 };
  });
}

/** Saves a campaign's steps: [{ step, mode: 'auto'|'template'|'off', template_id, wait_days, audience }]. */
export function saveFollowups(campaignId, steps) {
  if (!get('SELECT 1 FROM campaigns WHERE id = ?', campaignId)) throw err('Campaign not found', 404);
  const list = (Array.isArray(steps) ? steps : []).filter((x) => STEPS.some((s) => s.step === Number(x.step)))
    .map((x) => ({ ...x, step: Number(x.step), mode: x.mode || (x.active === false ? 'off' : x.template_id ? 'template' : 'auto') }));
  for (const x of list) {
    const name = STEPS[x.step - 1].name;
    if (!['auto', 'template', 'off'].includes(x.mode)) throw err(`${name}: choose Automatic, a template or Off.`);
    if (x.mode !== 'template') continue;
    const wait = Math.round(Number(x.wait_days));
    if (!(wait >= 1 && wait <= 60)) throw err(`${name}: wait between 1 and 60 days.`);
    if (!AUDIENCES[x.audience || 'no_reply']) throw err(`${name}: choose who gets it.`);
    if (!(x.template_id && get('SELECT 1 FROM templates WHERE id = ?', Number(x.template_id)))) throw err(`${name}: choose a template.`);
  }
  const saved = new Map(all('SELECT * FROM followup_steps WHERE campaign_id = ?', campaignId).map((r) => [r.step, r]));
  const modeFor = (n) => list.find((x) => x.step === n)?.mode || modeOf(saved.get(n));
  // A step turned off stops the ones after it; a template chosen for a later step would never go out.
  for (const s of STEPS) {
    const before = STEPS.find((p) => p.step < s.step && modeFor(p.step) === 'off');
    if (before && modeFor(s.step) === 'template') throw err(`Turn on ${before.name} before ${s.name}: they go out in order.`);
  }
  tx(() => {
    for (const x of list) {
      const tpl = x.mode === 'template' ? Number(x.template_id) : null;
      const wait = x.mode === 'template' ? Math.round(Number(x.wait_days)) : (saved.get(x.step)?.wait_days ?? STEPS[x.step - 1].wait);
      run(`INSERT INTO followup_steps (campaign_id, step, template_id, wait_days, audience, active) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT (campaign_id, step) DO UPDATE SET template_id = excluded.template_id, wait_days = excluded.wait_days,
        audience = excluded.audience, active = excluded.active`,
      campaignId, x.step, tpl, wait, x.audience || 'no_reply', x.mode === 'off' ? 0 : 1);
    }
    // A step turned off: what it queued and hasn't sent is cancelled.
    for (const s of STEPS) {
      if (modeFor(s.step) === 'off') run("UPDATE messages SET status = 'cancelled', label = 'cancelled', error = 'Follow-up turned off' WHERE campaign_id = ? AND step = ? AND status = 'queued'", campaignId, s.step);
    }
  });
  logEvent('followups_saved', { detail: { campaign_id: campaignId, steps: STEPS.map((s) => modeFor(s.step)) } });
  return followupView(campaignId);
}

/** One round: queue each due follow-up, in every campaign. Returns how many were queued. */
export function followupRound({ now = new Date(), max = 500 } = {}) {
  const nowSql = sqlTime(now);
  const noReplyDays = Math.max(1, Number(getSettings().no_reply_after_days) || 4);
  const cats = categoryTemplates();
  const hasAuto = Object.values(cats).some((c) => c.opened || c.not_opened);
  const rows = all('SELECT * FROM followup_steps ORDER BY campaign_id, step');
  const byCampaign = new Map();
  for (const r of rows) { if (!byCampaign.has(r.campaign_id)) byCampaign.set(r.campaign_id, new Map()); byCampaign.get(r.campaign_id).set(r.step, r); }
  // Campaigns that may have someone due: every campaign with sent emails when automatic templates exist, else those with steps set.
  const campaigns = hasAuto ? all("SELECT DISTINCT campaign_id id FROM messages WHERE campaign_id IS NOT NULL AND status = 'sent'").map((r) => r.id) : [...byCampaign.keys()];
  const shift = currentShift();
  let queued = 0;
  for (const cid of campaigns) {
    const saved = byCampaign.get(cid) || new Map();
    for (const s of STEPS) {
      if (queued >= max) break;
      const row = saved.get(s.step);
      const mode = modeOf(row);
      if (mode === 'off') break;   // later steps follow this one
      // Who is due, and with which template.
      let when;
      let pick;
      const params = [];
      if (mode === 'template') {
        const audience = row.audience === 'opened_no_reply'
          ? 'AND EXISTS (SELECT 1 FROM messages o WHERE o.campaign_id = m.campaign_id AND o.contact_id = m.contact_id AND o.first_opened_at IS NOT NULL)'
          : row.audience === 'not_opened'
            ? 'AND NOT EXISTS (SELECT 1 FROM messages o WHERE o.campaign_id = m.campaign_id AND o.contact_id = m.contact_id AND o.first_opened_at IS NOT NULL)'
            : '';
        when = `AND m.sent_at <= datetime(?, ?) ${audience}`;
        params.push(nowSql, `-${row.wait_days} days`);
        pick = () => row.template_id;
      } else {
        const c = cats[s.step];
        if (!c.opened && !c.not_opened) continue;
        // As soon as the email before is labelled: Opened, no reply (or clicked, no reply after as long), or Ignored.
        const labels = [];
        if (c.opened) labels.push("m.label = 'opened_no_reply'", "(m.label = 'clicked' AND m.sent_at <= datetime(?, ?))");
        if (c.not_opened) labels.push("m.label = 'ignored'");
        when = `AND (${labels.join(' OR ')})`;
        if (c.opened) params.push(nowSql, `-${noReplyDays} days`);
        pick = (m) => (m.label === 'ignored' ? c.not_opened : c.opened)?.id;
      }
      const due = all(`SELECT m.id, m.contact_id, m.account_id, m.to_email, m.campaign_id, m.label
        FROM messages m JOIN contacts c ON c.id = m.contact_id
        WHERE m.campaign_id = ? AND m.step = ? AND m.status = 'sent' AND (m.step > 0 OR m.kind NOT IN ('return_followup', 'manual'))
          ${when}
          AND m.label NOT IN (${STOP_LABELS.map(() => '?').join(',')})
          AND c.status NOT IN (${STOP_STATUS.map(() => '?').join(',')})
          AND NOT EXISTS (SELECT 1 FROM messages x WHERE x.campaign_id = m.campaign_id AND x.contact_id = m.contact_id AND x.step >= ?)
          AND NOT EXISTS (SELECT 1 FROM messages r JOIN contacts rc ON rc.id = r.contact_id
            WHERE r.campaign_id = m.campaign_id AND r.replied_at IS NOT NULL
              AND (r.contact_id = m.contact_id OR (c.company_id IS NOT NULL AND rc.company_id = c.company_id)))
          AND NOT EXISTS (SELECT 1 FROM messages q WHERE q.contact_id = m.contact_id AND q.kind = 'return_followup' AND q.status IN ('queued','sending'))
        ORDER BY m.sent_at LIMIT ?`,
      cid, s.step - 1, ...params, ...STOP_LABELS, ...STOP_STATUS, s.step, max - queued);
      for (const m of due) {
        const templateId = pick(m);
        if (!templateId || isSuppressed(m.to_email)) continue;
        const contact = get('SELECT c.id, c.email, c.company_id, c.city, c.state, c.country, c.location FROM contacts c WHERE c.id = ?', m.contact_id);
        const tz = recipientTimeZone(contact, shift);
        run(`INSERT INTO messages (token, campaign_id, contact_id, account_id, template_id, parent_id, kind, step, to_email, scheduled_at, recipient_tz)
          VALUES (?, ?, ?, ?, ?, ?, 'followup', ?, ?, ?, ?)`,
        token(), m.campaign_id, m.contact_id, m.account_id, templateId, m.id, s.step, m.to_email, sqlTime(scheduleInShift(shift, tz, now)), tz);
        queued++;
      }
    }
  }
  if (queued) logEvent('followups_queued', { detail: `${queued} queued` });
  return queued;
}
