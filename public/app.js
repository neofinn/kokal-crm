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
const pct = (x) => `${Math.round((x || 0) * 1000) / 10}%`;
const name = (c) => c.full_name || [c.first_name, c.last_name].filter(Boolean).join(' ') || c.email;

async function api(method, url, body) {
  const opts = { method, headers: {} };
  if (body instanceof FormData) opts.body = body;
  else if (body !== undefined) { opts.headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(body); }
  const r = await fetch(`/api${url}`, opts);
  if (r.status === 401 && url !== '/login') { showLogin(); throw new Error('Login required'); }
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

// ------------------------------------------------------------------ auth
function showLogin() {
  $('#shell').classList.add('hidden');
  $('#login').classList.remove('hidden');
}
$('#login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    await api('POST', '/login', { password: e.target.password.value });
    $('#login').classList.add('hidden');
    boot();
  } catch (err) { $('#login-err').textContent = err.message; }
});
$('#logout').addEventListener('click', async () => { await api('POST', '/logout'); showLogin(); });

let ME = {};
async function boot() {
  ME = await GET('/me');
  if (!ME.authenticated) return showLogin();
  $('#shell').classList.remove('hidden');
  route();
}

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
];
function parseHash() {
  const h = location.hash.replace(/^#/, '') || '/';
  const [p, qs] = h.split('?');
  return { path: p, query: Object.fromEntries(new URLSearchParams(qs || '')) };
}
async function route() {
  const { path, query } = parseHash();
  for (const [re, nav, fn] of routes) {
    const m = path.match(re);
    if (m) {
      $$('.side a').forEach((a) => a.classList.toggle('active', a.dataset.nav === nav));
      view.innerHTML = '<div class="empty">Loading…</div>';
      try { await fn(...m.slice(1), query); } catch (e) { view.innerHTML = `<div class="card err">${esc(e.message)}</div>`; }
      return;
    }
  }
  view.innerHTML = '<div class="empty">Not found</div>';
}
window.addEventListener('hashchange', route);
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
  const [tpls, accs] = await Promise.all([templates(true), accounts(true)]);
  if (!accs.length) { toast('Add a sending account in Settings first', true); return go('#/settings'); }
  if (!tpls.length) { toast('Create an email template first', true); return go('#/templates/new'); }
  const lastTpl = localStorage.getItem('kokal_tpl');
  modal(`
    <h2>Send email to ${count.toLocaleString()} ${count === 1 ? 'contact' : 'contacts'}</h2>
    <p class="muted small">${esc(label || '')}</p>
    <div class="form">
      <div class="row">
        <label>Template<select name="template_id">${tpls.map((t) => `<option value="${t.id}" ${String(t.id) === lastTpl ? 'selected' : ''}>${esc(t.name)}</option>`).join('')}</select></label>
        <label>Send from<select name="account_id">${accs.filter((a) => a.active).map((a) => `<option value="${a.id}">${esc(a.from_name || a.name)} &lt;${esc(a.from_email)}&gt;</option>`).join('')}</select></label>
      </div>
      <label>Campaign name (optional)<input name="campaign_name" placeholder="e.g. Q1 outreach — logistics"></label>
      <label class="check"><input type="checkbox" name="schedule"> Schedule for later</label>
      <label class="hidden" id="sched-at">Send at<input type="datetime-local" name="scheduled_at"></label>
      <div><h3>Preview</h3><div class="preview" id="send-preview">…</div></div>
      <p class="muted small">Contacts who bounced, unsubscribed or already received this template are skipped automatically.
      Emails go out gradually according to the account's per-minute and daily limits.</p>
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
    $('[name=account_id]', box).addEventListener('change', preview);
    $('[name=schedule]', box).addEventListener('change', (e) => $('#sched-at').classList.toggle('hidden', !e.target.checked));
    preview();
    $('#send-go').addEventListener('click', () => run(async () => {
      $('#send-go').disabled = true;
      localStorage.setItem('kokal_tpl', sel.value);
      const sched = $('[name=schedule]', box).checked && $('[name=scheduled_at]', box).value;
      const r = await api('POST', '/send', {
        ...target, template_id: Number(sel.value), account_id: Number($('[name=account_id]', box).value),
        campaign_name: $('[name=campaign_name]', box).value || undefined, scheduled_at: sched ? new Date(sched).toISOString() : undefined,
      });
      closeModal();
      toast(`Queued ${r.queued} email${r.queued === 1 ? '' : 's'}${r.skipped.length ? ` · skipped ${r.skipped.length}` : ''}`);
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
    ${noAccounts ? '<div class="notice">No sending account yet. <a href="#/settings">Add your SMTP / IMAP mailbox</a> to start sending.</div>' : ''}
    ${s.accounts.filter((a) => a.imap_error).map((a) => `<div class="notice">Inbox check failed for ${esc(a.from_email)}: ${esc(a.imap_error)}</div>`).join('')}
    ${s.accounts.length && !s.accounts.some((a) => a.imap_host) ? '<div class="notice">No IMAP inbox configured, so replies, auto-replies and bounces can\'t be detected. Add IMAP details in <a href="#/settings">Settings</a>.</div>' : ''}
    <div class="tiles">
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
    <line x1="0" x2="100" y1="38" y2="38" stroke="#e5e7eb" stroke-width=".3"/>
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
        <td><b>${esc(name(c))}</b><div class="sub">${esc(c.email)}</div></td>
        <td>${esc(c.title || '')}</td>
        <td>${c.company_id ? `<a href="#/company/${c.company_id}">${esc(c.company_name)}</a><div class="sub">${esc(c.company_domain || '')}</div>` : '<span class="muted">—</span>'}</td>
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
    <div class="head"><a href="#/contacts">← Contacts</a></div>
    <div class="head"><h1>${esc(name(c))}</h1>${badge(c.status)}<div class="spacer"></div>
      <select id="status-sel"><option value="">Set status…</option>${MANUAL_STATUSES.map((s) => `<option value="${s}">${LABEL_TEXT[s]}</option>`).join('')}<option value="auto">Automatic (from emails)</option></select>
      <button class="btn primary" id="send-one">Send email</button></div>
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
  $('#send-one').addEventListener('click', () => openSendModal({ contact_ids: [c.id] }, 1, `${name(c)} <${c.email}>`));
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
  const q = { q: '', offset: 0, ...query };
  q.offset = Number(q.offset) || 0;
  view.innerHTML = `<div class="head"><h1>Companies</h1><span class="muted" id="count"></span></div>
    <div class="toolbar"><input class="search" id="f-q" placeholder="Search company, domain, industry…" value="${esc(q.q)}"></div>
    <div class="table-wrap" id="tbl"></div>`;
  const load = () => run(async () => {
    setQuery({ q: $('#f-q').value, offset: q.offset || '' });
    const d = await GET(`/companies?${new URLSearchParams({ q: $('#f-q').value, limit: 50, offset: q.offset })}`);
    $('#count').textContent = `${d.total.toLocaleString()} total`;
    $('#tbl').innerHTML = d.items.length ? `<table><thead><tr><th>Company</th><th>Industry</th><th>Contacts</th><th>Contacted</th><th>Opened</th><th>Replied</th><th>Last contacted</th></tr></thead>
      <tbody>${d.items.map((co) => `<tr class="click" data-id="${co.id}"><td><b>${esc(co.name)}</b><div class="sub">${esc(co.domain || '')}</div></td>
        <td>${esc(co.industry || '')}</td><td>${co.contacts}</td><td>${co.contacted}</td><td>${co.opened}</td><td>${co.replied ? `<span class="badge b-replied">${co.replied}</span>` : 0}</td>
        <td class="nowrap">${fmtDate(co.last_contacted_at)}</td></tr>`).join('')}</tbody></table>
      <div class="pager"><button class="btn sm" id="prev" ${q.offset ? '' : 'disabled'}>‹ Prev</button><button class="btn sm" id="next" ${q.offset + d.items.length < d.total ? '' : 'disabled'}>Next ›</button></div>`
      : '<div class="empty">No companies yet. Companies are created automatically when you import contacts.</div>';
    $$('#tbl tr.click').forEach((tr) => tr.addEventListener('click', () => go(`#/company/${tr.dataset.id}`)));
    $('#prev')?.addEventListener('click', () => { q.offset = Math.max(0, q.offset - 50); load(); });
    $('#next')?.addEventListener('click', () => { q.offset += 50; load(); });
  });
  let t;
  $('#f-q').addEventListener('input', () => { clearTimeout(t); t = setTimeout(() => { q.offset = 0; load(); }, 250); });
  load();
}

async function renderCompany(id) {
  const co = await GET(`/companies/${id}`);
  view.innerHTML = `
    <div class="head"><a href="#/companies">← Companies</a></div>
    <div class="head"><h1>${esc(co.name)}</h1>${co.domain ? `<a class="muted" href="https://${esc(co.domain)}" target="_blank" rel="noopener">${esc(co.domain)}</a>` : ''}
      <div class="spacer"></div><button class="btn primary" id="send-co">Email everyone at ${esc(co.name)}</button></div>
    <div class="grid g3">
      <div>
        <div class="card"><h2>People (${co.contacts.length})</h2>
          <div class="table-wrap"><table><thead><tr><th></th><th>Name</th><th>Title</th><th>Status</th><th>Last email</th></tr></thead><tbody>
          ${co.contacts.map((c) => `<tr class="click" data-id="${c.id}"><td><input type="checkbox" class="sel" value="${c.id}"></td><td><b>${esc(name(c))}</b><div class="sub">${esc(c.email)}</div>
            ${c.referred_by_contact_id ? '<div class="sub">found via auto-reply</div>' : ''}</td><td>${esc(c.title || '')}</td><td>${badge(c.status)}</td><td>${badge(c.last_label)}</td></tr>`).join('')}
          </tbody></table></div></div>
        <div class="card"><h2>Responses</h2>${co.inbound.length ? `<ul class="timeline">${co.inbound.map((i) => `<li><div class="small muted">${fmtDate(i.received_at)}</div>
          <div>${badge(i.classification)} <a href="#/contact/${i.contact_id}">${esc(i.contact_name || i.from_email)}</a><div class="snippet small">${esc(i.snippet || '')}</div></div></li>`).join('')}</ul>` : '<p class="muted">No responses yet.</p>'}</div>
      </div>
      <div class="card"><h2>Company profile</h2>
        <form class="form" id="co-form">
          ${[['name', 'Name'], ['website', 'Website'], ['industry', 'Industry'], ['size', 'Employees'], ['location', 'Location'], ['phone', 'Phone'], ['linkedin', 'LinkedIn']]
    .map(([k, l]) => `<label>${l}<input name="${k}" value="${esc(co[k] || '')}"></label>`).join('')}
          <label>Description<textarea name="description" style="min-height:70px;font-family:inherit">${esc(co.description || '')}</textarea></label>
          <label>Notes<textarea name="notes" style="min-height:70px;font-family:inherit">${esc(co.notes || '')}</textarea></label>
          <button class="btn primary">Save</button>
        </form></div>
    </div>`;
  $$('tr.click').forEach((tr) => tr.addEventListener('click', (e) => { if (!e.target.closest('input')) go(`#/contact/${tr.dataset.id}`); }));
  $('#send-co').addEventListener('click', () => {
    const sel = $$('.sel').filter((x) => x.checked).map((x) => Number(x.value));
    const ids = sel.length ? sel : co.contacts.map((c) => c.id);
    openSendModal({ contact_ids: ids }, ids.length, sel.length ? `Selected people at ${co.name}` : `Everyone at ${co.name}`);
  });
  $('#co-form').addEventListener('submit', (e) => run(async () => { e.preventDefault(); await api('PATCH', `/companies/${co.id}`, Object.fromEntries(new FormData(e.target))); toast('Saved'); }));
}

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
  const [tpls, accs] = await Promise.all([templates(true), accounts(true)]);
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
        <label>Send from<select id="imp-acc">${accs.map((a) => `<option value="${a.id}">${esc(a.from_email)}</option>`).join('')}</select></label>
        <label>Who<select id="imp-who"><option value="new">Only contacts new to the CRM</option><option value="all">Everyone in this file</option></select></label>
      </div>
      ${!tpls.length || !accs.length ? `<p class="muted small">To send on import, first ${!accs.length ? '<a href="#/settings">add a sending account</a>' : ''}${!tpls.length && !accs.length ? ' and ' : ''}${!tpls.length ? '<a href="#/templates/new">create a template</a>' : ''}.</p>` : ''}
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
      ...(send ? { send_template_id: Number($('#imp-tpl').value), account_id: Number($('#imp-acc').value), send_to: $('#imp-who').value } : {}),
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
  view.innerHTML = `<div class="head"><a href="#/templates">← Templates</a></div>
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
  view.innerHTML = `<div class="head"><a href="#/campaigns">← Campaigns</a></div>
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
  const items = await GET(`/inbound${query.classification ? `?classification=${query.classification}` : ''}`);
  const types = ['', 'reply', 'out_of_office', 'auto_reply', 'left_company', 'unsubscribe', 'bounce', 'blocked', 'delayed'];
  view.innerHTML = `<div class="head"><h1>Inbox</h1><span class="muted">responses detected on your connected mailboxes</span><div class="spacer"></div>
    <button class="btn" id="poll">Check mail now</button></div>
    <div class="toolbar chips">${types.map((t) => `<a class="btn sm ${(query.classification || '') === t ? 'primary' : ''}" href="#/inbox${t ? `?classification=${t}` : ''}">${t ? LABEL_TEXT[t] : 'All'}</a>`).join('')}</div>
    <div class="table-wrap">${items.length ? `<table><thead><tr><th>Received</th><th>From</th><th>Type</th><th>Message</th><th>Automatic action</th></tr></thead><tbody>
    ${items.map((i) => {
    const alts = JSON.parse(i.alternate_emails || '[]');
    return `<tr><td class="nowrap">${fmtDate(i.received_at)}</td>
      <td>${i.contact_id ? `<a href="#/contact/${i.contact_id}">${esc(i.contact_name || i.from_email)}</a>` : esc(i.from_name || i.from_email)}<div class="sub">${esc(i.from_email)}</div>
        ${i.company_id ? `<div class="sub"><a href="#/company/${i.company_id}">${esc(i.company_name)}</a></div>` : ''}</td>
      <td>${badge(i.classification)} ${i.sentiment ? badge(i.sentiment) : ''}</td>
      <td><b>${esc(i.subject || '')}</b><div class="snippet small">${esc((i.snippet || '').slice(0, 300))}</div></td>
      <td class="small">${i.return_date ? `Back ${esc(i.return_date)} — follow-up scheduled after return<br>` : ''}${alts.length ? `Alternates: ${alts.map((a) => esc(a.email)).join(', ')}` : ''}${!i.message_id ? '<span class="muted">not linked to an outreach email</span>' : ''}</td></tr>`;
  }).join('')}</tbody></table>` : '<div class="empty">Nothing yet. Make sure IMAP is configured for your sending account in Settings.</div>'}</div>`;
  $('#poll').addEventListener('click', () => run(async () => {
    $('#poll').disabled = true; $('#poll').textContent = 'Checking…';
    const r = await api('POST', '/inbox/poll');
    const errs = Object.values(r).filter((x) => x.error);
    toast(errs.length ? `Error: ${errs[0].error}` : `Checked — ${Object.values(r).reduce((a, x) => a + (x.processed || 0), 0)} new`, !!errs.length);
    route();
  }));
}

// ------------------------------------------------------------------ settings
const PRESETS = {
  gmail: { smtp_host: 'smtp.gmail.com', smtp_port: 465, smtp_secure: true, imap_host: 'imap.gmail.com', imap_port: 993, imap_secure: true, note: 'Use an App Password (Google Account → Security → App passwords). Google Workspace: daily limit ~2,000.' },
  outlook: { smtp_host: 'smtp.office365.com', smtp_port: 587, smtp_secure: false, imap_host: 'outlook.office365.com', imap_port: 993, imap_secure: true, note: 'SMTP AUTH must be enabled for the mailbox in Microsoft 365 admin.' },
  zoho: { smtp_host: 'smtp.zoho.com', smtp_port: 465, smtp_secure: true, imap_host: 'imap.zoho.com', imap_port: 993, imap_secure: true, note: 'Use an app-specific password if 2FA is on.' },
  custom: { note: '' },
};

async function renderSettings() {
  const [accs, s, sup, tpls] = await Promise.all([accounts(true), GET('/settings'), GET('/suppressions'), templates(true)]);
  view.innerHTML = `<div class="head"><h1>Settings</h1></div>
    <div class="card"><div class="head"><h2 style="margin:0">Sending accounts (SMTP + IMAP)</h2><div class="spacer"></div><button class="btn primary" id="add-acc">Add account</button></div>
      ${accs.length ? `<div class="table-wrap"><table><thead><tr><th>Account</th><th>SMTP</th><th>Inbox (IMAP)</th><th>Limits</th><th></th></tr></thead><tbody>
      ${accs.map((a) => `<tr><td><b>${esc(a.from_name || a.name)}</b><div class="sub">${esc(a.from_email)}</div>${a.active ? '' : '<span class="badge">paused</span>'}</td>
        <td class="small">${esc(a.smtp_host)}:${a.smtp_port}</td>
        <td class="small">${a.imap_host ? `${esc(a.imap_host)}<div class="sub">${a.imap_error ? `<span class="err">${esc(a.imap_error)}</span>` : a.imap_last_check ? `checked ${fmtDate(a.imap_last_check)}` : 'not checked yet'}</div>` : '<span class="err">not set — no reply detection</span>'}</td>
        <td class="small">${a.per_minute}/min · ${a.daily_limit}/day</td>
        <td class="nowrap" style="text-align:right"><button class="btn sm" data-action="test-acc" data-id="${a.id}">Test</button>
          <button class="btn sm" data-action="test-send" data-id="${a.id}">Send test</button>
          <button class="btn sm" data-action="edit-acc" data-id="${a.id}">Edit</button>
          <button class="btn sm danger" data-action="del-acc" data-id="${a.id}">Delete</button></td></tr>`).join('')}</tbody></table></div>`
    : '<p class="muted">Connect the mailbox you send from. SMTP sends the emails; IMAP lets Kokal read replies, out-of-office messages and bounces.</p>'}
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

function accountForm(a) {
  const isNew = !a.id;
  modal(`<h2>${isNew ? 'Add' : 'Edit'} sending account</h2>
    <form class="form" id="af">
      ${isNew ? `<label>Provider<select id="preset"><option value="custom">Custom SMTP / IMAP</option><option value="gmail">Gmail / Google Workspace</option><option value="outlook">Outlook / Microsoft 365</option><option value="zoho">Zoho Mail</option></select></label>` : ''}
      <p class="small muted" id="preset-note"></p>
      <div class="row"><label>From name<input name="from_name" value="${esc(a.from_name || '')}" placeholder="Your Name"></label>
        <label>From email *<input name="from_email" type="email" required value="${esc(a.from_email || '')}"></label></div>
      <label>Reply-to (optional)<input name="reply_to" type="email" value="${esc(a.reply_to || '')}"></label>
      <h3>SMTP (sending)</h3>
      <div class="row"><label>Host *<input name="smtp_host" required value="${esc(a.smtp_host || '')}"></label><label>Port<input name="smtp_port" type="number" value="${esc(a.smtp_port || 587)}"></label>
        <label class="check" style="align-self:end"><input type="checkbox" name="smtp_secure" ${a.smtp_secure ? 'checked' : ''}> SSL/TLS (port 465)</label></div>
      <div class="row"><label>Username<input name="smtp_user" value="${esc(a.smtp_user || '')}" autocomplete="off"></label><label>Password<input name="smtp_pass" type="password" value="${esc(a.smtp_pass || '')}" autocomplete="new-password"></label></div>
      <h3>IMAP (reply, auto-reply & bounce detection)</h3>
      <div class="row"><label>Host<input name="imap_host" value="${esc(a.imap_host || '')}"></label><label>Port<input name="imap_port" type="number" value="${esc(a.imap_port || 993)}"></label>
        <label class="check" style="align-self:end"><input type="checkbox" name="imap_secure" ${a.imap_secure ?? 1 ? 'checked' : ''}> SSL/TLS</label></div>
      <div class="row"><label>Username <span class="small">(blank = same as SMTP)</span><input name="imap_user" value="${esc(a.imap_user || '')}" autocomplete="off"></label>
        <label>Password <span class="small">(blank = same as SMTP)</span><input name="imap_pass" type="password" value="${esc(a.imap_pass || '')}" autocomplete="new-password"></label></div>
      <h3>Sending limits (protects your domain reputation)</h3>
      <div class="row"><label>Emails per minute<input name="per_minute" type="number" min="1" value="${esc(a.per_minute || 10)}"></label>
        <label>Emails per day<input name="daily_limit" type="number" min="1" value="${esc(a.daily_limit || 300)}"></label>
        <label class="check" style="align-self:end"><input type="checkbox" name="active" ${a.active ?? 1 ? 'checked' : ''}> Active</label></div>
      <label>Signature (appended to every email)<textarea name="signature" style="min-height:80px;font-family:inherit">${esc(a.signature || '')}</textarea></label>
      <div class="modal-actions"><button type="button" class="btn" data-action="close-modal">Cancel</button><button class="btn primary">Save</button></div>
    </form>`, (box) => {
    const f = $('#af', box);
    $('#preset', box)?.addEventListener('change', (e) => {
      const p = PRESETS[e.target.value];
      for (const [k, v] of Object.entries(p)) { if (k === 'note') continue; const el = f.elements[k]; if (el.type === 'checkbox') el.checked = v; else el.value = v; }
      $('#preset-note', box).textContent = p.note;
    });
    f.addEventListener('submit', (e) => run(async () => {
      e.preventDefault();
      const fd = new FormData(f);
      const body = Object.fromEntries(fd);
      for (const k of ['smtp_secure', 'imap_secure', 'active']) body[k] = fd.has(k);
      if (!body.smtp_user) body.smtp_user = body.from_email;
      const saved = isNew ? await api('POST', '/accounts', body) : await api('PUT', `/accounts/${a.id}`, body);
      closeModal(); cache.accounts = null;
      toast('Account saved — testing connection…');
      const r = await api('POST', `/accounts/${saved.id}/test`);
      toast(`SMTP: ${r.smtp}${r.imap ? ` · IMAP: ${r.imap}` : ''}`, r.smtp !== 'ok');
      route();
    }));
  });
}

boot();
