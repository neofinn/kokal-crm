import { get, run, tx, logEvent } from '../db.js';
import {
  extractEmails, isEmail, emailDomain, domainFromUrl, FREE_DOMAINS, companyNameKey,
  companyNameFromDomain, splitName, titleCase,
} from '../util.js';
import { guessTimeZone } from '../timezones.js';
import { findCity, countryCode, countryName } from '../places.js';

const CONTACT_COLS = ['first_name', 'last_name', 'full_name', 'title', 'department', 'seniority', 'phone', 'mobile',
  'linkedin', 'twitter', 'website', 'city', 'state', 'country', 'location', 'notes'];
const COMPANY_COLS = ['website', 'industry', 'size', 'location', 'linkedin', 'phone', 'description'];

/** Turn one raw row + mapping into { contact, company, extra, emails }. */
export function mapRow(row, mapping) {
  const contact = {};
  const company = {};
  const extra = {};
  let emailCells = [];
  for (const [header, field] of Object.entries(mapping)) {
    const v = String(row[header] ?? '').trim();
    if (!v || !field || field === 'ignore') continue;
    const [scope, key] = [field.slice(0, field.indexOf('.')), field.slice(field.indexOf('.') + 1)];
    if (field === 'contact.email') emailCells.push(v);
    else if (scope === 'contact') contact[key] = v;
    else if (scope === 'company') company[key] = v;
    else extra[key] = v;
  }
  // Primary email = first valid address in the email column; any other addresses anywhere
  // in the row (e.g. "Email 2", "Personal Email") are kept as alternates.
  let emails = emailCells.flatMap(extractEmails);
  const otherEmails = Object.values(extra).flatMap(extractEmails).filter((e) => !emails.includes(e));
  if (!emails.length) emails = otherEmails.splice(0, 1);
  if (otherEmails.length || emails.length > 1) extra.other_emails = [...emails.slice(1), ...otherEmails].join(', ');

  // Names
  if (contact.full_name && (!contact.first_name || !contact.last_name)) {
    const { first, last } = splitName(contact.full_name);
    contact.first_name ||= first;
    contact.last_name ||= last;
  }
  contact.first_name = titleCase(contact.first_name);
  contact.last_name = titleCase(contact.last_name);
  if (!contact.full_name && (contact.first_name || contact.last_name)) {
    contact.full_name = [contact.first_name, contact.last_name].filter(Boolean).join(' ');
  }
  if (contact.linkedin && !/^https?:/i.test(contact.linkedin) && /linkedin\./i.test(contact.linkedin)) {
    contact.linkedin = `https://${contact.linkedin.replace(/^\/+/, '')}`;
  }
  // Places: "Houston, TX, United States" in one column fills in city, state and country; a company's
  // address in separate columns (City, State, Country) becomes its location.
  if (contact.location && !contact.city) Object.assign(contact, splitPlace(contact.location, contact));
  const parts = [company.street, company.city, [company.state, company.postcode].filter(Boolean).join(' '), company.country].filter(Boolean);
  if (!company.location && parts.length) company.location = parts.join(', ');
  for (const k of ['street', 'city', 'state', 'postcode', 'country']) delete company[k];
  return { contact, company, extra, email: emails[0] || null };
}

/**
 * City, state and country from one place string, when it names a real city:
 * "Houston, TX, United States" → { city: 'Houston', state: 'Texas', country: 'United States' }.
 * "United States" alone fills in only the country. Values already there are kept.
 */
export function splitPlace(location, have = {}) {
  const bits = String(location).split(/[,;|]/).map((x) => x.trim()).filter(Boolean);
  if (!bits.length) return {};
  const cc = countryCode(bits.at(-1)) || countryCode(have.country);
  const out = {};
  if (!have.country && cc) out.country = countryName(cc);
  const city = bits.length > 1 ? findCity(cc && countryCode(bits.at(-1)) ? bits.slice(0, -1) : bits, cc) : null;
  if (city) {
    out.city = city.name;
    if (!have.state && city.region) out.state = city.region;
    if (!have.country && !out.country) out.country = city.country;
  }
  return out;
}

function resolveCompany(company, email) {
  const domainFromSite = domainFromUrl(company.website);
  const ed = emailDomain(email);
  const domain = domainFromSite || (ed && !FREE_DOMAINS.has(ed) ? ed : null);
  const key = companyNameKey(company.name);
  if (!domain && !key) return { id: null, created: false };

  let existing = domain ? get('SELECT * FROM companies WHERE domain = ?', domain) : null;
  if (!existing && key) {
    existing = get('SELECT * FROM companies WHERE name_key = ? AND (domain IS NULL OR domain = ? OR ? IS NULL) ORDER BY id LIMIT 1', key, domain, domain);
  }
  if (existing) {
    const updates = {};
    for (const c of COMPANY_COLS) if (!existing[c] && company[c]) updates[c] = company[c];
    if (!existing.domain && domain) updates.domain = domain;
    // Replace a name we guessed from the domain with the real one from the sheet.
    if (company.name && existing.name === companyNameFromDomain(existing.domain)) {
      updates.name = company.name;
      updates.name_key = key;
    }
    const keys = Object.keys(updates);
    if (keys.length) {
      run(`UPDATE companies SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = datetime('now') WHERE id = ?`,
        ...keys.map((k) => updates[k]), existing.id);
    }
    return { id: existing.id, created: false };
  }
  const name = company.name || companyNameFromDomain(domain);
  const r = run(`INSERT INTO companies (name, name_key, domain, ${COMPANY_COLS.join(', ')}) VALUES (?, ?, ?, ${COMPANY_COLS.map(() => '?').join(', ')})`,
    name, companyNameKey(name), domain, ...COMPANY_COLS.map((c) => company[c] || null));
  return { id: Number(r.lastInsertRowid), created: true };
}

/**
 * Upsert a single contact. Existing contacts are only *enriched*: empty fields get filled,
 * nothing that is already known gets overwritten (unless overwrite=true).
 */
export function upsertContact({ contact, company = {}, extra = {}, email }, { source = null, overwrite = false, referredBy = null } = {}) {
  email = String(email || '').trim().toLowerCase();
  if (!isEmail(email)) return { error: 'missing or invalid email' };
  return tx(() => {
    const comp = resolveCompany(company, email);
    // Sending hours follow the company's own time zone: work it out from the office location now.
    if (comp.id) {
      const co = get('SELECT timezone, location, website, domain FROM companies WHERE id = ?', comp.id);
      if (!co.timezone) {
        const g = guessTimeZone({ city: contact.city, state: contact.state, country: contact.country, location: co.location || contact.location, website: co.website || co.domain });
        if (g) run('UPDATE companies SET timezone = ?, timezone_from = ? WHERE id = ?', g.tz, g.from, comp.id);
      }
    }
    const existing = get('SELECT * FROM contacts WHERE email = ?', email);
    if (existing) {
      const updates = {};
      for (const c of CONTACT_COLS) {
        if (contact[c] && (overwrite || !existing[c])) updates[c] = contact[c];
      }
      if (!existing.company_id && comp.id) updates.company_id = comp.id;
      const oldExtra = JSON.parse(existing.extra || '{}');
      const merged = overwrite ? { ...oldExtra, ...extra } : { ...extra, ...oldExtra };
      if (JSON.stringify(merged) !== existing.extra) updates.extra = JSON.stringify(merged);
      const keys = Object.keys(updates);
      if (keys.length) {
        run(`UPDATE contacts SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = datetime('now') WHERE id = ?`,
          ...keys.map((k) => updates[k]), existing.id);
      }
      return { id: existing.id, created: false, updated: keys.length > 0, companyCreated: comp.created, companyId: comp.id ?? existing.company_id };
    }
    const r = run(`INSERT INTO contacts (email, company_id, ${CONTACT_COLS.join(', ')}, extra, source, referred_by_contact_id)
      VALUES (?, ?, ${CONTACT_COLS.map(() => '?').join(', ')}, ?, ?, ?)`,
    email, comp.id, ...CONTACT_COLS.map((c) => contact[c] || null), JSON.stringify(extra), source, referredBy);
    const id = Number(r.lastInsertRowid);
    logEvent('contact_created', { contactId: id, detail: source });
    return { id, created: true, updated: false, companyCreated: comp.created, companyId: comp.id };
  });
}

/** Import parsed spreadsheet rows into a new list. */
export function importRows(rows, mapping, { listName, sourceFile = null, overwrite = false } = {}) {
  return tx(() => {
    const list = run('INSERT INTO lists (name, source_file) VALUES (?, ?)', listName || sourceFile || `Import ${new Date().toISOString().slice(0, 16)}`, sourceFile);
    const listId = Number(list.lastInsertRowid);
    const result = { list_id: listId, total: rows.length, created: 0, updated: 0, unchanged: 0, companies_created: 0, skipped: [], new_contact_ids: [], contact_ids: [] };
    const seen = new Set();
    rows.forEach((row, i) => {
      const mapped = mapRow(row, mapping);
      if (!mapped.email) {
        result.skipped.push({ row: i + 2, reason: 'no valid email', name: mapped.contact.full_name || mapped.company.name || '' });
        return;
      }
      const r = upsertContact(mapped, { source: sourceFile ? `import:${sourceFile}` : 'import', overwrite });
      if (r.error) { result.skipped.push({ row: i + 2, reason: r.error }); return; }
      if (seen.has(r.id)) { result.skipped.push({ row: i + 2, reason: `duplicate of ${mapped.email} in this file (data merged)` }); return; }
      seen.add(r.id);
      if (r.created) { result.created++; result.new_contact_ids.push(r.id); } else if (r.updated) result.updated++; else result.unchanged++;
      if (r.companyCreated) result.companies_created++;
      run('INSERT OR IGNORE INTO list_contacts (list_id, contact_id) VALUES (?, ?)', listId, r.id);
    });
    result.contact_ids = [...seen];
    return result;
  });
}

/**
 * What importing these rows would do, without saving anything: new and existing contacts, companies,
 * rows skipped for no email, repeats in the file, and addresses that will never be emailed (suppressed).
 */
export function summarizeImport(rows, mapping) {
  const out = { rows: rows.length, new: 0, existing: 0, companies: 0, no_email: 0, repeats: 0, suppressed: 0, with_timezone: 0 };
  const emails = new Set();
  const companies = new Set();
  for (const row of rows) {
    const m = mapRow(row, mapping);
    const email = String(m.email || '').trim().toLowerCase();
    if (!isEmail(email)) { out.no_email++; continue; }
    if (emails.has(email)) { out.repeats++; continue; }
    emails.add(email);
    const ed = emailDomain(email);
    const key = domainFromUrl(m.company.website) || (ed && !FREE_DOMAINS.has(ed) ? ed : null) || companyNameKey(m.company.name);
    if (key) companies.add(key);
    const c = m.contact;
    if (guessTimeZone({ city: c.city, state: c.state, country: c.country, location: m.company.location || c.location, website: m.company.website, email })) out.with_timezone++;
  }
  const list = [...emails];
  for (let i = 0; i < list.length; i += 500) {
    const part = list.slice(i, i + 500);
    const q = part.map(() => '?').join(',');
    out.existing += get(`SELECT COUNT(*) n FROM contacts WHERE email IN (${q})`, ...part).n;
    out.suppressed += get(`SELECT COUNT(*) n FROM suppressions WHERE email IN (${q})`, ...part).n;
  }
  out.new = emails.size - out.existing;
  out.companies = companies.size;
  return out;
}
