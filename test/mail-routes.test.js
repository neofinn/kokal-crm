// Mail for another app on the CRM's server (Mailflare) is passed on to it; the CRM keeps port 25.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { SMTPServer } from 'smtp-server';
import nodemailer from 'nodemailer';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kokal-routes-'));
process.env.DATA_DIR = dir;
process.env.DB_PATH = path.join(dir, 't.sqlite');
process.env.DISABLE_WORKERS = '1';
process.env.KOKAL_NO_AUTH = '1';
process.env.MAIL_ROUTES_FILE = path.join(dir, 'routes');
after(() => fs.rmSync(dir, { recursive: true, force: true }));

const listen = (s) => new Promise((r) => s.listen(0, '127.0.0.1', () => r(s.server.address().port)));

test('mail for a routed domain goes to its app unchanged; if the app is down the sender is told to retry', async () => {
  const got = [];
  const app = new SMTPServer({ authOptional: true, disabledCommands: ['AUTH', 'STARTTLS'], logger: false,
    onData(stream, session, cb) { const c = []; stream.on('data', (x) => c.push(x)); stream.on('end', () => { got.push({ to: session.envelope.rcptTo.map((r) => r.address), from: session.envelope.mailFrom.address, raw: Buffer.concat(c).toString() }); cb(); }); } });
  const appPort = await listen(app);
  const { routeFor } = await import('../src/mail/routes.js');
  const { startInboundServer } = await import('../src/mail/inbound-server.js');
  fs.writeFileSync(process.env.MAIL_ROUTES_FILE, `# comment\nacme.test 127.0.0.1:${appPort}\nbad line\n`);
  assert.deepEqual(routeFor('Sam@ACME.test'), { host: '127.0.0.1', port: appPort });
  assert.equal(routeFor('sam@other.test'), null);

  const crm = startInboundServer(0, '127.0.0.1');
  await new Promise((r) => (crm.server.listening ? r() : crm.server.once('listening', r)));
  const port = crm.server.address().port;
  const send = (to) => nodemailer.createTransport({ host: '127.0.0.1', port, secure: false, ignoreTLS: true })
    .sendMail({ from: 'lead@buyer.test', to, subject: 'Hello', text: 'Quote please' });

  await send('sales@acme.test');
  assert.equal(got.length, 1);
  assert.deepEqual(got[0].to, ['sales@acme.test']); assert.equal(got[0].from, 'lead@buyer.test');
  assert.match(got[0].raw, /Subject: Hello/); assert.match(got[0].raw, /Quote please/);
  await assert.rejects(send('x@nowhere.test'), /Relay access denied|554/, 'still no open relay');

  // The app is down: 451, so the sending server tries again later.
  const free = await new Promise((r) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
  fs.writeFileSync(process.env.MAIL_ROUTES_FILE, `acme.test 127.0.0.1:${free}\n`);
  const t = Date.now() + 1000; fs.utimesSync(process.env.MAIL_ROUTES_FILE, t / 1000, t / 1000);
  await assert.rejects(send('sales@acme.test'), /451/);
  crm.close(); app.close();
});
