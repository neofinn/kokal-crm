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
