// Team assignment: when a lead becomes an active account (a customer), give it an account manager.
import { all, get, run, tx, getSettings, setSettings, logEvent } from './db.js';
import { config } from './config.js';
import { transportFor } from './mail/sender.js';
import { escapeHtml } from './util.js';

export const ROLES = { account_manager: 'Account manager', sales: 'Sales', admin: 'Admin' };
export const STAGES = ['lead', 'active', 'churned'];

/** Active account managers with their current load (active accounts they own). */
export function managersWithLoad() {
  return all(`SELECT m.*, (SELECT COUNT(*) FROM companies co WHERE co.account_manager_id = m.id AND co.stage = 'active') load
    FROM team_members m WHERE m.active = 1 AND m.role = 'account_manager' ORDER BY m.id`);
}

/** Who should get the next account, following the assignment rule. null when nobody is available (or the rule is manual). */
export function pickManager(rule = getSettings().assignment_rule) {
  if (rule === 'manual') return null;
  const free = managersWithLoad().filter((m) => m.load < m.capacity);
  if (!free.length) return null;
  if (rule === 'round_robin') {
    const last = Number(getSettings().assignment_last_member) || 0;
    return free.find((m) => m.id > last) || free[0];
  }
  // least_loaded: lowest load relative to capacity, then fewest accounts, then longest since their last assignment
  const lastAt = (id) => get('SELECT MAX(assigned_at) t FROM assignments WHERE member_id = ?', id)?.t || '';
  return [...free].sort((a, b) => (a.load / a.capacity) - (b.load / b.capacity) || a.load - b.load || lastAt(a.id).localeCompare(lastAt(b.id)))[0];
}

/** Assign (or unassign with memberId = null) a company's account manager. Records history and notifies the manager. */
export function assignCompany(companyId, memberId, { method = 'manual', note = null, notify = true } = {}) {
  const co = get('SELECT * FROM companies WHERE id = ?', companyId);
  if (!co) throw new Error('Company not found');
  const member = memberId ? get('SELECT * FROM team_members WHERE id = ?', memberId) : null;
  if (memberId && !member) throw new Error('Team member not found');
  if (member && !member.active) throw new Error(`${member.name} is inactive`);
  if ((co.account_manager_id || null) === (memberId || null)) return { company: co, member, changed: false };
  tx(() => {
    run("UPDATE assignments SET ended_at = datetime('now') WHERE company_id = ? AND ended_at IS NULL", companyId);
    run("UPDATE companies SET account_manager_id = ?, updated_at = datetime('now') WHERE id = ?", memberId || null, companyId);
    if (memberId) {
      run('INSERT INTO assignments (company_id, member_id, method, note) VALUES (?, ?, ?, ?)', companyId, memberId, method, note);
      if (method === 'auto') setSettings({ assignment_last_member: String(memberId) });
    }
  });
  const first = get('SELECT id FROM contacts WHERE company_id = ? ORDER BY (status = \'customer\') DESC, id LIMIT 1', companyId);
  if (first) logEvent('account_assigned', { contactId: first.id, detail: member ? `${co.name} assigned to ${member.name} (${method})` : `${co.name} unassigned` });
  if (member && notify && getSettings().notify_account_manager === '1') {
    notifyManager(companyId, member).catch((e) => console.error(`[team] handover email to ${member.email} failed: ${e.message}`));
  }
  return { company: get('SELECT * FROM companies WHERE id = ?', companyId), member, changed: true };
}

/** Lead → active account. Assigns a manager (the given one, or by rule). Idempotent for already-active accounts. */
export function convertCompany(companyId, { memberId = null, note = null } = {}) {
  const co = get('SELECT * FROM companies WHERE id = ?', companyId);
  if (!co) throw new Error('Company not found');
  if (co.stage !== 'active') {
    run("UPDATE companies SET stage = 'active', converted_at = COALESCE(converted_at, datetime('now')), updated_at = datetime('now') WHERE id = ?", companyId);
  }
  let result = { company: get('SELECT * FROM companies WHERE id = ?', companyId), member: null, changed: false };
  if (memberId) result = assignCompany(companyId, memberId, { method: 'manual', note });
  else if (!co.account_manager_id) {
    const pick = pickManager();
    if (pick) result = assignCompany(companyId, pick.id, { method: 'auto', note });
  } else result.member = get('SELECT * FROM team_members WHERE id = ?', co.account_manager_id);
  return { ...result, converted: co.stage !== 'active' };
}

export function setStage(companyId, stage) {
  if (!STAGES.includes(stage)) throw new Error('Unknown stage');
  if (stage === 'active') return convertCompany(companyId);
  run("UPDATE companies SET stage = ?, updated_at = datetime('now') WHERE id = ?", stage, companyId);
  return { company: get('SELECT * FROM companies WHERE id = ?', companyId) };
}

/** A contact became a customer: make sure their company is an active account (creating one for free-mail contacts). */
export function onContactConverted(contactId) {
  const c = get('SELECT * FROM contacts WHERE id = ?', contactId);
  if (!c) return null;
  let companyId = c.company_id;
  if (!companyId) {
    const label = c.full_name || c.email;
    companyId = Number(run("INSERT INTO companies (name, name_key, notes) VALUES (?, ?, 'Created when this contact became a customer')", label, `contact:${c.id}`).lastInsertRowid);
    run('UPDATE contacts SET company_id = ? WHERE id = ?', companyId, c.id);
  }
  return convertCompany(companyId);
}

/** Give every unassigned active account a manager, following the rule (least loaded if the rule is manual). */
export function autoAssignAll() {
  const rule = getSettings().assignment_rule === 'manual' ? 'least_loaded' : getSettings().assignment_rule;
  const out = [];
  for (const co of all("SELECT id FROM companies WHERE stage = 'active' AND account_manager_id IS NULL ORDER BY converted_at, id")) {
    const pick = pickManager(rule);
    if (!pick) break;
    out.push(assignCompany(co.id, pick.id, { method: 'auto' }));
  }
  return { assigned: out.length };
}

/** Deactivate a member; their accounts go back to the unassigned queue and are redistributed unless the rule is manual. */
export function deactivateMember(memberId) {
  run('UPDATE team_members SET active = 0 WHERE id = ?', memberId);
  const owned = all("SELECT id FROM companies WHERE account_manager_id = ? AND stage = 'active'", memberId);
  for (const co of owned) assignCompany(co.id, null, { method: 'manual', note: 'manager deactivated', notify: false });
  const redistributed = getSettings().assignment_rule === 'manual' ? 0 : autoAssignAll().assigned;
  return { released: owned.length, redistributed };
}

export function teamOverview() {
  const members = all(`SELECT m.*,
      (SELECT COUNT(*) FROM companies co WHERE co.account_manager_id = m.id AND co.stage = 'active') load,
      (SELECT COUNT(*) FROM assignments a WHERE a.member_id = m.id AND a.assigned_at > datetime('now', '-30 days')) assigned_30d
    FROM team_members m ORDER BY m.active DESC, m.name`);
  const accounts = all(`SELECT co.id, co.name, co.domain, co.stage, co.converted_at, co.account_manager_id,
      (SELECT COUNT(*) FROM contacts c WHERE c.company_id = co.id) contacts,
      (SELECT assigned_at FROM assignments a WHERE a.company_id = co.id AND a.ended_at IS NULL ORDER BY a.id DESC LIMIT 1) assigned_at
    FROM companies co WHERE co.stage = 'active' ORDER BY co.converted_at DESC, co.id DESC`);
  const history = all(`SELECT a.*, co.name company_name, m.name member_name FROM assignments a
      JOIN companies co ON co.id = a.company_id LEFT JOIN team_members m ON m.id = a.member_id ORDER BY a.id DESC LIMIT 30`);
  const st = getSettings();
  return { members, accounts, history, rule: st.assignment_rule, notify: st.notify_account_manager === '1', roles: ROLES };
}

/** Sender for internal mail: prefer a mailbox on the main domain (it's not outreach), else any active one. */
function internalAccount() {
  const st = getSettings();
  const accs = all('SELECT * FROM mail_accounts WHERE active = 1 ORDER BY id');
  const primary = String(st.primary_domain || '').toLowerCase();
  return accs.find((a) => primary && a.from_email.toLowerCase().endsWith(`@${primary}`)) || accs[0] || null;
}

export function handoverEmail(companyId, member) {
  const co = get('SELECT * FROM companies WHERE id = ?', companyId);
  const people = all(`SELECT full_name, email, title, status, phone FROM contacts WHERE company_id = ?
    ORDER BY (status = 'customer') DESC, (status IN ('interested','meeting_booked','replied')) DESC, full_name`, companyId);
  const lastReply = get(`SELECT i.snippet, i.subject, i.received_at, c.full_name FROM inbound i JOIN contacts c ON c.id = i.contact_id
    WHERE c.company_id = ? AND i.classification = 'reply' ORDER BY i.id DESC LIMIT 1`, companyId);
  const link = `${config.publicUrl}/#/company/${companyId}`;
  const first = String(member.name).split(/\s+/)[0];
  const rows = people.map((p) => `<tr><td style="padding:6px 12px 6px 0"><b>${escapeHtml(p.full_name || p.email)}</b><br><span style="color:#666">${escapeHtml(p.title || '')}</span></td>
    <td style="padding:6px 12px 6px 0"><a href="mailto:${escapeHtml(p.email)}">${escapeHtml(p.email)}</a>${p.phone ? `<br>${escapeHtml(p.phone)}` : ''}</td>
    <td style="padding:6px 0;color:#444">${escapeHtml(p.status.replace(/_/g, ' '))}</td></tr>`).join('');
  const html = `<div style="font:15px/1.5 -apple-system,Segoe UI,Roboto,sans-serif;color:#111;max-width:620px">
  <p>Hi ${escapeHtml(first)},</p>
  <p><b>${escapeHtml(co.name)}</b>${co.domain ? ` (${escapeHtml(co.domain)})` : ''} is now an active account and you are its account manager.</p>
  ${lastReply ? `<p style="border-left:3px solid #1240e0;padding:4px 0 4px 12px;color:#333">Latest reply from ${escapeHtml(lastReply.full_name || '')}:<br>“${escapeHtml(String(lastReply.snippet || '').slice(0, 280))}”</p>` : ''}
  <table style="border-collapse:collapse;font-size:14px">${rows}</table>
  <p><a href="${link}" style="display:inline-block;background:#1240e0;color:#fff;padding:10px 16px;border-radius:8px;text-decoration:none;font-weight:600">Open ${escapeHtml(co.name)} in Kokal</a></p>
  <p style="color:#666;font-size:13px">Sent by Kokal CRM when the account was assigned to you.</p></div>`;
  const text = `Hi ${first},\n\n${co.name} is now an active account and you are its account manager.\n\n${people.map((p) => `- ${p.full_name || p.email} <${p.email}> ${p.title || ''} (${p.status})`).join('\n')}\n\nOpen it in Kokal: ${link}\n`;
  return { subject: `New account for you: ${co.name}`, html, text };
}

async function notifyManager(companyId, member) {
  const acc = internalAccount();
  if (!acc) return;
  const mail = handoverEmail(companyId, member);
  await transportFor(acc).sendMail({ from: acc.from_name ? `"${acc.from_name}" <${acc.from_email}>` : acc.from_email, to: member.email, ...mail });
  const first = get('SELECT id FROM contacts WHERE company_id = ? ORDER BY id LIMIT 1', companyId);
  if (first) logEvent('handover_sent', { contactId: first.id, detail: `handover email sent to ${member.email}` });
}
