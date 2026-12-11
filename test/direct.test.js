// The port 25 check in Email setup: one slow or closed mail server is not "blocked".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { SMTPServer } from 'smtp-server';
import { createDirectTransport } from '../src/mail/direct.js';

test('port 25 check: tries each provider, and fails only when none answers', async () => {
  const closed = await new Promise((r) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
  const server = new SMTPServer({ authOptional: true, disabledCommands: ['STARTTLS'] });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const open = server.server.address().port;
  const t = createDirectTransport();
  try {
    process.env.KOKAL_MX_OVERRIDE = `127.0.0.1:${closed}`;
    await assert.rejects(t.verify(['a.test', 'b.test']));
    process.env.KOKAL_MX_OVERRIDE = `127.0.0.1:${open}`;
    assert.equal(await t.verify(['a.test', 'b.test']), true);
  } finally {
    delete process.env.KOKAL_MX_OVERRIDE;
    server.close();
  }
});

test('a receiving server that drips its answers is given up on after the hard time limit', async () => {
  const { LIMITS } = await import('../src/mail/direct.js');
  const saved = { ...LIMITS };
  Object.assign(LIMITS, { perHostMs: 800, totalMs: 1500 });
  // Says hello, then sends one byte of "250" every 200 ms forever: idle timeouts never fire.
  const drip = net.createServer((sock) => {
    sock.write('220 slow.test ESMTP\r\n');
    sock.on('data', () => { const iv = setInterval(() => sock.write('2'), 200); sock.on('close', () => clearInterval(iv)); sock.on('error', () => clearInterval(iv)); });
    sock.on('error', () => {});
  });
  await new Promise((r) => drip.listen(0, '127.0.0.1', r));
  process.env.KOKAL_MX_OVERRIDE = `127.0.0.1:${drip.address().port}`;
  const t0 = Date.now();
  try {
    await assert.rejects(createDirectTransport().sendMail({ from: 'a@go.acme.test', to: 'b@slow.test', subject: 's', text: 't' }), /Could not reach the mail server for slow\.test/);
    assert.ok(Date.now() - t0 < 4000, `gave up in ${Date.now() - t0} ms`);
  } finally {
    delete process.env.KOKAL_MX_OVERRIDE;
    Object.assign(LIMITS, saved);
    drip.close();
  }
});
