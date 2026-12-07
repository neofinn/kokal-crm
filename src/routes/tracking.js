import express from 'express';
import { get, run, logEvent, sqlTime } from '../db.js';
import { applyLabel } from '../mail/lifecycle.js';
import { escapeHtml } from '../util.js';

export const tracking = express.Router();

const GIF = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');

// Opens that happen within seconds of sending are almost always security scanners
// pre-fetching images, not a human reading. We still count them, but flag them.
function isLikelyBot(msg, ua) {
  const secs = msg.sent_at ? (Date.now() - new Date(`${msg.sent_at.replace(' ', 'T')}Z`).getTime()) / 1000 : 999;
  return secs < 4 || /bot|crawler|spider|barracuda|mimecast|proofpoint|safelinks|scanner/i.test(ua || '');
}

tracking.get('/t/o/:token.gif', (req, res) => {
  res.set({ 'Content-Type': 'image/gif', 'Cache-Control': 'no-store, no-cache, must-revalidate, private', Pragma: 'no-cache' });
  res.end(GIF);
  try {
    const msg = get("SELECT * FROM messages WHERE token = ? AND status = 'sent'", req.params.token);
    if (!msg) return;
    const ua = req.get('user-agent') || '';
    if (isLikelyBot(msg, ua)) { logEvent('open_bot', { messageId: msg.id, contactId: msg.contact_id, detail: ua.slice(0, 200) }); return; }
    run('UPDATE messages SET open_count = open_count + 1, first_opened_at = COALESCE(first_opened_at, ?), last_opened_at = ? WHERE id = ?',
      sqlTime(), sqlTime(), msg.id);
    if (!msg.first_opened_at) applyLabel(msg.id, 'opened', { detail: /GoogleImageProxy/.test(ua) ? 'Gmail' : /Apple|iPhone|Macintosh/.test(ua) ? 'Apple Mail' : ua.slice(0, 120) });
    else if (msg.label === 'opened_no_reply' || msg.label === 'ignored') applyLabel(msg.id, 'opened', { force: true, detail: 're-opened' });
  } catch (e) { console.error('[track open]', e.message); }
});

tracking.get('/t/c/:token', (req, res) => {
  const url = String(req.query.u || '');
  const msg = get('SELECT * FROM messages WHERE token = ?', req.params.token);
  // Only redirect to links that were actually in this email (no open redirect).
  if (!msg || !/^https?:\/\//i.test(url) || !String(msg.body || '').includes(encodeURIComponent(url))) {
    return res.status(404).send('Link not found');
  }
  res.redirect(302, url);
  try {
    if (isLikelyBot(msg, req.get('user-agent'))) return;
    run('UPDATE messages SET click_count = click_count + 1, first_clicked_at = COALESCE(first_clicked_at, ?) WHERE id = ?', sqlTime(), msg.id);
    if (!msg.first_opened_at) run('UPDATE messages SET first_opened_at = ?, last_opened_at = ?, open_count = open_count + 1 WHERE id = ?', sqlTime(), sqlTime(), msg.id);
    applyLabel(msg.id, 'clicked', { detail: url.slice(0, 300) });
  } catch (e) { console.error('[track click]', e.message); }
});

function page(title, body) {
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>
<style>body{font-family:system-ui,sans-serif;background:#f5f6f8;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0}
.card{background:#fff;padding:32px 40px;border-radius:12px;box-shadow:0 2px 12px #0001;max-width:420px;text-align:center}
button{background:#111;color:#fff;border:0;padding:10px 20px;border-radius:8px;font-size:15px;cursor:pointer}</style></head>
<body><div class="card">${body}</div></body></html>`;
}

function unsubscribe(token) {
  const msg = get('SELECT * FROM messages WHERE token = ?', token);
  if (!msg) return null;
  applyLabel(msg.id, 'unsubscribed', { detail: 'unsubscribe link' });
  return msg;
}

// Link scanners follow GET links, so the GET page asks for confirmation...
tracking.get('/u/:token', (req, res) => {
  const msg = get('SELECT to_email FROM messages WHERE token = ?', req.params.token);
  if (!msg) return res.status(404).send(page('Not found', '<p>This link is no longer valid.</p>'));
  res.send(page('Unsubscribe', `<h2>Unsubscribe</h2><p>Stop emails to <b>${escapeHtml(msg.to_email)}</b>?</p>
    <form method="post"><button type="submit">Unsubscribe</button></form>`));
});
// ...while POST (button or RFC 8058 one-click from Gmail/Yahoo) unsubscribes immediately.
tracking.post('/u/:token', express.urlencoded({ extended: false }), (req, res) => {
  const msg = unsubscribe(req.params.token);
  if (!msg) return res.status(404).send(page('Not found', '<p>This link is no longer valid.</p>'));
  res.send(page('Unsubscribed', `<h2>You're unsubscribed</h2><p>${escapeHtml(msg.to_email)} won't receive further emails from us.</p>`));
});
