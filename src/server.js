import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from './config.js';
import { inWorkspace } from './db.js';
import { authPublic, authPrivate, requireUser } from './routes/auth.js';
import { eachWorkspace, workspaceForToken } from './platform.js';
import { api } from './routes/api.js';
import { tracking } from './routes/tracking.js';
import { processQueue } from './mail/queue.js';
import { pollAll, refileDeadAddresses } from './mail/inbox.js';
import { sweep } from './mail/lifecycle.js';
import { followupRound } from './followups.js';
import { syncBounces } from './mail/connectors.js';
import { startInboundServer } from './mail/inbound-server.js';
import { retryForwards } from './mail/receive.js';
import { requeueKeyFailures, requeueUnreachable } from './mail/sender.js';
import { verifyRound } from './verify.js';
import { scoutRound } from './scout.js';
import { checkWaitingKeys, holdUncheckedKeys } from './domains/renew.js';
import { beat } from './health.js';
import { salesRound } from './ai/sales.js';
import { technicianRound } from './technician.js';
import { startDnsServer } from './dns/server.js';
import { pushTms } from './tms.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', true);

  // Public: tracking pixel, click redirects, unsubscribe pages. Each runs in the company that sent the email.
  app.use((req, res, next) => {
    const m = !config.noAuth && req.path.match(/^\/(?:t\/[oc]|u)\/([a-f0-9]{24})/);
    const ws = m && workspaceForToken(m[1]);
    return ws ? inWorkspace(ws, next) : next();
  });
  app.use(tracking);

  // Sign-up and sign-in (public), then everything else needs a signed-in person.
  app.use(authPublic);
  app.use('/api', requireUser);
  app.use('/api', authPrivate);
  app.use('/api', api);

  // no-cache: the browser asks each time (a quick 304 when unchanged), so an update shows without a hard refresh.
  app.use(express.static(path.join(__dirname, '..', 'public'), { index: 'index.html', setHeaders: (res) => res.setHeader('Cache-Control', 'no-cache') }));
  app.get(/^\/(?!api|t\/|u\/|verify).*/, (req, res) => res.set('Cache-Control', 'no-cache').sendFile(path.join(__dirname, '..', 'public', 'index.html')));
  return app;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (config.noAuth && !['127.0.0.1', 'localhost', '::1'].includes(config.host)) {
    console.error(`Refusing to listen on ${config.host} with KOKAL_NO_AUTH=1: anyone could send email as you. Remove it to use sign-in.`);
    process.exit(1);
  }
  const app = createApp();
  app.listen(config.port, config.host, () => {
    console.log(`Kokal CRM running on http://${config.host}:${config.port}`);
    console.log(`Links in emails use PUBLIC_URL=${config.publicUrl}`);
    if (config.noAuth) console.log('KOKAL_NO_AUTH=1: one company, no sign-in, localhost only.');
    else if (!config.platformAdmins.length) console.log('Set PLATFORM_ADMINS=you@yourcompany.com to see the Platform page (all companies).');
  });
  if (config.workers) {
    // Background jobs run for each company in turn, each in its own database.
    const every = (ms, fn, label, first = ms) => {
      let busy = false;
      const tick = async () => {
        if (busy) return;
        busy = true;
        try { await eachWorkspace(fn); beat(label); } catch (e) { console.error(`[${label}]`, e); } finally { busy = false; }
      };
      setTimeout(() => { tick(); setInterval(tick, ms).unref(); }, first).unref();
    };
    every(2000, () => processQueue(), 'queue');
    every(120000, () => pollAll(), 'inbox', 5000);
    every(6 * 3600e3, () => { refileDeadAddresses(); }, 'refile', 20000);
    every(15 * 60e3, () => { const r = sweep(); if (r.ignored || r.opened_no_reply) followupRound(); }, 'sweep');   // a new label queues its follow-up at once
    every(5 * 60e3, () => followupRound(), 'followups', 45e3);   // campaign follow-ups that are due
    every(10 * 60e3, () => retryForwards(), 'forward');
    every(15 * 60e3, () => syncBounces(), 'connectors', 90e3);   // bounces reported by connector services (SMTPProvider)
    every(2 * 60e3, async () => { holdUncheckedKeys(); requeueUnreachable(); await checkWaitingKeys(); requeueKeyFailures(); }, 'keys', 3000);
    every(60e3, () => pushTms(), 'tms', 10000);
    // Email verification and the prospect scout: one port 25 turn at a time, alternating with sending.
    every(10e3, async () => { await verifyRound(); await scoutRound(); }, 'verify', 15000);
    every(5 * 60e3, () => technicianRound(), 'technician', 60e3);   // health, DNS fixes, alerts to admins   // active accounts → Kokal TMS
    every(2 * 60e3, () => salesRound(), 'sales-bot', 30e3);   // AI: scores new replies and drafts answers (when connected)
    // Kokal's reply inbox (replies and bounces for every company's reply domain). Docker maps port 25 to it.
    if (process.env.INBOUND_SMTP_PORT) startInboundServer(Number(process.env.INBOUND_SMTP_PORT));
    // Kokal's DNS server for your sending subdomains, once they are handed to it. Docker maps port 53 to it.
    if (process.env.DNS_PORT) startDnsServer(Number(process.env.DNS_PORT), { eachWorkspace });
  }
}
