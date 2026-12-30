// Kokal CRM — single-page UI (no build step).
import { dnsPdf } from './dnspdf.js';
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const view = $('#view');

const LABEL_TEXT = {
  new: 'New', queued: 'Queued', contacted: 'Sent', sent: 'Sent', opened: 'Opened', clicked: 'Clicked', replied: 'Replied',
  interested: 'Interested', not_interested: 'Not interested', meeting_booked: 'Meeting booked', customer: 'Customer',
  auto_reply: 'Auto-reply', out_of_office: 'Out of office', left_company: 'Left company', opened_no_reply: 'Opened, no reply',
  ignored: 'Ignored', bounced: 'Bounced', bounce: 'Bounced', blocked: 'Blocked', unsubscribed: 'Unsubscribed', unsubscribe: 'Unsubscribe',
  failed: 'Failed', cancelled: 'Cancelled', held: 'Held: address not confirmed', do_not_contact: 'Do not contact', reply: 'Reply', delayed: 'Delayed',
  lead: 'Lead', active: 'Active account', churned: 'Churned',
  initial: 'Outreach', referral: 'Referral', return_followup: 'Back-in-office follow-up', manual: 'Manual',
};
const CONTACT_STATUSES = ['new', 'queued', 'contacted', 'opened', 'clicked', 'opened_no_reply', 'ignored', 'auto_reply', 'replied',
  'interested', 'not_interested', 'meeting_booked', 'customer', 'left_company', 'bounced', 'blocked', 'unsubscribed', 'do_not_contact'];
const MANUAL_STATUSES = ['interested', 'not_interested', 'meeting_booked', 'customer', 'do_not_contact'];
const COLORS = { sent: '#93c5fd', opened: '#2563eb', clicked: '#1d4ed8', replied: '#059669', auto_reply: '#f59e0b', left_company: '#7c3aed',
  opened_no_reply: '#fbbf24', ignored: '#d1d5db', bounced: '#dc2626', blocked: '#991b1b', unsubscribed: '#f87171', failed: '#6b7280', queued: '#c4b5fd' };

const badge = (s) => s ? `<span class="badge b-${esc(s)}">${esc(LABEL_TEXT[s] || s)}</span>` : '';
const EMAIL_STATUS = { valid: 'Verified', invalid: "Doesn't exist", catch_all: "Can't confirm", unknown: "Couldn't check", pending: 'Checking' };
const emailBadge = (s) => (s && EMAIL_STATUS[s] ? `<span class="badge b-e-${esc(s)}" title="Email check">${esc(EMAIL_STATUS[s])}</span>` : '');
const fmtDate = (s) => {
  if (!s) return '';
  const d = new Date(/Z|[+-]\d\d:?\d\d$/.test(s) ? s : `${s.replace(' ', 'T')}Z`);
  if (isNaN(d)) return esc(s);
  const today = new Date();
  return d.toDateString() === today.toDateString() ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : d.toLocaleDateString([], { day: 'numeric', month: 'short', year: d.getFullYear() === today.getFullYear() ? undefined : 'numeric' })
      + (Math.abs(d - today) < 7 * 864e5 ? ` ${d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : '');
};
const AV = ['#1240e0', '#0f9d58', '#c2410c', '#7c3aed', '#0e7490', '#be185d', '#4d7c0f', '#b45309'];
const avatar = (label, cls = '') => {
  const t = String(label || '?').trim();
  const parts = t.replace(/@.*/, '').split(/[\s._-]+/).filter(Boolean);
  const ini = ((parts[0]?.[0] || '?') + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase();
  let h = 0; for (const ch of t) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return `<span class="av ${cls}" style="background:${AV[h % AV.length]}" aria-hidden="true">${esc(ini)}</span>`;
};
const pct = (x) => `${Math.round((x || 0) * 1000) / 10}%`;
const name = (c) => c.full_name || [c.first_name, c.last_name].filter(Boolean).join(' ') || c.email;

async function api(method, url, body) {
  const opts = { method, headers: {} };
  if (body instanceof FormData) opts.body = body;
  else if (body !== undefined) { opts.headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(body); }
  const r = await fetch(`/api${url}`, opts);
  if (r.status === 401 && !url.startsWith('/auth/')) { showLogin(); throw new Error('Sign in to continue'); }
  const data = r.headers.get('content-type')?.includes('json') ? await r.json() : await r.text();
  if (!r.ok) throw new Error(data?.error || `Request failed (${r.status})`);
  return data;
}
const GET = (u) => api('GET', u);

function toast(msg, error = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = `toast${error ? ' error' : ''}`;
  clearTimeout(toast.t);
  toast.t = setTimeout(() => t.classList.add('hidden'), error ? 6000 : 3500);
}

function modal(html, onMount) {
  $('#modal-box').innerHTML = html;
  $('#modal').classList.remove('hidden');
  onMount?.($('#modal-box'));
}
function closeModal() { $('#modal').classList.add('hidden'); $('#modal-box').innerHTML = ''; }
$('#modal').addEventListener('mousedown', (e) => { if (e.target.id === 'modal') closeModal(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeModal(); });

// Global click delegation for elements with data-action
const actions = {};
document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-action]');
  if (!el) return;
  const fn = actions[el.dataset.action];
  if (fn) { e.preventDefault(); fn(el, e); }
});
actions['close-modal'] = closeModal;
const run = async (fn) => { try { await fn(); } catch (e) { toast(e.message, true); } };

// ------------------------------------------------------------------ branding
// Each company's own copy carries its name, colour and logo (Settings → Branding, or first-run setup).
let BRAND = { name: 'Kokal CRM', color: '#1240e0', logo: '' };
let APP = BRAND.name;
const brandMark = () => (BRAND.logo ? `<img class="logo-img" src="${esc(BRAND.logo)}" alt="">` : `<span class="logo">${esc(APP.trim()[0] || 'K')}</span>`);
function applyBrand(b) {
  BRAND = { ...BRAND, ...b };
  APP = BRAND.name;
  const root = document.documentElement.style;
  root.setProperty('--accent', `light-dark(${BRAND.color}, color-mix(in srgb, ${BRAND.color} 60%, white))`);
  root.setProperty('--accent-btn', BRAND.color);
  root.setProperty('--accent-2', `light-dark(color-mix(in srgb, ${BRAND.color} 10%, white), color-mix(in srgb, ${BRAND.color} 22%, #0b0f1d))`);
  $$('.brand:not(.big), .top-title').forEach((el) => {
    const close = el.querySelector('.close-side');
    el.innerHTML = `${brandMark()}<span>${esc(APP)}</span>`;
    if (close) el.append(close);
  });
  let icon = document.querySelector('link[rel=icon]');
  if (!icon) { icon = document.createElement('link'); icon.rel = 'icon'; document.head.append(icon); }
  icon.href = BRAND.logo || `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="${BRAND.color}"/><text x="16" y="22" font-size="18" font-family="sans-serif" font-weight="700" fill="#fff" text-anchor="middle">${esc(APP.trim()[0] || 'K')}</text></svg>`)}`;
  document.title = APP;
}
/** Read an image file as a data URL (logos are stored inline, up to 300 KB). */
const readLogo = (file) => new Promise((resolve, reject) => {
  if (!file) return resolve(undefined);
  if (file.size > 300 * 1024) return reject(new Error('Use a logo smaller than 300 KB'));
  const r = new FileReader();
  r.onload = () => resolve(r.result);
  r.onerror = () => reject(new Error('Could not read the logo'));
  r.readAsDataURL(file);
});

// ------------------------------------------------------------------ first-run setup
// A company's own server, just installed: whoever has the installer's setup code names the CRM,
// gives the company domain and becomes the first admin.
const SWATCHES = [['#1240e0', 'Cobalt'], ['#0b2fa8', 'Navy'], ['#0a7d5a', 'Green'], ['#0e7490', 'Teal'], ['#5b21b6', 'Purple'], ['#b4410e', 'Rust']];
function installScreen() {
  $('#shell').classList.add('hidden');
  $('#login').classList.remove('hidden');
  $('#auth-card').classList.add('install');
  $('#auth-card').innerHTML = `<div class="inst-form">
    <span class="muted small">One time only · about 2 minutes</span>
    <h1>Make this CRM yours</h1>
    <p class="muted">Your company, your name for it, your colour. You become its first admin; colleagues join with their company email.</p>
    <form class="form" id="inst" autocomplete="off">
      <label>Setup code<input name="setup_code" required autocapitalize="characters" spellcheck="false" autofocus>
        <span class="muted small hint">Printed at the end of the install. Also SETUP_CODE in deploy/.env.</span></label>
      <h3>Your company</h3>
      <div class="row"><label>Company name<input name="company" required placeholder="Your Company" autocomplete="organization"></label>
        <label>Company domain<input name="domain" required placeholder="yourcompany.com" autocapitalize="off" spellcheck="false"></label></div>
      <label class="place-field">Office location<input name="office_location" placeholder="Start typing your city" spellcheck="false"><input type="hidden" name="office_location_tz">
        <span class="muted small hint" id="i-tz">Your city. Sets the time zone of your sending hours.</span></label>
      <p class="muted small hint" id="i-dom"></p>
      <h3>Branding</h3>
      <label>Name of your CRM<input name="brand_name" placeholder="Kokal CRM"></label>
        <div class="lbl">Colour<div class="swatches" role="group" aria-label="Colour">
          ${SWATCHES.map(([c, n]) => `<button type="button" class="sw" data-c="${c}" aria-label="${n}" aria-pressed="${c === BRAND.color}" style="background:${c}"></button>`).join('')}
          <label class="sw custom" title="Another colour"><input name="color" type="color" value="${esc(BRAND.color)}" aria-label="Another colour"></label></div></div>
      <label><span>Logo <span class="muted small">(optional)</span></span><input name="logo" type="file" accept="image/png,image/jpeg,image/webp,image/svg+xml">
        <span class="muted small hint">PNG, JPG, WebP or SVG, square works best, up to 300 KB.</span></label>
      <h3>You, the first admin</h3>
      <div class="row"><label>Your name<input name="name" required autocomplete="name"></label>
        <label>Work email<input name="email" type="email" required autocomplete="email"></label></div>
      <label>Password<input name="password" type="password" minlength="8" required autocomplete="new-password"><span class="muted small hint">8 or more characters.</span></label>
      <button class="btn primary big" type="submit">Finish setup</button>
      <p class="muted small hint">Next: Email setup, where you add your domain's DNS records.</p>
    </form><p class="err small" id="auth-err"></p></div>
    <aside class="inst-preview" aria-label="Preview">
      <span class="muted small">Preview: what your team sees</span>
      <div class="pv-card">
        <div class="pv-brand"><span class="pv-logo" id="pv-logo"></span><b id="pv-name"></b></div>
        <b class="pv-title">Sign in to <span id="pv-name2"></span></b>
        <span class="pv-in" id="pv-email"></span><span class="pv-in">Password</span>
        <span class="pv-btn">Sign in</span>
        <span class="muted small">New here? <span class="pv-link">Create an account</span></span>
      </div>
      <p class="muted small">Emails to your team (sign-up, approvals, password resets) come from <b id="pv-name3"></b>.</p>
    </aside>`;
  const f = $('#inst');
  placePicker(f.office_location, f.office_location_tz, (p) => { $('#i-tz').innerHTML = `Time zone: <b>${esc(p.tz)}</b> · ${esc(zoneNow(p.tz))}. Your sending hours use it.`; });
  let logo = '';
  const name = () => f.brand_name.value.trim() || (f.company.value.trim() ? `${f.company.value.trim()} CRM` : 'Kokal CRM');
  const domain = () => f.domain.value.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/.*/, '');
  const paint = () => {
    const n = name();
    ['#pv-name', '#pv-name2', '#pv-name3'].forEach((id) => { $(id).textContent = n; });
    $('#pv-logo').innerHTML = logo ? `<img src="${esc(logo)}" alt="">` : esc(n[0].toUpperCase());
    $('#pv-email').textContent = `you@${domain() || 'yourcompany.com'}`;
    $('#i-dom').innerHTML = domain() ? `Only people with an <b>@${esc(domain())}</b> email can sign up, and you approve each one.`
      : 'Only people with an email on this domain can sign up, and you approve each one.';
    $$('.sw[data-c]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.c === f.color.value)));
    applyBrand({ color: f.color.value });
  };
  f.company.addEventListener('input', () => { f.brand_name.placeholder = `${f.company.value.trim() || 'Your company'} CRM`; paint(); });
  [f.brand_name, f.domain, f.color].forEach((el) => el.addEventListener('input', paint));
  $$('.sw[data-c]').forEach((b) => b.addEventListener('click', () => { f.color.value = b.dataset.c; paint(); }));
  f.logo.addEventListener('change', () => readLogo(f.logo.files[0]).then((x) => { logo = x || ''; paint(); })
    .catch((err) => { $('#auth-err').textContent = err.message; f.logo.value = ''; }));
  paint();
  f.addEventListener('submit', (e) => {
    e.preventDefault();
    const btn = f.querySelector('button[type=submit]');
    btn.disabled = true;
    (async () => {
      const b = Object.fromEntries(new FormData(f));
      b.logo = await readLogo(f.logo.files[0]);
      await api('POST', '/install', b);
      $('#auth-card').classList.remove('install');
      applyBrand(await GET('/brand'));
      history.replaceState(null, '', '#/setup');
      toast('All set. Next: Email setup.');
      ME = {};
      return boot();
    })().catch((err) => { $('#auth-err').textContent = err.message; btn.disabled = false; });
  });
}

// ------------------------------------------------------------------ auth
// Sign in, create an account (work email only), forgot / reset password. The hash says which.
const AUTH_PATHS = ['/login', '/signup', '/forgot', '/reset'];
function authScreen() {
  const { path, query } = parseHash();
  const mode = path === '/signup' ? 'signup' : path === '/forgot' ? 'forgot' : path === '/reset' ? 'reset' : 'login';
  const note = query.verified === 'active' ? ['ok', 'Email confirmed. You are the admin of your company on ' + APP + ': sign in to start.']
    : query.verified === 'pending' ? ['ok', 'Email confirmed. An admin of your company needs to approve you; you will get an email when they do.']
      : query.error ? ['err', query.error] : null;
  const head = (sub) => `<div class="brand big">${brandMark()} <span>${esc(APP)}</span></div><p class="muted small auth-sub">${sub}</p>
    ${note ? `<p class="${note[0]} small">${esc(note[1])}</p>` : ''}`;
  const forms = {
    login: `${head('Sign in to your company workspace')}
      <form class="form" data-auth="login"><input type="email" name="email" placeholder="Work email" autocomplete="username" required autofocus>
        <input type="password" name="password" placeholder="Password" autocomplete="current-password" required>
        <button class="btn primary" type="submit">Sign in</button></form>
      <p class="small auth-links"><a href="#/forgot">Forgot password?</a> · New here? <a href="#/signup">Create an account</a></p>`,
    signup: `${head('Use your company email: your domain is your company workspace')}
      <form class="form" data-auth="signup"><input name="name" placeholder="Your name" autocomplete="name" required autofocus>
        <input type="email" name="email" placeholder="you@yourcompany.com" autocomplete="email" required>
        <input name="company" placeholder="Company name (if you're the first from your company)" autocomplete="organization">
        <input type="password" name="password" placeholder="Password (8+ characters)" autocomplete="new-password" minlength="8" required>
        <button class="btn primary" type="submit">Create account</button></form>
      <p class="small muted">The first person from a company becomes its admin. Colleagues who sign up later wait for an admin to approve them.</p>
      <p class="small auth-links">Have an account? <a href="#/login">Sign in</a></p>`,
    forgot: `${head('We will email you a link to choose a new password')}
      <form class="form" data-auth="forgot"><input type="email" name="email" placeholder="Work email" required autofocus>
        <button class="btn primary" type="submit">Send reset link</button></form>
      <p class="small auth-links"><a href="#/login">Back to sign in</a></p>`,
    reset: `${head('Choose a new password')}
      <form class="form" data-auth="reset"><input type="password" name="password" placeholder="New password (8+ characters)" autocomplete="new-password" minlength="8" required autofocus>
        <button class="btn primary" type="submit">Save password</button></form>`,
  };
  $('#auth-card').innerHTML = `${forms[mode]}<p class="err small" id="auth-err"></p>`;
  const done = (title, html) => { $('#auth-card').innerHTML = `${head(title)}${html}<p class="small auth-links"><a href="#/login">Back to sign in</a></p>`; };
  $('#auth-card form').addEventListener('submit', (e) => {
    e.preventDefault();
    const b = Object.fromEntries(new FormData(e.target));
    const btn = e.target.querySelector('button');
    btn.disabled = true;
    (async () => {
      if (mode === 'login') {
        await api('POST', '/auth/login', b);
        ME = {};
        location.hash = '#/';
        return boot();
      }
      if (mode === 'signup') {
        const r = await api('POST', '/auth/signup', b);
        const ws = r.workspace;
        return done('Check your email', `<p>We sent a link to <b>${esc(r.user.email)}</b>. Open it to confirm your address${ws?.created ? `. You'll be the admin of <b>${esc(ws.domain)}</b> on ${APP}.` : ws ? `, then an admin of ${esc(ws.domain)} approves you.` : '.'}</p>
          ${r.email_sent === false ? '<p class="err small">The email could not be sent right now. Ask whoever runs your ' + APP + ' to check its mail server.</p>' : ''}`);
      }
      if (mode === 'forgot') {
        await api('POST', '/auth/forgot', b);
        return done('Check your email', `<p>If there is an account for <b>${esc(b.email)}</b>, a reset link is on its way. It works for 2 hours.</p>`);
      }
      const r = await api('POST', '/auth/reset', { token: query.token, password: b.password });
      if (r.status === 'active') { ME = {}; location.hash = '#/'; return boot(); }
      location.hash = `#/login?verified=${r.status}`;
      return undefined;
    })().catch((err) => { $('#auth-err').textContent = err.message; btn.disabled = false; });
  });
}
function showLogin() {
  $('#shell').classList.add('hidden');
  $('#login').classList.remove('hidden');
  if (!AUTH_PATHS.includes(parseHash().path)) history.replaceState(null, '', '#/login');
  authScreen();
}
$('#logout').addEventListener('click', async () => { await api('POST', '/auth/logout'); ME = {}; showLogin(); });

let ME = {};
async function boot() {
  try { applyBrand(await GET('/brand')); } catch { /* keep the default look */ }
  ME = await GET('/me');
  if (ME.install_required) return installScreen();
  if (!ME.authenticated) return showLogin();
  $('#login').classList.add('hidden');
  $('#shell').classList.remove('hidden');
  if (AUTH_PATHS.includes(parseHash().path)) history.replaceState(null, '', '#/');
  $$('[data-admin]').forEach((el) => el.classList.toggle('hidden', !ME.is_admin));
  $$('[data-admin-email]').forEach((el) => el.classList.toggle('hidden', !!ME.auth_required && !ME.is_admin));
  $$('[data-platform]').forEach((el) => el.classList.toggle('hidden', !ME.platform_admin));
  $('#logout').classList.toggle('hidden', !ME.auth_required);
  const su = $('#side-user');
  su.classList.toggle('hidden', !ME.user);
  if (ME.user) su.innerHTML = `<b>${esc(ME.user.name)}</b><span>${esc(ME.user.email)}</span><span>${esc(ME.workspace.name)} · ${ME.is_admin ? 'admin' : 'member'}</span>`;
  return route();
}

// ------------------------------------------------------------------ users (company admins)
const USER_STATUS = { active: ['b-replied', 'Active'], pending: ['b-out_of_office', 'Waiting for approval'], unverified: ['', 'Email not confirmed'], disabled: ['b-bounced', 'Turned off'] };
async function renderUsers() {
  const users = await GET('/users');
  const pending = users.filter((u) => u.status === 'pending');
  const btn = (u, action, label, cls = '') => `<button class="btn sm ${cls}" data-action="user-act" data-id="${u.id}" data-act="${action}">${label}</button>`;
  view.innerHTML = `<div class="head"><h1>Users</h1><span class="muted">people at ${esc(ME.workspace.domain)} who can use ${APP}</span></div>
    <div class="notice">Anyone with an <b>@${esc(ME.workspace.domain)}</b> email can ask to join at <code>${esc(ME.public_url)}/#/signup</code>. They confirm their email, then wait here until an admin approves them.</div>
    ${pending.length ? `<div class="card"><h2>Waiting for approval (${pending.length})</h2>
      ${pending.map((u) => `<div class="needs-row"><div><b>${esc(u.name)}</b> <span class="muted">${esc(u.email)}</span><div class="sub">asked ${fmtDate(u.verified_at || u.created_at)}</div></div>
        <div class="btn-row">${btn(u, 'approve', 'Approve', 'primary')}${btn(u, 'decline', 'Decline', 'danger')}</div></div>`).join('')}</div>` : ''}
    <div class="card"><div class="table-wrap"><table><thead><tr><th>Person</th><th>Role</th><th>Status</th><th>Last sign-in</th><th></th></tr></thead><tbody>
      ${users.map((u) => {
    const me = u.id === ME.user.id;
    const [cls, label] = USER_STATUS[u.status] || ['', u.status];
    return `<tr><td><b>${esc(u.name)}</b>${me ? ' <span class="muted small">(you)</span>' : ''}<div class="sub">${esc(u.email)}</div></td>
        <td>${u.role === 'admin' ? '<span class="badge b-lead">Admin</span>' : 'Member'}</td>
        <td><span class="badge ${cls}">${label}</span></td>
        <td class="small">${u.last_login_at ? fmtDate(u.last_login_at) : '<span class="muted">never</span>'}</td>
        <td class="nowrap" style="text-align:right">${me ? '' : [
          u.status === 'active' && u.role === 'member' ? btn(u, 'make_admin', 'Make admin') : '',
          u.status === 'active' && u.role === 'admin' ? btn(u, 'make_member', 'Make member') : '',
          u.status === 'active' ? btn(u, 'disable', 'Turn off', 'danger') : '',
          u.status === 'disabled' ? btn(u, 'enable', 'Turn on') : '',
          u.status === 'unverified' ? btn(u, 'decline', 'Remove', 'danger') : '',
        ].join(' ')}</td></tr>`;
  }).join('')}</tbody></table></div>
      <p class="small muted">Admins approve people, manage users and can change Email setup. Turning someone off signs them out at once.</p></div>`;
}
actions['user-act'] = (el) => run(async () => {
  const act = el.dataset.act;
  if ((act === 'decline' || act === 'disable') && !confirm(act === 'decline' ? 'Remove this request?' : 'Turn off this account? They are signed out at once.')) return;
  await api('POST', `/users/${el.dataset.id}/${act}`);
  toast({ approve: 'Approved: they can sign in now', decline: 'Removed', disable: 'Turned off', enable: 'Turned on', make_admin: 'Now an admin', make_member: 'Now a member' }[act]);
  route();
});

// ------------------------------------------------------------------ all companies (platform admins)
async function renderPlatform() {
  const r = await GET('/platform/workspaces');
  view.innerHTML = `<div class="head"><h1>All companies</h1><span class="muted">everyone using this ${APP}</span></div>
    <div class="card"><h2>Shared mail server</h2>
      ${r.mail_host ? `<p>Every company sends from <b>${esc(r.server_ip || 'this server')}</b> as <b>${esc(r.mail_host)}</b>, and their reply domains point their MX at it. One company's spam hurts everyone's delivery: suspend a company if its bounces climb.</p>`
    : '<p class="err">Set <code>MAIL_HOST</code> and <code>SERVER_IP</code> in the server\'s <code>.env</code> so every company shares one mail server name with reverse DNS.</p>'}
      <p class="small muted">Reply inbox ${r.inbound ? 'is listening on port 25' : 'is off (start ' + APP + ' with the deploy kit)'}.</p></div>
    <div class="card"><div class="table-wrap"><table><thead><tr><th>Company</th><th>People</th><th>Contacts</th><th>Sent (7 days)</th><th>Bounced</th><th>Status</th><th></th></tr></thead><tbody>
      ${r.workspaces.map((w) => {
    const rate = w.sent_7d ? w.bounced_7d / w.sent_7d : 0;
    return `<tr><td><b>${esc(w.name)}</b><div class="sub">${esc(w.domain)} · since ${fmtDate(w.created_at)}</div><div class="sub">${esc(w.admins.join(', ') || 'no admin yet')}</div></td>
        <td>${w.users}${w.pending ? ` <span class="badge b-out_of_office">${w.pending} waiting</span>` : ''}</td>
        <td>${w.contacts ?? '–'}</td><td>${w.sent_7d ?? '–'}</td>
        <td class="${rate > 0.05 ? 'err' : ''}">${w.sent_7d ? pct(rate) : '–'}</td>
        <td>${w.status === 'active' ? '<span class="badge b-replied">Active</span>' : `<span class="badge b-bounced">Suspended</span><div class="sub">${esc(w.status_reason || '')}</div>`}</td>
        <td style="text-align:right">${w.domain === ME.workspace.domain ? '' : w.status === 'active'
      ? `<button class="btn sm danger" data-action="ws-status" data-id="${w.id}" data-status="suspended">Suspend</button>`
      : `<button class="btn sm" data-action="ws-status" data-id="${w.id}" data-status="active">Reactivate</button>`}</td></tr>`;
  }).join('')}</tbody></table></div>
      <p class="small muted">A suspended company can't sign in and nothing is sent for it; its data is kept.</p></div>`;
}
actions['ws-status'] = (el) => run(async () => {
  let reason = '';
  if (el.dataset.status === 'suspended') { reason = prompt('Why? (shown on the companies list)'); if (reason === null) return; }
  await api('POST', `/platform/workspaces/${el.dataset.id}/${el.dataset.status}`, { reason });
  toast(el.dataset.status === 'suspended' ? 'Suspended' : 'Reactivated');
  route();
});

// ------------------------------------------------------------------ router
const routes = [
  [/^\/?$/, 'dashboard', renderDashboard],
  [/^\/contacts$/, 'contacts', renderContacts],
  [/^\/contact\/(\d+)$/, 'contacts', renderContact],
  [/^\/duplicates$/, 'contacts', renderDuplicates],
  [/^\/day\/(\d{4}-\d{2}-\d{2})$/, 'dashboard', renderDay],
  [/^\/companies$/, 'companies', renderCompanies],
  [/^\/company\/(\d+)$/, 'companies', renderCompany],
  [/^\/lists$/, 'lists', renderLists],
  [/^\/import$/, 'import', renderImport],
  [/^\/scout$/, 'scout', renderScout],
  [/^\/assistant$/, 'assistant', renderAssistant],
  [/^\/templates$/, 'templates', renderTemplates],
  [/^\/templates\/(new|\d+)$/, 'templates', renderTemplateEditor],
  [/^\/campaigns$/, 'campaigns', renderCampaigns],
  [/^\/campaign\/(\d+)$/, 'campaigns', renderCampaign],
  [/^\/inbox$/, 'inbox', renderInbox],
  [/^\/settings$/, 'settings', renderSettings],
  [/^\/users$/, 'users', renderUsers],
  [/^\/platform$/, 'platform', renderPlatform],
  [/^\/domains$/, 'setup', renderSetup], // the old Domains page: everything is in Email setup now
  [/^\/team$/, 'team', renderTeam],
  [/^\/setup$/, 'setup', renderSetup],
];
const NAV_TITLES = { users: 'Users', platform: 'All companies', dashboard: 'Dashboard', contacts: 'Contacts', companies: 'Companies', lists: 'Lists', import: 'Import', scout: 'Prospect scout', assistant: 'Assistant', templates: 'Templates',
  campaigns: 'Campaigns', inbox: 'Inbox', settings: 'Settings', domains: 'Domains', team: 'Team', setup: 'Email setup' };
actions['open-side'] = () => $('#shell').classList.add('nav-open');
actions['close-side'] = () => $('#shell').classList.remove('nav-open');
$('#gsearch').addEventListener('submit', (e) => {
  e.preventDefault();
  const q = $('#gsearch-q').value.trim();
  go(`#/contacts${q ? `?q=${encodeURIComponent(q)}` : ''}`);
  $('#gsearch-q').blur();
});
document.addEventListener('keydown', (e) => {
  if (e.key === '/' && !e.target.closest('input,textarea,select,[contenteditable]')) { e.preventDefault(); $('#gsearch-q').focus(); }
});

// Phones show tables as stacked cards: give every cell its column name and mark the lead, checkbox and action cells.
function labelTables(root) {
  for (const table of root.querySelectorAll('.table-wrap table')) {
    const heads = [...table.querySelectorAll('thead th')].map((th) => th.textContent.trim());
    for (const tr of table.querySelectorAll('tbody tr')) {
      if (tr.dataset.labelled) continue;
      tr.dataset.labelled = '1';
      const cells = [...tr.children];
      const lead = cells.find((td) => td.querySelector('.who')) || cells.find((td) => !td.querySelector('input[type=checkbox]') && td.querySelector('b'));
      cells.forEach((td, i) => {
        if (heads[i]) td.dataset.l = heads[i];
        if (td.querySelector('input[type=checkbox]') && td.children.length === 1) td.classList.add('sel-cell');
        else if (!heads[i] && td.querySelector('button, .btn')) td.classList.add('act');
      });
      (lead || cells.find((td) => !td.classList.contains('sel-cell')))?.classList.add('lead');
    }
  }
}
new MutationObserver(() => labelTables(view)).observe(view, { childList: true, subtree: true });
function parseHash() {
  const h = location.hash.replace(/^#/, '') || '/';
  const [p, qs] = h.split('?');
  return { path: p, query: Object.fromEntries(new URLSearchParams(qs || '')) };
}
async function route(opts = {}) {
  const soft = opts?.soft === true;
  const { path, query } = parseHash();
  if (ME.install_required) return installScreen();
  if (AUTH_PATHS.includes(path) || !$('#login').classList.contains('hidden')) {
    if (!(ME.authenticated && ME.auth_required)) return showLogin();
    location.hash = '#/';
    return undefined;
  }
  for (const [re, nav, fn] of routes) {
    const m = path.match(re);
    if (m) {
      $$('[data-nav]').forEach((a) => a.classList.toggle('active', a.dataset.nav === nav));
      document.title = `${NAV_TITLES[nav] || '' + APP + ''} · ${APP}`;
      if (soft) return liveRender(() => fn(...m.slice(1), query));
      $('#shell').classList.remove('nav-open');
      if (!$('#modal').classList.contains('hidden')) closeModal();
      window.scrollTo(0, 0);
      LIVE.dirty = false;
      const lv = GET('/live').then((r) => r.v, () => null);   // taken before the page's data, so nothing is missed
      view.innerHTML = '<div class="empty">Loading…</div>';
      try { await fn(...m.slice(1), query); } catch (e) { view.innerHTML = `<div class="card err">${esc(e.message)}</div>`; }
      LIVE.v = (await lv) ?? LIVE.v;
      refreshNeeds();
      return;
    }
  }
  view.innerHTML = '<div class="empty">Not found</div>';
}
window.addEventListener('hashchange', route);
/** The "needs reply" count on the Inbox nav items. */
async function refreshNeeds() {
  try {
    const { needs_reply: n } = await GET('/inbound/counts');
    $$('[data-needs]').forEach((el) => { el.textContent = n > 99 ? '99+' : String(n); el.classList.toggle('hidden', !n); });
  } catch { /* not signed in yet */ }
}
setInterval(refreshNeeds, 60000);

// ---------------------------------------------------------------- live pages
// Pages update in place when their data changes: no reload, no "Loading…", the scroll stays where it is.
// The server's /live number moves whenever a contact, email, reply or campaign changes; the open page is then
// drawn again quietly. Never while you type, pick rows, select text or have a window open.
const LIVE_PAGES = new Set(['dashboard', 'contacts', 'companies', 'lists', 'scout', 'campaigns', 'inbox', 'team']);
const LIVE = { v: null, app: null, dirty: false, soft: false, pane: null, busy: false };
const livePage = () => { const { path } = parseHash(); const r = routes.find(([re]) => re.test(path)); return r && LIVE_PAGES.has(r[1]) ? r[1] : null; };
function userBusy() {
  if (!$('#modal').classList.contains('hidden') || LIVE.dirty) return true;
  const a = document.activeElement;
  if (a && view.contains(a) && a.matches('input, textarea, select, [contenteditable]')) return true;
  const sel = getSelection();
  if (sel && !sel.isCollapsed && view.contains(sel.anchorNode)) return true;
  return $$('input[type=checkbox]:checked', view).some((x) => !x.closest('form'));   // rows picked for an action
}
// Typing in a form on the page holds live updates until you save it or leave the page.
view.addEventListener('input', (e) => { if (e.target.closest('form') || e.target.matches('textarea')) LIVE.dirty = true; });
view.addEventListener('change', (e) => { if (e.target.closest('form')) LIVE.dirty = true; });
view.addEventListener('submit', () => { LIVE.dirty = false; });
async function liveRender(draw) {
  const scrolls = $$('.table-wrap, .inbox-list', view).map((el) => [el.scrollLeft, el.scrollTop]);
  const y = window.scrollY;
  LIVE.pane = $('#pane');
  view.style.minHeight = `${view.offsetHeight}px`;   // no jump while the new copy is drawn
  LIVE.soft = true;
  try { await draw(); } catch { /* keep what is on screen */ } finally { LIVE.soft = false; LIVE.pane = null; }
  $$('.table-wrap, .inbox-list', view).forEach((el, i) => { if (scrolls[i]) [el.scrollLeft, el.scrollTop] = scrolls[i]; });
  window.scrollTo(0, y);
  view.style.minHeight = '';
  refreshNeeds();
}
async function liveTick() {
  if (document.hidden || LIVE.busy || !$('#login').classList.contains('hidden') || ME.install_required) return;
  LIVE.busy = true;
  try {
    const { v, app } = await GET('/live');
    if (LIVE.v === null) LIVE.v = v;
    // The CRM was updated: load the new screens once nobody is typing or has a window open.
    LIVE.app ??= app;
    if (app && app !== LIVE.app && !userBusy()) { location.reload(); return; }
    if (v !== LIVE.v && livePage() && !userBusy()) { LIVE.v = v; await route({ soft: true }); }
  } catch { /* offline for a moment, or signed out */ } finally { LIVE.busy = false; }
}
setInterval(liveTick, 5000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) liveTick(); });
const go = (h) => { location.hash = h; };
const setQuery = (q) => {
  const { path } = parseHash();
  const s = new URLSearchParams(Object.entries(q).filter(([, v]) => v !== '' && v != null)).toString();
  history.replaceState(null, '', `#${path}${s ? `?${s}` : ''}`);
};

// ------------------------------------------------------------------ cached lookups
let cache = {};
async function templates(force) { if (force || !cache.templates) cache.templates = await GET('/templates'); return cache.templates; }
async function accounts(force) { if (force || !cache.accounts) cache.accounts = await GET('/accounts'); return cache.accounts; }
async function lists(force) { if (force || !cache.lists) cache.lists = await GET('/lists'); return cache.lists; }

// ------------------------------------------------------------------ sending hours
const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const BROWSER_TZ = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
const ALL_TZ = (() => { try { return Intl.supportedValuesOf('timeZone'); } catch { return [BROWSER_TZ]; } })();
const zoneName = (tz) => String(tz || '').split('/').pop().replace(/_/g, ' ');
const clockIn = (tz, d = new Date()) => { try { return d.toLocaleTimeString(undefined, { timeZone: tz, hour: 'numeric', minute: '2-digit' }); } catch { return ''; } };
/** "Monday to Friday, 09:00–17:00, Kolkata time (your office)" */
function shiftText(sh) {
  const days = sh.days.length === 7 ? 'Every day' : sh.days.length === 1 ? DAY_NAMES[sh.days[0]] : `${DAY_NAMES[sh.days[0]]} to ${DAY_NAMES[sh.days.at(-1)]}`;
  const hours = sh.start === sh.end ? 'at any hour' : `${sh.start}–${sh.end}`;
  return `${days}, ${hours}, ${sh.byRecipient ? 'in each company\'s own time zone' : `${zoneName(sh.tz)} time (your office)`}`;
}

// ------------------------------------------------------------------ real places and time zones
/** Minutes ahead of UTC in a zone right now (daylight saving included). */
function utcOffset(tz, d = new Date()) {
  try {
    const v = new Intl.DateTimeFormat('en-US', { timeZone: tz, timeZoneName: 'longOffset' }).formatToParts(d).find((x) => x.type === 'timeZoneName').value;
    const m = v.match(/([+-])(\d{1,2}):?(\d{2})?/);
    return m ? (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3] || 0)) : 0;
  } catch { return 0; }
}
const offsetText = (min) => `UTC${min < 0 ? '−' : '+'}${String(Math.floor(Math.abs(min) / 60)).padStart(2, '0')}:${String(Math.abs(min) % 60).padStart(2, '0')}`;
/** "Clocks change for daylight saving" when a zone's offset differs between January and July. */
const hasDst = (tz) => { const y = new Date().getUTCFullYear(); return utcOffset(tz, new Date(Date.UTC(y, 0, 15))) !== utcOffset(tz, new Date(Date.UTC(y, 6, 15))); };
let ZONES_P;
const zones = () => (ZONES_P ||= GET('/zones').catch(() => ALL_TZ.map((tz) => ({ tz, country: '' }))));
const zoneLabel = (z) => `(${offsetText(utcOffset(z.tz))}) ${zoneName(z.tz)}${z.country ? ` · ${z.country}` : ''}`;
/** Fill a <select> with every time zone, by offset; first option `auto` (value ""), if given. */
async function fillZoneSelect(sel, value, auto) {
  const list = (await zones()).map((z) => ({ ...z, off: utcOffset(z.tz) })).sort((a, b) => a.off - b.off || zoneName(a.tz).localeCompare(zoneName(b.tz)));
  if (value && !list.some((z) => z.tz === value)) list.unshift({ tz: value, country: '', off: utcOffset(value) });
  sel.innerHTML = (auto ? `<option value="">${esc(auto)}</option>` : '') + list.map((z) => `<option value="${esc(z.tz)}" ${z.tz === value ? 'selected' : ''}>${esc(zoneLabel(z))}</option>`).join('');
}
/** "3:45 AM Tuesday · UTC+05:30" */
const zoneNow = (tz) => { try { return `${new Date().toLocaleString(undefined, { timeZone: tz, weekday: 'long', hour: 'numeric', minute: '2-digit' })} · ${offsetText(utcOffset(tz))}`; } catch { return ''; } };

/**
 * A city search box: type "mumb" or "portland, maine" and pick from real places. Picking fills the
 * input with "Mumbai, Maharashtra, India" and `tzInput` (if given) with its time zone; typing clears it.
 */
function placePicker(input, tzInput, onPick = () => {}) {
  input.setAttribute('autocomplete', 'off');
  input.setAttribute('role', 'combobox');
  input.setAttribute('aria-autocomplete', 'list');
  const list = document.createElement('div');
  list.className = 'place-list hidden';
  list.setAttribute('role', 'listbox');
  input.insertAdjacentElement('afterend', list);
  let items = [], at = -1, timer, seq = 0;
  const close = () => { list.classList.add('hidden'); at = -1; };
  const draw = () => {
    list.innerHTML = items.map((p, i) => `<div class="place${i === at ? ' on' : ''}" role="option" data-i="${i}"><span><b>${esc(p.name)}</b>${p.region && p.region !== p.name ? `, ${esc(p.region)}` : ''}, ${esc(p.country)}</span>
      <span class="muted small">${esc(clockIn(p.tz))} · ${esc(offsetText(utcOffset(p.tz)))}</span></div>`).join('');
    list.classList.toggle('hidden', !items.length);
  };
  const pick = (p) => { input.value = p.label; if (tzInput) tzInput.value = p.tz; close(); onPick(p); input.dispatchEvent(new Event('change', { bubbles: true })); };
  input.addEventListener('input', () => {
    if (tzInput) tzInput.value = '';
    clearTimeout(timer);
    const q = input.value.trim();
    if (q.length < 2) { items = []; return close(); }
    const mine = ++seq;
    timer = setTimeout(() => GET(`/places?q=${encodeURIComponent(q)}`).then((r) => { if (mine === seq) { items = r; at = -1; draw(); } }).catch(() => {}), 120);
  });
  input.addEventListener('keydown', (e) => {
    if (list.classList.contains('hidden')) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); at = (at + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length; draw(); }
    else if (e.key === 'Enter' && at >= 0) { e.preventDefault(); pick(items[at]); }
    else if (e.key === 'Escape') close();
  });
  list.addEventListener('mousedown', (e) => { const el = e.target.closest('.place'); if (el) { e.preventDefault(); pick(items[Number(el.dataset.i)]); } });
  input.addEventListener('blur', () => setTimeout(close, 150));
}

// ------------------------------------------------------------------ send modal (one click send)
/**
 * target: { contact_ids: [...] } or { filter: {...} }, count: number of recipients, label: description.
 */
async function openSendModal(target, count, label) {
  const [tpls, all] = await Promise.all([templates(true), accounts(true)]);
  const accs = all.filter((a) => a.outreach);
  if (!accs.length) { toast('Set up your sending subdomains first', true); return go('#/setup'); }
  if (!tpls.length) { toast('Create an email template first', true); return go('#/templates/new'); }
  const lastTpl = localStorage.getItem('kokal_tpl');
  modal(`
    <h2>Send email to ${count.toLocaleString()} ${count === 1 ? 'contact' : 'contacts'}</h2>
    <p class="muted small">${esc(label || '')}</p>
    <div class="form">
      <div class="row">
        <label>Template<select name="template_id">${tpls.map((t) => `<option value="${t.id}" ${String(t.id) === lastTpl ? 'selected' : ''}>${esc(t.name)}</option>`).join('')}</select></label>
        <label>Send from<select name="account_id">${accs.length > 1 ? `<option value="rotate">All ${accs.length} sending subdomains, spread evenly (recommended)</option>` : ''}${accs.map((a) => `<option value="${a.id}">Only ${esc(a.from_email)}${a.paused ? ' (paused)' : ''}</option>`).join('')}</select></label>
      </div>
      <label>Campaign name (optional)<input name="campaign_name" placeholder="e.g. Q1 outreach — logistics"></label>
      <label class="check"><input type="checkbox" name="any_time"> Send now, outside sending hours too <span class="muted small">(still at a safe pace, within each subdomain's daily warm-up limit)</span></label>
      <label class="check"><input type="checkbox" name="schedule"> Schedule for later</label>
      <label class="hidden" id="sched-at">Send at<input type="datetime-local" name="scheduled_at"></label>
      <div><h3>Preview</h3><div class="preview" id="send-preview">…</div></div>
      <p class="small" id="send-est"></p>
      <p class="plan-note small" id="send-hours"></p>
      <p class="muted small">Contacts who bounced, unsubscribed or already received this template are skipped automatically.
      Emails go out gradually, at human-like gaps, within each subdomain's warm-up limit.</p>
    </div>
    <div class="modal-actions">
      <button class="btn" data-action="close-modal">Cancel</button>
      <button class="btn primary" id="send-go">Send to ${count.toLocaleString()}</button>
    </div>`, (box) => {
    const sel = $('[name=template_id]', box);
    const firstId = target.contact_ids?.[0];
    const preview = () => run(async () => {
      const p = await api('POST', '/templates/preview', { template_id: sel.value, contact_id: firstId, account_id: $('[name=account_id]', box).value });
      $('#send-preview').innerHTML = `<div class="subj">${esc(p.subject)}</div><div class="small muted">To: ${esc(p.to || '')}</div><iframe sandbox style="width:100%;border:0;height:260px" srcdoc="${esc(p.html)}"></iframe>`;
    });
    sel.addEventListener('change', preview);
    const est = () => run(async () => {
      const r = await GET(`/send/estimate?count=${count}&account_id=${$('[name=account_id]', box).value}`);
      $('#send-est').innerHTML = r.estimate ? `Estimated to finish <b>${new Date(r.estimate.finish).toLocaleString([], { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</b> (about ${r.estimate.days} day${r.estimate.days > 1 ? 's' : ''}) using ${r.accounts} mailbox${r.accounts > 1 ? 'es' : ''}.` : '';
    });
    est();
    GET('/shift').then((sh) => { $('#send-hours').innerHTML = `Sending hours: <b>${esc(shiftText(sh))}</b>. ${sh.byRecipient ? 'Anyone outside them now gets the email when their office opens.' : 'Emails queued outside them go out when they open.'} <a href="#/settings" data-action="to-hours">Change</a>`; }).catch(() => {});
    $('[name=account_id]', box).addEventListener('change', () => { preview(); est(); });
    $('[name=schedule]', box).addEventListener('change', (e) => $('#sched-at').classList.toggle('hidden', !e.target.checked));
    preview();
    $('#send-go').addEventListener('click', () => run(async () => {
      $('#send-go').disabled = true;
      localStorage.setItem('kokal_tpl', sel.value);
      const sched = $('[name=schedule]', box).checked && $('[name=scheduled_at]', box).value;
      const r = await api('POST', '/send', {
        ...target, template_id: Number(sel.value), account_id: $('[name=account_id]', box).value === 'rotate' ? 'rotate' : Number($('[name=account_id]', box).value),
        campaign_name: $('[name=campaign_name]', box).value || undefined, scheduled_at: sched ? new Date(sched).toISOString() : undefined,
        any_time: $('[name=any_time]', box).checked || undefined,
      });
      closeModal();
      const managedSkips = r.skipped.filter((x) => /^active account/.test(x.reason)).length;
      toast(`Queued ${r.queued} email${r.queued === 1 ? '' : 's'}${r.later ? ` · ${r.later} wait for sending hours` : ''}${r.skipped.length ? ` · skipped ${r.skipped.length}` : ''}${managedSkips ? ` (${managedSkips} at active accounts, handled in Outlook)` : ''}`);
      if (r.campaign_id && r.queued) go(`#/campaign/${r.campaign_id}`);
    }).finally(() => { const b = $('#send-go'); if (b) b.disabled = false; }));
  });
}

// ------------------------------------------------------------------ dashboard
/** The Rebalance queue button (Dashboard and Email setup): spreads queued emails over every sending subdomain. */
function onRebalance(after) {
  $('#rebalance')?.addEventListener('click', (e) => run(async () => {
    if (!confirm('Spread the queued emails over all sending subdomains? New subdomains get their share, in proportion to what each may send a day. Everyone at one company stays with one sender.')) return;
    e.target.disabled = true; e.target.textContent = 'Rebalancing…';
    const r = await api('POST', '/setup/rebalance');
    toast(r.moved ? `${r.moved.toLocaleString()} queued emails moved. Every subdomain now has its share.` : 'The queue was already balanced.');
    after();
  }));
}

async function renderDashboard() {
  const s = await GET('/stats');
  const noAccounts = !s.accounts.length;
  const w = s.week || { this: {}, last: {} };
  const hour = new Date().getHours();
  const hello = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
  const first = (ME.user?.name || '').split(' ')[0];
  const sendingNow = (s.campaigns || []).filter((c) => c.queued > 0).length;
  const senders = s.senders || [];
  const warming = senders.filter((x) => x.warming);
  const fullIn = Math.max(0, ...senders.map((x) => x.full_speed_in || 0));
  const fullDate = fullIn ? new Date(Date.now() + fullIn * 864e5).toLocaleDateString(undefined, { day: 'numeric', month: 'long' }) : '';
  const sub = [new Date().toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' }),
    sendingNow ? `${sendingNow} ${sendingNow === 1 ? 'campaign' : 'campaigns'} sending` : '',
    warming.length ? `warming up until ${fullDate}` : ''].filter(Boolean).join(' · ');
  const pts = (a, b) => { const d = Math.round(((a || 0) - (b || 0)) * 1000) / 10; return `${d > 0 ? '+' : ''}${d} ${Math.abs(d) === 1 ? 'point' : 'points'}`; };
  const kpi = (label, value, delta, good) => `<div class="kpi"><span class="l">${label}</span><span class="v">${value}</span><span class="d ${good === null ? '' : good ? 'up' : 'down'}">${delta}</span></div>`;
  const hasLast = w.last.sent > 0;
  const ofSent = (n) => `${(n || 0).toLocaleString()} of ${(w.this.sent || 0).toLocaleString()} ${w.this.sent === 1 ? 'email' : 'emails'}`;
  const sentDiff = (w.this.sent || 0) - (w.last.sent || 0);
  const totalToday = senders.reduce((a, x) => a + x.allowance, 0);
  const queued = senders.reduce((a, x) => a + x.queued, 0);
  const initials = (n) => String(n || '?').split(/[\s@.]+/).filter(Boolean).slice(0, 2).map((x) => x[0].toUpperCase()).join('');
  const replyBadge = (i) => i.needs_response && !i.handled_at ? '<span class="badge b-failed">Needs reply</span>'
    : i.classification === 'reply' && i.sentiment === 'positive' ? '<span class="badge b-interested">Interested</span>' : badge(i.classification);
  const time = (d) => { if (!d) return ''; const t = new Date(String(d).includes('T') ? d : `${String(d).replace(' ', 'T')}Z`);
    return t.toDateString() === new Date().toDateString() ? t.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }) : t.toLocaleDateString(undefined, { day: 'numeric', month: 'short' }); };
  const rate = (n, d) => (d ? pct(n / d) : '–');
  view.innerHTML = `
    <div class="head dash-head"><div><h1>${hello}${first ? `, ${esc(first)}` : ''}</h1><p class="muted">${esc(sub)}</p></div><div class="spacer"></div>
      <a class="btn" href="#/import">Import contacts</a>
      <button class="btn primary" data-action="send-all-new">Email all new contacts</button></div>
    ${noAccounts ? '<div class="notice">Email isn\'t set up yet. <a href="#/setup">Enter your main domain</a> and ' + APP + ' gives you every DNS setting.</div>' : ''}
    ${s.accounts.filter((a) => a.imap_error).map((a) => `<div class="notice">Inbox check failed for ${esc(a.from_email)}: ${esc(a.imap_error)}</div>`).join('')}
    <a class="needs-banner ${s.needs_reply ? '' : 'calm'}" href="#/inbox${s.needs_reply ? '?needs=1' : ''}">
      <span class="ic"><svg><use href="#i-inbox"/></svg></span>
      <span class="t"><b>${s.needs_reply ? `${s.needs_reply} ${s.needs_reply === 1 ? 'reply needs' : 'replies need'} you` : 'No replies need you right now'}</b>
      <span>${s.needs_reply ? 'People asking a question or for a call. ' : ''}${s.handled_auto ? `${s.handled_auto} auto-replies, bounces and unsubscribes were handled for you this week.` : 'Auto-replies, bounces and unsubscribes are handled for you.'}</span></span>
      <span class="go">Open Inbox</span></a>
    <div class="kpis today-kpis">
      ${todayKpis(s)}
    </div>
    <div class="kpis">
      ${kpi('Emails sent this week', (w.this.sent || 0).toLocaleString(), hasLast ? `${sentDiff >= 0 ? '+' : ''}${sentDiff.toLocaleString()} on last week` : 'none sent the week before', hasLast ? sentDiff >= 0 : null)}
      ${kpi('Opened', pct(w.this.open_rate), hasLast ? pts(w.this.open_rate, w.last.open_rate) : ofSent(w.this.opened), hasLast ? w.this.open_rate >= w.last.open_rate : null)}
      ${kpi('Replied', pct(w.this.reply_rate), hasLast ? pts(w.this.reply_rate, w.last.reply_rate) : ofSent(w.this.replied), hasLast ? w.this.reply_rate >= w.last.reply_rate : null)}
      ${kpi('Bounced', pct(w.this.bounce_rate), hasLast ? pts(w.this.bounce_rate, w.last.bounce_rate) : ofSent(w.this.bounced), hasLast ? w.this.bounce_rate <= w.last.bounce_rate : null)}
    </div>
    <div class="dash-grid">
      <section class="card">
        <div class="card-head"><h2>Sending today</h2><span class="muted small">${senders.length ? `${senders.length} ${senders.length === 1 ? 'subdomain' : 'subdomains'}, ${totalToday.toLocaleString()} a day in all` : ''}</span>${senders.length > 1 && (ME.is_admin || !ME.auth_required) ? '<button class="btn sm" id="rebalance" title="Spread the queued emails over every sending subdomain, new ones included">Rebalance queue</button>' : ''}<a href="#/setup">Email setup</a></div>
        ${senders.length ? senders.map((x) => `<div class="sender">
          <div><b>${esc(x.from_email.split('@')[1] || x.from_email)}</b><span class="muted small">${x.paused ? `paused: ${esc(x.pause_reason || 'too many bounces')}` : x.warming ? `warming up · ${x.allowance} a day today` : `${x.allowance} a day`}</span></div>
          <div class="meter ${x.paused ? 'off' : ''}"><i style="width:${Math.min(100, Math.round((x.sent_today / Math.max(1, x.allowance)) * 100))}%"></i></div>
          <span class="num">${x.sent_today} / ${x.allowance}</span></div>`).join('')
          + `<p class="muted small sender-note">${fullIn ? `Full speed (${senders.reduce((a, x) => a + x.cap, 0).toLocaleString()} a day in all) from ${fullDate}. ` : ''}${queued ? `${queued.toLocaleString()} ${queued === 1 ? 'email is' : 'emails are'} waiting in the queue.` : 'Nothing is waiting in the queue.'}</p>`
          : `<p class="muted">No sending subdomains yet. <a href="#/setup">Set up email</a> to start.</p>`}
      </section>
      <section class="card">
        <div class="card-head"><h2>Latest replies</h2><a href="#/inbox">All replies</a></div>
        ${s.recent_inbound.length ? s.recent_inbound.slice(0, 5).map((i) => `<a class="reply-row" href="#/inbox?id=${i.id}">
          <span class="av">${esc(initials(i.contact_name || i.from_name || i.from_email))}</span>
          <span class="rb"><span class="rt"><b>${esc(i.contact_name || i.from_name || i.from_email)}</b><span class="muted small">${time(i.received_at || i.created_at)}</span></span>
          <span class="rs">${esc((i.snippet || i.subject || '').slice(0, 160))}</span>${replyBadge(i)}</span></a>`).join('')
          : '<p class="muted">Replies, auto-replies and bounces will show up here.</p>'}
      </section>
    </div>
    <section class="card">
      <div class="card-head"><h2>Campaigns</h2><a href="#/campaigns">All campaigns</a></div>
      ${(s.campaigns || []).length ? `<div class="table-wrap"><table class="camp-table"><thead><tr><th>Campaign</th><th>Progress</th><th class="r">Opened</th><th class="r">Replied</th><th class="r">Bounced</th></tr></thead><tbody>
        ${s.campaigns.map((c) => `<tr><td data-l="Campaign"><b>${esc(c.name)}</b><div class="muted small">${(c.total || 0).toLocaleString()} ${c.total === 1 ? 'email' : 'emails'} · started ${fmtDate(c.created_at)}</div></td>
          <td data-l="Progress"><span class="num">${(c.sent || 0).toLocaleString()} sent</span> ${c.queued ? `<span class="muted">· ${c.queued.toLocaleString()} to go</span>` : c.sent ? '<span class="badge b-replied">Finished</span>' : ''}</td>
          <td class="r" data-l="Opened">${rate(c.opened, c.sent)}</td><td class="r" data-l="Replied">${rate(c.replied, c.sent)}</td><td class="r" data-l="Bounced">${rate(c.bounced, c.sent)}</td></tr>`).join('')}
      </tbody></table></div>` : '<p class="muted">No campaigns yet. <a href="#/import">Import contacts</a> and email them to start one.</p>'}
    </section>
    <section class="card"><div class="card-head"><h2>Last 30 days</h2><span class="muted small">Tap a day for its details</span></div>${dailyChart(s.daily, s.today_date)}</section>`;
  onRebalance(renderDashboard);
  wireChart();
}

/** The dashboard's Today tiles: each opens today's details. */
function todayKpis(s) {
  const t = s.today || {};
  const href = `#/day/${s.today_date || t.date || ''}`;
  const tile = (label, value, sub) => `<a class="kpi kpi-link" href="${href}"><span class="l">${label}</span><span class="v">${value}</span><span class="d">${sub}</span></a>`;
  const rate = (n) => (t.sent ? pct(n / t.sent) : '–');
  return tile('Sent today', (t.sent || 0).toLocaleString(), t.queued ? `${t.queued.toLocaleString()} waiting in the queue` : 'nothing waiting')
    + tile('Verified today', (t.verified || 0).toLocaleString(), t.checked ? `of ${t.checked.toLocaleString()} checked · ${(t.invalid || 0).toLocaleString()} don't exist` : 'checks run outside sending hours')
    + tile('Opened today', rate(t.opened), `${(t.opened || 0).toLocaleString()} emails`)
    + tile('Replied today', (t.replied || 0).toLocaleString(), `${(t.bounced || 0).toLocaleString()} bounced`);
}

/** Sends, opens and replies per day; every day is a link to its details. */
function dailyChart(rows, today) {
  if (!rows.length || !rows.some((r) => r.sent || r.checked)) return '<p class="muted">No sends yet.</p>';
  const days = rows;
  const max = Math.max(...days.map((r) => r.sent), 1);
  const w = 100 / days.length;
  const bar = (r, i, k, j, color) => {
    const h = (r[k] / max) * 36;
    return h ? `<rect x="${i * w + w * 0.12 + j * w * 0.26}" width="${w * 0.24}" y="${38 - h}" height="${h}" fill="${color}" rx=".3"></rect>` : '';
  };
  const label = (r) => `${r.d}: ${r.sent} sent, ${r.opened} opened, ${r.replied} replied, ${r.bounced || 0} bounced, ${r.verified || 0} verified`;
  return `<svg class="day-chart" viewBox="0 0 100 40" preserveAspectRatio="none" style="width:100%;height:170px">
    <line x1="0" x2="100" y1="38" y2="38" stroke="var(--line)" stroke-width=".3"/>
    ${days.map((r, i) => `<g class="day" data-day="${r.d}">${bar(r, i, 'sent', 0, '#a5b4fc') + bar(r, i, 'opened', 1, '#4f46e5') + bar(r, i, 'replied', 2, '#059669')}
      <rect class="hit" x="${i * w}" width="${w}" y="0" height="40" fill="transparent"><title>${label(r)}</title></rect></g>`).join('')}
  </svg><div class="legend" style="justify-content:space-between"><span>${days[0].d.slice(5)}</span><span><i style="background:#a5b4fc"></i>Sent <i style="background:#4f46e5;margin-left:10px"></i>Opened <i style="background:#059669;margin-left:10px"></i>Replied</span><span>${today ? 'today' : days[days.length - 1].d.slice(5)}</span></div>`;
}
function wireChart() {
  $$('.day-chart .day').forEach((g) => g.addEventListener('click', () => go(`#/day/${g.dataset.day}`)));
}

// ------------------------------------------------------------------ one day in detail
// Every email sent that day, grouped by campaign, subdomain, response, email type and hour. Clicking any bar or
// row filters everything else on the page to it (click again to clear), like a report in Power BI.
const DAYF = { date: null, f: {} };
const DAY_DIMS = [
  ['campaign', 'Campaign'], ['sender', 'Sent from'], ['response', 'Response'], ['type', 'Email type'],
];
async function renderDay(date) {
  if (DAYF.date !== date) { DAYF.date = date; DAYF.f = {}; }
  const d = await GET(`/day/${date}`);
  const draw = () => {
    const f = DAYF.f;
    const keep = (e, skip) => Object.entries(f).every(([k, v]) => k === skip || String(e[k]) === String(v));
    const rows = d.emails.filter((e) => keep(e));
    const sum = (list, k) => list.reduce((a, e) => a + (e[k] || 0), 0);
    const pctOf = (n, of) => (of ? pct(n / of) : '–');
    const when = new Date(`${date}T12:00:00Z`).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
    const shift = (n) => { const x = new Date(`${date}T12:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
    const c = d.checks || {};
    const checked = Object.values(c).reduce((a, n) => a + n, 0);
    // A group's bars are counted with every filter except its own, so its other values stay visible to click.
    const group = (k) => {
      const list = d.emails.filter((e) => keep(e, k));
      const m = new Map();
      for (const e of list) {
        const key = String(e[k] ?? '');
        if (!m.has(key)) m.set(key, { key, sent: 0, opened: 0, replied: 0, bounced: 0 });
        const g = m.get(key); g.sent++; g.opened += e.opened; g.replied += e.replied; g.bounced += e.bounced;
      }
      return [...m.values()].sort((a, b) => b.sent - a.sent);
    };
    const panel = (k, title) => {
      const g = group(k);
      const max = Math.max(1, ...g.map((x) => x.sent));
      return `<section class="card"><div class="card-head"><h2>${title}</h2>${f[k] != null ? `<button class="link small" data-clear="${k}">Show all</button>` : ''}</div>
        ${g.length ? `<div class="bars">${g.map((x) => `<button class="bar-row ${f[k] != null && String(f[k]) === x.key ? 'on' : ''} ${f[k] != null && String(f[k]) !== x.key ? 'dim' : ''}" data-k="${k}" data-v="${esc(x.key)}">
          <span class="bl">${esc(x.key || '—')}</span>
          <span class="bt"><i style="width:${(x.sent / max) * 100}%"></i><i class="o" style="width:${(x.opened / max) * 100}%"></i></span>
          <span class="bn">${x.sent.toLocaleString()}<small>${pctOf(x.opened, x.sent)} opened${x.replied ? ` · ${x.replied} replied` : ''}${x.bounced ? ` · ${x.bounced} bounced` : ''}</small></span></button>`).join('')}</div>`
          : '<p class="muted">Nothing for these filters.</p>'}</section>`;
    };
    const hours = (() => {
      const list = d.emails.filter((e) => keep(e, 'hour'));
      const by = Array.from({ length: 24 }, (_, h) => ({ h, sent: 0, opened: 0 }));
      for (const e of list) if (e.hour != null) { by[e.hour].sent++; by[e.hour].opened += e.opened; }
      const max = Math.max(1, ...by.map((x) => x.sent));
      return `<section class="card"><div class="card-head"><h2>By hour</h2><span class="muted small">your office's time (${esc(d.tz)})</span>${f.hour != null ? '<button class="link small" data-clear="hour">Show all</button>' : ''}</div>
        <div class="hours">${by.map((x) => `<button class="hr ${f.hour != null && Number(f.hour) === x.h ? 'on' : ''} ${f.hour != null && Number(f.hour) !== x.h ? 'dim' : ''}" data-k="hour" data-v="${x.h}" title="${x.h}:00 · ${x.sent} sent, ${x.opened} opened">
          <span class="col"><i style="height:${(x.sent / max) * 100}%"></i><i class="o" style="height:${(x.opened / max) * 100}%"></i></span><span class="hl">${x.h % 3 === 0 ? x.h : ''}</span></button>`).join('')}</div></section>`;
    })();
    const chips = Object.entries(f).map(([k, v]) => `<button class="chip-f" data-clear="${k}">${esc(k === 'hour' ? `${v}:00` : v)} ×</button>`).join('');
    const dl = `/api/responses.xlsx?${new URLSearchParams({ period: 'custom', from: date, to: date })}`;
    view.innerHTML = `<div class="head"><a href="#/"><svg><use href="#i-back"/></svg>Dashboard</a></div>
      <div class="head"><h1>${esc(when)}</h1><div class="spacer"></div>
        <a class="btn sm" href="#/day/${shift(-1)}">‹ Day before</a>${date < (d.today || '9999') ? `<a class="btn sm" href="#/day/${shift(1)}">Day after ›</a>` : ''}
        <a class="btn" href="${dl}">Download this day</a>
        <button class="btn" data-action="download-responses" data-list="checks" data-period="custom" data-from="${date}">Download checks</button></div>
      ${chips ? `<div class="toolbar chips"><span class="muted small">Filtered by</span>${chips}<button class="link small" data-clear="*">Clear all</button></div>` : '<p class="muted small">Click any bar to filter the whole page to it. Click it again to clear.</p>'}
      <div class="kpis">
        <div class="kpi"><span class="l">Sent</span><span class="v">${rows.length.toLocaleString()}</span><span class="d">${d.total > d.emails.length ? `first ${d.emails.length.toLocaleString()} of ${d.total.toLocaleString()}` : 'emails'}</span></div>
        <div class="kpi"><span class="l">Opened</span><span class="v">${pctOf(sum(rows, 'opened'), rows.length)}</span><span class="d">${sum(rows, 'opened').toLocaleString()} emails · ${sum(rows, 'clicked')} clicked</span></div>
        <div class="kpi"><span class="l">Replied</span><span class="v">${sum(rows, 'replied').toLocaleString()}</span><span class="d">${pctOf(sum(rows, 'replied'), rows.length)}</span></div>
        <div class="kpi"><span class="l">Bounced</span><span class="v">${pctOf(sum(rows, 'bounced'), rows.length)}</span><span class="d">${sum(rows, 'bounced').toLocaleString()} emails</span></div>
        <div class="kpi"><span class="l">Verified</span><span class="v">${(c.valid || 0).toLocaleString()}</span><span class="d">of ${checked.toLocaleString()} checked · ${(c.invalid || 0).toLocaleString()} don't exist · ${((c.catch_all || 0) + (c.unknown || 0)).toLocaleString()} can't confirm</span></div>
      </div>
      ${hours}
      <div class="dash-grid">${DAY_DIMS.map(([k, t]) => panel(k, t)).join('')}</div>
      <section class="card"><div class="card-head"><h2>Emails</h2><span class="muted small">${rows.length.toLocaleString()}${rows.length > 300 ? ', first 300 shown' : ''}</span></div>
        ${rows.length ? `<div class="table-wrap"><table><thead><tr><th>Contact</th><th>Company</th><th>Campaign</th><th>Response</th><th>Email type</th><th>Sent from</th><th>Hour</th></tr></thead><tbody>
        ${rows.slice(0, 300).map((e) => `<tr><td>${e.contact_id ? `<a href="#/contact/${e.contact_id}">${esc(e.name || e.email)}</a>` : esc(e.name || e.email)}<div class="sub">${esc(e.email)}</div></td>
          <td>${esc(e.company)}</td><td>${esc(e.campaign)}</td><td>${esc(e.response)}${e.detail ? `<div class="sub">${esc(e.detail)}</div>` : ''}</td><td>${esc(e.type)}</td><td>${esc(e.sender)}</td><td>${e.hour != null ? `${e.hour}:00` : ''}</td></tr>`).join('')}
        </tbody></table></div>` : '<div class="empty">No emails for these filters.</div>'}</section>`;
    view.querySelectorAll('[data-k]').forEach((b) => b.addEventListener('click', () => {
      const { k, v } = b.dataset;
      if (f[k] != null && String(f[k]) === v) delete f[k]; else f[k] = k === 'hour' ? Number(v) : v;
      const y = window.scrollY; draw(); window.scrollTo(0, y);
    }));
    view.querySelectorAll('[data-clear]').forEach((b) => b.addEventListener('click', () => {
      if (b.dataset.clear === '*') DAYF.f = {}; else delete f[b.dataset.clear];
      const y = window.scrollY; draw(); window.scrollTo(0, y);
    }));
  };
  draw();
}

// ------------------------------------------------------------------ contacts
/** Possible duplicate contacts: pick the one to keep and merge, or mark them "Not duplicates". */
async function renderDuplicates() {
  const d = await GET('/duplicates');
  view.innerHTML = `<div class="head"><a href="#/contacts"><svg><use href="#i-back"/></svg>Contacts</a></div>
    <div class="head"><h1>Duplicate contacts</h1><span class="muted">${d.total ? `${d.total.toLocaleString()} ${d.total === 1 ? 'group' : 'groups'} to look at` : ''}</span></div>
    <p class="muted small">The same person saved more than once: the same name at the same company, the same mailbox written differently, or the same LinkedIn or phone number.
      Merging keeps the one you pick and moves the others' emails, lists, history and replies to it. Their addresses are kept as other addresses, and if any of them unsubscribed or bounced, the merged contact keeps that.</p>
    ${d.groups.length ? d.groups.map((g, i) => `<div class="card dup" data-i="${i}">
      <div class="card-head"><h2>${g.why.map((w) => esc(d.why[w] || w)).join(' · ')}</h2></div>
      <div class="table-wrap"><table><thead><tr><th>Keep</th><th>Merge</th><th>Name</th><th>Email</th><th>Company</th><th>Status</th><th>Sent</th><th>Added</th></tr></thead><tbody>
      ${g.contacts.map((c) => `<tr><td><input type="radio" name="keep-${i}" value="${c.id}" ${c.id === g.keep ? 'checked' : ''} aria-label="Keep"></td>
        <td><input type="checkbox" class="dup-in" value="${c.id}" checked aria-label="Merge"></td>
        <td><a href="#/contact/${c.id}">${esc([c.first_name, c.last_name].filter(Boolean).join(' ') || c.full_name || '—')}</a><div class="sub">${esc(c.title || '')}</div></td>
        <td>${esc(c.email)} ${emailBadge(c.email_status)}</td><td>${esc(c.company || '')}</td><td>${badge(c.status)}${c.replied ? ' <span class="badge b-replied">Replied</span>' : ''}</td>
        <td>${c.sent || ''}</td><td class="nowrap">${fmtDate(c.created_at)}</td></tr>`).join('')}</tbody></table></div>
      <div class="toolbar"><button class="btn primary" data-dup="merge">Merge</button><button class="btn" data-dup="ignore">Not duplicates</button></div></div>`).join('')
    : '<div class="empty">No duplicate contacts found.</div>'}`;
  $$('.dup').forEach((card) => card.addEventListener('click', (e) => {
    const b = e.target.closest('[data-dup]');
    if (!b) return;
    const g = d.groups[Number(card.dataset.i)];
    const ids = $$('.dup-in', card).filter((x) => x.checked).map((x) => Number(x.value));
    const keep = Number($(`input[name="keep-${card.dataset.i}"]:checked`, card)?.value);
    run(async () => {
      if (b.dataset.dup === 'ignore') {
        if (ids.length < 2) return toast('Tick at least two contacts', true);
        await api('POST', '/duplicates/ignore', { ids });
        toast('Marked as not duplicates');
      } else {
        if (!ids.includes(keep)) ids.push(keep);
        if (ids.length < 2) return toast('Tick at least one contact to merge into the one kept', true);
        const k = g.contacts.find((c) => c.id === keep);
        if (!confirm(`Merge ${ids.length - 1} ${ids.length === 2 ? 'contact' : 'contacts'} into ${k.email}? This can't be undone.`)) return;
        const r = await api('POST', '/duplicates/merge', { keep, ids });
        toast(`Merged ${r.merged} into ${k.email}`);
      }
      route();
    });
  }));
}

async function renderContacts(query) {
  const q = { q: '', status: '', list_id: '', sort: 'recent', offset: 0, ...query };
  const lsts = await lists(true);
  view.innerHTML = `
    <div class="head"><h1>Contacts</h1><span class="muted" id="count"></span><div class="spacer"></div>
      <button class="btn" data-action="add-contact">Add contact</button>
      <a class="btn" href="#/import">Import CSV / Excel</a></div>
    <div class="toolbar">
      <input class="search" id="f-q" placeholder="Search name, email, title, company…" value="${esc(q.q)}">
      <select id="f-status"><option value="">All statuses</option>${CONTACT_STATUSES.map((s) => `<option value="${s}" ${q.status === s ? 'selected' : ''}>${LABEL_TEXT[s]}</option>`).join('')}</select>
      <select id="f-email"><option value="">Any email check</option>${Object.entries({ valid: 'Verified', invalid: "Doesn't exist", catch_all: "Can't confirm", unknown: "Couldn't check", unchecked: 'Not checked yet' }).map(([k, v]) => `<option value="${k}" ${q.email_status === k ? 'selected' : ''}>Email: ${v}</option>`).join('')}</select>
      <select id="f-list"><option value="">All lists</option>${lsts.map((l) => `<option value="${l.id}" ${String(q.list_id) === String(l.id) ? 'selected' : ''}>${esc(l.name)}</option>`).join('')}</select>
      <select id="f-sort">${Object.entries({ recent: 'Newest', name: 'Name', company: 'Company', status: 'Status', last_contacted: 'Last contacted' }).map(([k, v]) => `<option value="${k}" ${q.sort === k ? 'selected' : ''}>Sort: ${v}</option>`).join('')}</select>
      <div class="spacer" style="flex:1"></div>
      <span class="muted small" id="sel-count"></span>
      <button class="btn primary" id="send-btn">Send email</button>
      <button class="btn" id="verify-btn">Verify emails</button>
      <button class="btn" id="export-btn">Export</button>
      <button class="btn" data-action="download-responses" data-list="checks" data-period="today">Download checks</button>
      <a class="btn" href="#/duplicates">Duplicates</a>
      <button class="btn danger hidden" id="del-btn">Delete</button>
    </div>
    <div class="verify-line small" id="verify-line"></div>
    <div class="table-wrap" id="tbl"></div>`;
  const selected = new Set();
  let data = { items: [], total: 0 };
  const filter = () => ({ q: $('#f-q').value.trim(), status: $('#f-status').value, list_id: $('#f-list').value, email_status: $('#f-email').value });
  const showVerify = (v) => {
    const MODE = { verified: 'Only verified addresses are emailed', not_invalid: "Addresses that don't exist are skipped", off: 'Addresses are not checked before sending' };
    $('#verify-line').innerHTML = `<span class="muted">${MODE[v.mode]}.</span>
      ${v.valid ? `<span class="badge b-e-valid">${v.valid.toLocaleString()} verified</span>` : ''}
      ${v.invalid ? `<span class="badge b-e-invalid">${v.invalid.toLocaleString()} don't exist</span>` : ''}
      ${v.catch_all + v.unknown ? `<span class="badge b-e-catch_all">${(v.catch_all + v.unknown).toLocaleString()} can't be confirmed</span>` : ''}
      ${v.pending ? `<span class="badge b-e-pending">${v.pending.toLocaleString()} ${v.checks_from ? 'to check' : 'being checked'}</span>` : ''}
      ${v.pending && v.checks_from ? `<span class="muted">Checked after sending hours end, from ${fmtDate(v.checks_from)}.</span>` : ''}
      ${v.held ? `<span class="muted">${v.held.toLocaleString()} emails held back for unconfirmed addresses.</span> <button class="btn sm" id="send-held">Send them anyway</button>` : ''}`;
    $('#send-held')?.addEventListener('click', () => run(async () => {
      if (!confirm(`Send the ${v.held} held emails? Their addresses couldn't be confirmed, so some may bounce.`)) return;
      const r = await api('POST', '/verify/send-held');
      toast(`${r.released} addresses released`); showVerify(r);
    }));
  };
  GET('/verify').then(showVerify).catch(() => {});
  const updateSel = () => {
    $('#sel-count').textContent = selected.size ? `${selected.size} selected` : '';
    $('#send-btn').textContent = selected.size ? `Send to ${selected.size} selected` : `Send to all ${data.total.toLocaleString()}`;
    $('#del-btn').classList.toggle('hidden', !selected.size);
  };
  const load = () => run(async () => {
    const f = filter();
    setQuery({ ...f, sort: $('#f-sort').value, offset: q.offset || '' });
    const params = new URLSearchParams({ ...f, sort: $('#f-sort').value, limit: 50, offset: q.offset });
    data = await GET(`/contacts?${params}`);
    $('#count').textContent = `${data.total.toLocaleString()} total`;
    $('#tbl').innerHTML = data.items.length ? `<table>
      <thead><tr><th style="width:30px"><input type="checkbox" id="sel-all"></th><th>Name</th><th>Title</th><th>Company</th><th>Status</th><th>Last email</th><th>Last contacted</th></tr></thead>
      <tbody>${data.items.map((c) => `<tr class="click" data-id="${c.id}">
        <td><input type="checkbox" class="sel" value="${c.id}" ${selected.has(c.id) ? 'checked' : ''}></td>
        <td><div class="who">${avatar(name(c))}<div><b>${esc(name(c))}</b><div class="sub">${esc(c.email)} ${emailBadge(c.email_status)}</div></div></div></td>
        <td>${esc(c.title || '')}</td>
        <td>${c.company_id ? `<a href="#/company/${c.company_id}">${esc(c.company_name)}</a><div class="sub">${c.managed ? `Active account${c.manager_name ? ` · ${esc(c.manager_name)}` : ''}` : esc(c.company_domain || '')}</div>` : '<span class="muted">—</span>'}</td>
        <td>${badge(c.status)}</td><td>${badge(c.last_label)}</td>
        <td class="nowrap">${fmtDate(c.last_contacted_at)}</td></tr>`).join('')}</tbody></table>
      <div class="pager"><span class="muted small">${q.offset + 1}–${q.offset + data.items.length} of ${data.total}</span>
        <button class="btn sm" id="prev" ${q.offset ? '' : 'disabled'}>‹ Prev</button>
        <button class="btn sm" id="next" ${q.offset + data.items.length < data.total ? '' : 'disabled'}>Next ›</button></div>`
      : `<div class="empty">No contacts${filter().q || filter().status || filter().list_id ? ' match these filters' : ' yet — <a href="#/import">import a CSV or Excel file</a>'}.</div>`;
    $('#sel-all')?.addEventListener('change', (e) => { $$('.sel').forEach((cb) => { cb.checked = e.target.checked; selected[cb.checked ? 'add' : 'delete'](Number(cb.value)); }); updateSel(); });
    $$('.sel').forEach((cb) => cb.addEventListener('change', () => { selected[cb.checked ? 'add' : 'delete'](Number(cb.value)); updateSel(); }));
    $$('#tbl tr.click').forEach((tr) => tr.addEventListener('click', (e) => { if (!e.target.closest('input,a')) go(`#/contact/${tr.dataset.id}`); }));
    $('#prev')?.addEventListener('click', () => { q.offset = Math.max(0, q.offset - 50); load(); });
    $('#next')?.addEventListener('click', () => { q.offset += 50; load(); });
    updateSel();
  });
  let t;
  $('#f-q').addEventListener('input', () => { clearTimeout(t); t = setTimeout(() => { q.offset = 0; load(); }, 250); });
  ['#f-status', '#f-list', '#f-sort', '#f-email'].forEach((s) => $(s).addEventListener('change', () => { q.offset = 0; selected.clear(); load(); }));
  $('#send-btn').addEventListener('click', () => {
    if (selected.size) return openSendModal({ contact_ids: [...selected] }, selected.size, 'Selected contacts');
    if (!data.total) return toast('No contacts to send to', true);
    const f = filter();
    const desc = [f.status && `status “${LABEL_TEXT[f.status]}”`, f.list_id && `list “${lsts.find((l) => String(l.id) === f.list_id)?.name}”`, f.q && `matching “${f.q}”`].filter(Boolean).join(', ');
    openSendModal({ filter: f }, data.total, desc ? `All contacts with ${desc}` : 'Every contact in the CRM');
  });
  $('#verify-btn').addEventListener('click', () => run(async () => {
    const body = selected.size ? { contact_ids: [...selected], recheck: true } : { filter: filter() };
    const n = selected.size || data.total;
    if (!n) return toast('No contacts to check', true);
    if (!selected.size && !confirm(`Check the email addresses of all ${n.toLocaleString()} contacts shown? It runs in the background, one address at a time.`)) return;
    const r = await api('POST', '/verify', body);
    toast(`${r.added.toLocaleString()} addresses will be checked`); showVerify(r); load();
  }));
  $('#export-btn').addEventListener('click', () => { location.href = `/api/contacts.csv?${new URLSearchParams(filter())}`; });
  $('#del-btn').addEventListener('click', () => run(async () => {
    if (!confirm(`Delete ${selected.size} contacts and their email history?`)) return;
    await api('POST', '/contacts/delete', { ids: [...selected] });
    selected.clear(); toast('Deleted'); load();
  }));
  q.offset = Number(q.offset) || 0;
  load();
}

actions['add-contact'] = async () => {
  const [tpls, lsts] = await Promise.all([templates(), lists()]);
  modal(`<h2>Add contact</h2>
    <form class="form" id="add-form">
      <div class="row"><label>First name<input name="first_name"></label><label>Last name<input name="last_name"></label></div>
      <label>Email *<input name="email" type="email" required></label>
      <div class="row"><label>Title / position<input name="title"></label><label>Phone<input name="phone"></label></div>
      <div class="row"><label>Company<input name="company"></label><label>Company website<input name="company_website" placeholder="acme.com"></label></div>
      <label>LinkedIn<input name="linkedin"></label>
      <div class="row"><label>Add to list<select name="list_id"><option value="">—</option>${lsts.map((l) => `<option value="${l.id}">${esc(l.name)}</option>`).join('')}</select></label>
      <label>Email immediately with<select name="send_template_id"><option value="">Don't send yet</option>${tpls.map((t) => `<option value="${t.id}">${esc(t.name)}</option>`).join('')}</select></label></div>
      <div class="modal-actions"><button type="button" class="btn" data-action="close-modal">Cancel</button><button class="btn primary">Save</button></div>
    </form>`, (box) => {
    $('#add-form', box).addEventListener('submit', (e) => run(async () => {
      e.preventDefault();
      const body = Object.fromEntries(new FormData(e.target));
      const r = await api('POST', '/contacts', body);
      closeModal();
      toast(r.created ? `Contact saved${r.send?.queued ? ' and email queued' : ''}` : 'Existing contact updated');
      go(`#/contact/${r.id}`);
    }));
  });
};

async function renderContact(id) {
  const c = await GET(`/contacts/${id}`);
  const managedCo = !!c.company && (c.company.stage === 'active' || !!c.company.account_manager_id);
  const tl = [
    ...c.messages.map((m) => ({ at: m.sent_at || m.scheduled_at, html: `${badge(m.label)} <b>${esc(m.subject || m.template_name || '(queued)')}</b>
      <div class="small muted">${esc(LABEL_TEXT[m.kind] || m.kind)} to ${esc(m.to_email)} · ${m.status === 'queued' ? `scheduled ${fmtDate(m.scheduled_at)}` : m.status}
      ${m.open_count ? ` · opened ${m.open_count}×` : ''}${m.click_count ? ` · ${m.click_count} click(s)` : ''}${m.error ? ` · <span class="err">${esc(m.error)}</span>` : ''}</div>
      <button class="link small" data-action="view-message" data-id="${m.id}">View email</button>${m.status === 'queued' && !m.any_time ? ` · <button class="link small" data-action="send-now" data-id="${m.id}">Send now</button>` : ''}` })),
    ...c.inbound.map((i) => ({ at: i.received_at, html: `${badge(i.classification)} ${i.sentiment ? badge(i.sentiment) : ''} <b>${esc(i.subject || '')}</b>
      <div class="snippet small">${esc(i.snippet || '')}</div>
      ${i.return_date ? `<div class="small">Back on <b>${esc(i.return_date)}</b></div>` : ''}
      ${JSON.parse(i.alternate_emails || '[]').length ? `<div class="small">Alternate contacts: ${JSON.parse(i.alternate_emails).map((a) => esc(a.name ? `${a.name} <${a.email}>` : a.email)).join(', ')}</div>` : ''}` })),
    ...c.events.filter((e) => ['auto_action', 'status_changed', 'contact_created', 'open_bot', 'delivery_delayed'].includes(e.type))
      .map((e) => ({ at: e.created_at, html: `<span class="muted small">${esc(e.type.replace(/_/g, ' '))}: ${esc(e.detail || '')}</span>` })),
  ].sort((a, b) => String(b.at).localeCompare(String(a.at)));
  const extra = Object.entries(c.extra || {}).filter(([, v]) => v);
  view.innerHTML = `
    <div class="head"><a href="#/contacts"><svg><use href="#i-back"/></svg>Contacts</a></div>
    <div class="head">${avatar(name(c), 'lg')}<div><h1>${esc(name(c))}</h1><div class="muted">${esc([c.title, c.company?.name].filter(Boolean).join(' at ') || c.email)}</div></div>${badge(c.status)}<div class="spacer"></div>
      <select id="status-sel"><option value="">Set status…</option>${MANUAL_STATUSES.map((s) => `<option value="${s}">${LABEL_TEXT[s]}</option>`).join('')}<option value="auto">Automatic (from emails)</option></select>
      ${managedCo ? outlookLinks(c.email) : '<button class="btn primary" id="send-one">Send email</button>'}</div>
    ${managedCo ? managedNotice(c.company, name(c)) : ''}
    ${!managedCo && c.status === 'customer' ? `<div class="notice">${esc(name(c))} is a customer, so ${esc(c.company?.name || 'their company')} is the client.
      <button class="btn sm" data-action="convert-contact" data-id="${c.id}" data-name="${esc(c.company?.name || name(c))}" style="margin-left:8px">Make the company an active account</button></div>` : ''}
    ${c.suppressed ? `<div class="notice">This address is suppressed (${esc(c.suppressed.reason)}) and won't be emailed. <button class="link" id="unsuppress">Remove from suppression list</button></div>` : ''}
    ${c.returns_at ? `<div class="notice">Out of office — back on ${esc(c.returns_at)}.</div>` : ''}
    <div class="grid g3">
      <div class="card"><h2>Activity</h2>${tl.length ? `<ul class="timeline">${tl.map((t) => `<li><div class="small muted">${fmtDate(t.at)}</div><div>${t.html}</div></li>`).join('')}</ul>` : '<p class="muted">No activity yet.</p>'}</div>
      <div>
        <div class="card"><h2>Details</h2>
          <dl class="kv">
            <dt>Email</dt><dd>${esc(c.email)} ${emailBadge(c.email_status)} <button class="link small" id="verify-one">Check address</button></dd>
            <dt>Title</dt><dd>${esc(c.title || '—')}</dd>
            ${c.department ? `<dt>Department</dt><dd>${esc(c.department)}</dd>` : ''}
            ${c.seniority ? `<dt>Seniority</dt><dd>${esc(c.seniority)}</dd>` : ''}
            <dt>Company</dt><dd>${c.company ? `<a href="#/company/${c.company.id}">${esc(c.company.name)}</a>` : '—'}</dd>
            ${c.phone ? `<dt>Phone</dt><dd>${esc(c.phone)}</dd>` : ''}
            ${c.mobile ? `<dt>Mobile</dt><dd>${esc(c.mobile)}</dd>` : ''}
            ${c.linkedin ? `<dt>LinkedIn</dt><dd><a href="${esc(c.linkedin)}" target="_blank" rel="noopener">${esc(c.linkedin.replace(/^https?:\/\/(www\.)?/, ''))}</a></dd>` : ''}
            ${[c.city, c.state, c.country].some(Boolean) || c.location ? `<dt>Location</dt><dd>${esc(c.location || [c.city, c.state, c.country].filter(Boolean).join(', '))}</dd>` : ''}
            ${extra.map(([k, v]) => `<dt>${esc(k.replace(/_/g, ' '))}</dt><dd>${esc(v)}</dd>`).join('')}
            <dt>Lists</dt><dd>${c.lists.map((l) => `<a href="#/contacts?list_id=${l.id}">${esc(l.name)}</a>`).join(', ') || '—'}</dd>
            <dt>Source</dt><dd>${esc(c.source || '—')}</dd>
            <dt>Added</dt><dd>${fmtDate(c.created_at)}</dd>
          </dl>
          <button class="btn sm" style="margin-top:12px" id="edit-contact">Edit</button>
        </div>
        ${c.referred_by ? `<div class="card"><h2>Referred by</h2><a href="#/contact/${c.referred_by.id}">${esc(c.referred_by.full_name || c.referred_by.email)}</a> <span class="muted small">(found in their auto-reply)</span></div>` : ''}
        ${c.referrals.length ? `<div class="card"><h2>Alternate contacts found</h2>${c.referrals.map((r) => `<div><a href="#/contact/${r.id}">${esc(r.full_name || r.email)}</a> ${badge(r.status)}</div>`).join('')}</div>` : ''}
        <div class="card"><h2>Notes</h2><textarea id="notes" style="min-height:90px;font-family:inherit">${esc(c.notes || '')}</textarea></div>
      </div>
    </div>`;
  $('#send-one')?.addEventListener('click', () => openSendModal({ contact_ids: [c.id] }, 1, `${name(c)} <${c.email}>`));
  $('#verify-one')?.addEventListener('click', () => run(async () => { await api('POST', '/verify', { contact_ids: [c.id], recheck: true }); toast('Checking this address in the background'); }));
  $('#status-sel').addEventListener('change', (e) => run(async () => { if (!e.target.value) return; const r = await api('PATCH', `/contacts/${c.id}`, { status: e.target.value });
    toast(r.account?.converted ? `${r.account.company} is now an active account${r.account.cancelled ? `; ${r.account.cancelled} queued email${r.account.cancelled === 1 ? '' : 's'} cancelled` : ''}` : 'Status updated'); route(); }));
  $('#notes').addEventListener('change', (e) => run(async () => { await api('PATCH', `/contacts/${c.id}`, { notes: e.target.value }); toast('Notes saved'); }));
  $('#unsuppress')?.addEventListener('click', () => run(async () => { await api('DELETE', `/suppressions/${encodeURIComponent(c.email)}`); route(); }));
  $('#edit-contact').addEventListener('click', () => editContact(c));
}

function editContact(c) {
  const fields = [['first_name', 'First name'], ['last_name', 'Last name'], ['title', 'Title'], ['department', 'Department'], ['phone', 'Phone'],
    ['mobile', 'Mobile'], ['linkedin', 'LinkedIn'], ['city', 'City'], ['country', 'Country']];
  modal(`<h2>Edit contact</h2><form class="form" id="ef"><div class="row">${fields.map(([k, l]) => `<label>${l}<input name="${k}" value="${esc(c[k] || '')}"></label>`).join('')}</div>
    <div class="modal-actions"><button type="button" class="btn" data-action="close-modal">Cancel</button><button class="btn primary">Save</button></div></form>`, (box) => {
    $('#ef', box).addEventListener('submit', (e) => run(async () => {
      e.preventDefault();
      const b = Object.fromEntries(new FormData(e.target));
      b.full_name = [b.first_name, b.last_name].filter(Boolean).join(' ') || null;
      await api('PATCH', `/contacts/${c.id}`, b);
      closeModal(); route();
    }));
  });
}

actions['send-now'] = (el) => run(async () => {
  await api('POST', `/messages/${el.dataset.id}/send-now`);
  toast('Sending now, at a safe pace'); route();
});
actions['view-message'] = (el) => run(async () => {
  const m = await GET(`/messages/${el.dataset.id}`);
  modal(`<h2>${esc(m.subject || '(not sent yet)')}</h2>
    <p class="small muted">To ${esc(m.to_email)} · ${badge(m.label)} ${m.sent_at ? `sent ${fmtDate(m.sent_at)}` : `scheduled ${fmtDate(m.scheduled_at)}`}</p>
    ${m.body ? `<iframe sandbox style="width:100%;height:340px;border:1px solid #e5e7eb;border-radius:8px" srcdoc="${esc(m.body)}"></iframe>` : '<p class="muted">The email is rendered from its template when it is sent.</p>'}
    <h3 style="margin-top:14px">Events</h3>
    <ul class="timeline">${m.events.map((e) => `<li><div class="small muted">${fmtDate(e.created_at)}</div><div>${esc(e.type.replace(/_/g, ' '))} <span class="muted small">${esc(e.detail || '')}</span></div></li>`).join('')}</ul>
    <div class="modal-actions">
      <select id="relabel"><option value="">Correct label…</option>${['replied', 'auto_reply', 'opened', 'opened_no_reply', 'ignored', 'bounced', 'blocked', 'unsubscribed'].map((l) => `<option value="${l}">${LABEL_TEXT[l]}</option>`).join('')}</select>
      <button class="btn" data-action="close-modal">Close</button></div>`, (box) => {
    $('#relabel', box).addEventListener('change', (e) => run(async () => { if (!e.target.value) return; await api('POST', `/messages/${m.id}/label`, { label: e.target.value }); closeModal(); toast('Label updated'); route(); }));
  });
});

// ------------------------------------------------------------------ companies
async function renderCompanies(query) {
  const q = { q: '', offset: 0, stage: '', manager: '', ...query };
  q.offset = Number(q.offset) || 0;
  const team = await GET('/team');
  view.innerHTML = `<div class="head"><h1>Companies</h1><span class="muted" id="count"></span></div>
    <div class="toolbar"><input class="search" id="f-q" placeholder="Search company, domain, industry…" value="${esc(q.q)}">
      <select id="f-stage" aria-label="Stage"><option value="">All stages</option>${['lead', 'active', 'churned'].map((s) => `<option value="${s}" ${q.stage === s ? 'selected' : ''}>${LABEL_TEXT[s]}</option>`).join('')}</select>
      <select id="f-man" aria-label="Account manager"><option value="">Any account manager</option><option value="none" ${q.manager === 'none' ? 'selected' : ''}>Unassigned</option>${team.members.map((m) => `<option value="${m.id}" ${String(q.manager) === String(m.id) ? 'selected' : ''}>${esc(m.name)}</option>`).join('')}</select></div>
    <div class="table-wrap" id="tbl"></div>`;
  const load = () => run(async () => {
    const f = { q: $('#f-q').value, stage: $('#f-stage').value, manager: $('#f-man').value };
    setQuery({ ...f, offset: q.offset || '' });
    const d = await GET(`/companies?${new URLSearchParams({ ...f, limit: 50, offset: q.offset })}`);
    $('#count').textContent = `${d.total.toLocaleString()} total`;
    $('#tbl').innerHTML = d.items.length ? `<table><thead><tr><th>Company</th><th>Stage</th><th>Account manager</th><th>Contacts</th><th>Contacted</th><th>Opened</th><th>Replied</th><th>Last contacted</th></tr></thead>
      <tbody>${d.items.map((co) => `<tr class="click" data-id="${co.id}"><td><div class="who">${avatar(co.name, 'sq')}<div><b>${esc(co.name)}</b><div class="sub">${esc(co.domain || '')}</div></div></div></td>
        <td>${badge(co.stage || 'lead')}</td><td>${co.manager_name ? esc(co.manager_name) : co.stage === 'active' ? '<span class="err">Unassigned</span>' : '<span class="muted">—</span>'}</td><td>${co.contacts}</td><td>${co.contacted}</td><td>${co.opened}</td><td>${co.replied ? `<span class="badge b-replied">${co.replied}</span>` : 0}</td>
        <td class="nowrap">${fmtDate(co.last_contacted_at)}</td></tr>`).join('')}</tbody></table>
      <div class="pager"><button class="btn sm" id="prev" ${q.offset ? '' : 'disabled'}>‹ Prev</button><button class="btn sm" id="next" ${q.offset + d.items.length < d.total ? '' : 'disabled'}>Next ›</button></div>`
      : '<div class="empty">No companies yet. Companies are created automatically when you import contacts.</div>';
    $$('#tbl tr.click').forEach((tr) => tr.addEventListener('click', () => go(`#/company/${tr.dataset.id}`)));
    $('#prev')?.addEventListener('click', () => { q.offset = Math.max(0, q.offset - 50); load(); });
    $('#next')?.addEventListener('click', () => { q.offset += 50; load(); });
  });
  let t;
  $('#f-q').addEventListener('input', () => { clearTimeout(t); t = setTimeout(() => { q.offset = 0; load(); }, 250); });
  ['#f-stage', '#f-man'].forEach((s) => $(s).addEventListener('change', () => { q.offset = 0; load(); }));
  load();
}

async function renderCompany(id) {
  const [co, team] = await Promise.all([GET(`/companies/${id}`), GET('/team')]);
  const managedCo = co.stage === 'active' || !!co.account_manager_id;
  view.innerHTML = `
    <div class="head"><a href="#/companies"><svg><use href="#i-back"/></svg>Companies</a></div>
    <div class="head">${avatar(co.name, 'lg sq')}<div><h1>${esc(co.name)}</h1>${co.domain ? `<a class="muted" href="https://${esc(co.domain)}" target="_blank" rel="noopener">${esc(co.domain)}</a>` : ''}</div>
      ${co.stage && co.stage !== 'lead' ? badge(co.stage) : ''}<div class="spacer"></div>
      ${managedCo ? outlookLinks(co.contacts.map((x) => x.email), 'Email them in Outlook') : `<button class="btn primary" id="send-co">Email everyone at ${esc(co.name)}</button>`}</div>
    ${managedCo ? managedNotice(co) : ''}
    <div class="grid g3">
      <div>
        <div class="card"><h2>People (${co.contacts.length})</h2>
          <div class="table-wrap"><table><thead><tr><th></th><th>Name</th><th>Title</th><th>Status</th><th>Last email</th></tr></thead><tbody>
          ${co.contacts.map((c) => `<tr class="click" data-id="${c.id}"><td><input type="checkbox" class="sel" value="${c.id}"></td><td><div class="who">${avatar(name(c))}<div><b>${esc(name(c))}</b><div class="sub">${esc(c.email)}</div>
            ${c.referred_by_contact_id ? '<div class="sub">found via auto-reply</div>' : ''}</div></div></td><td>${esc(c.title || '')}</td><td>${badge(c.status)}</td><td>${badge(c.last_label)}</td></tr>`).join('')}
          </tbody></table></div></div>
        <div class="card"><h2>Responses</h2>${co.inbound.length ? `<ul class="timeline">${co.inbound.map((i) => `<li><div class="small muted">${fmtDate(i.received_at)}</div>
          <div>${badge(i.classification)} <a href="#/contact/${i.contact_id}">${esc(i.contact_name || i.from_email)}</a><div class="snippet small">${esc(i.snippet || '')}</div></div></li>`).join('')}</ul>` : '<p class="muted">No responses yet.</p>'}</div>
      </div>
      <div>${accountCard(co, team)}<div class="card"><h2>Company profile</h2>
        <form class="form" id="co-form">
          ${[['name', 'Name'], ['website', 'Website'], ['industry', 'Industry'], ['size', 'Employees'], ['location', 'Location'], ['phone', 'Phone'], ['linkedin', 'LinkedIn']]
    .map(([k, l]) => `<label${k === 'location' ? ' class="place-field"' : ''}>${l}<input name="${k}" value="${esc(co[k] || '')}"${k === 'location' ? ' placeholder="Start typing their city" spellcheck="false"' : ''}></label>`).join('')}
          <label>Time zone<select name="timezone"><option value="${esc(co.timezone || '')}">${esc(co.timezone || 'Automatic')}</option></select>
            <span class="small muted hint">${co.timezone ? `Their time now: <b>${esc(clockIn(co.timezone))}</b> · ${esc({ city: 'found from the city', state: 'found from the state', country: 'found from the country', website: 'found from the website', manual: 'set by hand' }[co.timezone_from] || '')}. Used when sending in each client's own time zone.` : 'Add a location, or pick a time zone, to send in their office hours.'}
            ${co.timezone_from === 'manual' ? ' Clear it to work it out from the location again.' : ''}</span></label>
          <label>Description<textarea name="description" style="min-height:70px;font-family:inherit">${esc(co.description || '')}</textarea></label>
          <label>Notes<textarea name="notes" style="min-height:70px;font-family:inherit">${esc(co.notes || '')}</textarea></label>
          <button class="btn primary">Save</button>
        </form></div></div>
    </div>`;
  const tmsOpen = $('#tms-open');
  if (tmsOpen) GET(`/companies/${tmsOpen.dataset.id}/tms`).then((t) => { if (t.url) tmsOpen.innerHTML = `<a class="btn sm" target="_blank" rel="noopener" href="${esc(t.url)}">Open in TMS</a>`; }).catch(() => {});
  $('#co-am')?.addEventListener('change', (e) => run(async () => {
    const r = await api('POST', `/companies/${co.id}/assign`, { member_id: Number(e.target.value) || null });
    toast(r.member ? `Assigned to ${r.member.name}` : 'Unassigned');
    route();
  }));
  $$('tr.click').forEach((tr) => tr.addEventListener('click', (e) => { if (!e.target.closest('input')) go(`#/contact/${tr.dataset.id}`); }));
  $('#send-co')?.addEventListener('click', () => {
    const sel = $$('.sel').filter((x) => x.checked).map((x) => Number(x.value));
    const ids = sel.length ? sel : co.contacts.map((c) => c.id);
    openSendModal({ contact_ids: ids }, ids.length, sel.length ? `Selected people at ${co.name}` : `Everyone at ${co.name}`);
  });
  const cf = $('#co-form');
  const autoTz = 'Automatic: from their location';
  fillZoneSelect(cf.timezone, co.timezone_from === 'manual' ? co.timezone : co.timezone || '', autoTz).then(() => { if (co.timezone && co.timezone_from !== 'manual') cf.timezone.value = co.timezone; });
  // A picked city sets their time zone too (a city typed by hand is looked up when saved).
  placePicker(cf.location, null, (p) => { cf.timezone.value = p.tz; });
  cf.addEventListener('submit', (e) => run(async () => {
    e.preventDefault();
    const b = Object.fromEntries(new FormData(e.target));
    b.timezone = b.timezone.trim();
    if (b.timezone === (co.timezone || '')) delete b.timezone;   // unchanged: a new location can still update it
    const r = await api('PATCH', `/companies/${co.id}`, b);
    toast(r.timezone ? `Saved · their time zone: ${zoneName(r.timezone)}` : 'Saved');
    route();
  }));
}


// ------------------------------------------------------------------ team & account assignment (manual)
const ROLE_TEXT = { account_manager: 'Account manager', sales: 'Sales', admin: 'Admin' };
const managerOptions = (members, current, blank = 'Unassigned') => `<option value="">${esc(blank)}</option>${members
  .filter((m) => m.active && m.role === 'account_manager').map((m) => `<option value="${m.id}" ${m.id === current ? 'selected' : ''}>${esc(m.name)} (${m.load}/${m.capacity})</option>`).join('')}`;
const loadBar = (m) => {
  const p = Math.min(100, Math.round((m.load / Math.max(1, m.capacity)) * 100));
  const col = p >= 100 ? 'var(--red)' : p >= 80 ? 'var(--amber)' : 'var(--accent)';
  return `<div class="load"><span style="width:${p}%;background:${col}"></span></div><div class="sub">${m.load} of ${m.capacity} accounts</div>`;
};
// Managed accounts are emailed from the account manager's own mailbox, not from Kokal.
const outlookLinks = (emails, label = 'Email in Outlook') => {
  const to = [].concat(emails).filter(Boolean).join(';');
  return `<a class="btn primary" href="mailto:${esc(to.replace(/;/g, ','))}"><svg><use href="#i-send"/></svg>${esc(label)}</a>
    <a class="btn" href="https://outlook.office.com/mail/deeplink/compose?to=${encodeURIComponent(to)}" target="_blank" rel="noopener">Outlook on the web</a>`;
};
const managedNotice = (co, who = 'this company') => `<div class="notice lock"><b>Active account${co.manager_name || co.manager?.name ? `, handled by ${esc(co.manager_name || co.manager.name)}` : ''}.</b>
  ${APP} no longer emails ${esc(who)}: no campaigns, follow-ups or automatic replies. Write from your own mailbox instead.</div>`;

async function renderTeam() {
  const t = await GET('/team');
  const ams = t.members.filter((m) => m.active && m.role === 'account_manager');
  const unassigned = t.accounts.filter((a) => !a.account_manager_id);
  const byId = Object.fromEntries(t.members.map((m) => [m.id, m]));
  const cap = ams.reduce((a, m) => a + m.capacity, 0);
  view.innerHTML = `
    <div class="head"><div><h1>Team</h1><div class="muted">Active accounts and the account managers who look after them.</div></div><div class="spacer"></div>
      <button class="btn primary" data-action="add-member"><svg><use href="#i-user"/></svg>Add team member</button></div>
    <div class="tiles">
      <div class="tile hl"><div class="l">Active accounts</div><div class="v">${t.accounts.length}</div></div>
      <div class="tile"><div class="l">Waiting for a manager</div><div class="v" style="${unassigned.length ? 'color:var(--red)' : ''}">${unassigned.length}</div></div>
      <div class="tile"><div class="l">Account managers</div><div class="v">${ams.length}</div></div>
      <div class="tile"><div class="l">Capacity used</div><div class="v">${cap ? Math.round(((t.accounts.length - unassigned.length) / cap) * 100) : 0}%</div></div>
    </div>
    <div class="grid g3">
      <div>
        <div class="card"><div class="head"><h2 style="margin:0">Active accounts</h2></div>
          ${t.accounts.length ? `<div class="table-wrap"><table><thead><tr><th>Account</th><th>Converted</th><th>Account manager</th></tr></thead><tbody>
          ${t.accounts.map((a) => `<tr><td><div class="who">${avatar(a.name, 'sq')}<div><a href="#/company/${a.id}"><b>${esc(a.name)}</b></a><div class="sub">${esc(a.domain || '')} · ${a.contacts} contact${a.contacts === 1 ? '' : 's'}</div></div></div></td>
            <td class="nowrap">${fmtDate(a.converted_at)}</td>
            <td><select class="assign-sel" data-id="${a.id}" aria-label="Account manager for ${esc(a.name)}" style="${a.account_manager_id ? '' : 'border-color:var(--red)'}">${managerOptions(t.members, a.account_manager_id, 'Choose a manager…')}</select></td></tr>`).join('')}
          </tbody></table></div>` : '<div class="empty">No active accounts yet. Open a company (or a customer contact) and press <b>Convert to active account</b>.</div>'}
        </div>
        <div class="card"><div class="head"><h2 style="margin:0">People</h2></div>
          ${t.members.length ? `<div class="table-wrap"><table><thead><tr><th>Member</th><th>Load</th><th>Last 30 days</th><th></th></tr></thead><tbody>
          ${t.members.map((m) => `<tr><td><div class="who">${avatar(m.name)}<div><b>${esc(m.name)}</b>${m.active ? '' : ' <span class="badge">inactive</span>'}<div class="sub">${esc(ROLE_TEXT[m.role] || m.role)} · ${esc(m.email)}</div></div></div></td>
            <td style="min-width:120px">${m.role === 'account_manager' ? loadBar(m) : '<span class="muted">—</span>'}</td>
            <td>${m.assigned_30d} assigned</td>
            <td class="nowrap"><button class="btn sm" data-action="edit-member" data-id="${m.id}">Edit</button>
              <a class="btn sm" href="#/companies?manager=${m.id}&stage=active">Accounts</a></td></tr>`).join('')}
          </tbody></table></div>` : '<div class="empty">No team members yet. Add your account managers first.</div>'}
        </div>
      </div>
      <div>
        <div class="card"><h2>How it works</h2>
          <ol class="steps">
            <li>When a lead buys, open the company and press <b>Convert to active account</b>.</li>
            <li>Choose the account manager, there or here. Nothing is assigned automatically.</li>
            <li>From that moment ${APP} sends the company <b>nothing</b>, and anything still queued to them is cancelled. The manager writes from their own Outlook.</li>
          </ol>
          <form class="form" id="rules" style="margin-top:14px">
            <label class="check"><input type="checkbox" name="notify_account_manager" ${t.notify ? 'checked' : ''}> Email the manager a handover note when I assign them an account (it goes to the manager only)</label>
            <button class="btn">Save</button>
          </form></div>
        <div class="card"><h2>Recent assignments</h2>
          ${t.history.length ? `<ul class="timeline">${t.history.map((h) => `<li><div class="small muted">${fmtDate(h.assigned_at)}</div>
            <div><a href="#/company/${h.company_id}"><b>${esc(h.company_name)}</b></a> → ${esc(h.member_name || 'removed member')}
            <div class="small muted">${h.note ? esc(h.note) : 'assigned'}${h.ended_at ? ` · ended ${fmtDate(h.ended_at)}` : ''}</div></div></li>`).join('')}</ul>`
    : '<p class="muted">Nothing assigned yet.</p>'}</div>
      </div>
    </div>`;
  $$('.assign-sel').forEach((sel) => sel.addEventListener('change', () => run(async () => {
    const r = await api('POST', `/companies/${sel.dataset.id}/assign`, { member_id: sel.value ? Number(sel.value) : null });
    toast(r.member ? `${r.company.name} assigned to ${r.member.name}` : `${r.company.name} is waiting for a manager`);
    renderTeam();
  })));
  $('#rules').addEventListener('submit', (e) => run(async () => {
    e.preventDefault();
    await api('PUT', '/settings', { notify_account_manager: e.target.notify_account_manager.checked ? '1' : '0' });
    toast('Saved');
  }));
  actions['edit-member'] = (el) => memberModal(byId[el.dataset.id]);
}
actions['add-member'] = () => memberModal(null);

function memberModal(m) {
  modal(`<h2>${m ? `Edit ${esc(m.name)}` : 'Add team member'}</h2>
    <form class="form" id="mf">
      <div class="row"><label>Name<input name="name" required value="${esc(m?.name || '')}"></label>
        <label>Email (their Outlook address)<input name="email" type="email" required value="${esc(m?.email || '')}"></label></div>
      <div class="row"><label>Role<select name="role">${Object.entries(ROLE_TEXT).map(([k, v]) => `<option value="${k}" ${(m?.role || 'account_manager') === k ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
        <label>Target max accounts<input name="capacity" type="number" min="1" value="${m?.capacity ?? 25}"></label></div>
      ${m ? `<label class="check"><input type="checkbox" name="active" ${m.active ? 'checked' : ''}> Active</label>
        <p class="muted small" style="margin:0">Deactivating ${esc(m.name)} moves their ${m.load} account${m.load === 1 ? '' : 's'} to “waiting for a manager”. The accounts stay active, and ${APP} still won't email them.</p>` : ''}
    </form>
    <div class="modal-actions">${m ? '<button class="btn danger" id="m-del" style="margin-right:auto">Remove</button>' : ''}
      <button class="btn" data-action="close-modal">Cancel</button><button class="btn primary" id="m-save">${m ? 'Save' : 'Add'}</button></div>`, (box) => {
    $('#m-save', box).addEventListener('click', () => run(async () => {
      const f = $('#mf', box);
      if (!f.reportValidity()) return;
      const body = { name: f.name.value, email: f.email.value, role: f.role.value, capacity: Number(f.capacity.value) };
      if (m) body.active = f.active.checked;
      const r = await api(m ? 'PATCH' : 'POST', m ? `/team/${m.id}` : '/team', body);
      closeModal();
      toast(`${m ? 'Saved' : `${r.name} added`}${r.released ? ` · ${r.released} account${r.released === 1 ? '' : 's'} now waiting for a manager` : ''}`);
      renderTeam();
    }));
    $('#m-del', box)?.addEventListener('click', () => {
      const b = $('#m-del', box);
      if (b.dataset.armed !== '1') { b.dataset.armed = '1'; b.textContent = `Click again to remove ${m.name}`; return; }
      run(async () => { const r = await api('DELETE', `/team/${m.id}`); closeModal(); toast(`Removed${r.released ? ` · ${r.released} account${r.released === 1 ? '' : 's'} waiting for a manager` : ''}`); renderTeam(); });
    });
  });
}

function accountCard(co, team) {
  const stage = co.stage || 'lead';
  const managed = stage === 'active' || co.account_manager_id;
  if (!managed) {
    return `<div class="card acct"><div class="head" style="margin-bottom:10px"><h2 style="margin:0">Account</h2>${badge(stage)}</div>
      <p class="muted" style="margin-top:0">${stage === 'churned' ? 'This customer churned. ' + APP + ' can email them again.' : 'A lead. ' + APP + ' can send it outreach and follow-ups.'}
      When they become a customer, convert it and choose an account manager.</p>
      <button class="btn primary" data-action="convert-co" data-id="${co.id}" data-name="${esc(co.name)}">${stage === 'churned' ? 'Reactivate account' : 'Convert to active account'}</button></div>`;
  }
  const m = co.manager;
  return `<div class="card acct"><div class="head" style="margin-bottom:10px"><h2 style="margin:0">Account</h2>${badge(stage)}</div>
    <div class="who" style="margin-bottom:12px">${m ? `${avatar(m.name)}<div><b>${esc(m.name)}</b><div class="sub">Account manager · <a href="mailto:${esc(m.email)}">${esc(m.email)}</a></div></div>`
    : '<div class="notice" style="margin:0;flex:1">Waiting for an account manager.</div>'}</div>
    <label class="small muted" for="co-am">${m ? 'Change account manager' : 'Assign to'}</label>
    <select id="co-am" style="width:100%;margin:4px 0 12px">${managerOptions(team.members, m?.id, m ? 'Remove manager' : 'Choose a manager…')}</select>
    <dl class="kv small"><dt>Converted</dt><dd>${fmtDate(co.converted_at) || '—'}</dd>
      ${co.assignments.length ? `<dt>History</dt><dd>${co.assignments.slice(0, 4).map((a) => `${esc(a.member_name || 'removed member')} · ${fmtDate(a.assigned_at)}${a.ended_at ? '' : ' (current)'}`).join('<br>')}</dd>` : ''}</dl>
    <div class="toolbar" style="margin:14px 0 0">
      ${stage === 'active' ? '<button class="btn sm" data-action="stage-co" data-stage="churned">Mark churned</button>' : ''}
      ${m ? `<button class="btn sm" data-action="handover" data-id="${co.id}">Handover note</button>` : ''}
      ${stage === 'active' ? `<span id="tms-open" data-id="${co.id}"></span>` : ''}
    </div></div>`;
}
async function convertModal({ companyId, contactId, name: label }) {
  const team = await GET('/team');
  const ams = team.members.filter((m) => m.active && m.role === 'account_manager');
  modal(`<h2>Convert ${esc(label)} to an active account</h2>
    <div class="form">
      <label>Account manager<select id="cv-m"><option value="">Assign later</option>
        ${ams.map((m) => `<option value="${m.id}">${esc(m.name)} (${m.load}/${m.capacity})</option>`).join('')}</select></label>
      ${ams.length ? '' : '<div class="notice" style="margin:0">No account managers yet. <a href="#/team">Add them on the Team page</a>, or assign later.</div>'}
      <div class="notice lock" style="margin:0"><b>${APP} will stop emailing ${esc(label)}.</b> Anything still queued to their contacts is cancelled, and no campaigns,
        follow-ups or automatic replies will reach them. Their account manager writes from Outlook.</div>
    </div>
    <div class="modal-actions"><button class="btn" data-action="close-modal">Cancel</button><button class="btn primary" id="cv-go">Convert</button></div>`, (box) => {
    $('#cv-go', box).addEventListener('click', () => run(async () => {
      const body = { member_id: Number($('#cv-m', box).value) || null };
      const r = await api('POST', contactId ? `/contacts/${contactId}/convert` : `/companies/${companyId}/convert`, body);
      closeModal();
      toast(`${r.company.name} is an active account${r.member ? `, handled by ${r.member.name}` : ''}${r.cancelled ? ` · ${r.cancelled} queued email${r.cancelled === 1 ? '' : 's'} cancelled` : ''}`);
      route();
    }));
  });
}
actions['convert-co'] = (el) => run(() => convertModal({ companyId: el.dataset.id, name: el.dataset.name }));
actions['convert-contact'] = (el) => run(() => convertModal({ contactId: el.dataset.id, name: el.dataset.name }));
actions['stage-co'] = (el) => run(async () => {
  const id = parseHash().path.split('/').pop();
  await api('POST', `/companies/${id}/stage`, { stage: el.dataset.stage });
  toast('Marked as churned');
  route();
});
actions.handover = (el) => run(async () => {
  const h = await GET(`/companies/${el.dataset.id}/handover-preview`);
  modal(`<h2>Handover note</h2><p class="muted small">Goes to the account manager only (not to the customer) when you assign them, if switched on under Team.</p>
    <div class="preview"><div class="subj">${esc(h.subject)}</div><iframe sandbox style="width:100%;border:0;height:360px" srcdoc="${esc(h.html)}"></iframe></div>
    <div class="modal-actions"><button class="btn" data-action="close-modal">Close</button></div>`);
});

// ------------------------------------------------------------------ lists
async function renderLists() {
  const ls = await lists(true);
  view.innerHTML = `<div class="head"><h1>Lists</h1><div class="spacer"></div><a class="btn primary" href="#/import">Import a new list</a></div>
    <div class="table-wrap">${ls.length ? `<table><thead><tr><th>List</th><th>Contacts</th><th>Contacted</th><th>Created</th><th></th></tr></thead><tbody>
    ${ls.map((l) => `<tr><td><a href="#/contacts?list_id=${l.id}"><b>${esc(l.name)}</b></a><div class="sub">${esc(l.source_file || '')}</div></td><td>${l.contacts}</td><td>${l.contacted || 0}</td>
      <td>${fmtDate(l.created_at)}</td><td class="nowrap" style="text-align:right"><button class="btn primary sm" data-action="send-list" data-id="${l.id}" data-n="${l.contacts}" data-name="${esc(l.name)}">Send to whole list</button>
      <button class="btn sm" data-action="rename-list" data-id="${l.id}" data-name="${esc(l.name)}">Rename</button>
      <button class="btn sm danger" data-action="delete-list" data-id="${l.id}">Delete</button></td></tr>`).join('')}</tbody></table>` : '<div class="empty">Every import creates a list. <a href="#/import">Import your first file</a>.</div>'}</div>`;
}
actions['send-list'] = (el) => openSendModal({ filter: { list_id: el.dataset.id } }, Number(el.dataset.n), `Whole list “${el.dataset.name}”`);
actions['rename-list'] = (el) => run(async () => { const n = prompt('List name', el.dataset.name); if (n) { await api('PATCH', `/lists/${el.dataset.id}`, { name: n }); route(); } });
actions['delete-list'] = (el) => run(async () => { if (confirm('Delete this list? Contacts are kept.')) { await api('DELETE', `/lists/${el.dataset.id}`); route(); } });

// ------------------------------------------------------------------ import
const FIELD_LABELS = {
  'contact.email': 'Email', 'contact.first_name': 'First name', 'contact.last_name': 'Last name', 'contact.full_name': 'Full name',
  'contact.title': 'Title / position', 'contact.department': 'Department', 'contact.seniority': 'Seniority', 'contact.phone': 'Phone',
  'contact.mobile': 'Mobile', 'contact.linkedin': 'LinkedIn (person)', 'contact.twitter': 'Twitter / X', 'contact.city': 'City',
  'contact.state': 'State / region', 'contact.country': 'Country', 'contact.location': 'Location', 'contact.notes': 'Notes',
  'company.name': 'Company name', 'company.website': 'Company website / domain', 'company.industry': 'Industry', 'company.size': 'Company size',
  'company.linkedin': 'Company LinkedIn', 'company.phone': 'Company phone', 'company.location': 'Company address', 'company.city': 'Company city', 'company.state': 'Company state / region', 'company.country': 'Company country', 'company.street': 'Company street', 'company.postcode': 'Company postcode', 'company.description': 'Company description',
};

const importSteps = (on) => `<div class="stepper card">${['Upload the file', 'Check the columns', 'Save and send'].map((t, i) =>
  `<div class="st ${i < on ? 'done' : i === on ? 'on' : ''}"><span>${i < on ? '✓' : i + 1}</span>${t}</div>`).join('')}</div>`;

async function renderImport() {
  view.innerHTML = `<div class="head"><div><h1>Import contacts</h1><p class="muted">CSV or Excel from Apollo, LinkedIn, ZoomInfo, Hunter or your own sheet. Nothing is lost: unknown columns are kept.</p></div></div>
    <div id="imp-steps">${importSteps(0)}</div>
    <div id="imp-drop" class="card"><div class="drop" id="drop"><h2>Drop a CSV or Excel (.xlsx) file here</h2><p class="muted">or click to choose a file</p>
    <input type="file" id="file" accept=".csv,.tsv,.txt,.xlsx,.xlsm" class="hidden"></div></div>
    <div id="mapping"></div>`;
  const drop = $('#drop');
  drop.addEventListener('click', () => $('#file').click());
  drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('over'); if (e.dataTransfer.files[0]) preview(e.dataTransfer.files[0]); });
  $('#file').addEventListener('change', (e) => e.target.files[0] && preview(e.target.files[0]));
}

async function preview(file) {
  const fd = new FormData();
  fd.append('file', file);
  $('#mapping').innerHTML = '<div class="empty">Reading file…</div>';
  const t0 = performance.now();
  let p;
  try { p = await api('POST', '/import/preview', fd); } catch (e) { $('#mapping').innerHTML = `<div class="card err">${esc(e.message)}</div>`; return; }
  const secs = ((performance.now() - t0) / 1000).toFixed(1);
  const [tpls, accs] = await Promise.all([templates(true), accounts(true).then((x) => x.filter((a) => a.outreach))]);
  $('#imp-drop').classList.add('hidden');
  $('#imp-steps').innerHTML = importSteps(1);
  const ext = (p.filename.match(/\.([a-z]+)$/i)?.[1] || 'csv').toUpperCase().slice(0, 4);
  const known = (f) => f && f !== 'ignore' && !f.startsWith('extra.');
  const opts = (sel) => `<option value="ignore">Skip this column</option>
    <option value="extra" ${sel.startsWith('extra.') ? 'selected' : ''}>Keep as extra field</option>
    ${p.fields.map((f) => `<option value="${f}" ${sel === f ? 'selected' : ''}>${FIELD_LABELS[f] || f}</option>`).join('')}`;
  const extras = p.headers.filter((h) => !known(p.mapping[h]));
  $('#mapping').innerHTML = `
    <div class="imp-grid">
      <section class="card">
        <div class="file-sum"><span class="ext">${esc(ext)}</span><div><b>${esc(p.filename)}</b><span class="muted small">${p.total.toLocaleString()} rows · ${p.headers.length} columns · read in ${secs} seconds</span></div>
          <a href="#/import" id="imp-again">Choose another file</a></div>
        <div class="table-wrap"><table class="map-table"><thead><tr><th>Column in your file</th><th>Goes into</th><th>First values</th></tr></thead><tbody>
        ${p.headers.map((h, i) => `<tr><td class="lead" data-l="Column"><b>${esc(h)}</b> ${known(p.mapping[h]) ? '<span class="tag t-auto">auto</span>' : '<span class="tag t-check">check</span>'}</td>
          <td data-l="Goes into"><select data-h="${i}" aria-label="Field for ${esc(h)}">${opts(p.mapping[h] || 'ignore')}</select></td>
          <td class="small muted vals" data-l="First values">${p.sample.map((r) => esc(r[h])).filter(Boolean).slice(0, 4).join(', ') || '–'}</td></tr>`).join('')}
        </tbody></table></div>
        <p class="muted small">${extras.length ? `Columns marked <b>check</b> are kept as extra fields unless you pick a field. You can use any of them in a template, e.g. <code>{{${esc(extras[0])}}}</code>.` : 'Every column matched a field.'}
          Contacts already saved (same email) only get empty fields filled in.</p>
      </section>
      <aside class="imp-side">
        <section class="card"><h2>What will be saved</h2><div id="imp-sum"></div></section>
        <section class="card form">
          <label>List name<input id="list-name" value="${esc(p.filename.replace(/\.[^.]+$/, ''))}"></label>
          <label class="check"><input type="checkbox" id="overwrite"> <span>Replace details of contacts already saved with this file's values</span></label>
          <label class="check"><input type="checkbox" id="send-now" ${tpls.length && accs.length ? '' : 'disabled'}> <span><b>Email the new contacts once they are saved</b><br>
            <span class="muted small">${accs.length ? `Spread over your ${accs.length} sending ${accs.length === 1 ? 'subdomain' : 'subdomains'}, in office hours.` : 'Set up email first.'}</span></span></label>
          <div class="hidden form" id="send-opts">
            <label>Template<select id="imp-tpl">${tpls.map((t) => `<option value="${t.id}">${esc(t.name)}</option>`).join('')}</select></label>
            <label>Send from<select id="imp-acc">${accs.length > 1 ? `<option value="rotate">All ${accs.length} sending subdomains, spread evenly</option>` : ''}${accs.map((a) => `<option value="${a.id}">Only ${esc(a.from_email)}</option>`).join('')}</select></label>
            <label>Who<select id="imp-who"><option value="new">Only contacts new to ${APP}</option><option value="all">Everyone in this file</option></select></label>
            <p class="plan-note small" id="imp-est"></p>
          </div>
          ${!tpls.length || !accs.length ? `<p class="muted small">To send on import, first ${!accs.length ? '<a href="#/setup">set up email</a>' : ''}${!tpls.length && !accs.length ? ' and ' : ''}${!tpls.length ? '<a href="#/templates/new">create a template</a>' : ''}.</p>` : ''}
        </section>
        <div class="imp-actions"><a class="btn" href="#/import">Back</a><button class="btn primary" id="do-import">Import</button></div>
      </aside>
    </div>
    <div id="import-result"></div>`;
  const mapping = () => {
    const m = {};
    $$('select[data-h]').forEach((s) => { const h = p.headers[s.dataset.h]; m[h] = s.value === 'extra' ? `extra.${h}` : s.value; });
    return m;
  };
  let sum = p.summary;
  const showSum = () => {
    const row = (v, l) => `<div class="sum-row"><span>${l}</span><b class="num">${v.toLocaleString()}</b></div>`;
    $('#imp-sum').innerHTML = !sum ? '' : row(sum.new, 'New contacts') + (sum.existing ? row(sum.existing, `Already in ${APP}: empty fields filled`) : '')
      + row(sum.companies, 'Companies (grouped by website)') + (sum.no_email ? row(sum.no_email, 'Skipped: no email address') : '')
      + (sum.repeats ? row(sum.repeats, 'Repeats in the file (merged)') : '') + (sum.suppressed ? row(sum.suppressed, 'Never emailed: unsubscribed or bounced before') : '')
      + (sum.with_timezone !== undefined ? row(sum.with_timezone, 'Time zone found (for sending hours)') : '');
    const n = sum ? sum.new + sum.existing : p.with_email;
    $('#do-import').textContent = `Import ${n.toLocaleString()} ${n === 1 ? 'contact' : 'contacts'}`;
    showEst();
  };
  const showEst = () => run(async () => {
    if (!$('#send-now').checked || !sum) return;
    const count = $('#imp-who').value === 'all' ? sum.new + sum.existing : sum.new;
    const r = await GET(`/send/estimate?count=${count}&account_id=${$('#imp-acc').value}`);
    $('#imp-est').innerHTML = r.estimate ? `At today's warm-up pace, ${count.toLocaleString()} ${count === 1 ? 'email takes' : 'emails take'} about <b>${r.estimate.days} working ${r.estimate.days === 1 ? 'day' : 'days'}</b>, each sent inside your sending hours. Replies show up in the Inbox.` : 'Nothing new to email.';
  });
  showSum();
  $$('select[data-h]').forEach((s) => s.addEventListener('change', () => run(async () => {
    const tag = s.closest('tr').querySelector('.tag');
    tag.className = `tag ${known(s.value) ? 't-auto' : 't-check'}`; tag.textContent = known(s.value) ? 'set' : 'check';
    sum = await api('POST', '/import/summary', { upload_id: p.upload_id, mapping: mapping() });
    showSum();
  })));
  $('#imp-again').addEventListener('click', (e) => { e.preventDefault(); renderImport(); });
  $('.imp-actions a').addEventListener('click', (e) => { e.preventDefault(); renderImport(); });
  $('#send-now').addEventListener('change', (e) => { $('#send-opts').classList.toggle('hidden', !e.target.checked); showEst(); });
  ['#imp-who', '#imp-acc'].forEach((id) => $(id)?.addEventListener('change', showEst));
  $('#do-import').addEventListener('click', () => run(async () => {
    const m = mapping();
    if (!Object.values(m).includes('contact.email')) return toast('Pick which column holds the email address', true);
    $('#do-import').disabled = true;
    $('#do-import').textContent = 'Importing…';
    const send = $('#send-now').checked;
    const listName = $('#list-name').value;
    const r = await api('POST', '/import/commit', {
      upload_id: p.upload_id, mapping: m, list_name: listName, overwrite: $('#overwrite').checked,
      ...(send ? { send_template_id: Number($('#imp-tpl').value), account_id: $('#imp-acc').value === 'rotate' ? 'rotate' : Number($('#imp-acc').value), send_to: $('#imp-who').value } : {}),
    });
    cache = {};
    $('#imp-steps').innerHTML = importSteps(r.send && !r.send.error ? 3 : 2);
    $('#mapping').innerHTML = `<div class="card"><h2>Import complete</h2>
      <div class="kpis">
        <div class="kpi"><span class="l">New contacts</span><span class="v">${r.created.toLocaleString()}</span></div>
        <div class="kpi"><span class="l">Updated</span><span class="v">${r.updated.toLocaleString()}</span><span class="d">${r.unchanged.toLocaleString()} unchanged</span></div>
        <div class="kpi"><span class="l">New companies</span><span class="v">${r.companies_created.toLocaleString()}</span></div>
        ${r.send ? `<div class="kpi"><span class="l">Emails queued</span><span class="v">${r.send.error ? '0' : r.send.queued.toLocaleString()}</span></div>`
          : `<div class="kpi"><span class="l">Skipped rows</span><span class="v">${r.skipped.length.toLocaleString()}</span></div>`}</div>
      ${r.send?.error ? `<p class="err">Emails not queued: ${esc(r.send.error)}</p>` : ''}
      ${r.skipped.length ? `<details><summary class="muted">See the ${r.skipped.length} skipped ${r.skipped.length === 1 ? 'row' : 'rows'}</summary><ul class="small">${r.skipped.slice(0, 200).map((x) => `<li>Row ${x.row}: ${esc(x.reason)} ${esc(x.name || '')}</li>`).join('')}</ul></details>` : ''}
      <div class="btn-row" style="margin-top:14px"><a class="btn" href="#/contacts?list_id=${r.list_id}">View contacts</a>
      ${r.send?.campaign_id ? `<a class="btn primary" href="#/campaign/${r.send.campaign_id}">Track the emails</a>` : `<button class="btn primary" data-action="send-list" data-id="${r.list_id}" data-n="${r.contact_ids.length}" data-name="${esc(listName || 'imported list')}">Send email to this list</button>`}</div></div>`;
  }).finally(() => { const b = $('#do-import'); if (b) { b.disabled = false; } }));
}

// ------------------------------------------------------------------ templates
// ------------------------------------------------------------------ prospect scout
const SCOUT_TEXT = { queued: 'Searching', found: 'Found', guessed: 'Best guess', not_found: 'Not found', failed: "Couldn't check" };
const SCOUT_FIELDS = [['First Name', 'First name', true], ['Last Name', 'Last name', true], ['Company', 'Company'], ['Website', 'Company website', true],
  ['Title', 'Title'], ['Seniority', 'Seniority'], ['Department', 'Department'], ['Industry', 'Industry'], ['Employees', 'Employees'],
  ['City', 'City'], ['State', 'State'], ['Country', 'Country'], ['LinkedIn', 'LinkedIn URL'], ['Phone', 'Phone']];
/** "First Name,Last Name,Website\nJane,Doe,acme.com" (or tab-separated, pasted from a sheet) → rows. */
function parsePasted(text) {
  const lines = String(text).split(/\r?\n/).filter((l) => l.trim());
  if (!lines.length) return [];
  const sep = lines[0].includes('\t') ? '\t' : ',';
  const split = (l) => l.split(sep).map((x) => x.trim().replace(/^"|"$/g, ''));
  const first = split(lines[0]);
  const hasHeader = first.some((h) => /name|company|website|domain|title/i.test(h));
  const headers = hasHeader ? first : ['First Name', 'Last Name', 'Website', 'Title', 'Company'].slice(0, first.length);
  return (hasHeader ? lines.slice(1) : lines).map((l) => Object.fromEntries(split(l).map((v, i) => [headers[i] || `Column ${i + 1}`, v])));
}

async function renderScout() {
  const data = await GET('/scout');
  const c = data.counts || {};
  view.innerHTML = `<div class="head"><div><h1>Prospect scout</h1><p class="muted">Give a name and the company's website: the scout tries the usual address patterns (first.last@, flast@, first@…) with the company's mail server and keeps the one it confirms. Found people are saved as contacts.</p></div></div>
    <div class="grid2">
      <div class="card"><h2>One person</h2>
        <form class="form" id="sc-one"><div class="row">${SCOUT_FIELDS.slice(0, 4).map(([k, l, req]) => `<label>${l}${req ? ' *' : ''}<input name="${k}" ${req && k !== 'Last Name' ? 'required' : ''} ${k === 'Website' ? 'placeholder="acme.com"' : ''}></label>`).join('')}</div>
          <details><summary class="small">More fields (like Apollo's)</summary><div class="row">${SCOUT_FIELDS.slice(4).map(([k, l]) => `<label>${l}<input name="${k}"></label>`).join('')}</div></details>
          <div><button class="btn primary">Find email</button></div></form></div>
      <div class="card"><h2>Many people</h2>
        <form class="form" id="sc-many">
          <label>Paste from a sheet <span class="muted small">(first row: column names such as First Name, Last Name, Company, Website, Title, Seniority, City, LinkedIn)</span>
            <textarea name="text" rows="6" placeholder="First Name,Last Name,Company,Website,Title&#10;Jane,Doe,Acme Steel,acmesteel.com,VP Operations"></textarea></label>
          <label>Or upload a CSV / Excel file<input type="file" name="file" accept=".csv,.tsv,.txt,.xlsx,.xls"></label>
          <label>Save found people to the list<input name="list_name" placeholder="e.g. Texas manufacturers, December"></label>
          <div><button class="btn primary">Find emails</button></div></form></div>
    </div>
    <div class="card"><div class="card-head"><h2>Results</h2>
      <span class="muted small">${['found', 'guessed', 'not_found', 'failed', 'queued'].filter((k) => c[k]).map((k) => `${c[k]} ${SCOUT_TEXT[k].toLowerCase()}`).join(' · ')}</span>
      <div class="spacer"></div>${Object.keys(c).some((k) => k !== 'queued') ? '<button class="btn sm" id="sc-clear">Clear finished</button>' : ''}</div>
      <p class="small muted">Each address check takes a sending turn (one every 20 seconds or more, for the whole server), so a long list takes a while. A best guess means the company's mail server accepts every address, so it can't be confirmed; the guess follows colleagues' addresses when ${APP} knows some.</p>
      ${data.jobs.length ? `<div class="table-wrap"><table><thead><tr><th>Person</th><th>Company</th><th>Email</th><th>Result</th></tr></thead><tbody>
        ${data.jobs.map((j) => `<tr><td><b>${esc(`${j.first_name || ''} ${j.last_name || ''}`.trim())}</b><div class="sub">${esc(j.title)}</div></td>
          <td>${esc(j.company || '')}<div class="sub">${esc(j.domain || '')}</div></td>
          <td>${j.email ? (j.contact_id ? `<a href="#/contact/${j.contact_id}">${esc(j.email)}</a>` : esc(j.email)) : '<span class="muted">—</span>'}</td>
          <td><span class="badge b-scout-${esc(j.status)}">${esc(SCOUT_TEXT[j.status] || j.status)}</span><div class="sub">${esc(j.detail || '')}</div></td></tr>`).join('')}
      </tbody></table></div>` : '<div class="empty">No searches yet.</div>'}</div>`;
  labelTables(view);
  $('#sc-one').addEventListener('submit', (e) => run(async () => {
    e.preventDefault();
    const row = Object.fromEntries([...new FormData(e.target)].filter(([, v]) => String(v).trim()));
    const r = await api('POST', '/scout', { rows: [row] });
    if (!r.added) return toast('Add a first name and the company website (or company name)', true);
    toast('Searching. The result appears below.'); route();
  }));
  $('#sc-many').addEventListener('submit', (e) => run(async () => {
    e.preventDefault();
    const f = e.target;
    let r;
    if (f.file.files[0]) {
      const fd = new FormData(); fd.append('file', f.file.files[0]); fd.append('list_name', f.list_name.value);
      r = await api('POST', '/scout/file', fd);
    } else {
      const rows = parsePasted(f.text.value);
      if (!rows.length) return toast('Paste some rows or choose a file', true);
      r = await api('POST', '/scout', { rows, list_name: f.list_name.value });
    }
    toast(`${r.added} people queued${r.skipped ? `; ${r.skipped} skipped (no first name, or no company website or name)` : ''}`); route();
  }));
  $('#sc-clear')?.addEventListener('click', () => run(async () => { await api('DELETE', '/scout/finished'); route(); }));
}

async function renderTemplates() {
  const tpls = await templates(true);
  view.innerHTML = `<div class="head"><h1>Email templates</h1><div class="spacer"></div><a class="btn primary" href="#/templates/new">New template</a></div>
    <div class="table-wrap">${tpls.length ? `<table><thead><tr><th>Template</th><th>Subject</th><th>Follow-up category</th><th>Sent</th><th>Opened</th><th>Replied</th><th></th></tr></thead><tbody>
    ${tpls.map((t) => `<tr class="click" data-id="${t.id}"><td><b>${esc(t.name)}</b></td><td>${esc(t.subject)}</td><td>${t.followup_step ? `${FU_NAMES[t.followup_step]}<div class="sub">${esc(FU_WHEN[t.followup_when] || FU_WHEN.any)}</div>` : '<span class="muted">–</span>'}</td><td>${t.sent}</td>
      <td>${t.sent ? pct(t.opened / t.sent) : '—'}</td><td>${t.sent ? pct(t.replied / t.sent) : '—'}</td>
      <td style="text-align:right"><button class="btn sm danger" data-action="del-tpl" data-id="${t.id}">Delete</button></td></tr>`).join('')}</tbody></table>`
    : '<div class="empty">No templates yet. <a href="#/templates/new">Create one</a> to start sending.</div>'}</div>`;
  $$('tr.click').forEach((tr) => tr.addEventListener('click', (e) => { if (!e.target.closest('button')) go(`#/templates/${tr.dataset.id}`); }));
}
actions['del-tpl'] = (el) => run(async () => { if (confirm('Delete this template?')) { await api('DELETE', `/templates/${el.dataset.id}`); route(); } });

const VARS = ['first_name|there', 'last_name', 'full_name', 'title', 'company', 'company_domain', 'city', 'country', 'industry', 'sender_name', 'referred_by_name', 'unsubscribe_url'];
async function renderTemplateEditor(id) {
  const t = id === 'new' ? { name: '', subject: 'Quick question, {{first_name}}', body: 'Hi {{first_name|there}},\n\nI noticed {{company}} is ...\n\nWould you be open to a 15-minute call next week?\n\nBest,\n{{sender_name}}' }
    : (await templates(true)).find((x) => String(x.id) === id);
  if (!t) throw new Error('Template not found');
  view.innerHTML = `<div class="head"><a href="#/templates"><svg><use href="#i-back"/></svg>Templates</a></div>
    <div class="grid g2">
      <div class="card"><form class="form" id="tf">
        <label>Template name<input name="name" required value="${esc(t.name)}" placeholder="e.g. Intro — logistics"></label>
        <div class="ai-write"><label>Write with AI <span class="small muted">(say what it's about: who, what you offer, the ask)</span>
          <div class="row-inline"><input name="brief" placeholder="e.g. Freight rates for mid-size manufacturers in Texas, ask for a 15-minute call">
          <button type="button" class="btn" id="t-ai"><svg class="ic"><use href="#i-spark"/></svg>Write</button></div></label></div>
        <label>Subject<input name="subject" required value="${esc(t.subject)}"></label>
        <label>Body <span class="small">(plain text or HTML)</span><textarea name="body" required>${esc(t.body)}</textarea></label>
        <fieldset class="fu-cat"><legend>Follow-up category</legend>
          <div class="row"><label>Use as<select name="followup_step"><option value="">Not a follow-up</option>${FU_NAMES.slice(1).map((n, k) => `<option value="${k + 1}" ${t.followup_step === k + 1 ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
          <label>When<select name="followup_when">${Object.entries(FU_WHEN).map(([k, v]) => `<option value="${k}" ${(t.followup_when || 'any') === k ? 'selected' : ''}>${v}</option>`).join('')}</select></label></div>
          <p class="small muted">Sent by itself, in the same thread, as soon as the email before is labelled <i>Opened, no reply</i> or <i>Ignored</i> (no response). Only the body is used: the subject stays “Re: …” of the first email.</p></fieldset>
        <div><h3>Insert variable</h3><div class="chips">${VARS.map((v) => `<button type="button" class="chip" data-v="${v}">{{${v}}}</button>`).join('')}</div>
          <p class="small muted">Use <code>{{first_name|there}}</code> to fall back to “there” when a value is missing. Any imported column is also available, e.g. <code>{{linkedin}}</code>.
          For alternate contacts found in auto-replies, <code>{{referred_by_name}}</code> is the person who referred them.</p></div>
        <div><button class="btn primary">Save template</button></div>
      </form></div>
      <div class="card"><h2>Preview</h2><div class="preview" id="tp"></div></div>
    </div>`;
  const f = $('#tf');
  let lastFocus = f.body;
  [f.subject, f.body].forEach((el) => el.addEventListener('focus', () => { lastFocus = el; }));
  $$('.chip').forEach((b) => b.addEventListener('click', () => {
    const el = lastFocus; const ins = `{{${b.dataset.v}}}`;
    el.setRangeText(ins, el.selectionStart, el.selectionEnd, 'end'); el.focus(); refresh();
  }));
  let tm;
  const refresh = () => { clearTimeout(tm); tm = setTimeout(() => run(async () => {
    const p = await api('POST', '/templates/preview', { subject: f.subject.value, body: f.body.value });
    $('#tp').innerHTML = `<div class="subj">${esc(p.subject)}</div><div class="small muted">Example: ${esc(p.to || '')}</div><iframe sandbox style="width:100%;border:0;height:380px" srcdoc="${esc(p.html)}"></iframe>`;
  }), 250); };
  f.addEventListener('input', refresh);
  refresh();
  $('#t-ai').addEventListener('click', (e) => run(async () => {
    const b = e.currentTarget;
    const brief = f.brief.value.trim();
    const edited = id !== 'new' || f.body.value !== t.body;
    if (!brief && !edited) { f.brief.focus(); toast('Say in a few words what the email is about.', true); return; }
    b.disabled = true; b.lastChild.textContent = 'Writing…';
    try {
      const r = await api('POST', '/ai/write-email', { brief, step: Number(f.followup_step.value) || 0, current: edited ? { subject: f.subject.value, body: f.body.value } : null });
      if (r.subject && !Number(f.followup_step.value)) f.subject.value = r.subject;
      f.body.value = r.body;
      refresh();
      toast('Written. Read it, change what you like, then save.');
    } catch (err) { throw aiHint(err); } finally { b.disabled = false; b.lastChild.textContent = 'Write'; }
  }));
  f.addEventListener('submit', (e) => run(async () => {
    e.preventDefault();
    const body = { name: f.name.value, subject: f.subject.value, body: f.body.value, followup_step: f.followup_step.value, followup_when: f.followup_when.value };
    if (id === 'new') { const r = await api('POST', '/templates', body); toast('Template created'); go(`#/templates/${r.id}`); } else { await api('PUT', `/templates/${id}`, body); toast('Saved'); }
    cache.templates = null;
  }));
}

// ------------------------------------------------------------------ campaigns
const FU_NAMES = ['First email', '1st follow-up', '2nd follow-up', '3rd follow-up', '4th follow-up', 'Final reminder'];
const FU_WHEN = { any: 'Opened, no reply or no response', opened: 'Opened, no reply', not_opened: 'No response (not opened)' };
async function renderCampaigns() {
  const cs = await GET('/campaigns');
  const r = (n, d) => (d ? `${n || 0} <span class="muted small">${pct((n || 0) / d)}</span>` : n || 0);
  const fu = (c, n) => (c[`fu${n}`] ? c[`fu${n}`] : '<span class="muted">–</span>');
  view.innerHTML = `<div class="head"><h1>Campaigns</h1><span class="muted">every one-click send creates a campaign; open one to add follow-ups</span><div class="spacer"></div>
    <button class="btn" data-action="download-responses">Download responses</button></div>
    <div class="table-wrap">${cs.length ? `<table><thead><tr><th>Campaign</th><th>Sent</th><th>Opened</th><th title="Opened, didn't reply">Opened, no reply</th><th title="Didn't open or reply">No response</th><th>Replied</th>${FU_NAMES.slice(1).map((n) => `<th>${n}</th>`).join('')}<th>Bounced</th><th>Unsub.</th></tr></thead><tbody>
    ${cs.map((c) => `<tr class="click" data-id="${c.id}"><td><b>${esc(c.name)}</b><div class="sub">${esc(c.template_name || '')} · ${esc(c.from_email || '')} · ${fmtDate(c.created_at)}${c.followups_on ? ` · ${c.followups_on} follow-up${c.followups_on === 1 ? '' : 's'} on` : ''}</div></td>
      <td>${c.sent || 0}/${c.total || 0}${c.queued ? ` <span class="muted small">${c.queued} queued</span>` : ''}</td><td>${r(c.opened, c.sent)}</td>
      <td>${c.opened_no_reply || 0}</td><td>${c.no_response || 0}</td><td>${r(c.replied, c.people || c.sent)}</td>
      ${[1, 2, 3, 4, 5].map((n) => `<td>${fu(c, n)}</td>`).join('')}
      <td>${r(c.bounced, (c.sent || 0) + (c.bounced || 0))}</td><td>${c.unsubscribed || 0}</td></tr>`).join('')}</tbody></table>`
    : '<div class="empty">No campaigns yet. Select contacts and click <b>Send email</b>.</div>'}</div>`;
  $$('tr.click').forEach((tr) => tr.addEventListener('click', () => go(`#/campaign/${tr.dataset.id}`)));
}

/** Download who responded how, with contact and company details, bundled by response and email type. */
actions['download-responses'] = (el) => run(async () => {
  const [o, cs] = await Promise.all([GET('/responses/options'), GET('/campaigns')]);
  const box = (name, items) => items.map((i) => `<label class="inline"><input type="checkbox" name="${name}" value="${i.key}" ${i.on === false ? '' : 'checked'}> ${esc(i.name)}</label>`).join('');
  const start = el.dataset.list === 'checks' ? 'checks' : 'responses';
  modal(`<h2>Download</h2>
    <form class="form" id="resp-form">
      <div class="row"><label>List<select name="list"><option value="responses" ${start === 'responses' ? 'selected' : ''}>Emails sent and responses</option>
        <option value="checks" ${start === 'checks' ? 'selected' : ''}>Address checks (verified list)</option></select></label>
      <label>When<select name="period">${o.periods.map((p) => `<option value="${p.key}" ${p.key === (el.dataset.period || '') ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></label></div>
      <div class="row" data-when="custom"><label>From<input type="date" name="from"></label><label>To<input type="date" name="to"></label></div>
      <p class="muted small" data-when="since_last" id="last-dl"></p>
      <div data-for="responses">
        <label>Campaign<select name="campaign"><option value="">All campaigns</option>${cs.map((c) => `<option value="${c.id}" ${String(c.id) === el.dataset.campaign ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></label>
        <fieldset class="resp-checks"><legend>Responses</legend>${box('responses', o.responses)}</fieldset>
        <fieldset class="resp-checks"><legend>Email types</legend>${box('types', o.types)}</fieldset>
        <fieldset class="resp-checks"><legend>Columns</legend>${box('columns', o.columns)}
          <div class="resp-quick"><button type="button" class="link small" data-cols="all">Tick all</button> <button type="button" class="link small" data-cols="none">Untick all</button></div></fieldset>
        <p class="muted small">Each row is one email sent, with the contact, their company, the campaign and what they did. Referrals say which reply they came from. "When" is when it was sent, in your office's time zone. "Since the last download" gives only rows you haven't downloaded yet.</p>
      </div>
      <div data-for="checks">
        <fieldset class="resp-checks"><legend>Results</legend>${box('results', o.results)}</fieldset>
        <p class="muted small">Each row is one checked address with its result, the contact, their company, and whether it was emailed. "When" is when it was checked, in your office's time zone. "Since the last download" gives only rows you haven't downloaded yet.</p>
      </div>
      <label>File<select name="format"><option value="xlsx">Excel, with a sheet for each group</option><option value="csv">CSV, one list</option></select></label>
      <div class="modal-actions"><button type="button" class="btn" data-action="close-modal">Cancel</button><button class="btn primary">Download</button></div>
    </form>`, (m) => {
    const f = $('#resp-form', m);
    if (el.dataset.from) { f.from.value = el.dataset.from; f.to.value = el.dataset.from; }
    const show = () => {
      $$('[data-for]', m).forEach((d) => { d.hidden = d.dataset.for !== f.list.value; });
      $$('[data-when]', m).forEach((d) => { d.hidden = d.dataset.when !== f.period.value; });
      const last = o.last_download[f.list.value];
      $('#last-dl', m).textContent = last ? `Everything new since your last download of this list with "Since the last download" or "Any time" (${fmtDate(last)}).` : 'Nothing downloaded yet, so this is everything.';
    };
    show();
    f.list.addEventListener('change', show);
    f.period.addEventListener('change', show);
    $$('[data-cols]', m).forEach((b) => b.addEventListener('click', () => $$('[name=columns]', m).forEach((x) => { x.checked = b.dataset.cols === 'all'; })));
    f.addEventListener('submit', (e) => {
      e.preventDefault();
      const picked = (n) => $$(`[name=${n}]`, f);
      const list = (n) => (picked(n).every((x) => x.checked) ? '' : picked(n).filter((x) => x.checked).map((x) => x.value).join(','));
      if (f.period.value === 'custom' && !f.from.value && !f.to.value) return toast('Choose a From or To date', true);
      const dates = f.period.value === 'custom' ? { from: f.from.value, to: f.to.value } : {};
      let url;
      if (f.list.value === 'checks') {
        if (!picked('results').some((x) => x.checked)) return toast('Pick at least one result', true);
        const q = new URLSearchParams(Object.entries({ period: f.period.value, ...dates, results: list('results') }).filter(([, v]) => v));
        url = `/api/address-checks.${f.format.value}?${q}`;
      } else {
        if (!picked('responses').some((x) => x.checked) || !picked('types').some((x) => x.checked)) return toast('Pick at least one response and one email type', true);
        const cols = picked('columns').filter((x) => x.checked).map((x) => x.value).join(',');
        if (!cols) return toast('Pick at least one column', true);
        const q = new URLSearchParams(Object.entries({ campaign: f.campaign.value, period: f.period.value, ...dates, responses: list('responses'), types: list('types'), columns: cols }).filter(([, v]) => v));
        url = `/api/responses.${f.format.value}?${q}`;
      }
      location.href = url;
      closeModal();
    });
  });
});

/** A campaign's follow-up steps: on or off, template, wait, who gets it, and what each sent. */
function followupCard(f, tpls) {
  const autoText = (a) => (a.opened || a.not_opened
    ? [a.opened && `Opened, no reply: <b>${esc(a.opened.name)}</b>`, a.not_opened && `No response: <b>${esc(a.not_opened.name)}</b>`].filter(Boolean).join('<br>')
    : '<span class="err">No template in this category yet.</span> <a href="#/templates">Give one a category</a>');
  return `<section class="card" id="fu-card"><h2>Follow-ups</h2>
    <p class="muted small"><b>Automatic:</b> as soon as an email is labelled <i>Opened, no reply</i> or <i>Ignored</i>, the next follow-up is queued with the template of that category (Templates → follow-up category).
      Each goes out as a reply in the same thread (“Re: …”), from the same sender, in sending hours. They stop for anyone who replies (or whose company does), bounces, unsubscribes or leaves.</p>
    <form id="fu-form"><div class="table-wrap"><table><thead><tr><th>Step</th><th>Template</th><th>When</th><th>Sent</th><th>Opened</th><th>Replied</th></tr></thead><tbody>
    ${f.steps.map((x) => `<tr data-step="${x.step}"><td class="nowrap"><b>${esc(x.name)}</b>${x.queued ? `<div class="sub">${x.queued} queued</div>` : ''}</td>
      <td><select name="how" aria-label="${esc(x.name)}"><option value="auto" ${x.mode === 'auto' ? 'selected' : ''}>Automatic</option><option value="off" ${x.mode === 'off' ? 'selected' : ''}>Off</option>
        <optgroup label="Always this template">${tpls.map((t) => `<option value="${t.id}" ${x.mode === 'template' && t.id === x.template_id ? 'selected' : ''}>${esc(t.name)}</option>`).join('')}</optgroup></select></td>
      <td class="small"><div data-show="auto">${autoText(x.auto)}</div><div data-show="off" class="muted">Not sent${x.step < 5 ? ', nor the ones after' : ''}.</div>
        <div data-show="template" class="nowrap"><input name="wait_days" type="number" min="1" max="60" value="${x.wait_days}" style="width:4.5em"> days after the ${x.step === 1 ? 'first email' : 'one before'}, to
        <select name="audience">${Object.entries(f.audiences).map(([k, v]) => `<option value="${k}" ${k === x.audience ? 'selected' : ''}>${esc(v)}</option>`).join('')}</select></div></td>
      <td>${x.sent}</td><td>${x.sent ? pct(x.opened / x.sent) : ''}</td><td>${x.replied || ''}</td></tr>`).join('')}
    </tbody></table></div><div class="toolbar"><button class="btn primary">Save follow-ups</button></div></form></section>`;
}
/** Shows each step's automatic templates, "off" note or wait and audience, by its choice. */
function followupShow() {
  $$('#fu-form tr[data-step]').forEach((tr) => {
    const v = tr.querySelector('[name=how]').value;
    const mode = v === 'auto' || v === 'off' ? v : 'template';
    tr.querySelectorAll('[data-show]').forEach((el) => { el.hidden = el.dataset.show !== mode; });
  });
}

async function renderCampaign(id, query) {
  const step = query.step ?? '';
  const qs = (o) => { const u = new URLSearchParams(Object.entries(o).filter(([, v]) => v !== '' && v != null)).toString(); return u ? `?${u}` : ''; };
  const [cs, msgs, fus, tpls] = await Promise.all([GET('/campaigns'), GET(`/campaigns/${id}/messages${qs({ label: query.label, step })}`), GET(`/campaigns/${id}/followups`), templates(true)]);
  const c = cs.find((x) => String(x.id) === id);
  if (!c) throw new Error('Campaign not found');
  const tabs = ['', 'queued', 'sent', 'opened', 'clicked', 'replied', 'auto_reply', 'left_company', 'opened_no_reply', 'ignored', 'bounced', 'blocked', 'unsubscribed', 'failed'];
  view.innerHTML = `<div class="head"><a href="#/campaigns"><svg><use href="#i-back"/></svg>Campaigns</a></div>
    <div class="head"><h1>${esc(c.name)}</h1><div class="spacer"></div>
      ${c.queued ? `<button class="btn primary" id="send-now">Send ${c.queued} now</button><button class="btn danger" id="cancel">Cancel ${c.queued} queued</button>` : ''}<button class="btn" data-action="download-responses" data-campaign="${c.id}">Download responses</button><button class="btn" id="refresh">Refresh</button></div>
    <div class="tiles">
      <div class="tile"><div class="l">Sent</div><div class="v">${c.sent || 0}/${c.total}</div></div>
      <div class="tile"><div class="l">Opened</div><div class="v">${pct(c.sent ? c.opened / c.sent : 0)}</div></div>
      <div class="tile"><div class="l">Replied</div><div class="v">${pct(c.people ? c.replied / c.people : 0)}</div></div>
      <div class="tile"><div class="l">Opened, no reply</div><div class="v">${c.opened_no_reply || 0}</div></div>
      <div class="tile"><div class="l">No response</div><div class="v">${c.no_response || 0}</div></div>
      <div class="tile"><div class="l">Auto-replies</div><div class="v">${c.auto_reply || 0}</div></div>
      <div class="tile"><div class="l">Bounced/blocked</div><div class="v">${c.bounced || 0}</div></div>
    </div>
    ${followupCard(fus, tpls)}
    <div class="toolbar chips">${['', ...FU_NAMES.map((_, n) => String(n))].map((n) => `<a class="btn sm ${step === n ? 'primary' : ''}" href="#/campaign/${id}${qs({ step: n, label: query.label })}">${n === '' ? 'All emails' : FU_NAMES[n]}</a>`).join('')}</div>
    <div class="toolbar chips">${tabs.map((t) => `<a class="btn sm ${(query.label || '') === t ? 'primary' : ''}" href="#/campaign/${id}${qs({ step, label: t })}">${t ? LABEL_TEXT[t] : 'All'}</a>`).join('')}</div>
    <div class="table-wrap">${msgs.length ? `<table><thead><tr><th>Recipient</th><th>Company</th><th>Email</th><th>Label</th><th>Sent</th><th>Opens</th><th>Clicks</th><th></th></tr></thead><tbody>
    ${msgs.map((m) => `<tr><td>${m.contact_id ? `<a href="#/contact/${m.contact_id}">${esc(m.full_name || m.to_email)}</a>` : esc(m.to_email)}<div class="sub">${esc(m.to_email)}</div></td>
      <td>${esc(m.company_name || '')}</td><td class="nowrap">${esc(FU_NAMES[m.step || 0] || '')}</td><td>${badge(m.label)}${m.error && m.label !== 'cancelled' ? `<div class="sub err">${esc(m.error.slice(0, 120))}</div>` : ''}</td>
      <td class="nowrap">${m.sent_at ? fmtDate(m.sent_at) : `<span class="muted">${m.status === 'queued' ? `scheduled ${fmtDate(m.scheduled_at)}` : esc(m.status)}</span>`}</td>
      <td>${m.open_count || ''}</td><td>${m.click_count || ''}</td><td><button class="link small" data-action="view-message" data-id="${m.id}">View</button></td></tr>`).join('')}</tbody></table>` : '<div class="empty">Nothing here.</div>'}</div>`;
  $('#refresh').addEventListener('click', route);
  followupShow();
  $('#fu-form').addEventListener('change', followupShow);
  $('#fu-form').addEventListener('submit', (e) => run(async () => {
    e.preventDefault();
    const steps = $$('#fu-form tr[data-step]').map((tr) => {
      const v = tr.querySelector('[name=how]').value;
      const mode = v === 'auto' || v === 'off' ? v : 'template';
      return { step: Number(tr.dataset.step), mode, template_id: mode === 'template' ? Number(v) : null,
        wait_days: Number(tr.querySelector('[name=wait_days]').value), audience: tr.querySelector('[name=audience]').value };
    });
    const r = await api('PUT', `/campaigns/${id}/followups`, { steps });
    toast(r.queued ? `Saved. ${r.queued} follow-ups were due and are queued.` : 'Saved. Follow-ups are queued as they come due.');
    route();
  }));
  $('#send-now')?.addEventListener('click', () => run(async () => {
    if (!confirm(`Send the ${c.queued} queued emails now, without waiting for sending hours? They still go out at a safe pace, within each subdomain's daily warm-up limit.`)) return;
    const r = await api('POST', `/campaigns/${id}/send-now`);
    toast(`Sending ${r.sending} now`); route();
  }));
  $('#cancel')?.addEventListener('click', () => run(async () => { if (!confirm('Cancel all emails that have not been sent yet?')) return; const r = await api('POST', `/campaigns/${id}/cancel`); toast(`Cancelled ${r.cancelled}`); route(); }));
}

// ------------------------------------------------------------------ inbox
const HOW_TEXT = { kokal: `Answered from ${APP}`, outlook: 'Answered in Outlook', done: 'Marked as handled' };
const INBOX_WHY = {
  out_of_office: (i) => i.return_date ? `Back on ${i.return_date}. ${APP} follows up after that, in the same thread.` : 'An out-of-office reply. Nothing for you to do.',
  auto_reply: () => 'An automatic reply. Nothing for you to do.',
  left_company: () => 'Left the company, or this address is no longer read. It will not be emailed again.',
  unsubscribe: () => 'Asked not to be emailed. They will not be emailed again.',
  bounce: () => 'The address does not work. It will not be emailed again.',
  blocked: () => 'Their server refused the email. That address is paused.',
  delayed: () => 'Delivery is delayed. Their server will keep trying.',
};
const inboxBadge = (i) => i.needs_response && !i.handled_at ? '<span class="badge b-failed">Needs reply</span>'
  : i.handled_at ? '<span class="badge b-replied">Answered</span>' : badge(i.classification);
const inboxWhen = (d) => {
  if (!d) return '';
  const t = new Date(String(d).includes('T') ? d : `${String(d).replace(' ', 'T')}Z`);
  if (isNaN(t)) return esc(d);
  return t.toDateString() === new Date().toDateString() ? t.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }) : t.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
};

async function renderInbox(query) {
  const qs = query.needs ? `?needs=${query.needs}` : query.classification ? `?classification=${query.classification}` : '';
  const [items, counts] = await Promise.all([GET(`/inbound${qs}`), GET('/inbound/counts')]);
  const types = ['out_of_office', 'auto_reply', 'left_company', 'unsubscribe', 'bounce', 'blocked', 'delayed'];
  const cur = query.needs ? `needs-${query.needs}` : query.classification || '';
  const by = counts.by_type || {};
  const pill = (key, href, text, n) => `<a role="tab" aria-selected="${cur === key}" class="pill ${cur === key ? 'on' : ''}" href="#/inbox${href}">${text}${n !== undefined ? ` <span class="n">${n}</span>` : ''}</a>`;
  const initials = (n) => String(n || '?').split(/[\s@.]+/).filter(Boolean).slice(0, 2).map((x) => x[0].toUpperCase()).join('');
  const sel = items.find((i) => String(i.id) === String(query.id)) || (matchMedia('(max-width: 760px)').matches ? null : items[0]);
  view.innerHTML = `<div class="head"><div><h1>Inbox</h1><p class="muted">Everything that came back from your outreach, sorted for you. Only <b>Needs reply</b> is for you.</p></div><div class="spacer"></div>
    <button class="btn" id="poll">Check mail now</button></div>
    <div class="pills" role="tablist" aria-label="Filter replies">
      ${pill('needs-1', '?needs=1', 'Needs reply', counts.needs_reply)}
      ${pill('needs-done', '?needs=done', 'Answered', counts.answered ?? undefined)}
      ${types.filter((t) => by[t] || cur === t).map((t) => pill(t, `?classification=${t}`, LABEL_TEXT[t], by[t] || 0)).join('')}
      ${pill('', '', 'All', counts.all ?? undefined)}</div>
    <div class="inbox ${sel && query.id ? 'reading' : ''}">
      <section class="inbox-list" aria-label="Replies">${items.length ? items.map((i) => `
        <a class="inbox-item ${sel && sel.id === i.id ? 'on' : ''} ${i.needs_response && !i.handled_at ? 'open' : ''}" href="#/inbox${qs ? `${qs}&` : '?'}id=${i.id}" data-id="${i.id}">
          <span class="av">${esc(initials(i.contact_name || i.from_name || i.from_email))}</span>
          <span class="rb"><span class="rt"><b>${esc(i.contact_name || i.from_name || i.from_email)}</b><span class="muted small co">${esc(i.company_name || '')}</span><span class="muted small">${inboxWhen(i.received_at || i.created_at)}</span></span>
          <span class="rs">${esc((i.snippet || i.subject || '').slice(0, 200))}</span>${inboxBadge(i)}</span></a>`).join('')
        : `<div class="empty">${query.needs === '1' ? 'Nothing waiting for you. Replies with a question will show up here.' : `Nothing here yet. ${APP} files replies here as they arrive.`}</div>`}</section>
      <article class="inbox-pane card" id="pane">${sel ? '<p class="muted">Loading…</p>' : items.length ? '<p class="muted">Choose a reply to read it.</p>' : ''}</article>
    </div>`;
  const keep = LIVE.soft && sel && LIVE.pane?.dataset.id === String(sel.id) ? LIVE.pane : null;
  if (keep) $('#pane').replaceWith(keep);   // a live refresh keeps the open reply as it is
  else if (sel) loadInboxPane(sel.id, qs);
  else if (!items.length) $('#pane').remove();
  // Wide screens: open a reply beside the list without reloading the list.
  $('.inbox-list').addEventListener('click', (e) => {
    const a = e.target.closest('.inbox-item');
    if (!a || e.ctrlKey || e.metaKey || matchMedia('(max-width: 760px)').matches) return;
    e.preventDefault();
    history.replaceState(null, '', a.getAttribute('href'));
    $$('.inbox-item.on').forEach((x) => x.classList.remove('on'));
    a.classList.add('on');
    loadInboxPane(a.dataset.id, qs).catch((err) => toast(err.message, true));
  });
  $('#poll').addEventListener('click', () => run(async () => {
    $('#poll').disabled = true; $('#poll').textContent = 'Checking…';
    const r = await api('POST', '/inbox/poll');
    const errs = Object.values(r).filter((x) => x.error);
    toast(errs.length ? `Error: ${errs[0].error}` : `Checked: ${Object.values(r).reduce((a, x) => a + (x.processed || 0), 0)} new`, !!errs.length);
    route();
  }));
}

async function loadInboxPane(id, qs) {
  const pane = $('#pane');
  if (!pane) return;
  pane.dataset.id = String(id);
  const i = await GET(`/inbound/${id}`);
  const open = i.needs_response && !i.handled_at;
  const why = i.handled_at ? `${HOW_TEXT[i.handled_how] || 'Answered'}, ${fmtDate(i.handled_at)}.` : i.needs_response ? (i.response_reason || 'A person replied and may expect an answer.') : (INBOX_WHY[i.classification]?.(i) || '');
  const from = i.reply_from;
  pane.innerHTML = `
    <a class="pane-back" href="#/inbox${qs}"><svg><use href="#i-back"/></svg>All replies</a>
    <div class="pane-why">${inboxBadge(i)} ${i.sentiment && i.classification === 'reply' ? badge(i.sentiment) : ''}${aiScoreBadge(i)}<span class="muted small">${esc(why)}</span></div>
    ${i.ai_score && i.ai_next ? `<div class="notice small ai-note"><b>Next step:</b> ${esc(i.ai_next)}${i.ai_reason ? ` <span class="muted">· ${esc(i.ai_reason)}</span>` : ''}</div>` : ''}
    <div><h2 class="pane-subject">${esc(i.subject || '(no subject)')}</h2>
      <span class="muted small">${esc(i.contact_name || i.from_name || '')}${i.contact_name || i.from_name ? ' · ' : ''}${esc(i.from_email)} · ${fmtDate(i.received_at || i.created_at)}</span></div>
    <div class="pane-body">${esc(i.body || i.snippet || '')}</div>
    ${i.actions ? `<div class="notice small"><b>What ${APP} did:</b> ${esc(i.actions.replace(/^./, (x) => x.toUpperCase()))}.</div>` : ''}
    ${i.sent ? `<details class="pane-sent"><summary>Your email to ${esc(i.sent.to_email)}, sent ${fmtDate(i.sent.sent_at)}</summary><div class="mail-body small">${esc(htmlText(i.sent.body || ''))}</div></details>` : ''}
    ${i.replies.map((r) => `<div class="thread you"><div class="small muted">${fmtDate(r.sent_at)} · you, from ${esc(r.from_email || '')}</div><div class="mail-body">${esc(r.body)}</div></div>`).join('')}
    ${open ? `<div class="pane-actions">
        <a class="btn primary" id="p-outlook" href="#">Answer in Outlook</a>
        ${from ? '<button class="btn" id="p-write">Reply from ' + APP + '</button>' : ''}
        ${i.classification === 'reply' ? `<button class="btn" id="p-ai"><svg class="ic"><use href="#i-spark"/></svg>${i.ai_draft ? 'Use AI draft' : 'Draft with AI'}</button>` : ''}
        <button class="btn" id="p-done">Mark as handled</button></div>
      <div id="p-draft"></div>
      ${from ? `<form class="pane-reply hidden" id="p-form"><label class="small muted">Reply from <b>${esc(from.email)}</b>. Their email is quoted below yours.</label>
        <textarea name="body" rows="6" required placeholder="Hi ${esc((i.contact_name || i.from_name || '').split(' ')[0])},"></textarea>
        <div class="pane-actions"><button class="btn primary">Send reply</button><button type="button" class="btn" id="p-cancel">Cancel</button></div></form>`
        : `<p class="muted small">To reply from ${APP}, add your main mailbox in <a href="#/setup">Email setup</a>.</p>`}`
      : i.handled_at ? '<div class="pane-actions"><button class="btn" data-action="reply-reopen" data-id="' + i.id + '">Move back to Needs reply</button></div>' : ''}
    <div class="pane-info">
      <div><span>Company</span><b>${i.company_id ? `<a href="#/company/${i.company_id}">${esc(i.company_name)}</a>` : '–'}</b></div>
      <div><span>Contact</span><b>${i.contact_id ? `<a href="#/contact/${i.contact_id}">${esc(i.contact_name || i.contact_email || 'Open')}</a>${i.contact_status ? ` <span class="muted small">· ${esc(LABEL_TEXT[i.contact_status] || i.contact_status)}</span>` : ''}` : '–'}</b></div>
      <div><span>Campaign</span><b>${esc(i.campaign_name || '–')}</b></div>
      ${i.forwarded_at ? `<div><span>Forwarded</span><b title="In the same email chain">${esc(i.forwarded_to)}, ${fmtDate(i.forwarded_at)}</b></div>`
        : i.forward_tries ? `<div><span>Forwarded</span><b>Not yet: trying again</b></div>` : ''}
    </div>`;
  if (!open) return;
  const u = () => outlookUrls(i, $('#p-form')?.elements.body.value || '');
  const ol = $('#p-outlook', pane);
  ol.href = u().mailto;
  ol.addEventListener('click', () => api('POST', `/inbound/${i.id}/handled`, { how: 'outlook' }).then(() => { toast('Opening Outlook. Marked as answered.'); refreshNeeds(); route(); }));
  $('#p-done', pane).addEventListener('click', () => run(async () => { await api('POST', `/inbound/${i.id}/handled`, { how: 'done' }); toast('Marked as handled'); refreshNeeds(); route(); }));
  const f = $('#p-form', pane);
  $('#p-ai', pane)?.addEventListener('click', (e) => run(async () => {
    const b = e.currentTarget;
    const fresh = i.ai_draft && (!f || f.elements.body.value.trim() === i.ai_draft.body.trim() || $('#p-draft pre', pane));
    let d = i.ai_draft;
    if (!d || fresh) {
      b.disabled = true; b.lastChild.textContent = 'Writing…';
      try { d = await api('POST', `/inbound/${i.id}/ai-draft`); i.ai_draft = d; } catch (err) { throw aiHint(err); } finally { b.disabled = false; b.lastChild.textContent = 'Write it again'; }
    } else b.lastChild.textContent = 'Write it again';
    if (f) {
      f.classList.remove('hidden');
      f.elements.body.value = d.body;
      f.elements.body.focus();
      ol.href = u().mailto;
      toast('Check the draft, change what you like, then send it.');
    } else {
      $('#p-draft', pane).innerHTML = `<div class="notice small"><b>AI draft</b> · check it before sending<pre>${esc(d.body)}</pre><button class="btn sm" data-action="copy" data-v="${esc(d.body)}">Copy</button></div>`;
      ol.href = outlookUrls(i, d.body).mailto;
    }
  }));
  if (!f) return;
  $('#p-write', pane).addEventListener('click', () => { f.classList.remove('hidden'); f.elements.body.focus(); });

  $('#p-cancel', pane).addEventListener('click', () => f.classList.add('hidden'));
  f.elements.body.addEventListener('input', () => { ol.href = u().mailto; });
  f.addEventListener('submit', (e) => run(async () => {
    e.preventDefault();
    const btn = f.querySelector('button.primary');
    btn.disabled = true; btn.textContent = 'Sending…';
    try {
      const r = await api('POST', `/inbound/${i.id}/reply`, { body: f.elements.body.value });
      toast(`Reply sent from ${r.from}`); refreshNeeds(); route();
    } finally { btn.disabled = false; btn.textContent = 'Send reply'; }
  }));
}

// Replying by hand: from the main-domain mailbox in Kokal, or in Outlook.
const reSubject = (s) => (/^re:/i.test(s || '') ? s : `Re: ${s || ''}`.trim());
const quoteFor = (i) => `\n\n\nOn ${fmtDate(i.received_at)}, ${i.from_name || i.from_email} wrote:\n${String(i.body || i.snippet || '').split('\n').slice(0, 30).map((l) => `> ${l}`).join('\n')}`;
function outlookUrls(i, text = '') {
  const subject = reSubject(i.subject);
  const body = `${text}${quoteFor(i)}`.slice(0, 1800);
  return {
    mailto: `mailto:${encodeURIComponent(i.from_email)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`,
    web: `https://outlook.office.com/mail/deeplink/compose?to=${encodeURIComponent(i.from_email)}&subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`,
  };
}
actions['reply-in'] = (el) => run(async () => {
  const i = await GET(`/inbound/${el.dataset.id}`);
  const done = !!i.handled_at;
  const from = i.reply_from;
  modal(`<h2>${done ? 'Conversation' : 'Reply'} · ${esc(i.contact_name || i.from_name || i.from_email)}</h2>
    <p class="muted small">${esc(i.from_email)}${i.company_name ? ` · ${esc(i.company_name)}` : ''}${i.response_reason ? ` · ${esc(i.response_reason)}` : ''}</p>
    ${i.sent ? `<details class="thread"><summary>Your email: ${esc(i.sent.subject || '')}</summary><div class="mail-body small">${esc(htmlText(i.sent.body || ''))}</div></details>` : ''}
    <div class="thread them"><div class="small muted">${fmtDate(i.received_at)} · ${esc(i.subject || '')}</div><div class="mail-body">${esc(i.body || i.snippet || '')}</div></div>
    ${i.replies.map((r) => `<div class="thread you"><div class="small muted">${fmtDate(r.sent_at)} · you, from ${esc(r.from_email || '')}</div><div class="mail-body">${esc(r.body)}</div></div>`).join('')}
    ${done ? `<p class="small muted">${esc({ kokal: 'Answered from ' + APP + '', outlook: 'Answered in Outlook', done: 'Marked done' }[i.handled_how] || 'Answered')} ${fmtDate(i.handled_at)}.</p>` : ''}
    <form class="form" id="rf">
      <label><span>${from ? `Your reply, sent from <b>${esc(from.email)}</b> (your main domain)` : 'Your reply'}</span><textarea name="body" rows="6" placeholder="Hi ${esc((i.contact_name || i.from_name || '').split(' ')[0] || 'there')}," style="font-family:inherit"></textarea></label>
      ${from ? '' : '<p class="notice small">To send from ' + APP + ', add your main mailbox in <a href="#/setup">Email setup</a> (step 3). Until then, use Outlook.</p>'}
      <div class="modal-actions">
        ${done ? '' : '<button type="button" class="btn" id="r-done">Mark done</button>'}
        <a class="btn" id="r-mailto" href="#">Reply in Outlook app</a>
        <a class="btn" id="r-web" href="#" target="_blank" rel="noopener">Outlook on the web</a>
        ${from ? '<button class="btn primary">Send reply</button>' : ''}
      </div>
      <p class="small muted">Outlook opens with their email quoted. ${APP} marks it answered; send it from Outlook as usual. If nothing opens, email <b>${esc(i.from_email)}</b> yourself.</p>
    </form>`, (box) => {
    const f = $('#rf', box);
    const sync = () => { const u = outlookUrls(i, f.elements.body.value); $('#r-mailto', box).href = u.mailto; $('#r-web', box).href = u.web; };
    sync();
    f.elements.body.addEventListener('input', sync);
    const markOutlook = () => { if (!done) api('POST', `/inbound/${i.id}/handled`, { how: 'outlook' }).then(() => { toast('Marked as answered in Outlook'); refreshNeeds(); }); };
    $('#r-mailto', box).addEventListener('click', markOutlook);
    $('#r-web', box).addEventListener('click', markOutlook);
    $('#r-done', box)?.addEventListener('click', () => run(async () => { await api('POST', `/inbound/${i.id}/handled`, { how: 'done' }); closeModal(); toast('Marked done'); route(); }));
    f.addEventListener('submit', (e) => run(async () => {
      e.preventDefault();
      const btn = f.querySelector('button.primary');
      btn.disabled = true; btn.textContent = 'Sending…';
      try {
        const r = await api('POST', `/inbound/${i.id}/reply`, { body: f.elements.body.value });
        closeModal(); toast(`Reply sent from ${r.from}`); route();
      } finally { btn.disabled = false; btn.textContent = 'Send reply'; }
    }));
  });
});
actions['reply-outlook'] = (el) => run(async () => {
  const i = await GET(`/inbound/${el.dataset.id}`);
  location.href = outlookUrls(i).mailto;
  await api('POST', `/inbound/${i.id}/handled`, { how: 'outlook' });
  toast(`Opening Outlook to reply to ${i.from_email}. Marked as answered.`);
  route();
});
actions['reply-done'] = (el) => run(async () => { await api('POST', `/inbound/${el.dataset.id}/handled`, { how: 'done' }); toast('Marked done'); route(); });
actions['reply-reopen'] = (el) => run(async () => { await api('POST', `/inbound/${el.dataset.id}/reopen`); toast('Back in Needs reply'); route(); });
function htmlText(html) { const d = document.createElement('div'); d.innerHTML = String(html).replace(/<br\s*\/?>/gi, '\n').replace(/<\/p>/gi, '\n\n'); return d.textContent.trim(); }

// ------------------------------------------------------------------ email setup
// Each sending subdomain warms up on its own: 10 emails a day, +5 a day, up to 120, on weekdays.
const WARM = { start: 10, step: 5, cap: 120 };
/** Working days to send `total` emails from `n` brand-new subdomains, and the daily total once warmed up. */
function sendingPlan(n, total = 1000, pace = null) {
  const w = pace ? { start: pace.warmup_enabled ? Math.min(WARM.start, pace.daily_limit) : pace.daily_limit, step: WARM.step, cap: pace.daily_limit } : WARM;
  let days = 0, sent = 0;
  while (sent < total && days < 400) { sent += n * Math.min(w.cap, w.start + days * w.step); days++; }
  const perDay = n * w.cap;
  return { firstDays: days, perDay, warmDays: Math.ceil(total / perDay), weeks: Math.ceil((w.cap - w.start) / w.step / 5) };
}
/** Offer a generated file. The demo preview blocks plain downloads, so it can supply its own saver. */
async function saveFile(name, bytes, type) {
  if (window.kokalSave) return window.kokalSave(name, bytes);
  const url = URL.createObjectURL(new Blob([bytes], { type }));
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

/** The Email setup lock: Lock now, or unlock with your sign-in password. */
function lockCard(l) {
  if (!l) return '';
  const when = (iso) => new Date(iso).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
  if (!l.locked) return `<div class="card lock-card"><div class="lock-row"><div><h2>Lock Email setup</h2>
    <p class="small muted">Once every check is green, lock it so nothing here changes by mistake. To change anything later, an admin types their sign-in password.</p></div>
    <button class="btn primary" id="lock-now">Lock now</button></div></div>`;
  if (l.open) return `<div class="card lock-card"><div class="lock-row"><div><h2>Unlocked for now</h2>
    <p class="small muted">${esc(l.unlocked_by || 'An admin')} unlocked Email setup. It locks again by itself at ${new Date(l.unlocked_until).toLocaleTimeString([], { timeStyle: 'short' })}.</p></div>
    <button class="btn primary" id="lock-now">Lock now</button></div></div>`;
  return `<div class="card lock-card locked"><div class="lock-row"><div><h2>Email setup is locked</h2>
    <p class="small muted">Locked by ${esc(l.locked_by || 'an admin')}${l.locked_at ? ` on ${when(l.locked_at)}` : ''}. Sending keeps running; checks and test emails still work. To change a setting, type your sign-in password: it unlocks for ${l.unlock_minutes} minutes.</p></div>
    <form id="unlock" class="lock-row"><input type="password" name="password" placeholder="${ME.auth_required ? 'Your password' : 'No password needed here'}" autocomplete="current-password" ${ME.auth_required ? 'required' : ''}><button class="btn">Unlock</button></form></div></div>`;
}

// The stored DKIM keys can't be opened (APP_SECRET changed), or new ones are waiting for their DNS records.
const HIDDEN_VALUE = '<span class="muted">hidden while Email setup is locked</span>';

function keysCard(k) {
  if (!k) return '';
  const bad = k.unreadable?.domains?.length || 0;
  const pw = k.unreadable?.accounts || [];
  const recs = (k.waiting || []).map((r) => `<tr><td>TXT</td><td><code>${esc(r.name)}</code></td><td class="small">${r.hidden ? HIDDEN_VALUE : `<code style="overflow-wrap:anywhere">${esc(r.value)}</code>`}</td><td>${r.hidden ? '' : `<button class="btn sm" data-action="copy" data-v="${esc(r.value)}">Copy</button>`}</td></tr>`).join('');
  return `${bad || pw.length ? `<div class="card lock-card locked"><div class="lock-row"><div><h2>The DKIM keys can't be opened</h2>
    <p class="small muted">This server's APP_SECRET changed and no backup has the old one, so ${bad ? `${bad} sending domain${bad === 1 ? '' : 's'} can't sign emails` : 'stored passwords can\'t be read'}. Emails wait in the queue. Make new keys, then add their DKIM records to your DNS: emails go out once the records are live.${pw.length ? ` Passwords to type again afterwards: ${pw.map((a) => esc(a.from_email)).join(', ')}.` : ''}</p></div>
    <button class="btn primary" id="renew-keys">Make new DKIM keys</button></div></div>` : ''}
    ${recs ? `<div class="card"><h2>Add these DKIM records to your DNS</h2>
    <p class="small muted">New keys are waiting for their records. Emails from these subdomains go out by themselves once each record is live (checked every 2 minutes). Leave the old DKIM records; they do no harm.</p>
    <div class="table-wrap"><table><thead><tr><th>Type</th><th>Host</th><th>Value</th><th></th></tr></thead><tbody>${recs}</tbody></table></div></div>` : ''}`;
}

/** What the reply inbox test found, in a line. */
function inboxTestText(t, live = false) {
  if (!t) return '';
  const secs = t.arrived_at ? Math.max(0, Math.round((new Date(t.arrived_at) - new Date(t.sent_at)) / 1000)) : null;
  if (t.state === 'failed') return `<span class="err">${esc(t.error)}</span>`;
  if (t.state === 'sent') {
    const late = !live && Date.now() - new Date(t.sent_at) > 120e3;
    return late ? `<span class="err">The test email to ${esc(t.to)} never arrived. Check the MX record of the reply domain and that port 25 is open to the internet.</span>` : `<span class="muted">Sent to ${esc(t.to)}, waiting for it to arrive…</span>`;
  }
  const arrived = `<span class="ok">Arrived in ${secs} s.</span>`;
  if (t.state === 'arrived') return `${arrived} <span class="muted">Forwarding a test…</span>`;
  if (!t.forward) return `${arrived} Replies that need you aren't forwarded anywhere: set an address in step 1.`;
  return t.forward.ok ? `${arrived} <span class="ok">A test was forwarded to ${esc(t.forward.to)}.</span> Check that mailbox, and its junk folder.`
    : `${arrived} <span class="err">Forwarding to ${esc(t.forward.to)} failed: ${esc(t.forward.error)}</span>`;
}

/** One sending pace for every sending subdomain. */
const clock = (s) => new Date(`${String(s).replace(' ', 'T')}Z`).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
/** One sender's state in Sending today: paused (by hand, or until when), waiting for its DKIM record, or ready. */
function sendState(d) {
  const a = d.account;
  if (a.paused && a.pause_manual) return `<span class="badge b-bounced">paused</span> ${esc(a.pause_reason || 'Paused by hand')}. Sends again when you press Resume.`;
  if (a.paused) return `<span class="badge b-bounced">paused</span> until ${esc(clock(a.paused_until))}: ${esc(a.pause_reason || '')}`;
  if (d.dkim_waiting) return '<span class="badge b-out_of_office">waiting</span> for its DKIM record in DNS';
  return '<span class="badge b-replied">ready</span>';
}

const warmupText = (w) => !w ? '' : w.on
  ? `<div class="sub">${w.days_left ? `warming up: ${w.full} a day in ${w.days_left} day${w.days_left === 1 ? '' : 's'}` : 'warmed up'}</div>`
  : '<div class="sub">warm-up off</div>';

const RESUME_TEXT = { 5: '5 minutes', 15: '15 minutes', 60: '1 hour', 360: '6 hours', 1440: '24 hours' };

function paceCard(p) {
  const opt = (k, label) => `<option value="${k}" ${p.preset === k ? 'selected' : ''}>${esc(label)}</option>`;
  return `<div class="card"><h2>Sending pace</h2>
    <p class="small muted">For all ${p.senders} sending subdomains. Today they can send <b>${p.today.toLocaleString()}</b> in all${p.today < p.full ? `, rising to ${p.full.toLocaleString()} a day as warm-up ends` : ''}. Emails go out only in your sending hours. Faster isn't better for new subdomains: too much too soon lands in spam.${p.mixed ? ' The subdomains have different settings now; saving makes them the same.' : ''}</p>
    <form class="form" id="s-pace"><div class="row">
      <label>Pace<select name="preset">${Object.entries(p.presets).map(([k, v]) => opt(k, v.label)).join('')}${opt('custom', 'Custom')}</select></label>
      <label>Emails a day, per subdomain<input name="daily_limit" type="number" min="1" max="500" value="${p.daily_limit}"></label>
      <label>Shortest gap (seconds)<input name="min_delay_sec" type="number" min="10" max="3600" value="${p.min_delay_sec}"></label>
      <label>Longest gap (seconds)<input name="max_delay_sec" type="number" min="10" max="7200" value="${p.max_delay_sec}"></label>
    </div>
    <label class="check"><input type="checkbox" name="warmup_enabled" ${p.warmup_enabled ? 'checked' : ''}> Warm up: start low and add a few more each day</label>
    <div class="row"><label>Gap between emails, whole server (seconds)<input name="send_gap_sec" type="number" min="${p.min_gap_sec || 20}" max="3600" value="${p.send_gap_sec || 20}"></label></div>
    <p class="small muted">One subdomain sends at a time, in turn, then waits this long before the next one, so the server never sends more than your provider allows (Hostinger: 5 a minute). ${p.min_gap_sec || 20} seconds is the lowest. Checking an address with its mail server takes a turn too.</p>
    <div class="row"><label>When a subdomain is paused for bounces or a “slow down” answer, send again after<select name="resume_after_minutes">${(p.resume_choices || [5]).map((m) => `<option value="${m}" ${m === p.resume_after_minutes ? 'selected' : ''}>${RESUME_TEXT[m] || `${m} minutes`}</option>`).join('')}</select></label></div>
    <p class="small muted">Short pauses keep emails moving. Longer ones protect a subdomain better when Outlook or Gmail starts refusing it. A subdomain you pause yourself stays paused until you press Resume.</p>
    ${p.warnings.length ? `<ul class="small err">${p.warnings.map((w) => `<li>${esc(w)}</li>`).join('')}</ul>` : ''}
    <div><button class="btn primary">Save pace</button></div></form></div>`;
}

async function renderSetup() {
  if (ME.auth_required && !ME.is_admin) {
    view.innerHTML = `<div class="head"><h1>Email setup</h1></div><div class="notice">Only your company admins can open Email setup. Ask one of them if something about sending needs to change.</div>`;
    return;
  }
  const [ov, st] = await Promise.all([GET('/setup'), GET('/settings')]);
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  const hasDomains = ov.subdomains.length > 0;
  const counts = [...new Set([1, 2, 3, 4, 5, 6, 7, 8, 10, 12, 15, 20, ov.subdomains.length].filter((n) => n >= 1 && n <= (ov.max_subdomains || 8)))].sort((a, b) => a - b);
  const srv = ov.server;
  const ck = srv.check;
  const checkOf = (d) => Object.fromEntries((d?.last_check?.checks || []).map((c) => [`${c.type}:${c.name}`, c]));
  const srvChk = checkOf({ last_check: srv.last_check });
  if (ck?.ptr) srvChk[`PTR:${srv.ip}`] = { status: ck.ptr.ok ? 'ok' : ck.ptr.found.length ? 'different' : 'missing' };
  const recRow = (r, c, copy = true) => `<tr><td>${r.type}</td><td><code>${esc(r.host)}</code><div class="sub">${esc(r.name)}</div></td>
    <td class="small" style="max-width:420px">${r.hidden ? HIDDEN_VALUE : `<code style="overflow-wrap:anywhere">${r.priority != null ? `${r.priority} ` : ''}${esc(r.value)}</code>`}<div class="sub">${esc(r.purpose)}</div></td>
    <td>${c ? `<span class="badge ${c.status === 'ok' ? 'b-replied' : 'b-bounced'}">${STATUS_TEXT[c.status]}</span>` : '<span class="muted small">not checked</span>'}</td>
    <td>${r.panel || !copy || r.hidden ? '' : `<button class="btn sm" data-action="copy" data-v="${esc(r.value)}">Copy</button>`}</td></tr>`;
  const recTable = (recs, chk, copy = true) => `<div class="table-wrap"><table><thead><tr><th>Type</th><th>Host</th><th>Value</th><th>Status</th><th></th></tr></thead><tbody>
    ${recs.map((r) => recRow(r, chk[`${r.type}:${r.name}`], copy)).join('')}</tbody></table></div>`;
  const allOk = (recs, chk) => recs.length && recs.every((r) => chk[`${r.type}:${r.name}`]?.status === 'ok');
  const state = (ok, bad, text) => `<span class="badge ${ok ? 'b-replied' : bad ? 'b-bounced' : ''}">${esc(text)}</span>`;
  const sending = ov.subdomains.filter((d) => d.account);
  const dnsK = ov.dns?.mode === 'kokal';
  const allRecs = ov.subdomains.reduce((n, d) => n + d.records.length, 0) + (srv.served?.length || 0) + srv.records.filter((r) => r.type !== 'NS').length;

  view.innerHTML = `<div class="head"><div><h1>Email setup</h1><p class="muted">Your main domain in, every setting out. ${APP} is the mail server: no mailboxes, no provider to pick, no passwords.</p></div></div>
    ${keysCard(ov.keys)}
    ${lockCard(ov.lock)}
    <div class="notice lock">${APP} has its own mail server. It sends from ${hasDomains ? ov.subdomains.length : 'a few'} sending subdomains, spread evenly so none gets overheated, and never from <b>${esc(ov.main_domain || 'your main domain')}</b>. Your existing email on ${esc(ov.main_domain || 'the main domain')} and its DNS records stay as they are. Every email has the same reply address, <b>${esc(srv.reply_to || 'replies@reply.your-domain')}</b>, so all replies and bounces come back to one inbox, here in ${APP}.</div>

    <div class="card setup-step"><h2><span class="step-n">1</span>Your domain</h2>
      <form class="form" id="s1"><div class="row">
        <label>Main domain<input name="main_domain" required value="${esc(ov.main_domain)}" placeholder="yourcompany.com" autocapitalize="off" spellcheck="false" ${ov.locked_domain ? 'readonly title="The domain you signed up with"' : ''}></label>
      </div>
      <div class="lbl-group"><span class="lbl-t">How many sending subdomains <span class="muted small">(5 is a good start; you can add more later, up to ${ov.max_subdomains || 8})</span></span>
        <input type="hidden" name="count" id="s-count" value="${ov.subdomains.length || 5}">
        <div class="seg" role="radiogroup" aria-label="Sending subdomains">${counts.map((n) => `<button type="button" role="radio" data-n="${n}" aria-checked="${(ov.subdomains.length || 5) === n}" ${n < ov.subdomains.length ? 'disabled title="You can add subdomains, not remove them"' : ''}>${n}</button>`).join('')}</div>
        <div class="plan-box" id="s-plan"></div></div>
      <div class="row">
        <label>Sender name (what people see)<input name="sender_name" value="${esc(ov.sender_name)}" placeholder="Your company name"></label>
        <label>Forward replies that need you to<input name="forward_to" type="email" value="${esc(srv.forward_to)}" placeholder="${esc(srv.forward_effective || `you@${ov.main_domain || 'yourcompany.com'}`)}">
          <span class="muted small hint">Right away, in the same email chain: press Reply there to answer them. Blank: your main mailbox.</span></label>
      </div>
      <details class="sd"><summary class="small muted">More options</summary><div class="row">
        <label>Sender address before @<input name="mailbox_name" value="${esc(ov.mailbox_name)}"></label>
        <label>Pause a subdomain when bounces exceed<select name="bounce_pause_rate">${['0.03', '0.05', '0.08', '0.12'].map((v) => `<option value="${v}" ${st.bounce_pause_rate === v ? 'selected' : ''}>${Number(v) * 100}% of its last 50 emails</option>`).join('')}</select></label>
        ${srv.ip_fixed ? '' : `<label>Server IP <span class="muted small">(found automatically)</span><input name="server_ip" value="${esc(srv.ip)}" placeholder="72.61.10.20" inputmode="decimal"></label>`}
      </div></details>
      <div><button class="btn primary">${hasDomains ? 'Update' : 'Show my DNS settings'}</button></div></form>
      <p class="small muted">No mailboxes, no email provider and no passwords: ${APP} is the mail server. It creates the sending addresses on the subdomains itself. Each subdomain warms up on its own at the pace set under Sending pace, on weekdays in your sending hours. More subdomains send more each day without pushing any one of them harder. You can add more later, up to ${ov.max_subdomains || 8}.</p>
    </div>

    ${hasDomains ? `<div class="card setup-step"><h2><span class="step-n">2</span>${dnsK ? 'Hand your subdomains to ' + APP : 'Add these DNS records'}</h2>
      ${ov.dns.available ? `<div class="choice" id="dns-mode">
        <label class="check"><input type="radio" name="dns_mode" value="kokal" ${dnsK ? 'checked' : ''}> <span><b>${APP} answers DNS for your subdomains</b> (recommended)<br><span class="muted small">Add a few records once at your DNS host: the mail server, and one NS record per subdomain. After that ${APP} serves SPF, DKIM, DMARC and MX itself and keeps them right. New keys and policy changes need nothing from you. Some DNS hosts, such as Hostinger, can't add NS records for subdomains: then choose the other option.</span></span></label>
        <label class="check"><input type="radio" name="dns_mode" value="host" ${dnsK ? '' : 'checked'}> <span><b>Add every record at your DNS host</b><br><span class="muted small">About ${allRecs} records, and again whenever one changes.</span></span></label>
      </div>` : ''}
      <ol class="steps">
        <li>Open the DNS editor for <b>${esc(ov.main_domain)}</b> (wherever its nameservers point: Hostinger, Microsoft, Cloudflare or another host).</li>
        <li><b>Add</b> the records below${dnsK ? ', once. Each <b>NS</b> record hands one subdomain to ' + APP + ': it answers for every record under it from then on' : ''}. Don't edit or delete any record that's already there: those run your existing email.</li>
        ${srv.shared ? `<li>Nothing to do on a server: ${APP} sends for you from its shared mail server <code>${esc(srv.mail_host)}</code>.</li>` : `<li>In Hostinger hPanel, open your VPS → Settings → <b>Reverse DNS (PTR)</b> and set it to <code>${esc(srv.mail_host)}</code>.</li>`}
      </ol>
      <div class="sub-chips">
        <span class="badge ${allOk(srv.records, srvChk) ? 'b-replied' : srv.last_check ? 'b-bounced' : ''}">${dnsK ? 'At your DNS host' : 'Mail server and reply inbox'} · ${srv.records.filter((r) => srvChk[`${r.type}:${r.name}`]?.status === 'ok').length} of ${srv.records.length} found</span>
        ${ov.subdomains.map((d) => {
    const c = checkOf(d);
    if (d.served) {
      const ns = srvChk[`NS:${d.domain}`]?.status;
      return `<span class="badge ${d.account?.paused ? 'b-out_of_office' : ns === 'ok' ? 'b-replied' : ns ? 'b-bounced' : ''}">${esc(d.domain.split('.')[0])} · ${d.account?.paused ? 'paused' : ns === 'ok' ? `served by ${APP}` : ns ? 'waiting for its NS record' : 'not checked'}</span>`;
    }
    const n = d.records.filter((r) => c[`${r.type}:${r.name}`]?.status === 'ok').length;
    const paused = d.account?.paused;
    return `<span class="badge ${paused ? 'b-out_of_office' : n === d.records.length ? 'b-replied' : d.last_check ? 'b-bounced' : ''}">${esc(d.domain.split('.')[0])} · ${paused ? 'paused' : d.last_check ? `${n} of ${d.records.length} found` : 'not checked'}</span>`;
  }).join('')}
      </div>
      ${ov.records_hidden ? `<p class="small muted">The records' values are hidden while Email setup is locked. Unlock it to see, copy or download them.</p>` : ''}
      <div class="toolbar">${ov.records_hidden ? '' : `<button class="btn primary" id="s-pdf">Download PDF</button><button class="btn" data-action="copy" data-v="${esc(ov.dns_text)}">Copy all records</button>`}<button class="btn" id="s-check">Check everything</button><span class="small muted" id="s-check-out"></span></div>
      <details class="sd" ${allOk(srv.records, srvChk) ? '' : 'open'}><summary class="sd-head"><b>${dnsK ? 'Add these once at your DNS host' : srv.shared ? 'Reply inbox' : 'Mail server and reply inbox'}</b> ${allOk(srv.records, srvChk) ? '<span class="badge b-replied">all records found</span>' : ''}<span class="muted small">${esc(srv.mail_host)} · ${esc(srv.ip || 'IP not known yet')}</span></summary>
        ${srv.ip ? '' : '<p class="err small">' + APP + ' couldn\'t find this server\'s IP. Enter it under “More options” in step 1 (Hostinger hPanel → VPS → Overview).</p>'}
        ${recTable(srv.records, srvChk)}</details>
      ${ov.subdomains.map((d) => {
    const chk = checkOf(d);
    const ok = allOk(d.records, chk);
    if (d.served) {
      return `<details class="sd"><summary class="sd-head"><b>${esc(d.domain)}</b> <span class="badge ${ok ? 'b-replied' : ''}">served by ${APP}</span><span class="muted small">sends as ${esc(d.mailbox)} · nothing to add</span></summary>
        <p class="small muted">${APP} answers for these records itself once the NS record for ${esc(d.domain)} is in place.</p>
        ${recTable(d.records, chk, false)}</details>`;
    }
    return `<details class="sd" ${ok ? '' : 'open'}><summary class="sd-head"><b>${esc(d.domain)}</b> ${ok ? '<span class="badge b-replied">all records found</span>' : d.health != null ? healthBadge(d.health) : ''}<span class="muted small">sends as ${esc(d.mailbox)}</span></summary>
        ${recTable(d.records, chk)}</details>`;
  }).join('')}
      <p class="small muted">“Host” is what your DNS editor asks for (relative to ${esc(ov.main_domain)}). DNS changes usually show within an hour.</p>
    </div>

    <div class="card setup-step"><h2><span class="step-n">3</span>Check the server and send a test</h2>
      <div class="table-wrap"><table><tbody>
        <tr><td>Outgoing port 25</td><td>${!ck ? state(false, false, 'not checked') : ck.port25 === 'ok' ? state(true, false, 'open') : state(false, true, ck.port25 === 'blocked' ? 'blocked' : 'error')}</td>
          <td class="small muted">${ck?.port25 && ck.port25 !== 'ok' ? (ck.port25 === 'blocked' ? 'This server can\'t reach other mail servers. Open outgoing port 25 in the VPS firewall (Hostinger VPS allows it).' : esc(ck.port25)) : '' + APP + ' hands each email straight to the recipient\'s mail server.'}</td></tr>
        <tr><td>Reverse DNS</td><td>${!ck?.ptr ? state(false, false, 'not checked') : ck.ptr.ok ? state(true, false, 'OK') : state(false, true, ck.ptr.found[0] || 'not set')}</td>
          <td class="small muted">Must be <code>${esc(srv.mail_host)}</code>. Outlook and Gmail reject or junk mail from servers without it.${srv.shared ? ' Set once by whoever runs this ' + APP + '.' : ''}</td></tr>
        <tr><td>IP blocklists</td><td>${!ck?.blocklists ? state(false, false, 'not checked') : ck.blocklists.length ? state(false, true, `listed on ${ck.blocklists.length}`) : state(true, false, 'clean')}</td>
          <td class="small muted">${ck?.blocklists?.length ? `Listed on ${esc(ck.blocklists.join(', '))}. Ask for delisting on each site before sending.` : 'A listed IP gets mail rejected no matter how good the domain is.'}</td></tr>
        ${dnsK ? `<tr><td>DNS server</td><td>${ov.dns.self === 'answering' ? state(true, false, 'answering') : ov.dns.self ? state(false, true, 'no answer') : state(false, false, 'not checked')}</td>
          <td class="small muted">${ov.dns.self && ov.dns.self !== 'answering' ? 'Not answering on port 53. Run the installer again: it opens port 53 and starts it.' : `Answers for ${ov.dns.zones.length} ${ov.dns.zones.length === 1 ? 'zone' : 'zones'} as <code>${esc(ov.dns.ns)}</code>, on port 53.`}</td></tr>` : ''}
        <tr><td>Reply inbox</td><td>${srv.inbound_port ? state(true, false, 'listening') : state(false, true, 'off')}</td>
          <td class="small muted">${srv.inbound_port ? `Receives mail for ${esc(srv.reply_domain)} on port 25.` : 'Start ' + APP + ' with the deploy kit (it maps port 25) so replies and bounces can arrive.'}
            ${srv.inbound_port ? `<div style="margin-top:6px"><button class="btn sm" id="s-inbox-test" type="button">Test the reply inbox</button> <span id="s-inbox-out">${inboxTestText(ov.inbox_test)}</span></div>` : ''}</td></tr>
      </tbody></table></div>
      <form class="form" id="s-test" style="margin-top:14px"><div class="row">
        <label>Send a test to<input name="to" type="email" required placeholder="you@gmail.com"></label>
        <label>From<select name="account_id">${sending.map((d) => `<option value="${d.account.id}">${esc(d.mailbox)}</option>`).join('')}</select></label>
      </div><div><button class="btn primary" ${sending.length ? '' : 'disabled'}>Send test email</button></div></form>
      <div id="s-test-out" class="small"></div>
      ${ov.main_mailbox?.needs_password ? `<div class="notice small">The password of your main mailbox, <b>${esc(ov.main_mailbox.email)}</b>, is missing, so <b>Send reply</b> in the Inbox can't send. Type it again below, under “Answer replies from inside ${APP}”.</div>` : ''}
      <details class="sd" ${ov.main_mailbox?.needs_password ? 'open' : ''}><summary class="small muted">Answer replies from inside ${APP} (optional)</summary>
        <p class="small muted">Without this, the Inbox opens each reply in Outlook for you. To press <b>Send reply</b> in ${APP} instead, connect your main mailbox. It's used only for those replies and never read. Microsoft 365 turns off password sign-in for SMTP by default from the end of December 2026; your admin can turn it back on for this mailbox.</p>
        <form class="form" id="s-main" autocomplete="off"><div class="row">
          <label>Email on ${esc(ov.main_domain)}<input name="email" type="email" value="${esc(ov.main_mailbox?.email || '')}" placeholder="you@${esc(ov.main_domain)}"></label>
          <label>Password${ov.main_mailbox ? ' (leave empty to keep it)' : ''}<input name="password" type="password" autocomplete="new-password"></label>
          <label>Hosted by<select name="provider">${Object.entries(ov.main_providers).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join('')}</select></label>
        </div><div><button class="btn">Connect and test</button></div></form>
        <div id="s-main-out" class="small"></div></details>
    </div>` : ''}

    ${sending.length ? `<div class="card"><div class="card-head"><h2>Sending today</h2><div class="spacer"></div>${sending.length > 1 ? '<button class="btn sm" id="rebalance" title="Spread the queued emails over every sending subdomain, new ones included">Rebalance queue</button>' : ''}</div><div class="table-wrap"><table><thead><tr><th>Sender</th><th>DNS</th><th>Sent today</th><th>Queued</th><th>Status</th><th></th></tr></thead><tbody>
      ${sending.map((d) => `<tr><td><b>${esc(d.mailbox)}</b></td><td>${healthBadge(d.health)}</td>
        <td>${d.account.sent_today} of ${d.account.allowance}${warmupText(d.account.warmup)}<div class="load"><span style="width:${Math.min(100, (d.account.sent_today / Math.max(1, d.account.allowance)) * 100)}%;background:var(--accent)"></span></div></td>
        <td>${d.account.queued}</td>
        <td class="small">${sendState(d)}</td>
        <td><div class="row-actions">${d.account.paused ? `<button class="btn sm" data-action="resume-acc" data-id="${d.account.id}">Resume</button>` : `<button class="btn sm" data-action="pause-acc" data-id="${d.account.id}">Pause</button>`}
          ${d.account.warmup?.on ? `<button class="btn sm" data-action="warmup-acc" data-on="0" data-id="${d.account.id}">Stop warm-up</button>` : `<button class="btn sm" data-action="warmup-acc" data-on="1" data-id="${d.account.id}">Warm up</button>`}</div></td></tr>`).join('')}
      </tbody></table></div><p class="small">Replies go to <b>${esc(srv.reply_to)}</b>${srv.forward_effective ? `; the ones that need you are forwarded right away to <b>${esc(srv.forward_effective)}</b>, in the same email chain` : ''}.${ov.main_mailbox ? ` Manual replies from ${APP} go out from <b>${esc(ov.main_mailbox.email)}</b>.` : ''}</p></div>` : ''}
    ${ov.pace ? paceCard(ov.pace) : ''}`;

  if (ov.lock && !ov.lock.open) $$('#s1 :is(input,select,textarea,button), #s-main :is(input,select,textarea,button), #s-pace :is(input,select,button), #dns-mode input').forEach((el) => { el.disabled = true; });
  onRebalance(renderSetup);
  $('#renew-keys')?.addEventListener('click', () => run(async () => {
    if (!confirm('Make new DKIM keys for the sending domains whose keys can\'t be opened? You then add their new DNS records.')) return;
    const r = await api('POST', '/setup/renew-keys'); toast(`New keys for ${r.renewed.length} domain${r.renewed.length === 1 ? '' : 's'}`); renderSetup();
  }));
  $('#lock-now')?.addEventListener('click', () => run(async () => { await api('POST', '/setup/lock'); toast('Email setup locked'); renderSetup(); }));
  $('#unlock')?.addEventListener('submit', (e) => run(async () => {
    e.preventDefault();
    await api('POST', '/setup/unlock', { password: e.target.password.value });
    toast(`Unlocked for ${ov.lock.unlock_minutes} minutes`); renderSetup();
  }));
  $$('#dns-mode input').forEach((el) => el.addEventListener('change', () => run(async () => {
    await api('PUT', '/settings', { dns_mode: el.value });
    toast(el.value === 'kokal' ? `${APP} answers DNS for your subdomains` : 'Add every record at your DNS host');
    renderSetup();
  })));
  const showPlan = () => {
    const n = Number($('#s-count').value), p = sendingPlan(n, 1000, ov.pace);
    $$('.seg button').forEach((b) => b.setAttribute('aria-checked', String(Number(b.dataset.n) === n)));
    const fig = (l, v, h) => `<div><span>${l}</span><b>${v}</b><span>${h}</span></div>`;
    $('#s-plan').innerHTML = fig('First 1,000 emails', `${p.firstDays} working days`, 'while the subdomains warm up')
      + fig('Once warmed up', `${p.perDay.toLocaleString()} a day`, `after about ${p.weeks} weeks`)
      + fig('1,000 contacts then take', p.warmDays === 1 ? 'a day' : `${p.warmDays} days`, `with ${n} ${n === 1 ? 'subdomain' : 'subdomains'}`);
  };
  $$('.seg button').forEach((b) => b.addEventListener('click', () => { $('#s-count').value = b.dataset.n; showPlan(); }));
  showPlan();
  $('#s-pdf')?.addEventListener('click', () => run(async () => {
    const r = await saveFile(`DNS settings ${ov.main_domain}.pdf`, dnsPdf(ov, { brand: APP, color: BRAND.color }), 'application/pdf');
    if (r !== false) toast('PDF ready');
  }));
  $('#s1').addEventListener('submit', (e) => run(async () => {
    e.preventDefault();
    const b = Object.fromEntries(new FormData(e.target));
    b.timezone = tz;
    if (b.bounce_pause_rate !== st.bounce_pause_rate) await api('PUT', '/settings', { bounce_pause_rate: b.bounce_pause_rate });
    delete b.bounce_pause_rate;
    await api('POST', '/setup/domains', b);
    toast('DNS settings ready'); cache.accounts = null; route();
  }));
  $('#s-check')?.addEventListener('click', () => run(async () => {
    $('#s-check').disabled = true; $('#s-check-out').textContent = 'Checking DNS, reverse DNS, blocklists and port 25…';
    await api('POST', '/setup/check');
    await route();
  }));
  $('#s-test')?.addEventListener('submit', (e) => run(async () => {
    e.preventDefault();
    const btn = e.target.querySelector('button');
    btn.disabled = true; $('#s-test-out').textContent = 'Sending…';
    try {
      const r = await api('POST', '/setup/test', Object.fromEntries(new FormData(e.target)));
      $('#s-test-out').innerHTML = `<span class="ok">Delivered to ${esc(r.mx || 'their mail server')}</span> from ${esc(r.from)}. Check the inbox (and junk folder) of ${esc(r.to)}, then reply to it: the reply shows up in ${APP}'s Inbox.`;
    } catch (err) { $('#s-test-out').innerHTML = `<span class="err">${esc(err.message)}</span>`; } finally { btn.disabled = false; }
  }));
  $('#s-inbox-test')?.addEventListener('click', () => run(async () => {
    const btn = $('#s-inbox-test'); btn.disabled = true;
    let r = await api('POST', '/setup/test-inbox');
    $('#s-inbox-out').innerHTML = inboxTestText(r.inbox_test);
    for (let i = 0; i < 20 && r.inbox_test && r.inbox_test.state !== 'done' && r.inbox_test.state !== 'failed'; i++) {
      await new Promise((ok) => setTimeout(ok, 3000));
      r = await GET('/setup');
      if (!$('#s-inbox-out')) return;
      $('#s-inbox-out').innerHTML = inboxTestText(r.inbox_test, true);
    }
    btn.disabled = false;
  }));
  const pf = $('#s-pace');
  if (pf) {
    const sync = () => {
      const p = ov.pace.presets[pf.elements.preset.value];
      const custom = pf.elements.preset.value === 'custom';
      for (const k of ['daily_limit', 'min_delay_sec', 'max_delay_sec']) { pf.elements[k].disabled = !custom || (ov.lock && !ov.lock.open); if (p) pf.elements[k].value = p[k]; }
      pf.elements.warmup_enabled.disabled = !custom || (ov.lock && !ov.lock.open);
      if (p) pf.elements.warmup_enabled.checked = true;
    };
    pf.elements.preset.addEventListener('change', sync);
    sync();
    pf.addEventListener('submit', (e) => run(async () => {
      e.preventDefault();
      const f = pf.elements;
      const body = { preset: f.preset.value, resume_after_minutes: Number(f.resume_after_minutes.value), send_gap_sec: Number(f.send_gap_sec.value) };
      if (body.preset === 'custom') Object.assign(body, { daily_limit: f.daily_limit.value, min_delay_sec: f.min_delay_sec.value, max_delay_sec: f.max_delay_sec.value, warmup_enabled: f.warmup_enabled.checked });
      if (body.preset === 'custom' && !f.warmup_enabled.checked && !confirm('Turn off warm-up? New subdomains that send at full speed from day one often land in spam.')) return;
      await api('POST', '/setup/pace', body);
      toast('Sending pace saved for every sending subdomain'); cache.accounts = null; renderSetup();
    }));
  }
  $('#s-main')?.addEventListener('submit', (e) => run(async () => {
    e.preventDefault();
    const b = Object.fromEntries(new FormData(e.target));
    b.timezone = tz;
    const r = await api('POST', '/setup/main-mailbox', b);
    cache.accounts = null;
    $('#s-main-out').innerHTML = r.test.smtp === 'ok' ? '<span class="ok">Connected. Send reply in the Inbox now sends from this mailbox.</span>' : `<span class="err">${esc(r.test.smtp)}</span>`;
  }));
}

// ------------------------------------------------------------------ settings
const PRESETS = {
  gmail: { smtp_host: 'smtp.gmail.com', smtp_port: 465, smtp_secure: true, imap_host: 'imap.gmail.com', imap_port: 993, imap_secure: true, speed: 'balanced', note: 'Use an App Password (Google Account → Security → App passwords). Google Workspace: daily limit ~2,000.' },
  outlook: { smtp_host: 'smtp.office365.com', smtp_port: 587, smtp_secure: false, imap_host: 'outlook.office365.com', imap_port: 993, imap_secure: true, speed: 'outlook-safe', note: 'SMTP AUTH must be enabled for the mailbox in Microsoft 365 admin. Outlook-safe speed applied.' },
  hostinger: { smtp_host: 'smtp.hostinger.com', smtp_port: 465, smtp_secure: true, imap_host: 'imap.hostinger.com', imap_port: 993, imap_secure: true, speed: 'outlook-safe', note: 'Use the mailbox address and its password from hPanel → Emails. If a domain uses Hostinger nameservers, its SPF, DKIM and MX records are added automatically.' },
  zoho: { smtp_host: 'smtp.zoho.com', smtp_port: 465, smtp_secure: true, imap_host: 'imap.zoho.com', imap_port: 993, imap_secure: true, note: 'Use an app-specific password if 2FA is on.' },
  custom: { note: '' },
};

// Settings → Updates: the server's updater does the work (deploy/updater.sh); this card asks it.
let updatePoll = null;
async function renderUpdates() {
  const box = $('#updates-card');
  if (!box) return;
  let u;
  try { u = await GET('/updates'); } catch { box.innerHTML = ''; return; }
  if (!u.available) { box.innerHTML = ''; return; }
  const short = (v) => (v ? v.slice(0, 7) : 'unknown');
  const busy = !!u.requested || u.state === 'updating';
  const line = u.requested === 'check' ? 'Looking for a new version…'
    : busy ? `Updating to ${short(u.latest)}… A backup is taken first. ${APP} restarts by itself in a minute or two.`
    : u.state === 'failed' ? `<span class="err">${esc(u.message || 'The last update did not finish.')}</span>`
    : u.newer ? `A new version is ready: <b>${short(u.latest)}</b>.`
    : u.latest ? 'You have the newest version.' : '';
  box.innerHTML = `<div class="card"><h2>Updates</h2>
    <p class="small muted">Version <b>${short(u.installed)}</b>${u.ref ? ` from <code>${esc(u.ref)}</code>` : ''}${u.at ? `, checked ${new Date(u.at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}` : ''}.</p>
    <p class="small">${line}</p>
    <div class="toolbar"><button class="btn primary" id="up-now" ${busy || !u.newer ? 'disabled' : ''}>Update now</button>
      <button class="btn" id="up-check" ${busy ? 'disabled' : ''}>Check for updates</button></div>
    <label class="check small"><input type="checkbox" id="up-auto" ${u.auto ? 'checked' : ''}> Update by itself every night at 03:30. A backup is taken first; your settings and data are kept.</label></div>`;
  const ask = (kind) => run(async () => { await api('POST', `/updates/${kind}`); await renderUpdates(); });
  $('#up-now').addEventListener('click', () => ask('update'));
  $('#up-check').addEventListener('click', () => ask('check'));
  $('#up-auto').addEventListener('change', (e) => run(async () => {
    await api('PUT', '/updates/auto', { auto: e.target.checked });
    toast(e.target.checked ? 'Updates every night' : 'Updates only when you press Update now');
  }));
  if (busy) watchUpdate();
}
/** While an update runs, look again every few seconds (the CRM is briefly offline while it restarts). */
function watchUpdate() {
  clearTimeout(updatePoll);
  renderUpdatesSoon();
}
function renderUpdatesSoon() {
  updatePoll = setTimeout(async () => {
    if (!$('#updates-card')) return;
    let u = null;
    try { u = await GET('/updates'); } catch { /* restarting */ }
    if (!u || u.requested || u.state === 'updating') return renderUpdatesSoon();
    if (u.state === 'done' && !u.newer) toast('Updated. Reload the page to use the new version.');
    renderUpdates();
  }, 4000);
}

/** Settings → Technician: lives on the server, checks every 5 minutes, fixes what is safe, emails admins the rest. */
/** Server commands (Settings → Health checks): a fixed list the technician or an admin may run on the server. */
/** Settings → Health checks → Server commands: what runs on the server (the last "List" result), each with Delete. */
function deleteSection(c) {
  const last = c.results.find((r) => r.command === 'projects' && r.ok);
  const head = `<h3 class="small">Delete from this server</h3>
    <p class="small muted">Another Kokal project (its containers, data and websites), a website, or a stopped container. A project's data and websites are backed up first, to /var/backups/kokal/deleted. The CRM itself is never deleted from here.</p>
    <button class="btn sm" data-cmd="projects" ${c.waiting ? 'disabled' : ''}>${last ? 'List again' : 'List projects, websites and containers'}</button>`;
  if (!last) return head;
  const rows = String(last.output || '').split('\n').map((l) => l.split('\t')).filter((x) => x.length > 2);
  const btn = (cmd, name) => `<button class="btn sm danger" data-del="${cmd}" data-name="${esc(name)}" ${c.waiting ? 'disabled' : ''}>Delete</button>`;
  const projects = rows.filter((x) => x[0] === 'project');
  const sites = rows.filter((x) => x[0] === 'site');
  const boxes = rows.filter((x) => x[0] === 'container');
  return `${head} <span class="small muted">as of ${esc(new Date(last.done_at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }))}</span>
    <div class="table-wrap"><table><thead><tr><th>Project</th><th>Containers</th><th>Data volumes</th><th></th></tr></thead><tbody>
    ${projects.map(([, n, all, up, vols, kind]) => `<tr><td><b>${esc(n)}</b>${kind === 'crm' ? ' <span class="badge b-active">this CRM</span>' : ''}</td><td>${esc(up)} running of ${esc(all)}</td>
      <td class="small">${vols === '-' ? '<span class="muted">none</span>' : esc(vols.replace(/,/g, ', '))}</td><td style="text-align:right">${kind === 'crm' ? '<span class="small muted">protected</span>' : btn('delete-project', n)}</td></tr>`).join('') || '<tr><td colspan="4" class="muted">None.</td></tr>'}
    </tbody></table></div>
    <div class="table-wrap"><table><thead><tr><th>Website file</th><th>Addresses</th><th></th></tr></thead><tbody>
    ${sites.map(([, f, hosts]) => `<tr><td><b>${esc(f)}</b></td><td class="small">${esc(hosts.replace(/,/g, ', '))}</td><td style="text-align:right">${btn('delete-site', f)}</td></tr>`).join('') || `<tr><td colspan="3" class="muted">No other websites. The CRM's own is part of the CRM.</td></tr>`}
    </tbody></table></div>
    ${boxes.length ? `<div class="table-wrap"><table><thead><tr><th>Stopped container</th><th>Status</th><th>Project</th><th></th></tr></thead><tbody>
    ${boxes.map(([, n, st, p]) => `<tr><td><b>${esc(n)}</b></td><td class="small">${esc(st)}</td><td class="small">${p === '-' ? '' : esc(p)}</td><td style="text-align:right">${btn('delete-container', n)}</td></tr>`).join('')}
    </tbody></table></div>` : ''}`;
}

async function renderCommands(after) {
  const box = $('#cmd-card');
  if (!box) return;
  let c;
  try { c = await GET('/server/commands'); } catch { box.innerHTML = ''; return; }
  if (!c.available) { box.innerHTML = '<h3 class="small">Server commands</h3><p class="small muted">Run the install line on the server once to switch these on.</p>'; return; }
  const when = (t) => (t ? new Date(t).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '');
  const label = (n) => c.commands[n]?.label || n;
  box.innerHTML = `<h3 class="small">Server commands</h3>
    <p class="small muted">A fixed list the technician runs by itself when needed, and you can run here. Never a free terminal: nothing here turns the firewall off, opens ports or changes sending speed. Only you can delete, below; the technician never does.</p>
    ${c.waiting ? '<p class="small"><span class="badge b-queued">running</span> The server is running a command. Results show here in a few seconds.</p>' : ''}
    <div class="toolbar" style="flex-wrap:wrap">${Object.entries(c.commands).filter(([k, v]) => !v.args && k !== 'projects').map(([k, v]) => `<button class="btn sm" data-cmd="${k}" title="${esc(v.text)}" ${c.waiting ? 'disabled' : ''}>${esc(v.label)}</button>`).join('')}</div>
    <form class="form" id="cmd-share"><div class="row"><label>CRM's CPUs<input name="cpus" value="1" inputmode="decimal"></label><label>Memory<input name="mem" value="512m"></label></div><div><button class="btn sm" ${c.waiting ? 'disabled' : ''}>Change the CRM's share</button>
      <button class="btn sm" type="button" data-cmd="logs" data-args="kokal" ${c.waiting ? 'disabled' : ''}>CRM logs</button> <button class="btn sm" type="button" data-cmd="logs" data-args="caddy" ${c.waiting ? 'disabled' : ''}>Caddy logs</button></div></form>
    <h3 class="small">Install an app</h3>
    <p class="small muted">On this server, in its own share, behind Caddy (HTTPS). <b>Mailflare</b>: email, calendar and drive; the CRM keeps port 25 and passes its mail on. <b>OpenClaw</b>: an AI assistant on Telegram, WhatsApp and more. Point the address at this server first.</p>
    <form class="form" id="cmd-app"><div class="row"><label>App<select name="app"><option value="mailflare">Mailflare</option><option value="openclaw">OpenClaw</option></select></label>
      <label>Address<input name="host" placeholder="mail.example.com" required></label><label data-mf>Mail domain <span class="muted">(optional)</span><input name="dom" placeholder="example.com"></label></div>
      <div><button class="btn sm" ${c.waiting ? 'disabled' : ''}>Install</button> <span class="small muted">The result, with the next steps, shows below.</span></div></form>
    ${deleteSection(c)}
    ${c.results.length ? `<ul class="small">${c.results.slice(0, 8).map((r) => `<li><details><summary>${r.ok ? '<span class="badge b-replied">done</span>' : '<span class="badge b-bounced">failed</span>'} ${esc(label(r.command))}${r.args.trim() ? ` ${esc(r.args.trim())}` : ''} · ${esc(when(r.done_at))}</summary><pre class="small" style="white-space:pre-wrap;max-height:260px;overflow:auto">${esc(r.output || '')}</pre></details></li>`).join('')}</ul>` : ''}`;
  const ask = (command, args = []) => run(async () => {
    await api('POST', '/server/commands', { command, args });
    toast(`${label(command)}: sent to the server.`);
    await renderCommands();
    setTimeout(() => renderCommands(), 6000);
  });
  $$('#cmd-card [data-cmd]').forEach((b) => b.addEventListener('click', () => ask(b.dataset.cmd, b.dataset.args ? [b.dataset.args] : [])));
  $('#cmd-share').addEventListener('submit', (e) => { e.preventDefault(); ask('set-share', [e.target.elements.cpus.value, e.target.elements.mem.value]); });
  const appForm = $('#cmd-app');
  const mf = () => { $('[data-mf]', appForm).hidden = appForm.elements.app.value !== 'mailflare'; };
  appForm.elements.app.addEventListener('change', mf); mf();
  appForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const el = appForm.elements;
    ask('install-app', [el.app.value, el.host.value.trim(), el.app.value === 'mailflare' ? el.dom.value.trim() : ''].filter(Boolean));
  });
  $$('#cmd-card [data-del]').forEach((b) => b.addEventListener('click', () => run(async () => {
    const what = { 'delete-project': `the project ${b.dataset.name}: its containers, its data volumes (backed up first) and its websites`,
      'delete-site': `the website ${b.dataset.name} (the app behind it keeps running)`, 'delete-container': `the stopped container ${b.dataset.name}` }[b.dataset.del];
    const typed = prompt(`Delete ${what}?\n\nThis can't be undone from here. Type ${b.dataset.name} to confirm.`);
    if (typed == null) return;
    if (typed.trim() !== b.dataset.name) { toast('The name didn\'t match. Nothing was deleted.', true); return; }
    await api('POST', '/server/commands', { command: b.dataset.del, args: [b.dataset.name], confirm: typed.trim() });
    toast(`${label(b.dataset.del)}: sent to the server.`);
    await renderCommands();
    setTimeout(() => renderCommands(), 6000);
  })));
  if (after) after();
}

async function renderHealthCard(newKey = '', rep = null) {
  const box = $('#health-card');
  if (!box) return;
  let h;
  try { [h, rep] = await Promise.all([GET('/health-key'), rep ? Promise.resolve(rep) : GET('/health-report').catch(() => null)]); } catch { box.innerHTML = ''; return; }
  const when = (t) => (t ? new Date(t).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : 'never');
  const t = rep?.technician || { actions: [], problems: [] };
  const list = rep?.problems || [];
  const wd = rep?.server?.watchdog;
  box.innerHTML = `<div class="card"><h2>Technician</h2>
    <p class="small muted">It runs on your server every 5 minutes. It checks the server's rules first (port 25 out from the server and from the CRM, port 25 in, the firewall, the gap between emails), then Caddy and every website it serves (HTTPS, the app behind it, certificates), the app, disk, memory, backups, the send queue, paused senders, bounces, DNS records and the reply inbox. It fixes what is safe to fix and emails your admins about the rest. It never changes your sending speed, warm-up or settings.</p>
    <p class="small">Last check: <b>${when(t.last_round)}</b>. Server watchdog: ${wd ? `last ran ${when(wd.at)}` : '<span class="err">not seen yet. It is installed with the next update.</span>'}</p>
    ${rep?.server_rules?.length ? `<h3 class="small">Server rules (checked first)</h3><ul class="small">${rep.server_rules.map((r) => `<li class="${r.ok ? '' : 'err'}">${r.ok ? '<span class="badge b-replied">ok</span>' : '<span class="badge b-bounced">broken</span>'} ${esc(r.text)}</li>`).join('')}</ul>` : ''}
    ${wd?.containers?.length ? `<h3 class="small">Projects on this server (each has its own share)</h3><div class="table-wrap"><table><thead><tr><th>Container</th><th>CPU share</th><th>CPU now</th><th>Memory now / share</th></tr></thead><tbody>${wd.containers.map((c) => `<tr><td>${esc(c.name)}</td><td>${c.cpus ? `${c.cpus} CPU` : 'no limit'}</td><td>${esc(c.cpu_pct)}</td><td class="${parseFloat(c.mem_pct) > 90 ? 'err' : ''}">${esc(c.mem)} (${esc(c.mem_pct)})</td></tr>`).join('')}</tbody></table></div>` : ''}
    ${wd?.caddy?.sites?.length ? `<h3 class="small">Websites (Caddy${wd.caddy.config === 'invalid' ? ': <span class="err">settings don\'t load</span>' : ''})</h3><ul class="small">${wd.caddy.sites.map((x) => `<li class="${x.https === 'down' ? 'err' : ''}">${x.https === 'ok' ? '<span class="badge b-replied">ok</span>' : '<span class="badge b-bounced">down</span>'} <b>${esc(x.host)}</b>${x.app === 'down' ? ': its app doesn\'t answer' : ''}${x.cert_days != null ? ` · certificate ${x.cert_days} days left` : ''}</li>`).join('')}</ul>` : ''}
    ${list.filter((p) => !p.text.startsWith('Server rule: ')).length ? `<h3 class="small">Other problems</h3><ul class="small">${list.filter((p) => !p.text.startsWith('Server rule: ')).map((p) => `<li class="${p.level === 'urgent' ? 'err' : ''}">${esc(p.text)}</li>`).join('')}</ul>` : rep && !list.length ? '<p class="small"><span class="badge b-replied">all well</span></p>' : ''}
    ${t.actions.length ? `<details class="sd"><summary class="small muted">What it did (${t.actions.length})</summary><ul class="small">${t.actions.map((a) => `<li>${esc(when(a.at))}: ${a.fixed ? '<span class="badge b-replied">fixed</span> ' : ''}${esc(a.text)}</li>`).join('')}</ul></details>` : ''}
    <div class="toolbar"><button class="btn" id="tech-now">Check now</button></div>
    <div id="tech-ai"></div>
    <div id="cmd-card"></div>
    <h3 class="small">Fix DNS records by itself</h3>
    ${t.dns_fix ? `<p class="small">It adds missing DNS records at Hostinger for your sending subdomains. It never edits or deletes a record. <button class="link" id="tech-dns-off">Stop</button></p>`
    : `<p class="small muted">Give it a Hostinger API token (hPanel → Account → API) and it adds missing records at Hostinger by itself. Without one, it tells you which records are missing.</p>
      <form class="form" id="tech-dns" autocomplete="off"><div class="row"><label>Hostinger API token<input name="token" type="password" autocomplete="off"></label></div><div><button class="btn">Save token</button></div></form>`}
    <details class="sd"><summary class="small muted">Read the report from outside (optional)</summary>
      <p class="small">${h.on ? `Health key made ${when(h.made_at)}. Last read ${when(h.last_read_at)}.` : 'A health key lets another tool read this report at /api/health without signing in. It can only read.'}</p>
      ${newKey ? `<div class="notice small">Copy this key now. It isn't shown again:<br><code style="overflow-wrap:anywhere">${esc(newKey)}</code>
        <div><button class="btn sm" data-action="copy" data-v="${esc(newKey)}">Copy</button></div>
        Send it as <code>Authorization: Bearer &lt;key&gt;</code> to <code>${esc(location.origin)}/api/health</code>.</div>` : ''}
      <div class="toolbar"><button class="btn sm" id="hk-make">${h.on ? 'Make a new key' : 'Make a health key'}</button>${h.on ? '<button class="btn sm" id="hk-drop">Turn off</button>' : ''}</div></details></div>`;
  renderCommands();
  renderTechAi();
  $('#tech-now').addEventListener('click', (e) => run(async () => {
    e.target.disabled = true; e.target.textContent = 'Checking…';
    renderHealthCard('', await api('POST', '/technician/round'));
  }));
  $('#tech-dns')?.addEventListener('submit', (e) => run(async () => {
    e.preventDefault();
    await api('POST', '/technician/dns-token', { token: e.target.elements.token.value });
    toast('Saved. The technician adds missing DNS records at Hostinger from now on.'); renderHealthCard();
  }));
  $('#tech-dns-off')?.addEventListener('click', () => run(async () => { await api('DELETE', '/technician/dns-token'); renderHealthCard(); }));
  $('#hk-make').addEventListener('click', () => run(async () => {
    if (h.on && !confirm('Make a new key? The old one stops working.')) return;
    const r = await api('POST', '/health-key');
    renderHealthCard(r.key);
  }));
  $('#hk-drop')?.addEventListener('click', () => run(async () => {
    if (!confirm('Turn off the health key? It stops working.')) return;
    await api('DELETE', '/health-key'); renderHealthCard();
  }));
}

// ------------------------------------------------------------------ AI (src/ai/*): connection, chats, sales bot
const aiHint = (err) => (err?.code === 'KOKAL_NO_AI' || /Connect an AI model/.test(err?.message || '') ? new Error(`${err.message} An admin pastes the key there once.`) : err);
const AI_SCORE = { hot: ['Hot lead', 'b-replied'], warm: ['Warm', 'b-opened'], cold: ['Cold', 'b-queued'], not_interested: ['Not interested', 'b-bounced'] };
const aiScoreBadge = (x) => (x.ai_score && AI_SCORE[x.ai_score] ? ` <span class="badge ${AI_SCORE[x.ai_score][1]}" title="${esc(x.ai_reason || 'Scored by the sales bot')}">${AI_SCORE[x.ai_score][0]}</span> ` : '');

async function renderAiCard() {
  const box = $('#ai-card');
  if (!box) return;
  let a;
  try { a = await GET('/ai'); } catch { box.innerHTML = ''; return; }
  const svc = (id) => a.services.find((x) => x.id === id) || a.services[0];
  box.innerHTML = `<div class="card"><div class="card-head"><h2>AI</h2>${a.connected ? '<span class="badge b-replied">connected</span>' : '<span class="badge">not connected</span>'}</div>
    <p class="small muted">One AI connection for the whole CRM: the sales bot (reply drafts, lead scores, campaign emails), the Assistant and the technician. The key is stored encrypted and never shown again.</p>
    ${a.connected ? `<div class="row ai-conn">
        <div><span class="muted small">Service</span><b>${esc(a.service_name)}</b>${a.key_type ? `<div class="sub">${esc(a.key_type)}</div>` : ''}</div>
        <div><span class="muted small">Key</span><b>${esc(a.key_hint || '')}</b></div>
        ${a.balance ? `<div><span class="muted small">Balance</span><b>${esc(a.balance)}</b></div>` : ''}</div>
      <form class="form" id="ai-model"><div class="row"><label>Model<select name="model">${a.models.map((m) => `<option ${m === a.model ? 'selected' : ''}>${esc(m)}</option>`).join('')}</select></label></div>
        <div><button class="btn">Use this model</button> <button class="btn" type="button" id="ai-change">Change key</button> <button class="btn danger" type="button" id="ai-off">Disconnect</button></div></form>`
    : ''}
    <form class="form ${a.connected ? 'hidden' : ''}" id="ai-connect" autocomplete="off">
      <div class="row"><label>Service<select name="service">${a.services.map((x) => `<option value="${x.id}" ${x.id === (a.service || 'scalemax') ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select></label>
        <label>API key<input name="key" type="password" autocomplete="off" required placeholder="Paste the key"></label></div>
      <p class="small muted" id="ai-blurb"></p>
      <div><button class="btn primary">Check and connect</button> <span class="small muted">It checks the key, lists the models it can call and picks the best one.</span></div></form>
    <h3 class="small">Sales bot</h3>
    <form class="form" id="ai-sales">
      <label>What your company sells <span class="small muted">(used for emails, drafts and scores)</span><textarea name="company_pitch" rows="3" maxlength="2000" placeholder="e.g. Asset-based trucking across the US Midwest: dry van and reefer, 24/7 dispatch, quotes within an hour.">${esc(a.company_pitch)}</textarea></label>
      <label class="check"><input type="checkbox" name="auto_score" ${a.auto_score ? 'checked' : ''}> <span>Score new replies (hot, warm, cold, not interested) and draft an answer by itself. Nothing is sent without you.</span></label>
      <div><button class="btn">Save</button></div></form></div>`;
  const f = $('#ai-connect');
  const blurb = () => { const x = svc(f.service.value); $('#ai-blurb').innerHTML = `${esc(x.blurb || '')}${x.keyUrl ? ` · <a href="${esc(x.keyUrl)}" target="_blank" rel="noopener">Get a key</a>` : ''}`; };
  f.service.addEventListener('change', blurb); blurb();
  f.addEventListener('submit', (e) => run(async () => {
    e.preventDefault();
    const b = f.querySelector('button.primary');
    b.disabled = true; b.textContent = 'Checking…';
    try { const r = await api('PUT', '/ai/connect', { service: f.service.value, key: f.key.value }); toast(`Connected to ${r.service_name}: ${r.model}.`); renderAiCard(); renderTechAi(); } finally { b.disabled = false; b.textContent = 'Check and connect'; }
  }));
  $('#ai-model')?.addEventListener('submit', (e) => run(async () => { e.preventDefault(); await api('PUT', '/ai/model', { model: e.target.elements.model.value }); toast('Saved'); renderAiCard(); }));
  $('#ai-change')?.addEventListener('click', () => { f.classList.remove('hidden'); f.key.focus(); });
  $('#ai-off')?.addEventListener('click', () => run(async () => { if (!confirm('Disconnect the AI? The sales bot, the Assistant and the AI technician stop until a key is added again.')) return; await api('DELETE', '/ai'); renderAiCard(); renderTechAi(); }));
  $('#ai-sales').addEventListener('submit', (e) => run(async () => {
    e.preventDefault();
    await api('PUT', '/ai/settings', { company_pitch: e.target.elements.company_pitch.value, auto_score: e.target.elements.auto_score.checked });
    toast('Saved');
  }));
}

// A chat with the AI (technician or assistant): messages, and a card for every command or change it wants to make.
const ACTION_TITLE = {
  server_run_command: (x) => `$ ${x.command}`, server_read_file: (x) => `Read ${x.path}`, health_report: () => 'Read the health report',
  query_crm: (x) => `Look up: ${x.sql}`, draft_reply: (x) => `Draft an answer to reply #${x.inbound_id}`, score_lead: (x) => `Score the lead in reply #${x.inbound_id}`,
  write_email: (x) => `Write an email: ${x.brief || ''}`, create_list: (x) => `Make the list “${x.name}” (${(x.contact_ids || []).length} contacts)`,
  add_to_campaign: (x) => `Queue campaign #${x.campaign_id} for ${(x.contact_ids || []).length} contacts`, update_contact: (x) => `Change contact #${x.contact_id}`,
};
const ACTION_STATE = { pending: ['waiting for you', 'b-queued'], running: ['running', 'b-queued'], done: ['done', 'b-replied'], denied: ['declined', 'b-bounced'], refused: ['refused', 'b-bounced'], failed: ['failed', 'b-bounced'] };
const RISK_TEXT = { read: 'reads only', write: 'makes a change', destructive: 'destructive', blocked: 'never allowed' };
const chatText = (t) => esc(t).replace(/```(?:\w+)?\n?([\s\S]*?)```/g, '<pre>$1</pre>').replace(/`([^`\n]+)`/g, '<code>$1</code>').replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>');

async function mountChat(box, kind, { intro = '', placeholder = 'Ask something', starters = [] } = {}) {
  let t;
  let timer;
  const draw = () => {
    const keep = $('textarea', box)?.value || '';
    box.innerHTML = `<div class="chat">
      <div class="chat-log">${t.items.length ? '' : `<p class="small muted">${intro}</p>${starters.length ? `<div class="chips">${starters.map((x) => `<button type="button" class="chip" data-start="${esc(x)}">${esc(x)}</button>`).join('')}</div>` : ''}`}
      ${t.items.map((x) => (x.type === 'text' ? `<div class="msg ${x.role}">${chatText(x.text)}</div>` : `<div class="act act-${x.status} ${x.risk === 'destructive' ? 'act-danger' : ''}">
        <div class="act-head"><code>${esc((ACTION_TITLE[x.name] || ((y) => `${x.name} ${JSON.stringify(y)}`))(x.input || {}))}</code>
          <span class="badge ${ACTION_STATE[x.status]?.[1] || ''}">${ACTION_STATE[x.status]?.[0] || esc(x.status)}</span>${x.risk ? ` <span class="small muted">${RISK_TEXT[x.risk] || ''}</span>` : ''}</div>
        ${x.status === 'refused' && x.reason ? `<div class="small err">${esc(x.reason)}</div>` : x.status === 'pending' && x.reason ? `<div class="small muted">${esc(x.reason)}</div>` : ''}
        ${x.status === 'pending' ? `<div class="act-btns"><button class="btn sm primary" data-ok="${x.id}" data-risk="${x.risk}">${x.risk === 'destructive' ? 'Approve (destructive)' : 'Approve'}</button><button class="btn sm" data-no="${x.id}">Decline</button></div>` : ''}
        ${x.note ? `<div class="small muted">${esc(x.note)}</div>` : ''}
        ${x.result ? `<details><summary class="small muted">Output</summary><pre class="small">${esc(x.result)}</pre></details>` : ''}</div>`)).join('')}
      ${t.status === 'running' ? '<div class="msg assistant muted small">Working…</div>' : ''}
      ${t.status === 'error' ? `<div class="notice small err">${esc(t.error || 'Something went wrong.')} Send a message to try again.</div>` : ''}</div>
      <form class="chat-in"><textarea name="text" rows="2" placeholder="${esc(placeholder)}" ${t.status === 'running' ? 'disabled' : ''}>${esc(keep)}</textarea>
        <div class="chat-btns"><button class="btn primary" ${t.status === 'running' ? 'disabled' : ''}>Send</button><button class="btn sm link" type="button" data-new>New chat</button></div></form></div>`;
    const log = $('.chat-log', box); log.scrollTop = log.scrollHeight;
    const form = $('form', box);
    const send = (text) => run(async () => {
      if (!text.trim()) return;
      try { t = await api('POST', `/ai/chat/${kind}`, { text }); } catch (err) { throw aiHint(err); }
      form.elements.text.value = ''; draw(); follow();
    });
    form.addEventListener('submit', (e) => { e.preventDefault(); send(form.elements.text.value); });
    form.elements.text.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(form.elements.text.value); } });
    $$('[data-start]', box).forEach((b) => b.addEventListener('click', () => send(b.dataset.start)));
    $('[data-new]', box).addEventListener('click', () => run(async () => { t = await api('POST', `/ai/chat/${kind}/new`); draw(); }));
    $$('[data-ok]', box).forEach((b) => b.addEventListener('click', () => run(async () => {
      const destructive = b.dataset.risk === 'destructive';
      if (destructive && !confirm('This one is destructive. Run it?')) return;
      b.disabled = true; b.textContent = 'Running…';
      t = await api('POST', `/ai/actions/${b.dataset.ok}`, { approve: true, confirm: destructive }); draw(); follow();
    })));
    $$('[data-no]', box).forEach((b) => b.addEventListener('click', () => run(async () => {
      const note = prompt('Decline. Anything to tell it? (optional)', '');
      if (note == null) return;
      t = await api('POST', `/ai/actions/${b.dataset.no}`, { approve: false, note }); draw(); follow();
    })));
  };
  const follow = () => {
    clearTimeout(timer);
    if (t.status !== 'running') return;
    timer = setTimeout(async () => {
      if (!box.isConnected) return;
      try { t = await GET(`/ai/chat/${kind}`); } catch { return; }
      draw(); follow();
    }, 1500);
  };
  t = await GET(`/ai/chat/${kind}`);
  draw(); follow();
}

async function renderTechAi() {
  const box = $('#tech-ai');
  if (!box) return;
  let a;
  try { a = await GET('/ai'); } catch { box.innerHTML = ''; return; }
  box.innerHTML = `<h3 class="small">AI technician</h3>
    <p class="small muted">Talk to the technician: it reads the server, finds the cause and fixes it, running commands as root like a person at the terminal. New urgent problems are handed to it by itself.
      It never deletes your data or backups, turns the firewall off, opens other ports, touches the secrets file or raises the sending speed: those are refused on the server too.</p>
    ${!a.connected ? `<p class="small">Connect an AI model in <b>Settings → AI</b> above first.</p>` : `
    <form class="form" id="tech-mode"><div class="row"><label>Terminal<select name="tech_mode">${Object.entries({
      off: 'Off: it only reads the health report and advises',
      ask: 'Ask: read-only commands run, you approve every change',
      auto: 'Auto: changes run, you approve only destructive ones',
    }).map(([k, v]) => `<option value="${k}" ${a.tech_mode === k ? 'selected' : ''}>${esc(v)}</option>`).join('')}</select></label></div></form>
    ${a.terminal ? '' : '<p class="small err">The server\'s helper for this isn\'t installed yet. Press Update now above, or run the install line again on the server.</p>'}
    <div id="tech-chat"></div>`}`;
  if (!a.connected) return;
  $('#tech-mode').tech_mode.addEventListener('change', (e) => run(async () => {
    if (e.target.value === 'auto' && !confirm('Auto lets the AI make changes on the server without asking (destructive ones still ask). Turn it on?')) { e.target.value = a.tech_mode; return; }
    await api('PUT', '/ai/settings', { tech_mode: e.target.value }); a.tech_mode = e.target.value; toast('Saved');
  }));
  mountChat($('#tech-chat'), 'technician', { intro: 'Ask it anything about the server.', placeholder: 'e.g. Why aren\'t emails going out?',
    starters: ['Check the server and tell me what needs fixing', 'Why aren\'t emails going out?', 'Is port 25 open?'] });
}

async function renderAssistant() {
  const a = await GET('/ai').catch(() => ({ connected: false }));
  view.innerHTML = `<div class="head"><h1>Assistant</h1><span class="muted">asks your CRM, finds leads, writes emails and replies</span></div>
    ${a.connected ? '<div class="card"><div id="asst"></div></div>' : `<div class="card"><p>The Assistant needs an AI model. ${ME.is_admin || !ME.auth_required ? 'Connect one in <a href="#/settings">Settings → AI</a>: paste a ScaleMax, Claude, OpenAI or other key.' : 'Ask an admin to connect one in Settings → AI.'}</p></div>`}`;
  if (!a.connected) return;
  mountChat($('#asst'), 'assistant', { intro: 'It reads your contacts, companies, campaigns and replies. Changes, like making a list or queuing a campaign, wait for you to approve them.',
    placeholder: 'e.g. Who replied this week and wants a quote?',
    starters: ['Which leads are hot right now?', 'How did my campaigns do this week?', 'Find contacts in logistics who opened but didn\'t reply', 'Write a first email for freight brokers'] });
}

async function renderSettings(query = {}) {
  const [accs, s, sup, tpls, oa] = await Promise.all([accounts(true), GET('/settings'), GET('/suppressions'), templates(true), GET('/oauth').catch(() => ({ providers: [] }))]);
  // Back from "Sign in with Google / Microsoft".
  if (query.connected || query.oauth_error) {
    if (query.connected) toast(`${query.connected} is connected. It sends with warm-up, and its replies are read.`); else toast(query.oauth_error, true);
    history.replaceState(null, '', '#/settings');
  }
  view.innerHTML = `<div class="head"><h1>Settings</h1></div>
    ${ME.is_admin && (!ME.multi_company || ME.platform_admin) ? `<div class="card"><h2>Branding</h2>
      <p class="small muted">Your CRM's name, colour and logo: shown on every page, the sign-in screen and the emails it sends your team.</p>
      <form class="form" id="brf"><div class="row"><label>Name<input name="name" value="${esc(BRAND.name)}" required maxlength="40"></label>
        <label>Colour<input name="color" type="color" value="${esc(BRAND.color)}"></label></div>
        <div class="row"><label>Logo <span class="muted small">(PNG, JPG, WebP or SVG, up to 300 KB)</span><input name="logo" type="file" accept="image/png,image/jpeg,image/webp,image/svg+xml"></label>
        <div class="brand-preview">${brandMark()}<span>${esc(APP)}</span>${BRAND.logo ? '<button class="link small" type="button" id="br-nologo">Remove logo</button>' : ''}</div></div>
        <div><button class="btn">Save branding</button></div></form></div>` : ''}
    ${ME.is_admin && (!ME.multi_company || ME.platform_admin) ? '<div id="updates-card"></div>' : ''}
    ${ME.is_admin || !ME.auth_required ? '<div id="ai-card"></div>' : ''}
    ${ME.is_admin || !ME.auth_required ? '<div id="tms-card"></div>' : ''}
    ${ME.is_admin || !ME.auth_required ? '<div id="health-card"></div>' : ''}
    ${ME.user ? `<div class="card"><h2>Your account</h2><p class="small muted">${esc(ME.user.name)} · ${esc(ME.user.email)} · ${ME.is_admin ? 'admin' : 'member'} of ${esc(ME.workspace.name)}</p>
      <form class="form" id="pwf"><div class="row"><label>Current password<input type="password" name="current" autocomplete="current-password" required></label>
        <label>New password<input type="password" name="password" autocomplete="new-password" minlength="8" required></label></div>
        <div><button class="btn">Change password</button></div></form></div>` : ''}
    <div class="card"><h2>Email checks before sending</h2>
      <p class="small muted">${APP} asks each recipient's mail server whether the address exists before emailing it, without sending anything. Fewer bounces keep your sending subdomains out of spam.</p>
      <form class="form" id="vf"><label>Who gets emailed<select name="verify_before_send">${Object.entries({
        verified: 'Only addresses their mail server confirmed (fewest bounces)',
        not_invalid: "Everyone except addresses that don't exist",
        off: "Everyone: don't check",
      }).map(([k, v]) => `<option value="${k}" ${(s.verify_before_send || 'verified') === k ? 'selected' : ''}>${esc(v)}</option>`).join('')}</select></label>
      <p class="small muted">Some companies (often on Microsoft 365) accept every address, so theirs can't be confirmed. With the first choice those emails wait until you press <b>Send them anyway</b> on Contacts.</p>
      <label>When addresses are checked<select name="verify_hours">${Object.entries({
        outside: 'Outside sending hours, so port 25 is only for sending in them',
        any: 'Any time, taking turns with sending',
      }).map(([k, v]) => `<option value="${k}" ${(s.verify_hours || 'outside') === k ? 'selected' : ''}>${esc(v)}</option>`).join('')}</select></label>
      <p class="small muted">With the first choice, addresses are checked in the evening and at night, and only addresses confirmed by then are emailed in sending hours. New emails to unchecked addresses wait for that night's check.</p>
      <div><button class="btn">Save</button></div></form></div>
    <div class="card" id="hours"><div class="card-head"><h2>Sending hours</h2><span class="muted small">Your team's working hours</span></div>
      <p class="small muted">Outreach goes out only inside these hours and days, in your office's time zone. ${APP} picks the time zone from your office location, so replies come in while your team is at work.</p>
      <form class="form" id="shf">
        <div class="row">
          <label class="place-field">Office location<input name="office_location" value="${esc(s.office_location || '')}" placeholder="Start typing your city" spellcheck="false">
            <input type="hidden" name="office_location_tz" value="${esc(s.office_location_tz || '')}"></label>
          <label>Home time zone<select name="shift_timezone"><option value="${esc(s.shift_timezone || '')}">${esc(s.shift_timezone || 'Automatic')}</option></select></label>
        </div>
        <p class="small muted hint" id="sh-office"></p>
        <div class="row">
          <label>Start<input type="time" name="shift_start" value="${esc(s.shift_start)}" required></label>
          <label>End<input type="time" name="shift_end" value="${esc(s.shift_end)}" required></label>
          <label>First day<select name="shift_first_day">${DAY_NAMES.map((d, i) => `<option value="${i}" ${String(i) === s.shift_first_day ? 'selected' : ''}>${d}</option>`).join('')}</select></label>
          <label>Last day<select name="shift_last_day">${DAY_NAMES.map((d, i) => `<option value="${i}" ${String(i) === s.shift_last_day ? 'selected' : ''}>${d}</option>`).join('')}</select></label>
        </div>
        <div class="choice">
          <label class="check"><input type="radio" name="shift_by_recipient" value="0" ${s.shift_by_recipient !== '1' ? 'checked' : ''}> <span><b>In your office's time zone</b> (recommended)<br><span class="muted small">Every email goes out in your team's working day.</span></span></label>
          <label class="check"><input type="radio" name="shift_by_recipient" value="1" ${s.shift_by_recipient === '1' ? 'checked' : ''}> <span><b>In each client's own time zone</b><br><span class="muted small">The same hours, but in each company's working day, found from its office location. For clients abroad. Companies with no location get your office's.</span></span></label>
        </div>
        <p class="plan-note small" id="sh-sum"></p>
        <div><button class="btn primary">Save sending hours</button></div>
      </form>
      <div id="sh-zones"></div>
    </div>
    <div class="card"><div class="head"><h2 style="margin:0">Mailboxes</h2><div class="spacer"></div><a class="btn primary" href="#/setup">Email setup</a><button class="btn" id="add-acc">Add one by hand</button></div>
      <p class="small muted">Senders are created in <a href="#/setup">Email setup</a> from your main domain: no passwords, no server names. Edit one here only to change its speed, hours or signature.</p>
      <div class="signin-row">${oa.providers.map((p) => `<button class="btn signin signin-${p.key}" data-action="oauth-signin" data-p="${p.key}" data-ready="${p.ready ? 1 : ''}">
        ${p.key === 'google' ? '<svg viewBox="0 0 48 48" width="18" height="18"><path fill="#EA4335" d="M24 9.5c3.5 0 6.6 1.2 9 3.5l6.7-6.7C35.6 2.4 30.2 0 24 0 14.6 0 6.6 5.4 2.6 13.3l7.8 6C12.3 13.4 17.7 9.5 24 9.5z"/><path fill="#4285F4" d="M46.1 24.5c0-1.6-.1-3.1-.4-4.5H24v9h12.4c-.5 2.9-2.2 5.3-4.6 6.9l7.4 5.7c4.3-4 6.9-9.9 6.9-17.1z"/><path fill="#FBBC05" d="M10.4 28.7c-.5-1.4-.8-3-.8-4.7s.3-3.2.8-4.7l-7.8-6C.9 16.6 0 20.2 0 24s.9 7.4 2.6 10.7l7.8-6z"/><path fill="#34A853" d="M24 48c6.5 0 11.9-2.1 15.9-5.8l-7.4-5.7c-2.1 1.4-4.8 2.3-8.5 2.3-6.3 0-11.7-3.9-13.6-9.8l-7.8 6C6.6 42.6 14.6 48 24 48z"/></svg>Sign in with Google'
          : '<svg viewBox="0 0 23 23" width="18" height="18"><path fill="#f35325" d="M1 1h10v10H1z"/><path fill="#81bc06" d="M12 1h10v10H12z"/><path fill="#05a6f0" d="M1 12h10v10H1z"/><path fill="#ffba08" d="M12 12h10v10H12z"/></svg>Sign in with Microsoft'}</button>`).join('')}
        ${ME.is_admin || !ME.auth_required ? '<button class="link small" data-action="oauth-setup">Set up sign-in</button>' : ''}</div>
      <p class="small muted">Connect Gmail, Google Workspace, Outlook or Microsoft 365 mailboxes by signing in, without passwords. They send at a safe pace with warm-up, and their replies are read.</p>
      ${accs.filter((a) => a.paused).map((a) => `<div class="notice"><b>${esc(a.from_email)} is paused</b> ${a.pause_manual ? 'until you resume it' : `until ${fmtDate(a.paused_until)}`}: ${esc(a.pause_reason || '')}
        <button class="link" data-action="resume-acc" data-id="${a.id}">Resume now</button></div>`).join('')}
      ${accs.length ? `<div class="table-wrap"><table><thead><tr><th>Account</th><th>SMTP</th><th>Inbox (IMAP)</th><th>Speed</th><th></th></tr></thead><tbody>
      ${accs.map((a) => `<tr><td><b>${esc(a.from_name || a.name)}</b><div class="sub">${esc(a.from_email)}</div>${a.main ? '<span class="badge b-lead">Main domain · your replies only</span>' : a.inbox ? '<span class="badge b-replied">Reply inbox</span>' : '<span class="badge b-active">Outreach</span>'}${a.active ? '' : ' <span class="badge">inactive</span>'}${a.paused ? ' <span class="badge b-bounced">paused</span>' : ''}</td>
        <td class="small">${a.oauth ? `<b>${a.oauth === 'google' ? 'Google' : 'Microsoft'}</b> <span class="sub">signed in</span>${a.oauth_error ? `<div class="sub"><span class="err">${esc(a.oauth_error)}</span> <button class="link small" data-action="oauth-signin" data-p="${esc(a.oauth)}" data-ready="1">Sign in again</button></div>` : ''}` : a.direct || a.inbox ? '' + APP + ' mail server' : a.connector ? `<b>${esc(a.connector)}</b><div class="sub">${a.transport === 'smtpprovider' ? 'HTTPS API' : `${esc(a.smtp_host)}:${a.smtp_port}`}${a.bounce_sync_error ? ` · <span class="err">bounces: ${esc(a.bounce_sync_error)}</span>` : a.bounce_sync_at ? ` · bounces read ${fmtDate(a.bounce_sync_at)}` : ''}</div>` : `${esc(a.smtp_host)}:${a.smtp_port}`}</td>
        <td class="small">${a.imap_host ? `${esc(a.imap_host)}<div class="sub">${a.imap_error ? `<span class="err">${esc(a.imap_error)}</span>` : a.imap_last_check ? `checked ${fmtDate(a.imap_last_check)}` : 'not checked yet'}</div>` : a.direct || a.inbox ? '<span class="sub">' + APP + ' reply inbox</span>' : a.main ? '<span class="sub">not read</span>' : a.connector ? '<span class="sub">replies come to your reply address</span>' : '<span class="err">not set — no reply detection</span>'}</td>
        <td class="small">${a.min_delay_sec}–${a.max_delay_sec}s gaps · ${a.allowance_today}/day today${Number(a.warmup_enabled) && a.allowance_today < a.daily_limit ? ` (warming up to ${a.daily_limit})` : ''}
${a.warnings.length ? `<div class="sub err">${a.warnings.length} speed warning${a.warnings.length > 1 ? 's' : ''}</div>` : ''}</td>
        <td class="nowrap" style="text-align:right"><button class="btn sm" data-action="test-acc" data-id="${a.id}">Test</button>
          <button class="btn sm" data-action="test-send" data-id="${a.id}">Send test</button>
          <button class="btn sm" data-action="edit-acc" data-id="${a.id}">Edit</button>
          <button class="btn sm danger" data-action="del-acc" data-id="${a.id}">Delete</button></td></tr>`).join('')}</tbody></table></div>`
    : `<p class="muted">No senders yet. Open <a href="#/setup">Email setup</a>, type your main domain and ${APP} creates them on its own mail server.</p>`}
    </div>
    <div class="card" id="conn-card"><h2>Connectors: email services</h2>
      <p class="small muted">Send through a third-party email service instead of ${APP}'s own mail server. They use port 587 or 2525, never port 25, and send side by side with your other senders, each at its own pace and warm-up. Replies still come to your reply address.
        Check that the service allows cold outreach and add its SPF and DKIM records to your From domain (its dashboard shows them).</p>
      <div class="conn-grid">${(await connectors()).map((c) => `<div class="conn"><b>${esc(c.name)}</b><span class="small muted">${c.kind === 'api' ? 'HTTPS API' : `SMTP · ${esc(c.smtp_host)}:${c.smtp_port}`}</span>
        <span class="small">${accs.filter((a) => a.provider === c.key).length ? `${accs.filter((a) => a.provider === c.key).length} connected` : ''}</span>
        <button class="btn sm" data-action="connect" data-key="${c.key}">Connect</button></div>`).join('')}</div>
    </div>
    <div class="card"><h2>Tracking & automation</h2>
      <form class="form" id="sf">
        <label class="check"><input type="checkbox" name="track_opens" ${s.track_opens === '1' ? 'checked' : ''}> Track opens (invisible pixel)</label>
        <label class="check"><input type="checkbox" name="track_clicks" ${s.track_clicks === '1' ? 'checked' : ''}> Track link clicks</label>
        <label class="check"><input type="checkbox" name="add_unsubscribe" ${s.add_unsubscribe === '1' ? 'checked' : ''}> Add unsubscribe link + List-Unsubscribe header (recommended; required by Gmail/Yahoo for bulk senders)</label>
        <label class="check"><input type="checkbox" name="follow_alternates" ${s.follow_alternates === '1' ? 'checked' : ''}> When an auto-reply names another contact (“please contact jane@…”), add them to the company and email them</label>
        <label class="check"><input type="checkbox" name="followup_on_return" ${s.followup_on_return === '1' ? 'checked' : ''}> When someone is out of office, email them again the day after they're back</label>
        <div class="row">
          <label>Template for alternate contacts<select name="referral_template_id"><option value="">Same as original email</option>${tpls.map((t) => `<option value="${t.id}" ${String(t.id) === s.referral_template_id ? 'selected' : ''}>${esc(t.name)}</option>`).join('')}</select></label>
          <label>Template for back-in-office follow-up<select name="return_template_id"><option value="">Same as original email (sent as a reply)</option>${tpls.map((t) => `<option value="${t.id}" ${String(t.id) === s.return_template_id ? 'selected' : ''}>${esc(t.name)}</option>`).join('')}</select></label>
        </div>
        <div class="row">
          <label>Mark “Ignored” if not opened after (days)<input type="number" min="1" name="ignore_after_days" value="${esc(s.ignore_after_days)}"></label>
          <label>Mark “Opened, no reply” after (days)<input type="number" min="1" name="no_reply_after_days" value="${esc(s.no_reply_after_days)}"></label>
        </div>
        <div class="row">
          <label>Your company name (email footer)<input name="company_name" value="${esc(s.company_name)}"></label>
          <label>Postal address (email footer, CAN-SPAM)<input name="physical_address" value="${esc(s.physical_address)}"></label>
        </div>
        <p class="small muted">Tracking links point to <code>${esc(ME.public_url)}</code>. For opens and clicks to register, set <code>PUBLIC_URL</code> to an address recipients can reach (your domain).</p>
        <div><button class="btn primary">Save settings</button></div>
      </form></div>
    <div class="card"><h2>Suppression list (${sup.length})</h2>
      <p class="muted small">These addresses are never emailed. Bounces, blocks and unsubscribes are added automatically.</p>
      <div class="toolbar"><input id="sup-add" class="search" placeholder="Add emails (comma separated)"><button class="btn" id="sup-btn">Add</button></div>
      <div style="max-height:260px;overflow:auto">${sup.map((x) => `<div class="small">${esc(x.email)} <span class="badge b-${esc(x.reason)}">${esc(LABEL_TEXT[x.reason] || x.reason)}</span> <button class="link small" data-action="unsup" data-email="${esc(x.email)}">remove</button></div>`).join('')}</div>
    </div>`;
  renderUpdates();
  renderHealthCard();
  renderAiCard();
  renderTmsLink();
  $('#add-acc').addEventListener('click', () => accountForm({}));
  $('#brf')?.addEventListener('submit', (e) => run(async () => {
    e.preventDefault();
    const f = e.target;
    const logo = await readLogo(f.logo.files[0]);
    applyBrand(await api('PUT', '/brand', { name: f.name.value, color: f.color.value, ...(logo ? { logo } : {}) }));
    toast('Branding saved'); route();
  }));
  $('#br-nologo')?.addEventListener('click', () => run(async () => { applyBrand(await api('PUT', '/brand', { logo: '' })); toast('Logo removed'); route(); }));
  $('#pwf')?.addEventListener('submit', (e) => run(async () => {
    e.preventDefault();
    await api('POST', '/auth/password', Object.fromEntries(new FormData(e.target)));
    e.target.reset(); toast('Password changed. Other devices are signed out.');
  }));
  $('#sf').addEventListener('submit', (e) => run(async () => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const body = Object.fromEntries(fd);
    for (const k of ['track_opens', 'track_clicks', 'add_unsubscribe', 'follow_alternates', 'followup_on_return']) body[k] = fd.has(k) ? '1' : '0';
    await api('PUT', '/settings', body);
    toast('Settings saved');
  }));
  $('#sup-btn').addEventListener('click', () => run(async () => { const r = await api('POST', '/suppressions', { emails: $('#sup-add').value }); toast(`Added ${r.added}`); route(); }));
  wireShift();
  if (location.hash.includes('hours')) $('#hours').scrollIntoView();
}

/** Settings → TMS link: active accounts become customers in Kokal TMS (src/tms.js). */
async function renderTmsLink() {
  const box = $('#tms-card');
  if (!box) return;
  const t = await GET('/tms');
  box.innerHTML = `<div class="card"><div class="head"><h2 style="margin:0">TMS link</h2><div class="spacer"></div>${t.connected ? '<span class="badge b-replied">Linked</span>' : '<span class="badge">Not linked</span>'}</div>
    <p class="small muted">When you convert a company to an active account, Kokal TMS gets it as a customer, with its contacts and account manager, ready for loads. Changes follow; churned accounts become inactive there.</p>
    <ol class="small muted"><li>In the TMS, open <b>Settings → Kokal CRM link</b> and press <b>Make a link secret</b>.</li><li>Paste the TMS address and the secret here, then <b>Test</b>.</li><li>Press <b>Send all active accounts</b> once. New ones go on their own.</li></ol>
    <form class="form" id="tmsf"><div class="row"><label>TMS address<input name="url" value="${esc(t.url || '')}" placeholder="https://tms.yourcompany.com"></label>
      <label>Link secret<input name="secret" type="password" autocomplete="off" placeholder="${t.connected ? 'Saved. Paste a new one to change it.' : 'ktms_…'}"></label></div>
      <div class="toolbar" style="margin:0"><button class="btn primary">Save</button>${t.connected ? '<button type="button" class="btn" id="tms-test">Test</button><button type="button" class="btn" id="tms-sync">Send all active accounts</button>' : ''}</div></form>
    ${t.connected ? `<p class="small muted">${t.last_sent ? `Last sent ${fmtDate(t.last_sent)}.` : 'Nothing sent yet.'} ${t.waiting ? `${t.waiting} waiting.` : ''} ${t.failed ? `<span class="err">${t.failed} gave up after many tries: press Send all active accounts to try again.</span>` : ''}</p>
      ${t.last_error ? `<p class="small err">${esc(t.last_error)}</p>` : ''}` : ''}</div>`;
  $('#tmsf').addEventListener('submit', (e) => run(async () => { e.preventDefault(); await api('PUT', '/tms', Object.fromEntries(new FormData(e.target))); toast('TMS link saved'); renderTmsLink(); }));
  $('#tms-test')?.addEventListener('click', () => run(async () => { await api('POST', '/tms/test'); toast('The TMS answered: the link works'); }));
  $('#tms-sync')?.addEventListener('click', () => run(async () => { const r = await api('POST', '/tms/sync'); toast(`Sent ${r.sent} account${r.sent === 1 ? '' : 's'} to the TMS${r.failed ? `, ${r.failed} failed` : ''}`, !!r.failed); renderTmsLink(); }));
}

/** Settings → Sending hours: a live summary while editing, your office's time zone, and where your companies are. */
const OFFICE_FROM = { manual: 'set by hand', office: 'found from your office location', address: 'found from the postal address in your emails', mailbox: 'from the browser used for Email setup', default: 'no office location yet' };
function wireShift() {
  $('#vf')?.addEventListener('submit', (e) => run(async () => {
    e.preventDefault();
    await api('PUT', '/settings', { verify_before_send: e.target.verify_before_send.value, verify_hours: e.target.verify_hours.value });
    toast('Saved');
  }));
  const f = $('#shf');
  let office = { office_tz: BROWSER_TZ };
  const cur = () => {
    const b = Object.fromEntries(new FormData(f));
    const days = [];
    for (let d = Number(b.shift_first_day); ; d = (d + 1) % 7) { days.push(d); if (d === Number(b.shift_last_day) || days.length === 7) break; }
    return { start: b.shift_start, end: b.shift_end, days, byRecipient: b.shift_by_recipient === '1', tz: homeTz() };
  };
  // The office's time zone shown as you edit: a picked place's, or the one Kokal worked out (after saving).
  const homeTz = () => f.shift_timezone.value || f.office_location_tz.value || office.office_tz;
  const officeLine = () => {
    const tz = homeTz();
    const from = f.shift_timezone.value ? 'manual' : f.office_location_tz.value ? 'office' : office.office_tz_from;
    $('#sh-office').innerHTML = `Your office time now: <b>${esc(zoneNow(tz))}</b> · ${esc(tz)}, ${esc(OFFICE_FROM[from] || '')}.${hasDst(tz) ? ' Clocks change for daylight saving there; sending hours follow them.' : ''}
      ${from === 'default' || from === 'mailbox' ? ' <b>Pick your office location</b> to set it.' : ''}`;
  };
  const autoText = () => `Automatic: from your office location (${zoneName(f.office_location_tz.value || office.office_tz)})`;
  placePicker(f.office_location, f.office_location_tz, () => { fillZoneSelect(f.shift_timezone, f.shift_timezone.value, autoText()); officeLine(); sum(); });
  f.shift_timezone.addEventListener('change', () => { officeLine(); sum(); });
  const sum = () => {
    const sh = cur();
    $('#sh-sum').innerHTML = `Emails go out <b>${esc(shiftText(sh))}</b>.${sh.start === sh.end ? ' The same start and end time means all day.' : ''}
      ${sh.start > sh.end && sh.start !== sh.end ? ' This is an overnight shift: it ends the next morning.' : ''}`;
  };
  f.addEventListener('input', sum);
  sum();
  f.addEventListener('submit', (e) => run(async () => {
    e.preventDefault();
    await api('PUT', '/settings', Object.fromEntries(new FormData(f)));
    toast('Sending hours saved. Emails already waiting follow the new hours.');
    zones();
  }));
  const when = (iso) => { const d = new Date(iso); return d.toDateString() === new Date().toDateString() ? clockIn(BROWSER_TZ, d) : d.toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' }); };
  const zones = () => run(async () => {
    const sh = await GET('/shift');
    office = sh;
    if (!f.shift_timezone.dataset.filled) { f.shift_timezone.dataset.filled = '1'; await fillZoneSelect(f.shift_timezone, sh.settings_tz, autoText()); }
    officeLine();
    sum();
    const status = sh.office_open ? '<span class="badge b-replied">open now</span>' : `<span class="badge">opens ${esc(when(sh.office_next))} your time</span>`;
    const waiting = sh.waiting ? `${sh.waiting.toLocaleString()} ${sh.waiting === 1 ? 'email is' : 'emails are'} waiting for sending hours.` : '';
    if (!sh.byRecipient) { $('#sh-zones').innerHTML = `<p class="small muted">Sending: ${status} ${waiting}</p>`; return; }
    $('#sh-zones').innerHTML = !sh.zones.length ? `<p class="small muted">Where your companies are shows here once contacts are imported. ${waiting}</p>` : `
      <h3 style="margin-top:18px">Where your companies are</h3>
      <div class="table-wrap"><table class="zone-table"><thead><tr><th>Time zone</th><th class="r">Companies</th><th>Their time now</th><th>Sending</th></tr></thead><tbody>
      ${sh.zones.map((z) => `<tr><td data-l="Time zone"><b>${esc(zoneName(z.tz))}</b><div class="sub">${esc(z.tz)}</div></td><td class="r" data-l="Companies">${z.n.toLocaleString()}</td>
        <td data-l="Their time now">${esc(clockIn(z.tz))}</td>
        <td data-l="Sending">${z.open ? '<span class="badge b-replied">open now</span>' : `<span class="badge">opens ${esc(when(z.next))} your time</span>`}</td></tr>`).join('')}
      </tbody></table></div>
      <p class="small muted">${sh.zone_count > sh.zones.length ? `And ${sh.zone_count - sh.zones.length} more time zones. ` : ''}${sh.unknown ? `${sh.unknown.toLocaleString()} ${sh.unknown === 1 ? 'company has' : 'companies have'} no location yet: they get ${esc(zoneName(sh.office_tz))} hours until you add one on the company page. ` : ''}${waiting}</p>`;
  });
  zones();
}
actions['to-hours'] = () => { closeModal(); go('#/settings?hours=1'); };
actions.unsup = (el) => run(async () => { await api('DELETE', `/suppressions/${encodeURIComponent(el.dataset.email)}`); route(); });
actions['oauth-signin'] = (el) => run(async () => {
  if (!el.dataset.ready) {
    if (ME.is_admin || !ME.auth_required) return actions['oauth-setup'](el);
    return toast('Ask an admin to set up sign-in in Settings → Mailboxes first.', true);
  }
  const { url } = await GET(`/oauth/${el.dataset.p}/start`);
  location.href = url;
});
actions['oauth-setup'] = (el) => run(async () => {
  const oa = await GET('/oauth');
  const help = {
    google: `<ol class="small"><li>Open <a href="https://console.cloud.google.com/apis/credentials" target="_blank" rel="noopener">Google Cloud → Credentials</a> and make a project. Turn on the Gmail API.</li>
      <li>OAuth consent screen: <b>Internal</b> if all your mailboxes are on your Google Workspace (no review needed). External works for gmail.com too, but while it's "Testing" Google signs mailboxes out every 7 days.</li>
      <li>Create credentials → OAuth client ID → Web application. Authorised redirect URI: the address above.</li>
      <li>Paste the client ID and secret here.</li></ol>`,
    microsoft: `<ol class="small"><li>Open <a href="https://entra.microsoft.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade" target="_blank" rel="noopener">Microsoft Entra → App registrations</a> → New registration.</li>
      <li>Who can use it: accounts in any organisational directory and personal Microsoft accounts. Redirect URI: Web, the address above.</li>
      <li>API permissions → Microsoft Graph → Delegated: <i>offline_access, openid, email, profile, SMTP.Send, IMAP.AccessAsUser.All</i>.</li>
      <li>Certificates &amp; secrets → New client secret. Paste the Application (client) ID and the secret's <b>Value</b> here.</li>
      <li>Microsoft 365: each mailbox needs "Authenticated SMTP" on (Microsoft 365 admin → Users → Mail → Manage email apps).</li></ol>`,
  };
  modal(`<h2>Sign in with Google and Microsoft</h2>
    <p class="small muted">Your CRM needs its own app at each (it has its own address). Made once by an admin; then anyone in your team connects their mailbox by signing in.</p>
    <div class="form"><label>Redirect address to give both<input readonly value="${esc(oa.redirect_uri)}" onclick="this.select()" style="width:100%"></label></div>
    ${oa.providers.map((p) => `<form class="form oauth-app" data-p="${p.key}"><h3>${esc(p.name)} ${p.ready ? '<span class="badge b-replied">ready</span>' : ''}</h3>${help[p.key] || ''}
      <div class="row"><label>Client ID<input name="client_id" value="${esc(p.client_id)}" autocomplete="off"></label>
      <label>Client secret<input name="client_secret" type="password" placeholder="${p.ready ? 'saved: leave empty to keep' : ''}" autocomplete="new-password"></label></div>
      <div><button class="btn sm primary">Save</button> ${p.ready ? '<button type="button" class="btn sm" data-clear>Turn off</button>' : ''}</div></form>`).join('')}
    <div class="modal-actions"><button class="btn" data-action="close-modal">Done</button></div>`, (box) => {
    $$('.oauth-app', box).forEach((f) => {
      f.addEventListener('submit', (e) => run(async () => {
        e.preventDefault();
        await api('PUT', `/oauth/${f.dataset.p}`, { client_id: f.client_id.value.trim(), client_secret: f.client_secret.value.trim() });
        toast('Saved. Sign in to add a mailbox.'); closeModal(); route();
      }));
      $('[data-clear]', f)?.addEventListener('click', () => run(async () => { await api('PUT', `/oauth/${f.dataset.p}`, { client_id: '' }); toast('Turned off'); closeModal(); route(); }));
    });
  });
});
actions.connect = (el) => run(() => accountForm({ provider: el.dataset.key }));
actions['edit-acc'] = async (el) => accountForm((await accounts()).find((a) => String(a.id) === el.dataset.id));
actions['del-acc'] = (el) => run(async () => { if (confirm('Delete this account? Queued emails will move to another account.')) { await api('DELETE', `/accounts/${el.dataset.id}`); route(); } });
actions['test-acc'] = (el) => run(async () => {
  el.disabled = true; el.textContent = 'Testing…';
  const r = await api('POST', `/accounts/${el.dataset.id}/test`);
  el.disabled = false; el.textContent = 'Test';
  modal(`<h2>Connection test</h2><dl class="kv"><dt>SMTP</dt><dd class="${r.smtp === 'ok' ? 'ok' : 'err'}">${esc(r.smtp)}</dd><dt>IMAP</dt><dd class="${r.imap === 'ok' ? 'ok' : 'err'}">${esc(r.imap)}</dd></dl>
    <div class="modal-actions"><button class="btn" data-action="close-modal">Close</button></div>`);
});
actions['test-send'] = (el) => run(async () => {
  const to = prompt('Send a test email to:');
  if (!to) return;
  await api('POST', `/accounts/${el.dataset.id}/send-test`, { to });
  toast(`Test email sent to ${to}`);
});

const SPEED_FIELDS = ['min_delay_sec', 'max_delay_sec', 'per_minute', 'daily_limit', 'warmup_start', 'warmup_increment', 'window_start', 'window_end'];
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const guessImap = (smtp) => (smtp || '').replace(/^smtp(-mail)?\./i, 'imap.').replace(/^mail\./i, 'mail.');

let connectorsCache = null;
async function connectors() { connectorsCache ||= await GET('/connectors'); return connectorsCache; }
async function accountForm(a) {
  const isNew = !a.id;
  const speeds = await GET('/pacing/presets');
  const tz = a.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  const caps = (() => { try { return JSON.parse(a.provider_caps || 'null') || speeds['outlook-safe'].provider_caps; } catch { return speeds['outlook-safe'].provider_caps; } })();
  const sp = isNew ? { ...speeds['outlook-safe'], speed_preset: 'outlook-safe' } : a;
  const days = String(sp.send_days ?? '1,2,3,4,5').split(',');
  const sameLogin = isNew || !a.imap_user;
  const conns = await connectors();
  const pickable = isNew || (!a.direct && !a.inbox && !a.oauth);
  const startWith = a.provider || 'custom';
  modal(`<h2>${isNew ? 'Add' : 'Edit'} sending account</h2>
    <form class="form" id="af" autocomplete="off">
      ${pickable ? `<label>Provider<select id="preset">
        <optgroup label="Mailbox"><option value="custom" ${startWith === 'custom' ? 'selected' : ''}>Custom SMTP / IMAP</option>${isNew ? '<option value="hostinger">Hostinger Email</option><option value="outlook">Outlook / Microsoft 365</option><option value="gmail">Gmail / Google Workspace</option><option value="zoho">Zoho Mail</option>' : ''}</optgroup>
        <optgroup label="Email service (connector)">${conns.map((c) => `<option value="${c.key}" ${startWith === c.key ? 'selected' : ''}>${esc(c.name)}${c.kind === 'api' ? ' (HTTPS)' : ''}</option>`).join('')}</optgroup></select></label>` : ''}
      <p class="small muted" id="preset-note"></p>
      <div class="row"><label>From name<input name="from_name" value="${esc(a.from_name || '')}" placeholder="Your Name"></label>
        <label>From email *<input name="from_email" type="email" required value="${esc(a.from_email || '')}"></label></div>
      <label>Reply-to (optional)<input name="reply_to" type="email" value="${esc(a.reply_to || '')}"></label>

      <div id="api-part" class="hidden"><h3>API token</h3>
        <label><span id="api-label">API token</span><input name="api_token" type="password" value="${esc(a.api_token || '')}" autocomplete="new-password"></label></div>
      <div id="smtp-part"><h3>SMTP: sending</h3>
      <div class="row"><label>SMTP host *<input name="smtp_host" required value="${esc(a.smtp_host || '')}" placeholder="smtp.example.com"></label><label>Port<input name="smtp_port" type="number" value="${esc(a.smtp_port || 587)}"></label>
        <label class="check" style="align-self:end"><input type="checkbox" name="smtp_secure" ${a.smtp_secure ? 'checked' : ''}> SSL/TLS (port 465)</label></div>
      <div class="row"><label>Username<input name="smtp_user" value="${esc(a.smtp_user || '')}" placeholder="usually the email address"></label><label>Password / app password<input name="smtp_pass" type="password" value="${esc(a.smtp_pass || '')}" autocomplete="new-password"></label></div>

      </div><div id="imap-part"><h3>IMAP: reading replies, auto-replies and bounces</h3>
      <div class="row"><label>IMAP host<input name="imap_host" value="${esc(a.imap_host || '')}" placeholder="imap.example.com"></label><label>Port<input name="imap_port" type="number" value="${esc(a.imap_port || 993)}"></label>
        <label class="check" style="align-self:end"><input type="checkbox" name="imap_secure" ${a.imap_secure ?? 1 ? 'checked' : ''}> SSL/TLS</label></div>
      <label class="check"><input type="checkbox" id="imap-same" ${sameLogin ? 'checked' : ''}> Same username and password as SMTP</label>
      <div class="row ${sameLogin ? 'hidden' : ''}" id="imap-login"><label>IMAP username<input name="imap_user" value="${esc(a.imap_user || '')}"></label>
        <label>IMAP password<input name="imap_pass" type="password" value="${esc(a.imap_pass || '')}" autocomplete="new-password"></label></div>
      <div class="row"><label>Folder to watch<input name="imap_mailbox" value="${esc(a.imap_mailbox || 'INBOX')}"></label></div></div>
      <div class="toolbar"><button type="button" class="btn" id="test-now">Test connection now</button><span id="test-out" class="small"></span></div>

      <h3>Sending speed: stay under Outlook's and Gmail's radar</h3>
      <label>Preset<select name="speed_preset" id="speed-preset">${Object.entries(speeds).map(([k, v]) => `<option value="${k}" ${sp.speed_preset === k ? 'selected' : ''}>${esc(v.label)}</option>`).join('')}<option value="custom" ${!speeds[sp.speed_preset] ? 'selected' : ''}>Custom</option></select></label>
      <div class="row">
        <label>Random gap: min seconds<input name="min_delay_sec" type="number" min="0" value="${esc(sp.min_delay_sec)}"></label>
        <label>max seconds<input name="max_delay_sec" type="number" min="0" value="${esc(sp.max_delay_sec)}"></label>
        <label>Never more than / minute<input name="per_minute" type="number" min="1" value="${esc(sp.per_minute)}"></label>
      </div>
      <div class="row">
        <label>Max to Microsoft inboxes / hour<input id="cap-ms" type="number" min="1" value="${esc(caps.microsoft)}"></label>
        <label>Max to Google inboxes / hour<input id="cap-g" type="number" min="1" value="${esc(caps.google)}"></label>
        <label>Max to others / hour<input id="cap-o" type="number" min="1" value="${esc(caps.other)}"></label>
      </div>
      <p class="small muted">${APP} looks up each recipient's MX record, so a company on Microsoft 365 counts as Outlook even with its own domain.</p>
      <div class="row">
        <label>Daily maximum<input name="daily_limit" type="number" min="1" value="${esc(sp.daily_limit)}"></label>
        <label class="check" style="align-self:end"><input type="checkbox" name="warmup_enabled" ${Number(sp.warmup_enabled) ? 'checked' : ''}> Warm-up ramp</label>
        <label>Start at / day<input name="warmup_start" type="number" min="1" value="${esc(sp.warmup_start)}"></label>
        <label>Add per day<input name="warmup_increment" type="number" min="0" value="${esc(sp.warmup_increment)}"></label>
      </div>
      <p class="small muted">Sending hours are the same for every sender: <a href="#/settings?hours=1" data-action="to-hours">Settings → Sending hours</a>.</p>
      <div class="row hidden">
        <label>Send between<input name="window_start" type="time" value="${esc(sp.window_start || '08:00')}"></label>
        <label>and<input name="window_end" type="time" value="${esc(sp.window_end || '17:30')}"></label>
        <label>Time zone<input name="timezone" value="${esc(tz)}" list="tzs"></label>
      </div>
      <datalist id="tzs">${['UTC', 'Europe/London', 'Europe/Berlin', 'America/New_York', 'America/Chicago', 'America/Los_Angeles', 'Asia/Kolkata', 'Asia/Dubai', 'Asia/Singapore', 'Australia/Sydney'].map((z) => `<option value="${z}">`).join('')}</datalist>
      <div class="chips hidden" id="days">${DAYS.map((d, i) => `<label class="check chip" style="font-family:inherit"><input type="checkbox" value="${i}" ${days.includes(String(i)) ? 'checked' : ''}> ${d}</label>`).join('')}</div>
      <div class="notice hidden" id="speed-warn"></div>
      <p class="small" id="speed-est"></p>

      <div class="row"><label class="check"><input type="checkbox" name="active" ${a.active ?? 1 ? 'checked' : ''}> Active</label></div>
      <label>Signature (added to every email)<textarea name="signature" style="min-height:80px;font-family:inherit">${esc(a.signature || '')}</textarea></label>
      <div class="modal-actions"><button type="button" class="btn" data-action="close-modal">Cancel</button><button class="btn primary">Save</button></div>
    </form>`, (box) => {
    const f = $('#af', box);
    const collect = () => {
      const fd = new FormData(f);
      const body = Object.fromEntries(fd);
      for (const k of ['smtp_secure', 'imap_secure', 'active', 'warmup_enabled']) body[k] = fd.has(k);
      if (!body.smtp_user) body.smtp_user = body.from_email;
      body.send_days = $$('#days input', box).filter((x) => x.checked).map((x) => x.value).join(',');
      body.provider_caps = { microsoft: Number($('#cap-ms', box).value), google: Number($('#cap-g', box).value), other: Number($('#cap-o', box).value) };
      if ($('#imap-same', box).checked) { body.imap_same_as_smtp = true; delete body.imap_user; delete body.imap_pass; }
      if (a.id) body.id = a.id;
      if (pickable) body.provider = CONN(f) ? $('#preset', box).value : '';
      return body;
    };
    // A connector: its server and login hint, and an API token for SMTPProvider (to send, or to read its bounces).
    const CONN = () => conns.find((c) => c.key === $('#preset', box)?.value);
    const showConn = () => {
      const c = CONN();
      $('#api-part', box).classList.toggle('hidden', !c?.bounces);
      $('#smtp-part', box).classList.toggle('hidden', c?.kind === 'api');
      $('#imap-part', box).classList.toggle('hidden', !!c);
      $('#api-label', box).textContent = c?.kind === 'api' ? 'API token (SMTPProvider profile page) *' : 'API token (optional: marks bounces reported by SMTPProvider)';
      f.elements.api_token.required = c?.kind === 'api' && !a.api_token;
      if (c) $('#preset-note', box).innerHTML = `${esc(c.note)} <a href="${esc(c.site)}" target="_blank" rel="noopener">Open ${esc(c.name.split(' ')[0])}</a>`;
    };
    const applyConn = (c) => {
      for (const k of ['smtp_host', 'smtp_port']) f.elements[k].value = c[k];
      f.elements.smtp_secure.checked = !!c.smtp_secure;
      f.elements.smtp_user.value = c.smtp_user || (c.kind === 'api' ? '' : f.elements.smtp_user.value);
      f.elements.smtp_user.placeholder = c.user || 'usually the email address';
      f.elements.imap_host.value = '';
      if (c.kind === 'api') f.elements.smtp_pass.value = '';
    };
    $('#preset', box)?.addEventListener('change', (e) => {
      const c = CONN();
      if (c) { applyConn(c); showConn(); return; }
      showConn();
      const p = PRESETS[e.target.value];
      for (const [k, v] of Object.entries(p)) { if (k === 'note' || k === 'speed') continue; const el = f.elements[k]; if (el.type === 'checkbox') el.checked = v; else el.value = v; }
      $('#preset-note', box).textContent = p.note;
      if (p.speed) { $('#speed-preset', box).value = p.speed; applySpeed(p.speed); }
    });
    if (isNew && CONN()) applyConn(CONN());
    showConn();
    f.elements.smtp_host.addEventListener('change', () => { if (!f.elements.imap_host.value) f.elements.imap_host.value = guessImap(f.elements.smtp_host.value); });
    $('#imap-same', box).addEventListener('change', (e) => $('#imap-login', box).classList.toggle('hidden', e.target.checked));
    const applySpeed = (key) => {
      const p = speeds[key];
      if (!p) return;
      for (const k of SPEED_FIELDS) if (f.elements[k]) f.elements[k].value = p[k];
      f.elements.warmup_enabled.checked = !!p.warmup_enabled;
      $('#cap-ms', box).value = p.provider_caps.microsoft; $('#cap-g', box).value = p.provider_caps.google; $('#cap-o', box).value = p.provider_caps.other;
      $$('#days input', box).forEach((x) => { x.checked = p.send_days.split(',').includes(x.value); });
      estimateSpeed();
    };
    $('#speed-preset', box).addEventListener('change', (e) => applySpeed(e.target.value));
    let tm;
    const estimateSpeed = () => { clearTimeout(tm); tm = setTimeout(() => run(async () => {
      const acc = collect();
      const r = await api('POST', '/pacing/simulate', { account: acc, count: 1000, mix: { microsoft: 0.45, google: 0.35, other: 0.2 } });
      $('#speed-est', box).innerHTML = `At these settings a fresh mailbox sends <b>1,000 emails in about ${r.days} days</b> (first day ${r.perDay[0]?.n ?? 0}, peak day ${Math.max(0, ...r.perDay.map((d) => d.n))}). Add more accounts and use “Rotate” to go faster without raising any single mailbox's volume.`;
      $('#speed-warn', box).classList.toggle('hidden', !r.warnings.length);
      $('#speed-warn', box).innerHTML = r.warnings.map(esc).join('<br>');
    }), 300); };
    f.addEventListener('input', (e) => {
      if (e.target.closest('#days') || SPEED_FIELDS.includes(e.target.name) || e.target.id?.startsWith('cap-') || e.target.name === 'warmup_enabled') {
        if (e.target.name !== 'speed_preset') $('#speed-preset', box).value = 'custom';
        estimateSpeed();
      }
    });
    estimateSpeed();
    $('#test-now', box).addEventListener('click', () => run(async () => {
      const out = $('#test-out', box);
      out.textContent = 'Connecting…'; out.className = 'small muted';
      try {
        const r = await api('POST', '/accounts/test', collect());
        out.className = 'small';
        const okish = (x) => (x === 'ok' || /^not (needed|used)/.test(x || '') ? 'ok' : 'err');
        out.innerHTML = `${CONN()?.kind === 'api' ? 'API' : 'SMTP'}: <span class="${okish(r.smtp)}">${esc(r.smtp)}</span> · IMAP: <span class="${okish(r.imap)}">${esc(r.imap)}${r.imap === 'ok' ? ` (${r.imap_messages} messages in folder)` : ''}</span>${r.api ? ` · API token: <span class="${okish(r.api)}">${esc(r.api)}</span>` : ''}`;
      } catch (e) { out.className = 'small err'; out.textContent = e.message; }
    }));
    f.addEventListener('submit', (e) => run(async () => {
      e.preventDefault();
      const body = collect();
      const saved = isNew ? await api('POST', '/accounts', body) : await api('PUT', `/accounts/${a.id}`, body);
      closeModal(); cache.accounts = null;
      toast('Account saved. Testing the connection…');
      const r = await api('POST', `/accounts/${saved.id}/test`);
      toast(`${saved.transport === 'smtpprovider' ? 'API' : 'SMTP'}: ${r.smtp}${r.api ? ` · API token: ${r.api}` : ''}`, r.smtp !== 'ok' || (r.api && r.api !== 'ok'));
      route();
    }));
  });
}

// ------------------------------------------------------------------ domains
const STATUS_TEXT = { ok: 'Found', missing: 'Missing', different: 'Wrong value' };
function healthBadge(h) {
  if (h == null) return '<span class="badge">not checked</span>';
  const cls = h >= 80 ? 'b-replied' : h >= 55 ? 'b-auto_reply' : 'b-bounced';
  return `<span class="badge ${cls}">Health ${h}/100</span>`;
}

actions.copy = (el) => run(async () => { await navigator.clipboard.writeText(el.dataset.v); toast('Copied'); });
actions['resume-acc'] = (el) => run(async () => { await api('POST', `/accounts/${el.dataset.id}/resume`); toast('Sending again'); route(); });
actions['warmup-acc'] = (el) => run(async () => {
  const on = el.dataset.on === '1';
  if (on && !confirm('Warm this subdomain up again? It starts low again and sends a few more each day until it reaches its daily limit.')) return;
  if (!on && !confirm('Stop warm-up for this subdomain? It sends its full daily limit from today. New subdomains that send at full speed too soon often land in spam.')) return;
  await api('POST', `/accounts/${el.dataset.id}/warmup`, { on });
  toast(on ? 'Warming up again from a low start' : 'Warm-up stopped: it sends its full daily limit'); cache.accounts = null; route();
});
actions['pause-acc'] = (el) => run(async () => { await api('POST', `/accounts/${el.dataset.id}/pause`); toast('Paused. It sends nothing until you press Resume.'); route(); });

boot();
