// The SMTP server that receives replies and bounces for Kokal's reply domain.
// Receive-only: it never relays, accepts no logins, and only takes mail for Kokal's own domains.
import { SMTPServer } from 'smtp-server';
import { getSettings } from '../db.js';
import { receiveMessage, ourMailDomains } from './receive.js';

export function startInboundServer(port = 2525, host = '0.0.0.0') {
  const server = new SMTPServer({
    name: getSettings().mail_host || undefined,
    banner: 'Kokal',
    authOptional: true,
    disabledCommands: ['AUTH'],
    size: 25 * 1024 * 1024,
    logger: false,
    onRcptTo(address, session, cb) {
      const domain = address.address.split('@')[1]?.toLowerCase();
      if (!domain || !ourMailDomains().has(domain)) return cb(Object.assign(new Error('Relay access denied'), { responseCode: 554 }));
      if (session.envelope.rcptTo.length >= 20) return cb(Object.assign(new Error('Too many recipients'), { responseCode: 452 }));
      return cb();
    },
    onData(stream, session, cb) {
      const chunks = [];
      stream.on('data', (c) => chunks.push(c));
      stream.on('end', () => {
        if (stream.sizeExceeded) return cb(Object.assign(new Error('Message too big'), { responseCode: 552 }));
        cb();   // accepted; process after answering so the sender isn't kept waiting
        receiveMessage(Buffer.concat(chunks), { rcpt: session.envelope.rcptTo.map((r) => r.address) })
          .catch((e) => console.error('[inbound smtp]', e.message));
      });
    },
  });
  server.on('error', (e) => console.error('[inbound smtp]', e.message));
  server.listen(port, host, () => console.log(`Reply inbox listening for email on port ${server.server.address().port}`));
  return server;
}
