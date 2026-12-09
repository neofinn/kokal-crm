// The link to Kokal TMS. When a company becomes an active account here, the TMS gets it as a customer profile,
// with its contacts and account manager. Later changes update it; a churned company becomes inactive there.
// Each change waits in tms_outbox until the TMS accepts it, so nothing is lost while the TMS is down.
// Requests are signed with a secret made in the TMS (Settings → Kokal CRM link):
//   X-Kokal-Timestamp: <unix seconds>, X-Kokal-Signature: sha256=<hex HMAC-SHA256 of "<timestamp>.<body>">
import crypto from 'node:crypto';
import { all, get, run, getSettings, setSettings } from './db.js';
import { encrypt, decrypt } from './crypto.js';

const err = (message, status = 400) => Object.assign(new Error(message), { status });
const MAX_TRIES = 20;

export function tmsLink() {
  const s = getSettings();
  return {
    url: s.tms_url, connected: !!(s.tms_url && s.tms_secret),
    waiting: get("SELECT COUNT(*) n FROM tms_outbox WHERE sent_at IS NULL AND tries < ?", MAX_TRIES).n,
    failed: get("SELECT COUNT(*) n FROM tms_outbox WHERE sent_at IS NULL AND tries >= ?", MAX_TRIES).n,
    last_error: get('SELECT error FROM tms_outbox WHERE sent_at IS NULL AND error IS NOT NULL ORDER BY id DESC LIMIT 1')?.error || null,
    last_sent: get('SELECT MAX(sent_at) t FROM tms_outbox').t,
  };
}

/** Save the TMS address and secret. An empty secret keeps the stored one. */
export function setTmsLink({ url, secret }) {
  const u = String(url ?? '').trim().replace(/\/+$/, '');
  if (u && !/^https?:\/\/[^\s/]+/.test(u)) throw err('Give the TMS address, like https://tms.yourcompany.com');
  const out = { tms_url: u };
  if (secret && String(secret).trim()) {
    if (!/^ktms_[A-Za-z0-9_-]{20,}$/.test(String(secret).trim())) throw err('That is not a TMS link secret. Copy it from the TMS: Settings → Kokal CRM link.');
    out.tms_secret = encrypt(String(secret).trim());
  }
  if (!u) out.tms_secret = '';
  setSettings(out);
  return tmsLink();
}

/** What the TMS needs to know about a company. */
export function companyPayload(companyId) {
  const co = get('SELECT * FROM companies WHERE id = ?', companyId);
  if (!co) return null;
  const am = co.account_manager_id ? get('SELECT name, email FROM team_members WHERE id = ?', co.account_manager_id) : null;
  const contacts = all(`SELECT email, full_name name, first_name, last_name, title, phone, mobile FROM contacts
    WHERE company_id = ? AND status NOT IN ('bounced','left_company','unsubscribed','do_not_contact') ORDER BY (status = 'customer') DESC, id LIMIT 50`, companyId);
  return {
    company: { id: co.id, name: co.name, domain: co.domain, website: co.website, phone: co.phone, location: co.location, industry: co.industry,
      notes: co.notes, stage: co.stage, converted_at: co.converted_at, account_manager: am },
    contacts,
  };
}

/** Queue a company for the TMS. Only active accounts are sent, and churned ones once they were sent. Does nothing until the link is set. */
export function queueCompany(companyId, event) {
  const s = getSettings();
  if (!s.tms_url || !s.tms_secret) return false;
  const co = get('SELECT stage FROM companies WHERE id = ?', companyId);
  if (!co) return false;
  if (event === 'company.inactive') {
    if (!get("SELECT 1 FROM tms_outbox WHERE company_id = ? AND event != 'company.inactive' AND sent_at IS NOT NULL", companyId)) return false;
  } else if (co.stage !== 'active') return false;
  // One waiting entry per company: the latest state is sent. A waiting "active" stays "active" (it reactivates in the TMS).
  const waiting = get('SELECT event FROM tms_outbox WHERE company_id = ? AND sent_at IS NULL ORDER BY id DESC LIMIT 1', companyId);
  if (waiting?.event === 'company.active' && event === 'company.updated') event = 'company.active';
  run('DELETE FROM tms_outbox WHERE company_id = ? AND sent_at IS NULL', companyId);
  run('INSERT INTO tms_outbox (company_id, event) VALUES (?, ?)', companyId, event);
  return true;
}

export function queueAllActive() {
  let n = 0;
  for (const co of all("SELECT id FROM companies WHERE stage = 'active'")) if (queueCompany(co.id, 'company.active')) n += 1;
  return n;
}

async function post(body) {
  const s = getSettings();
  const secret = decrypt(s.tms_secret);
  if (!s.tms_url || !secret) throw err('Set the TMS address and secret first');
  const raw = JSON.stringify(body);
  const ts = Math.floor(Date.now() / 1000);
  const sig = crypto.createHmac('sha256', secret).update(`${ts}.${raw}`).digest('hex');
  let r;
  try {
    r = await fetch(`${s.tms_url}/api/integrations/crm`, {
      method: 'POST', body: raw, signal: AbortSignal.timeout(15000),
      headers: { 'content-type': 'application/json', 'x-kokal-timestamp': String(ts), 'x-kokal-signature': `sha256=${sig}` },
    });
  } catch (e) { throw err(`Can't reach the TMS at ${s.tms_url}: ${e.cause?.code || e.message}`); }
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw err(`The TMS said: ${data.error || `HTTP ${r.status}`}`);
  return data;
}

export const testTms = () => post({ event: 'ping' });

/** Send what is waiting, oldest first. Failures wait longer each time (1, 2, 4… minutes, up to an hour). */
export async function pushTms({ limit = 25 } = {}) {
  const s = getSettings();
  if (!s.tms_url || !s.tms_secret) return { sent: 0, failed: 0 };
  const due = all(`SELECT * FROM tms_outbox WHERE sent_at IS NULL AND tries < ? AND (next_try_at IS NULL OR next_try_at <= datetime('now'))
    ORDER BY id LIMIT ?`, MAX_TRIES, limit);
  let sent = 0;
  let failed = 0;
  for (const o of due) {
    const p = companyPayload(o.company_id);
    if (!p) { run("UPDATE tms_outbox SET sent_at = datetime('now'), error = 'company deleted' WHERE id = ?", o.id); continue; }
    try {
      const r = await post({ event: o.event, ...p });
      run("UPDATE tms_outbox SET sent_at = datetime('now'), error = NULL, tms_customer_id = ? WHERE id = ?", r.customer_id ?? null, o.id);
      sent += 1;
    } catch (e) {
      const wait = Math.min(60, 2 ** o.tries);
      run("UPDATE tms_outbox SET tries = tries + 1, error = ?, next_try_at = datetime('now', ?) WHERE id = ?", e.message, `+${wait} minutes`, o.id);
      failed += 1;
      if (/reach the TMS/.test(e.message)) break;   // the TMS is down: try the rest later
    }
  }
  return { sent, failed };
}

/** The TMS customer id last returned for a company, for a link to it. */
export const tmsCustomerId = (companyId) => get('SELECT tms_customer_id FROM tms_outbox WHERE company_id = ? AND tms_customer_id IS NOT NULL ORDER BY id DESC LIMIT 1', companyId)?.tms_customer_id ?? null;
