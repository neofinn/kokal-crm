// Prospect scout: finds a person's work email from their name and their company's domain. It tries the
// usual patterns (first.last@, flast@, first@ ...) with the company's mail server, the way the verifier
// does (src/verify.js), and keeps the one the server confirms. At a "catch-all" company the server accepts
// every address, so the scout can only guess: it uses the pattern of colleagues we already know, or first.last.
// Found people are saved as contacts with the same fields as a spreadsheet import (title, seniority, company...).
import dns from 'node:dns/promises';
import { all, get, run, getSettings, logEvent } from './db.js';
import { connectionRoom, myTurn, takeTurn } from './mail/direct.js';
import { askServer, saveResult, serverChecksNow } from './verify.js';
import { mapRow, upsertContact } from './import/importer.js';
import { detectMapping } from './import/columns.js';
import { FREE_DOMAINS } from './util.js';

const PER_ROUND = 5;   // addresses asked in one conversation with a mail server (plus the catch-all test)

/** Lowercase a–z only: "José-Luis" → "joseluis", "O'Brien" → "obrien". */
export const fold = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z]/g, '');

const PATTERNS = {
  'first.last': (f, l) => `${f}.${l}`, firstlast: (f, l) => `${f}${l}`, flast: (f, l) => `${f[0]}${l}`, first: (f) => f,
  first_last: (f, l) => `${f}_${l}`, 'f.last': (f, l) => `${f[0]}.${l}`, firstl: (f, l) => `${f}${l[0]}`, 'last.first': (f, l) => `${l}.${f}`,
  lastf: (f, l) => `${l}${f[0]}`, 'first-last': (f, l) => `${f}-${l}`, last: (f, l) => l, lastfirst: (f, l) => `${l}${f}`,
};

/** The pattern an existing address follows for this person, or null. */
export function patternOf(email, first, last) {
  const f = fold(first); const l = fold(last);
  const local = String(email).split('@')[0].toLowerCase();
  if (!f || !l) return null;
  return Object.keys(PATTERNS).find((p) => PATTERNS[p](f, l) === local) || null;
}

/** The pattern this company's known addresses follow (confirmed or delivered to), or null. */
export function companyPattern(domain) {
  const rows = all(`SELECT c.email, c.first_name, c.last_name FROM contacts c WHERE c.email LIKE ? AND c.first_name IS NOT NULL AND c.last_name IS NOT NULL
    AND (c.email_status = 'valid' OR EXISTS (SELECT 1 FROM messages m WHERE m.contact_id = c.id AND m.sent_at IS NOT NULL AND m.label NOT IN ('bounced','blocked')))
    LIMIT 50`, `%@${domain}`);
  const count = {};
  for (const r of rows) { const p = patternOf(r.email, r.first_name, r.last_name); if (p) count[p] = (count[p] || 0) + 1; }
  return Object.entries(count).sort((a, b) => b[1] - a[1])[0]?.[0] || null;
}

/** Candidate addresses, most likely first. */
export function candidates(first, last, domain, known = null) {
  const f = fold(first); const l = fold(last);
  if (!f) return [];
  const order = [known, ...Object.keys(PATTERNS)].filter(Boolean);
  const out = [];
  for (const p of order) {
    if (!l && p !== 'first') continue;
    const local = PATTERNS[p](f, l);
    const e = `${local}@${domain}`;
    if (local && !out.includes(e)) out.push(e);
  }
  return out;
}

/** "https://www.acme.com/about" → "acme.com"; an email → its domain. */
export function cleanDomain(v) {
  let s = String(v || '').trim().toLowerCase();
  if (!s) return '';
  if (s.includes('@')) s = s.split('@').pop();
  s = s.replace(/^[a-z]+:\/\//, '').replace(/^www\./, '').split(/[/?#:]/)[0];
  return /^[a-z0-9.-]+\.[a-z]{2,}$/.test(s) ? s : '';
}

/** A company's domain from its name: acme-steel.com, acmesteel.com ... the first one with a mail server. */
export async function guessDomain(company) {
  const words = String(company || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/\b(inc|llc|ltd|limited|corp|corporation|co|company|gmbh|plc|pvt|private|group|the)\b\.?/g, ' ').match(/[a-z0-9]+/g) || [];
  if (!words.length) return '';
  const bases = [...new Set([words.join(''), words.join('-'), words[0]])].filter((b) => b.length >= 3);
  for (const b of bases) {
    for (const tld of ['com', 'net', 'co', 'io', 'us']) {
      try { if ((await dns.resolveMx(`${b}.${tld}`)).length) return `${b}.${tld}`; } catch { /* next */ }
    }
  }
  return '';
}

/**
 * Queue people to find. rows: objects with any of the import columns (First Name, Last Name, Company, Website,
 * Title, Seniority, Department, Industry, Employees, City, Country, LinkedIn, Phone ...). Returns { added, skipped, list_id }.
 */
export function addScoutJobs(rows, { listName = null } = {}) {
  const headers = [...new Set(rows.flatMap((r) => Object.keys(r)))];
  const mapping = detectMapping(headers);
  let listId = null;
  if (listName) listId = Number(run('INSERT INTO lists (name, source_file) VALUES (?, ?)', listName, 'Prospect scout').lastInsertRowid);
  let added = 0;
  let skipped = 0;
  for (const row of rows) {
    const m = mapRow(row, mapping);
    let { first_name: first, last_name: last, full_name: full } = m.contact;
    if ((!first || !last) && full) { const parts = String(full).trim().split(/\s+/); first ||= parts[0]; last ||= parts.length > 1 ? parts[parts.length - 1] : ''; }
    const domain = cleanDomain(m.company.website) || cleanDomain(m.email) || cleanDomain(row.domain || row.Domain);
    if (!fold(first) || (!domain && !m.company.name)) { skipped++; continue; }
    if (FREE_DOMAINS.has(domain)) { skipped++; continue; }
    run('INSERT INTO scout_jobs (first_name, last_name, domain, input, list_id) VALUES (?, ?, ?, ?, ?)',
      first, last || '', domain || null, JSON.stringify(row), listId);
    added++;
  }
  return { added, skipped, list_id: listId };
}

function finish(job, status, email, detail) {
  let contactId = null;
  if (email) {
    const row = JSON.parse(job.input || '{}');
    const mapped = mapRow({ ...row, __email: email }, { ...detectMapping(Object.keys(row)), __email: 'contact.email' });
    mapped.email = email;
    mapped.contact.first_name ||= job.first_name;
    mapped.contact.last_name ||= job.last_name;
    if (!mapped.company.website) mapped.company.website = job.domain;
    const r = upsertContact(mapped, { source: 'scout' });
    if (r.id) {
      contactId = r.id;
      run('UPDATE contacts SET email_status = ? WHERE id = ?', status === 'found' ? 'valid' : 'catch_all', r.id);
      if (job.list_id) run('INSERT OR IGNORE INTO list_contacts (list_id, contact_id) VALUES (?, ?)', job.list_id, r.id);
    }
  }
  run("UPDATE scout_jobs SET status = ?, email = ?, detail = ?, contact_id = ?, done_at = datetime('now') WHERE id = ?", status, email || null, detail, contactId, job.id);
  logEvent('scout', { contactId, detail: `${job.first_name} ${job.last_name} @ ${job.domain}: ${status}` });
}

/** One step of the scout (after the verifier, when there's a port 25 turn to spare). Returns true if it did something. */
export async function scoutRound() {
  const job = get("SELECT * FROM scout_jobs WHERE status = 'queued' AND next_try_at <= datetime('now') ORDER BY id LIMIT 1");
  if (!job) return false;
  if (!job.domain) {
    const row = JSON.parse(job.input || '{}');
    const company = mapRow(row, detectMapping(Object.keys(row))).company.name;
    const d = await guessDomain(company);
    if (!d) { finish(job, 'not_found', null, `No website for ${company || 'the company'}: add the company's website and try again`); return true; }
    run('UPDATE scout_jobs SET domain = ? WHERE id = ?', d, job.id);
    job.domain = d;
  }
  const known = companyPattern(job.domain);
  const list = candidates(job.first_name, job.last_name, job.domain, known);
  const tried = JSON.parse(job.tried || '[]');
  const next = list.filter((e) => !tried.includes(e)).slice(0, PER_ROUND);
  const catchAllRow = get('SELECT catch_all FROM domain_checks WHERE domain = ?', job.domain);
  if (catchAllRow?.catch_all === 1) {
    finish(job, 'guessed', list[0], `${job.domain} accepts every address, so it can't be confirmed. ${known ? `Colleagues use ${known}@` : 'Most companies use first.last@'}: best guess.`);
    return true;
  }
  if (!next.length) { finish(job, 'not_found', null, `${job.domain}'s mail server didn't confirm any of ${tried.length} usual addresses`); return true; }
  if (!serverChecksNow().ok || !connectionRoom(0) || !myTurn('verify')) return false;
  takeTurn('verify', getSettings().send_gap_sec);
  let res;
  try { res = await askServer(job.domain, next); } catch (e) {
    if (e.rejectedRecipient) { finish(job, 'not_found', null, `${job.domain} has no mail server`); return true; }
    const tries = job.tries + 1;
    if (tries >= 3) finish(job, 'failed', null, `Couldn't reach ${job.domain}'s mail server`);
    else run("UPDATE scout_jobs SET tries = ?, next_try_at = datetime('now', ?) WHERE id = ?", tries, `+${tries * 30} minutes`, job.id);
    return true;
  }
  if (res.catchAll) {
    finish(job, 'guessed', list[0], `${job.domain} accepts every address, so it can't be confirmed. ${known ? `Colleagues use ${known}@` : 'Most companies use first.last@'}: best guess.`);
    return true;
  }
  for (const e of next) {
    const a = res.answers.get(e);
    if (a?.status === 'valid') { saveResult(e, { status: 'valid', reason: 'accepted', mx: res.mx }); finish(job, 'found', e, `Confirmed by ${job.domain}'s mail server`); return true; }
  }
  const answered = next.filter((e) => res.answers.get(e)?.status === 'invalid');
  if (answered.length < next.length) {
    // The server stopped answering or asked to try later: those addresses are asked again next time.
    const tries = job.tries + 1;
    if (tries >= 4) { finish(job, 'failed', null, `${job.domain}'s mail server stopped answering`); return true; }
    run("UPDATE scout_jobs SET tried = ?, tries = ?, next_try_at = datetime('now', '+10 minutes') WHERE id = ?", JSON.stringify([...tried, ...answered]), tries, job.id);
    return true;
  }
  run('UPDATE scout_jobs SET tried = ? WHERE id = ?', JSON.stringify([...tried, ...next]), job.id);
  return true;
}

export function scoutView({ limit = 200 } = {}) {
  const counts = Object.fromEntries(all('SELECT status, COUNT(*) n FROM scout_jobs GROUP BY status').map((r) => [r.status, r.n]));
  const jobs = all(`SELECT j.id, j.first_name, j.last_name, j.domain, j.status, j.email, j.detail, j.contact_id, j.created_at, j.done_at, j.input, l.name list_name
    FROM scout_jobs j LEFT JOIN lists l ON l.id = j.list_id ORDER BY j.id DESC LIMIT ?`, limit)
    .map((j) => { const i = JSON.parse(j.input || '{}'); const m = mapRow(i, detectMapping(Object.keys(i))); return { ...j, input: undefined, title: m.contact.title || '', company: m.company.name || '' }; });
  return { counts, jobs };
}
