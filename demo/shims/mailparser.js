// mailparser's simpleParser, implemented with postal-mime (runs in the browser).
import PostalMime from 'postal-mime';

const dec = new TextDecoder();
export async function simpleParser(source) {
  const raw = typeof source === 'string' ? source : dec.decode(source);
  const e = await PostalMime.parse(raw);
  const headers = new Map();
  for (const h of e.headers || []) if (!headers.has(h.key)) headers.set(h.key, h.value);
  const addrs = (list) => ({ value: (list || []).map((a) => ({ address: a.address || '', name: a.name || '' })), text: (list || []).map((a) => a.address).join(', ') });
  return {
    headers,
    subject: e.subject || '',
    from: addrs(e.from ? [e.from] : []),
    to: addrs(e.to),
    text: e.text || '',
    html: e.html || '',
    date: e.date ? new Date(e.date) : new Date(),
    messageId: e.messageId,
    inReplyTo: e.inReplyTo,
    references: e.references,
    attachments: (e.attachments || []).map((a) => ({
      contentType: a.mimeType,
      filename: a.filename,
      content: { toString: () => (typeof a.content === 'string' ? a.content : dec.decode(a.content)) },
    })),
  };
}
export default { simpleParser };
