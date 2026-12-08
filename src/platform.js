// The platform: one Kokal, many companies. Each company is a workspace named after its email
// domain (kokallogistics.com, acme.com) with its own SQLite file; people sign up with their work
// email, and the domain decides which company they belong to. The first verified person from a
// domain becomes that company's admin; everyone after them waits for an admin to approve them.
// This file keeps the list of companies and people in its own small database.
import { isTimeZone } from './timezones.js';
import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import { db as defaultDb, inWorkspace, get as wsGet, setSettings } from './db.js';
import { FREE_DOMAINS } from './util.js';
import { createDirectTransport } from './mail/direct.js';
import { setBrandSource } from './brand.js';

let pdb = null;
function P() {
  if (pdb) return pdb;
  pdb = new DatabaseSync(process.env.PLATFORM_DB || path.join(config.dataDir, 'platform.sqlite'));
  pdb.exec(`PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;
CREATE TABLE IF NOT EXISTS workspaces (
  id INTEGER PRIMARY KEY,
  domain TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name TEXT NOT NULL,
  db_file TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',          -- active | suspended
  status_reason TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name TEXT NOT NULL,
  pass_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'member',            -- admin | member
  status TEXT NOT NULL DEFAULT 'unverified',      -- unverified | pending | active | disabled
  session_version INTEGER NOT NULL DEFAULT 1,     -- bumped to sign someone out everywhere
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  verified_at TEXT, approved_at TEXT, approved_by INTEGER, last_login_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_users_ws ON users(workspace_id);
CREATE TABLE IF NOT EXISTS auth_tokens (
  hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,                              -- verify | reset
  expires_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS app_settings (key TEXT PRIMARY KEY, value TEXT);`);
  return pdb;
}
const pall = (sql, ...a) => P().prepare(sql).all(...a);
const pget = (sql, ...a) => P().prepare(sql).get(...a);
const prun = (sql, ...a) => P().prepare(sql).run(...a);

const EMAIL = /^[^\s@]+@([a-z0-9-]+\.)+[a-z]{2,}$/i;
const err = (message, status = 400) => Object.assign(new Error(message), { status });

// ---------------------------------------------------------------- passwords and tokens
export function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  return `scrypt$${salt.toString('hex')}$${crypto.scryptSync(String(pw), salt, 64).toString('hex')}`;
}
export function checkPassword(pw, stored) {
  const [kind, salt, hash] = String(stored || '').split('$');
  if (kind !== 'scrypt' || !salt || !hash) return false;
  const got = crypto.scryptSync(String(pw), Buffer.from(salt, 'hex'), 64);
  const want = Buffer.from(hash, 'hex');
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}
function checkStrength(pw) {
  if (String(pw || '').length < 8) throw err('Use a password of at least 8 characters');
}
const sha = (t) => crypto.createHash('sha256').update(t).digest('hex');
function issueToken(userId, kind, hours) {
  const t = crypto.randomBytes(32).toString('base64url');
  prun('DELETE FROM auth_tokens WHERE user_id = ? AND kind = ?', userId, kind);
  prun("INSERT INTO auth_tokens (hash, user_id, kind, expires_at) VALUES (?, ?, ?, datetime('now', ?))", sha(t), userId, kind, `+${hours} hours`);
  return t;
}
function useToken(t, kind) {
  const row = pget("SELECT * FROM auth_tokens WHERE hash = ? AND kind = ? AND expires_at > datetime('now')", sha(String(t || '')), kind);
  if (!row) return null;
  prun('DELETE FROM auth_tokens WHERE hash = ?', row.hash);
  return row.user_id;
}

// ---------------------------------------------------------------- branding
// The company that installs Kokal makes it theirs: product name, colour and logo.
const BRAND_DEFAULTS = { name: 'Kokal CRM', color: '#1240e0', logo: '' };
export function getBrand() {
  const out = { ...BRAND_DEFAULTS };
  for (const r of pall("SELECT key, value FROM app_settings WHERE key LIKE 'brand_%'")) out[r.key.slice(6)] = r.value;
  return out;
}
setBrandSource(() => { try { return getBrand().name; } catch { return 'Kokal CRM'; } });
export function setBrand({ name, color, logo } = {}) {
  const put = (k, v) => prun('INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', `brand_${k}`, v);
  if (name !== undefined) {
    const n = String(name).trim().slice(0, 40);
    if (!n) throw err('Enter a name for your CRM');
    if (/[<>"'`]/.test(n)) throw err('The name can\'t contain < > " \' or `');
    put('name', n);
  }
  if (color !== undefined) {
    if (!/^#[0-9a-f]{6}$/i.test(color)) throw err('Pick a colour like #1240e0');
    put('color', color.toLowerCase());
  }
  if (logo !== undefined) {
    if (logo && !/^data:image\/(png|jpeg|webp|svg\+xml);base64,[A-Za-z0-9+/=]+$/.test(logo)) throw err('The logo must be a PNG, JPG, WebP or SVG image');
    if (logo.length > 400000) throw err('Use a logo smaller than 300 KB');
    put('logo', logo);
  }
  return getBrand();
}

// ---------------------------------------------------------------- email from the platform
const systemHost = () => config.mailHost || new URL(config.publicUrl).hostname;
/** Account emails (verify, reset, approvals). Returns true when handed to the recipient's server. */
export async function sendSystemMail({ to, subject, text }) {
  const host = systemHost();
  try {
    await createDirectTransport({ heloName: config.mailHost || undefined }).sendMail({
      from: { name: getBrand().name, address: `no-reply@${host}` }, to, subject, text,
      envelope: { from: `bounce@${host}`, to: [to] },
    });
    return true;
  } catch (e) {
    console.warn(`[account email] could not send "${subject}" to ${to}: ${e.message}`);
    return false;
  }
}

// ---------------------------------------------------------------- companies
export const workspaceById = (id) => pget('SELECT * FROM workspaces WHERE id = ?', id) || null;
export const workspaceByDomain = (d) => pget('SELECT * FROM workspaces WHERE domain = ?', String(d || '').toLowerCase()) || null;
export const activeWorkspaces = () => pall("SELECT * FROM workspaces WHERE status = 'active' ORDER BY id");
/** Single-company installs: the company this Kokal belongs to (null until first-run setup). */
export const ownerWorkspace = () => pget('SELECT * FROM workspaces ORDER BY id LIMIT 1') || null;
export const needsInstall = () => !config.noAuth && !config.multiCompany && !pget('SELECT 1 FROM users LIMIT 1');

function createWorkspace(domain, name) {
  // An existing single-company database for this domain becomes its workspace (upgrade path).
  let file = path.join(config.dataDir, 'workspaces', `${domain}.sqlite`);
  const legacy = defaultDb.prepare("SELECT value FROM settings WHERE key = 'primary_domain'").get()?.value;
  // A company's own install keeps everything in DB_PATH (data/kokal.sqlite), one file to back up.
  if ((legacy === domain || !config.multiCompany) && !pget('SELECT 1 FROM workspaces WHERE db_file = ?', config.dbPath)) file = config.dbPath;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const r = prun('INSERT INTO workspaces (domain, name, db_file) VALUES (?, ?, ?)', domain, name, file);
  const ws = workspaceById(Number(r.lastInsertRowid));
  inWorkspace(ws, () => {
    const has = wsGet("SELECT value FROM settings WHERE key = 'company_name'")?.value;
    setSettings({ primary_domain: domain, protect_primary_domain: '1', ...(has ? {} : { company_name: name }) });
  });
  return ws;
}

/** Run fn in every active company (background workers), one after another. */
export async function eachWorkspace(fn) {
  if (config.noAuth) return fn();
  for (const ws of activeWorkspaces()) {
    try { await inWorkspace(ws, fn); } catch (e) { console.error(`[${ws.domain}]`, e); }
  }
}

/** The company a mail domain belongs to: its own domain or any subdomain of it. */
export function workspaceForMailDomain(domain) {
  const d = String(domain || '').toLowerCase();
  let best = null;
  for (const ws of activeWorkspaces()) {
    if ((d === ws.domain || d.endsWith(`.${ws.domain}`)) && (!best || ws.domain.length > best.domain.length)) best = ws;
  }
  return best;
}

const tokenWs = new Map();
/** The company that sent the email with this tracking token. */
export function workspaceForToken(token) {
  const hit = tokenWs.get(token);
  if (hit) return workspaceById(hit);
  for (const ws of activeWorkspaces()) {
    if (inWorkspace(ws, () => wsGet('SELECT 1 FROM messages WHERE token = ?', token))) {
      if (tokenWs.size > 50000) tokenWs.clear();
      tokenWs.set(token, ws.id);
      return ws;
    }
  }
  return null;
}

/**
 * First run of a company's own Kokal: the person holding the setup code (printed by the
 * installer) names the CRM, gives the company domain and becomes its first admin.
 */
export function install({ code, company, domain, name, email, password, brandName, color, logo, office, officeTz }) {
  if (!needsInstall()) throw err('This CRM is already set up. Sign in instead.', 409);
  const given = Buffer.from(String(code || '').trim().toUpperCase());
  const want = Buffer.from(config.setupCode.toUpperCase());
  if (given.length !== want.length || !crypto.timingSafeEqual(given, want)) throw err('Wrong setup code. The installer printed it; it is also in deploy/.env (SETUP_CODE).', 403);
  const d = String(domain || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/.*$/, '');
  if (!/^([a-z0-9-]+\.)+[a-z]{2,}$/.test(d) || FREE_DOMAINS.has(d)) throw err('Enter your company domain, like kokallogistics.com');
  const addr = String(email || '').trim().toLowerCase();
  if (!EMAIL.test(addr) || addr.split('@')[1] !== d) throw err(`Your email must be on ${d}, like you@${d}`);
  const who = String(name || '').trim();
  if (!who) throw err('Enter your name');
  checkStrength(password);
  const co = String(company || '').trim();
  if (!co) throw err('Enter your company name');
  setBrand({ name: brandName || `${co} CRM`, ...(color ? { color } : {}), ...(logo !== undefined ? { logo } : {}) });
  const ws = ownerWorkspace() || createWorkspace(d, co);
  if (ws.domain !== d) prun('UPDATE workspaces SET domain = ?, name = ? WHERE id = ?', d, co, ws.id);
  // Where the office is sets the time zone of the sending hours (Settings → Sending hours).
  const where = String(office || '').trim().slice(0, 200);
  const tz = where && isTimeZone(officeTz) ? officeTz : '';
  if (where) inWorkspace(ws, () => setSettings({ office_location: where, office_location_tz: tz }));
  const r = prun("INSERT INTO users (workspace_id, email, name, pass_hash, role, status, verified_at, approved_at) VALUES (?, ?, ?, ?, 'admin', 'active', datetime('now'), datetime('now'))",
    ws.id, addr, who, hashPassword(password));
  return userById(Number(r.lastInsertRowid));
}

// ---------------------------------------------------------------- people
export const userById = (id) => pget('SELECT * FROM users WHERE id = ?', id) || null;
export const isPlatformAdmin = (u) => !!u && config.multiCompany && config.platformAdmins.includes(String(u.email).toLowerCase());
export const publicUser = (u) => u && ({
  id: u.id, email: u.email, name: u.name, role: u.role, status: u.status,
  created_at: u.created_at, verified_at: u.verified_at, approved_at: u.approved_at, last_login_at: u.last_login_at,
});

async function sendVerify(u) {
  const t = issueToken(u.id, 'verify', 48);
  const link = `${config.publicUrl}/verify?token=${t}`;
  const sent = await sendSystemMail({ to: u.email, subject: `Confirm your email for ${getBrand().name}`,
    text: `Hi ${u.name},\n\nConfirm your email address to finish setting up ${getBrand().name}:\n\n${link}\n\nThe link works for 48 hours. If you didn't sign up, ignore this email.\n` });
  if (!sent) console.warn(`[account email] verification link for ${u.email}: ${link}`);
  return sent;
}

/** Sign up with a work email. Its domain picks (or creates) the company. */
export async function signup({ email, name, password, company }) {
  const addr = String(email || '').trim().toLowerCase();
  if (!EMAIL.test(addr)) throw err('Enter your work email address');
  const domain = addr.split('@')[1];
  if (FREE_DOMAINS.has(domain)) throw err(`Sign up with your company email (you@yourcompany.com), not ${domain}`);
  if (!config.multiCompany) {
    const own = ownerWorkspace();
    if (!own || needsInstall()) throw err('This CRM is not set up yet. Whoever installed it finishes setup first.', 403);
    if (domain !== own.domain) throw err(`Only @${own.domain} email addresses can sign up here`, 403);
  }
  const who = String(name || '').trim();
  if (!who) throw err('Enter your name');
  checkStrength(password);
  const existing = pget('SELECT * FROM users WHERE email = ?', addr);
  if (existing) {
    if (existing.status === 'unverified') { await sendVerify(existing); return { user: publicUser(existing), resent: true }; }
    throw err('There is already an account for this email. Sign in instead.');
  }
  let ws = workspaceByDomain(domain);
  const created = !ws;
  if (!ws) ws = createWorkspace(domain, String(company || '').trim() || domain);
  if (ws.status !== 'active') throw err(`Kokal is suspended for ${domain}. Contact support.`, 403);
  const r = prun('INSERT INTO users (workspace_id, email, name, pass_hash) VALUES (?, ?, ?, ?)', ws.id, addr, who, hashPassword(password));
  const u = userById(Number(r.lastInsertRowid));
  const sent = await sendVerify(u);
  return { user: publicUser(u), workspace: { domain: ws.domain, name: ws.name, created }, email_sent: sent };
}

const activeAdmins = (wsId) => pall("SELECT * FROM users WHERE workspace_id = ? AND role = 'admin' AND status = 'active'", wsId);

/** The link in the verification email. The first person of a company becomes its admin. */
export async function verifyEmail(token) {
  const id = useToken(token, 'verify');
  const u = id && userById(id);
  if (!u) throw err('This link has expired or was already used. Sign in to get a new one.');
  if (u.status !== 'unverified') return { status: u.status };
  const admins = activeAdmins(u.workspace_id);
  if (!admins.length) {
    prun("UPDATE users SET status = 'active', role = 'admin', verified_at = datetime('now'), approved_at = datetime('now') WHERE id = ?", u.id);
    return { status: 'active', role: 'admin' };
  }
  prun("UPDATE users SET status = 'pending', verified_at = datetime('now') WHERE id = ?", u.id);
  const ws = workspaceById(u.workspace_id);
  for (const a of admins) {
    sendSystemMail({ to: a.email, subject: `${u.name} wants to join ${getBrand().name}`,
      text: `${u.name} (${u.email}) signed up for ${getBrand().name} at ${ws.domain} and is waiting for your approval.\n\nApprove or decline: ${config.publicUrl}/#/users\n` });
  }
  return { status: 'pending' };
}

const fails = new Map();
/** Sign in. Explains why when the account can't be used yet. */
export async function login({ email, password, ip = '' }) {
  const addr = String(email || '').trim().toLowerCase();
  const key = `${ip}|${addr}`;
  const f = fails.get(key);
  if (f && f.n >= 8 && f.until > Date.now()) throw err('Too many attempts. Try again in 15 minutes.', 429);
  const u = pget('SELECT * FROM users WHERE email = ?', addr);
  if (!u || !checkPassword(password, u.pass_hash)) {
    fails.set(key, { n: (f && f.until > Date.now() ? f.n : 0) + 1, until: Date.now() + 15 * 60e3 });
    throw err('Wrong email or password', 401);
  }
  fails.delete(key);
  const ws = workspaceById(u.workspace_id);
  if (u.status === 'unverified') { await sendVerify(u); throw err(`Confirm your email first: we've sent a new link to ${u.email}.`, 403); }
  if (u.status === 'pending') throw err(`An admin at ${ws.domain} needs to approve your account. We've let them know.`, 403);
  if (u.status === 'disabled') throw err('Your account is turned off. Ask an admin of your company.', 403);
  if (ws.status !== 'active' && !isPlatformAdmin(u)) throw err(`Kokal is suspended for ${ws.domain}. Contact support.`, 403);
  prun("UPDATE users SET last_login_at = datetime('now') WHERE id = ?", u.id);
  return u;
}

/** Who a session cookie belongs to, if they may still use Kokal. */
export function sessionUser(userId, version) {
  const u = userById(userId);
  if (!u || u.status !== 'active' || String(u.session_version) !== String(version)) return null;
  const ws = workspaceById(u.workspace_id);
  if (!ws || (ws.status !== 'active' && !isPlatformAdmin(u))) return null;
  return { user: u, ws };
}

export async function requestReset(email) {
  const u = pget('SELECT * FROM users WHERE email = ?', String(email || '').trim().toLowerCase());
  if (!u || u.status === 'disabled') return;   // same answer either way: don't reveal who has an account
  const t = issueToken(u.id, 'reset', 2);
  const link = `${config.publicUrl}/#/reset?token=${t}`;
  const sent = await sendSystemMail({ to: u.email, subject: `Reset your ${getBrand().name} password`,
    text: `Hi ${u.name},\n\nChoose a new password here:\n\n${link}\n\nThe link works for 2 hours. If you didn't ask for this, ignore this email.\n` });
  if (!sent) console.warn(`[account email] password reset link for ${u.email}: ${link}`);
}
export function resetPassword(token, password) {
  checkStrength(password);
  const id = useToken(token, 'reset');
  if (!id) throw err('This link has expired or was already used. Ask for a new one.');
  // Opening the link proves they own the address, so an unverified account is verified too.
  prun("UPDATE users SET pass_hash = ?, session_version = session_version + 1, status = CASE WHEN status = 'unverified' THEN 'pending' ELSE status END WHERE id = ?", hashPassword(password), id);
  const u = userById(id);
  if (u.status === 'pending' && !activeAdmins(u.workspace_id).length) prun("UPDATE users SET status = 'active', role = 'admin' WHERE id = ?", id);
  return userById(id);
}
export function changePassword(user, current, next) {
  if (!checkPassword(current, user.pass_hash)) throw err('Your current password is wrong');
  checkStrength(next);
  prun('UPDATE users SET pass_hash = ?, session_version = session_version + 1 WHERE id = ?', hashPassword(next), user.id);
  return userById(user.id);
}

// ---------------------------------------------------------------- company admin
export const listUsers = (wsId) => pall("SELECT * FROM users WHERE workspace_id = ? ORDER BY CASE status WHEN 'pending' THEN 0 ELSE 1 END, created_at", wsId).map(publicUser);

/** Change someone in your company: approve | decline | disable | enable | make_admin | make_member. */
export function manageUser(admin, userId, action) {
  const u = userById(userId);
  if (!u || u.workspace_id !== admin.workspace_id) throw err('No such person in your company', 404);
  const lastAdmin = u.role === 'admin' && u.status === 'active' && activeAdmins(u.workspace_id).length === 1;
  switch (action) {
    case 'approve':
      if (u.status !== 'pending') throw err('Only people waiting for approval can be approved');
      prun("UPDATE users SET status = 'active', approved_at = datetime('now'), approved_by = ? WHERE id = ?", admin.id, u.id);
      sendSystemMail({ to: u.email, subject: `You can now use ${getBrand().name}`, text: `Hi ${u.name},\n\n${admin.name} approved your account. Sign in: ${config.publicUrl}\n` });
      break;
    case 'decline':
      if (u.id === admin.id) throw err("You can't remove yourself");
      if (lastAdmin) throw err('Make someone else an admin first');
      prun('DELETE FROM users WHERE id = ?', u.id);
      return null;
    case 'disable':
      if (u.id === admin.id) throw err("You can't turn off your own account");
      if (lastAdmin) throw err('Make someone else an admin first');
      prun("UPDATE users SET status = 'disabled', session_version = session_version + 1 WHERE id = ?", u.id);
      break;
    case 'enable':
      if (u.status !== 'disabled') throw err('This account is not turned off');
      prun("UPDATE users SET status = 'active' WHERE id = ?", u.id);
      break;
    case 'make_admin':
      if (u.status !== 'active') throw err('Approve this person first');
      prun("UPDATE users SET role = 'admin' WHERE id = ?", u.id);
      break;
    case 'make_member':
      if (lastAdmin) throw err('Your company needs at least one admin');
      prun("UPDATE users SET role = 'member' WHERE id = ?", u.id);
      break;
    default:
      throw err('Unknown action');
  }
  return publicUser(userById(u.id));
}

// ---------------------------------------------------------------- platform admin
export function listWorkspaces() {
  return pall('SELECT * FROM workspaces ORDER BY created_at DESC').map((ws) => {
    const stats = fs.existsSync(ws.db_file) ? inWorkspace(ws, () => ({
      contacts: wsGet('SELECT COUNT(*) n FROM contacts').n,
      sent_7d: wsGet("SELECT COUNT(*) n FROM messages WHERE sent_at >= datetime('now', '-7 days')").n,
      bounced_7d: wsGet("SELECT COUNT(*) n FROM messages WHERE label = 'bounced' AND sent_at >= datetime('now', '-7 days')").n,
      senders: wsGet("SELECT COUNT(*) n FROM mail_accounts WHERE role = 'outreach' AND active = 1").n,
    })) : {};
    const people = pget("SELECT COUNT(*) n, SUM(status = 'pending') pending FROM users WHERE workspace_id = ?", ws.id);
    const admins = pall("SELECT email FROM users WHERE workspace_id = ? AND role = 'admin' AND status = 'active'", ws.id).map((r) => r.email);
    return { id: ws.id, domain: ws.domain, name: ws.name, status: ws.status, status_reason: ws.status_reason, created_at: ws.created_at,
      users: people.n, pending: people.pending || 0, admins, ...stats };
  });
}
export function setWorkspaceStatus(id, status, reason = '') {
  if (!['active', 'suspended'].includes(status)) throw err('Unknown status');
  const ws = workspaceById(id);
  if (!ws) throw err('No such company', 404);
  prun('UPDATE workspaces SET status = ?, status_reason = ? WHERE id = ?', status, status === 'suspended' ? (reason || null) : null, id);
  return workspaceById(id);
}
