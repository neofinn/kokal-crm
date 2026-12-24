import ExcelJS from 'exceljs';
import { all, getSettings, setSettings } from './db.js';
import { STEPS } from './followups.js';
import { officeTimeZone } from './mail/queue.js';

/**
 * The responses download: every email that went out, with the contact, their company, the campaign,
 * how the person responded, and what kind of email it was. Labels are bundled into a few response
 * categories, and the email kinds into a few types (a referral says which auto-reply it came from).
 */
export const RESPONSES = [
  { key: 'replied', name: 'Replied', labels: ['replied'] },
  { key: 'opened', name: 'Opened', labels: ['opened', 'clicked', 'opened_no_reply'] },
  { key: 'out_of_office', name: 'Out of office', labels: ['auto_reply'], inbound: 'out_of_office' },
  { key: 'auto_reply', name: 'Auto-reply', labels: ['auto_reply'] },
  { key: 'left_company', name: 'Left company', labels: ['left_company'] },
  { key: 'no_response', name: 'No response', labels: ['sent', 'ignored'] },
  { key: 'bounced', name: 'Bounced or blocked', labels: ['bounced', 'blocked'] },
  { key: 'unsubscribed', name: 'Unsubscribed', labels: ['unsubscribed'] },
];

export const TYPES = [
  { key: 'outreach', name: 'First email', sheet: 'First emails' },
  { key: 'followup', name: 'Follow-up', sheet: 'Follow-ups' },
  { key: 'referral_ooo', name: 'Referral from an out-of-office reply', sheet: 'Referrals - out of office' },
  { key: 'referral_auto', name: 'Referral from an auto-reply', sheet: 'Referrals - auto-reply' },
  { key: 'referral_left', name: 'Referral from a left-company reply', sheet: 'Referrals - left company' },
  { key: 'back_in_office', name: 'Follow-up after out of office', sheet: 'Back-in-office follow-ups' },
  { key: 'manual', name: 'Manual', sheet: 'Manual emails' },
];

const DETAIL = { opened: 'Opened', clicked: 'Clicked a link', opened_no_reply: 'Opened, no reply', sent: 'Not opened yet', ignored: 'Never opened',
  bounced: 'Bounced', blocked: 'Blocked as spam' };
const REFERRAL = { out_of_office: 'referral_ooo', left_company: 'referral_left' };

// [key, heading, ticked by default]
export const COLUMNS = [
  ['response', 'Response', 1], ['detail', 'Detail', 1], ['type', 'Email type', 1], ['step', 'Step', 0], ['campaign', 'Campaign', 1],
  ['first_name', 'First name', 1], ['last_name', 'Last name', 1], ['email', 'Email', 1], ['company', 'Company', 1],
  ['title', 'Job title', 1], ['phone', 'Phone', 1], ['mobile', 'Mobile', 0], ['address', 'Address', 1],
  ['city', 'City', 0], ['state', 'State', 0], ['country', 'Country', 0], ['linkedin', 'LinkedIn', 0],
  ['company_domain', 'Company website', 1], ['company_address', 'Company address', 1], ['industry', 'Industry', 0],
  ['company_size', 'Company size', 0], ['company_phone', 'Company phone', 0],
  ['referred_by', 'Referred by', 1], ['subject', 'Subject', 0], ['sent_at', 'Sent', 1], ['opened_at', 'First opened', 0], ['opens', 'Opens', 0],
  ['clicks', 'Clicks', 0], ['responded_at', 'Responded', 1], ['back_on', 'Back on', 1], ['sentiment', 'Sentiment', 0], ['response_text', 'Their reply', 1],
];
/** The columns asked for, in the usual order; none asked for means the ones ticked by default. */
export function pickColumns(keys = []) {
  const want = COLUMNS.filter(([k]) => keys.includes(k));
  return want.length ? want : COLUMNS.filter((c) => c[2]);
}
const joinAddress = (...parts) => parts.map((x) => String(x || '').trim()).filter(Boolean).join(', ');

export const PERIODS = { '': 'Any time', since_last: 'Since the last download', today: 'Today', yesterday: 'Yesterday', '7d': 'Last 7 days', '30d': 'Last 30 days', custom: 'Choose dates' };

const sqlTime = (d) => d.toISOString().replace('T', ' ').slice(0, 19);
/** Midnight at the start of local date y-m-d in time zone tz, as a Date. */
function localMidnight(y, m, d, tz) {
  let t = Date.UTC(y, m - 1, d);
  for (let i = 0; i < 2; i++) {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(t)).map((x) => [x.type, x.value]));
    const seen = Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute), Number(p.second));
    t -= seen - Date.UTC(y, m - 1, d);
  }
  return new Date(t);
}
/**
 * A period as UTC times for SQL: { from, to } (to is open-ended). Days are the office's days (its time zone),
 * so "Today" is the team's today. Unknown or empty periods give null: no limit.
 */
export function periodRange(period, tz = 'UTC', now = new Date()) {
  const back = { today: 0, yesterday: 1, '7d': 6, '30d': 29 }[period];
  if (back == null) return null;
  let zone = tz;
  try { new Intl.DateTimeFormat('en-US', { timeZone: zone }); } catch { zone = 'UTC'; }
  const [y, m, d] = new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now).split('-').map(Number);
  const day = (n) => { const x = new Date(Date.UTC(y, m - 1, d - n)); return localMidnight(x.getUTCFullYear(), x.getUTCMonth() + 1, x.getUTCDate(), zone); };
  return { from: sqlTime(day(back)), to: period === 'yesterday' ? sqlTime(day(0)) : null };
}
const DATE = /^\d{4}-\d{2}-\d{2}$/;
/** Dates chosen by hand: from the start of `from` to the end of `to` (both days included), in the office's time zone. */
export function dateRange(from, to, tz = 'UTC') {
  let zone = tz;
  try { new Intl.DateTimeFormat('en-US', { timeZone: zone }); } catch { zone = 'UTC'; }
  const at = (str, plus = 0) => { const [y, m, d] = str.split('-').map(Number); const x = new Date(Date.UTC(y, m - 1, d + plus)); return sqlTime(localMidnight(x.getUTCFullYear(), x.getUTCMonth() + 1, x.getUTCDate(), zone)); };
  const f = DATE.test(from || '') ? from : null;
  const t = DATE.test(to || '') ? to : null;
  if (!f && !t) return null;
  if (f && t && f > t) return dateRange(t, f, zone);
  return { from: f ? at(f) : '1970-01-01 00:00:00', to: t ? at(t, 1) : null };
}

/** The last download of each list ('responses' or 'checks'), as a UTC SQL time, or null. */
export const lastDownload = (list) => getSettings()[`last_download_${list}`] || null;

/**
 * The rows a download covers, from its query: a period (Today ...), dates chosen by hand, or everything since
 * the last download of that list. Every download is remembered, so "Since the last download" never repeats rows.
 */
export function downloadRange(query, list, now = new Date()) {
  const tz = officeTimeZone();
  const period = String(query.period || '');
  if (period === 'custom') return dateRange(String(query.from || ''), String(query.to || ''), tz);
  if (period === 'since_last') return { from: lastDownload(list) || '1970-01-01 00:00:00', to: sqlTime(now) };
  return periodRange(period, tz, now);
}
export function markDownloaded(list, query, range, now = new Date()) {
  // Only a download of everything up to now moves the mark ("Any time" or "Since the last download"),
  // so rows outside a chosen day or dates are still picked up next time.
  const period = String(query?.period || '');
  if (period !== '' && period !== 'since_last') return;
  const end = range?.to || sqlTime(now);
  const prev = lastDownload(list);
  if (!prev || end > prev) setSettings({ [`last_download_${list}`]: end });
}

const periodSql = (col, range) => (range ? { sql: ` AND ${col} >= ?${range.to ? ` AND ${col} < ?` : ''}`, params: [range.from, ...(range.to ? [range.to] : [])] } : { sql: '', params: [] });

/** Rows for the download. `campaign` limits it to one campaign; `responses` and `types` are lists of keys (empty: all). */
export function responseRows({ campaign = null, responses = [], types = [], period = '', range } = {}) {
  const when = periodSql('m.sent_at', range !== undefined ? range : periodRange(period, officeTimeZone()));
  const rows = all(`SELECT m.id, m.contact_id, m.kind, m.step, m.label, m.subject, m.sent_at, m.first_opened_at, m.open_count, m.click_count, m.to_email,
      ca.name campaign, c.first_name, c.last_name, c.email, c.title, c.phone, c.mobile, c.linkedin, c.city, c.state, c.country, c.location,
      co.name company, co.domain company_domain, co.industry, co.size company_size, co.location company_location, co.phone company_phone,
      p.to_email parent_email,
      (SELECT i.classification FROM inbound i WHERE i.message_id = m.parent_id AND i.classification IN ('out_of_office','auto_reply','left_company')
        ORDER BY i.id DESC LIMIT 1) parent_why,
      i.classification, i.sentiment, i.snippet, i.return_date, i.received_at
    FROM messages m
    LEFT JOIN campaigns ca ON ca.id = m.campaign_id
    LEFT JOIN contacts c ON c.id = m.contact_id
    LEFT JOIN companies co ON co.id = c.company_id
    LEFT JOIN messages p ON p.id = m.parent_id
    LEFT JOIN inbound i ON i.id = (SELECT id FROM inbound WHERE message_id = m.id
      AND classification NOT IN ('delayed','unknown') ORDER BY id DESC LIMIT 1)
    WHERE m.sent_at IS NOT NULL AND m.status = 'sent' ${campaign ? 'AND m.campaign_id = ?' : ''}${when.sql}
    ORDER BY ca.id, m.sent_at, m.id`, ...(campaign ? [campaign] : []), ...when.params);
  const out = [];
  for (const r of rows) {
    const response = RESPONSES.find((g) => g.labels.includes(r.label) && (!g.inbound || g.inbound === r.classification));
    if (!response) continue;
    const type = r.kind === 'referral' ? REFERRAL[r.parent_why] || 'referral_auto'
      : r.kind === 'return_followup' ? 'back_in_office'
        : r.kind === 'followup' ? 'followup'
          : r.kind === 'manual' ? 'manual' : 'outreach';
    if (responses.length && !responses.includes(response.key)) continue;
    if (types.length && !types.includes(type)) continue;
    const responded = ['replied', 'out_of_office', 'auto_reply', 'left_company', 'unsubscribed', 'bounced'].includes(response.key);
    out.push({
      id: r.id, contact_id: r.contact_id, response: response.name, response_key: response.key, type_key: type,
      detail: DETAIL[r.label] || (r.sentiment ? `${r.sentiment[0].toUpperCase()}${r.sentiment.slice(1)}` : ''),
      type: TYPES.find((t) => t.key === type).name,
      step: r.step ? STEPS.find((s) => s.step === r.step)?.name || '' : r.kind === 'initial' ? 'First email' : '',
      campaign: r.campaign || '', first_name: r.first_name, last_name: r.last_name, email: r.email || r.to_email, title: r.title,
      phone: r.phone, mobile: r.mobile, linkedin: r.linkedin, city: r.city, state: r.state, country: r.country,
      address: r.location || joinAddress(r.city, r.state, r.country),
      company: r.company, company_domain: r.company_domain, industry: r.industry, company_size: r.company_size,
      company_address: r.company_location || '', company_phone: r.company_phone,
      referred_by: r.kind === 'referral' ? r.parent_email : '', subject: r.subject, sent_at: r.sent_at, opened_at: r.first_opened_at,
      opens: r.open_count || 0, clicks: r.click_count || 0,
      responded_at: responded ? r.received_at || '' : '', back_on: r.return_date || '', sentiment: r.sentiment || '',
      response_text: responded ? r.snippet || '' : '',
    });
  }
  return out;
}

// A cell starting with = + - @ would run as a formula in a spreadsheet.
const safe = (v) => { const s = String(v ?? ''); return /^[=+\-@]/.test(s) ? `'${s}` : s; };

export function responsesCsv(rows, columns = pickColumns()) {
  const esc = (v) => { const s = safe(v); return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  return [columns.map(([, h]) => h).join(','), ...rows.map((r) => columns.map(([k]) => esc(r[k])).join(','))].join('\n');
}

/** An Excel workbook: a summary sheet, then one sheet per response category, then one per email type. */
export async function responsesXlsx(rows, columns = pickColumns()) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Kokal CRM';
  const sum = wb.addWorksheet('Summary');
  sum.addRow(['Response', ...TYPES.map((t) => t.name), 'Total']).font = { bold: true };
  for (const g of RESPONSES) {
    const mine = rows.filter((r) => r.response_key === g.key);
    sum.addRow([g.name, ...TYPES.map((t) => mine.filter((r) => r.type_key === t.key).length), mine.length]);
  }
  sum.addRow(['Total', ...TYPES.map((t) => rows.filter((r) => r.type_key === t.key).length), rows.length]).font = { bold: true };
  sum.getColumn(1).width = 22;
  for (let i = 2; i <= TYPES.length + 2; i++) sum.getColumn(i).width = 16;
  const sheet = (name, list) => {
    const ws = wb.addWorksheet(name.slice(0, 31));
    ws.columns = columns.map(([k, h]) => ({ header: h, key: k, width: Math.min(40, Math.max(10, h.length + 4)) }));
    ws.getRow(1).font = { bold: true };
    ws.views = [{ state: 'frozen', ySplit: 1 }];
    for (const r of list) ws.addRow(Object.fromEntries(columns.map(([k]) => [k, typeof r[k] === 'number' ? r[k] : safe(r[k])])));
  };
  sheet('All responses', rows);
  for (const g of RESPONSES) { const l = rows.filter((r) => r.response_key === g.key); if (l.length) sheet(g.name, l); }
  for (const t of TYPES) {
    const l = rows.filter((r) => r.type_key === t.key);
    if (l.length && t.key !== 'outreach') sheet(t.sheet, l);
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}

// ------------------------------------------------------------------ address checks
/** The address checks download: each checked address with its result, the contact and company, and whether it was emailed. */
export const CHECK_RESULTS = [
  { key: 'valid', name: 'Verified' }, { key: 'invalid', name: "Doesn't exist" },
  { key: 'catch_all', name: "Can't confirm" }, { key: 'unknown', name: "Couldn't check" },
];
export const CHECK_COLUMNS = [
  ['result', 'Result'], ['reason', 'Why'], ['checked_at', 'Checked'], ['emailed', 'Emailed'], ['last_sent', 'Last sent'],
  ['first_name', 'First name'], ['last_name', 'Last name'], ['email', 'Email'], ['company', 'Company'], ['title', 'Job title'],
  ['phone', 'Phone'], ['address', 'Address'], ['company_domain', 'Company website'], ['company_address', 'Company address'],
  ['role', 'Shared address (info@, sales@ ...)'],
];

export function checkRows({ period = '', results = [], reasons = {}, range } = {}) {
  const when = periodSql('k.checked_at', range !== undefined ? range : periodRange(period, officeTimeZone()));
  const rows = all(`SELECT k.email, k.status, k.reason, k.checked_at, k.role,
      c.first_name, c.last_name, c.title, c.phone, c.city, c.state, c.country, c.location,
      co.name company, co.domain company_domain, co.location company_location,
      (SELECT COUNT(*) FROM messages m WHERE lower(m.to_email) = lower(k.email) AND m.status = 'sent') emailed,
      (SELECT MAX(m.sent_at) FROM messages m WHERE lower(m.to_email) = lower(k.email) AND m.status = 'sent') last_sent
    FROM email_checks k
    LEFT JOIN contacts c ON c.email = k.email
    LEFT JOIN companies co ON co.id = c.company_id
    WHERE k.status != 'pending' AND k.checked_at IS NOT NULL${when.sql}
    ORDER BY k.checked_at, k.email`, ...when.params);
  return rows.filter((r) => !results.length || results.includes(r.status)).map((r) => ({
    result_key: r.status, result: CHECK_RESULTS.find((x) => x.key === r.status)?.name || r.status, reason: reasons[r.reason] || r.reason || '',
    checked_at: r.checked_at, emailed: r.emailed ? 'Yes' : 'No', last_sent: r.last_sent || '',
    first_name: r.first_name, last_name: r.last_name, email: r.email, company: r.company, title: r.title, phone: r.phone,
    address: r.location || joinAddress(r.city, r.state, r.country), company_domain: r.company_domain, company_address: r.company_location || '',
    role: r.role ? 'Yes' : '',
  }));
}

export async function checksXlsx(rows) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Kokal CRM';
  const sum = wb.addWorksheet('Summary');
  sum.addRow(['Result', 'Addresses', 'Emailed']).font = { bold: true };
  for (const g of CHECK_RESULTS) {
    const mine = rows.filter((r) => r.result_key === g.key);
    sum.addRow([g.name, mine.length, mine.filter((r) => r.emailed === 'Yes').length]);
  }
  sum.addRow(['Total', rows.length, rows.filter((r) => r.emailed === 'Yes').length]).font = { bold: true };
  sum.getColumn(1).width = 22; sum.getColumn(2).width = 12; sum.getColumn(3).width = 12;
  const sheet = (name, list) => {
    const ws = wb.addWorksheet(name.slice(0, 31));
    ws.columns = CHECK_COLUMNS.map(([k, h]) => ({ header: h, key: k, width: Math.min(40, Math.max(10, h.length + 4)) }));
    ws.getRow(1).font = { bold: true };
    ws.views = [{ state: 'frozen', ySplit: 1 }];
    for (const r of list) ws.addRow(Object.fromEntries(CHECK_COLUMNS.map(([k]) => [k, safe(r[k])])));
  };
  sheet('All checks', rows);
  for (const g of CHECK_RESULTS) { const l = rows.filter((r) => r.result_key === g.key); if (l.length) sheet(g.name, l); }
  return Buffer.from(await wb.xlsx.writeBuffer());
}
