// Sending-domain planner. Pure functions with no Node APIs, so the browser test bench can use them too.
//
// Why: cold outreach from your main domain (acme.com) puts the reputation of your everyday
// business email at risk. Sending from a *subdomain* (hello.acme.com) gives the outreach its own
// DKIM/SPF identity and reputation bucket. Providers still roll some reputation up to the parent
// domain. A separate *lookalike domain* (getacme.com) isolates it fully. Kokal suggests both.

const SUB_WORDS = ['hello', 'team', 'go', 'meet', 'connect', 'with', 'hi', 'mail', 'contact', 'reach',
  'talk', 'chat', 'hey', 'join', 'ask', 'say', 'touch', 'here', 'direct', 'office', 'link', 'work', 'partner', 'about'];
// Words that spam filters associate with bulk mail.
const AVOID = /(outreach|marketing|promo|offer|deal|sales|bulk|news|blast|campaign|mailer|cold)/i;
const LOOK_PREFIX = ['get', 'try', 'with', 'hello', 'meet', 'join', 'team'];
const LOOK_SUFFIX = ['hq', 'team', 'mail', 'app', 'group', 'labs'];
const LOOK_TLDS = ['com', 'co', 'io', 'net'];

export function normaliseDomain(input) {
  return String(input || '').trim().toLowerCase()
    .replace(/^[a-z]+:\/\//, '').replace(/^www\./, '').split(/[/?#\s]/)[0].replace(/\.$/, '');
}

export function isValidDomain(d) {
  return /^(?=.{3,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}$/.test(d);
}

/** Split acme.co.uk into { label: 'acme', tld: 'co.uk' } (handles common two-part TLDs). */
export function splitDomain(domain) {
  const parts = normaliseDomain(domain).split('.');
  const two = ['co.uk', 'com.au', 'co.in', 'co.nz', 'com.br', 'co.za', 'com.sg', 'co.jp', 'org.uk', 'ac.uk'];
  const lastTwo = parts.slice(-2).join('.');
  const tldParts = two.includes(lastTwo) ? 2 : 1;
  return { label: parts[parts.length - tldParts - 1] || parts[0], tld: parts.slice(-tldParts).join('.') };
}

/** Score 0–100: shorter, real-word, non-spammy names score higher. */
function nameScore(name, base) {
  let s = 100;
  s -= Math.max(0, name.length - base.length - 4) * 3;
  if (AVOID.test(name)) s -= 50;
  if (/-/.test(name)) s -= 8;
  if (/\d/.test(name)) s -= 15;
  return Math.max(5, Math.min(100, s));
}

export function suggestSubdomains(mainDomain, existing = []) {
  const d = normaliseDomain(mainDomain);
  const taken = new Set(existing.map(normaliseDomain));
  return SUB_WORDS.map((w) => `${w}.${d}`).filter((x) => !taken.has(x))
    .map((domain) => ({ domain, kind: 'subdomain', score: nameScore(domain, d), note: 'Free to create: add DNS records at your current DNS host.' }))
    .sort((a, b) => b.score - a.score);
}

export function suggestLookalikes(mainDomain) {
  const { label, tld } = splitDomain(mainDomain);
  const out = new Map();
  const add = (domain, how) => { if (!out.has(domain) && domain !== normaliseDomain(mainDomain)) out.set(domain, { domain, kind: 'lookalike', score: nameScore(domain, `${label}.${tld}`), note: how }); };
  for (const p of LOOK_PREFIX) add(`${p}${label}.${tld}`, 'Needs registering (about $10–15/yr). Redirect its website to your main site.');
  for (const sfx of LOOK_SUFFIX) add(`${label}${sfx}.${tld}`, 'Needs registering. Redirect its website to your main site.');
  for (const t of LOOK_TLDS) if (t !== tld) add(`${label}.${t}`, 'Same name on another ending. Needs registering.');
  return [...out.values()].sort((a, b) => b.score - a.score).slice(0, 12);
}

export const MAIL_PROVIDERS = {
  google: { label: 'Google Workspace', spf: 'include:_spf.google.com', mx: () => [{ priority: 1, host: 'smtp.google.com' }], dkim: 'provider' },
  microsoft: {
    label: 'Microsoft 365 / Outlook', spf: 'include:spf.protection.outlook.com',
    mx: (domain) => [{ priority: 0, host: `${domain.replace(/\./g, '-')}.mail.protection.outlook.com` }], dkim: 'provider',
  },
  hostinger: {
    label: 'Hostinger Email', spf: 'include:_spf.mail.hostinger.com',
    mx: () => [{ priority: 5, host: 'mx1.hostinger.com' }, { priority: 10, host: 'mx2.hostinger.com' }], dkim: 'provider',
  },
  custom: { label: 'Other SMTP (Kokal signs DKIM)', spf: '', mx: () => [], dkim: 'kokal' },
  // Kokal's own mail server: sends straight to recipients' mail servers from your VPS and
  // receives replies itself. SPF allows the server's IP; MX points at the Kokal mail host.
  kokal: { label: 'Kokal mail server (built in)', spf: '', mx: (domain, o = {}) => (o.mailHost ? [{ priority: 10, host: o.mailHost }] : []), dkim: 'kokal' },
};

/**
 * DNS records a sending domain needs.
 * opts: { provider, dkimSelector, dkimPublic (base64 SPKI), spfExtra ('include:mailgun.org ip4:1.2.3.4'),
 *         reportEmail, trackingTarget (host of your Kokal PUBLIC_URL), msTenant (contoso for contoso.onmicrosoft.com),
 *         dmarcPolicy ('none'|'quarantine'|'reject') }
 * Returns [{ type, name, value, priority?, purpose, required }]. `name` is the full host name.
 */
export function buildRecords(domain, opts = {}) {
  const d = normaliseDomain(domain);
  const p = MAIL_PROVIDERS[opts.provider] || MAIL_PROVIDERS.custom;
  const recs = [];
  const mechanisms = [p.spf, opts.provider === 'kokal' && opts.serverIp ? `ip4:${opts.serverIp}` : '', ...(String(opts.spfExtra || '').split(/\s+/))].filter(Boolean);
  recs.push({ type: 'TXT', name: d, value: `v=spf1 ${mechanisms.join(' ')} ~all`.replace(/\s+/g, ' '), purpose: 'SPF: which servers may send as this domain', required: true });

  if (p.dkim === 'kokal' && opts.dkimPublic) {
    recs.push({ type: 'TXT', name: `${opts.dkimSelector || 'kokal'}._domainkey.${d}`, value: `v=DKIM1; k=rsa; p=${opts.dkimPublic}`, purpose: 'DKIM: Kokal signs every email with this key', required: true });
  } else if (opts.provider === 'google') {
    recs.push({ type: 'TXT', name: `google._domainkey.${d}`, value: '(copy from Google Admin → Apps → Gmail → Authenticate email)', purpose: 'DKIM: generated by Google for this domain', required: true, manual: true });
  } else if (opts.provider === 'hostinger') {
    for (const sel of ['hostingermail-a', 'hostingermail-b', 'hostingermail-c']) {
      recs.push({ type: 'CNAME', name: `${sel}._domainkey.${d}`, value: `${sel}.dkim.mail.hostinger.com`, purpose: 'DKIM: Hostinger signs your email with these keys', required: true });
    }
  } else if (opts.provider === 'microsoft') {
    const t = opts.msTenant || 'yourtenant';
    for (const sel of ['selector1', 'selector2']) {
      recs.push({ type: 'CNAME', name: `${sel}._domainkey.${d}`, value: `${sel}-${d.replace(/\./g, '-')}._domainkey.${t}.onmicrosoft.com`, purpose: 'DKIM: points to keys Microsoft rotates for you', required: true, manual: !opts.msTenant });
    }
  }
  const policy = opts.dmarcPolicy || 'none';
  const rua = opts.reportEmail ? `; rua=mailto:${opts.reportEmail}` : '';
  recs.push({ type: 'TXT', name: `_dmarc.${d}`, value: `v=DMARC1; p=${policy}${rua}; adkim=r; aspf=r; pct=100`, purpose: `DMARC: start at p=none, move to quarantine after 2–4 clean weeks`, required: true });
  for (const mx of p.mx(d, opts)) recs.push({ type: 'MX', name: d, value: mx.host, priority: mx.priority, purpose: opts.provider === 'kokal' ? 'MX: anyone who replies to this address reaches Kokal too' : 'MX: so replies to this domain arrive in your inbox', required: true });
  if (opts.trackingTarget) {
    recs.push({ type: 'CNAME', name: `track.${d}`, value: opts.trackingTarget, purpose: 'Branded tracking domain: links and pixels on your own domain, not a shared one', required: false });
  }
  return recs;
}

/**
 * Records for Kokal's own mail server, shared by every sending subdomain:
 * the mail host (A + reverse DNS + SPF for its HELO name) and the one reply domain
 * that every email's Reply-To and bounce address use.
 * opts: { serverIp, mailHost (mail.acme.com), replyDomain (reply.acme.com), reportEmail, dkimSelector, dkimPublic }
 */
export function serverRecords(opts = {}) {
  const ip = opts.serverIp || 'YOUR.SERVER.IP';
  const mail = normaliseDomain(opts.mailHost);
  const reply = normaliseDomain(opts.replyDomain);
  const rua = opts.reportEmail ? `; rua=mailto:${opts.reportEmail}` : '';
  // A shared Kokal server (several companies) has its own name and reverse DNS, set up once by
  // whoever runs it; a company then only points its reply domain at it.
  const own = opts.ownServer !== false;
  const recs = own ? [
    { type: 'A', name: mail, value: ip, purpose: 'Your Kokal server, as a mail server', required: true },
    { type: 'PTR', name: ip, value: mail, purpose: 'Reverse DNS: set it in Hostinger → VPS → Settings → Reverse DNS (not in the DNS zone)', required: true, panel: true },
    { type: 'TXT', name: mail, value: `v=spf1 ip4:${ip} -all`, purpose: 'SPF for the server name it introduces itself with', required: true },
  ] : [];
  recs.push(
    { type: 'MX', name: reply, value: mail, priority: 10, purpose: `MX: replies and bounces for every email go to ${reply}, which is Kokal`, required: true },
    { type: 'TXT', name: reply, value: `v=spf1 ip4:${ip} -all`, purpose: 'SPF for the bounce address on every email', required: true },
  );
  if (opts.dkimPublic) recs.push({ type: 'TXT', name: `${opts.dkimSelector || 'kokal'}._domainkey.${reply}`, value: `v=DKIM1; k=rsa; p=${opts.dkimPublic}`, purpose: 'DKIM for the replies Kokal forwards to your team', required: true });
  recs.push({ type: 'TXT', name: `_dmarc.${reply}`, value: `v=DMARC1; p=none${rua}; adkim=r; aspf=r; pct=100`, purpose: 'DMARC for the reply domain', required: true });
  return recs;
}

/** Check one record against what DNS returned. found: string[] of TXT/CNAME/MX values. */
export function recordStatus(rec, found = []) {
  const vals = found.map((v) => String(v).toLowerCase().replace(/\.$/, ''));
  if (rec.manual) return vals.length ? 'ok' : 'missing';
  if (rec.type === 'A' || rec.type === 'PTR') return vals.includes(String(rec.value).toLowerCase()) ? 'ok' : vals.length ? 'different' : 'missing';
  if (rec.type === 'MX') return vals.includes(rec.value.toLowerCase()) ? 'ok' : vals.length ? 'different' : 'missing';
  if (rec.type === 'CNAME') return vals.includes(rec.value.toLowerCase()) ? 'ok' : vals.length ? 'different' : 'missing';
  if (rec.name.startsWith('_dmarc.')) return vals.some((v) => v.startsWith('v=dmarc1')) ? 'ok' : 'missing';
  if (/\._domainkey\./.test(rec.name)) {
    const want = (rec.value.match(/p=([A-Za-z0-9+/=]+)/) || [])[1];
    const got = vals.join('').replace(/\s|"/g, '');
    return !vals.length ? 'missing' : want && !got.includes(want.toLowerCase()) ? 'different' : 'ok';
  }
  // SPF: one record, containing each required mechanism
  const spf = vals.filter((v) => v.startsWith('v=spf1'));
  if (!spf.length) return 'missing';
  if (spf.length > 1) return 'different';
  const need = rec.value.toLowerCase().split(/\s+/).filter((m) => /^(include|ip4|ip6|a|mx):/.test(m));
  return need.every((m) => spf[0].split(/\s+/).includes(m)) ? 'ok' : 'different';
}

/**
 * Health score 0–100 for a sending domain from DNS results and sending stats.
 * checks: [{ rec, status }], stats: { sent, bounced, complaints?, ageDays, blacklisted: [] }
 */
export function healthScore(checks, stats = {}) {
  let score = 0;
  const notes = [];
  const by = (pred) => checks.filter((c) => pred(c.rec));
  const pass = (list) => list.length && list.every((c) => c.status === 'ok');
  const spf = by((r) => r.type === 'TXT' && r.value.startsWith('v=spf1'));
  const dkim = by((r) => /_domainkey\./.test(r.name));
  const dmarc = by((r) => r.name.startsWith('_dmarc.'));
  const mx = by((r) => r.type === 'MX');
  if (pass(spf)) score += 20; else notes.push('SPF is missing or incomplete.');
  if (pass(dkim)) score += 25; else notes.push('DKIM is not set up. Without it, Outlook and Gmail are likely to junk your email.');
  if (pass(dmarc)) score += 15; else notes.push('Add a DMARC record (Gmail and Yahoo require one for bulk senders).');
  if (!mx.length || pass(mx)) score += 10; else notes.push('MX record missing: replies to this domain will bounce.');
  const bl = stats.blacklisted || [];
  if (!bl.length) score += 15; else notes.push(`Listed on ${bl.join(', ')}. Request delisting before sending again.`);
  const sent = stats.sent || 0;
  const bounceRate = sent ? (stats.bounced || 0) / sent : 0;
  if (sent < 20) score += 7; else if (bounceRate < 0.02) score += 10; else if (bounceRate < 0.05) { score += 5; notes.push(`Bounce rate ${(bounceRate * 100).toFixed(1)}%: verify your lists.`); } else notes.push(`Bounce rate ${(bounceRate * 100).toFixed(1)}% is hurting this domain. Pause and clean your list.`);
  const age = stats.ageDays ?? 0;
  if (age >= 14) score += 5; else notes.push(`Domain warming: day ${age} of 14. Keep volume low.`);
  return { score: Math.min(100, score), notes };
}
