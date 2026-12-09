import * as chrono from 'chrono-node';
import { extractEmails, htmlToText } from '../util.js';

/**
 * Classify an inbound email (a mailparser ParsedMail) that may be a response to outreach.
 *
 * Result types:
 *   bounce        hard/soft delivery failure (DSN)
 *   blocked       delivery refused as spam / policy / blocklist
 *   delayed       "still trying" DSN — informational only
 *   left_company  auto-reply saying the person no longer works there
 *   out_of_office auto-reply with an absence (usually with a return date)
 *   auto_reply    other automatic reply (ticket systems, "we received your message")
 *   unsubscribe   human asking to be removed
 *   reply         genuine human reply (with a rough sentiment)
 */
export function classify(mail, { ourAddresses = [], originalRecipient = null } = {}) {
  const headers = mail.headers || new Map();
  const h = (k) => {
    const v = headers.get(k);
    if (v == null) return '';
    if (typeof v === 'string') return v;
    if (v.value) return `${v.value}${v.params ? Object.entries(v.params).map(([a, b]) => `; ${a}=${b}`).join('') : ''}`;
    if (v.text) return v.text;
    return String(v);
  };
  const subject = String(mail.subject || '');
  const from = (mail.from?.value?.[0]?.address || '').toLowerCase();
  const fromName = mail.from?.value?.[0]?.name || '';
  const fullText = mail.text || htmlToText(mail.html || '');
  const body = stripQuoted(fullText);
  const receivedAt = mail.date instanceof Date && !isNaN(mail.date) ? mail.date : new Date();
  const result = {
    type: 'reply', sentiment: null, from, fromName, subject,
    snippet: body.replace(/\s+/g, ' ').trim().slice(0, 400),
    returnDate: null, alternates: [], failedRecipient: null, statusCode: null, diagnostic: null,
  };

  // ---------- 1. Delivery status notifications (bounces)
  const ctype = h('content-type').toLowerCase();
  const dsnPart = (mail.attachments || []).find((a) => /message\/(global-)?delivery-status/i.test(a.contentType));
  const dsnText = dsnPart ? dsnPart.content.toString('utf8') : '';
  const isDsn = /multipart\/report/.test(ctype) && /delivery-status/.test(ctype);
  const daemonSender = /^(mailer-daemon|postmaster|mail-daemon|mailerdaemon|bounce|bounces|mdaemon)@/i.test(from)
    || /mail delivery (subsystem|system)|mailer-daemon|postmaster/i.test(fromName);
  const bounceSubject = /undeliver|delivery (status notification|failure|has failed|incomplete|problem)|returned mail|failure notice|mail delivery failed|could not be delivered|non[- ]?delivery|delivery notification|message not delivered|rejected:|nondeliverable|unzustellbar|non remis|no se puede entregar/i.test(subject);

  if (isDsn || dsnPart || (daemonSender && bounceSubject) || (bounceSubject && /(5\.\d\.\d+|550|553|554|user unknown|does not exist|no such user)/i.test(fullText))) {
    const all = `${dsnText}\n${fullText}`;
    const action = (all.match(/^Action:\s*(\w+)/im) || [])[1]?.toLowerCase();
    const code = (all.match(/^Status:\s*([245]\.\d{1,3}\.\d{1,3})/im) || all.match(/\b[45]\d\d[\s-]+#?([245]\.\d{1,3}\.\d{1,3})\b/) || all.match(/\b([45]\.\d{1,3}\.\d{1,3})\b/) || [])[1] || null;
    const smtpCode = (all.match(/\b(5[0-5]\d|4[2-5]\d)\b[ -]/) || [])[1] || null;
    const diag = (all.match(/^Diagnostic-Code:\s*(?:smtp;\s*)?([\s\S]+?)(?:\n\S|\n\n|$)/im) || [])[1];
    result.statusCode = code || smtpCode;
    result.diagnostic = (diag || body).replace(/\s+/g, ' ').trim().slice(0, 300);
    const fr = all.match(/^(?:Final|Original)-Recipient:\s*(?:rfc822;\s*)?<?([^\s>]+@[^\s>]+)>?/im);
    result.failedRecipient = fr ? fr[1].toLowerCase()
      : extractEmails(body).find((e) => !ourAddresses.includes(e) && !/mailer-daemon|postmaster/.test(e)) || null;

    if (action === 'delayed' || action === 'relayed' || action === 'delivered' || /\(delay\)|delayed|will (continue|retry)|still trying|not yet been delivered/i.test(subject + ' ' + body.slice(0, 600)) && !/^5/.test(result.statusCode || '')) {
      result.type = 'delayed';
      return result;
    }
    const blocked = /^5\.7\./.test(code || '') || /(blocked|blacklist|blocklist|block list|spamhaus|barracuda|spamcop|reputation|considered (as )?spam|spam (content|message)|marked as spam|policy (reasons|violation)|rejected (due to|for) (policy|spam)|dmarc|spf (check|fail)|not authori[sz]ed to send|access denied|sender denied)/i.test(all);
    result.type = blocked ? 'blocked' : 'bounce';
    // A few corporate servers bounce with "this person has left, contact X".
    if (/no longer (with|at|employed)|has left/i.test(body)) {
      result.type = 'left_company';
      result.alternates = findAlternates(body, { exclude: [from, result.failedRecipient, ...ourAddresses] });
    }
    return result;
  }

  // ---------- 2. Automatic replies
  const autoSubmitted = h('auto-submitted').toLowerCase();
  const precedence = h('precedence').toLowerCase();
  let autoScore = 0;
  if (autoSubmitted && autoSubmitted !== 'no') autoScore += 3;
  if (h('x-autoreply') || h('x-autorespond') || h('x-autoresponse')) autoScore += 3;
  if (/auto_reply|auto-reply/.test(precedence)) autoScore += 3;
  else if (/bulk|junk|list/.test(precedence)) autoScore += 1;
  if (h('x-auto-response-suppress')) autoScore += 1;
  if (/^(auto(matic|matische|mated)?[\s:-]*(reply|response|antwort|answer)|autoreply|automatische antwort|r[ée]ponse automatique|risposta automatica|respuesta autom[aá]tica|resposta autom[aá]tica)/i.test(subject)
    || /\b(out of (the )?office|ooo|abwesenheit|absence|absent|away from (the )?office|on (annual |parental |maternity |paternity |sick )?leave|vacation|holiday notice|fuera de la oficina|hors du bureau|fuori ufficio|afwezig)\b/i.test(subject)) autoScore += 3;

  const oooPhrase = /\b(out of (the )?office|on (annual |maternity |paternity |parental |sick |medical |study )?leave|on (vacation|holiday|holidays|sabbatical|a business trip)|away (from (my desk|the office|work))?(\s+until|\s+on|\s+from)|currently (away|travel+ing|out|unavailable)|limited (access to )?(e-?mail|internet)|(will|shall) (be )?(back|return)|(back|return(ing)?) (to the office )?(on|by)|back in (the )?office|i am (away|out)|i'?m (away|out)|annual leave|public holiday|bank holiday)\b/i;
  const automatedPhrase = /\b(this is an? (automated|automatic)|auto(matic|mated)? (reply|response|message)|do not reply to this (e-?mail|message)|your (e-?mail|message|request) has been received|we (have )?received your (e-?mail|message|request)|ticket (number|#|id)|thank you for (contacting|your (e-?mail|message|enquiry|inquiry))[^.]*\. ?(we|our team|a member))/i;
  const leftPhrase = LEFT_PHRASE;

  const shortBody = body.length < 2500;
  if (shortBody && oooPhrase.test(body)) autoScore += 2;
  if (shortBody && automatedPhrase.test(body)) autoScore += 2;
  const left = leftPhrase.test(body) || ADDRESS_CHANGED.test(subject);
  if (left) autoScore += 3; // decisive even when a colleague writes it by hand

  if (autoScore >= 3) {
    result.alternates = findAlternates(body, { exclude: [from, originalRecipient, ...ourAddresses] });
    if (left) result.type = 'left_company';
    else if (oooPhrase.test(body) || /out of (the )?office|ooo|absen|leave|vacation|holiday|away/i.test(subject)) result.type = 'out_of_office';
    else result.type = 'auto_reply';
    if (result.type !== 'left_company') result.returnDate = findReturnDate(body, receivedAt);
    return result;
  }

  // ---------- 3. Human replies
  if (/^\s*(unsubscribe|remove|stop)\s*$/i.test(subject) || /\b(unsubscribe|remove me|take me off|stop (emailing|e-?mailing|contacting|sending|messaging)|do not (contact|email|e-mail|message) (me|us)|don'?t (contact|email|e-mail|message) (me|us)|opt[ -]?(me )?out|no more e-?mails)\b/i.test(body)) {
    result.type = 'unsubscribe';
    result.sentiment = 'negative';
    return result;
  }
  result.type = 'reply';
  result.body = body.trim();
  result.sentiment = sentiment(body);
  const need = needsReply(body, result.sentiment);
  result.needsResponse = need.needed;
  result.responseReason = need.reason;
  // Humans sometimes forward you: "I'm not the right person, try jane@acme.com"
  result.alternates = findAlternates(body, { exclude: [from, originalRecipient, ...ourAddresses] });
  return result;
}

/**
 * Does this human reply need a person to answer it? Yes when it asks something
 * (a question mark, or "could you / please send / what are your rates…") or shows
 * interest ("interested", "let's talk", "call me"). A plain "no thanks" does not.
 */
const ASK = /\b(could you|can you|would you|will you|do you|are you|is there|is it|please (send|share|let|provide|quote|advise|confirm|call|explain)|send (me|us|over)|share (your|the|some)|what (is|are|was|would|about)|how (much|many|long|soon|do|does|would|can)|when (can|could|would|will|is|are)|where (do|is|are)|which|who (is|would|handles)|any (chance|availability)|let me know|i('d| would) like to know|wondering|quote for|rates? for|pricing for)\b/i;
export function needsReply(text, mood = sentiment(text)) {
  const t = String(text || '').slice(0, 3000);
  if (/\?/.test(t) || ASK.test(t)) return { needed: true, reason: 'Asked a question' };
  if (mood === 'positive') return { needed: true, reason: 'Interested' };
  return { needed: false, reason: null };
}

export function sentiment(text) {
  const t = String(text || '').slice(0, 1500);
  if (/\b(not interested|no thanks|no,? thank you|not (a )?(good )?fit|we('re| are) (all )?set|already (have|use|work with)|not (looking|in the market)|no need|not at this time|not right now|pass on this|please don'?t|not relevant|wrong person)\b/i.test(t)) return 'negative';
  if (/\b(interested|sounds (good|great|interesting)|let'?s (talk|chat|connect|meet|schedule|set up|hop on)|book (a|some) (time|call|meeting)|happy to (chat|talk|connect|meet)|tell me more|more (info|information|details)|send (me |over )?(more|details|info|pricing|a proposal)|what (are|is) (your|the) (pricing|price|cost|rates?)|(free|available) (on|this|next|tomorrow)|calendly|schedule a (call|demo|meeting)|demo|call me|give me a call|reach me (at|on))\b/i.test(t)) return 'positive';
  return 'neutral';
}

/** Remove quoted earlier messages, signatures-of-forwards etc. so we only read the new text. */
export function stripQuoted(text) {
  const lines = String(text || '').replace(/\r\n/g, '\n').split('\n');
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (/^\s*>/.test(l)) continue;
    if (/^\s*On\b.{0,200}\bwrote:\s*$/i.test(l) || (/^\s*On\b/.test(l) && /wrote:\s*$/i.test(lines[i + 1] || ''))) break;
    if (/^\s*-{2,}\s*(Original Message|Forwarded message|Mensaje original|Message d'origine|Ursprüngliche Nachricht)/i.test(l)) break;
    if (/^\s*_{8,}\s*$/.test(l)) break;
    if (/^\s*From:\s.+/i.test(l) && /^\s*(Sent|Date|To|Subject):/i.test(lines[i + 1] || '')) break;
    if (/^\s*(Le|El|Am|Il)\s.{0,150}(a écrit|escribió|schrieb|ha scritto)\s*:?\s*$/i.test(l)) break;
    out.push(l);
  }
  return out.join('\n').trim();
}

/**
 * Find the date someone is back in the office. Handles "back on Monday 15th",
 * "returning 2026-12-15", "out until 12/14" (→ the day after), "from 1 to 10 Dec" etc.
 */
export function findReturnDate(text, ref = new Date()) {
  const results = chrono.parse(text, ref, { forwardDate: true });
  const candidates = [];
  for (const r of results) {
    const before = text.slice(Math.max(0, r.index - 60), r.index).toLowerCase();
    const after = text.slice(r.index + r.text.length, r.index + r.text.length + 25).toLowerCase();
    const start = r.start.date();
    const end = r.end ? r.end.date() : null;
    let date = null;
    let weight = 0;
    if (/(back|return|returning|be in|in the office|in office|resume|resuming|available again|reachable again|respond (on|after))[^.]{0,25}$/.test(before)) {
      date = start; weight = 3;
    } else if (/(until|till|til|through|thru|up to|ending)\s*(and including\s*)?(the\s*)?$/.test(before) || /^\s*inclusive/.test(after)) {
      date = addDays(end || start, 1); weight = 2;
    } else if (end && /(out|away|leave|vacation|holiday|absent|off)[^.]{0,60}$/.test(before + ' ' + text.slice(r.index, r.index + r.text.length).toLowerCase())) {
      date = addDays(end, 1); weight = 2;
    } else if (end) {
      date = addDays(end, 1); weight = 1;
    } else if (/(from|since|starting|beginning|leaving|left)\s*(on\s*)?$/.test(before)) {
      continue; // start of the absence, not the return
    } else {
      date = start; weight = 0;
    }
    if (/^\s*(at|@)?\s*\d{1,2}[:.]\d{2}/.test(after) && !r.start.isCertain('day')) continue;
    if (!date || date < addDays(ref, -1) || date > addDays(ref, 180)) continue;
    candidates.push({ date, weight });
  }
  if (!candidates.length) return null;
  candidates.sort((a, b) => b.weight - a.weight || b.date - a.date);
  const d = candidates[0].date;
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function addDays(d, n) {
  const x = new Date(d);
  x.setDate(x.getDate() + n);
  return x;
}

// The person left, or this address isn't read any more ("This email address will no longer be responded to").
export const LEFT_PHRASE = /\b(no longer (with|at|employed|working|part of|works? (at|for|with))|(has|have) (now )?left (the|our) (company|organi[sz]ation|firm|business|team)|(has|have) (now )?left [A-Z]|left the company|is no longer (with|at|part of|employed)|this (e-?mail )?(mailbox|address|account|inbox) (is|will) (no longer|not) (be )?(monitored|active|in use|checked|read|responded to|answered|used)|(mailbox|address|account|inbox) (is|will be) (no longer|not) (monitored|active|in use|checked|read|responded to|answered|used)|(e-?mail|mailbox|address|account|inbox) will no longer be (monitored|read|checked|answered|responded to|used|active)|retired from)\b/i;
export const ADDRESS_CHANGED = /\bnew (e-?mail )?address\b|\b(e-?mail )?address (has )?changed\b|\bchanged (my|our|their|his|her) (e-?mail )?address\b/i;
/** Does an auto-reply say this address is dead (left, or no longer read)? */
export const addressGone = (text, subject = '') => LEFT_PHRASE.test(text || '') || ADDRESS_CHANGED.test(subject || '');

const IGNORE_LOCAL = /^(no-?reply|do-?not-?reply|mailer-daemon|postmaster|bounce|bounces|notifications?|alerts?|unsubscribe)\b/i;
const CONTACT_CUE = /(contact|reach|e-?mail|write to|get in touch|urgent|assist|help|absence|instead|colleague|replacement|successor|responsib|taken over|covering|handl|direct|forward|please|questions)/i;

/** Pull alternate contacts out of an auto-reply: [{ email, name, score }] best first. */
export function findAlternates(text, { exclude = [] } = {}) {
  const ex = new Set(exclude.filter(Boolean).map((e) => e.toLowerCase()));
  const out = new Map();
  const re = /[a-z0-9._%+'-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}/gi;
  let m;
  while ((m = re.exec(text))) {
    const email = m[0].toLowerCase();
    if (ex.has(email) || IGNORE_LOCAL.test(email)) continue;
    const before = text.slice(Math.max(0, m.index - 120), m.index);
    let score = CONTACT_CUE.test(before) ? 2 : 1;
    // Name directly before the address: "Jane Doe (jane@x.com)", "Jane Doe <jane@...>", "Jane Doe at jane@", "Jane Doe: jane@"
    const nm = before.match(/([A-Z][a-zA-Z'’-]+(?:\s+(?:van|von|de|da|del|di|le|la|[A-Z][a-zA-Z'’-]+)){0,3})\s*(?:\(|<|\[|,|-|–|:|\bat\b|\bon\b|\bvia\b|\bemail\b|\be-mail\b)?\s*(?:mailto:)?\s*$/);
    let name = nm ? nm[1].trim() : '';
    if (/^(Please|Contact|Email|Mail|Reach|Or|And|Dear|Hello|Hi|For|Thank|Thanks|Regards|Urgent|Matters|My|The|Our|In|At|On|To|If|You|Your|I)$/i.test(name.split(/\s+/)[0])) {
      name = name.split(/\s+/).slice(1).join(' ');
      if (/^(Please|Contact|Email|Mail|Reach|Or|And|At|To|Colleague|My)$/i.test(name.split(/\s+/)[0] || '')) name = name.split(/\s+/).slice(1).join(' ');
    }
    if (name && !/^[A-Z]/.test(name)) name = '';
    if (name) score += 1;
    const prev = out.get(email);
    if (!prev || prev.score < score) out.set(email, { email, name: name || (prev?.name ?? ''), score });
  }
  return [...out.values()].sort((a, b) => b.score - a.score);
}
