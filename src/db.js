import { DatabaseSync } from 'node:sqlite';
import { AsyncLocalStorage } from 'node:async_hooks';
import { config } from './config.js';

// Each company (workspace) has its own SQLite file; the platform database (platform.js) lists them.
// Every request and every background job runs inside one workspace (inWorkspace), and all/get/run
// below use that workspace's file. Outside any workspace (single-company mode, tests, the demo)
// they use the default file, DB_PATH.
function migrate(db) {
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');

db.exec(`
CREATE TABLE IF NOT EXISTS companies (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  name_key TEXT,
  domain TEXT UNIQUE,
  website TEXT, industry TEXT, size TEXT, location TEXT, linkedin TEXT, phone TEXT,
  description TEXT, notes TEXT,
  extra TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_companies_key ON companies(name_key);

CREATE TABLE IF NOT EXISTS contacts (
  id INTEGER PRIMARY KEY,
  company_id INTEGER REFERENCES companies(id) ON DELETE SET NULL,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  first_name TEXT, last_name TEXT, full_name TEXT,
  title TEXT, department TEXT, seniority TEXT,
  phone TEXT, mobile TEXT, linkedin TEXT, twitter TEXT, website TEXT,
  city TEXT, state TEXT, country TEXT, location TEXT,
  notes TEXT,
  extra TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'new',
  source TEXT,
  -- set when this contact was discovered from another contact (e.g. out-of-office "contact X instead")
  referred_by_contact_id INTEGER REFERENCES contacts(id) ON DELETE SET NULL,
  returns_at TEXT,
  last_contacted_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_contacts_company ON contacts(company_id);
CREATE INDEX IF NOT EXISTS idx_contacts_status ON contacts(status);

CREATE TABLE IF NOT EXISTS lists (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  source_file TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS list_contacts (
  list_id INTEGER NOT NULL REFERENCES lists(id) ON DELETE CASCADE,
  contact_id INTEGER NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  PRIMARY KEY (list_id, contact_id)
);

CREATE TABLE IF NOT EXISTS templates (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS mail_accounts (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  from_name TEXT, from_email TEXT NOT NULL,
  reply_to TEXT,
  smtp_host TEXT NOT NULL, smtp_port INTEGER NOT NULL DEFAULT 587, smtp_secure INTEGER NOT NULL DEFAULT 0,
  smtp_user TEXT, smtp_pass TEXT,
  imap_host TEXT, imap_port INTEGER DEFAULT 993, imap_secure INTEGER DEFAULT 1,
  imap_user TEXT, imap_pass TEXT, imap_mailbox TEXT DEFAULT 'INBOX',
  imap_last_uid INTEGER NOT NULL DEFAULT 0, imap_uidvalidity TEXT,
  imap_last_check TEXT, imap_error TEXT,
  per_minute INTEGER NOT NULL DEFAULT 10,
  daily_limit INTEGER NOT NULL DEFAULT 300,
  signature TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS campaigns (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  template_id INTEGER REFERENCES templates(id) ON DELETE SET NULL,
  account_id INTEGER REFERENCES mail_accounts(id) ON DELETE SET NULL,
  list_id INTEGER REFERENCES lists(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY,
  token TEXT NOT NULL UNIQUE,
  campaign_id INTEGER REFERENCES campaigns(id) ON DELETE SET NULL,
  contact_id INTEGER REFERENCES contacts(id) ON DELETE CASCADE,
  account_id INTEGER REFERENCES mail_accounts(id) ON DELETE SET NULL,
  template_id INTEGER REFERENCES templates(id) ON DELETE SET NULL,
  parent_id INTEGER REFERENCES messages(id) ON DELETE SET NULL,
  kind TEXT NOT NULL DEFAULT 'initial',   -- initial | referral | return_followup | followup | manual
  to_email TEXT NOT NULL,
  subject TEXT, body TEXT,
  message_id TEXT,                        -- RFC 5322 Message-ID we generated
  status TEXT NOT NULL DEFAULT 'queued',  -- queued | sending | sent | failed | cancelled
  label TEXT NOT NULL DEFAULT 'queued',   -- outreach outcome label (see lifecycle.js)
  scheduled_at TEXT NOT NULL DEFAULT (datetime('now')),
  sent_at TEXT, first_opened_at TEXT, last_opened_at TEXT, open_count INTEGER NOT NULL DEFAULT 0,
  first_clicked_at TEXT, click_count INTEGER NOT NULL DEFAULT 0,
  replied_at TEXT, bounced_at TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_messages_queue ON messages(status, scheduled_at);
CREATE INDEX IF NOT EXISTS idx_messages_contact ON messages(contact_id);
CREATE INDEX IF NOT EXISTS idx_messages_campaign ON messages(campaign_id);
CREATE INDEX IF NOT EXISTS idx_messages_msgid ON messages(message_id);

CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY,
  message_id INTEGER REFERENCES messages(id) ON DELETE CASCADE,
  contact_id INTEGER REFERENCES contacts(id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  detail TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_events_contact ON events(contact_id);
CREATE INDEX IF NOT EXISTS idx_events_message ON events(message_id);

CREATE TABLE IF NOT EXISTS inbound (
  id INTEGER PRIMARY KEY,
  account_id INTEGER REFERENCES mail_accounts(id) ON DELETE CASCADE,
  message_id INTEGER REFERENCES messages(id) ON DELETE SET NULL,
  contact_id INTEGER REFERENCES contacts(id) ON DELETE SET NULL,
  rfc_message_id TEXT,
  from_email TEXT, from_name TEXT, subject TEXT,
  classification TEXT NOT NULL,            -- reply | auto_reply | out_of_office | left_company | bounce | blocked | unsubscribe | unknown
  sentiment TEXT,                          -- positive | negative | neutral (replies only)
  snippet TEXT,
  return_date TEXT,
  alternate_emails TEXT NOT NULL DEFAULT '[]',
  received_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(account_id, rfc_message_id)
);

CREATE TABLE IF NOT EXISTS suppressions (
  email TEXT PRIMARY KEY COLLATE NOCASE,
  reason TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT
);
`);


// ---- additive migrations (safe to run on every start)
function addColumn(table, col, def) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
  if (cols.includes(col)) return false;
  db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`);
  return true;
}
// Sending speed / anti-throttling
addColumn('mail_accounts', 'min_delay_sec', 'INTEGER NOT NULL DEFAULT 60');
addColumn('mail_accounts', 'max_delay_sec', 'INTEGER NOT NULL DEFAULT 180');
addColumn('mail_accounts', 'window_start', "TEXT NOT NULL DEFAULT '08:00'");
addColumn('mail_accounts', 'window_end', "TEXT NOT NULL DEFAULT '18:00'");
addColumn('mail_accounts', 'send_days', "TEXT NOT NULL DEFAULT '1,2,3,4,5'");
addColumn('mail_accounts', 'timezone', "TEXT NOT NULL DEFAULT 'UTC'");
addColumn('mail_accounts', 'warmup_enabled', 'INTEGER NOT NULL DEFAULT 1');
addColumn('mail_accounts', 'warmup_start', 'INTEGER NOT NULL DEFAULT 15');
addColumn('mail_accounts', 'warmup_increment', 'INTEGER NOT NULL DEFAULT 5');
addColumn('mail_accounts', 'warmup_started_at', 'TEXT');
addColumn('mail_accounts', 'provider_caps', `TEXT NOT NULL DEFAULT '{"microsoft":15,"google":25,"other":40}'`);
addColumn('mail_accounts', 'speed_preset', "TEXT NOT NULL DEFAULT 'outlook-safe'");
addColumn('mail_accounts', 'paused_until', 'TEXT');
addColumn('mail_accounts', 'pause_reason', 'TEXT');
addColumn('mail_accounts', 'paused_at', 'TEXT');                         // when the last pause started
addColumn('mail_accounts', 'pause_manual', 'INTEGER NOT NULL DEFAULT 0');  // paused by a person: stays paused until resumed
addColumn('messages', 'provider', 'TEXT');
db.exec(`
CREATE INDEX IF NOT EXISTS idx_messages_account_sent ON messages(account_id, sent_at);
CREATE TABLE IF NOT EXISTS mx_cache (
  domain TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  mx TEXT,
  checked_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS sending_domains (
  id INTEGER PRIMARY KEY,
  domain TEXT NOT NULL UNIQUE COLLATE NOCASE,
  parent_domain TEXT,
  kind TEXT NOT NULL DEFAULT 'subdomain',      -- subdomain | lookalike | primary
  mail_provider TEXT NOT NULL DEFAULT 'custom', -- google | microsoft | custom
  dkim_selector TEXT,
  dkim_public TEXT,
  dkim_private TEXT,                            -- encrypted
  spf_extra TEXT,                               -- extra include:/ip4: mechanisms for custom SMTP
  tracking_host TEXT,
  last_check TEXT,                              -- JSON results of the last DNS check
  health INTEGER,
  checked_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
`);
addColumn('sending_domains', 'ms_tenant', 'TEXT');
addColumn('sending_domains', 'dkim_waiting', 'INTEGER NOT NULL DEFAULT 0');   // new key, not in DNS yet

// Team: account managers own converted (active) accounts.
db.exec(`
CREATE TABLE IF NOT EXISTS team_members (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  role TEXT NOT NULL DEFAULT 'account_manager',  -- account_manager | sales | admin
  capacity INTEGER NOT NULL DEFAULT 25,          -- target number of active accounts (shown as a load bar)
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS assignments (
  id INTEGER PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  member_id INTEGER REFERENCES team_members(id) ON DELETE SET NULL,
  method TEXT NOT NULL DEFAULT 'manual',          -- auto | manual
  note TEXT,
  assigned_at TEXT NOT NULL DEFAULT (datetime('now')),
  ended_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_assignments_company ON assignments(company_id);
`);
addColumn('companies', 'stage', "TEXT NOT NULL DEFAULT 'lead'");   // lead | active | churned
addColumn('companies', 'account_manager_id', 'INTEGER REFERENCES team_members(id) ON DELETE SET NULL');
addColumn('companies', 'converted_at', 'TEXT');

// Mailbox role: 'outreach' (sending subdomains) or 'main' (main domain: manual replies and team notes only).
addColumn('mail_accounts', 'role', "TEXT NOT NULL DEFAULT 'outreach'");
// 'smtp': log in to a mailbox's SMTP server; 'direct': Kokal delivers to recipients' mail servers itself.
addColumn('mail_accounts', 'transport', "TEXT NOT NULL DEFAULT 'smtp'");
// Replies a person must answer ("Needs reply" queue), and how they were answered.
addColumn('inbound', 'needs_response', 'INTEGER NOT NULL DEFAULT 0');
addColumn('inbound', 'response_reason', 'TEXT');
addColumn('inbound', 'body', 'TEXT');
addColumn('inbound', 'references_hdr', 'TEXT');
addColumn('inbound', 'handled_at', 'TEXT');
addColumn('inbound', 'handled_how', 'TEXT');   // kokal | outlook | done
addColumn('inbound', 'forwarded_to', 'TEXT');  // the main mailbox a reply that needs a person was forwarded to, in its thread
addColumn('inbound', 'forwarded_at', 'TEXT');
addColumn('inbound', 'forward_tries', 'INTEGER NOT NULL DEFAULT 0');
addColumn('inbound', 'actions', 'TEXT');          // what Kokal did about it, e.g. "queued email to alternate x@y"
addColumn('messages', 'any_time', 'INTEGER NOT NULL DEFAULT 0');      // Send now: goes out outside sending hours too (warm-up limits still apply)   // failed forwards, retried by retryForwards
// Sending hours: each email goes out inside the recipient company's office hours, in its own time zone.
addColumn('companies', 'timezone', 'TEXT');           // IANA zone, e.g. Europe/Berlin
addColumn('companies', 'timezone_from', 'TEXT');      // city | state | country | website | manual
addColumn('messages', 'recipient_tz', 'TEXT');
addColumn('messages', 'step', 'INTEGER NOT NULL DEFAULT 0');        // 0 = the first email, 1-5 = follow-ups (followups.js)
db.exec(`
CREATE TABLE IF NOT EXISTS duplicate_ignores (    -- contacts marked "Not duplicates" (a < b)
  a INTEGER NOT NULL, b INTEGER NOT NULL, PRIMARY KEY (a, b)
);
CREATE TABLE IF NOT EXISTS manual_replies (
  id INTEGER PRIMARY KEY,
  inbound_id INTEGER REFERENCES inbound(id) ON DELETE SET NULL,
  contact_id INTEGER REFERENCES contacts(id) ON DELETE SET NULL,
  account_id INTEGER REFERENCES mail_accounts(id) ON DELETE SET NULL,
  to_email TEXT NOT NULL, subject TEXT, body TEXT, message_id TEXT,
  sent_at TEXT NOT NULL DEFAULT (datetime('now'))
);
`);
// Kokal TMS link (src/tms.js): active accounts waiting to be sent to the TMS.
db.exec(`
CREATE TABLE IF NOT EXISTS tms_outbox (
  id INTEGER PRIMARY KEY,
  company_id INTEGER NOT NULL,
  event TEXT NOT NULL,                        -- company.active | company.updated | company.inactive
  tries INTEGER NOT NULL DEFAULT 0,
  next_try_at TEXT, error TEXT, sent_at TEXT,
  tms_customer_id INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_tms_outbox_wait ON tms_outbox(sent_at, next_try_at);
`);
// Email verification (src/verify.js) and the prospect scout (src/scout.js).
db.exec(`
CREATE TABLE IF NOT EXISTS email_checks (
  email TEXT PRIMARY KEY COLLATE NOCASE,
  status TEXT NOT NULL DEFAULT 'pending',     -- pending | valid | invalid | catch_all | unknown
  reason TEXT,                                -- e.g. mailbox_missing, no_mail_server, disposable, greylisted
  mx TEXT, role INTEGER NOT NULL DEFAULT 0, free INTEGER NOT NULL DEFAULT 0,
  tries INTEGER NOT NULL DEFAULT 0,
  next_try_at TEXT NOT NULL DEFAULT (datetime('now')),
  send_anyway INTEGER NOT NULL DEFAULT 0,     -- a person chose to send although it isn't confirmed
  checked_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_email_checks_due ON email_checks(status, next_try_at);
CREATE TABLE IF NOT EXISTS domain_checks (
  domain TEXT PRIMARY KEY COLLATE NOCASE,
  catch_all INTEGER,                          -- 1: accepts any address, so addresses can't be confirmed
  mx TEXT, checked_at TEXT
);
CREATE TABLE IF NOT EXISTS followup_steps (
  id INTEGER PRIMARY KEY,
  campaign_id INTEGER NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  step INTEGER NOT NULL,                      -- 1 = 1st follow-up … 5 = final reminder
  template_id INTEGER REFERENCES templates(id) ON DELETE SET NULL,
  wait_days INTEGER NOT NULL DEFAULT 3,       -- days after the previous email went out
  audience TEXT NOT NULL DEFAULT 'no_reply',  -- no_reply | opened_no_reply | not_opened
  active INTEGER NOT NULL DEFAULT 0,
  UNIQUE (campaign_id, step)
);
CREATE TABLE IF NOT EXISTS scout_jobs (
  id INTEGER PRIMARY KEY,
  first_name TEXT, last_name TEXT, domain TEXT,
  input TEXT NOT NULL DEFAULT '{}',           -- the row as given (title, company, location, linkedin...)
  status TEXT NOT NULL DEFAULT 'queued',      -- queued | found | guessed | not_found | failed
  email TEXT, detail TEXT, tried TEXT,
  tries INTEGER NOT NULL DEFAULT 0,
  next_try_at TEXT NOT NULL DEFAULT (datetime('now')),
  list_id INTEGER, contact_id INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  done_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_scout_jobs_due ON scout_jobs(status, next_try_at);
`);
addColumn('contacts', 'email_status', 'TEXT');   // the last verification result (email_checks.status)
// A template's follow-up category: which follow-up (1-5) and when (any | opened | not_opened). Used automatically.
// Follow-ups became automatic: a step saved as "not on" before then meant "not set", so it becomes automatic again.
if (addColumn('templates', 'followup_step', 'INTEGER')) db.exec('DELETE FROM followup_steps WHERE active = 0 AND template_id IS NULL');
addColumn('templates', 'followup_when', "TEXT NOT NULL DEFAULT 'any'");
// Connectors (src/mail/connectors.js): which third-party service a sender goes through, its API token (encrypted),
// and the last look at its bounce report.
addColumn('mail_accounts', 'provider', 'TEXT');
addColumn('mail_accounts', 'api_token', 'TEXT');
addColumn('mail_accounts', 'bounce_sync_at', 'TEXT');
addColumn('mail_accounts', 'bounce_sync_error', 'TEXT');
// Sign in with Google / Microsoft (src/mail/oauth.js): tokens encrypted, never a password.
// AI (src/ai/*): chats of the technician and the sales assistant, their tool calls (with approvals), and the
// sales bot's lead scores and reply drafts.
db.exec(`
CREATE TABLE IF NOT EXISTS ai_threads (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL,                       -- technician | assistant
  user_id INTEGER,
  status TEXT NOT NULL DEFAULT 'idle',      -- idle | running | waiting | error
  error TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS ai_messages (
  id INTEGER PRIMARY KEY,
  thread_id INTEGER NOT NULL REFERENCES ai_threads(id) ON DELETE CASCADE,
  role TEXT NOT NULL,                       -- user | assistant
  content TEXT NOT NULL,                    -- JSON blocks (Anthropic's shape)
  hidden INTEGER NOT NULL DEFAULT 0,        -- tool results: kept for the model, shown as cards
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS ai_actions (
  id INTEGER PRIMARY KEY,
  thread_id INTEGER NOT NULL REFERENCES ai_threads(id) ON DELETE CASCADE,
  message_id INTEGER NOT NULL,              -- the assistant message that asked for it
  tool_use_id TEXT NOT NULL,
  name TEXT NOT NULL, input TEXT NOT NULL,
  risk TEXT NOT NULL,                       -- read | write | destructive | blocked
  reason TEXT,
  status TEXT NOT NULL,                     -- pending | done | denied | refused | failed
  result TEXT, decided_by TEXT, note TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_ai_actions_thread ON ai_actions(thread_id, status);
CREATE TABLE IF NOT EXISTS ai_drafts (       -- the sales bot's suggested answer to a reply
  inbound_id INTEGER PRIMARY KEY REFERENCES inbound(id) ON DELETE CASCADE,
  subject TEXT, body TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
`);
addColumn('contacts', 'ai_score', 'TEXT');          // hot | warm | cold | not_interested (sales bot)
addColumn('contacts', 'ai_reason', 'TEXT');
addColumn('contacts', 'ai_next', 'TEXT');           // suggested next step
addColumn('contacts', 'ai_scored_at', 'TEXT');
addColumn('inbound', 'ai_scored', 'INTEGER NOT NULL DEFAULT 0');
addColumn('mail_accounts', 'oauth_provider', 'TEXT');
addColumn('mail_accounts', 'oauth_refresh', 'TEXT');
addColumn('mail_accounts', 'oauth_access', 'TEXT');
addColumn('mail_accounts', 'oauth_expires', 'INTEGER');
addColumn('mail_accounts', 'oauth_error', 'TEXT');
}

const opened = new Map();
/** Open (once) and migrate a workspace database file. */
export function openDb(file) {
  if (opened.has(file)) return opened.get(file);
  const d = new DatabaseSync(file);
  migrate(d);
  opened.set(file, d);
  return d;
}

export const db = openDb(config.dbPath);

const als = new AsyncLocalStorage();
const cur = () => als.getStore()?.db || db;
/** Run fn (sync or async) with every query going to this workspace's database. */
export function inWorkspace(ws, fn) {
  return als.run({ ws, db: openDb(ws.db_file) }, fn);
}
/** The workspace this code runs in, or null in single-company mode. */
export const currentWorkspace = () => als.getStore()?.ws || null;
/** Key to separate in-memory caches by workspace. */
export const wsKey = () => als.getStore()?.ws?.id ?? 0;

export const all = (sql, ...p) => cur().prepare(sql).all(...p);
export const get = (sql, ...p) => cur().prepare(sql).get(...p);
export const run = (sql, ...p) => {
  const r = cur().prepare(sql).run(...p);
  if (r.changes) noteChange(sql);
  return r;
};

// Live pages: a counter per database that moves when something people see changes (a contact, an email, a reply…),
// so open pages refresh themselves only when there is something new. Settings, caches and checks don't count.
const LIVE_TABLES = new Set(['companies', 'contacts', 'lists', 'list_contacts', 'templates', 'campaigns', 'messages', 'inbound',
  'suppressions', 'assignments', 'manual_replies', 'followup_steps', 'scout_jobs', 'team_members', 'ai_drafts']);
const WRITE = /^\s*(?:INSERT|UPDATE|DELETE|REPLACE)\s+(?:OR\s+\w+\s+)?(?:INTO\s+|FROM\s+)?["`]?(\w+)/i;
const changes = new Map();
const BOOT = Date.now().toString(36);
function noteChange(sql) {
  const t = WRITE.exec(sql)?.[1]?.toLowerCase();
  if (t && LIVE_TABLES.has(t)) { const d = cur(); changes.set(d, (changes.get(d) || 0) + 1); }
}
/** Changes when anything a page shows has changed (and after a restart). */
export const liveVersion = () => `${BOOT}.${changes.get(cur()) || 0}`;

const depth = new Map();
/** Run fn inside a transaction (nesting-safe; fn must be synchronous). */
export function tx(fn) {
  const d = cur();
  if (depth.get(d) > 0) return fn();
  depth.set(d, 1);
  d.exec('BEGIN');
  try {
    const r = fn();
    d.exec('COMMIT');
    return r;
  } catch (e) {
    d.exec('ROLLBACK');
    throw e;
  } finally {
    depth.set(d, 0);
  }
}

const DEFAULT_SETTINGS = {
  ai_service: '',                  // AI connection (src/ai/llm.js): service, encrypted key, models, chosen model
  ai_key: '',
  ai_models: '[]',
  ai_model: '',
  ai_balance: '',
  ai_key_type: '',
  ai_tech_mode: 'off',             // AI technician's terminal: off | ask | auto (src/ai/technician.js)
  ai_auto_score: '1',              // sales bot: score new replies and draft answers by itself
  ai_company_pitch: '',            // sales bot: what the company sells, for emails and drafts
  google_client_id: '',            // Sign in with Google: the company's own Google Cloud app (secret encrypted)
  google_client_secret: '',
  microsoft_client_id: '',         // Sign in with Microsoft: the company's own Entra app (secret encrypted)
  microsoft_client_secret: '',
  ignore_after_days: '5',          // sent and never opened after N days → "ignored"
  no_reply_after_days: '4',        // opened but no reply after N days → "opened_no_reply"
  track_opens: '1',
  track_clicks: '1',
  add_unsubscribe: '1',
  follow_alternates: '1',          // auto-email alternate contacts named in out-of-office replies
  followup_on_return: '1',         // re-send to original contact the day after they return
  referral_template_id: '',        // template used for alternate contacts (defaults to original)
  return_template_id: '',          // template used when contact returns (defaults to original)
  company_name: '',
  physical_address: '',
  primary_domain: '',              // your main business domain, e.g. acme.com
  protect_primary_domain: '1',     // always on: outreach never uses main-domain mailboxes
  mail_provider: 'hostinger',
  setup_mailbox: 'hello',
  // Kokal's own mail server (direct sending + built-in reply inbox)
  server_ip: '',                   // public IPv4 of the Kokal server (detected from PUBLIC_URL's A record)
  mail_host: '',                   // its mail name, e.g. mail.acme.com (A record + reverse DNS)
  reply_domain: '',                // e.g. reply.acme.com: MX → mail_host, Kokal receives everything sent to it
  dns_mode: '',                    // 'kokal': Kokal's DNS answers for the sending subdomains (once handed to it); 'host': add every record at your DNS host
  dns_check: '',                   // last NS (delegation) check, JSON
  server_check: '',               // last result of Email setup → Check (JSON)
  inbox_test: '',                 // last reply inbox test from Email setup (JSON)
  reply_to_address: '',            // the one Reply-To on every outreach email, e.g. replies@reply.acme.com
  forward_replies_to: '',          // optional: forward replies that need a person to this mailbox (e.g. sales@acme.com)          // mailbox name on each sending subdomain (hello@go.acme.com)      // who hosts the mailboxes (quick setup fills in SMTP/IMAP from this)
  cloudflare_api_token: '',        // optional: lets the domain wizard create DNS records for you
  bounce_pause_rate: '0.08',
  dkim_hold_done: '',              // once: unchecked subdomains wait for their DKIM record
  unreachable_requeue_done: '',    // once: emails that failed on an unanswered receiving server get another day of tries
  resume_after_minutes: '5',
  health_key_hash: '',             // GET /api/health with this key (Settings → Health checks); stored hashed
  health_key_made_at: '',
  health_last_read_at: '',
  send_gap_sec: '20',              // seconds between port 25 emails for the whole server, one subdomain at a time (20 at least)
  verify_before_send: '',          // verified ('' too): send only to confirmed addresses | not_invalid: skip ones that don't exist | off
  last_download_responses: '',     // when Download responses last ran (UTC), for "Since the last download"
  last_download_checks: '',        // the same for the address checks list
  verify_hours: '',                // outside ('' too): ask mail servers only outside sending hours | any: any time, taking turns with sending
  tech_state: '',                  // the technician's last round, problems and actions (JSON)
  hostinger_api_token: '',         // optional: lets the technician add missing DNS records at Hostinger       // an automatic pause (bounces, "slow down") ends after this many minutes       // auto-pause an account when >8% of its last 50 emails bounced
  notify_account_manager: '1',     // email the account manager a handover when an account is assigned to them
  // Sending hours (the "shift"): outreach goes out only between these times on these days.
  shift_start: '09:00',
  shift_end: '17:00',
  shift_first_day: '1',            // 0 = Sunday … 6 = Saturday; Monday to Friday by default
  shift_last_day: '5',             // the range wraps, so Sunday (0) to Thursday (4) works for the Gulf
  shift_by_recipient: '0',         // 0: all in your office's time zone (your team's working hours); 1: in each client's own time zone
  shift_timezone: '',              // your office's time zone, set by hand; empty: worked out from office_location
  office_location: '',             // where your office is, e.g. "Mumbai, India": sets the time zone of your sending hours
  office_location_tz: '',          // the time zone of the place picked for office_location (empty if typed by hand)
  // The Email setup lock (src/email-lock.js): once locked, an admin's password opens it for 15 minutes.
  email_locked: '0',
  email_locked_by: '',
  email_locked_at: '',
  email_unlocked_until: '',
  email_unlocked_by: '',
  // Kokal TMS link (src/tms.js): active accounts become customers in the TMS.
  tms_url: '',
  tms_secret: '',                  // encrypted; made in the TMS
};

export function getSettings() {
  const out = { ...DEFAULT_SETTINGS };
  for (const r of all('SELECT key, value FROM settings')) out[r.key] = r.value;
  return out;
}

export function setSettings(obj) {
  tx(() => {
    for (const [k, v] of Object.entries(obj)) {
      if (!(k in DEFAULT_SETTINGS)) continue;
      run('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', k, String(v ?? ''));
    }
  });
  return getSettings();
}

export function logEvent(type, { messageId = null, contactId = null, detail = null } = {}) {
  run('INSERT INTO events(message_id, contact_id, type, detail) VALUES (?,?,?,?)',
    messageId, contactId, type, detail == null ? null : (typeof detail === 'string' ? detail : JSON.stringify(detail)));
}

/** SQLite-compatible UTC timestamp ('YYYY-MM-DD HH:MM:SS'). */
export function sqlTime(d = new Date()) {
  return new Date(d).toISOString().replace('T', ' ').slice(0, 19);
}
