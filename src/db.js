import { DatabaseSync } from 'node:sqlite';
import { config } from './config.js';

export const db = new DatabaseSync(config.dbPath);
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
  kind TEXT NOT NULL DEFAULT 'initial',   -- initial | referral | return_followup | manual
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

export const all = (sql, ...p) => db.prepare(sql).all(...p);
export const get = (sql, ...p) => db.prepare(sql).get(...p);
export const run = (sql, ...p) => db.prepare(sql).run(...p);

let depth = 0;
/** Run fn inside a transaction (nesting-safe). */
export function tx(fn) {
  if (depth > 0) return fn();
  depth++;
  db.exec('BEGIN');
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  } finally {
    depth--;
  }
}

const DEFAULT_SETTINGS = {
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
