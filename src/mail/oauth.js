// "Sign in with Google" and "Sign in with Microsoft" for sending accounts, like Apollo: no passwords, no server names.
// The company makes its own app at Google and at Microsoft (each self-hosted CRM has its own address) and pastes
// the client ID and secret in Settings once. After sign-in the CRM keeps the refresh token (encrypted) and sends over
// SMTP and reads replies over IMAP with short-lived access tokens (XOAUTH2). It never sees the mailbox's password.
import crypto from 'node:crypto';
import { get, run, getSettings } from '../db.js';
import { encrypt, decrypt } from '../crypto.js';
import { config } from '../config.js';

export const PROVIDERS = {
  google: {
    name: 'Gmail / Google Workspace',
    auth: 'https://accounts.google.com/o/oauth2/v2/auth',
    token: 'https://oauth2.googleapis.com/token',
    scope: 'openid email profile https://mail.google.com/',
    extra: { access_type: 'offline', prompt: 'consent' },
    smtp: { host: 'smtp.gmail.com', port: 465, secure: 1 },
    imap: { host: 'imap.gmail.com', port: 993, secure: 1 },
    // Google's sending limits: about 500 a day on Gmail, 2,000 on Workspace. Start low and warm up.
    limits: { daily_limit: 400, per_minute: 4 },
    console: 'https://console.cloud.google.com/apis/credentials',
  },
  microsoft: {
    name: 'Outlook / Microsoft 365',
    auth: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize',
    token: 'https://login.microsoftonline.com/common/oauth2/v2.0/token',
    scope: 'openid email profile offline_access https://outlook.office.com/SMTP.Send https://outlook.office.com/IMAP.AccessAsUser.All',
    extra: { prompt: 'select_account' },
    smtp: { host: 'smtp.office365.com', port: 587, secure: 0 },
    imap: { host: 'outlook.office365.com', port: 993, secure: 1 },
    // Microsoft 365 allows 10,000 a day and 30 a minute; far less is safe for cold email.
    limits: { daily_limit: 300, per_minute: 4 },
    console: 'https://entra.microsoft.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade',
  },
};

const fetcher = () => globalThis.__kokalOauthFetch || fetch;   // tests swap this
export const redirectUri = () => `${config.publicUrl}/api/oauth/callback`;

/** The app the company registered at this provider, or null. */
function appOf(provider) {
  const s = getSettings();
  const id = String(s[`${provider}_client_id`] || '').trim();
  const secret = s[`${provider}_client_secret`] ? decrypt(s[`${provider}_client_secret`]) : '';
  return id && secret ? { id, secret } : null;
}

/** For Settings: which providers are ready, and the address to give each provider (no secrets). */
export function oauthView() {
  const s = getSettings();
  return {
    redirect_uri: redirectUri(),
    providers: Object.entries(PROVIDERS).map(([key, p]) => ({ key, name: p.name, console: p.console,
      ready: !!appOf(key), client_id: String(s[`${key}_client_id`] || '') })),
  };
}

// Sign-ins under way: state → who started it and where (10 minutes).
const pending = new Map();
const STATE_TTL = 10 * 60 * 1000;

/** The provider's sign-in page for this user. ws: the company (workspace) the sender is added to. */
export function startUrl(provider, { user = null, ws = null } = {}) {
  const p = PROVIDERS[provider];
  if (!p) throw Object.assign(new Error('Sign in with Google or Microsoft.'), { status: 400 });
  const app = appOf(provider);
  if (!app) throw Object.assign(new Error(`An admin adds your ${p.name} app in Settings → Mailboxes first.`), { status: 400 });
  const now = Date.now();
  for (const [k, v] of pending) if (v.at + STATE_TTL < now) pending.delete(k);
  const state = crypto.randomBytes(24).toString('base64url');
  const verifier = crypto.randomBytes(32).toString('base64url');
  pending.set(state, { provider, user, ws, verifier, at: now });
  const q = new URLSearchParams({ client_id: app.id, redirect_uri: redirectUri(), response_type: 'code', scope: p.scope, state,
    code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', ...p.extra });
  return `${p.auth}?${q}`;
}

/** Who started this sign-in (checked once; a state can't be used twice). */
export function takeState(state, user = null) {
  const s = pending.get(String(state || ''));
  pending.delete(String(state || ''));
  if (!s || s.at + STATE_TTL < Date.now()) throw Object.assign(new Error('That sign-in expired. Start it again.'), { status: 400 });
  if (s.user && user && s.user !== user) throw Object.assign(new Error('That sign-in was started by someone else.'), { status: 403 });
  return s;
}

async function tokenCall(provider, params) {
  const p = PROVIDERS[provider];
  const app = appOf(provider);
  if (!app) throw new Error(`The ${p.name} app is no longer set up in Settings.`);
  const r = await fetcher()(p.token, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams({ client_id: app.id, client_secret: app.secret, ...params }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) throw new Error(j.error_description || j.error || `${p.name} refused (${r.status})`);
  return j;
}

/** The email and name in an ID token (it came straight from the provider over HTTPS). */
function idClaims(idToken) {
  try { return JSON.parse(Buffer.from(String(idToken).split('.')[1], 'base64url').toString()); } catch { return {}; }
}

/** Finishes a sign-in: exchanges the code, then adds the mailbox as a sender (or renews its sign-in). Returns the account. */
export async function finishSignIn(state, code, user = null) {
  const s = takeState(state, user);
  const p = PROVIDERS[s.provider];
  const t = await tokenCall(s.provider, { grant_type: 'authorization_code', code: String(code || ''), redirect_uri: redirectUri(), code_verifier: s.verifier });
  if (!t.refresh_token) throw new Error(`${p.name} didn't allow offline access. Sign in again and allow all the permissions asked.`);
  const c = idClaims(t.id_token);
  const email = String(c.email || c.preferred_username || c.upn || '').toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error(`${p.name} didn't say which mailbox you signed in to.`);
  const vals = {
    transport: 'oauth', oauth_provider: s.provider, provider: null, from_email: email, smtp_user: email, imap_user: email,
    smtp_host: p.smtp.host, smtp_port: p.smtp.port, smtp_secure: p.smtp.secure, smtp_pass: null, imap_pass: null,
    imap_host: p.imap.host, imap_port: p.imap.port, imap_secure: p.imap.secure, imap_error: null,
    oauth_refresh: encrypt(t.refresh_token), oauth_access: encrypt(t.access_token),
    oauth_expires: Date.now() + (Number(t.expires_in) || 3600) * 1000, oauth_error: null,
  };
  const old = get('SELECT id FROM mail_accounts WHERE lower(from_email) = ?', email);
  if (old) {
    run(`UPDATE mail_accounts SET ${Object.keys(vals).map((k) => `${k} = ?`).join(', ')} WHERE id = ?`, ...Object.values(vals), old.id);
    return get('SELECT * FROM mail_accounts WHERE id = ?', old.id);
  }
  const add = { ...vals, name: email, from_name: c.name || null, role: 'outreach', active: 1, ...p.limits };
  const r = run(`INSERT INTO mail_accounts (${Object.keys(add).join(', ')}) VALUES (${Object.keys(add).map(() => '?').join(', ')})`, ...Object.values(add));
  return get('SELECT * FROM mail_accounts WHERE id = ?', Number(r.lastInsertRowid));
}

const refreshing = new Map();
/** A fresh access token for a signed-in sender, renewed a minute before it runs out. */
export async function accessToken(account, renew = false) {
  const a = get('SELECT * FROM mail_accounts WHERE id = ?', account.id) || account;
  if (!renew && a.oauth_access && Number(a.oauth_expires) > Date.now() + 60_000) return decrypt(a.oauth_access);
  if (refreshing.has(a.id)) return refreshing.get(a.id);
  const job = (async () => {
    try {
      const t = await tokenCall(a.oauth_provider, { grant_type: 'refresh_token', refresh_token: decrypt(a.oauth_refresh) });
      // Microsoft gives a new refresh token each time: keep it, or sign-in stops working after 90 days.
      run('UPDATE mail_accounts SET oauth_access = ?, oauth_expires = ?, oauth_refresh = COALESCE(?, oauth_refresh), oauth_error = NULL WHERE id = ?',
        encrypt(t.access_token), Date.now() + (Number(t.expires_in) || 3600) * 1000, t.refresh_token ? encrypt(t.refresh_token) : null, a.id);
      return t.access_token;
    } catch (e) {
      const msg = /invalid_grant|revoked|expired/i.test(e.message) ? 'Signed out: sign in to this mailbox again.' : e.message;
      run('UPDATE mail_accounts SET oauth_error = ? WHERE id = ?', msg, a.id);
      throw Object.assign(new Error(msg), { code: 'KOKAL_OAUTH' });
    } finally { refreshing.delete(a.id); }
  })();
  refreshing.set(a.id, job);
  return job;
}

/** IMAP login for any sender: a token for signed-in ones, the password otherwise. */
export async function imapAuth(account) {
  const user = account.imap_user || account.smtp_user;
  if (account.transport === 'oauth') return { user, accessToken: await accessToken(account) };
  return { user, pass: decrypt(account.imap_pass || account.smtp_pass) };
}
