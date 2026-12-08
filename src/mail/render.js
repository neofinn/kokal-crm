import { config } from '../config.js';
import { escapeHtml } from '../util.js';

export function contactVars(contact = {}, company = {}, account = {}) {
  let extra = {};
  try { extra = JSON.parse(contact.extra || '{}'); } catch { /* ignore */ }
  const vars = {};
  for (const [k, v] of Object.entries(extra)) vars[k.toLowerCase().replace(/[^a-z0-9]+/g, '_')] = v;
  Object.assign(vars, {
    first_name: contact.first_name || '',
    last_name: contact.last_name || '',
    full_name: contact.full_name || [contact.first_name, contact.last_name].filter(Boolean).join(' '),
    name: contact.full_name || contact.first_name || '',
    email: contact.email || '',
    title: contact.title || '',
    position: contact.title || '',
    department: contact.department || '',
    phone: contact.phone || contact.mobile || '',
    city: contact.city || '',
    country: contact.country || '',
    company: company?.name || '',
    company_name: company?.name || '',
    company_domain: company?.domain || '',
    company_website: company?.website || company?.domain || '',
    industry: company?.industry || '',
    sender_name: account?.from_name || '',
    sender_email: account?.from_email || '',
  });
  return vars;
}

/**
 * Replace {{variable}} and {{variable|fallback}} placeholders.
 * Unknown/empty variables use the fallback (or become empty).
 */
export function fillTemplate(text, vars, { html = false } = {}) {
  return String(text || '').replace(/\{\{\s*([a-zA-Z0-9_.]+)\s*(?:\|\s*([^}]*?)\s*)?\}\}/g, (m, key, fallback) => {
    const v = vars[key.toLowerCase()];
    const out = v != null && String(v).trim() !== '' ? String(v) : (fallback ?? '');
    return html ? escapeHtml(out) : out;
  });
}

export function looksLikeHtml(s) {
  return /<(p|br|div|a|b|strong|i|em|ul|ol|li|table|span|h[1-6]|img)\b/i.test(String(s || ''));
}

export function textToHtml(text) {
  return escapeHtml(text)
    .replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1">$1</a>')
    .split(/\n{2,}/).map((p) => `<p>${p.replace(/\n/g, '<br>')}</p>`).join('\n');
}

/**
 * Render a full outgoing email: subject, HTML body (with optional tracking), plus
 * unsubscribe URL. `token` identifies the message for tracking.
 */
export function renderEmail({ template, contact, company, account, token, settings = {} }) {
  const vars = contactVars(contact, company, account);
  const unsubscribeUrl = `${config.publicUrl}/u/${token}`;
  vars.unsubscribe_url = unsubscribeUrl;
  const subject = fillTemplate(template.subject, vars).replace(/\s+/g, ' ').trim();

  let body = template.body || '';
  body = looksLikeHtml(body) ? fillTemplate(body, vars, { html: true }) : textToHtml(fillTemplate(body, vars));
  if (account?.signature) {
    const sig = looksLikeHtml(account.signature) ? account.signature : textToHtml(account.signature);
    body += `\n<div class="signature">${fillTemplate(sig, vars, { html: true })}</div>`;
  }

  if (settings.track_clicks === '1') {
    body = body.replace(/<a\s([^>]*?)href=(["'])(https?:\/\/[^"']+)\2/gi, (m, pre, q, url) => {
      if (url.startsWith(unsubscribeUrl)) return m;
      return `<a ${pre}href=${q}${config.publicUrl}/t/c/${token}?u=${encodeURIComponent(url.replace(/&amp;/g, '&'))}${q}`;
    });
  }
  if (settings.add_unsubscribe === '1' && !String(template.body).includes('{{unsubscribe_url')) {
    const addr = [settings.company_name, settings.physical_address].filter(Boolean).map(escapeHtml).join(' · ');
    body += `\n<p style="font-size:11px;color:#888;margin-top:24px">${addr ? `${addr}<br>` : ''}Don't want to hear from me? <a href="${unsubscribeUrl}" style="color:#888">Unsubscribe</a></p>`;
  }
  if (settings.track_opens === '1') {
    body += `\n<img src="${config.publicUrl}/t/o/${token}.gif" width="1" height="1" alt="" style="display:block;border:0;width:1px;height:1px">`;
  }
  const html = `<!doctype html><html><body style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;color:#222">\n${body}\n</body></html>`;
  return { subject, html, unsubscribeUrl };
}
