import crypto from 'node:crypto';
import fs from 'node:fs';
import { placeRoutes } from './places.js';
import { refreshDns } from '../dns/live.js';
import express from 'express';
import multer from 'multer';
import { ImapFlow } from 'imapflow';
import { all, get, run, tx, getSettings, setSettings, logEvent, wsKey, liveVersion, currentWorkspace } from '../db.js';
import { brandName } from '../brand.js';
import { encrypt, decrypt, token } from '../crypto.js';
import { parseSpreadsheet } from '../import/parse.js';
import { detectMapping, FIELDS } from '../import/columns.js';
import { importRows, upsertContact, mapRow, summarizeImport } from '../import/importer.js';
import nodemailer from 'nodemailer';
import { rebalanceQueue, enqueue, sendNow, processQueue, resetPacing, pauseByHand, resumeAccount, estimate, outreachAccounts, isMainAccount, mainAccount, currentShift, officeZone, companyTimeZone } from '../mail/queue.js';
import { isTimeZone } from '../timezones.js';
import { emailGuard, lockState, lock, unlock, hideRecordValues } from '../email-lock.js';
import { makeHealthKey, dropHealthKey, healthKeyView, healthReport } from '../health.js';
import { technicianRound, technicianView } from '../technician.js';
import { requestChecks, verifySummary, sendHeldAnyway, STATUS_TEXT as VERIFY_TEXT, REASON_TEXT as VERIFY_REASONS } from '../verify.js';
import { addScoutJobs, scoutView } from '../scout.js';
import { overview as setupOverview, setupDomain, connectMainMailbox, checkServer, sendTest, dnsText, MAIL_HOSTS, setPace, testInbox, setWarmup } from '../setup.js';
import { SPEED_PRESETS, simulate, speedWarnings, dailyAllowance, inShift, nextShiftOpening } from '../mail/pacing.js';
import { createDomain, getDomain, listDomains, checkDomain, availability, pushToCloudflare } from '../domains/domains.js';
import { suggestSubdomains, suggestLookalikes, normaliseDomain } from '../domains/plan.js';
import { transportFor, sendManualReply } from '../mail/sender.js';
import { CONNECTORS, connectorList, testApiToken } from '../mail/connectors.js';
import { aiView, connect as aiConnect, setModel as aiSetModel, disconnect as aiDisconnect, aiReady } from '../ai/llm.js';
import { threadFor, threadView, sendMessage, decide as aiDecide, resetThread } from '../ai/agent.js';
import { techMode } from '../ai/tech-agent.js';
import { hostAvailable } from '../ai/host.js';
import { draftReply, scoreReply, writeEmail } from '../ai/sales.js';
import { PROVIDERS as OAUTH, oauthView, startUrl, finishSignIn, imapAuth } from '../mail/oauth.js';
import { renderEmail } from '../mail/render.js';
import { pollAccount, pollAll } from '../mail/inbox.js';
import { applyLabel, markContactStatus, sweep, LABELS } from '../mail/lifecycle.js';
import { isEmail } from '../util.js';
import { unreadableKeys, renewUnreadableKeys, waitingKeys, checkWaitingKeys } from '../domains/renew.js';
import { tmsLink, setTmsLink, testTms, pushTms, queueAllActive, queueCompany, tmsCustomerId } from '../tms.js';
import { config } from '../config.js';
import { ROLES, STAGES, assignCompany, convertCompany, convertFromContact, setStage, releaseMember, teamOverview, handoverEmail } from '../team.js';
import { responseRows, responsesCsv, responsesXlsx, pickColumns, RESPONSES, TYPES, COLUMNS, PERIODS, checkRows, checksXlsx, CHECK_RESULTS, CHECK_COLUMNS, downloadRange, markDownloaded, lastDownload } from '../responses.js';
import { findDuplicates, mergeContacts, ignoreDuplicates, WHY as DUPLICATE_WHY } from '../duplicates.js';
import { dailySeries, todayTotals, dayDetail } from '../insights.js';
import { followupView, saveFollowups, followupRound, categoryTemplates, AUDIENCES, WHEN } from '../followups.js';

export const api = express.Router();
placeRoutes(api);
api.use(express.json({ limit: '5mb' }));
api.use(emailGuard);   // Email setup: admins only, and nothing changes while it's locked

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 50 * 1024 * 1024 } });
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const int = (v, d = null) => (v === undefined || v === null || v === '' || isNaN(Number(v)) ? d : Number(v));

// ---------------------------------------------------------------- dashboard
api.get('/stats', (req, res) => {
  const byLabel = Object.fromEntries(all("SELECT label, COUNT(*) n FROM messages WHERE status != 'cancelled' GROUP BY label").map((r) => [r.label, r.n]));
  const sent = get("SELECT COUNT(*) n FROM messages WHERE sent_at IS NOT NULL").n;
  const opened = get('SELECT COUNT(*) n FROM messages WHERE first_opened_at IS NOT NULL').n;
  const replied = get('SELECT COUNT(*) n FROM messages WHERE replied_at IS NOT NULL').n;
  const bounced = get("SELECT COUNT(*) n FROM messages WHERE label IN ('bounced','blocked')").n;
  const series = dailySeries(30);
  res.json({
    contacts: get('SELECT COUNT(*) n FROM contacts').n,
    companies: get('SELECT COUNT(*) n FROM companies').n,
    contacts_by_status: Object.fromEntries(all('SELECT status, COUNT(*) n FROM contacts GROUP BY status').map((r) => [r.status, r.n])),
    queued: get("SELECT COUNT(*) n FROM messages WHERE status IN ('queued','sending')").n,
    needs_reply: get('SELECT COUNT(*) n FROM inbound WHERE needs_response = 1 AND handled_at IS NULL').n,
    sent, opened, replied, bounced,
    open_rate: sent ? opened / sent : 0,
    reply_rate: sent ? replied / sent : 0,
    bounce_rate: sent ? bounced / sent : 0,
    by_label: byLabel,
    daily: series.days, today_date: series.today, today: todayTotals(),
    recent_inbound: all(`SELECT i.*, c.full_name contact_name FROM inbound i LEFT JOIN contacts c ON c.id = i.contact_id
                         ORDER BY i.id DESC LIMIT 8`),
    accounts: all('SELECT id, name, from_email, imap_host, imap_last_check, imap_error, active FROM mail_accounts'),
    week: { this: weekStats(0), last: weekStats(1) },
    handled_auto: get("SELECT COUNT(*) n FROM inbound WHERE needs_response = 0 AND created_at >= datetime('now','-7 days')").n,
    senders: outreachAccounts().map((a) => ({
      id: a.id, from_email: a.from_email, allowance: dailyAllowance(a),
      cap: Number(a.daily_limit) || 0, warming: !!Number(a.warmup_enabled) && dailyAllowance(a) < (Number(a.daily_limit) || 0),
      full_speed_in: fullSpeedIn(a),
      sent_today: get("SELECT COUNT(*) n FROM messages WHERE account_id = ? AND sent_at >= date('now')", a.id).n,
      queued: get("SELECT COUNT(*) n FROM messages WHERE account_id = ? AND status = 'queued'", a.id).n,
      paused: !!(a.paused_until && new Date(`${a.paused_until.replace(' ', 'T')}Z`) > new Date()), pause_reason: a.pause_reason || null,
    })),
    campaigns: all(`SELECT ca.id, ca.name, ca.created_at, COUNT(m.id) total, SUM(m.status = 'queued') queued, SUM(m.sent_at IS NOT NULL) sent,
        SUM(m.first_opened_at IS NOT NULL) opened, SUM(m.replied_at IS NOT NULL) replied, SUM(m.label IN ('bounced','blocked')) bounced
      FROM campaigns ca LEFT JOIN messages m ON m.campaign_id = ca.id GROUP BY ca.id ORDER BY ca.id DESC LIMIT 4`),
  });
});

/** One day in detail, for the dashboard's drill-down page (#/day/YYYY-MM-DD). */
api.get('/day/:date', (req, res) => {
  const d = dayDetail(req.params.date);
  if (!d) return res.status(400).json({ error: 'Pick a day as YYYY-MM-DD' });
  res.json(d);
});

/** Days until warm-up reaches the account's daily limit (0 when it already has). */
function fullSpeedIn(a) {
  const left = (Number(a.daily_limit) || 0) - dailyAllowance(a);
  if (!Number(a.warmup_enabled) || left <= 0) return 0;
  return Math.ceil(left / (Number(a.warmup_increment) || 1));
}

/** Sent, opened, replied and bounced for the 7 days ending `weeksAgo` weeks ago. */
function weekStats(weeksAgo) {
  const from = `-${7 * (weeksAgo + 1)} days`, to = `-${7 * weeksAgo} days`;
  const r = get(`SELECT COUNT(*) sent, COALESCE(SUM(first_opened_at IS NOT NULL),0) opened, COALESCE(SUM(replied_at IS NOT NULL),0) replied,
      COALESCE(SUM(label IN ('bounced','blocked')),0) bounced
    FROM messages WHERE datetime(sent_at) >= datetime('now', ?) AND (? = 0 OR datetime(sent_at) < datetime('now', ?))`, from, weeksAgo, to);
  const rate = (n) => (r.sent ? n / r.sent : 0);
  return { ...r, open_rate: rate(r.opened), reply_rate: rate(r.replied), bounce_rate: rate(r.bounced) };
}

// ---------------------------------------------------------------- contacts
const SORTS = {
  recent: 'c.id DESC', name: 'lower(c.full_name), lower(c.email)', company: 'lower(co.name), lower(c.full_name)',
  status: 'c.status, c.id DESC', last_contacted: 'c.last_contacted_at DESC NULLS LAST',
};

function contactFilter(q) {
  const where = [];
  const params = [];
  if (q.q) {
    where.push('(c.email LIKE ? OR c.full_name LIKE ? OR c.title LIKE ? OR co.name LIKE ? OR co.domain LIKE ?)');
    const like = `%${q.q}%`;
    params.push(like, like, like, like, like);
  }
  if (q.status) {
    const statuses = String(q.status).split(',');
    where.push(`c.status IN (${statuses.map(() => '?').join(',')})`);
    params.push(...statuses);
  }
  if (q.company_id) { where.push('c.company_id = ?'); params.push(int(q.company_id)); }
  if (q.email_status === 'unchecked') where.push("(c.email_status IS NULL OR c.email_status = 'pending')");
  else if (q.email_status) { where.push('c.email_status = ?'); params.push(String(q.email_status)); }
  if (q.list_id) { where.push('c.id IN (SELECT contact_id FROM list_contacts WHERE list_id = ?)'); params.push(int(q.list_id)); }
  if (q.never_contacted === '1' || q.never_contacted === true) where.push("c.id NOT IN (SELECT contact_id FROM messages WHERE status IN ('queued','sending','sent') AND contact_id IS NOT NULL)");
  return { sql: where.length ? `WHERE ${where.join(' AND ')}` : '', params };
}

api.get('/contacts', (req, res) => {
  const { sql, params } = contactFilter(req.query);
  const limit = Math.min(500, int(req.query.limit, 50));
  const offset = int(req.query.offset, 0);
  const order = SORTS[req.query.sort] || SORTS.recent;
  const total = get(`SELECT COUNT(*) n FROM contacts c LEFT JOIN companies co ON co.id = c.company_id ${sql}`, ...params).n;
  const items = all(`SELECT c.*, co.name company_name, co.domain company_domain, (co.stage = 'active' OR co.account_manager_id IS NOT NULL) managed,
      (SELECT name FROM team_members tm WHERE tm.id = co.account_manager_id) manager_name,
      (SELECT label FROM messages m WHERE m.contact_id = c.id AND m.status != 'cancelled' ORDER BY m.status = 'queued', m.id DESC LIMIT 1) last_label
    FROM contacts c LEFT JOIN companies co ON co.id = c.company_id ${sql}
    ORDER BY ${order} LIMIT ? OFFSET ?`, ...params, limit, offset);
  res.json({ items, total });
});

// ---------------------------------------------------------------- email verification
api.get('/verify', (req, res) => res.json({ ...verifySummary(), text: VERIFY_TEXT, reasons: VERIFY_REASONS }));
/** Check these contacts' addresses: { contact_ids } or { filter }, recheck to ask again. */
api.post('/verify', (req, res) => {
  const b = req.body || {};
  let emails;
  if (Array.isArray(b.contact_ids) && b.contact_ids.length) {
    const ids = b.contact_ids.map(int).filter(Boolean);
    emails = all(`SELECT email FROM contacts WHERE id IN (${ids.map(() => '?').join(',')})`, ...ids).map((r) => r.email);
  } else {
    const { sql, params } = contactFilter(b.filter || {});
    emails = all(`SELECT c.email FROM contacts c LEFT JOIN companies co ON co.id = c.company_id ${sql}`, ...params).map((r) => r.email);
  }
  const added = requestChecks(emails, { recheck: !!b.recheck });
  run("UPDATE contacts SET email_status = 'pending' WHERE email IN (SELECT email FROM email_checks WHERE status = 'pending')");
  res.json({ asked: emails.length, added, ...verifySummary() });
});
/** Send the emails held back only because their address couldn't be confirmed (all, or these addresses). */
api.post('/verify/send-held', (req, res) => res.json({ released: sendHeldAnyway(req.body?.emails), ...verifySummary() }));

// ---------------------------------------------------------------- prospect scout
api.get('/scout', (req, res) => res.json(scoutView()));
/** Find emails: { rows: [{ 'First Name': .., 'Last Name': .., Company: .., Website: .., Title: .. }], list_name } */
api.post('/scout', (req, res) => {
  const rows = Array.isArray(req.body?.rows) ? req.body.rows.slice(0, 5000) : [];
  if (!rows.length) return res.status(400).json({ error: 'Add at least one person: first and last name, and their company website' });
  res.json({ ...addScoutJobs(rows, { listName: String(req.body.list_name || '').trim() || null }), ...scoutView() });
});
/** The same from a CSV or Excel file (columns like Apollo's: First Name, Last Name, Company, Website, Title ...). */
api.post('/scout/file', upload.single('file'), wrap(async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'Choose a CSV or Excel file' });
  const { rows } = await parseSpreadsheet(req.file.buffer, req.file.originalname);
  res.json({ ...addScoutJobs(rows.slice(0, 5000), { listName: String(req.body?.list_name || '').trim() || `Scout: ${req.file.originalname}` }), ...scoutView() });
}));
api.delete('/scout/finished', (req, res) => { run("DELETE FROM scout_jobs WHERE status != 'queued'"); res.json(scoutView()); });

/** Responses download: what each person did, with contact, company, campaign and email type. Excel (a sheet per category) or CSV. */
api.get('/responses/options', (req, res) => {
  res.json({ responses: RESPONSES.map(({ key, name }) => ({ key, name })), types: TYPES.map(({ key, name }) => ({ key, name })),
    columns: COLUMNS.map(([key, name, on]) => ({ key, name, on: !!on })),
    periods: Object.entries(PERIODS).map(([key, name]) => ({ key, name })), results: CHECK_RESULTS,
    last_download: { responses: lastDownload('responses'), checks: lastDownload('checks') } });
});
api.get('/responses.:format', wrap(async (req, res) => {
  const list = (v) => String(v || '').split(',').map((x) => x.trim()).filter(Boolean);
  const range = downloadRange(req.query, 'responses');
  const rows = responseRows({ campaign: Number(req.query.campaign) || null, responses: list(req.query.responses), types: list(req.query.types), range });
  const cols = pickColumns(list(req.query.columns));
  const day = new Date().toISOString().slice(0, 10);
  if (req.params.format === 'csv') {
    res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="kokal-responses-${day}.csv"` });
    markDownloaded('responses', req.query, range);
    return res.send(`\ufeff${responsesCsv(rows, cols)}`);
  }
  if (req.params.format !== 'xlsx') return res.status(404).json({ error: 'Not found' });
  res.set({ 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': `attachment; filename="kokal-responses-${day}.xlsx"` });
  const file = await responsesXlsx(rows, cols);
  markDownloaded('responses', req.query, range);
  res.send(file);
}));

/** Address checks download: each checked address with its result (Verified, Doesn't exist ...), contact and company. */
api.get('/address-checks.:format', wrap(async (req, res) => {
  const results = String(req.query.results || '').split(',').map((x) => x.trim()).filter(Boolean);
  const range = downloadRange(req.query, 'checks');
  const rows = checkRows({ results, reasons: VERIFY_REASONS, range });
  const day = new Date().toISOString().slice(0, 10);
  if (req.params.format === 'csv') {
    res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="kokal-address-checks-${day}.csv"` });
    markDownloaded('checks', req.query, range);
    return res.send(`\ufeff${responsesCsv(rows, CHECK_COLUMNS)}`);
  }
  if (req.params.format !== 'xlsx') return res.status(404).json({ error: 'Not found' });
  res.set({ 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': `attachment; filename="kokal-address-checks-${day}.xlsx"` });
  const file = await checksXlsx(rows);
  markDownloaded('checks', req.query, range);
  res.send(file);
}));

api.get('/contacts.csv', (req, res) => {
  const { sql, params } = contactFilter(req.query);
  const rows = all(`SELECT c.first_name, c.last_name, c.email, c.title, c.phone, c.mobile, c.linkedin, c.city, c.country,
      co.name company, co.domain company_domain, c.status, c.email_status, c.last_contacted_at
    FROM contacts c LEFT JOIN companies co ON co.id = c.company_id ${sql} ORDER BY c.id`, ...params);
  const cols = ['first_name', 'last_name', 'email', 'title', 'phone', 'mobile', 'linkedin', 'city', 'country', 'company', 'company_domain', 'status', 'email_status', 'last_contacted_at'];
  const esc = (v) => {
    let s = String(v ?? '');
    if (/^[=+\-@]/.test(s)) s = `'${s}`; // spreadsheet formula injection
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="kokal-contacts.csv"' });
  res.send([cols.join(','), ...rows.map((r) => cols.map((c) => esc(r[c])).join(','))].join('\n'));
});

/** Possible duplicate contacts, merging them, and "Not duplicates". */
api.get('/duplicates', (req, res) => res.json({ ...findDuplicates(), why: DUPLICATE_WHY }));
api.post('/duplicates/merge', (req, res) => {
  const keep = int(req.body?.keep);
  const ids = (Array.isArray(req.body?.ids) ? req.body.ids : []).map(Number).filter(Boolean);
  try { res.json({ kept: mergeContacts(keep, ids), merged: ids.filter((x) => x !== keep).length }); } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});
api.post('/duplicates/ignore', (req, res) => {
  const ids = (Array.isArray(req.body?.ids) ? req.body.ids : []).map(Number).filter(Boolean);
  if (ids.length < 2) return res.status(400).json({ error: 'Pick at least two contacts' });
  res.json({ ignored: ignoreDuplicates(ids) });
});

api.get('/contacts/:id', (req, res) => {
  const c = get('SELECT * FROM contacts WHERE id = ?', int(req.params.id));
  if (!c) return res.status(404).json({ error: 'Not found' });
  res.json({
    ...c,
    extra: JSON.parse(c.extra || '{}'),
    company: c.company_id ? get(`SELECT co.*, m.name manager_name, m.email manager_email FROM companies co
      LEFT JOIN team_members m ON m.id = co.account_manager_id WHERE co.id = ?`, c.company_id) : null,
    messages: all(`SELECT m.id, m.subject, m.status, m.label, m.kind, m.to_email, m.scheduled_at, m.sent_at, m.first_opened_at, m.open_count,
                   m.click_count, m.replied_at, m.error, m.any_time, t.name template_name FROM messages m LEFT JOIN templates t ON t.id = m.template_id
                   WHERE m.contact_id = ? ORDER BY m.id DESC`, c.id),
    events: all('SELECT * FROM events WHERE contact_id = ? ORDER BY id DESC LIMIT 100', c.id),
    inbound: all('SELECT * FROM inbound WHERE contact_id = ? ORDER BY id DESC', c.id),
    lists: all('SELECT l.id, l.name FROM lists l JOIN list_contacts lc ON lc.list_id = l.id WHERE lc.contact_id = ?', c.id),
    referred_by: c.referred_by_contact_id ? get('SELECT id, full_name, email FROM contacts WHERE id = ?', c.referred_by_contact_id) : null,
    referrals: all('SELECT id, full_name, email, status FROM contacts WHERE referred_by_contact_id = ?', c.id),
    suppressed: get('SELECT * FROM suppressions WHERE email = ?', c.email) || null,
  });
});

api.post('/contacts', (req, res) => {
  const b = req.body || {};
  if (!isEmail(b.email)) return res.status(400).json({ error: 'A valid email is required' });
  const mapping = {};
  const row = {};
  for (const f of FIELDS) {
    const key = f.split('.')[1];
    const val = f.startsWith('company.') ? b[`company_${key}`] ?? (key === 'name' ? b.company : undefined) : b[key];
    if (val) { mapping[f] = f; row[f] = val; }
  }
  const mapped = mapRow(row, mapping);
  const r = upsertContact(mapped, { source: 'manual', overwrite: true });
  if (r.error) return res.status(400).json({ error: r.error });
  if (int(b.list_id)) run('INSERT OR IGNORE INTO list_contacts (list_id, contact_id) VALUES (?, ?)', int(b.list_id), r.id);
  let send = null;
  if (int(b.send_template_id)) send = enqueue({ contactIds: [r.id], templateId: int(b.send_template_id), accountId: int(b.account_id) });
  res.json({ ...r, send });
});

const EDITABLE_CONTACT = ['first_name', 'last_name', 'full_name', 'title', 'department', 'seniority', 'phone', 'mobile', 'linkedin',
  'twitter', 'website', 'city', 'state', 'country', 'location', 'notes', 'status', 'company_id'];
api.patch('/contacts/:id', (req, res) => {
  const id = int(req.params.id);
  const b = req.body || {};
  const keys = EDITABLE_CONTACT.filter((k) => k in b);
  if (keys.length) {
    run(`UPDATE contacts SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = datetime('now') WHERE id = ?`, ...keys.map((k) => b[k] === '' ? null : b[k]), id);
  }
  if ('status' in b) logEvent('status_changed', { contactId: id, detail: `manually set to ${b.status}` });
  if (b.status === 'do_not_contact') {
    const c = get('SELECT email FROM contacts WHERE id = ?', id);
    run('INSERT OR IGNORE INTO suppressions (email, reason) VALUES (?, ?)', c.email, 'do_not_contact');
  }
  if (b.status === 'auto') { run("UPDATE contacts SET status = 'new' WHERE id = ?", id); markContactStatus(id); }
  // A customer means their company is the client: the whole company becomes an active account.
  let account = null;
  if (b.status === 'customer') account = convertFromContact(id);
  res.json({ ...get('SELECT * FROM contacts WHERE id = ?', id), account: account && { company: account.company?.name, converted: account.converted, cancelled: account.cancelled } });
});

api.post('/contacts/delete', (req, res) => {
  const ids = (req.body?.ids || []).map(Number).filter(Boolean);
  tx(() => ids.forEach((id) => run('DELETE FROM contacts WHERE id = ?', id)));
  // tidy up companies that no longer have contacts and were created by import
  run('DELETE FROM companies WHERE id NOT IN (SELECT company_id FROM contacts WHERE company_id IS NOT NULL) AND notes IS NULL');
  res.json({ deleted: ids.length });
});

// ---------------------------------------------------------------- companies
api.get('/companies', (req, res) => {
  const conds = [];
  const params = [];
  if (req.query.q) { const like = `%${req.query.q}%`; conds.push('(co.name LIKE ? OR co.domain LIKE ? OR co.industry LIKE ?)'); params.push(like, like, like); }
  if (STAGES.includes(req.query.stage)) { conds.push('co.stage = ?'); params.push(req.query.stage); }
  if (req.query.manager === 'none') conds.push('co.account_manager_id IS NULL');
  else if (int(req.query.manager)) { conds.push('co.account_manager_id = ?'); params.push(int(req.query.manager)); }
  const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
  const limit = Math.min(500, int(req.query.limit, 50));
  const offset = int(req.query.offset, 0);
  const total = get(`SELECT COUNT(*) n FROM companies co ${where}`, ...params).n;
  const items = all(`SELECT co.*,
      (SELECT COUNT(*) FROM contacts c WHERE c.company_id = co.id) contacts,
      (SELECT COUNT(*) FROM contacts c WHERE c.company_id = co.id AND c.status IN ('replied','interested','meeting_booked','customer')) replied,
      (SELECT COUNT(*) FROM contacts c WHERE c.company_id = co.id AND c.status IN ('opened','clicked','opened_no_reply')) opened,
      (SELECT COUNT(*) FROM contacts c WHERE c.company_id = co.id AND c.status NOT IN ('new','queued')) contacted,
      (SELECT MAX(last_contacted_at) FROM contacts c WHERE c.company_id = co.id) last_contacted_at,
      (SELECT name FROM team_members m WHERE m.id = co.account_manager_id) manager_name
    FROM companies co ${where} ORDER BY co.stage = 'active' DESC, contacts DESC, lower(co.name) LIMIT ? OFFSET ?`, ...params, limit, offset);
  res.json({ items, total });
});

api.get('/companies/:id', (req, res) => {
  if (get('SELECT 1 FROM companies WHERE id = ? AND timezone IS NULL', int(req.params.id))) companyTimeZone(int(req.params.id));
  const co = get('SELECT * FROM companies WHERE id = ?', int(req.params.id));
  if (!co) return res.status(404).json({ error: 'Not found' });
  res.json({
    ...co,
    manager: co.account_manager_id ? get('SELECT id, name, email, role FROM team_members WHERE id = ?', co.account_manager_id) : null,
    assignments: all(`SELECT a.*, m.name member_name FROM assignments a LEFT JOIN team_members m ON m.id = a.member_id
                      WHERE a.company_id = ? ORDER BY a.id DESC LIMIT 20`, co.id),
    contacts: all(`SELECT c.*, (SELECT label FROM messages m WHERE m.contact_id = c.id AND m.status != 'cancelled' ORDER BY m.status = 'queued', m.id DESC LIMIT 1) last_label
                   FROM contacts c WHERE c.company_id = ? ORDER BY c.full_name`, co.id),
    inbound: all('SELECT i.*, c.full_name contact_name FROM inbound i JOIN contacts c ON c.id = i.contact_id WHERE c.company_id = ? ORDER BY i.id DESC LIMIT 50', co.id),
    events: all(`SELECT e.*, c.full_name contact_name, c.email FROM events e JOIN contacts c ON c.id = e.contact_id
                 WHERE c.company_id = ? ORDER BY e.id DESC LIMIT 100`, co.id),
  });
});

api.patch('/companies/:id', (req, res) => {
  const cols = ['name', 'website', 'industry', 'size', 'location', 'linkedin', 'phone', 'description', 'notes'];
  const b = req.body || {};
  const keys = cols.filter((k) => k in b);
  if (keys.length) run(`UPDATE companies SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = datetime('now') WHERE id = ?`, ...keys.map((k) => b[k]), int(req.params.id));
  if (keys.length && queueCompany(int(req.params.id), 'company.updated')) sendToTms();
  // Time zone: pick one by hand, or send '' to have it worked out again from the location.
  if ('timezone' in b) {
    if (b.timezone && !isTimeZone(b.timezone)) return res.status(400).json({ error: `"${b.timezone}" is not a time zone. Use one like Europe/Berlin.` });
    run('UPDATE companies SET timezone = ?, timezone_from = ? WHERE id = ?', b.timezone || null, b.timezone ? 'manual' : null, int(req.params.id));
    if (!b.timezone) companyTimeZone(int(req.params.id));
    // Emails already waiting for this company follow the new zone.
    run(`UPDATE messages SET recipient_tz = NULL WHERE status = 'queued' AND contact_id IN (SELECT id FROM contacts WHERE company_id = ?)`, int(req.params.id));
  } else if ('location' in b) {
    const co = get('SELECT timezone_from FROM companies WHERE id = ?', int(req.params.id));
    if (co && co.timezone_from !== 'manual') { run('UPDATE companies SET timezone = NULL WHERE id = ?', int(req.params.id)); companyTimeZone(int(req.params.id)); }
  }
  res.json(get('SELECT * FROM companies WHERE id = ?', int(req.params.id)));
});

api.post('/companies/:id/convert', (req, res) => {
  try { sendToTms(); res.json(convertCompany(int(req.params.id), { memberId: int(req.body?.member_id) || null, note: req.body?.note || null })); } catch (e) { res.status(400).json({ error: e.message }); }
});
api.post('/contacts/:id/convert', (req, res) => {
  try { sendToTms(); res.json(convertFromContact(int(req.params.id), { memberId: int(req.body?.member_id) || null, note: req.body?.note || null })); } catch (e) { res.status(400).json({ error: e.message }); }
});
api.post('/companies/:id/assign', (req, res) => {
  try { sendToTms(); res.json(assignCompany(int(req.params.id), int(req.body?.member_id) || null, { note: req.body?.note || null })); } catch (e) { res.status(400).json({ error: e.message }); }
});
api.post('/companies/:id/stage', (req, res) => {
  try { sendToTms(); res.json(setStage(int(req.params.id), req.body?.stage)); } catch (e) { res.status(400).json({ error: e.message }); }
});
api.get('/companies/:id/handover-preview', (req, res) => {
  const co = get('SELECT * FROM companies WHERE id = ?', int(req.params.id));
  const m = co?.account_manager_id && get('SELECT * FROM team_members WHERE id = ?', co.account_manager_id);
  if (!m) return res.status(400).json({ error: 'No account manager assigned' });
  res.json(handoverEmail(co.id, m));
});

// ---------------------------------------------------------------- Kokal TMS link (src/tms.js)
/** Send waiting changes to the TMS now, without holding up the request. The worker retries what fails. */
function sendToTms() { setImmediate(() => pushTms().catch((e) => console.error(`[tms] ${e.message}`))); }
const tmsAdmin = (req, res, next) => (config.noAuth || req.user?.role === 'admin' ? next() : res.status(403).json({ error: 'Only your company admins can change the TMS link' }));
api.get('/tms', (req, res) => res.json(tmsLink()));
api.put('/tms', tmsAdmin, (req, res) => {
  try { res.json(setTmsLink({ url: req.body?.url, secret: req.body?.secret })); } catch (e) { res.status(e.status || 400).json({ error: e.message }); }
});
api.post('/tms/test', tmsAdmin, wrap(async (req, res) => {
  try { await testTms(); res.json({ ok: true }); } catch (e) { res.status(400).json({ error: e.message }); }
}));
api.post('/tms/sync', tmsAdmin, wrap(async (req, res) => {
  const queued = queueAllActive();
  const r = await pushTms({ limit: 500 });
  res.json({ queued, ...r, ...tmsLink() });
}));
api.get('/companies/:id/tms', (req, res) => {
  const id = tmsCustomerId(int(req.params.id));
  const url = getSettings().tms_url;
  res.json({ url: id && url ? `${url}/#/customers/${id}` : null });
});

// ---------------------------------------------------------------- team
api.get('/team', (req, res) => res.json(teamOverview()));
api.post('/team', (req, res) => {
  const b = req.body || {};
  if (!String(b.name || '').trim()) return res.status(400).json({ error: 'Name is required' });
  if (!isEmail(b.email)) return res.status(400).json({ error: 'A valid email is required' });
  if (get('SELECT id FROM team_members WHERE email = ?', b.email.trim())) return res.status(400).json({ error: 'That email is already on the team' });
  const r = run('INSERT INTO team_members (name, email, role, capacity) VALUES (?, ?, ?, ?)', b.name.trim(), b.email.trim(),
    ROLES[b.role] ? b.role : 'account_manager', Math.max(1, int(b.capacity, 25)));
  res.json(get('SELECT * FROM team_members WHERE id = ?', Number(r.lastInsertRowid)));
});
api.patch('/team/:id', (req, res) => {
  const id = int(req.params.id);
  const m = get('SELECT * FROM team_members WHERE id = ?', id);
  if (!m) return res.status(404).json({ error: 'Not found' });
  const b = req.body || {};
  if ('email' in b && !isEmail(b.email)) return res.status(400).json({ error: 'A valid email is required' });
  const sets = [];
  const vals = [];
  if (b.name) { sets.push('name = ?'); vals.push(String(b.name).trim()); }
  if (b.email) { sets.push('email = ?'); vals.push(String(b.email).trim()); }
  if (ROLES[b.role]) { sets.push('role = ?'); vals.push(b.role); }
  if ('capacity' in b) { sets.push('capacity = ?'); vals.push(Math.max(1, int(b.capacity, 25))); }
  if (sets.length) run(`UPDATE team_members SET ${sets.join(', ')} WHERE id = ?`, ...vals, id);
  let result = {};
  if (b.active === false || b.active === 0) { run('UPDATE team_members SET active = 0 WHERE id = ?', id); result = releaseMember(id, 'manager deactivated'); }
  else if (b.active === true || b.active === 1) run('UPDATE team_members SET active = 1 WHERE id = ?', id);
  if (ROLES[b.role] && b.role !== 'account_manager') result = releaseMember(id, 'no longer an account manager');
  res.json({ ...get('SELECT * FROM team_members WHERE id = ?', id), ...result });
});
api.delete('/team/:id', (req, res) => {
  const id = int(req.params.id);
  const r = releaseMember(id, 'manager removed');
  run('DELETE FROM team_members WHERE id = ?', id);
  res.json({ deleted: true, ...r });
});

// ---------------------------------------------------------------- lists
api.get('/lists', (req, res) => {
  res.json(all(`SELECT l.*, COUNT(lc.contact_id) contacts,
      SUM(c.status NOT IN ('new','queued')) contacted
    FROM lists l LEFT JOIN list_contacts lc ON lc.list_id = l.id LEFT JOIN contacts c ON c.id = lc.contact_id
    GROUP BY l.id ORDER BY l.id DESC`));
});
api.patch('/lists/:id', (req, res) => {
  if (req.body?.name) run('UPDATE lists SET name = ? WHERE id = ?', req.body.name, int(req.params.id));
  res.json({ ok: true });
});
api.delete('/lists/:id', (req, res) => {
  run('DELETE FROM lists WHERE id = ?', int(req.params.id));
  res.json({ ok: true });
});
api.post('/lists/:id/add', (req, res) => {
  const ids = (req.body?.ids || []).map(Number);
  tx(() => ids.forEach((id) => run('INSERT OR IGNORE INTO list_contacts (list_id, contact_id) VALUES (?, ?)', int(req.params.id), id)));
  res.json({ ok: true });
});

// ---------------------------------------------------------------- import
const uploads = new Map(); // upload_id -> { headers, rows, filename, at }

api.post('/import/preview', upload.single('file'), wrap(async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No file uploaded' });
  const { headers, rows } = await parseSpreadsheet(req.file.buffer, req.file.originalname);
  if (!rows.length) return res.status(400).json({ error: 'No data rows found in the file' });
  for (const [k, v] of uploads) if (Date.now() - v.at > 3600e3) uploads.delete(k);
  const id = token(8);
  uploads.set(id, { headers, rows, filename: req.file.originalname, at: Date.now(), ws: wsKey() });
  const mapping = detectMapping(headers);
  const withEmail = rows.filter((r) => mapRow(r, mapping).email).length;
  res.json({ upload_id: id, filename: req.file.originalname, headers, mapping, fields: FIELDS, total: rows.length, with_email: withEmail, sample: rows.slice(0, 5),
    summary: summarizeImport(rows, mapping) });
}));

// What the import would do with a changed column mapping (nothing is saved).
api.post('/import/summary', (req, res) => {
  const b = req.body || {};
  const up = uploads.get(b.upload_id)?.ws === wsKey() ? uploads.get(b.upload_id) : null;
  if (!up) return res.status(400).json({ error: 'Upload expired, please upload the file again' });
  res.json(summarizeImport(up.rows, b.mapping || detectMapping(up.headers)));
});

api.post('/import/commit', (req, res) => {
  const b = req.body || {};
  const up = uploads.get(b.upload_id)?.ws === wsKey() ? uploads.get(b.upload_id) : null;
  if (!up) return res.status(400).json({ error: 'Upload expired, please upload the file again' });
  const mapping = b.mapping || detectMapping(up.headers);
  const result = importRows(up.rows, mapping, { listName: b.list_name, sourceFile: up.filename, overwrite: !!b.overwrite });
  uploads.delete(b.upload_id);
  // One-click: email the newly added contacts right away.
  if (int(b.send_template_id)) {
    const ids = b.send_to === 'all' ? result.contact_ids : result.new_contact_ids;
    try {
      result.send = ids.length ? enqueue({ contactIds: ids, templateId: int(b.send_template_id), accountId: b.account_id === 'rotate' ? 'rotate' : int(b.account_id), listId: result.list_id })
        : { queued: 0, skipped: [] };
    } catch (e) { result.send = { error: e.message }; }
  }
  res.json(result);
});

// ---------------------------------------------------------------- templates
/** A template's follow-up category from the request: [step 1-5 or null, when]. */
function followupCategory(b = {}) {
  const step = int(b.followup_step, 0);
  if (!(step >= 1 && step <= 5)) return [null, 'any'];
  return [step, WHEN[b.followup_when] ? b.followup_when : 'any'];
}
api.get('/templates', (req, res) => {
  res.json(all(`SELECT t.*, (SELECT COUNT(*) FROM messages m WHERE m.template_id = t.id AND m.sent_at IS NOT NULL) sent,
      (SELECT COUNT(*) FROM messages m WHERE m.template_id = t.id AND m.first_opened_at IS NOT NULL) opened,
      (SELECT COUNT(*) FROM messages m WHERE m.template_id = t.id AND m.replied_at IS NOT NULL) replied
    FROM templates t ORDER BY t.id DESC`));
});
api.post('/templates', (req, res) => {
  const { name, subject, body } = req.body || {};
  if (!name || !subject || !body) return res.status(400).json({ error: 'Name, subject and body are required' });
  const [step, when] = followupCategory(req.body);
  const r = run('INSERT INTO templates (name, subject, body, followup_step, followup_when) VALUES (?, ?, ?, ?, ?)', name, subject, body, step, when);
  if (step) setImmediate(() => { if (followupRound()) processQueue().catch(() => {}); });
  res.json(get('SELECT * FROM templates WHERE id = ?', Number(r.lastInsertRowid)));
});
api.put('/templates/:id', (req, res) => {
  const { name, subject, body } = req.body || {};
  const [step, when] = followupCategory(req.body);
  run("UPDATE templates SET name = ?, subject = ?, body = ?, followup_step = ?, followup_when = ?, updated_at = datetime('now') WHERE id = ?", name, subject, body, step, when, int(req.params.id));
  if (step) setImmediate(() => { if (followupRound()) processQueue().catch(() => {}); });
  res.json(get('SELECT * FROM templates WHERE id = ?', int(req.params.id)));
});
api.delete('/templates/:id', (req, res) => {
  run('DELETE FROM templates WHERE id = ?', int(req.params.id));
  res.json({ ok: true });
});
api.post('/templates/preview', (req, res) => {
  const b = req.body || {};
  const tpl = int(b.template_id) ? get('SELECT * FROM templates WHERE id = ?', int(b.template_id)) : { subject: b.subject || '', body: b.body || '' };
  const contact = int(b.contact_id) ? get('SELECT * FROM contacts WHERE id = ?', int(b.contact_id))
    : get('SELECT * FROM contacts ORDER BY id DESC LIMIT 1') || { first_name: 'Alex', last_name: 'Sample', full_name: 'Alex Sample', email: 'alex@example.com', title: 'Head of Operations' };
  const company = contact?.company_id ? get('SELECT * FROM companies WHERE id = ?', contact.company_id) : { name: 'Example Co', domain: 'example.com' };
  const account = int(b.account_id) ? get('SELECT * FROM mail_accounts WHERE id = ?', int(b.account_id)) : get('SELECT * FROM mail_accounts WHERE active = 1 ORDER BY id LIMIT 1');
  const out = renderEmail({ template: tpl, contact, company, account: account || {}, token: 'preview', settings: { ...getSettings(), track_opens: '0', track_clicks: '0' } });
  res.json({ ...out, to: contact?.email });
});

// ---------------------------------------------------------------- mail accounts
const ACCOUNT_COLS = ['name', 'from_name', 'from_email', 'reply_to', 'smtp_host', 'smtp_port', 'smtp_secure', 'smtp_user',
  'imap_host', 'imap_port', 'imap_secure', 'imap_user', 'imap_mailbox', 'per_minute', 'daily_limit', 'signature', 'active',
  'min_delay_sec', 'max_delay_sec', 'window_start', 'window_end', 'send_days', 'timezone', 'warmup_enabled', 'warmup_start',
  'warmup_increment', 'provider_caps', 'speed_preset', 'role', 'provider'];
const INT_COLS = ['smtp_port', 'imap_port', 'per_minute', 'daily_limit', 'min_delay_sec', 'max_delay_sec', 'warmup_start', 'warmup_increment'];
const BOOL_COLS = ['smtp_secure', 'imap_secure', 'active', 'warmup_enabled'];
const MASK = '••••••••';
const publicAccount = (a) => a && ({ ...a, smtp_pass: a.smtp_pass ? MASK : '', imap_pass: a.imap_pass ? MASK : '', api_token: a.api_token ? MASK : '',
  oauth_refresh: undefined, oauth_access: undefined, oauth: a.transport === 'oauth' ? a.oauth_provider : null,
  connector: CONNECTORS[a.provider]?.name || null,
  paused: !!(a.paused_until && new Date(`${a.paused_until.replace(' ', 'T')}Z`) > new Date()),
  allowance_today: dailyAllowance(a), warnings: speedWarnings(a), main: isMainAccount(a), outreach: !!a.active && a.role === 'outreach' && !isMainAccount(a), inbox: a.role === 'inbox', direct: a.transport === 'direct' });

function accountValues(b) {
  const vals = {};
  for (const k of ACCOUNT_COLS) {
    if (!(k in b)) continue;
    if (INT_COLS.includes(k)) vals[k] = int(b[k], 0);
    else if (BOOL_COLS.includes(k)) vals[k] = b[k] && b[k] !== '0' && b[k] !== 'false' ? 1 : 0;
    else if (k === 'provider_caps') vals[k] = JSON.stringify(typeof b[k] === 'string' ? JSON.parse(b[k] || '{}') : b[k]);
    else vals[k] = b[k] === '' || b[k] == null ? null : String(b[k]);
  }
  for (const k of ['window_start', 'window_end', 'send_days', 'timezone']) if (k in vals && vals[k] == null) delete vals[k];
  if (b.smtp_pass && b.smtp_pass !== MASK) vals.smtp_pass = encrypt(b.smtp_pass);
  if (b.imap_pass && b.imap_pass !== MASK) vals.imap_pass = encrypt(b.imap_pass);
  if (b.imap_same_as_smtp) { vals.imap_user = null; vals.imap_pass = null; }
  if ('api_token' in b && b.api_token !== MASK) vals.api_token = b.api_token ? encrypt(String(b.api_token).trim()) : null;
  if ('provider' in vals && vals.provider && !CONNECTORS[vals.provider]) vals.provider = null;
  // A connector that isn't SMTP sets how the sender sends; picking another provider goes back to SMTP.
  if ('provider' in b && b.transport !== 'direct') vals.transport = CONNECTORS[vals.provider]?.transport || 'smtp';
  return vals;
}

/** SMTP + IMAP connection test on a stored or not-yet-saved account. */
async function testConnection(a) {
  const out = { smtp: null, imap: null };
  if (a.transport === 'smtpprovider') {
    return { smtp: await testApiToken(a), imap: 'not needed: replies go to the From address' };
  }
  if (a.transport === 'oauth') {
    try { await transportFor(a).verify(); out.smtp = 'ok'; } catch (e) { out.smtp = e.response || e.message; }
    const client = new ImapFlow({ host: a.imap_host, port: Number(a.imap_port) || 993, secure: true, logger: false, auth: await imapAuth(a).catch(() => ({ user: a.imap_user })) });
    client.on('error', () => {});
    try { await client.connect(); const box = await client.mailboxOpen(a.imap_mailbox || 'INBOX', { readOnly: true }); out.imap = 'ok'; out.imap_messages = box.exists; } catch (e) { out.imap = e.responseText || e.message; }
    try { await client.logout(); } catch { /* ignore */ }
    return out;
  }
  if (a.transport === 'direct' || a.role === 'inbox') {
    return { smtp: a.role === 'inbox' ? 'built in: receives replies and bounces' : 'built-in mail server (no login needed)', imap: 'not needed: replies come to the built-in reply inbox' };
  }
  const t = nodemailer.createTransport({ host: a.smtp_host, port: Number(a.smtp_port), secure: !!a.smtp_secure, connectionTimeout: 15000, greetingTimeout: 10000,
    auth: a.smtp_user ? { user: a.smtp_user, pass: decrypt(a.smtp_pass) } : undefined,
    tls: process.env.SMTP_ALLOW_SELF_SIGNED === '1' ? { rejectUnauthorized: false } : undefined });
  try { await t.verify(); out.smtp = 'ok'; } catch (e) { out.smtp = e.response || e.message; } finally { t.close(); }
  if (a.imap_host) {
    const client = new ImapFlow({ host: a.imap_host, port: Number(a.imap_port) || 993, secure: !!a.imap_secure, logger: false,
      auth: { user: a.imap_user || a.smtp_user, pass: decrypt(a.imap_pass || a.smtp_pass) } });
    client.on('error', () => {});
    try {
      await client.connect();
      const box = await client.mailboxOpen(a.imap_mailbox || 'INBOX', { readOnly: true });
      out.imap = 'ok';
      out.imap_messages = box.exists;
    } catch (e) { out.imap = e.responseText || e.message; }
    try { await client.logout(); } catch { /* ignore */ }
  } else out.imap = a.role === 'main' ? 'not used (this mailbox only sends your replies)' : CONNECTORS[a.provider] ? 'not needed: replies come to your reply address' : 'not configured (reply / bounce detection disabled)';
  if (CONNECTORS[a.provider]?.bounces && a.api_token) out.api = await testApiToken(a);
  return out;
}

api.get('/connectors', (req, res) => res.json(connectorList()));
// Sign in with Google / Microsoft: the company's own apps (admins), then anyone adds their mailbox by signing in.
api.get('/oauth', (req, res) => res.json(oauthView()));
api.put('/oauth/:provider', (req, res) => {
  const p = req.params.provider;
  if (!OAUTH[p]) return res.status(404).json({ error: 'Google or Microsoft only' });
  if (!config.noAuth && req.user?.role !== 'admin') return res.status(403).json({ error: 'Only your company admins can set this up' });
  const id = String(req.body?.client_id || '').trim();
  const secret = String(req.body?.client_secret || '').trim();
  if (!id) { setSettings({ [`${p}_client_id`]: '', [`${p}_client_secret`]: '' }); return res.json(oauthView()); }
  if (!/^[\w.@-]{8,200}$/.test(id)) return res.status(400).json({ error: 'Paste the client ID (application ID) exactly as shown.' });
  if (!secret && !getSettings()[`${p}_client_secret`]) return res.status(400).json({ error: 'Paste the client secret too.' });
  setSettings({ [`${p}_client_id`]: id, ...(secret && secret !== MASK ? { [`${p}_client_secret`]: encrypt(secret) } : {}) });
  res.json(oauthView());
});
api.get('/oauth/:provider/start', (req, res) => {
  try { res.json({ url: startUrl(req.params.provider, { user: req.user?.id ?? null, ws: currentWorkspace() }) }); } catch (e) { res.status(e.status || 400).json({ error: e.message }); }
});
// The provider sends the browser back here after sign-in.
api.get('/oauth/callback', wrap(async (req, res) => {
  const back = (q) => res.redirect(`/#/settings?${new URLSearchParams(q)}`);
  if (req.query.error) return back({ oauth_error: String(req.query.error_description || req.query.error).slice(0, 200) });
  try {
    const a = await finishSignIn(req.query.state, req.query.code, req.user?.id ?? null);
    resetPacing();
    logEvent('mailbox_signed_in', { detail: `${a.from_email} (${a.oauth_provider})` });
    back({ connected: a.from_email });
  } catch (e) { back({ oauth_error: e.message.slice(0, 200) }); }
}));
api.get('/accounts', (req, res) => res.json(all('SELECT * FROM mail_accounts ORDER BY id').map(publicAccount)));
api.post('/accounts', (req, res) => {
  const b = req.body || {};
  const preset = SPEED_PRESETS[b.speed_preset || 'outlook-safe'];
  const v = accountValues({ ...(preset ? { ...preset, provider_caps: preset.provider_caps } : {}), ...b });
  delete v.label;
  if (!v.from_email || !v.smtp_host) return res.status(400).json({ error: 'From email and SMTP host are required' });
  v.name ||= v.from_email;
  const keys = Object.keys(v);
  const r = run(`INSERT INTO mail_accounts (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`, ...keys.map((k) => v[k]));
  res.json(publicAccount(get('SELECT * FROM mail_accounts WHERE id = ?', Number(r.lastInsertRowid))));
});
api.put('/accounts/:id', (req, res) => {
  const v = accountValues(req.body || {});
  // Senders on Kokal's own mail server stay there: editing their speed or signature never turns them into SMTP.
  if (get('SELECT transport FROM mail_accounts WHERE id = ?', int(req.params.id))?.transport === 'direct') { delete v.transport; delete v.provider; }
  // Signed in with Google / Microsoft: its servers and login come from the sign-in, not from the form.
  if (get('SELECT transport FROM mail_accounts WHERE id = ?', int(req.params.id))?.transport === 'oauth') {
    for (const k of ['transport', 'provider', 'from_email', 'smtp_host', 'smtp_port', 'smtp_secure', 'smtp_user', 'smtp_pass', 'imap_host', 'imap_port', 'imap_secure', 'imap_user', 'imap_pass']) delete v[k];
  }
  const keys = Object.keys(v);
  if (keys.length) run(`UPDATE mail_accounts SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`, ...keys.map((k) => v[k]), int(req.params.id));
  resetPacing();
  res.json(publicAccount(get('SELECT * FROM mail_accounts WHERE id = ?', int(req.params.id))));
});
api.delete('/accounts/:id', (req, res) => {
  run('DELETE FROM mail_accounts WHERE id = ?', int(req.params.id));
  res.json({ ok: true });
});
api.post('/accounts/:id/test', wrap(async (req, res) => {
  const a = get('SELECT * FROM mail_accounts WHERE id = ?', int(req.params.id));
  if (!a) return res.status(404).json({ error: 'Not found' });
  res.json(await testConnection(a));
}));
// Test from the form before saving (passwords not yet stored; masked ones fall back to the saved account).
api.post('/accounts/test', wrap(async (req, res) => {
  const b = req.body || {};
  const saved = int(b.id) ? get('SELECT * FROM mail_accounts WHERE id = ?', int(b.id)) : {};
  const v = accountValues(b);
  const a = { ...saved, ...v };
  if (!a.smtp_host) return res.status(400).json({ error: 'Enter the SMTP host first' });
  if (!a.smtp_user) a.smtp_user = a.from_email;
  res.json(await testConnection(a));
}));
api.post('/accounts/:id/resume', (req, res) => {
  resumeAccount(int(req.params.id));
  res.json({ ok: true });
});
// ---------------------------------------------------------------- AI: connection, technician, sales bot (src/ai/*)
const aiAdmin = (req, res, next) => (config.noAuth || req.user?.role === 'admin' ? next() : res.status(403).json({ error: 'Only your company admins can change this' }));
const aiErr = (res, e) => res.status(e.status || 400).json({ error: e.message, code: e.code });
const aiSettings = () => { const s = getSettings(); return { tech_mode: techMode(), auto_score: s.ai_auto_score === '1', company_pitch: s.ai_company_pitch || '', terminal: hostAvailable() }; };
api.get('/ai', (req, res) => res.json({ ...aiView(), ...aiSettings() }));
api.put('/ai/connect', aiAdmin, wrap(async (req, res) => {
  try { res.json({ ...(await aiConnect({ key: req.body?.key, service: req.body?.service, baseUrl: req.body?.base_url, model: req.body?.model })), ...aiSettings() }); } catch (e) { aiErr(res, e); }
}));
api.put('/ai/model', aiAdmin, (req, res) => { try { res.json({ ...aiSetModel(String(req.body?.model || '')), ...aiSettings() }); } catch (e) { aiErr(res, e); } });
api.delete('/ai', aiAdmin, (req, res) => res.json({ ...aiDisconnect(), ...aiSettings() }));
api.put('/ai/settings', aiAdmin, (req, res) => {
  const b = req.body || {};
  const v = {};
  if ('tech_mode' in b) { if (!['off', 'ask', 'auto'].includes(b.tech_mode)) return res.status(400).json({ error: 'off, ask or auto' }); v.ai_tech_mode = b.tech_mode; }
  if ('auto_score' in b) v.ai_auto_score = b.auto_score ? '1' : '0';
  if ('company_pitch' in b) v.ai_company_pitch = String(b.company_pitch || '').slice(0, 2000);
  setSettings(v);
  if (v.ai_tech_mode) logEvent('ai_technician_mode', { detail: `${req.user?.email || 'admin'}: ${v.ai_tech_mode}` });
  res.json({ ...aiView(), ...aiSettings() });
});
// The chats: the technician's (admins) and each person's assistant.
const aiThread = (req) => {
  const kind = req.params.kind;
  if (!['technician', 'assistant'].includes(kind)) throw Object.assign(new Error('No such chat'), { status: 404 });
  if (kind === 'technician' && !config.noAuth && req.user?.role !== 'admin') throw Object.assign(new Error('Only admins talk to the technician'), { status: 403 });
  return threadFor(kind, kind === 'assistant' ? req.user?.id ?? null : null);
};
const aiCtx = (req) => ({ by: req.user?.email || 'admin' });
api.get('/ai/chat/:kind', (req, res) => { try { res.json(threadView(aiThread(req).id)); } catch (e) { aiErr(res, e); } });
api.post('/ai/chat/:kind', (req, res) => {
  try {
    if (!aiReady()) throw Object.assign(new Error('Connect an AI model in Settings → AI first.'), { status: 400, code: 'KOKAL_NO_AI' });
    const t = aiThread(req);
    sendMessage(t.id, req.body?.text, aiCtx(req));
    res.json(threadView(t.id));
  } catch (e) { aiErr(res, e); }
});
api.post('/ai/chat/:kind/new', (req, res) => {
  try { aiThread(req); res.json(threadView(resetThread(req.params.kind, req.params.kind === 'assistant' ? req.user?.id ?? null : null).id)); } catch (e) { aiErr(res, e); }
});
api.post('/ai/actions/:id', wrap(async (req, res) => {
  const a = get('SELECT a.*, t.kind, t.user_id FROM ai_actions a JOIN ai_threads t ON t.id = a.thread_id WHERE a.id = ?', int(req.params.id));
  if (!a) return res.status(404).json({ error: 'Not found' });
  if (a.kind === 'technician' && !config.noAuth && req.user?.role !== 'admin') return res.status(403).json({ error: 'Only admins approve the technician\'s commands' });
  if (a.kind === 'assistant' && !config.noAuth && a.user_id && a.user_id !== req.user?.id) return res.status(403).json({ error: 'That is someone else\'s chat' });
  try {
    await aiDecide(a.id, { approve: !!req.body?.approve, note: req.body?.note || '', confirm: !!req.body?.confirm, by: req.user?.email || 'admin' }, aiCtx(req));
    if (a.kind === 'technician') logEvent('ai_technician_action', { detail: `${req.user?.email || 'admin'} ${req.body?.approve ? 'approved' : 'declined'}: ${String(JSON.parse(a.input).command || a.name).slice(0, 200)}` });
    res.json(threadView(a.thread_id));
  } catch (e) { aiErr(res, e); }
}));
// The sales bot on one reply: a draft answer and the lead's score.
api.post('/inbound/:id/ai-draft', wrap(async (req, res) => { try { res.json(await draftReply(int(req.params.id))); } catch (e) { aiErr(res, e); } }));
api.delete('/inbound/:id/ai-draft', (req, res) => { run('DELETE FROM ai_drafts WHERE inbound_id = ?', int(req.params.id)); res.json({ ok: true }); });
api.post('/inbound/:id/ai-score', wrap(async (req, res) => { try { res.json(await scoreReply(int(req.params.id))); } catch (e) { aiErr(res, e); } }));
api.post('/ai/write-email', wrap(async (req, res) => {
  const b = req.body || {};
  if (!String(b.brief || '').trim() && !b.current?.body) return res.status(400).json({ error: 'Say in a few words what the email is about.' });
  try { res.json(await writeEmail({ brief: String(b.brief || ''), step: int(b.step, 0), tone: String(b.tone || 'friendly').slice(0, 40), current: b.current || null })); } catch (e) { aiErr(res, e); }
}));

// ---------------------------------------------------------------- health checks (admins)
const adminOnly = (req, res, next) => (config.noAuth || req.user?.role === 'admin' ? next() : res.status(403).json({ error: 'Only your company admins can change health checks' }));
api.get('/health-key', adminOnly, (req, res) => res.json(healthKeyView()));
api.post('/health-key', adminOnly, (req, res) => res.json({ key: makeHealthKey(), ...healthKeyView() }));
api.delete('/health-key', adminOnly, (req, res) => { dropHealthKey(); res.json(healthKeyView()); });
api.get('/health-report', adminOnly, (req, res) => res.json({ ...healthReport(), technician: technicianView() }));
api.post('/technician/round', adminOnly, wrap(async (req, res) => { await technicianRound(); res.json({ ...healthReport(), technician: technicianView() }); }));
// A Hostinger API token lets the technician add missing DNS records. Tested before it is kept.
api.post('/technician/dns-token', adminOnly, wrap(async (req, res) => {
  const token = String(req.body?.token || '').trim();
  const zone = String(getSettings().primary_domain || '').trim();
  if (!token) return res.status(400).json({ error: 'Paste the Hostinger API token' });
  if (!zone) return res.status(400).json({ error: 'Set up your main domain in Email setup first' });
  const r = await fetch(`https://developers.hostinger.com/api/dns/v1/zones/${zone}`, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' } }).catch(() => null);
  if (!r?.ok) return res.status(400).json({ error: `Hostinger didn't accept that token for ${zone}${r ? ` (${r.status})` : ''}. Make one in hPanel → Account → API, with access to DNS.` });
  setSettings({ hostinger_api_token: token });
  res.json(technicianView());
}));
api.delete('/technician/dns-token', adminOnly, (req, res) => { setSettings({ hostinger_api_token: '' }); res.json(technicianView()); });

api.post('/accounts/:id/warmup', (req, res) => {
  try { res.json({ warmup: setWarmup(int(req.params.id), !!req.body?.on) }); } catch (e) { res.status(e.status || 400).json({ error: e.message }); }
});
api.post('/accounts/:id/pause', (req, res) => {
  const id = int(req.params.id);
  if (!get('SELECT 1 FROM mail_accounts WHERE id = ?', id)) return res.status(404).json({ error: 'No such sender' });
  pauseByHand(id, req.user?.name || req.user?.email || '');
  res.json({ ok: true });
});

// ---------------------------------------------------------------- sending speed
api.get('/pacing/presets', (req, res) => res.json(SPEED_PRESETS));
api.post('/pacing/simulate', (req, res) => {
  const b = req.body || {};
  const r = simulate(b.account || SPEED_PRESETS['outlook-safe'], { count: Math.min(20000, int(b.count, 500)), mix: b.mix, alreadySentDays: int(b.already_sent_days, 0) });
  res.json({ finish: r.finish, days: r.days, perDay: r.perDay, unsent: r.unsent, warnings: speedWarnings(b.account || {}) });
});

api.post('/accounts/:id/send-test', wrap(async (req, res) => {
  const a = get('SELECT * FROM mail_accounts WHERE id = ?', int(req.params.id));
  const to = req.body?.to;
  if (!a || !isEmail(to)) return res.status(400).json({ error: 'Valid "to" address required' });
  const info = await transportFor(a).sendMail({
    from: { name: a.from_name || '', address: a.from_email }, to, subject: `${brandName()} test email`,
    text: `This is a test from ${brandName()} using the "${a.name}" account. If you got this, sending works.`,
  });
  res.json({ ok: true, response: info.response });
}));
api.post('/accounts/:id/poll', wrap(async (req, res) => {
  const a = get('SELECT * FROM mail_accounts WHERE id = ?', int(req.params.id));
  res.json(await pollAccount(a));
}));

// ---------------------------------------------------------------- sending
// One-click send: to explicit contact ids, a whole list, a company, or "everything matching this filter".
api.post('/send', wrap(async (req, res) => {
  const b = req.body || {};
  let ids = (b.contact_ids || []).map(Number).filter(Boolean);
  if (!ids.length && b.filter) {
    const { sql, params } = contactFilter(b.filter);
    ids = all(`SELECT c.id FROM contacts c LEFT JOIN companies co ON co.id = c.company_id ${sql}`, ...params).map((r) => r.id);
  }
  if (!ids.length) return res.status(400).json({ error: 'No contacts selected' });
  try {
    const r = enqueue({
      contactIds: ids, templateId: int(b.template_id), accountId: b.account_id === 'rotate' ? 'rotate' : int(b.account_id), campaignName: b.campaign_name,
      listId: int(b.filter?.list_id), allowRepeat: !!b.allow_repeat, anyTime: !!b.any_time,
      scheduledAt: b.scheduled_at ? new Date(b.scheduled_at).toISOString().replace('T', ' ').slice(0, 19) : null,
    });
    processQueue().catch(() => {});
    const ids2 = !b.account_id || b.account_id === 'rotate' ? outreachAccounts().map((x) => x.id) : [int(b.account_id) || outreachAccounts()[0]?.id];
    res.json({ ...r, estimate: estimate(r.queued, ids2) });
  } catch (e) { res.status(400).json({ error: e.message }); }
}));

api.get('/send/estimate', (req, res) => {
  const ids = !req.query.account_id || req.query.account_id === 'rotate' ? outreachAccounts().map((x) => x.id) : [int(req.query.account_id) || outreachAccounts()[0]?.id].filter(Boolean);
  res.json({ estimate: estimate(int(req.query.count, 0), ids), accounts: ids.length });
});

// Open pages ask every few seconds; they refresh in place only when this changes.
// The page's own code: a fingerprint of public/, so open pages reload themselves after an update.
let appBuild = null;
export function appBuildId() {
  if (appBuild) return appBuild;
  const h = crypto.createHash('sha256');
  for (const f of ['index.html', 'app.js', 'styles.css', 'dnspdf.js']) { try { h.update(fs.readFileSync(new URL(`../../public/${f}`, import.meta.url))); } catch { /* missing */ } }
  appBuild = h.digest('hex').slice(0, 12);
  return appBuild;
}
api.get('/live', (req, res) => { res.set('Cache-Control', 'no-store'); res.json({ v: liveVersion(), app: appBuildId() }); });

api.get('/campaigns', (req, res) => {
  // The first emails' numbers per campaign (follow-ups have their own columns: fu1..fu5 sent), and per person:
  // replied (to any email in the campaign), opened with no reply, no response at all.
  const rows = all(`SELECT ca.*, t.name template_name, a.from_email,
      SUM(m.step = 0) total,
      SUM(m.status = 'queued' AND m.step = 0) queued,
      SUM(m.sent_at IS NOT NULL AND m.step = 0) sent,
      SUM(m.first_opened_at IS NOT NULL AND m.step = 0) opened,
      SUM(m.first_clicked_at IS NOT NULL AND m.step = 0) clicked,
      SUM(m.label = 'auto_reply' AND m.step = 0) auto_reply,
      SUM(m.label IN ('bounced','blocked')) bounced,
      SUM(m.label = 'unsubscribed') unsubscribed,
      SUM(m.label = 'ignored' AND m.step = 0) ignored,
      SUM(m.label = 'opened_no_reply' AND m.step = 0) opened_no_reply_first,
      SUM(m.status = 'failed') failed,
      SUM(m.step > 0 AND m.status = 'queued') fu_queued,
      ${[1, 2, 3, 4, 5].map((n) => `SUM(m.step = ${n} AND m.sent_at IS NOT NULL) fu${n}`).join(', ')}
    FROM campaigns ca LEFT JOIN messages m ON m.campaign_id = ca.id LEFT JOIN templates t ON t.id = ca.template_id
    LEFT JOIN mail_accounts a ON a.id = ca.account_id GROUP BY ca.id ORDER BY ca.id DESC LIMIT 200`);
  const people = new Map(all(`SELECT campaign_id,
      COUNT(*) people,
      SUM(replied) replied,
      SUM(NOT replied AND opened AND sent AND NOT dead) opened_no_reply,
      SUM(NOT replied AND NOT opened AND sent AND NOT dead) no_response
    FROM (SELECT m.campaign_id, m.contact_id, MAX(m.replied_at IS NOT NULL) replied, MAX(m.first_opened_at IS NOT NULL) opened,
        MAX(m.sent_at IS NOT NULL) sent, MAX(m.label IN ('bounced','blocked','unsubscribed','left_company')) dead
      FROM messages m WHERE m.campaign_id IS NOT NULL GROUP BY m.campaign_id, m.contact_id) GROUP BY campaign_id`).map((r) => [r.campaign_id, r]));
  // Follow-up steps that will go out: automatic ones need a template of their category; they stop at the first step turned off.
  const cats = categoryTemplates();
  const saved = new Map();
  for (const x of all('SELECT * FROM followup_steps')) { if (!saved.has(x.campaign_id)) saved.set(x.campaign_id, new Map()); saved.get(x.campaign_id).set(x.step, x); }
  const stepsOn = (cid) => {
    let n = 0;
    for (const s of [1, 2, 3, 4, 5]) {
      const x = saved.get(cid)?.get(s);
      if (x && !x.active) break;
      if (x?.template_id || cats[s].opened || cats[s].not_opened) n++; else break;
    }
    return n;
  };
  res.json(rows.map((r) => ({ ...r, ...(people.get(r.id) || { replied: 0, opened_no_reply: 0, no_response: 0 }), followups_on: stepsOn(r.id) })));
});
api.get('/campaigns/:id/followups', (req, res) => res.json({ steps: followupView(int(req.params.id)), audiences: AUDIENCES, when: WHEN }));
api.put('/campaigns/:id/followups', wrap(async (req, res) => {
  const steps = saveFollowups(int(req.params.id), req.body?.steps);
  const queued = followupRound();
  if (queued) processQueue().catch(() => {});
  res.json({ steps, audiences: AUDIENCES, queued });
}));
api.get('/campaigns/:id/messages', (req, res) => {
  const where = ['m.campaign_id = ?'];
  const params = [int(req.params.id)];
  if (req.query.label) { where.push('m.label = ?'); params.push(req.query.label); }
  if (req.query.step != null && req.query.step !== '') { where.push('m.step = ?'); params.push(int(req.query.step, 0)); }
  res.json(all(`SELECT m.id, m.to_email, m.subject, m.status, m.label, m.kind, m.step, m.scheduled_at, m.sent_at, m.first_opened_at, m.open_count,
      m.click_count, m.replied_at, m.error, c.id contact_id, c.full_name, co.name company_name
    FROM messages m LEFT JOIN contacts c ON c.id = m.contact_id LEFT JOIN companies co ON co.id = c.company_id
    WHERE ${where.join(' AND ')} ORDER BY m.id`, ...params));
});
api.post('/campaigns/:id/send-now', (req, res) => {
  const n = sendNow({ campaignId: int(req.params.id) });
  processQueue().catch(() => {});
  res.json({ sending: n });
});
api.post('/messages/:id/send-now', (req, res) => {
  const n = sendNow({ messageId: int(req.params.id) });
  if (!n) return res.status(400).json({ error: 'This email is not waiting to be sent' });
  processQueue().catch(() => {});
  res.json({ sending: n });
});
api.post('/campaigns/:id/cancel', (req, res) => {
  const n = run("UPDATE messages SET status='cancelled', label='cancelled', error='Cancelled by user' WHERE campaign_id = ? AND status = 'queued'", int(req.params.id)).changes;
  for (const r of all('SELECT DISTINCT contact_id FROM messages WHERE campaign_id = ?', int(req.params.id))) if (r.contact_id) markContactStatus(r.contact_id);
  res.json({ cancelled: n });
});

api.get('/messages/:id', (req, res) => {
  const m = get('SELECT * FROM messages WHERE id = ?', int(req.params.id));
  if (!m) return res.status(404).json({ error: 'Not found' });
  res.json({ ...m, events: all('SELECT * FROM events WHERE message_id = ? ORDER BY id', m.id), inbound: all('SELECT * FROM inbound WHERE message_id = ? ORDER BY id', m.id) });
});
api.post('/messages/:id/label', (req, res) => {
  const label = req.body?.label;
  if (!LABELS.includes(label)) return res.status(400).json({ error: 'Unknown label' });
  applyLabel(int(req.params.id), label, { force: true, detail: 'set manually' });
  res.json({ ok: true });
});

// ---------------------------------------------------------------- inbox
const INBOUND_SQL = `SELECT i.*, c.full_name contact_name, c.email contact_email, c.status contact_status, c.ai_score, c.ai_reason, c.ai_next, co.name company_name, co.id company_id,
    m.subject sent_subject, a.from_email via_email, ca.name campaign_name
  FROM inbound i LEFT JOIN contacts c ON c.id = i.contact_id LEFT JOIN companies co ON co.id = c.company_id
  LEFT JOIN messages m ON m.id = i.message_id LEFT JOIN mail_accounts a ON a.id = i.account_id LEFT JOIN campaigns ca ON ca.id = m.campaign_id`;
api.get('/inbound', (req, res) => {
  const where = [];
  const params = [];
  if (req.query.classification) { where.push('i.classification = ?'); params.push(req.query.classification); }
  if (req.query.needs === '1') where.push('i.needs_response = 1 AND i.handled_at IS NULL');
  if (req.query.needs === 'done') where.push('i.needs_response = 1 AND i.handled_at IS NOT NULL');
  res.json(all(`${INBOUND_SQL} ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY i.id DESC LIMIT 300`, ...params));
});
api.get('/inbound/counts', (req, res) => res.json({
  needs_reply: get('SELECT COUNT(*) n FROM inbound WHERE needs_response = 1 AND handled_at IS NULL').n,
  answered: get('SELECT COUNT(*) n FROM inbound WHERE needs_response = 1 AND handled_at IS NOT NULL').n,
  all: get('SELECT COUNT(*) n FROM inbound').n,
  by_type: Object.fromEntries(all('SELECT classification, COUNT(*) n FROM inbound GROUP BY classification').map((r) => [r.classification, r.n])),
}));
api.get('/inbound/:id', (req, res) => {
  const i = get(`${INBOUND_SQL} WHERE i.id = ?`, int(req.params.id));
  if (!i) return res.status(404).json({ error: 'Not found' });
  const sent = i.message_id ? get('SELECT id, subject, body, sent_at, to_email FROM messages WHERE id = ?', i.message_id) : null;
  const main = mainAccount();
  res.json({
    ...i, sent, ai_draft: get('SELECT subject, body, created_at FROM ai_drafts WHERE inbound_id = ?', i.id) || null,
    replies: all('SELECT r.*, a.from_email FROM manual_replies r LEFT JOIN mail_accounts a ON a.id = r.account_id WHERE inbound_id = ? ORDER BY id', i.id),
    reply_from: main ? { email: main.from_email, name: main.from_name } : null,
  });
});
api.post('/inbound/:id/reply', wrap(async (req, res) => {
  const i = get('SELECT * FROM inbound WHERE id = ?', int(req.params.id));
  if (!i) return res.status(404).json({ error: 'Not found' });
  try { res.json(await sendManualReply({ inbound: i, body: req.body?.body, account: mainAccount() })); } catch (e) { res.status(400).json({ error: e.response || e.message }); }
}));
api.post('/inbound/:id/handled', (req, res) => {
  const how = ['outlook', 'done'].includes(req.body?.how) ? req.body.how : 'done';
  run("UPDATE inbound SET needs_response = 1, handled_at = datetime('now'), handled_how = ? WHERE id = ?", how, int(req.params.id));
  res.json({ ok: true });
});
api.post('/inbound/:id/reopen', (req, res) => {
  run('UPDATE inbound SET needs_response = 1, handled_at = NULL, handled_how = NULL WHERE id = ?', int(req.params.id));
  res.json({ ok: true });
});

// ---------------------------------------------------------------- one-step email setup
const setupView = () => {
  const ov = setupOverview();
  const lock = lockState();
  const view = { ...ov, lock, keys: { unreadable: unreadableKeys(), waiting: waitingKeys() }, dns_text: dnsText(ov), main_providers: Object.fromEntries(Object.entries(MAIL_HOSTS).map(([k, v]) => [k, v.label])) };
  // Locked: the records' values stay hidden until an admin unlocks Email setup.
  if (lock.open) return view;
  const hidden = hideRecordValues(view);
  hidden.keys.waiting = view.keys.waiting.map((k) => ({ ...k, value: '', hidden: true }));
  return { ...hidden, dns_text: '', records_hidden: true };
};
/** Sending domains with their records; values hidden while Email setup is locked. */
const lockedView = (x) => (lockState().open ? x : hideRecordValues(x));
api.get('/setup', (req, res) => res.json(setupView()));
api.post('/setup/domains', wrap(async (req, res) => {
  const b = req.body || {};
  try {
    await setupDomain({ mainDomain: b.main_domain, count: b.count, senderName: b.sender_name, mailboxName: b.mailbox_name,
      serverIp: b.server_ip, forwardTo: b.forward_to, timezone: b.timezone });
  } catch (e) { return res.status(400).json({ error: e.message }); }
  resetPacing();
  refreshDns();
  res.json(setupView());
}));
api.post('/setup/main-mailbox', wrap(async (req, res) => {
  const b = req.body || {};
  let id;
  try { id = connectMainMailbox({ email: b.email, password: b.password, name: b.name, provider: b.provider, timezone: b.timezone }); } catch (e) { return res.status(400).json({ error: e.message }); }
  const test = await testConnection(get('SELECT * FROM mail_accounts WHERE id = ?', id));
  res.json({ test, ...setupView() });
}));
api.post('/setup/lock', (req, res) => { lock(req.user); res.json(setupView()); });
api.post('/setup/unlock', (req, res) => {
  try { unlock(req.user, req.body?.password); } catch (e) { return res.status(e.status || 400).json({ error: e.message }); }
  res.json(setupView());
});
// Stored DKIM keys can't be opened (APP_SECRET changed, no backup has the old one): make new ones.
api.post('/setup/renew-keys', wrap(async (req, res) => {
  const r = renewUnreadableKeys();
  refreshDns();
  await checkWaitingKeys();
  res.json({ ...r, ...setupView() });
}));
api.post('/setup/pace', (req, res) => {
  try { const pace = setPace(req.body || {}); resetPacing(); res.json({ pace, ...setupView() }); } catch (e) { res.status(400).json({ error: e.message }); }
});
api.post('/setup/rebalance', (req, res) => {
  try { const r = rebalanceQueue(); res.json({ ...r, ...setupView() }); } catch (e) { res.status(400).json({ error: e.message }); }
});
api.post('/setup/test-inbox', wrap(async (req, res) => { await testInbox(); res.json(setupView()); }));
api.post('/setup/check', wrap(async (req, res) => { await checkWaitingKeys(); await checkServer({ port25: req.body?.port25 !== false }); res.json(setupView()); }));
api.post('/setup/test', wrap(async (req, res) => {
  try { res.json(await sendTest({ to: req.body?.to, accountId: req.body?.account_id ? int(req.body.account_id) : null })); }
  catch (e) { res.status(400).json({ error: e.response || e.message }); }
}));
api.post('/inbox/poll', wrap(async (req, res) => res.json(await pollAll())));

// ---------------------------------------------------------------- suppressions & settings
api.get('/suppressions', (req, res) => res.json(all('SELECT * FROM suppressions ORDER BY created_at DESC')));
api.post('/suppressions', (req, res) => {
  const emails = String(req.body?.emails || '').split(/[\s,;]+/).filter(isEmail);
  tx(() => emails.forEach((e) => run('INSERT OR IGNORE INTO suppressions (email, reason) VALUES (?, ?)', e.toLowerCase(), req.body?.reason || 'manual')));
  res.json({ added: emails.length });
});
api.delete('/suppressions/:email', (req, res) => {
  run('DELETE FROM suppressions WHERE email = ?', req.params.email);
  const c = get('SELECT id FROM contacts WHERE email = ?', req.params.email);
  if (c) { run("UPDATE contacts SET status = 'new' WHERE id = ?", c.id); markContactStatus(c.id); }
  res.json({ ok: true });
});

const publicSettings = (st) => ({ ...st, ai_key: undefined, ai_models: undefined, hostinger_api_token: st.hostinger_api_token ? MASK : '', tech_state: undefined, health_key_hash: undefined, cloudflare_api_token: st.cloudflare_api_token ? MASK : '', tms_secret: st.tms_secret ? MASK : '',
  google_client_secret: st.google_client_secret ? MASK : '', microsoft_client_secret: st.microsoft_client_secret ? MASK : '' });
api.get('/settings', (req, res) => res.json(publicSettings(getSettings())));
api.put('/settings', (req, res) => {
  const b = { ...(req.body || {}) };
  if (b.cloudflare_api_token === MASK) delete b.cloudflare_api_token;
  for (const k of ['hostinger_api_token', 'tech_state', 'health_key_hash', 'google_client_id', 'google_client_secret', 'microsoft_client_id', 'microsoft_client_secret', 'ai_service', 'ai_key', 'ai_models', 'ai_model', 'ai_balance', 'ai_key_type', 'ai_tech_mode']) delete b[k];   // set only through their own routes
  delete b.tms_url; delete b.tms_secret;   // set under /tms
  if ('primary_domain' in b) b.primary_domain = normaliseDomain(b.primary_domain);
  const bad = shiftError(b);
  if (bad) return res.status(400).json({ error: bad });
  const saved = setSettings(b);
  if ('dns_mode' in b) refreshDns();
  res.json(publicSettings(saved));
});

/** Plain message for invalid sending hours, or null. */
function shiftError(b) {
  for (const k of ['shift_start', 'shift_end']) if (k in b && !/^([01]\d|2[0-3]):[0-5]\d$/.test(String(b[k]))) return 'Use a time like 09:00 for the sending hours';
  for (const k of ['shift_first_day', 'shift_last_day']) if (k in b && !/^[0-6]$/.test(String(b[k]))) return 'Pick the first and last sending day';
  if ('dns_mode' in b && !['kokal', 'host'].includes(b.dns_mode)) return 'Choose who answers DNS for your subdomains';
  if (b.office_location_tz && !isTimeZone(b.office_location_tz)) return 'Pick your office location from the list';
  if ('office_location' in b && !('office_location_tz' in b)) b.office_location_tz = '';   // typed by hand: worked out again
  if (b.shift_timezone && !isTimeZone(b.shift_timezone)) return `"${b.shift_timezone}" is not a time zone. Use one like Asia/Kolkata or Europe/London.`;
  return null;
}

// Sending hours, with where your companies are and when each of those places is next open.
api.get('/shift', (req, res) => {
  const s = getSettings();
  const shift = currentShift(s);
  const office = officeZone(s);
  const zones = all("SELECT timezone tz, COUNT(*) n FROM companies WHERE timezone IS NOT NULL AND timezone != '' GROUP BY timezone ORDER BY n DESC");
  const unknown = get("SELECT COUNT(*) n FROM companies WHERE timezone IS NULL OR timezone = ''").n;
  const now = new Date();
  res.json({
    ...shift, office_tz: office.tz, office_tz_from: office.from, office_location: s.office_location || '', settings_tz: s.shift_timezone || '',
    office_open: inShift(shift, office.tz, now), office_next: nextShiftOpening(shift, office.tz, now).toISOString(),
    zones: zones.slice(0, 8).map((z) => ({ ...z, open: inShift(shift, z.tz, now), next: nextShiftOpening(shift, z.tz, now).toISOString() })),
    zone_count: zones.length, unknown,
    waiting: get("SELECT COUNT(*) n FROM messages WHERE status = 'queued' AND scheduled_at > datetime('now')").n,
  });
});

// ---------------------------------------------------------------- sending domains
api.get('/domains', (req, res) => res.json(lockedView(listDomains())));
api.get('/domains/suggest', wrap(async (req, res) => {
  const main = normaliseDomain(req.query.domain || getSettings().primary_domain);
  if (!main) return res.status(400).json({ error: 'Enter your main domain first' });
  const existing = listDomains().map((d) => d.domain);
  const look = suggestLookalikes(main).slice(0, 8);
  await Promise.all(look.map(async (l) => { l.availability = await availability(l.domain); }));
  res.json({ main, subdomains: suggestSubdomains(main, existing).slice(0, 6), lookalikes: look });
}));
api.post('/domains', (req, res) => {
  const b = req.body || {};
  try {
    res.json(createDomain({ domain: b.domain, provider: b.provider, parent: b.parent || getSettings().primary_domain, spfExtra: b.spf_extra }));
  } catch (e) { res.status(400).json({ error: e.message }); }
});
api.patch('/domains/:id', (req, res) => {
  const b = req.body || {};
  for (const k of ['mail_provider', 'spf_extra', 'ms_tenant']) if (k in b) run(`UPDATE sending_domains SET ${k} = ? WHERE id = ?`, b[k] || null, int(req.params.id));
  resetPacing();
  res.json(getDomain(int(req.params.id)));
});
api.delete('/domains/:id', (req, res) => { run('DELETE FROM sending_domains WHERE id = ?', int(req.params.id)); res.json({ ok: true }); });
api.post('/domains/:id/check', wrap(async (req, res) => res.json(lockedView(await checkDomain(int(req.params.id))))));
api.post('/domains/:id/cloudflare', wrap(async (req, res) => {
  try { res.json(await pushToCloudflare(int(req.params.id), getSettings().cloudflare_api_token)); } catch (e) { res.status(400).json({ error: e.message }); }
}));
api.post('/maintenance/sweep', (req, res) => res.json(sweep()));

api.use((err, req, res, next) => {
  console.error('[api]', err);
  res.status(err.status || 500).json({ error: err.message || 'Server error' });
});
