// The Email setup lock. Only company admins can open Email setup or change how email is sent. Once
// everything works, an admin presses "Lock now": from then on nothing about email can be changed by
// mistake. To change something, an admin types their sign-in password, which opens it for 15
// minutes; then it locks again by itself.
import { getSettings, setSettings } from './db.js';
import { checkPassword } from './crypto.js';
import { config } from './config.js';

export const UNLOCK_MINUTES = 15;

// Settings that change how email is sent or where replies go.
export const EMAIL_SETTINGS = ['primary_domain', 'mail_provider', 'setup_mailbox', 'server_ip', 'mail_host', 'reply_domain', 'dns_mode',
  'reply_to_address', 'forward_replies_to', 'cloudflare_api_token', 'bounce_pause_rate', 'dns_check', 'server_check'];
// The lock's own settings: changed only through lock() and unlock().
export const LOCK_SETTINGS = ['email_locked', 'email_locked_by', 'email_locked_at', 'email_unlocked_until', 'email_unlocked_by', 'send_gap_sec'];

const isAdmin = (user) => config.noAuth || user?.role === 'admin';
const who = (user) => user?.name || user?.email || '';

/** { locked, open, locked_by, locked_at, unlocked_until, unlocked_by }: open means changes are allowed now. */
export function lockState(s = getSettings()) {
  const locked = s.email_locked === '1';
  const until = s.email_unlocked_until && Date.parse(s.email_unlocked_until) > Date.now() ? s.email_unlocked_until : null;
  return {
    locked, open: !locked || !!until, locked_by: locked ? s.email_locked_by || null : null, locked_at: locked ? s.email_locked_at || null : null,
    unlocked_until: locked ? until : null, unlocked_by: locked && until ? s.email_unlocked_by || null : null, unlock_minutes: UNLOCK_MINUTES,
  };
}

export function lock(user) {
  setSettings({ email_locked: '1', email_locked_by: who(user), email_locked_at: new Date().toISOString(), email_unlocked_until: '', email_unlocked_by: '' });
  return lockState();
}

/** Opens the lock for UNLOCK_MINUTES with the admin's own sign-in password. */
export function unlock(user, password) {
  if (!config.noAuth && !checkPassword(password, user?.pass_hash)) throw Object.assign(new Error('That password is wrong. Use the password you sign in with.'), { status: 403 });
  setSettings({ email_unlocked_until: new Date(Date.now() + UNLOCK_MINUTES * 60_000).toISOString(), email_unlocked_by: who(user) });
  return lockState();
}

// Which requests touch email settings. `change`: refused while locked.
function classify(method, path, body) {
  const write = method !== 'GET' && method !== 'HEAD';
  if (path === '/setup' || path.startsWith('/setup/')) {
    return { admin: true, change: ['/setup/domains', '/setup/main-mailbox', '/setup/pace'].includes(path) };
  }
  if (write && (path === '/accounts' || path.startsWith('/accounts/'))) {
    // Tests, pausing and resuming a sender change nothing about the setup.
    return { admin: true, change: !/\/(test|send-test|poll|resume|pause)$/.test(path) };
  }
  if (write && (path === '/domains' || path.startsWith('/domains/'))) {
    return { admin: true, change: !/\/check$/.test(path) };
  }
  if (method === 'PUT' && path === '/settings' && body && EMAIL_SETTINGS.some((k) => k in body)) return { admin: true, change: true };
  return null;
}

/** Express middleware for the API: admins only for email settings, and nothing changes while locked. */
export function emailGuard(req, res, next) {
  if (req.method === 'PUT' && req.path === '/settings' && req.body) for (const k of LOCK_SETTINGS) delete req.body[k];
  const c = classify(req.method, req.path, req.body);
  if (!c) return next();
  if (!isAdmin(req.user)) return res.status(403).json({ error: 'Only your company admins can open Email setup' });
  if (c.change && !lockState().open) return res.status(423).json({ error: 'Email settings are locked. Unlock them with your password to make a change.', locked: true });
  return next();
}

const DNS_TYPES = new Set(['A', 'AAAA', 'MX', 'TXT', 'CNAME', 'NS', 'PTR', 'SRV', 'CAA']);
/**
 * While Email setup is locked, DNS record values (DKIM keys, SPF, DMARC, MX…) aren't shown, copied or downloaded:
 * every { type, name, value } record keeps its type and name, and its value becomes ''. Returns a copy.
 */
export function hideRecordValues(x) {
  if (Array.isArray(x)) return x.map(hideRecordValues);
  if (!x || typeof x !== 'object') return x;
  const out = {};
  for (const [k, v] of Object.entries(x)) out[k] = hideRecordValues(v);
  if (typeof x.type === 'string' && DNS_TYPES.has(x.type) && typeof x.name === 'string' && 'value' in x) { out.value = ''; out.hidden = true; }
  if ('found' in x && Array.isArray(x.found) && /_domainkey/.test(x.name || '')) out.found = [];
  return out;
}
