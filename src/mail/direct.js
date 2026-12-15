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

// Outgoing port 25 connections from this server per rolling minute, whatever sends them (outreach,
// forwards, tests, checks). VPS providers cap this (Hostinger: 5 emails a minute) and silently drop
// connections past it, which looks like the receiving server not answering.
export const SERVER_LIMIT = { perMinute: Math.max(1, Number(process.env.KOKAL_SMTP_PER_MINUTE) || 4), skipWhenOverridden: true };
const started = [];   // when each recent connection was opened
const limited = () => !(SERVER_LIMIT.skipWhenOverridden && process.env.KOKAL_MX_OVERRIDE);
function prune() { const cut = Date.now() - 60_000; while (started.length && started[0] <= cut) started.shift(); }
/** Room for `extra` more connections this minute (the queue asks before starting a send). */
export function connectionRoom(extra = 0) { if (!limited()) return true; prune(); return started.length + extra < SERVER_LIMIT.perMinute; }
export function resetConnectionLimit() { started.length = 0; }
/** Waits for a free connection slot, up to maxWaitMs; throws KOKAL_BUSY when there is none in time. */
export async function takeConnection(maxWaitMs) { return takeSlot(maxWaitMs); }
async function takeSlot(maxWaitMs) {
  if (!limited()) return;
  const until = Date.now() + maxWaitMs;
  for (;;) {
    prune();
    if (started.length < SERVER_LIMIT.perMinute) { started.push(Date.now()); return; }
    const wait = started[0] + 60_000 - Date.now() + 25;
    if (Date.now() + wait > until) throw Object.assign(new Error(`This server already opened ${SERVER_LIMIT.perMinute} mail connections this minute (the most its provider allows). It is tried again shortly.`), { code: 'KOKAL_BUSY' });
    await new Promise((r) => setTimeout(r, wait));
  }
}

// One email (or one address check) at a time for the whole server, taking turns: the next port 25 turn
// comes `gapSec` later (Email setup → Sending pace; never under 20 seconds, so at most 3 a minute, under
// what VPS providers allow). Sends and address checks alternate when both are waiting.
export const MIN_GAP_SEC = 20;
export const TURNS = { gapSec: MIN_GAP_SEC, nextAt: 0, last: null, wants: {} };
export const sendGapSec = (v) => Math.max(MIN_GAP_SEC, Math.round(Number(v) || MIN_GAP_SEC));
/** Is it `who`'s turn ('send' or 'verify')? Marks that it is waiting, so the other side lets it go next. */
export function myTurn(who) {
  if (process.env.KOKAL_TEST_NO_GAP) return true;   // the test suite only, so tests needn't wait 20 seconds per email
  TURNS.wants[who] = Date.now();
  if (Date.now() < TURNS.nextAt) return false;
  const other = who === 'send' ? 'verify' : 'send';
  return !(TURNS.last === who && (TURNS.wants[other] || 0) > Date.now() - 2 * TURNS.gapSec * 1000);
}
export function takeTurn(who, gapSec = TURNS.gapSec) {
  TURNS.gapSec = sendGapSec(gapSec);
  TURNS.last = who;
  TURNS.nextAt = Date.now() + TURNS.gapSec * 1000;
  delete TURNS.wants[who];
}
/** Wait (up to maxMs) for a port 25 turn, then take it. For the odd email outside the queue (forwards, tests). */
export async function waitTurn(who, maxMs = 120_000, gapSec) {
  const until = Date.now() + maxMs;
  while (!myTurn(who)) {
    if (Date.now() > until) break;   // don't hold a forward forever: the connection limit still applies
    await new Promise((r) => setTimeout(r, 1000));
  }
  takeTurn(who, gapSec);
}
export function resetTurns() { Object.assign(TURNS, { nextAt: 0, last: null, wants: {} }); }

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
      const t0 = Date.now();
      let lastErr, lastHost;
      for (const { host, port } of hosts.slice(0, 3)) {
        let left = LIMITS.totalMs - (Date.now() - t0);
        if (left < 5000) break;
        try { await takeSlot(left - 5000); } catch (e) { if (lastErr) break; throw e; }
        left = LIMITS.totalMs - (Date.now() - t0);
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
          await takeSlot(65_000);
          const t = nodemailer.createTransport({ host: mx.host, port: mx.port, secure: false, name: heloName || undefined, connectionTimeout: 15000, greetingTimeout: 15000, tls: { rejectUnauthorized: false } });
          try { await t.verify(); return true; } finally { t.close(); }
        } catch (e) { lastErr = e; }
      }
      throw lastErr;
    },
    close() {},
  };
}
