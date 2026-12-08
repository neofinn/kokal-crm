// The Kokal server, running in the browser: the real routes, queue, inbox poller and
// lifecycle sweeps over an in-browser SQLite database. window.fetch is bridged so the
// real UI (public/app.js) talks to it exactly as it talks to the deployed server.
import express from 'express';
import { db, getSettings } from '../src/db.js';
import { api } from '../src/routes/api.js';
import { tracking } from '../src/routes/tracking.js';
import { processQueue } from '../src/mail/queue.js';
import { pollAll } from '../src/mail/inbox.js';
import { sweep } from '../src/mail/lifecycle.js';
import { config } from '../src/config.js';
import { createSim } from './sim.js';
import { seed, registerFates } from './seed.js';
import { setDnsHooks } from '../src/dns/live.js';

// The demo's DNS server: it "answers" for your subdomains, the way Kokal's own does on a real server.
setDnsHooks({ self: async () => 'answering' });

db.exec("CREATE TABLE IF NOT EXISTS demo_mailbox (id INTEGER PRIMARY KEY, mailbox TEXT NOT NULL, raw TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')))");

const app = express.Router();
app.use(tracking);
app.get('/api/brand', (req, res) => res.json({ name: 'Kokal CRM', color: '#1240e0', logo: '' }));
app.get('/api/me', (req, res) => res.json({ authenticated: true, auth_required: false, public_url: config.publicUrl, demo: true }));
app.post('/api/auth/login', (req, res) => res.json({ ok: true }));
app.post('/api/auth/logout', (req, res) => res.json({ ok: true }));
app.use('/api', api);

function makeRes(resolve) {
  const headers = new Headers();
  const res = {
    statusCode: 200, headersSent: false, locals: {},
    status(c) { res.statusCode = c; return res; },
    set(k, v) { if (typeof k === 'object') for (const [a, b] of Object.entries(k)) headers.set(a, b); else headers.set(k, v); return res; },
    setHeader(k, v) { headers.set(k, v); return res; },
    header(k, v) { return res.set(k, v); },
    type(t) { headers.set('Content-Type', t); return res; },
    get(k) { return headers.get(k); },
    getHeader(k) { return headers.get(k); },
    json(o) { if (!headers.has('Content-Type')) headers.set('Content-Type', 'application/json; charset=utf-8'); return res.end(JSON.stringify(o)); },
    send(b) {
      if (b && typeof b === 'object' && !(b instanceof Uint8Array)) return res.json(b);
      if (typeof b === 'string' && !headers.has('Content-Type')) headers.set('Content-Type', 'text/html; charset=utf-8');
      return res.end(b);
    },
    redirect(a, b) { const [code, url] = typeof a === 'number' ? [a, b] : [302, a]; res.statusCode = code; headers.set('Location', url); return res.end(''); },
    end(b) {
      if (res.headersSent) return res;
      res.headersSent = true;
      const empty = b == null || [204, 304].includes(res.statusCode);
      resolve(new Response(empty ? null : b, { status: res.statusCode, headers }));
      return res;
    },
  };
  return res;
}

let onWrite = () => {};
/** Handle one HTTP-style request inside the page. Returns a fetch Response. */
export function request(method, url, body, headers = {}, file) {
  const u = new URL(url, 'https://demo.invalid');
  const query = {};
  for (const [k, v] of u.searchParams) query[k] = k in query ? [].concat(query[k], v) : v;
  const h = Object.fromEntries(Object.entries(headers || {}).map(([k, v]) => [k.toLowerCase(), v]));
  const req = {
    method: method.toUpperCase(), url: u.pathname + u.search, originalUrl: u.pathname + u.search, path: u.pathname, baseUrl: '',
    query, params: {}, body: body ?? {}, file, headers: h, secure: true, ip: '127.0.0.1', protocol: 'https', hostname: 'crm.kokallogistics.com',
    get(n) { return h[n.toLowerCase()]; }, header(n) { return h[n.toLowerCase()]; },
  };
  if (req.method !== 'GET') onWrite();
  return new Promise((resolve) => {
    const res = makeRes(resolve);
    app.handle(req, res, (err) => {
      if (err) { console.error('[demo api]', err); res.status(500).json({ error: err.message || String(err) }); } else res.status(404).json({ error: 'Not found' });
    });
  });
}

/** Turn a fetch() call from the UI into a request() call. */
async function bridge(input, init = {}) {
  const url = new URL(typeof input === 'string' ? input : input.url, location.href);
  const method = init.method || (typeof input === 'object' && input.method) || 'GET';
  const headers = {};
  new Headers(init.headers || {}).forEach((v, k) => { headers[k] = v; });
  let body;
  let file;
  if (init.body instanceof FormData) {
    body = {};
    for (const [k, v] of init.body) {
      if (typeof v === 'object' && v && 'arrayBuffer' in v) {
        const buf = Buffer.from(await v.arrayBuffer());
        file = { fieldname: k, originalname: v.name, mimetype: v.type, size: v.size, buffer: buf };
      } else body[k] = v;
    }
  } else if (typeof init.body === 'string') {
    const ct = headers['content-type'] || '';
    if (/json/.test(ct)) body = JSON.parse(init.body || '{}');
    else if (/urlencoded/.test(ct)) body = Object.fromEntries(new URLSearchParams(init.body));
    else body = init.body;
  }
  return request(method, url.pathname + url.search, body, headers, file);
}

export async function start({ fresh, notify, markDirty }) {
  onWrite = markDirty;
  config.publicUrl = 'https://crm.kokallogistics.com';
  const realFetch = window.fetch.bind(window);
  window.fetch = (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input.url, location.href);
    if (url.origin === location.origin && /^\/(api|t|u)\//.test(url.pathname)) return bridge(input, init);
    return realFetch(input, init);
  };
  registerFates();
  const sim = createSim({ request, notify });
  globalThis.__kokalDemo = sim;
  if (fresh) await seed(request);
  // Background workers, as on the server (faster inbox checks so the demo feels live).
  const safely = (name, fn) => () => Promise.resolve().then(fn).then(() => markDirty()).catch((e) => console.error(`[demo ${name}]`, e));
  setInterval(safely('queue', () => processQueue()), 2000);
  setInterval(safely('inbox', () => pollAll()), 15000);
  setInterval(safely('sweep', () => sweep()), 60000);
  setTimeout(safely('queue', () => processQueue()), 300);
  return { settings: getSettings() };
}
