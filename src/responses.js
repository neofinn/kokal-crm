import ExcelJS from 'exceljs';
import { all } from './db.js';
import { STEPS } from './followups.js';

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

export const COLUMNS = [
  ['response', 'Response'], ['detail', 'Detail'], ['type', 'Email type'], ['step', 'Step'], ['campaign', 'Campaign'],
  ['first_name', 'First name'], ['last_name', 'Last name'], ['email', 'Email'], ['title', 'Job title'], ['phone', 'Phone'],
  ['mobile', 'Mobile'], ['linkedin', 'LinkedIn'], ['city', 'City'], ['country', 'Country'],
  ['company', 'Company'], ['company_domain', 'Company website'], ['industry', 'Industry'], ['company_size', 'Company size'],
  ['company_location', 'Company location'], ['company_phone', 'Company phone'],
  ['referred_by', 'Referred by'], ['subject', 'Subject'], ['sent_at', 'Sent'], ['opened_at', 'First opened'], ['opens', 'Opens'],
  ['clicks', 'Clicks'], ['responded_at', 'Responded'], ['back_on', 'Back on'], ['sentiment', 'Sentiment'], ['response_text', 'Their reply'],
];

/** Rows for the download. `campaign` limits it to one campaign; `responses` and `types` are lists of keys (empty: all). */
export function responseRows({ campaign = null, responses = [], types = [] } = {}) {
  const rows = all(`SELECT m.id, m.kind, m.step, m.label, m.subject, m.sent_at, m.first_opened_at, m.open_count, m.click_count, m.to_email,
      ca.name campaign, c.first_name, c.last_name, c.email, c.title, c.phone, c.mobile, c.linkedin, c.city, c.country,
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
    WHERE m.sent_at IS NOT NULL AND m.status = 'sent' ${campaign ? 'AND m.campaign_id = ?' : ''}
    ORDER BY ca.id, m.sent_at, m.id`, ...(campaign ? [campaign] : []));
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
      response: response.name, response_key: response.key, type_key: type,
      detail: DETAIL[r.label] || (r.sentiment ? `${r.sentiment[0].toUpperCase()}${r.sentiment.slice(1)}` : ''),
      type: TYPES.find((t) => t.key === type).name,
      step: r.step ? STEPS.find((s) => s.step === r.step)?.name || '' : r.kind === 'initial' ? 'First email' : '',
      campaign: r.campaign || '', first_name: r.first_name, last_name: r.last_name, email: r.email || r.to_email, title: r.title,
      phone: r.phone, mobile: r.mobile, linkedin: r.linkedin, city: r.city, country: r.country,
      company: r.company, company_domain: r.company_domain, industry: r.industry, company_size: r.company_size,
      company_location: r.company_location, company_phone: r.company_phone,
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

export function responsesCsv(rows) {
  const esc = (v) => { const s = safe(v); return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  return [COLUMNS.map(([, h]) => h).join(','), ...rows.map((r) => COLUMNS.map(([k]) => esc(r[k])).join(','))].join('\n');
}

/** An Excel workbook: a summary sheet, then one sheet per response category, then one per email type. */
export async function responsesXlsx(rows) {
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
    ws.columns = COLUMNS.map(([k, h]) => ({ header: h, key: k, width: Math.min(40, Math.max(10, h.length + 4)) }));
    ws.getRow(1).font = { bold: true };
    ws.views = [{ state: 'frozen', ySplit: 1 }];
    for (const r of list) ws.addRow(Object.fromEntries(COLUMNS.map(([k]) => [k, typeof r[k] === 'number' ? r[k] : safe(r[k])])));
  };
  sheet('All responses', rows);
  for (const g of RESPONSES) { const l = rows.filter((r) => r.response_key === g.key); if (l.length) sheet(g.name, l); }
  for (const t of TYPES) {
    const l = rows.filter((r) => r.type_key === t.key);
    if (l.length && t.key !== 'outreach') sheet(t.sheet, l);
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}
