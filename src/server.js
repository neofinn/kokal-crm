import express from 'express';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { config } from './config.js';
import { sign, unsign } from './crypto.js';
import { api } from './routes/api.js';
import { tracking } from './routes/tracking.js';
import { startQueueWorker } from './mail/queue.js';
import { startInboxWorker } from './mail/inbox.js';
import { sweep } from './mail/lifecycle.js';
import { startInboundServer } from './mail/inbound-server.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', true);

  // Public: tracking pixel, click redirects, unsubscribe pages.
  app.use(tracking);

  // ---- auth (single admin password from ADMIN_PASSWORD)
  const cookieName = 'kokal_session';
  const authed = (req) => {
    if (!config.adminPassword) return true;
    const c = (req.headers.cookie || '').split(/;\s*/).find((x) => x.startsWith(`${cookieName}=`));
    const v = c ? unsign(decodeURIComponent(c.slice(cookieName.length + 1))) : null;
    if (!v) return false;
    const [, exp] = v.split(':');
    return Number(exp) > Date.now();
  };
  app.post('/api/login', express.json(), (req, res) => {
    const given = Buffer.from(String(req.body?.password || ''));
    const want = Buffer.from(config.adminPassword);
    if (!config.adminPassword || (given.length === want.length && crypto.timingSafeEqual(given, want))) {
      const exp = Date.now() + 30 * 864e5;
      res.setHeader('Set-Cookie', `${cookieName}=${encodeURIComponent(sign(`admin:${exp}`))}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${30 * 86400}${req.secure ? '; Secure' : ''}`);
      return res.json({ ok: true });
    }
    setTimeout(() => res.status(401).json({ error: 'Wrong password' }), 600);
  });
  app.post('/api/logout', (req, res) => {
    res.setHeader('Set-Cookie', `${cookieName}=; Path=/; Max-Age=0`);
    res.json({ ok: true });
  });
  app.get('/api/me', (req, res) => res.json({ authenticated: authed(req), auth_required: !!config.adminPassword, public_url: config.publicUrl }));
  app.use('/api', (req, res, next) => (authed(req) ? next() : res.status(401).json({ error: 'Login required' })));
  app.use('/api', api);

  app.use(express.static(path.join(__dirname, '..', 'public'), { index: 'index.html' }));
  app.get(/^\/(?!api|t\/|u\/).*/, (req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'index.html')));
  return app;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (!config.adminPassword && !['127.0.0.1', 'localhost', '::1'].includes(config.host)) {
    console.error(`Refusing to listen on ${config.host} without ADMIN_PASSWORD: anyone could send email from your accounts. Set ADMIN_PASSWORD.`);
    process.exit(1);
  }
  const app = createApp();
  app.listen(config.port, config.host, () => {
    console.log(`Kokal CRM running on http://${config.host}:${config.port}`);
    console.log(`Tracking links use PUBLIC_URL=${config.publicUrl}`);
    if (!config.adminPassword) console.log('No ADMIN_PASSWORD set: listening on localhost only. Set ADMIN_PASSWORD to expose it.');
  });
  if (config.workers) {
    startQueueWorker();
    startInboxWorker();
    // Kokal's reply inbox (replies and bounces for the reply domain). Docker maps port 25 to it.
    if (process.env.INBOUND_SMTP_PORT) startInboundServer(Number(process.env.INBOUND_SMTP_PORT));
    setInterval(() => { try { sweep(); } catch (e) { console.error('[sweep]', e); } }, 15 * 60e3).unref();
  }
}
