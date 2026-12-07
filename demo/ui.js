// Demo-only UI: a "Demo" badge with Reset, a welcome sheet, live toasts for simulated
// activity, and a copyable CSV export (the viewer blocks file downloads).
const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function sheet(html) {
  $('#modal-box').innerHTML = html;
  $('#modal').classList.remove('hidden');
  $('#modal-box').querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => { $('#modal').classList.add('hidden'); $('#modal-box').innerHTML = ''; }));
}

let stack;
function pop(html, href) {
  if (!stack) { stack = document.createElement('div'); stack.className = 'demo-toasts'; stack.setAttribute('aria-live', 'polite'); document.body.append(stack); }
  const el = document.createElement(href ? 'a' : 'div');
  el.className = 'demo-toast';
  if (href) el.href = href;
  el.innerHTML = html;
  stack.append(el);
  while (stack.children.length > 3) stack.firstChild.remove();
  setTimeout(() => el.remove(), 6500);
}

let lastInbound = 0;
export function notify(ev) {
  if (ev.type === 'internal') pop(`<b>Handover email delivered</b><span>to ${esc(ev.to)} (simulated)</span>`);
  if (ev.type === 'poll') {
    import('../src/db.js').then(({ get }) => {
      const r = get('SELECT i.id, i.from_email, i.classification, c.full_name FROM inbound i LEFT JOIN contacts c ON c.id = i.contact_id ORDER BY i.id DESC LIMIT 1');
      if (!r || r.id <= lastInbound) return;
      lastInbound = r.id;
      const what = { reply: 'New reply', out_of_office: 'Out-of-office reply', auto_reply: 'Auto-reply', bounce: 'Bounce', blocked: 'Blocked', left_company: 'Left the company', unsubscribe: 'Unsubscribe request' }[r.classification] || 'New email';
      pop(`<b>${esc(what)}</b><span>${esc(r.full_name || r.from_email)} · open the Inbox</span>`, '#/inbox');
    });
  }
}

export function install({ reset, fresh }) {
  import('../src/db.js').then(({ get }) => { lastInbound = Math.max(lastInbound, get('SELECT MAX(id) m FROM inbound')?.m || 0); });
  const top = $('.topbar');
  const pill = document.createElement('button');
  pill.type = 'button';
  pill.className = 'demo-pill';
  pill.innerHTML = '<span class="dot"></span>Demo';
  pill.title = 'About this demo';
  pill.addEventListener('click', () => about(reset));
  if (top) top.insertBefore(pill, [...top.children].find((c) => c.classList.contains('btn')) || null);
  const out = $('#logout');
  if (out) {
    const b = out.cloneNode(true);
    b.id = 'demo-reset';
    b.lastChild.textContent = 'Reset demo';
    b.addEventListener('click', () => about(reset));
    out.after(b);
    out.style.display = 'none';
  }
  window.kokalExport = async (url) => {
    const text = await (await fetch(url)).text();
    sheet(`<h2>Export contacts</h2>
      <p class="muted">Downloads are blocked in this preview, so the CSV is below. On your own server the button downloads <b>kokal-contacts.csv</b>.</p>
      <textarea readonly rows="12" style="width:100%;font:12px/1.4 ui-monospace,monospace">${esc(text)}</textarea>
      <div class="actions" style="display:flex;gap:8px;justify-content:flex-end;margin-top:12px"><button class="btn" data-close>Close</button><button class="btn primary" id="demo-copy">Copy CSV</button></div>`);
    $('#demo-copy').addEventListener('click', async (e) => { try { await navigator.clipboard.writeText(text); e.target.textContent = 'Copied'; } catch { $('#modal-box textarea').select(); } });
  };
  // Generated files (the DNS settings PDF) go through the viewer's downloads capability.
  window.kokalSave = async (filename, bytes) => {
    const downloads = await window.claude?.use?.('downloads').catch(() => null);
    if (!downloads) throw new Error('Downloads are not available in this preview. On your own server the button saves the PDF.');
    try { await downloads.save({ filename, data: new Blob([bytes], { type: 'application/pdf' }) }); return true; } catch (e) {
      if (e?.code === 'declined') return false;
      if (e?.code === 'rate_limited') throw new Error('A save is already waiting for you: answer it first.');
      throw new Error(`Couldn't save the PDF here (${e?.code || e?.message || 'unavailable'}). On your own server the button saves it directly.`);
    }
  };
  let welcomed = false;
  try { welcomed = localStorage.getItem('kokal-demo-welcomed') === '1'; } catch { /* storage off */ }
  if (fresh || !welcomed) setTimeout(() => about(reset, true), 600);
}

function about(reset, first = false) {
  try { localStorage.setItem('kokal-demo-welcomed', '1'); } catch { /* storage off */ }
  sheet(`<h2>${first ? 'Welcome to the Kokal CRM demo' : 'About this demo'}</h2>
    <p>This is the full Kokal app running in your browser: the real screens, database, sending queue, pacing, inbox reader and labelling. Only the outside world is simulated:</p>
    <ul class="demo-list">
      <li><b>No email leaves this page.</b> Sending goes to a stand-in for Hostinger SMTP, and the people you write to are simulated.</li>
      <li>Within a minute of a send you'll see opens, clicks, replies, out-of-office notices (with a colleague Kokal then emails), auto-replies, bounces and an unsubscribe, read by the real inbox code.</li>
      <li>DNS checks are simulated: a new subdomain's records "appear" about 30 seconds after you add it. Any mailbox password works.</li>
      <li>Your changes are saved in this browser only. Nobody else sees them.</li>
    </ul>
    <p class="muted">The first campaign is already going out across three sending subdomains. Try: <b>Email setup</b> (main domain in, DNS settings out), <b>Inbox → Needs reply</b> in a minute (answer from team@kokallogistics.com or Outlook), <b>Team</b>, or <b>Import</b> with your own file.</p>
    <div class="actions" style="display:flex;gap:8px;justify-content:flex-end;flex-wrap:wrap;margin-top:16px">
      ${first ? '' : '<button class="btn danger" id="demo-do-reset">Reset demo data</button>'}
      <button class="btn primary" data-close>${first ? 'Start exploring' : 'Close'}</button></div>`);
  $('#demo-do-reset')?.addEventListener('click', (e) => { e.target.textContent = 'Resetting…'; reset(); });
}
