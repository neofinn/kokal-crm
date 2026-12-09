// Team assignment. Converting a lead to an active account and choosing its account manager are manual steps.
// Once a company is an active account, or has an account manager, Kokal sends it nothing more:
// the account manager handles it from their own mailbox (e.g. Outlook).
import { all, get, run, tx, getSettings, logEvent } from './db.js';
import { brandName } from './brand.js';
import { config } from './config.js';
import { transportFor } from './mail/sender.js';
import { escapeHtml } from './util.js';
import { queueCompany } from './tms.js';

export const ROLES = { account_manager: 'Account manager', sales: 'Sales', admin: 'Admin' };
export const STAGES = ['lead', 'active', 'churned'];

/** SQL condition (on alias co) for companies Kokal must not email. */
export const MANAGED_SQL = "(co.stage = 'active' OR co.account_manager_id IS NOT NULL)";
export const isManaged = (co) => !!co && (co.stage === 'active' || !!co.account_manager_id);

/** Cancel everything still queued to anyone at the company (outreach, follow-ups, referrals). */
export function cancelCompanyQueue(companyId, reason) {
  return run(`UPDATE messages SET status = 'cancelled', label = 'cancelled', error = ?
    WHERE status = 'queued' AND contact_id IN (SELECT id FROM contacts WHERE company_id = ?)`, `Cancelled: ${reason}`, companyId).changes;
}

function firstContact(companyId) {
  return get("SELECT id FROM contacts WHERE company_id = ? ORDER BY (status = 'customer') DESC, id LIMIT 1", companyId);
}

/** Set (or clear with memberId = null) a company's account manager. Records history and emails the manager a handover. */
export function assignCompany(companyId, memberId, { note = null, notify = true } = {}) {
  const co = get('SELECT * FROM companies WHERE id = ?', companyId);
  if (!co) throw new Error('Company not found');
  const member = memberId ? get('SELECT * FROM team_members WHERE id = ?', memberId) : null;
  if (memberId && !member) throw new Error('Team member not found');
  if (member && !member.active) throw new Error(`${member.name} is inactive`);
  if ((co.account_manager_id || null) === (memberId || null)) return { company: co, member, changed: false, cancelled: 0 };
  let cancelled = 0;
  tx(() => {
    run("UPDATE assignments SET ended_at = datetime('now') WHERE company_id = ? AND ended_at IS NULL", companyId);
    run("UPDATE companies SET account_manager_id = ?, updated_at = datetime('now') WHERE id = ?", memberId || null, companyId);
    if (memberId) {
      run("INSERT INTO assignments (company_id, member_id, method, note) VALUES (?, ?, 'manual', ?)", companyId, memberId, note);
      cancelled = cancelCompanyQueue(companyId, `account managed by ${member.name}`);
    }
  });
  if (co.stage === 'active') queueCompany(companyId, 'company.updated');   // the TMS shows the account manager
  const fc = firstContact(companyId);
  if (fc) logEvent('account_assigned', { contactId: fc.id, detail: member ? `${co.name} assigned to ${member.name}` : `${co.name}: account manager removed` });
  if (member && notify && getSettings().notify_account_manager === '1') {
    notifyManager(companyId, member).catch((e) => console.error(`[team] handover email to ${member.email} failed: ${e.message}`));
  }
  return { company: get('SELECT * FROM companies WHERE id = ?', companyId), member, changed: true, cancelled };
}

/** Lead → active account (manual). Optionally sets the account manager in the same step. */
export function convertCompany(companyId, { memberId = null, note = null } = {}) {
  const co = get('SELECT * FROM companies WHERE id = ?', companyId);
  if (!co) throw new Error('Company not found');
  let cancelled = 0;
  // The company is the client, not one person: everyone with an address at its domain belongs to it,
  // including people added later from auto-replies or another file without the company's name.
  if (co.domain) {
    run(`UPDATE contacts SET company_id = ?, updated_at = datetime('now')
      WHERE lower(email) LIKE ? AND (company_id IS NULL OR company_id IN (SELECT id FROM companies WHERE domain IS NULL OR domain = ''))
        AND (company_id IS NULL OR company_id <> ?)`, companyId, `%@${String(co.domain).toLowerCase()}`, companyId);
  }
  if (co.stage !== 'active') {
    run("UPDATE companies SET stage = 'active', converted_at = COALESCE(converted_at, datetime('now')), updated_at = datetime('now') WHERE id = ?", companyId);
    cancelled = cancelCompanyQueue(companyId, 'company is now an active account');
    const fc = firstContact(companyId);
    if (fc) logEvent('account_converted', { contactId: fc.id, detail: `${co.name} converted to an active account` });
    queueCompany(companyId, 'company.active');   // becomes a customer in Kokal TMS
  }
  let result = { company: get('SELECT * FROM companies WHERE id = ?', companyId), member: null };
  if (memberId) result = assignCompany(companyId, memberId, { note });
  else if (co.account_manager_id) result.member = get('SELECT * FROM team_members WHERE id = ?', co.account_manager_id);
  return { ...result, converted: co.stage !== 'active', cancelled: cancelled + (result.cancelled || 0) };
}

/** Convert from a contact (creates a company record for contacts on free-mail addresses). */
export function convertFromContact(contactId, opts = {}) {
  const c = get('SELECT * FROM contacts WHERE id = ?', contactId);
  if (!c) throw new Error('Contact not found');
  let companyId = c.company_id;
  if (!companyId) {
    companyId = Number(run("INSERT INTO companies (name, name_key, notes) VALUES (?, ?, 'Created when this contact became a customer')",
      c.full_name || c.email, `contact:${c.id}`).lastInsertRowid);
    run('UPDATE contacts SET company_id = ? WHERE id = ?', companyId, c.id);
  }
  return convertCompany(companyId, opts);
}

export function setStage(companyId, stage) {
  if (!STAGES.includes(stage)) throw new Error('Unknown stage');
  if (stage === 'active') return convertCompany(companyId);
  const was = get('SELECT stage FROM companies WHERE id = ?', companyId)?.stage;
  run("UPDATE companies SET stage = ?, updated_at = datetime('now') WHERE id = ?", stage, companyId);
  if (was === 'active') queueCompany(companyId, 'company.inactive');
  return { company: get('SELECT * FROM companies WHERE id = ?', companyId) };
}

/** Deactivate a member: their accounts go back to the unassigned list (still active, still blocked from CRM email). */
export function releaseMember(memberId, note) {
  const owned = all('SELECT id FROM companies WHERE account_manager_id = ?', memberId);
  for (const co of owned) assignCompany(co.id, null, { note, notify: false });
  return { released: owned.length };
}

export function teamOverview() {
  const members = all(`SELECT m.*,
      (SELECT COUNT(*) FROM companies co WHERE co.account_manager_id = m.id AND co.stage = 'active') load,
      (SELECT COUNT(*) FROM assignments a WHERE a.member_id = m.id AND a.assigned_at > datetime('now', '-30 days')) assigned_30d
    FROM team_members m ORDER BY m.active DESC, m.name`);
  const accounts = all(`SELECT co.id, co.name, co.domain, co.stage, co.converted_at, co.account_manager_id,
      (SELECT COUNT(*) FROM contacts c WHERE c.company_id = co.id) contacts
    FROM companies co WHERE co.stage = 'active' ORDER BY co.account_manager_id IS NOT NULL, co.converted_at DESC, co.id DESC`);
  const history = all(`SELECT a.*, co.name company_name, m.name member_name FROM assignments a
      JOIN companies co ON co.id = a.company_id LEFT JOIN team_members m ON m.id = a.member_id ORDER BY a.id DESC LIMIT 30`);
  return { members, accounts, history, notify: getSettings().notify_account_manager === '1', roles: ROLES };
}

/** Sender for internal mail: prefer a mailbox on the main domain (it's not outreach), else any active one. */
function internalAccount() {
  const primary = String(getSettings().primary_domain || '').toLowerCase();
  const accs = all('SELECT * FROM mail_accounts WHERE active = 1 ORDER BY id');
  return accs.find((a) => a.role === 'main') || accs.find((a) => primary && a.from_email.toLowerCase().endsWith(`@${primary}`)) || accs[0] || null;
}

export function handoverEmail(companyId, member) {
  const co = get('SELECT * FROM companies WHERE id = ?', companyId);
  const people = all(`SELECT full_name, email, title, status, phone FROM contacts WHERE company_id = ?
    ORDER BY (status = 'customer') DESC, (status IN ('interested','meeting_booked','replied')) DESC, full_name`, companyId);
  const lastReply = get(`SELECT i.snippet, c.full_name FROM inbound i JOIN contacts c ON c.id = i.contact_id
    WHERE c.company_id = ? AND i.classification = 'reply' ORDER BY i.id DESC LIMIT 1`, companyId);
  const link = `${config.publicUrl}/#/company/${companyId}`;
  const first = String(member.name).split(/\s+/)[0];
  const rows = people.map((p) => `<tr><td style="padding:6px 12px 6px 0"><b>${escapeHtml(p.full_name || p.email)}</b><br><span style="color:#666">${escapeHtml(p.title || '')}</span></td>
    <td style="padding:6px 12px 6px 0"><a href="mailto:${escapeHtml(p.email)}">${escapeHtml(p.email)}</a>${p.phone ? `<br>${escapeHtml(p.phone)}` : ''}</td>
    <td style="padding:6px 0;color:#444">${escapeHtml(p.status.replace(/_/g, ' '))}</td></tr>`).join('');
  const html = `<div style="font:15px/1.5 -apple-system,Segoe UI,Roboto,sans-serif;color:#111;max-width:620px">
  <p>Hi ${escapeHtml(first)},</p>
  <p><b>${escapeHtml(co.name)}</b>${co.domain ? ` (${escapeHtml(co.domain)})` : ''} is now an active account and you are its account manager.
  ${escapeHtml(brandName())} has stopped all automated email to them: please continue the conversation from your own mailbox.</p>
  ${lastReply ? `<p style="border-left:3px solid #1240e0;padding:4px 0 4px 12px;color:#333">Latest reply from ${escapeHtml(lastReply.full_name || '')}:<br>“${escapeHtml(String(lastReply.snippet || '').slice(0, 280))}”</p>` : ''}
  <table style="border-collapse:collapse;font-size:14px">${rows}</table>
  <p><a href="${link}" style="display:inline-block;background:#1240e0;color:#fff;padding:10px 16px;border-radius:8px;text-decoration:none;font-weight:600">Open ${escapeHtml(co.name)} in Kokal</a></p>
  <p style="color:#666;font-size:13px">Sent by ${escapeHtml(brandName())} when the account was assigned to you.</p></div>`;
  const text = `Hi ${first},\n\n${co.name} is now an active account and you are its account manager. ${brandName()} has stopped all automated email to them: please continue from your own mailbox.\n\n${people.map((p) => `- ${p.full_name || p.email} <${p.email}> ${p.title || ''} (${p.status})`).join('\n')}\n\nOpen it in Kokal: ${link}\n`;
  return { subject: `New account for you: ${co.name}`, html, text };
}

async function notifyManager(companyId, member) {
  const acc = internalAccount();
  if (!acc) return;
  const mail = handoverEmail(companyId, member);
  await transportFor(acc).sendMail({ from: acc.from_name ? `"${acc.from_name}" <${acc.from_email}>` : acc.from_email, to: member.email, ...mail });
  const fc = firstContact(companyId);
  if (fc) logEvent('handover_sent', { contactId: fc.id, detail: `handover email sent to ${member.email}` });
}
