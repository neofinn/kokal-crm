export const EMAIL_RE = /[a-z0-9._%+'-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}/gi;

export function isEmail(s) {
  return /^[a-z0-9._%+'-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}$/i.test(String(s || '').trim());
}

export function extractEmails(text) {
  const found = String(text || '').match(EMAIL_RE) || [];
  return [...new Set(found.map((e) => e.toLowerCase().replace(/^[.'-]+|[.'-]+$/g, '')))].filter(isEmail);
}

// Free / personal mailbox providers: never used to group contacts into a company.
export const FREE_DOMAINS = new Set(`gmail.com googlemail.com yahoo.com yahoo.co.uk yahoo.co.in yahoo.fr ymail.com
hotmail.com hotmail.co.uk hotmail.fr outlook.com live.com msn.com aol.com icloud.com me.com mac.com
protonmail.com proton.me pm.me gmx.com gmx.de gmx.net web.de mail.com zoho.com zohomail.com yandex.com yandex.ru
mail.ru rediffmail.com qq.com 163.com 126.com naver.com hanmail.net fastmail.com tutanota.com hey.com
libero.it orange.fr free.fr wanadoo.fr btinternet.com comcast.net verizon.net att.net sbcglobal.net
seznam.cz wp.pl o2.pl interia.pl t-online.de bigpond.com shaw.ca rogers.com`.split(/\s+/));

export function emailDomain(email) {
  const m = String(email || '').toLowerCase().match(/@([^@\s>]+)$/);
  return m ? m[1] : null;
}

export function domainFromUrl(url) {
  if (!url) return null;
  let s = String(url).trim().toLowerCase();
  if (!s) return null;
  if (s.includes('@') && !s.includes('/')) return emailDomain(s);
  s = s.replace(/^[a-z]+:\/\//, '').replace(/^www\d?\./, '').split(/[/?#:\s]/)[0];
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(s)) return null;
  if (/(^|\.)(linkedin|facebook|twitter|x|instagram|google|bit)\.(com|ly)$/.test(s)) return null;
  return s;
}

/** Company identity key from a domain or a name (for matching "Acme, Inc." with "ACME Inc"). */
export function companyNameKey(name) {
  return String(name || '').toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[.,'"()]/g, ' ')
    .replace(/\b(inc|incorporated|llc|l\s?l\s?c|ltd|limited|plc|gmbh|ag|sa|sas|sarl|bv|nv|oy|ab|as|srl|spa|pty|pvt|private|co|corp|corporation|company|group|holdings?)\b/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export function splitName(full) {
  const parts = String(full || '').trim().replace(/\s+/g, ' ').split(' ').filter(Boolean);
  if (!parts.length) return { first: '', last: '' };
  // "Smith, John"
  if (parts[0].endsWith(',') && parts.length >= 2) return { first: parts.slice(1).join(' '), last: parts[0].slice(0, -1) };
  const cleaned = parts.filter((p) => !/^(mr|mrs|ms|miss|dr|prof|sir)\.?$/i.test(p));
  if (cleaned.length === 1) return { first: cleaned[0], last: '' };
  return { first: cleaned[0], last: cleaned.slice(1).join(' ') };
}

export function titleCase(s) {
  if (!s) return s;
  const str = String(s);
  // Only touch names that are ALL CAPS or all lowercase; leave "McDonald", "van Dijk" alone.
  if (str !== str.toUpperCase() && str !== str.toLowerCase()) return str;
  return str.toLowerCase().replace(/(^|[\s'-])([a-z])/g, (m, a, b) => a + b.toUpperCase());
}

export function companyNameFromDomain(domain) {
  if (!domain) return null;
  const base = domain.split('.').slice(0, -1).join('.') || domain;
  const label = base.split('.').pop();
  return label.split(/[-_]/).map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
}

export function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export function htmlToText(html) {
  return String(html || '')
    .replace(/<(style|script)[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h[1-6]|tr)>/gi, '\n')
    .replace(/<a\s[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi, (m, href, txt) => (txt.trim() === href ? href : `${txt} (${href})`))
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n')
    .trim();
}
