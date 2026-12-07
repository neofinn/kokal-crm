// Sending-speed rules. Pure functions with no Node APIs, so the same code runs in the server
// queue and in the browser test bench.

/**
 * Presets. Microsoft (Outlook.com / Exchange Online Protection) is the strictest receiver for cold
 * email: it rate-limits new or unknown senders per hour and per destination tenant, and answers
 * bursts with "451 4.7.500 Server busy" or "550 5.7.708 / S3150". These presets stay well below
 * those thresholds. (Microsoft 365's own *sending* limits are 30 msgs/min and 10,000 recipients/day,
 * far above what is safe for cold outreach.)
 */
export const SPEED_PRESETS = {
  'outlook-safe': {
    label: 'Outlook-safe (recommended for cold email)',
    min_delay_sec: 90, max_delay_sec: 240, per_minute: 1, daily_limit: 120,
    warmup_enabled: 1, warmup_start: 10, warmup_increment: 5,
    provider_caps: { microsoft: 12, google: 20, other: 30 },
    window_start: '08:00', window_end: '17:30', send_days: '1,2,3,4,5',
  },
  balanced: {
    label: 'Balanced (warmed-up mailbox)',
    min_delay_sec: 45, max_delay_sec: 120, per_minute: 2, daily_limit: 250,
    warmup_enabled: 1, warmup_start: 20, warmup_increment: 10,
    provider_caps: { microsoft: 25, google: 40, other: 60 },
    window_start: '07:30', window_end: '19:00', send_days: '1,2,3,4,5',
  },
  'new-domain': {
    label: 'Brand-new domain (first 4 weeks)',
    min_delay_sec: 180, max_delay_sec: 420, per_minute: 1, daily_limit: 40,
    warmup_enabled: 1, warmup_start: 5, warmup_increment: 2,
    provider_caps: { microsoft: 5, google: 8, other: 12 },
    window_start: '09:00', window_end: '16:00', send_days: '1,2,3,4,5',
  },
  'esp-volume': {
    label: 'Transactional ESP / dedicated IP (Mailgun, SES…)',
    min_delay_sec: 2, max_delay_sec: 6, per_minute: 20, daily_limit: 5000,
    warmup_enabled: 0, warmup_start: 50, warmup_increment: 50,
    provider_caps: { microsoft: 300, google: 500, other: 800 },
    window_start: '00:00', window_end: '23:59', send_days: '0,1,2,3,4,5,6',
  },
};

const CONSUMER = {
  microsoft: ['outlook.com', 'hotmail.com', 'live.com', 'msn.com', 'hotmail.co.uk', 'hotmail.fr', 'live.co.uk', 'outlook.fr', 'windowslive.com'],
  google: ['gmail.com', 'googlemail.com'],
  yahoo: ['yahoo.com', 'ymail.com', 'yahoo.co.uk', 'yahoo.fr', 'aol.com', 'rocketmail.com'],
  apple: ['icloud.com', 'me.com', 'mac.com'],
};
const MX_PATTERNS = [
  ['microsoft', /(mail\.protection\.outlook\.com|olc\.protection\.outlook\.com|outlook\.com|hotmail\.com)\.?$/i],
  ['google', /(google\.com|googlemail\.com|smtp\.google\.com)\.?$/i],
  ['yahoo', /yahoodns\.net\.?$/i],
  ['apple', /icloud\.com\.?$/i],
  ['proofpoint', /pphosted\.com\.?$/i],
  ['mimecast', /mimecast\.com\.?$/i],
  ['zoho', /zoho\.(com|eu|in)\.?$/i],
];

/** Provider from a domain alone (consumer mailboxes) or null if a DNS lookup is needed. */
export function providerFromDomain(domain) {
  const d = String(domain || '').toLowerCase();
  for (const [p, list] of Object.entries(CONSUMER)) if (list.includes(d)) return p;
  return null;
}

export function providerFromMx(hosts = []) {
  for (const h of hosts) for (const [p, re] of MX_PATTERNS) if (re.test(h)) return p;
  return hosts.length ? 'other' : 'unknown';
}

/** Cap bucket used for per-hour limits: microsoft, google, or other. */
export function capBucket(provider) {
  return provider === 'microsoft' || provider === 'google' ? provider : 'other';
}

function parseCaps(caps) {
  if (!caps) return {};
  if (typeof caps === 'string') { try { return JSON.parse(caps); } catch { return {}; } }
  return caps;
}
export function providerCap(account, provider) {
  const caps = parseCaps(account.provider_caps);
  const v = Number(caps[capBucket(provider)]);
  return v > 0 ? v : Infinity;
}

const DAY_MS = 864e5;

/** Today's sending allowance after warm-up ramp. */
export function dailyAllowance(account, now = new Date()) {
  const cap = Number(account.daily_limit) || 0;
  if (!Number(account.warmup_enabled)) return cap;
  const startedRaw = account.warmup_started_at;
  const started = startedRaw ? new Date(String(startedRaw).includes('T') ? startedRaw : `${String(startedRaw).replace(' ', 'T')}Z`) : now;
  const day = Math.max(0, Math.floor((now - started) / DAY_MS));
  return Math.min(cap, (Number(account.warmup_start) || 10) + day * (Number(account.warmup_increment) || 0));
}

/** Local weekday (0=Sun) and minutes-since-midnight in the account's time zone. */
export function localClock(now, timeZone = 'UTC') {
  let parts;
  try {
    parts = new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(now);
  } catch {
    parts = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(now);
  }
  const get = (t) => parts.find((p) => p.type === t)?.value;
  const day = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(get('weekday'));
  return { day, minutes: Number(get('hour')) * 60 + Number(get('minute')) };
}

const hm = (s, d) => { const m = String(s || d).match(/^(\d{1,2}):(\d{2})/); return m ? Number(m[1]) * 60 + Number(m[2]) : hm(d, '00:00'); };

/** Is `now` inside the account's sending days and hours? */
export function inSendWindow(account, now = new Date()) {
  const days = String(account.send_days ?? '1,2,3,4,5').split(',').filter((x) => x !== '').map(Number);
  const { day, minutes } = localClock(now, account.timezone || 'UTC');
  if (days.length && !days.includes(day)) return false;
  const start = hm(account.window_start, '00:00');
  const end = hm(account.window_end, '23:59');
  return start <= end ? minutes >= start && minutes <= end : minutes >= start || minutes <= end;
}

/** Random gap before the next email, in ms. Never faster than per_minute allows. */
export function nextDelayMs(account, rnd = Math.random) {
  const floor = 60 / Math.max(1, Number(account.per_minute) || 1);
  const min = Math.max(floor, Number(account.min_delay_sec) || 0);
  const max = Math.max(min, Number(account.max_delay_sec) || min);
  return Math.round((min + rnd() * (max - min)) * 1000);
}

/**
 * Recognise "slow down" / "you're blocked" SMTP answers so the account pauses instead of
 * hammering the server (which is what turns a temporary throttle into a block).
 * Returns null, or { pauseMinutes, reason, permanentForRecipient }.
 */
export function throttleSignal(code, text) {
  const t = String(text || '');
  const c = Number(code) || Number((t.match(/\b([45]\d\d)\b/) || [])[1]) || 0;
  // Quota exhausted for the day: pause until tomorrow-ish.
  if (/daily (user )?sending (quota|limit)|submission quota|5\.4\.5|5\.2\.2 .*quota|5\.7\.705|exceeded (the )?(daily|message) (limit|rate)|too many messages (today|in 24)/i.test(t)) {
    return { pauseMinutes: 12 * 60, reason: 'Daily sending quota reached at the provider' };
  }
  // Microsoft reputation blocks: stop for a long time and check the domain/IP.
  if (/S3150|S3140|5\.7\.708|5\.7\.511|5\.7\.750|banned sender|traffic not accepted|block list|blocklist|blacklist|spamhaus|blocked using|listed (at|on|in) |part of their network is on our block list/i.test(t)) {
    return { pauseMinutes: 24 * 60, reason: 'Blocked by Microsoft / receiver reputation filter (see Domains for health checks)' };
  }
  // Rate limiting: back off.
  if (c === 421 || c === 450 || c === 451 || c === 452
    || /4\.7\.500|server busy|4\.7\.650|4\.7\.65\d|too many (connections|messages|recipients)|rate limit|throttl|try again later|temporarily (deferred|rejected|unavailable)|unusual rate|4\.7\.28|4\.7\.0 .*rate/i.test(t)) {
    return { pauseMinutes: 45, reason: 'Receiver asked us to slow down (temporary throttle)' };
  }
  return null;
}

/**
 * Simulate a campaign: when would `count` emails go out with these settings?
 * mix: { microsoft: 0.4, google: 0.3, other: 0.3 } shares of recipients.
 * Returns { sends: [{t, provider}], days, finish, perDay: [{date, n}], blocked: reasons[] }.
 */
export function simulate(account, { count = 500, mix = { microsoft: 0.4, google: 0.3, other: 0.3 }, start = new Date(), seed = 7, alreadySentDays = 0 } = {}) {
  let s = seed;
  const rnd = () => { s = (s * 16807) % 2147483647; return (s - 1) / 2147483646; };
  const acc = { ...account, warmup_started_at: new Date(start.getTime() - alreadySentDays * DAY_MS).toISOString() };
  const queue = [];
  const keys = Object.keys(mix);
  const total = keys.reduce((a, k) => a + Number(mix[k] || 0), 0) || 1;
  for (let i = 0; i < count; i++) {
    let r = rnd() * total;
    queue.push(keys.find((k) => (r -= Number(mix[k] || 0)) < 0) || keys[0]);
  }
  const sends = [];
  let t = start.getTime();
  const perDay = new Map();
  const recent = [];
  let guard = 0;
  while (queue.length && guard++ < 400000) {
    const now = new Date(t);
    if (!inSendWindow(acc, now)) { t += 10 * 60e3; continue; }
    const dayKey = now.toISOString().slice(0, 10);
    if ((perDay.get(dayKey) || 0) >= dailyAllowance(acc, now)) { t += 30 * 60e3; continue; }
    while (recent.length && recent[0].t < t - 3600e3) recent.shift();
    const idx = queue.findIndex((p) => recent.filter((x) => capBucket(x.p) === capBucket(p)).length < providerCap(acc, p));
    if (idx < 0) { t += 5 * 60e3; continue; }
    const p = queue.splice(idx, 1)[0];
    sends.push({ t, provider: p });
    recent.push({ t, p });
    perDay.set(dayKey, (perDay.get(dayKey) || 0) + 1);
    t += nextDelayMs(acc, rnd);
  }
  const finish = sends.length ? new Date(sends[sends.length - 1].t) : start;
  return {
    sends,
    finish,
    days: Math.max(1, Math.ceil((finish - start) / DAY_MS)),
    perDay: [...perDay].map(([date, n]) => ({ date, n })),
    unsent: queue.length,
  };
}

/** Plain-language risk notes for a set of speed settings. */
export function speedWarnings(a) {
  const out = [];
  const perHour = 3600 / Math.max(1, Number(a.min_delay_sec) || 1);
  const caps = parseCaps(a.provider_caps);
  if (Number(a.min_delay_sec) < 30 && a.speed_preset !== 'esp-volume') out.push('Gaps under 30 seconds look like a bulk blast to Outlook and Gmail.');
  if (Number(a.max_delay_sec) - Number(a.min_delay_sec) < 20) out.push('Add more spread between the minimum and maximum delay: identical gaps look robotic.');
  if (Number(caps.microsoft) > 30) out.push('More than 30 an hour to Microsoft-hosted inboxes often triggers "4.7.500 Server busy" on newer senders.');
  if (Number(a.daily_limit) > 300 && a.speed_preset !== 'esp-volume') out.push('Above about 300 a day per mailbox, cold email is likely to land in spam; add more mailboxes and rotate instead.');
  if (!Number(a.warmup_enabled) && a.speed_preset !== 'esp-volume') out.push('Warm-up is off. New mailboxes should ramp up over 2–4 weeks.');
  if (perHour > 120 && a.speed_preset !== 'esp-volume') out.push(`Up to ${Math.round(perHour)} emails an hour is fast for a single mailbox.`);
  return out;
}
