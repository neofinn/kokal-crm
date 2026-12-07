// Browser bundle for the Kokal test bench: the server's real classifier, pacing and
// domain-planning code, plus a browser MIME parser shaped like mailparser's output.
import PostalMime from 'postal-mime';
import { classify, findReturnDate, stripQuoted } from '../src/mail/classify.js';
import * as pacing from '../src/mail/pacing.js';
import * as plan from '../src/domains/plan.js';

const dec = new TextDecoder();

/** Parse a raw .eml (string) into the shape classify() expects (mailparser ParsedMail). */
export async function parseEmail(raw) {
  // A pasted body with no headers: treat as plain text.
  if (!/^[\w-]+:\s/m.test(raw.split(/\r?\n\r?\n/)[0] || '')) raw = `Subject: (pasted text)\n\n${raw}`;
  const e = await PostalMime.parse(raw);
  const headers = new Map();
  for (const h of e.headers || []) if (!headers.has(h.key)) headers.set(h.key, h.value);
  return {
    headers,
    subject: e.subject || '',
    from: { value: e.from ? [{ address: e.from.address || '', name: e.from.name || '' }] : [] },
    text: e.text || '',
    html: e.html || '',
    date: e.date ? new Date(e.date) : new Date(),
    messageId: e.messageId,
    inReplyTo: e.inReplyTo,
    references: e.references,
    attachments: (e.attachments || []).map((a) => ({
      contentType: a.mimeType,
      content: { toString: () => (typeof a.content === 'string' ? a.content : dec.decode(a.content)) },
    })),
  };
}

export async function classifyRaw(raw, opts) {
  const mail = await parseEmail(raw);
  return { mail, result: classify(mail, opts) };
}

export { classify, findReturnDate, stripQuoted, pacing, plan };
