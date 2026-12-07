// The SMTP server that receives replies and bounces for every company's reply domain.
// Receive-only: it never relays, accepts no logins, and only takes mail for domains a company
// set up in Kokal. Each message is filed in the company the address belongs to.
import { SMTPServer } from 'smtp-server';
import { config } from '../config.js';
import { inWorkspace } from '../db.js';
import { receiveMessage, ourMailDomains } from './receive.js';
import { workspaceForMailDomain } from '../platform.js';

/** The company that takes mail for this domain: null (refuse), or 0 in single-company mode. */
function ownerOf(domain) {
  if (config.noAuth) return ourMailDomains().has(domain) ? 0 : null;
  const ws = workspaceForMailDomain(domain);
  return ws && inWorkspace(ws, () => ourMailDomains().has(domain)) ? ws : null;
}

export function startInboundServer(port = 2525, host = '0.0.0.0') {
  const server = new SMTPServer({
    name: config.mailHost || undefined,
    banner: 'Kokal',
    authOptional: true,
    disabledCommands: ['AUTH'],
    size: 25 * 1024 * 1024,
    logger: false,
    onRcptTo(address, session, cb) {
      const domain = address.address.split('@')[1]?.toLowerCase();
      const owner = domain ? ownerOf(domain) : null;
      if (owner === null) return cb(Object.assign(new Error('Relay access denied'), { responseCode: 554 }));
      if (session.envelope.rcptTo.length >= 20) return cb(Object.assign(new Error('Too many recipients'), { responseCode: 452 }));
      (session.owners ||= new Map()).set(address.address.toLowerCase(), owner);
      return cb();
    },
    onData(stream, session, cb) {
      const chunks = [];
      stream.on('data', (c) => chunks.push(c));
      stream.on('end', () => {
        if (stream.sizeExceeded) return cb(Object.assign(new Error('Message too big'), { responseCode: 552 }));
        cb();   // accepted; process after answering so the sender isn't kept waiting
        const raw = Buffer.concat(chunks);
        // One copy per company the message was addressed to.
        const byOwner = new Map();
        for (const [rcpt, owner] of session.owners || []) byOwner.set(owner, [...(byOwner.get(owner) || []), rcpt]);
        for (const [owner, rcpt] of byOwner) {
          const job = () => receiveMessage(raw, { rcpt });
          (owner ? inWorkspace(owner, job) : job()).catch((e) => console.error('[inbound smtp]', e.message));
        }
      });
    },
  });
  server.on('error', (e) => console.error('[inbound smtp]', e.message));
  server.listen(port, host, () => console.log(`Reply inbox listening for email on port ${server.server.address().port}`));
  return server;
}
