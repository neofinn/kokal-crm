// Sign-up, sign-in, the company admin page (people) and the platform page (companies).
import express from 'express';
import { keyMatches, healthReport, dnsProbe } from '../health.js';
import { lockState } from '../email-lock.js';
import { placeRoutes } from './places.js';
import { config } from '../config.js';
import { sign, unsign } from '../crypto.js';
import { inWorkspace } from '../db.js';
import { updateStatus, requestUpdate, setAutoUpdate } from '../updates.js';
import { commandStatus, requestCommand } from '../server-commands.js';
import { waitingKeys } from '../domains/renew.js';
import {
  signup, verifyEmail, install, needsInstall, getBrand, setBrand, login, sessionUser, requestReset, resetPassword, changePassword,
  listUsers, manageUser, listWorkspaces, setWorkspaceStatus, isPlatformAdmin, publicUser, workspaceById, userById, eachWorkspace,
} from '../platform.js';

const COOKIE = 'kokal_session';
const DAYS = 30;

function setSession(req, res, u) {
  const exp = Date.now() + DAYS * 864e5;
  res.setHeader('Set-Cookie', `${COOKIE}=${encodeURIComponent(sign(`u:${u.id}:${u.session_version}:${exp}`))}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${DAYS * 86400}${req.secure ? '; Secure' : ''}`);
}
const clearSession = (res) => res.setHeader('Set-Cookie', `${COOKIE}=; Path=/; Max-Age=0`);

/** { user, ws } for a valid session cookie, else null. */
export function readSession(req) {
  const c = (req.headers.cookie || '').split(/;\s*/).find((x) => x.startsWith(`${COOKIE}=`));
  const v = c ? unsign(decodeURIComponent(c.slice(COOKIE.length + 1))) : null;
  if (!v) return null;
  const [kind, id, version, exp] = v.split(':');
  if (kind !== 'u' || !(Number(exp) > Date.now())) return null;
  return sessionUser(Number(id), version);
}

/** Everything under /api needs a signed-in, approved person; their company's data is used. */
export function requireUser(req, res, next) {
  if (config.noAuth) return next();
  const s = readSession(req);
  if (!s) return res.status(401).json({ error: 'Sign in to continue' });
  req.user = s.user;
  req.workspace = s.ws;
  return inWorkspace(s.ws, next);
}

const wrap = (fn) => (req, res) => Promise.resolve(fn(req, res)).catch((e) => res.status(e.status || 400).json({ error: e.message }));

// ---- public: no session needed
export const authPublic = express.Router();
// Place search and time zones, for first-run setup.
authPublic.use('/api', placeRoutes(express.Router()));
authPublic.use(express.json({ limit: '1mb' }));   // logos are sent as data URLs
authPublic.get('/api/brand', (req, res) => res.json(config.noAuth ? { name: 'Kokal CRM', color: '#1240e0', logo: '' } : getBrand()));
// New DKIM records that aren't in DNS yet. Public keys only (they are public in DNS anyway), so whoever
// manages the DNS zone, or a script with the DNS host's API, can add them without signing in.
authPublic.get('/api/dkim-waiting', wrap(async (req, res) => {
  const out = [];
  // While a company's Email setup is locked, only the names are listed, not the values.
  await eachWorkspace(() => { const open = lockState().open; out.push(...waitingKeys().map((k) => (open ? k : { ...k, value: '' }))); });
  res.json(out);
}));
// The health report, for a technician or a scheduled agent: needs the company's health key
// (Settings → Health checks) as "Authorization: Bearer <key>". No key, or a wrong one: 401.
authPublic.get('/api/health', wrap(async (req, res) => {
  const key = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
  let report = null;
  if (key) await eachWorkspace(async () => { if (!report && keyMatches(key)) { await dnsProbe(); report = healthReport({ mark: true }); } });
  if (!report) return res.status(401).json({ error: 'Send the health key from Settings → Health checks as Authorization: Bearer <key>' });
  res.set('Cache-Control', 'no-store').json(report);
}));
authPublic.get('/api/me', (req, res) => {
  if (config.noAuth) return res.json({ authenticated: true, auth_required: false, public_url: config.publicUrl });
  const s = readSession(req);
  res.json({
    authenticated: !!s, auth_required: true, public_url: config.publicUrl,
    install_required: needsInstall(), multi_company: config.multiCompany,
    ...(s ? {
      user: publicUser(s.user), workspace: { domain: s.ws.domain, name: s.ws.name, status: s.ws.status },
      is_admin: s.user.role === 'admin', platform_admin: isPlatformAdmin(s.user),
    } : {}),
  });
});
authPublic.post('/api/auth/signup', wrap(async (req, res) => {
  const b = req.body || {};
  const r = await signup({ email: b.email, name: b.name, password: b.password, company: b.company });
  res.json(r);
}));
authPublic.post('/api/install', wrap(async (req, res) => {
  const b = req.body || {};
  const u = install({ code: b.setup_code, company: b.company, domain: b.domain, name: b.name, email: b.email, password: b.password,
    brandName: b.brand_name, color: b.color, logo: b.logo, office: b.office_location, officeTz: b.office_location_tz });
  setSession(req, res, u);
  res.json({ ok: true });
}));
authPublic.post('/api/auth/login', wrap(async (req, res) => {
  const u = await login({ email: req.body?.email, password: req.body?.password, ip: req.ip });
  setSession(req, res, u);
  res.json({ ok: true });
}));
authPublic.post('/api/auth/logout', (req, res) => { clearSession(res); res.json({ ok: true }); });
authPublic.post('/api/auth/forgot', wrap(async (req, res) => { await requestReset(req.body?.email); res.json({ ok: true }); }));
authPublic.post('/api/auth/reset', wrap(async (req, res) => {
  const u = resetPassword(req.body?.token, req.body?.password);
  if (u.status === 'active') setSession(req, res, u);
  res.json({ ok: true, status: u.status });
}));
// The link in the verification email.
authPublic.get('/verify', async (req, res) => {
  try {
    const r = await verifyEmail(req.query.token);
    res.redirect(`/#/login?verified=${r.status}`);
  } catch (e) { res.redirect(`/#/login?error=${encodeURIComponent(e.message)}`); }
});

// ---- signed in
export const authPrivate = express.Router();
authPrivate.post('/auth/password', wrap(async (req, res) => {
  const u = changePassword(req.user, req.body?.current, req.body?.password);
  setSession(req, res, u);
  res.json({ ok: true });
}));
const adminOnly = (req, res, next) => (req.user?.role === 'admin' ? next() : res.status(403).json({ error: 'Only your company admins can do this' }));
authPrivate.get('/users', adminOnly, (req, res) => res.json(listUsers(req.user.workspace_id)));
authPrivate.post('/users/:id/:action', adminOnly, wrap(async (req, res) => {
  res.json({ user: manageUser(userById(req.user.id), Number(req.params.id), req.params.action), users: listUsers(req.user.workspace_id) });
}));
authPrivate.put('/brand', adminOnly, wrap(async (req, res) => {
  if (config.multiCompany && !isPlatformAdmin(req.user)) throw Object.assign(new Error('Only platform admins can change the branding'), { status: 403 });
  res.json(setBrand({ name: req.body?.name, color: req.body?.color, logo: req.body?.logo }));
}));
// Updates: the server's own, so on a server for many companies only platform admins may run them.
const serverAdmin = (req, res, next) => (req.user?.role === 'admin' && (!config.multiCompany || isPlatformAdmin(req.user)) ? next()
  : res.status(403).json({ error: config.multiCompany ? 'Only platform admins can update the CRM or run server commands' : 'Only your company admins can update the CRM or run server commands' }));
authPrivate.get('/updates', serverAdmin, (req, res) => res.json(updateStatus()));
authPrivate.post('/updates/update', serverAdmin, wrap(async (req, res) => res.json(requestUpdate('update'))));
authPrivate.post('/updates/check', serverAdmin, wrap(async (req, res) => res.json(requestUpdate('check'))));
authPrivate.put('/updates/auto', serverAdmin, wrap(async (req, res) => res.json(setAutoUpdate(!!req.body?.auto))));
// Server commands: a fixed list (src/server-commands.js), run by the server's deploy/commands.sh. Admins only.
authPrivate.get('/server/commands', serverAdmin, (req, res) => res.json(commandStatus()));
authPrivate.post('/server/commands', serverAdmin, wrap(async (req, res) => res.json(requestCommand(String(req.body?.command || ''), req.body?.args || [], req.user?.email || 'admin', req.body?.confirm || ''))));
const platformOnly = (req, res, next) => (isPlatformAdmin(req.user) ? next() : res.status(403).json({ error: 'Only platform admins can do this' }));
authPrivate.get('/platform/workspaces', platformOnly, (req, res) => res.json({
  workspaces: listWorkspaces(), mail_host: config.mailHost, server_ip: config.serverIp, inbound: !!process.env.INBOUND_SMTP_PORT,
}));
authPrivate.post('/platform/workspaces/:id/:status', platformOnly, wrap(async (req, res) => {
  const id = Number(req.params.id);
  if (id === req.user.workspace_id && req.params.status === 'suspended') throw Object.assign(new Error("You can't suspend your own company"), { status: 400 });
  setWorkspaceStatus(id, req.params.status, req.body?.reason);
  res.json({ ok: true, workspace: workspaceById(id) });
}));
