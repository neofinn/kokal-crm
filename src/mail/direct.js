// Kokal's own outgoing mail server ("direct delivery"): no mailbox, no SMTP login. For each
// email Kokal looks up the recipient domain's MX records and hands the message to the best
// one on port 25, the way any mail server does, signed with the sending subdomain's DKIM key.
// The bounce address (envelope sender) is bounce+<token>@<reply domain>, so bounces come back
// to Kokal's own inbox already tied to the email that caused them.
import dns from 'node:dns/promises';
import nodemailer from 'nodemailer';

const MX_TIMEOUT = 8000;
// Hard limits, whatever the receiving server does: a server that answers a byte at a time can keep a
// connection open far past nodemailer's idle timeouts, and one stuck email must not hold up the rest.
export const LIMITS = { perHostMs: 90_000, totalMs: 150_000 };

/** Rejects after ms with a connection-style timeout (so the next MX is tried). */
function deadline(promise, ms, onTimeout) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, rej) => { timer = setTimeout(() => { onTimeout?.(); rej(Object.assign(new Error(`No answer within ${Math.round(ms / 1000)} seconds`), { code: 'ETIMEDOUT' })); }, ms); }),
  ]).finally(() => clearTimeout(timer));
}

/** MX hosts for a domain, best first; the domain itself if it has no MX (RFC 5321 §5.1). */
export async function mxHosts(domain) {
  // Tests and local runs: deliver everything to one SMTP server, e.g. 127.0.0.1:2525.
  if (process.env.KOKAL_MX_OVERRIDE) {
    const [host, port] = process.env.KOKAL_MX_OVERRIDE.split(':');
    return [{ host, port: Number(port) || 25 }];
  }
  let mx = [];
  try {
    mx = await Promise.race([dns.resolveMx(domain), new Promise((_, rej) => setTimeout(() => rej(Object.assign(new Error('DNS timeout'), { code: 'ETIMEOUT' })), MX_TIMEOUT))]);
  } catch (e) {
    if (e.code === 'ETIMEOUT' || e.code === 'ESERVFAIL' || e.code === 'ECONNREFUSED') {
      // Our own lookup failed: not the receiver asking us to slow down. Only this email waits.
      throw Object.assign(new Error(`Couldn't look up the mail server for ${domain} (${e.code}). It is tried again later.`), { code: e.code, dnsFailure: true, temporary: true });
    }
    mx = [];
  }
  // A "null MX" (priority 0, host ".") means the domain accepts no mail.
  if (mx.length === 1 && (mx[0].exchange === '' || mx[0].exchange === '.')) {
    throw Object.assign(new Error(`550 5.1.10 ${domain} does not accept email`), { responseCode: 550, response: `550 5.1.10 ${domain} does not accept email (null MX)`, rejectedRecipient: true });
  }
  if (!mx.length) {
    try { await dns.resolve4(domain); return [{ host: domain, port: 25 }]; } catch { /* nothing */ }
    throw Object.assign(new Error(`550 5.1.2 ${domain} has no mail server`), { responseCode: 550, response: `550 5.1.2 Recipient domain ${domain} has no mail server (no MX or A record)`, rejectedRecipient: true });
  }
  return mx.sort((a, b) => a.priority - b.priority).map((m) => ({ host: m.exchange.replace(/\.$/, ''), port: 25 }));
}

const addr = (v) => {
  const s = typeof v === 'object' && v ? (v.address || '') : String(v || '');
  return (s.match(/<([^>]+)>/)?.[1] || s).trim();
};

/** True when the failure is the connection itself (try the next MX), not an SMTP answer. */
const isConnectionError = (e) => !e.responseCode && /ECONNREFUSED|ETIMEDOUT|ECONNRESET|EHOSTUNREACH|ENETUNREACH|ESOCKET|ECONNECTION|EDNS|ENOTFOUND|EAI_AGAIN|Greeting never received|Connection closed/i.test(`${e.code} ${e.message}`);

/**
 * A nodemailer-compatible transport ({ sendMail, verify, close }) that delivers directly.
 * opts: { heloName: 'mail.acme.com', dkim: { domainName, keySelector, privateKey } | undefined }
 */
export function createDirectTransport({ heloName, dkim } = {}) {
  return {
    async sendMail(mail) {
      const to = [].concat(mail.to || []).map(addr).filter(Boolean);
      if (to.length !== 1) throw new Error('Direct delivery sends to one recipient at a time');
      const rcpt = to[0];
      const domain = rcpt.split('@')[1]?.toLowerCase();
      const hosts = await mxHosts(domain);
      const envelope = { from: mail.envelope?.from || addr(mail.from), to: [rcpt] };
      const started = Date.now();
      let lastErr, lastHost;
      for (const { host, port } of hosts.slice(0, 3)) {
        const left = LIMITS.totalMs - (Date.now() - started);
        if (left < 5000) break;
        const t = nodemailer.createTransport({
          host, port, secure: false, name: heloName || undefined, dkim,
          // Encrypt when the receiving server offers STARTTLS; their certificate is often for
          // another name, which is normal between mail servers.
          tls: { rejectUnauthorized: false, servername: host },
          connectionTimeout: 20000, greetingTimeout: 20000, socketTimeout: 60000,
        });
        try {
          const info = await deadline(t.sendMail({ ...mail, envelope }), Math.min(LIMITS.perHostMs, left), () => t.close());
          return { ...info, mx: host };
        } catch (e) {
          lastErr = e; lastHost = host;
          if (!isConnectionError(e)) throw e;        // an SMTP answer (4xx/5xx) is final for this attempt
        } finally {
          t.close();
        }
      }
      // Every MX unreachable: temporary. Port 25 blocked by the server's firewall looks like this too.
      // Name the stage: no connection at all, or connected and the server never said hello.
      const why = /greeting/i.test(lastErr?.message || '') ? 'connected, but it never answered' : (lastErr?.code || lastErr?.message);
      throw Object.assign(new Error(`Could not reach the mail server for ${domain} (${lastHost ? `${lastHost}: ` : ''}${why}). If this happens for every domain, outgoing port 25 is blocked on the server.`),
        { code: lastErr?.code, temporary: true, unreachable: true });
    },
    /**
     * Can this server talk SMTP to the outside world? Tries the mail servers of a few big providers on
     * port 25: one slow answer isn't a block, so it fails only when none of them answers.
     */
    async verify(domains = ['gmail.com', 'outlook.com', 'yahoo.com']) {
      let lastErr;
      for (const d of domains) {
        try {
          const [mx] = await mxHosts(d);
          const t = nodemailer.createTransport({ host: mx.host, port: mx.port, secure: false, name: heloName || undefined, connectionTimeout: 15000, greetingTimeout: 15000, tls: { rejectUnauthorized: false } });
          try { await t.verify(); return true; } finally { t.close(); }
        } catch (e) { lastErr = e; }
      }
      throw lastErr;
    },
    close() {},
  };
}
