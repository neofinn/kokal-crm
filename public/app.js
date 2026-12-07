// Kokal CRM — single-page UI (no build step).
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const view = $('#view');

const LABEL_TEXT = {
  new: 'New', queued: 'Queued', contacted: 'Sent', sent: 'Sent', opened: 'Opened', clicked: 'Clicked', replied: 'Replied',
  interested: 'Interested', not_interested: 'Not interested', meeting_booked: 'Meeting booked', customer: 'Customer',
  auto_reply: 'Auto-reply', out_of_office: 'Out of office', left_company: 'Left company', opened_no_reply: 'Opened, no reply',
  ignored: 'Ignored', bounced: 'Bounced', bounce: 'Bounced', blocked: 'Blocked', unsubscribed: 'Unsubscribed', unsubscribe: 'Unsubscribe',
  failed: 'Failed', cancelled: 'Cancelled', do_not_contact: 'Do not contact', reply: 'Reply', delayed: 'Delayed',
  lead: 'Lead', active: 'Active account', churned: 'Churned',
  initial: 'Outreach', referral: 'Referral', return_followup: 'Back-in-office follow-up', manual: 'Manual',
};
const CONTACT_STATUSES = ['new', 'queued', 'contacted', 'opened', 'clicked', 'opened_no_reply', 'ignored', 'auto_reply', 'replied',
  'interested', 'not_interested', 'meeting_booked', 'customer', 'left_company', 'bounced', 'blocked', 'unsubscribed', 'do_not_contact'];
const MANUAL_STATUSES = ['interested', 'not_interested', 'meeting_booked', 'customer', 'do_not_contact'];
const COLORS = { sent: '#93c5fd', opened: '#2563eb', clicked: '#1d4ed8', replied: '#059669', auto_reply: '#f59e0b', left_company: '#7c3aed',
  opened_no_reply: '#fbbf24', ignored: '#d1d5db', bounced: '#dc2626', blocked: '#991b1b', unsubscribed: '#f87171', failed: '#6b7280', queued: '#c4b5fd' };

const badge = (s) => s ? `<span class="badge b-${esc(s)}">${esc(LABEL_TEXT[s] || s)}</span>` : '';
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
function installScreen() {
  $('#shell').classList.add('hidden');
  $('#login').classList.remove('hidden');
  $('#auth-card').classList.add('wide');
  $('#auth-card').innerHTML = `<div class="brand big">${brandMark()} <span>Set up your CRM</span></div>
    <p class="muted small auth-sub">One time only. Afterwards your colleagues sign up with their company email and you approve them.</p>
    <form class="form" id="inst" autocomplete="off">
      <label>Setup code <span class="muted small">(printed by the installer; also SETUP_CODE in deploy/.env)</span><input name="setup_code" required autocapitalize="characters" spellcheck="false" autofocus></label>
      <h3>Your company</h3>
      <div class="row"><label>Company name<input name="company" required placeholder="Kokal Logistics" autocomplete="organization"></label>
        <label>Company domain<input name="domain" required placeholder="kokallogistics.com" autocapitalize="off" spellcheck="false"></label></div>
      <h3>Branding</h3>
      <div class="row"><label>Name of your CRM<input name="brand_name" placeholder="Kokal CRM"></label>
        <label>Colour<input name="color" type="color" value="${esc(BRAND.color)}"></label></div>
      <label>Logo <span class="muted small">(optional: PNG, JPG, WebP or SVG, square works best, up to 300 KB)</span><input name="logo" type="file" accept="image/png,image/jpeg,image/webp,image/svg+xml"></label>
      <h3>You (the first admin)</h3>
      <div class="row"><label>Your name<input name="name" required autocomplete="name"></label>
        <label>Your email on that domain<input name="email" type="email" required autocomplete="email"></label></div>
      <label>Password <span class="muted small">(8+ characters)</span><input name="password" type="password" minlength="8" required autocomplete="new-password"></label>
      <button class="btn primary" type="submit">Finish setup</button>
    </form><p class="err small" id="auth-err"></p>`;
  const f = $('#inst');
  f.company.addEventListener('input', () => { f.brand_name.placeholder = `${f.company.value.trim() || 'Your company'} CRM`; });
  f.color.addEventListener('input', () => applyBrand({ color: f.color.value }));
  f.addEventListener('submit', (e) => {
    e.preventDefault();
    const btn = f.querySelector('button');
    btn.disabled = true;
    (async () => {
      const b = Object.fromEntries(new FormData(f));
      b.logo = await readLogo(f.logo.files[0]);
      await api('POST', '/install', b);
      $('#auth-card').classList.remove('wide');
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
  [/^\/companies$/, 'companies', renderCompanies],
  [/^\/company\/(\d+)$/, 'companies', renderCompany],
  [/^\/lists$/, 'lists', renderLists],
  [/^\/import$/, 'import', renderImport],
  [/^\/templates$/, 'templates', renderTemplates],
  [/^\/templates\/(new|\d+)$/, 'templates', renderTemplateEditor],
  [/^\/campaigns$/, 'campaigns', renderCampaigns],
  [/^\/campaign\/(\d+)$/, 'campaigns', renderCampaign],
  [/^\/inbox$/, 'inbox', renderInbox],
  [/^\/settings$/, 'settings', renderSettings],
  [/^\/users$/, 'users', renderUsers],
  [/^\/platform$/, 'platform', renderPlatform],
  [/^\/domains$/, 'domains', renderDomains],
  [/^\/team$/, 'team', renderTeam],
  [/^\/setup$/, 'setup', renderSetup],
];
const NAV_TITLES = { users: 'Users', platform: 'All companies', dashboard: 'Dashboard', contacts: 'Contacts', companies: 'Companies', lists: 'Lists', import: 'Import', templates: 'Templates',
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
async function route() {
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
      $('#shell').classList.remove('nav-open');
      if (!$('#modal').classList.contains('hidden')) closeModal();
      window.scrollTo(0, 0);
      view.innerHTML = '<div class="empty">Loading…</div>';
      try { await fn(...m.slice(1), query); } catch (e) { view.innerHTML = `<div class="card err">${esc(e.message)}</div>`; }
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
      <label class="check"><input type="checkbox" name="schedule"> Schedule for later</label>
      <label class="hidden" id="sched-at">Send at<input type="datetime-local" name="scheduled_at"></label>
      <div><h3>Preview</h3><div class="preview" id="send-preview">…</div></div>
      <p class="small" id="send-est"></p>
      <p class="muted small">Contacts who bounced, unsubscribed or already received this template are skipped automatically.
      Emails go out gradually, at human-like gaps, inside each mailbox's sending hours and warm-up limit.</p>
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
      });
      closeModal();
      const managedSkips = r.skipped.filter((x) => /^active account/.test(x.reason)).length;
      toast(`Queued ${r.queued} email${r.queued === 1 ? '' : 's'}${r.skipped.length ? ` · skipped ${r.skipped.length}` : ''}${managedSkips ? ` (${managedSkips} at active accounts, handled in Outlook)` : ''}`);
      if (r.campaign_id && r.queued) go(`#/campaign/${r.campaign_id}`);
    }).finally(() => { const b = $('#send-go'); if (b) b.disabled = false; }));
  });
}

// ------------------------------------------------------------------ dashboard
async function renderDashboard() {
  const s = await GET('/stats');
  const order = ['replied', 'clicked', 'opened', 'auto_reply', 'left_company', 'opened_no_reply', 'sent', 'ignored', 'bounced', 'blocked', 'unsubscribed', 'failed', 'queued'];
  const total = order.reduce((a, k) => a + (s.by_label[k] || 0), 0) || 1;
  const noAccounts = !s.accounts.length;
  view.innerHTML = `
    <div class="head"><h1>Dashboard</h1><div class="spacer"></div>
      <a class="btn" href="#/import">Import contacts</a>
      <button class="btn primary" data-action="send-all-new">Email all new contacts</button></div>
    ${noAccounts ? '<div class="notice">Email isn\'t set up yet. <a href="#/setup">Enter your main domain</a> and ' + APP + ' gives you every DNS setting.</div>' : ''}
    ${s.needs_reply ? `<a class="notice needs" href="#/inbox?needs=1"><b>${s.needs_reply} ${s.needs_reply === 1 ? 'reply needs' : 'replies need'} you.</b> People asked a question or said they're interested. Answer from your main mailbox or Outlook →</a>` : ''}
    ${s.accounts.filter((a) => a.imap_error).map((a) => `<div class="notice">Inbox check failed for ${esc(a.from_email)}: ${esc(a.imap_error)}</div>`).join('')}
    ${s.accounts.length && !s.accounts.some((a) => a.imap_host) ? '<div class="notice">' + APP + ' can\'t read replies yet. Finish <a href="#/setup">Email setup</a> to connect the mailboxes.</div>' : ''}
    <div class="tiles">
      <a class="tile ${s.needs_reply ? 'hl' : ''}" href="#/inbox?needs=1"><div class="l">Needs your reply</div><div class="v">${s.needs_reply}</div></a>
      <div class="tile"><div class="l">Contacts</div><div class="v">${s.contacts.toLocaleString()}</div></div>
      <div class="tile"><div class="l">Companies</div><div class="v">${s.companies.toLocaleString()}</div></div>
      <div class="tile"><div class="l">Emails sent</div><div class="v">${s.sent.toLocaleString()}</div></div>
      <div class="tile"><div class="l">Open rate</div><div class="v">${pct(s.open_rate)}</div></div>
      <div class="tile"><div class="l">Reply rate</div><div class="v">${pct(s.reply_rate)}</div></div>
      <div class="tile"><div class="l">Bounce rate</div><div class="v">${pct(s.bounce_rate)}</div></div>
      <div class="tile"><div class="l">In queue</div><div class="v">${s.queued.toLocaleString()}</div></div>
    </div>
    <div class="grid g3">
      <div class="card">
        <h2>Where every email stands</h2>
        <div class="bar">${order.map((k) => s.by_label[k] ? `<span title="${LABEL_TEXT[k]}: ${s.by_label[k]}" style="width:${(s.by_label[k] / total) * 100}%;background:${COLORS[k]}"></span>` : '').join('')}</div>
        <div class="legend">${order.filter((k) => s.by_label[k]).map((k) => `<span><i style="background:${COLORS[k]}"></i>${LABEL_TEXT[k]} ${s.by_label[k]}</span>`).join('') || 'Nothing sent yet.'}</div>
        <h2 style="margin-top:22px">Last 30 days</h2>
        ${dailyChart(s.daily)}
      </div>
      <div class="card">
        <h2>Latest responses</h2>
        ${s.recent_inbound.length ? `<ul class="timeline">${s.recent_inbound.map((i) => `
          <li><div class="small muted">${fmtDate(i.received_at)}</div>
          <div>${badge(i.classification)} ${i.sentiment ? badge(i.sentiment) : ''}<br>
          ${i.contact_id ? `<a href="#/contact/${i.contact_id}">${esc(i.contact_name || i.from_email)}</a>` : esc(i.from_email)}
          <div class="small muted">${esc((i.snippet || '').slice(0, 120))}</div></div></li>`).join('')}</ul>` : '<p class="muted">Replies, auto-replies and bounces will show up here.</p>'}
        <a href="#/inbox">Open inbox →</a>
      </div>
    </div>`;
}
actions['send-all-new'] = () => run(async () => {
  const r = await GET('/contacts?status=new&limit=1');
  if (!r.total) return toast('No new contacts to email');
  openSendModal({ filter: { status: 'new' } }, r.total, 'Every contact that has never been emailed');
});

function dailyChart(rows) {
  if (!rows.length) return '<p class="muted">No sends yet.</p>';
  // Fill a continuous 30-day axis so gaps show as empty days.
  const byDay = Object.fromEntries(rows.map((r) => [r.d, r]));
  const days = [];
  for (let i = 29; i >= 0; i--) {
    const d = new Date(Date.now() - i * 864e5).toISOString().slice(0, 10);
    days.push(byDay[d] || { d, sent: 0, opened: 0, replied: 0 });
  }
  const max = Math.max(...days.map((r) => r.sent), 1);
  const w = 100 / days.length;
  const bar = (r, i, k, j, color) => {
    const h = (r[k] / max) * 36;
    return h ? `<rect x="${i * w + w * 0.12 + j * w * 0.26}" width="${w * 0.24}" y="${38 - h}" height="${h}" fill="${color}" rx=".3"><title>${r.d}: ${r.sent} sent, ${r.opened} opened, ${r.replied} replied</title></rect>` : '';
  };
  return `<svg viewBox="0 0 100 40" preserveAspectRatio="none" style="width:100%;height:150px">
    <line x1="0" x2="100" y1="38" y2="38" stroke="var(--line)" stroke-width=".3"/>
    ${days.map((r, i) => bar(r, i, 'sent', 0, '#a5b4fc') + bar(r, i, 'opened', 1, '#4f46e5') + bar(r, i, 'replied', 2, '#059669')).join('')}
  </svg><div class="legend" style="justify-content:space-between"><span>${days[0].d.slice(5)}</span><span><i style="background:#a5b4fc"></i>Sent <i style="background:#4f46e5;margin-left:10px"></i>Opened <i style="background:#059669;margin-left:10px"></i>Replied</span><span>today</span></div>`;
}

// ------------------------------------------------------------------ contacts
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
      <select id="f-list"><option value="">All lists</option>${lsts.map((l) => `<option value="${l.id}" ${String(q.list_id) === String(l.id) ? 'selected' : ''}>${esc(l.name)}</option>`).join('')}</select>
      <select id="f-sort">${Object.entries({ recent: 'Newest', name: 'Name', company: 'Company', status: 'Status', last_contacted: 'Last contacted' }).map(([k, v]) => `<option value="${k}" ${q.sort === k ? 'selected' : ''}>Sort: ${v}</option>`).join('')}</select>
      <div class="spacer" style="flex:1"></div>
      <span class="muted small" id="sel-count"></span>
      <button class="btn primary" id="send-btn">Send email</button>
      <button class="btn" id="export-btn">Export</button>
      <button class="btn danger hidden" id="del-btn">Delete</button>
    </div>
    <div class="table-wrap" id="tbl"></div>`;
  const selected = new Set();
  let data = { items: [], total: 0 };
  const filter = () => ({ q: $('#f-q').value.trim(), status: $('#f-status').value, list_id: $('#f-list').value });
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
        <td><div class="who">${avatar(name(c))}<div><b>${esc(name(c))}</b><div class="sub">${esc(c.email)}</div></div></div></td>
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
  ['#f-status', '#f-list', '#f-sort'].forEach((s) => $(s).addEventListener('change', () => { q.offset = 0; selected.clear(); load(); }));
  $('#send-btn').addEventListener('click', () => {
    if (selected.size) return openSendModal({ contact_ids: [...selected] }, selected.size, 'Selected contacts');
    if (!data.total) return toast('No contacts to send to', true);
    const f = filter();
    const desc = [f.status && `status “${LABEL_TEXT[f.status]}”`, f.list_id && `list “${lsts.find((l) => String(l.id) === f.list_id)?.name}”`, f.q && `matching “${f.q}”`].filter(Boolean).join(', ');
    openSendModal({ filter: f }, data.total, desc ? `All contacts with ${desc}` : 'Every contact in the CRM');
  });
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
      <button class="link small" data-action="view-message" data-id="${m.id}">View email</button>` })),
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
    ${!managedCo && c.status === 'customer' ? `<div class="notice">${esc(name(c))} is a customer. Convert ${esc(c.company?.name || 'them')} to an active account to hand them to an account manager.
      <button class="btn sm" data-action="convert-contact" data-id="${c.id}" data-name="${esc(c.company?.name || name(c))}" style="margin-left:8px">Convert to active account</button></div>` : ''}
    ${c.suppressed ? `<div class="notice">This address is suppressed (${esc(c.suppressed.reason)}) and won't be emailed. <button class="link" id="unsuppress">Remove from suppression list</button></div>` : ''}
    ${c.returns_at ? `<div class="notice">Out of office — back on ${esc(c.returns_at)}.</div>` : ''}
    <div class="grid g3">
      <div class="card"><h2>Activity</h2>${tl.length ? `<ul class="timeline">${tl.map((t) => `<li><div class="small muted">${fmtDate(t.at)}</div><div>${t.html}</div></li>`).join('')}</ul>` : '<p class="muted">No activity yet.</p>'}</div>
      <div>
        <div class="card"><h2>Details</h2>
          <dl class="kv">
            <dt>Email</dt><dd>${esc(c.email)}</dd>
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
  $('#status-sel').addEventListener('change', (e) => run(async () => { if (!e.target.value) return; await api('PATCH', `/contacts/${c.id}`, { status: e.target.value }); toast('Status updated'); route(); }));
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
    .map(([k, l]) => `<label>${l}<input name="${k}" value="${esc(co[k] || '')}"></label>`).join('')}
          <label>Description<textarea name="description" style="min-height:70px;font-family:inherit">${esc(co.description || '')}</textarea></label>
          <label>Notes<textarea name="notes" style="min-height:70px;font-family:inherit">${esc(co.notes || '')}</textarea></label>
          <button class="btn primary">Save</button>
        </form></div></div>
    </div>`;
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
  $('#co-form').addEventListener('submit', (e) => run(async () => { e.preventDefault(); await api('PATCH', `/companies/${co.id}`, Object.fromEntries(new FormData(e.target))); toast('Saved'); }));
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
  ${APP} no longer emails ${esc(who)}: no campaigns, follow-ups or automatic replies. Write from your own Outlook mailbox instead.</div>`;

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
  'company.linkedin': 'Company LinkedIn', 'company.phone': 'Company phone', 'company.location': 'Company address', 'company.description': 'Company description',
};

async function renderImport() {
  view.innerHTML = `<div class="head"><h1>Import contacts</h1></div>
    <div class="card"><div class="drop" id="drop"><h2>Drop a CSV or Excel (.xlsx) file here</h2><p class="muted">or click to choose a file — exports from Apollo, LinkedIn, ZoomInfo, Hunter or your own spreadsheet all work</p>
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
  let p;
  try { p = await api('POST', '/import/preview', fd); } catch (e) { $('#mapping').innerHTML = `<div class="card err">${esc(e.message)}</div>`; return; }
  const [tpls, accs] = await Promise.all([templates(true), accounts(true).then((x) => x.filter((a) => a.outreach))]);
  const opts = (sel) => `<option value="ignore">— Don't import —</option>
    <option value="extra" ${sel.startsWith('extra.') ? 'selected' : ''}>Keep as extra field</option>
    ${p.fields.map((f) => `<option value="${f}" ${sel === f ? 'selected' : ''}>${FIELD_LABELS[f] || f}</option>`).join('')}`;
  $('#mapping').innerHTML = `
    <div class="card"><h2>${esc(p.filename)} — ${p.total.toLocaleString()} rows, ${p.with_email.toLocaleString()} with an email address</h2>
      <p class="muted small">We matched your columns automatically. Check them, then import. Existing contacts (same email) are enriched — empty fields filled in, nothing overwritten unless you tick the box.
      People are grouped into companies by website/email domain and company name.</p>
      <div class="table-wrap"><table><thead><tr><th>Your column</th><th>Imports as</th><th>Sample values</th></tr></thead><tbody>
      ${p.headers.map((h, i) => `<tr><td><b>${esc(h)}</b></td><td><select data-h="${i}">${opts(p.mapping[h] || 'ignore')}</select></td>
        <td class="small muted">${p.sample.map((r) => esc(r[h])).filter(Boolean).slice(0, 3).join(' · ')}</td></tr>`).join('')}
      </tbody></table></div></div>
    <div class="card"><div class="form">
      <div class="row"><label>List name<input id="list-name" value="${esc(p.filename.replace(/\.[^.]+$/, ''))}"></label></div>
      <label class="check"><input type="checkbox" id="overwrite"> Overwrite existing contact details with values from this file</label>
      <label class="check"><input type="checkbox" id="send-now" ${tpls.length && accs.length ? '' : 'disabled'}> Email the contacts as soon as they're saved (one click)</label>
      <div class="row hidden" id="send-opts">
        <label>Template<select id="imp-tpl">${tpls.map((t) => `<option value="${t.id}">${esc(t.name)}</option>`).join('')}</select></label>
        <label>Send from<select id="imp-acc">${accs.length > 1 ? `<option value="rotate">All ${accs.length} sending subdomains, spread evenly (recommended)</option>` : ''}${accs.map((a) => `<option value="${a.id}">Only ${esc(a.from_email)}</option>`).join('')}</select></label>
        <label>Who<select id="imp-who"><option value="new">Only contacts new to the CRM</option><option value="all">Everyone in this file</option></select></label>
      </div>
      ${!tpls.length || !accs.length ? `<p class="muted small">To send on import, first ${!accs.length ? '<a href="#/setup">set up your sending subdomains</a>' : ''}${!tpls.length && !accs.length ? ' and ' : ''}${!tpls.length ? '<a href="#/templates/new">create a template</a>' : ''}.</p>` : ''}
      <div><button class="btn primary" id="do-import">Import ${p.with_email.toLocaleString()} contacts</button></div>
    </div></div>
    <div id="import-result"></div>`;
  $('#send-now').addEventListener('change', (e) => $('#send-opts').classList.toggle('hidden', !e.target.checked));
  $('#do-import').addEventListener('click', () => run(async () => {
    const mapping = {};
    $$('select[data-h]').forEach((s) => { const h = p.headers[s.dataset.h]; mapping[h] = s.value === 'extra' ? `extra.${h}` : s.value; });
    if (!Object.values(mapping).includes('contact.email')) return toast('Pick which column holds the email address', true);
    $('#do-import').disabled = true;
    $('#do-import').textContent = 'Importing…';
    const send = $('#send-now').checked;
    const r = await api('POST', '/import/commit', {
      upload_id: p.upload_id, mapping, list_name: $('#list-name').value, overwrite: $('#overwrite').checked,
      ...(send ? { send_template_id: Number($('#imp-tpl').value), account_id: $('#imp-acc').value === 'rotate' ? 'rotate' : Number($('#imp-acc').value), send_to: $('#imp-who').value } : {}),
    });
    cache = {};
    $('#mapping').innerHTML = `<div class="card"><h2>Import complete</h2>
      <div class="tiles"><div class="tile"><div class="l">New contacts</div><div class="v">${r.created}</div></div>
      <div class="tile"><div class="l">Updated</div><div class="v">${r.updated}</div></div>
      <div class="tile"><div class="l">Unchanged</div><div class="v">${r.unchanged}</div></div>
      <div class="tile"><div class="l">New companies</div><div class="v">${r.companies_created}</div></div>
      <div class="tile"><div class="l">Skipped rows</div><div class="v">${r.skipped.length}</div></div>
      ${r.send ? `<div class="tile"><div class="l">Emails queued</div><div class="v">${r.send.error ? '0' : r.send.queued}</div></div>` : ''}</div>
      ${r.send?.error ? `<p class="err">Emails not queued: ${esc(r.send.error)}</p>` : ''}
      ${r.skipped.length ? `<details><summary class="muted">Skipped rows</summary><ul class="small">${r.skipped.slice(0, 200).map((s) => `<li>Row ${s.row}: ${esc(s.reason)} ${esc(s.name || '')}</li>`).join('')}</ul></details>` : ''}
      <p><a class="btn" href="#/contacts?list_id=${r.list_id}">View contacts</a>
      ${r.send?.campaign_id ? `<a class="btn" href="#/campaign/${r.send.campaign_id}">Track the emails</a>` : `<button class="btn primary" data-action="send-list" data-id="${r.list_id}" data-n="${r.contact_ids.length}" data-name="${esc($('#list-name')?.value || 'imported list')}">Send email to this list</button>`}</p></div>`;
  }).finally(() => { const b = $('#do-import'); if (b) { b.disabled = false; } }));
}

// ------------------------------------------------------------------ templates
async function renderTemplates() {
  const tpls = await templates(true);
  view.innerHTML = `<div class="head"><h1>Email templates</h1><div class="spacer"></div><a class="btn primary" href="#/templates/new">New template</a></div>
    <div class="table-wrap">${tpls.length ? `<table><thead><tr><th>Template</th><th>Subject</th><th>Sent</th><th>Opened</th><th>Replied</th><th></th></tr></thead><tbody>
    ${tpls.map((t) => `<tr class="click" data-id="${t.id}"><td><b>${esc(t.name)}</b></td><td>${esc(t.subject)}</td><td>${t.sent}</td>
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
        <label>Subject<input name="subject" required value="${esc(t.subject)}"></label>
        <label>Body <span class="small">(plain text or HTML)</span><textarea name="body" required>${esc(t.body)}</textarea></label>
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
  f.addEventListener('submit', (e) => run(async () => {
    e.preventDefault();
    const body = { name: f.name.value, subject: f.subject.value, body: f.body.value };
    if (id === 'new') { const r = await api('POST', '/templates', body); toast('Template created'); go(`#/templates/${r.id}`); } else { await api('PUT', `/templates/${id}`, body); toast('Saved'); }
    cache.templates = null;
  }));
}

// ------------------------------------------------------------------ campaigns
async function renderCampaigns() {
  const cs = await GET('/campaigns');
  const r = (n, d) => (d ? `${n} <span class="muted small">${pct(n / d)}</span>` : n || 0);
  view.innerHTML = `<div class="head"><h1>Campaigns</h1><span class="muted">every one-click send creates a campaign</span></div>
    <div class="table-wrap">${cs.length ? `<table><thead><tr><th>Campaign</th><th>Total</th><th>Queued</th><th>Sent</th><th>Opened</th><th>Clicked</th><th>Replied</th><th>Auto-reply</th><th>Ignored</th><th>Bounced</th><th>Unsub.</th></tr></thead><tbody>
    ${cs.map((c) => `<tr class="click" data-id="${c.id}"><td><b>${esc(c.name)}</b><div class="sub">${esc(c.template_name || '')} · ${esc(c.from_email || '')} · ${fmtDate(c.created_at)}</div></td>
      <td>${c.total}</td><td>${c.queued || 0}</td><td>${c.sent || 0}</td><td>${r(c.opened, c.sent)}</td><td>${r(c.clicked, c.sent)}</td><td>${r(c.replied, c.sent)}</td>
      <td>${c.auto_reply || 0}</td><td>${(c.ignored || 0) + (c.opened_no_reply || 0)}</td><td>${r(c.bounced, c.sent + c.bounced)}</td><td>${c.unsubscribed || 0}</td></tr>`).join('')}</tbody></table>`
    : '<div class="empty">No campaigns yet. Select contacts and click <b>Send email</b>.</div>'}</div>`;
  $$('tr.click').forEach((tr) => tr.addEventListener('click', () => go(`#/campaign/${tr.dataset.id}`)));
}

async function renderCampaign(id, query) {
  const [cs, msgs] = await Promise.all([GET('/campaigns'), GET(`/campaigns/${id}/messages${query.label ? `?label=${encodeURIComponent(query.label)}` : ''}`)]);
  const c = cs.find((x) => String(x.id) === id);
  if (!c) throw new Error('Campaign not found');
  const tabs = ['', 'queued', 'sent', 'opened', 'clicked', 'replied', 'auto_reply', 'left_company', 'opened_no_reply', 'ignored', 'bounced', 'blocked', 'unsubscribed', 'failed'];
  view.innerHTML = `<div class="head"><a href="#/campaigns"><svg><use href="#i-back"/></svg>Campaigns</a></div>
    <div class="head"><h1>${esc(c.name)}</h1><div class="spacer"></div>
      ${c.queued ? `<button class="btn danger" id="cancel">Cancel ${c.queued} queued</button>` : ''}<button class="btn" id="refresh">Refresh</button></div>
    <div class="tiles">
      <div class="tile"><div class="l">Sent</div><div class="v">${c.sent || 0}/${c.total}</div></div>
      <div class="tile"><div class="l">Opened</div><div class="v">${pct(c.sent ? c.opened / c.sent : 0)}</div></div>
      <div class="tile"><div class="l">Replied</div><div class="v">${pct(c.sent ? c.replied / c.sent : 0)}</div></div>
      <div class="tile"><div class="l">Auto-replies</div><div class="v">${c.auto_reply || 0}</div></div>
      <div class="tile"><div class="l">Bounced/blocked</div><div class="v">${c.bounced || 0}</div></div>
    </div>
    <div class="toolbar chips">${tabs.map((t) => `<a class="btn sm ${(query.label || '') === t ? 'primary' : ''}" href="#/campaign/${id}${t ? `?label=${t}` : ''}">${t ? LABEL_TEXT[t] : 'All'}</a>`).join('')}</div>
    <div class="table-wrap">${msgs.length ? `<table><thead><tr><th>Recipient</th><th>Company</th><th>Label</th><th>Sent</th><th>Opens</th><th>Clicks</th><th></th></tr></thead><tbody>
    ${msgs.map((m) => `<tr><td>${m.contact_id ? `<a href="#/contact/${m.contact_id}">${esc(m.full_name || m.to_email)}</a>` : esc(m.to_email)}<div class="sub">${esc(m.to_email)}</div></td>
      <td>${esc(m.company_name || '')}</td><td>${badge(m.label)}${m.error && m.label !== 'cancelled' ? `<div class="sub err">${esc(m.error.slice(0, 120))}</div>` : ''}</td>
      <td class="nowrap">${m.sent_at ? fmtDate(m.sent_at) : `<span class="muted">${m.status === 'queued' ? `scheduled ${fmtDate(m.scheduled_at)}` : esc(m.status)}</span>`}</td>
      <td>${m.open_count || ''}</td><td>${m.click_count || ''}</td><td><button class="link small" data-action="view-message" data-id="${m.id}">View</button></td></tr>`).join('')}</tbody></table>` : '<div class="empty">Nothing here.</div>'}</div>`;
  $('#refresh').addEventListener('click', route);
  $('#cancel')?.addEventListener('click', () => run(async () => { if (!confirm('Cancel all emails that have not been sent yet?')) return; const r = await api('POST', `/campaigns/${id}/cancel`); toast(`Cancelled ${r.cancelled}`); route(); }));
  if (c.queued) { clearTimeout(renderCampaign.t); renderCampaign.t = setTimeout(() => { if (location.hash.startsWith(`#/campaign/${id}`)) route(); }, 8000); }
}

// ------------------------------------------------------------------ inbox
async function renderInbox(query) {
  const needsView = query.needs === '1' || query.needs === 'done';
  const qs = query.needs ? `?needs=${query.needs}` : query.classification ? `?classification=${query.classification}` : '';
  const [items, counts] = await Promise.all([GET(`/inbound${qs}`), GET('/inbound/counts')]);
  const types = ['reply', 'out_of_office', 'auto_reply', 'left_company', 'unsubscribe', 'bounce', 'blocked', 'delayed'];
  const cur = query.needs ? `needs-${query.needs}` : query.classification || '';
  const chip = (key, href, text) => `<a class="btn sm ${cur === key ? 'primary' : ''}" href="#/inbox${href}">${text}</a>`;
  const HOW = { kokal: 'Answered from ' + APP + '', outlook: 'Answered in Outlook', done: 'Marked done' };
  view.innerHTML = `<div class="head"><h1>Inbox</h1><span class="muted">everything that came back from your outreach</span><div class="spacer"></div>
    <button class="btn" id="poll">Check mail now</button></div>
    <div class="toolbar chips">
      ${chip('needs-1', '?needs=1', `Needs reply${counts.needs_reply ? ` <span class="nav-count">${counts.needs_reply}</span>` : ''}`)}
      ${chip('needs-done', '?needs=done', 'Answered')}
      ${chip('', '', 'All')}
      ${types.map((t) => chip(t, `?classification=${t}`, LABEL_TEXT[t])).join('')}</div>
    ${query.needs === '1' ? '<p class="muted small">Human replies that ask a question or show interest. Outreach to these people has stopped; answer them yourself, from your main mailbox or in Outlook.</p>' : ''}
    <div class="table-wrap">${items.length ? `<table><thead><tr><th>Received</th><th>From</th><th>Type</th><th>Message</th><th>${needsView ? 'Your reply' : 'What ' + APP + ' did'}</th></tr></thead><tbody>
    ${items.map((i) => {
    const alts = JSON.parse(i.alternate_emails || '[]');
    const open = i.needs_response && !i.handled_at;
    return `<tr class="${open ? 'needs-row' : ''}"><td class="nowrap">${fmtDate(i.received_at)}</td>
      <td><div class="who">${avatar(i.contact_name || i.from_name || i.from_email)}<div>${i.contact_id ? `<a href="#/contact/${i.contact_id}"><b>${esc(i.contact_name || i.from_email)}</b></a>` : `<b>${esc(i.from_name || i.from_email)}</b>`}<div class="sub">${esc(i.from_email)}</div>
        ${i.company_id ? `<div class="sub"><a href="#/company/${i.company_id}">${esc(i.company_name)}</a></div>` : ''}</div></div></td>
      <td>${badge(i.classification)} ${i.sentiment ? badge(i.sentiment) : ''}${i.needs_response ? `<div class="sub">${esc(i.response_reason || '')}</div>` : ''}</td>
      <td><b>${esc(i.subject || '')}</b><div class="snippet small">${esc((i.snippet || '').slice(0, 300))}</div></td>
      <td class="small">${open ? `<div class="btn-row"><button class="btn sm primary" data-action="reply-in" data-id="${i.id}">Reply</button>
          <button class="btn sm" data-action="reply-outlook" data-id="${i.id}">Outlook</button>
          <button class="btn sm" data-action="reply-done" data-id="${i.id}">Done</button></div>`
        : i.handled_at ? `${esc(HOW[i.handled_how] || 'Answered')} · ${fmtDate(i.handled_at)}<br><button class="link small" data-action="reply-in" data-id="${i.id}">View</button> · <button class="link small" data-action="reply-reopen" data-id="${i.id}">Move back to Needs reply</button>`
        : `${i.return_date ? `Back ${esc(i.return_date)}: follow-up scheduled after return<br>` : ''}${alts.length ? `Alternates: ${alts.map((a) => esc(a.email)).join(', ')}` : ''}${!i.message_id ? '<span class="muted">not linked to an outreach email</span>' : ''}`}</td></tr>`;
  }).join('')}</tbody></table>` : `<div class="empty">${query.needs === '1' ? 'Nothing waiting for you. Replies with a question will show up here.' : 'Nothing yet. Replies are read from your sending mailboxes (Email setup).'}</div>`}</div>`;
  $('#poll').addEventListener('click', () => run(async () => {
    $('#poll').disabled = true; $('#poll').textContent = 'Checking…';
    const r = await api('POST', '/inbox/poll');
    const errs = Object.values(r).filter((x) => x.error);
    toast(errs.length ? `Error: ${errs[0].error}` : `Checked: ${Object.values(r).reduce((a, x) => a + (x.processed || 0), 0)} new`, !!errs.length);
    route();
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
async function renderSetup() {
  const ov = await GET('/setup');
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  const hasDomains = ov.subdomains.length > 0;
  const srv = ov.server;
  const ck = srv.check;
  const checkOf = (d) => Object.fromEntries((d?.last_check?.checks || []).map((c) => [`${c.type}:${c.name}`, c]));
  const srvChk = checkOf({ last_check: srv.last_check });
  if (ck?.ptr) srvChk[`PTR:${srv.ip}`] = { status: ck.ptr.ok ? 'ok' : ck.ptr.found.length ? 'different' : 'missing' };
  const recRow = (r, c) => `<tr><td>${r.type}</td><td><code>${esc(r.host)}</code><div class="sub">${esc(r.name)}</div></td>
    <td class="small" style="max-width:420px"><code style="overflow-wrap:anywhere">${r.priority != null ? `${r.priority} ` : ''}${esc(r.value)}</code><div class="sub">${esc(r.purpose)}</div></td>
    <td>${c ? `<span class="badge ${c.status === 'ok' ? 'b-replied' : 'b-bounced'}">${STATUS_TEXT[c.status]}</span>` : '<span class="muted small">not checked</span>'}</td>
    <td>${r.panel ? '' : `<button class="btn sm" data-action="copy" data-v="${esc(r.value)}">Copy</button>`}</td></tr>`;
  const recTable = (recs, chk) => `<div class="table-wrap"><table><thead><tr><th>Type</th><th>Host</th><th>Value</th><th>Status</th><th></th></tr></thead><tbody>
    ${recs.map((r) => recRow(r, chk[`${r.type}:${r.name}`])).join('')}</tbody></table></div>`;
  const allOk = (recs, chk) => recs.length && recs.every((r) => chk[`${r.type}:${r.name}`]?.status === 'ok');
  const state = (ok, bad, text) => `<span class="badge ${ok ? 'b-replied' : bad ? 'b-bounced' : ''}">${esc(text)}</span>`;
  const sending = ov.subdomains.filter((d) => d.account);

  view.innerHTML = `<div class="head"><h1>Email setup</h1><span class="muted">your main domain in, every setting out</span></div>
    <div class="notice lock">${APP} has its own mail server. It sends from ${hasDomains ? ov.subdomains.length : 'a few'} sending subdomains, spread evenly so none gets overheated, and never from <b>${esc(ov.main_domain || 'your main domain')}</b>. Your Outlook mail on ${esc(ov.main_domain || 'the main domain')} and its DNS records stay as they are. Every email has the same reply address, <b>${esc(srv.reply_to || 'replies@reply.your-domain')}</b>, so all replies and bounces come back to one inbox, here in ${APP}.</div>

    <div class="card setup-step"><h2><span class="step-n">1</span>Your domain</h2>
      <form class="form" id="s1"><div class="row">
        <label>Main domain<input name="main_domain" required value="${esc(ov.main_domain)}" placeholder="kokallogistics.com" autocapitalize="off" spellcheck="false" ${ov.locked_domain ? 'readonly title="The domain you signed up with"' : ''}></label>
        <label>Sending subdomains<select name="count">${[2, 3, 4, 5, 6].map((n) => `<option ${Math.max(ov.subdomains.length, 3) === n ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
      </div><div class="row">
        <label>Sender name (what people see)<input name="sender_name" value="${esc(ov.sender_name)}" placeholder="Your company name"></label>
        <label>Forward questions to (optional)<input name="forward_to" type="email" value="${esc(srv.forward_to)}" placeholder="you@${esc(ov.main_domain || 'kokallogistics.com')}"></label>
      </div>
      <details class="sd"><summary class="small muted">More options</summary><div class="row">
        <label>Sender address before @<input name="mailbox_name" value="${esc(ov.mailbox_name)}"></label>
        ${srv.ip_fixed ? '' : `<label>Server IP <span class="muted small">(found automatically)</span><input name="server_ip" value="${esc(srv.ip)}" placeholder="72.61.10.20" inputmode="decimal"></label>`}
      </div></details>
      <div><button class="btn primary">${hasDomains ? 'Update' : 'Show my DNS settings'}</button></div></form>
      <p class="small muted">No mailboxes to create and no passwords. Each subdomain warms up on its own: about 10 emails a day at first, rising to 120 a day, inside office hours.</p>
    </div>

    ${hasDomains ? `<div class="card setup-step"><h2><span class="step-n">2</span>Add these DNS records</h2>
      <ol class="steps">
        <li>Open the DNS editor for <b>${esc(ov.main_domain)}</b> (wherever its nameservers point: Hostinger, Microsoft, or another host).</li>
        <li><b>Add</b> the records below. Don't edit or delete any record that's already there: those run your Outlook mail.</li>
        ${srv.shared ? `<li>Nothing to do on a server: ${APP} sends for you from its shared mail server <code>${esc(srv.mail_host)}</code>.</li>` : `<li>In Hostinger hPanel, open your VPS → Settings → <b>Reverse DNS (PTR)</b> and set it to <code>${esc(srv.mail_host)}</code>.</li>`}
      </ol>
      <div class="toolbar"><button class="btn" data-action="copy" data-v="${esc(ov.dns_text)}">Copy all records</button><button class="btn" id="s-check">Check everything</button><span class="small muted" id="s-check-out"></span></div>
      <details class="sd" ${allOk(srv.records, srvChk) ? '' : 'open'}><summary class="sd-head"><b>${srv.shared ? 'Reply inbox' : 'Mail server and reply inbox'}</b> ${allOk(srv.records, srvChk) ? '<span class="badge b-replied">all records found</span>' : ''}<span class="muted small">${esc(srv.mail_host)} · ${esc(srv.ip || 'IP not known yet')}</span></summary>
        ${srv.ip ? '' : '<p class="err small">' + APP + ' couldn\'t find this server\'s IP. Enter it under “More options” in step 1 (Hostinger hPanel → VPS → Overview).</p>'}
        ${recTable(srv.records, srvChk)}</details>
      ${ov.subdomains.map((d) => {
    const chk = checkOf(d);
    const ok = allOk(d.records, chk);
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
        <tr><td>Reply inbox</td><td>${srv.inbound_port ? state(true, false, 'listening') : state(false, true, 'off')}</td>
          <td class="small muted">${srv.inbound_port ? `Receives mail for ${esc(srv.reply_domain)} on port 25.` : 'Start ' + APP + ' with the deploy kit (it maps port 25) so replies and bounces can arrive.'}</td></tr>
      </tbody></table></div>
      <form class="form" id="s-test" style="margin-top:14px"><div class="row">
        <label>Send a test to<input name="to" type="email" required placeholder="you@gmail.com"></label>
        <label>From<select name="account_id">${sending.map((d) => `<option value="${d.account.id}">${esc(d.mailbox)}</option>`).join('')}</select></label>
      </div><div><button class="btn primary" ${sending.length ? '' : 'disabled'}>Send test email</button></div></form>
      <div id="s-test-out" class="small"></div>
      <details class="sd"><summary class="small muted">Answer replies from inside ${APP} (optional)</summary>
        <p class="small muted">Without this, the Inbox opens each reply in Outlook for you. To press <b>Send reply</b> in ${APP} instead, connect your main mailbox. It's used only for those replies and never read. Microsoft 365 turns off password sign-in for SMTP by default from the end of December 2026; your admin can turn it back on for this mailbox.</p>
        <form class="form" id="s-main" autocomplete="off"><div class="row">
          <label>Email on ${esc(ov.main_domain)}<input name="email" type="email" value="${esc(ov.main_mailbox?.email || '')}" placeholder="you@${esc(ov.main_domain)}"></label>
          <label>Password${ov.main_mailbox ? ' (leave empty to keep it)' : ''}<input name="password" type="password" autocomplete="new-password"></label>
          <label>Hosted by<select name="provider">${Object.entries(ov.main_providers).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join('')}</select></label>
        </div><div><button class="btn">Connect and test</button></div></form>
        <div id="s-main-out" class="small"></div></details>
    </div>` : ''}

    ${sending.length ? `<div class="card"><h2>Sending today</h2><div class="table-wrap"><table><thead><tr><th>Sender</th><th>DNS</th><th>Sent today</th><th>Queued</th><th>Status</th></tr></thead><tbody>
      ${sending.map((d) => `<tr><td><b>${esc(d.mailbox)}</b></td><td>${healthBadge(d.health)}</td>
        <td>${d.account.sent_today} of ${d.account.allowance}<div class="load"><span style="width:${Math.min(100, (d.account.sent_today / Math.max(1, d.account.allowance)) * 100)}%;background:var(--accent)"></span></div></td>
        <td>${d.account.queued}</td>
        <td class="small">${d.account.paused ? `<span class="badge b-bounced">paused</span> ${esc(d.account.pause_reason || '')}` : '<span class="badge b-replied">ready</span>'}</td></tr>`).join('')}
      </tbody></table></div><p class="small">Replies go to <b>${esc(srv.reply_to)}</b>${srv.forward_to ? `; the ones that need you are forwarded to <b>${esc(srv.forward_to)}</b>` : ''}.${ov.main_mailbox ? ` Manual replies from ${APP} go out from <b>${esc(ov.main_mailbox.email)}</b>.` : ''}</p></div>` : ''}`;

  $('#s1').addEventListener('submit', (e) => run(async () => {
    e.preventDefault();
    const b = Object.fromEntries(new FormData(e.target));
    b.timezone = tz;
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

async function renderSettings() {
  const [accs, s, sup, tpls] = await Promise.all([accounts(true), GET('/settings'), GET('/suppressions'), templates(true)]);
  view.innerHTML = `<div class="head"><h1>Settings</h1></div>
    ${ME.is_admin && (!ME.multi_company || ME.platform_admin) ? `<div class="card"><h2>Branding</h2>
      <p class="small muted">Your CRM's name, colour and logo: shown on every page, the sign-in screen and the emails it sends your team.</p>
      <form class="form" id="brf"><div class="row"><label>Name<input name="name" value="${esc(BRAND.name)}" required maxlength="40"></label>
        <label>Colour<input name="color" type="color" value="${esc(BRAND.color)}"></label></div>
        <div class="row"><label>Logo <span class="muted small">(PNG, JPG, WebP or SVG, up to 300 KB)</span><input name="logo" type="file" accept="image/png,image/jpeg,image/webp,image/svg+xml"></label>
        <div class="brand-preview">${brandMark()}<span>${esc(APP)}</span>${BRAND.logo ? '<button class="link small" type="button" id="br-nologo">Remove logo</button>' : ''}</div></div>
        <div><button class="btn">Save branding</button></div></form></div>` : ''}
    ${ME.user ? `<div class="card"><h2>Your account</h2><p class="small muted">${esc(ME.user.name)} · ${esc(ME.user.email)} · ${ME.is_admin ? 'admin' : 'member'} of ${esc(ME.workspace.name)}</p>
      <form class="form" id="pwf"><div class="row"><label>Current password<input type="password" name="current" autocomplete="current-password" required></label>
        <label>New password<input type="password" name="password" autocomplete="new-password" minlength="8" required></label></div>
        <div><button class="btn">Change password</button></div></form></div>` : ''}
    <div class="card"><div class="head"><h2 style="margin:0">Mailboxes</h2><div class="spacer"></div><a class="btn primary" href="#/setup">Email setup</a><button class="btn" id="add-acc">Add one by hand</button></div>
      <p class="small muted">Senders are created in <a href="#/setup">Email setup</a> from your main domain: no passwords, no server names. Edit one here only to change its speed, hours or signature.</p>
      ${accs.filter((a) => a.paused).map((a) => `<div class="notice"><b>${esc(a.from_email)} is paused</b> until ${fmtDate(a.paused_until)}: ${esc(a.pause_reason || '')}
        <button class="link" data-action="resume-acc" data-id="${a.id}">Resume now</button></div>`).join('')}
      ${accs.length ? `<div class="table-wrap"><table><thead><tr><th>Account</th><th>SMTP</th><th>Inbox (IMAP)</th><th>Speed</th><th></th></tr></thead><tbody>
      ${accs.map((a) => `<tr><td><b>${esc(a.from_name || a.name)}</b><div class="sub">${esc(a.from_email)}</div>${a.main ? '<span class="badge b-lead">Main domain · your replies only</span>' : a.inbox ? '<span class="badge b-replied">Reply inbox</span>' : '<span class="badge b-active">Outreach</span>'}${a.active ? '' : ' <span class="badge">inactive</span>'}${a.paused ? ' <span class="badge b-bounced">paused</span>' : ''}</td>
        <td class="small">${a.direct || a.inbox ? '' + APP + ' mail server' : `${esc(a.smtp_host)}:${a.smtp_port}`}</td>
        <td class="small">${a.imap_host ? `${esc(a.imap_host)}<div class="sub">${a.imap_error ? `<span class="err">${esc(a.imap_error)}</span>` : a.imap_last_check ? `checked ${fmtDate(a.imap_last_check)}` : 'not checked yet'}</div>` : a.direct || a.inbox ? '<span class="sub">' + APP + ' reply inbox</span>' : a.main ? '<span class="sub">not read</span>' : '<span class="err">not set — no reply detection</span>'}</td>
        <td class="small">${a.min_delay_sec}–${a.max_delay_sec}s gaps · ${a.allowance_today}/day today${Number(a.warmup_enabled) && a.allowance_today < a.daily_limit ? ` (warming up to ${a.daily_limit})` : ''}
          <div class="sub">${esc(a.window_start)}–${esc(a.window_end)} ${esc(a.timezone)}</div>${a.warnings.length ? `<div class="sub err">${a.warnings.length} speed warning${a.warnings.length > 1 ? 's' : ''}</div>` : ''}</td>
        <td class="nowrap" style="text-align:right"><button class="btn sm" data-action="test-acc" data-id="${a.id}">Test</button>
          <button class="btn sm" data-action="test-send" data-id="${a.id}">Send test</button>
          <button class="btn sm" data-action="edit-acc" data-id="${a.id}">Edit</button>
          <button class="btn sm danger" data-action="del-acc" data-id="${a.id}">Delete</button></td></tr>`).join('')}</tbody></table></div>`
    : '<p class="muted">Connect the mailbox you send from. SMTP sends the emails; IMAP lets ' + APP + ' read replies, out-of-office messages and bounces.</p>'}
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
}
actions.unsup = (el) => run(async () => { await api('DELETE', `/suppressions/${encodeURIComponent(el.dataset.email)}`); route(); });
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

async function accountForm(a) {
  const isNew = !a.id;
  const speeds = await GET('/pacing/presets');
  const tz = a.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  const caps = (() => { try { return JSON.parse(a.provider_caps || 'null') || speeds['outlook-safe'].provider_caps; } catch { return speeds['outlook-safe'].provider_caps; } })();
  const sp = isNew ? { ...speeds['outlook-safe'], speed_preset: 'outlook-safe' } : a;
  const days = String(sp.send_days ?? '1,2,3,4,5').split(',');
  const sameLogin = isNew || !a.imap_user;
  modal(`<h2>${isNew ? 'Add' : 'Edit'} sending account</h2>
    <form class="form" id="af" autocomplete="off">
      ${isNew ? `<label>Provider<select id="preset"><option value="custom">Custom SMTP / IMAP</option><option value="hostinger">Hostinger Email</option><option value="outlook">Outlook / Microsoft 365</option><option value="gmail">Gmail / Google Workspace</option><option value="zoho">Zoho Mail</option></select></label>` : ''}
      <p class="small muted" id="preset-note"></p>
      <div class="row"><label>From name<input name="from_name" value="${esc(a.from_name || '')}" placeholder="Your Name"></label>
        <label>From email *<input name="from_email" type="email" required value="${esc(a.from_email || '')}"></label></div>
      <label>Reply-to (optional)<input name="reply_to" type="email" value="${esc(a.reply_to || '')}"></label>

      <h3>SMTP: sending</h3>
      <div class="row"><label>SMTP host *<input name="smtp_host" required value="${esc(a.smtp_host || '')}" placeholder="smtp.example.com"></label><label>Port<input name="smtp_port" type="number" value="${esc(a.smtp_port || 587)}"></label>
        <label class="check" style="align-self:end"><input type="checkbox" name="smtp_secure" ${a.smtp_secure ? 'checked' : ''}> SSL/TLS (port 465)</label></div>
      <div class="row"><label>Username<input name="smtp_user" value="${esc(a.smtp_user || '')}" placeholder="usually the email address"></label><label>Password / app password<input name="smtp_pass" type="password" value="${esc(a.smtp_pass || '')}" autocomplete="new-password"></label></div>

      <h3>IMAP: reading replies, auto-replies and bounces</h3>
      <div class="row"><label>IMAP host<input name="imap_host" value="${esc(a.imap_host || '')}" placeholder="imap.example.com"></label><label>Port<input name="imap_port" type="number" value="${esc(a.imap_port || 993)}"></label>
        <label class="check" style="align-self:end"><input type="checkbox" name="imap_secure" ${a.imap_secure ?? 1 ? 'checked' : ''}> SSL/TLS</label></div>
      <label class="check"><input type="checkbox" id="imap-same" ${sameLogin ? 'checked' : ''}> Same username and password as SMTP</label>
      <div class="row ${sameLogin ? 'hidden' : ''}" id="imap-login"><label>IMAP username<input name="imap_user" value="${esc(a.imap_user || '')}"></label>
        <label>IMAP password<input name="imap_pass" type="password" value="${esc(a.imap_pass || '')}" autocomplete="new-password"></label></div>
      <div class="row"><label>Folder to watch<input name="imap_mailbox" value="${esc(a.imap_mailbox || 'INBOX')}"></label></div>
      <div class="toolbar"><button type="button" class="btn" id="test-now">Test SMTP + IMAP now</button><span id="test-out" class="small"></span></div>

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
      <div class="row">
        <label>Send between<input name="window_start" type="time" value="${esc(sp.window_start || '08:00')}"></label>
        <label>and<input name="window_end" type="time" value="${esc(sp.window_end || '17:30')}"></label>
        <label>Time zone<input name="timezone" value="${esc(tz)}" list="tzs"></label>
      </div>
      <datalist id="tzs">${['UTC', 'Europe/London', 'Europe/Berlin', 'America/New_York', 'America/Chicago', 'America/Los_Angeles', 'Asia/Kolkata', 'Asia/Dubai', 'Asia/Singapore', 'Australia/Sydney'].map((z) => `<option value="${z}">`).join('')}</datalist>
      <div class="chips" id="days">${DAYS.map((d, i) => `<label class="check chip" style="font-family:inherit"><input type="checkbox" value="${i}" ${days.includes(String(i)) ? 'checked' : ''}> ${d}</label>`).join('')}</div>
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
      return body;
    };
    $('#preset', box)?.addEventListener('change', (e) => {
      const p = PRESETS[e.target.value];
      for (const [k, v] of Object.entries(p)) { if (k === 'note' || k === 'speed') continue; const el = f.elements[k]; if (el.type === 'checkbox') el.checked = v; else el.value = v; }
      $('#preset-note', box).textContent = p.note;
      if (p.speed) { $('#speed-preset', box).value = p.speed; applySpeed(p.speed); }
    });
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
        out.innerHTML = `SMTP: <span class="${r.smtp === 'ok' ? 'ok' : 'err'}">${esc(r.smtp)}</span> · IMAP: <span class="${r.imap === 'ok' ? 'ok' : 'err'}">${esc(r.imap)}${r.imap === 'ok' ? ` (${r.imap_messages} messages in folder)` : ''}</span>`;
      } catch (e) { out.className = 'small err'; out.textContent = e.message; }
    }));
    f.addEventListener('submit', (e) => run(async () => {
      e.preventDefault();
      const body = collect();
      const saved = isNew ? await api('POST', '/accounts', body) : await api('PUT', `/accounts/${a.id}`, body);
      closeModal(); cache.accounts = null;
      toast('Account saved. Testing the connection…');
      const r = await api('POST', `/accounts/${saved.id}/test`);
      toast(`SMTP: ${r.smtp}${r.imap ? ` · IMAP: ${r.imap}` : ''}`, r.smtp !== 'ok');
      route();
    }));
  });
}

// ------------------------------------------------------------------ domains
const STATUS_TEXT = { ok: 'Found', missing: 'Missing', different: 'Wrong value' };
async function renderDomains() {
  const [s, list] = await Promise.all([GET('/settings'), GET('/domains')]);
  view.innerHTML = `<div class="head"><h1>Sending domains</h1><span class="muted">keep cold email off your main domain</span></div>
    <div class="grid g3">
      <div class="card"><h2>Your main domain</h2>
        <p class="small muted">Your everyday email (invoices, customers, your team) lives on the main domain. If cold outreach from it gets
        marked as spam, that email starts landing in junk too. Send outreach from <b>subdomains</b> (hello.${esc(s.primary_domain || 'acme.com')}, which has its own SPF, DKIM and reputation)
        or <b>lookalike domains</b> (get${esc((s.primary_domain || 'acme.com').split('.')[0])}.com, which isolates reputation completely and is safest for high volume).</p>
        <form class="form" id="pf"><div class="row">
          <label>Main domain<input name="primary_domain" value="${esc(s.primary_domain)}" placeholder="acme.com"></label>
          <p class="small" style="align-self:end">${APP} never sends outreach from ${esc(s.primary_domain || 'your main domain')}. Always on.</p></div>
          <div class="row"><label>Cloudflare API token (optional, to create DNS records for you)<input name="cloudflare_api_token" type="password" value="${esc(s.cloudflare_api_token)}" placeholder="Zone → DNS → Edit permission"></label>
          <label>Pause a mailbox when bounces exceed<select name="bounce_pause_rate">${['0.03', '0.05', '0.08', '0.12'].map((v) => `<option value="${v}" ${s.bounce_pause_rate === v ? 'selected' : ''}>${Number(v) * 100}% of last 50</option>`).join('')}</select></label></div>
          <div><button class="btn primary">Save</button> <button type="button" class="btn" id="suggest">Suggest sending domains</button></div></form>
        <div id="sugg"></div>
      </div>
      <div class="card"><h2>Add a sending domain</h2>
        <form class="form" id="nf">
          <label>Domain<input name="domain" id="nd" required placeholder="hello.acme.com"></label>
          <label>Mailboxes on it are hosted by<select name="provider"><option value="hostinger">Hostinger Email</option><option value="microsoft">Microsoft 365 / Outlook</option><option value="google">Google Workspace</option><option value="custom">Other SMTP (${APP} signs DKIM)</option></select></label>
          <label>Extra SPF sources (other SMTP only)<input name="spf_extra" placeholder="include:mailgun.org ip4:203.0.113.5"></label>
          <button class="btn primary">Create DNS plan</button>
        </form>
        <p class="small muted">After creating it, add a mailbox on that domain with your provider (an alias won't do: it needs its own login), then add it under Settings → Sending accounts.</p>
      </div>
    </div>
    <div id="dlist">${list.map(domainCard).join('') || '<div class="card empty">No sending domains yet. Click “Suggest sending domains” to start.</div>'}</div>`;
  $('#pf').addEventListener('submit', (e) => run(async () => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const b = Object.fromEntries(fd);
    await api('PUT', '/settings', b); toast('Saved');
  }));
  $('#suggest').addEventListener('click', () => run(async () => {
    const d = new FormData($('#pf')).get('primary_domain');
    $('#sugg').innerHTML = '<p class="muted small">Checking which lookalike domains are still free…</p>';
    const r = await GET(`/domains/suggest?domain=${encodeURIComponent(d)}`);
    const item = (x) => `<div class="sugg"><button type="button" class="link" data-action="pick-domain" data-d="${esc(x.domain)}">${esc(x.domain)}</button>
      <span class="small muted">${x.availability ? esc(x.availability) : 'subdomain'}</span></div>`;
    $('#sugg').innerHTML = `<div class="grid g2" style="margin-top:14px"><div><h3>Subdomains (free)</h3>${r.subdomains.map(item).join('')}</div>
      <div><h3>Lookalike domains (register first)</h3>${r.lookalikes.map(item).join('')}</div></div>
      <p class="small muted">Words like “outreach”, “sales” or “promo” are left out on purpose: spam filters score them. Use 2–3 domains with 2–3 mailboxes each and rotate.</p>`;
  }));
  $('#nf').addEventListener('submit', (e) => run(async () => {
    e.preventDefault();
    const b = Object.fromEntries(new FormData(e.target));
    await api('POST', '/domains', b); toast('Domain added. Now add its DNS records.'); route();
  }));
}
actions['pick-domain'] = (el) => { $('#nd').value = el.dataset.d; $('#nd').focus(); };

function healthBadge(h) {
  if (h == null) return '<span class="badge">not checked</span>';
  const cls = h >= 80 ? 'b-replied' : h >= 55 ? 'b-auto_reply' : 'b-bounced';
  return `<span class="badge ${cls}">Health ${h}/100</span>`;
}

function domainCard(d) {
  const chk = Object.fromEntries((d.last_check?.checks || []).map((c) => [`${c.type}:${c.name}`, c]));
  return `<div class="card" id="dom-${d.id}"><div class="head"><h2 style="margin:0">${esc(d.domain)}</h2>${healthBadge(d.health)}
      <span class="badge">${esc(d.kind)}</span><span class="muted small">${esc({ google: 'Google Workspace', microsoft: 'Microsoft 365', hostinger: 'Hostinger Email', custom: 'Other SMTP' }[d.mail_provider])}</span><div class="spacer"></div>
      <button class="btn sm" data-action="check-domain" data-id="${d.id}">Check DNS now</button>
      <button class="btn sm" data-action="cf-domain" data-id="${d.id}">Create in Cloudflare</button>
      <button class="btn sm danger" data-action="del-domain" data-id="${d.id}">Remove</button></div>
    ${d.mail_provider === 'microsoft' ? `<div class="toolbar small">Microsoft tenant name (contoso in contoso.onmicrosoft.com): <input value="${esc(d.ms_tenant || '')}" data-tenant="${d.id}" placeholder="contoso" style="width:160px"></div>` : ''}
    <div class="table-wrap"><table><thead><tr><th>Type</th><th>Host / name</th><th>Value</th><th>Status</th><th></th></tr></thead><tbody>
      ${d.records.map((r) => { const c = chk[`${r.type}:${r.name}`]; return `<tr><td>${r.type}</td><td class="small"><code>${esc(r.name)}</code><div class="sub">${esc(r.purpose)}</div></td>
        <td class="small" style="max-width:420px"><code style="overflow-wrap:anywhere">${r.priority != null ? `${r.priority} ` : ''}${esc(r.value)}</code></td>
        <td>${c ? `<span class="badge ${c.status === 'ok' ? 'b-replied' : 'b-bounced'}">${STATUS_TEXT[c.status]}</span>${c.status !== 'ok' && c.found?.length ? `<div class="sub">now: ${esc(c.found.join(' | ').slice(0, 120))}</div>` : ''}` : '<span class="muted small">—</span>'}${r.required ? '' : '<div class="sub">optional</div>'}</td>
        <td><button class="btn sm" data-action="copy" data-v="${esc(r.value)}">Copy</button></td></tr>`; }).join('')}
    </tbody></table></div>
    ${d.last_check ? `<div style="margin-top:10px">${d.last_check.notes.map((n) => `<div class="small">• ${esc(n)}</div>`).join('') || '<div class="small ok">All checks passed.</div>'}
      <div class="small muted">Checked ${fmtDate(d.last_check.checked_at)} · blocklists: ${d.last_check.blacklisted.length ? `<span class="err">${esc(d.last_check.blacklisted.join(', '))}</span>` : 'clean'}</div></div>` : ''}
    <div class="small" style="margin-top:8px">Mailboxes: ${d.accounts.map((a) => `${esc(a.from_email)}${a.paused_until ? ' <span class="badge b-bounced">paused</span>' : ''}`).join(', ') || '<span class="muted">none yet. Add one under Settings.</span>'}
     · Sent ${d.stats.sent} · bounced ${d.stats.bounced} · replies ${d.stats.replied}</div>
  </div>`;
}
actions['check-domain'] = (el) => run(async () => {
  el.disabled = true; el.textContent = 'Checking…';
  const d = await api('POST', `/domains/${el.dataset.id}/check`);
  $(`#dom-${d.id}`).outerHTML = domainCard(d);
});
actions['cf-domain'] = (el) => run(async () => {
  el.disabled = true; el.textContent = 'Creating…';
  try {
    const r = await api('POST', `/domains/${el.dataset.id}/cloudflare`);
    modal(`<h2>Cloudflare</h2>${r.map((x) => `<div class="small"><code>${esc(x.name)}</code>: ${esc(x.result)}</div>`).join('')}
      <p class="small muted">DNS changes usually show up within a few minutes. Then click “Check DNS now”.</p><div class="modal-actions"><button class="btn" data-action="close-modal">Close</button></div>`);
  } finally { el.disabled = false; el.textContent = 'Create in Cloudflare'; }
});
actions['del-domain'] = (el) => run(async () => { if (confirm('Remove this domain plan? (DNS records are not touched)')) { await api('DELETE', `/domains/${el.dataset.id}`); route(); } });
actions.copy = (el) => run(async () => { await navigator.clipboard.writeText(el.dataset.v); toast('Copied'); });
document.addEventListener('change', (e) => {
  const id = e.target.dataset?.tenant;
  if (id) run(async () => { const d = await api('PATCH', `/domains/${id}`, { ms_tenant: e.target.value.trim() }); $(`#dom-${d.id}`).outerHTML = domainCard(d); });
});
actions['resume-acc'] = (el) => run(async () => { await api('POST', `/accounts/${el.dataset.id}/resume`); toast('Account resumed'); route(); });

boot();
