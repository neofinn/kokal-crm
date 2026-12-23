// Email verification: does an address exist before we email it? Bounces hurt the sending subdomains,
// so with verify_before_send = 'verified' only addresses the receiving server confirmed get emailed.
//
// Cheap checks first (syntax, disposable domains, mail server in DNS, addresses we already delivered to),
// then an SMTP check: the receiving server is asked about the address (RCPT TO) and about a random one on
// the same domain. If it accepts the random one too, the domain is "catch-all": it accepts everything,
// so its addresses can't be confirmed.
import crypto from 'node:crypto';
import { all, get, run, getSettings, logEvent } from './db.js';
import { mxHosts, connectionRoom, myTurn, takeTurn } from './mail/direct.js';
import { probe } from './mail/smtp-probe.js';
import { FREE_DOMAINS } from './util.js';
import { inShift } from './mail/pacing.js';
import { currentShift } from './mail/queue.js';

const SYNTAX = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i;
export const DISPOSABLE = new Set(`mailinator.com guerrillamail.com guerrillamail.net sharklasers.com 10minutemail.com tempmail.com
temp-mail.org yopmail.com trashmail.com getnada.com dispostable.com throwawaymail.com maildrop.cc fakeinbox.com mintemail.com
mohmal.com emailondeck.com tempail.com moakt.com spamgourmet.com mailnesia.com burnermail.io tempr.email discard.email`.split(/\s+/));
const ROLE = new Set(`info sales admin administrator support contact hello office team marketing hr jobs careers billing accounts
accounting finance enquiries inquiries help service customerservice webmaster postmaster abuse noreply no-reply mail orders
press media legal privacy security it reception purchasing procurement`.split(/\s+/));

const DAY = 86_400_000;
const sqlAt = (ms) => new Date(Date.now() + ms).toISOString().replace('T', ' ').slice(0, 19);
export const STATUS_TEXT = {
  valid: 'Verified', invalid: "Doesn't exist", catch_all: "Can't confirm (accepts every address)", unknown: "Couldn't check", pending: 'Checking',
};
export const REASON_TEXT = {
  bad_syntax: 'Not a valid email address', disposable: 'A throwaway address', no_mail_server: 'The domain has no mail server',
  mailbox_missing: 'The mail server says this address does not exist', mailbox_full: 'The mailbox is full or closed',
  delivered_before: 'Emails to it were delivered before', replied: 'This person replied before',
  accepted: 'The mail server confirmed this address', catch_all: 'The company accepts any address, so it can’t be confirmed',
  greylisted: 'The mail server asked to try later', unreachable: "The mail server didn't answer", probe_blocked: 'The mail server refused to be asked',
  dns_failed: "Couldn't look up the mail server",
};

const localPart = (e) => e.split('@')[0];
const domainOf = (e) => e.split('@')[1] || '';
export const isRole = (email) => ROLE.has(localPart(email).toLowerCase().replace(/[._-]?\d+$/, ''));

/** Checks that need no network. Returns { status, reason } or null when the mail server must be asked. */
export function quickCheck(email) {
  const e = String(email || '').trim().toLowerCase();
  if (!SYNTAX.test(e) || e.length > 254 || localPart(e).length > 64) return { status: 'invalid', reason: 'bad_syntax' };
  if (DISPOSABLE.has(domainOf(e))) return { status: 'invalid', reason: 'disposable' };
  const replied = get("SELECT 1 FROM messages WHERE to_email = ? AND replied_at IS NOT NULL LIMIT 1", e);
  if (replied) return { status: 'valid', reason: 'replied' };
  // Delivered at least two days ago and nothing bounced since: it exists.
  const sent = get(`SELECT 1 FROM messages WHERE to_email = ? AND sent_at IS NOT NULL AND sent_at <= datetime('now', '-2 days')
    AND label NOT IN ('bounced', 'blocked') LIMIT 1`, e);
  const bounced = get("SELECT 1 FROM messages WHERE to_email = ? AND label IN ('bounced', 'blocked') LIMIT 1", e);
  if (bounced) return { status: 'invalid', reason: 'mailbox_missing' };
  if (sent) return { status: 'valid', reason: 'delivered_before' };
  return null;
}

const BLOCKED = /5\.7\.\d|spamhaus|blacklist|blocklist|block list|reputation|banned|\bpolicy\b|poor reputation|not allowed to send|client host .* rejected/i;
const MISSING = /5\.1\.[0-36]|5\.4\.1|user unknown|unknown user|no such user|does not exist|doesn't exist|not exist|invalid recipient|recipient (address )?rejected|mailbox (is )?unavailable|mailbox not found|address rejected|no mailbox|unrouteable|not found|undeliverable/i;

/** What one RCPT TO answer means for that address. */
export function readAnswer({ code, text = '' }) {
  if (code === 250 || code === 251) return { status: 'valid', reason: 'accepted' };
  if (code >= 400 && code < 500) return { status: 'retry', reason: 'greylisted' };
  if (code === 552 || /mailbox (is )?full|over quota|disabled|inactive/i.test(text)) return { status: 'invalid', reason: 'mailbox_full' };
  if (code >= 500 && MISSING.test(text) && !(/5\.7\.\d/.test(text) && !/5\.7\.1 .*(recipient|user)/i.test(text))) return { status: 'invalid', reason: 'mailbox_missing' };
  if (code >= 500 && BLOCKED.test(text)) return { status: 'retry', reason: 'probe_blocked' };
  if (code === 550 || code === 551 || code === 553) return { status: 'invalid', reason: 'mailbox_missing' };
  return { status: 'retry', reason: 'probe_blocked' };
}

function probeOpts() {
  const s = getSettings();
  return { helo: s.mail_host || 'localhost', from: s.reply_domain ? `bounce+verify@${s.reply_domain}` : '' };
}

/** A random address on the domain that surely doesn't exist (for the catch-all test). */
const nonsense = (domain) => `kx${crypto.randomBytes(6).toString('hex')}q@${domain}`;

/**
 * Ask the domain's mail server about several addresses in one conversation (they must share the domain).
 * Returns { catchAll, mx, answers: Map(email → {status, reason}) }. Addresses left unanswered are missing.
 */
export async function askServer(domain, emails) {
  const hosts = await mxHosts(domain);   // throws for "no mail server" / DNS failures
  const known = get('SELECT * FROM domain_checks WHERE domain = ? AND checked_at > ?', domain, sqlAt(-30 * DAY));
  if (known?.catch_all === 1) return { catchAll: true, mx: known.mx, answers: new Map() };
  const test = known?.catch_all === 0 ? null : nonsense(domain);
  let lastErr;
  for (const mx of hosts.slice(0, 2)) {
    let res;
    try { res = await probe(mx, test ? [test, ...emails] : emails, probeOpts()); } catch (e) { lastErr = e; continue; }
    const answers = new Map();
    let catchAll = known ? known.catch_all === 1 : null;
    for (const r of res.results) {
      const a = readAnswer(r);
      if (r.email === test) { if (a.status === 'valid') catchAll = true; else if (a.status === 'invalid') catchAll = false; continue; }
      answers.set(r.email, a);
    }
    if (catchAll !== null) {
      run(`INSERT INTO domain_checks (domain, catch_all, mx, checked_at) VALUES (?, ?, ?, datetime('now'))
        ON CONFLICT(domain) DO UPDATE SET catch_all = excluded.catch_all, mx = excluded.mx, checked_at = excluded.checked_at`, domain, catchAll ? 1 : 0, mx.host);
    }
    return { catchAll: !!catchAll, mx: mx.host, answers };
  }
  throw Object.assign(new Error(`Couldn't reach the mail server for ${domain}`), { code: lastErr?.code || 'ETIMEDOUT', unreachable: true });
}

/** Verify one address now. Returns { status: valid|invalid|catch_all|retry, reason, mx }. */
export async function verifyEmail(email) {
  const e = String(email || '').trim().toLowerCase();
  const quick = quickCheck(e);
  if (quick) return quick;
  const domain = domainOf(e);
  let res;
  try { res = await askServer(domain, [e]); } catch (err) {
    if (err.rejectedRecipient) return { status: 'invalid', reason: 'no_mail_server' };
    if (err.dnsFailure) return { status: 'retry', reason: 'dns_failed' };
    if (err.code === 'KOKAL_BUSY') return { status: 'retry', reason: 'busy' };
    return { status: 'retry', reason: 'unreachable' };
  }
  if (res.catchAll) return { status: 'catch_all', reason: 'catch_all', mx: res.mx };
  return { ...(res.answers.get(e) || { status: 'retry', reason: 'unreachable' }), mx: res.mx };
}

/** Record a result. "retry" waits and tries again (3 tries), then stays "unknown". */
export function saveResult(email, { status, reason, mx }) {
  const e = String(email).trim().toLowerCase();
  run("INSERT OR IGNORE INTO email_checks (email, role, free) VALUES (?, ?, ?)", e, isRole(e) ? 1 : 0, FREE_DOMAINS.has(domainOf(e)) ? 1 : 0);
  const row = get('SELECT tries FROM email_checks WHERE email = ?', e);
  let final = status;
  let next = null;
  if (status === 'retry') {
    if (reason === 'busy') { next = sqlAt(60_000); final = 'pending'; } else if (row.tries + 1 < 3) { next = sqlAt((row.tries + 1) * 30 * 60_000); final = 'pending'; } else final = 'unknown';
  }
  run(`UPDATE email_checks SET status = ?, reason = ?, mx = COALESCE(?, mx), tries = tries + ?, next_try_at = COALESCE(?, next_try_at),
    checked_at = datetime('now') WHERE email = ?`, final, reason || null, mx || null, reason === 'busy' ? 0 : 1, next, e);
  if (final !== 'pending') run('UPDATE contacts SET email_status = ? WHERE email = ?', final, e);
  return final;
}

/** Ask for these addresses to be checked (again, with recheck). Returns how many were added. */
export function requestChecks(emails, { recheck = false } = {}) {
  let n = 0;
  for (const raw of emails) {
    const e = String(raw || '').trim().toLowerCase();
    if (!e) continue;
    const r = run("INSERT OR IGNORE INTO email_checks (email, role, free) VALUES (?, ?, ?)", e, isRole(e) ? 1 : 0, FREE_DOMAINS.has(domainOf(e)) ? 1 : 0);
    if (r.changes) n++;
    else if (recheck) { run("UPDATE email_checks SET status = 'pending', tries = 0, next_try_at = datetime('now') WHERE email = ? AND status != 'pending'", e); n++; }
  }
  return n;
}

const MODES = ['verified', 'not_invalid', 'off'];
/** verified (the default) | not_invalid | off. KOKAL_VERIFY_DEFAULT changes the default (the tests use off). */
export const verifyMode = (s = getSettings()) => (MODES.includes(s.verify_before_send) ? s.verify_before_send
  : MODES.includes(process.env.KOKAL_VERIFY_DEFAULT) ? process.env.KOKAL_VERIFY_DEFAULT : 'verified');

/**
 * Before an email goes out: may it? Returns 'send', 'wait' (not checked yet), or
 * { cancel: text } (the address doesn't exist) / { hold: text } (not confirmed, and only confirmed ones go out).
 */
export function sendGate(toEmail, mode = verifyMode()) {
  if (mode === 'off') return 'send';
  const e = String(toEmail).trim().toLowerCase();
  let row = get('SELECT * FROM email_checks WHERE email = ?', e);
  if (!row) { requestChecks([e]); row = get('SELECT * FROM email_checks WHERE email = ?', e); }
  if (row.send_anyway) return 'send';
  if (row.status === 'pending') return 'wait';
  if (row.status === 'valid') return 'send';
  if (row.status === 'invalid') return { cancel: `Not sent: ${REASON_TEXT[row.reason] || "the address doesn't exist"}.` };
  if (mode === 'verified') return { hold: `Waiting: ${REASON_TEXT[row.reason] || STATUS_TEXT[row.status]}. Only confirmed addresses are emailed.` };
  return 'send';
}

/**
 * May the verifier and the Prospect scout ask mail servers now? Asking takes port 25 turns, so with
 * verify_hours = 'outside' (the default) they ask only outside sending hours and port 25 is all for
 * sending during them; emails whose address isn't confirmed yet wait until it is. Cheap checks run any time.
 * When sending hours cover the whole week there are no other hours, so checks take turns with sending.
 * Returns { ok, until } (until: when sending hours end, as an ISO time, when ok is false).
 */
export function serverChecksNow(now = new Date(), s = getSettings()) {
  if (s.verify_hours === 'any') return { ok: true };
  const shift = currentShift(s);
  if (!shift.days.length || (shift.days.length === 7 && shift.start === shift.end)) return { ok: true };
  if (!inShift(shift, shift.tz, now)) return { ok: true };
  // The end of these sending hours: the first minute ahead that is outside them.
  let t = new Date(Math.ceil(now.getTime() / 60e3) * 60e3);
  for (let i = 0; i < 2 * 1440 && inShift(shift, shift.tz, t); i++) t = new Date(t.getTime() + 60e3);
  return { ok: false, until: t.toISOString() };
}

/**
 * One round of the verifier (every 20 s): every queued email gets a check; cheap checks are done at once,
 * and one mail server is asked when it is the verifier's port 25 turn (sends and checks take turns).
 */
export async function verifyRound({ max = 1 } = {}) {
  const mode = verifyMode();
  if (mode !== 'off') {
    run(`INSERT OR IGNORE INTO email_checks (email) SELECT DISTINCT lower(to_email) FROM messages WHERE status = 'queued'`);
  }
  // Emails waiting to be sent go first, then everything else (scout results, "Verify" pressed on contacts).
  const due = all(`SELECT c.email FROM email_checks c WHERE c.status = 'pending' AND c.next_try_at <= datetime('now')
    ORDER BY EXISTS (SELECT 1 FROM messages m WHERE m.status = 'queued' AND lower(m.to_email) = c.email) DESC, c.next_try_at LIMIT 200`);
  let asked = 0;
  let done = 0;
  for (const { email } of due) {
    const quick = quickCheck(email);
    if (quick) { saveResult(email, quick); done++; continue; }
    const domain = domainOf(email);
    const knownCatchAll = get("SELECT 1 FROM domain_checks WHERE domain = ? AND catch_all = 1 AND checked_at > ?", domain, sqlAt(-30 * DAY));
    if (knownCatchAll) { saveResult(email, { status: 'catch_all', reason: 'catch_all' }); done++; continue; }
    // Asking a mail server is a port 25 turn, like sending one email (one at a time for the whole server),
    // and by default only outside sending hours.
    if (asked >= max || !serverChecksNow().ok || !connectionRoom(0) || !myTurn('verify')) continue;
    takeTurn('verify', getSettings().send_gap_sec);
    asked++;
    saveResult(email, await verifyEmail(email));
    done++;
  }
  if (done) logEvent('verify_round', { detail: `${done} checked` });
  return done;
}

/** Counts for the Contacts page and the health report. */
export function verifySummary() {
  const rows = all('SELECT status, COUNT(*) n FROM email_checks GROUP BY status');
  const out = { pending: 0, valid: 0, invalid: 0, catch_all: 0, unknown: 0 };
  for (const r of rows) out[r.status] = r.n;
  out.held = get("SELECT COUNT(*) n FROM messages WHERE status = 'held'").n;
  out.mode = verifyMode();
  const when = serverChecksNow();
  out.hours = getSettings().verify_hours === 'any' ? 'any' : 'outside';
  out.checks_from = when.ok ? null : when.until;
  return out;
}

/** Send emails that are waiting only because their address couldn't be confirmed. */
export function sendHeldAnyway(emails = null) {
  const list = emails?.length ? emails.map((e) => String(e).toLowerCase()) : all("SELECT DISTINCT lower(to_email) e FROM messages WHERE status = 'held'").map((r) => r.e);
  for (const e of list) {
    run('UPDATE email_checks SET send_anyway = 1 WHERE email = ?', e);
    run("UPDATE messages SET status = 'queued', label = 'queued', error = NULL, scheduled_at = datetime('now') WHERE status = 'held' AND lower(to_email) = ?", e);
  }
  return list.length;
}
