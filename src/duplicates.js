// Duplicate contacts: the same person saved more than once under different addresses (emails are unique, so
// an exact repeat can't be saved). Groups people with the same name at the same company, the same mailbox
// written differently (dots or +tags in Gmail), or the same LinkedIn profile or phone number. A group can be
// merged into one contact (emails, lists, history and replies move to the one kept) or marked "Not duplicates".
import { all, get, run, tx, logEvent } from './db.js';
import { FREE_DOMAINS } from './util.js';

export const WHY = {
  name_company: 'Same name at the same company',
  mailbox: 'The same mailbox written differently',
  linkedin: 'Same LinkedIn profile',
  phone: 'Same phone number',
};

const plain = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z]/g, '');
const domainOf = (e) => String(e || '').split('@')[1]?.toLowerCase() || '';

/** One key for every way of writing the same mailbox: no +tag, and for Gmail no dots. */
export function mailboxKey(email) {
  const [local = '', dom = ''] = String(email || '').toLowerCase().trim().split('@');
  const domain = dom === 'googlemail.com' ? 'gmail.com' : dom;
  let l = local.split('+')[0];
  if (domain === 'gmail.com') l = l.replace(/\./g, '');
  return l && domain ? `${l}@${domain}` : '';
}
/** A person's name as one key: first and last name both needed, so "John" alone never matches. */
export function nameKey(c) {
  let first = plain(c.first_name), last = plain(c.last_name);
  if ((!first || !last) && c.full_name) {
    const parts = String(c.full_name).trim().split(/\s+/);
    if (parts.length >= 2) { first = plain(parts[0]); last = plain(parts[parts.length - 1]); }
  }
  return first.length > 1 && last.length > 1 ? `${first} ${last}` : '';
}
export function linkedinKey(url) {
  const m = String(url || '').toLowerCase().match(/linkedin\.com\/in\/([^/?#\s]+)/);
  return m ? decodeURIComponent(m[1]).replace(/\/$/, '') : '';
}
export function phoneKey(p) {
  const d = String(p || '').replace(/\D/g, '');
  return d.length >= 8 ? d.slice(-10) : '';
}

const pairKey = (a, b) => (a < b ? `${a}:${b}` : `${b}:${a}`);

/** Groups of possible duplicates: [{ ids, why: [reason keys], contacts: [...] }], biggest first. */
export function findDuplicates({ limit = 500 } = {}) {
  const contacts = all(`SELECT c.id, c.email, c.first_name, c.last_name, c.full_name, c.title, c.phone, c.mobile, c.linkedin,
      c.company_id, c.status, c.email_status, c.last_contacted_at, c.created_at, co.name company,
      (SELECT COUNT(*) FROM messages m WHERE m.contact_id = c.id AND m.status = 'sent') sent,
      (SELECT COUNT(*) FROM messages m WHERE m.contact_id = c.id AND m.replied_at IS NOT NULL) replied
    FROM contacts c LEFT JOIN companies co ON co.id = c.company_id`);
  const ignored = new Set(all('SELECT a, b FROM duplicate_ignores').map((r) => pairKey(r.a, r.b)));
  const parent = new Map(contacts.map((c) => [c.id, c.id]));
  const find = (x) => { while (parent.get(x) !== x) { parent.set(x, parent.get(parent.get(x))); x = parent.get(x); } return x; };
  const why = new Map();   // pairKey -> Set of reasons
  const buckets = new Map();
  const add = (reason, key, c) => {
    if (!key) return;
    const k = `${reason}|${key}`;
    if (!buckets.has(k)) buckets.set(k, []);
    buckets.get(k).push(c.id);
  };
  for (const c of contacts) {
    const dom = domainOf(c.email);
    const where = c.company_id ? `co${c.company_id}` : dom && !FREE_DOMAINS.has(dom) ? `d${dom}` : '';
    const nk = nameKey(c);
    if (where && nk) add('name_company', `${nk}|${where}`, c);
    add('mailbox', mailboxKey(c.email), c);
    add('linkedin', linkedinKey(c.linkedin), c);
    for (const p of new Set([phoneKey(c.phone), phoneKey(c.mobile)])) add('phone', p, c);
  }
  // A phone number on many contacts is a company switchboard, not one person.
  for (const [k, ids] of buckets) {
    if (ids.length < 2 || (k.startsWith('phone|') && ids.length > 3)) continue;
    const reason = k.split('|')[0];
    for (let i = 1; i < ids.length; i++) {
      const pk = pairKey(ids[0], ids[i]);
      if (ignored.has(pk)) continue;
      parent.set(find(ids[i]), find(ids[0]));
      if (!why.has(pk)) why.set(pk, new Set());
      why.get(pk).add(reason);
    }
  }
  const byId = new Map(contacts.map((c) => [c.id, c]));
  const groups = new Map();
  for (const c of contacts) {
    const r = find(c.id);
    if (!groups.has(r)) groups.set(r, []);
    groups.get(r).push(c.id);
  }
  const out = [];
  for (const ids of groups.values()) {
    if (ids.length < 2) continue;
    const reasons = new Set();
    for (const [pk, set] of why) { const [a, b] = pk.split(':').map(Number); if (ids.includes(a) && ids.includes(b)) set.forEach((x) => reasons.add(x)); }
    // The one to keep by default: replied, then most emails sent, then the oldest.
    const list = ids.map((id) => byId.get(id)).sort((a, b) => b.replied - a.replied || b.sent - a.sent || a.id - b.id);
    out.push({ ids: list.map((c) => c.id), keep: list[0].id, why: [...reasons], contacts: list });
  }
  out.sort((a, b) => b.ids.length - a.ids.length || a.keep - b.keep);
  return { total: out.length, groups: out.slice(0, limit) };
}

const FIELDS = ['first_name', 'last_name', 'full_name', 'title', 'department', 'seniority', 'phone', 'mobile', 'linkedin', 'twitter',
  'website', 'city', 'state', 'country', 'location', 'notes', 'company_id', 'source', 'returns_at', 'email_status'];
const STATUS_RANK = ['new', 'queued', 'contacted', 'opened', 'clicked', 'opened_no_reply', 'ignored', 'auto_reply', 'replied',
  'interested', 'not_interested', 'meeting_booked', 'customer'];
const STOP = ['left_company', 'bounced', 'blocked', 'unsubscribed', 'do_not_contact'];

/**
 * Merge contacts into the one kept: empty fields are filled from the others, their emails are kept as other
 * addresses, and their lists, emails, replies and history move over. Returns the kept contact's id.
 */
export function mergeContacts(keepId, otherIds) {
  const keep = get('SELECT * FROM contacts WHERE id = ?', keepId);
  if (!keep) throw Object.assign(new Error('The contact to keep was not found'), { status: 404 });
  const others = [...new Set(otherIds.map(Number))].filter((id) => id !== keepId).map((id) => get('SELECT * FROM contacts WHERE id = ?', id)).filter(Boolean);
  if (!others.length) throw Object.assign(new Error('Pick at least one other contact to merge'), { status: 400 });
  tx(() => {
    const updates = {};
    const extra = JSON.parse(keep.extra || '{}');
    const emails = new Set(Array.isArray(extra.other_emails) ? extra.other_emails : []);
    let status = keep.status;
    for (const o of others) {
      for (const f of FIELDS) if ((keep[f] == null || keep[f] === '') && updates[f] == null && o[f] != null && o[f] !== '') updates[f] = o[f];
      const oe = JSON.parse(o.extra || '{}');
      for (const [k, v] of Object.entries(oe)) if (!(k in extra) && k !== 'other_emails') extra[k] = v;
      emails.add(o.email);
      (oe.other_emails || []).forEach((e) => emails.add(e));
      // A stop (unsubscribed, bounced ...) on any of them wins; otherwise the furthest along.
      if (STOP.includes(o.status) && !STOP.includes(status)) status = o.status;
      else if (!STOP.includes(status) && STATUS_RANK.indexOf(o.status) > STATUS_RANK.indexOf(status)) status = o.status;
      if (o.last_contacted_at && (!keep.last_contacted_at || o.last_contacted_at > keep.last_contacted_at)) updates.last_contacted_at = o.last_contacted_at;
      run('INSERT OR IGNORE INTO list_contacts (list_id, contact_id) SELECT list_id, ? FROM list_contacts WHERE contact_id = ?', keepId, o.id);
      for (const t of ['messages', 'events', 'inbound', 'manual_replies', 'scout_jobs']) run(`UPDATE ${t} SET contact_id = ? WHERE contact_id = ?`, keepId, o.id);
      run('UPDATE contacts SET referred_by_contact_id = ? WHERE referred_by_contact_id = ?', keepId, o.id);
    }
    emails.delete(keep.email);
    extra.other_emails = [...emails];
    updates.extra = JSON.stringify(extra);
    updates.status = status;
    const keys = Object.keys(updates);
    run(`UPDATE contacts SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = datetime('now') WHERE id = ?`, ...keys.map((k) => updates[k]), keepId);
    for (const o of others) run('DELETE FROM contacts WHERE id = ?', o.id);
    run('DELETE FROM duplicate_ignores WHERE a IN (' + others.map(() => '?').join(',') + ') OR b IN (' + others.map(() => '?').join(',') + ')', ...others.map((o) => o.id), ...others.map((o) => o.id));
    // Queued emails to two of them in the same campaign would reach one person twice: keep the first.
    run(`UPDATE messages SET status = 'cancelled', label = 'cancelled', error = 'Duplicate contact merged'
      WHERE contact_id = ? AND status = 'queued' AND id NOT IN (SELECT MIN(id) FROM messages WHERE contact_id = ? AND status = 'queued' GROUP BY campaign_id, step)`, keepId, keepId);
    logEvent('contacts_merged', { contactId: keepId, detail: `merged ${others.map((o) => o.email).join(', ')}` });
  });
  return keepId;
}

/** "Not duplicates": these contacts are never grouped together again. */
export function ignoreDuplicates(ids) {
  const list = [...new Set(ids.map(Number))].filter(Boolean);
  for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
    const [a, b] = list[i] < list[j] ? [list[i], list[j]] : [list[j], list[i]];
    run('INSERT OR IGNORE INTO duplicate_ignores (a, b) VALUES (?, ?)', a, b);
  }
  return list.length;
}
