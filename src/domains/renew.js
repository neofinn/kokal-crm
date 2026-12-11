// New DKIM keys, for when the stored ones can't be opened any more: deploy/.env was lost and made again
// with a new APP_SECRET, and no backup has the old one. An admin presses "Make new DKIM keys" in Email
// setup. Each new key gets a new selector, so its DNS record can be added next to the old one. Emails from
// that domain wait until the new record is in DNS (checkWaitingKeys), so none go out signed with a key
// that DNS doesn't have yet.
import dns from 'node:dns/promises';
import { all, get, run, getSettings, setSettings } from '../db.js';
import { encrypt, decrypt } from '../crypto.js';
import { generateDkim } from './domains.js';

const opens = (v) => { try { decrypt(v); return true; } catch { return false; } };

/** Sending domains whose DKIM key, and mailboxes whose password, this server's APP_SECRET can't open. */
export function unreadableKeys() {
  const domains = all("SELECT id, domain FROM sending_domains WHERE dkim_private IS NOT NULL").filter((d) => !opens(get('SELECT dkim_private v FROM sending_domains WHERE id = ?', d.id).v));
  const accounts = all('SELECT id, from_email, smtp_pass, imap_pass FROM mail_accounts')
    .filter((a) => (a.smtp_pass && !opens(a.smtp_pass)) || (a.imap_pass && !opens(a.imap_pass)))
    .map((a) => ({ id: a.id, from_email: a.from_email }));
  return { domains, accounts };
}

/** A selector not used by this domain yet: kokal + today's date, then b, c, ... */
export function newSelector(old, now = new Date()) {
  const base = `kokal${now.toISOString().slice(0, 10).replace(/-/g, '')}`;
  for (const s of ['', 'b', 'c', 'd', 'e', 'f']) if (`${base}${s}` !== old) return `${base}${s}`;
  return `${base}${Date.now() % 1e6}`;
}

/** Make new keys for every domain whose key can't be opened, and clear passwords that can't be opened. */
export function renewUnreadableKeys(now = new Date()) {
  const { domains, accounts } = unreadableKeys();
  const renewed = [];
  for (const d of domains) {
    const row = get('SELECT dkim_selector FROM sending_domains WHERE id = ?', d.id);
    const selector = newSelector(row.dkim_selector, now);
    const { publicKey, privateKey } = generateDkim();
    run('UPDATE sending_domains SET dkim_selector = ?, dkim_public = ?, dkim_private = ?, dkim_waiting = 1, health = NULL WHERE id = ?',
      selector, publicKey, encrypt(privateKey), d.id);
    renewed.push({ domain: d.domain, name: `${selector}._domainkey.${d.domain}`, value: `v=DKIM1; k=rsa; p=${publicKey}` });
  }
  for (const a of accounts) {
    for (const col of ['smtp_pass', 'imap_pass']) {
      const v = get(`SELECT ${col} v FROM mail_accounts WHERE id = ?`, a.id).v;
      if (v && !opens(v)) run(`UPDATE mail_accounts SET ${col} = NULL WHERE id = ?`, a.id);
    }
  }
  return { renewed, passwords: accounts };
}

/**
 * Once per company: sending subdomains whose DKIM record wasn't found (or never checked) hold their emails until their DKIM
 * record is found, so a just-added subdomain doesn't send unsigned mail.
 */
export function holdUncheckedKeys() {
  if (getSettings().dkim_hold_done === '1') return 0;
  let n = 0;
  for (const d of all("SELECT id, domain, dkim_selector, last_check FROM sending_domains WHERE kind = 'subdomain' AND dkim_waiting = 0")) {
    let checks = [];
    try { checks = JSON.parse(d.last_check || '{}').checks || []; } catch { /* unreadable: check again */ }
    const dkim = checks.find((c) => c.type === 'TXT' && c.name === `${d.dkim_selector}._domainkey.${d.domain}`);
    if (dkim?.status === 'ok') continue;
    run('UPDATE sending_domains SET dkim_waiting = 1 WHERE id = ?', d.id);
    n++;
  }
  setSettings({ dkim_hold_done: '1' });
  return n;
}

/** The DKIM records of domains with a new key that isn't in DNS yet. */
export function waitingKeys() {
  return all('SELECT domain, dkim_selector, dkim_public FROM sending_domains WHERE dkim_waiting = 1 ORDER BY id')
    .map((d) => ({ domain: d.domain, name: `${d.dkim_selector}._domainkey.${d.domain}`, value: `v=DKIM1; k=rsa; p=${d.dkim_public}` }));
}

/** Is the new key in DNS yet? Then emails from that domain can go. Returns the domains that became ready. */
export async function checkWaitingKeys(resolveTxt = (n) => dns.resolveTxt(n)) {
  const ready = [];
  for (const d of all('SELECT id, domain, dkim_selector, dkim_public FROM sending_domains WHERE dkim_waiting = 1')) {
    let txt = [];
    try { txt = (await resolveTxt(`${d.dkim_selector}._domainkey.${d.domain}`)).map((parts) => parts.join('')); } catch { /* not there yet */ }
    if (txt.some((t) => t.replace(/\s+/g, '').includes(`p=${d.dkim_public}`))) {
      run('UPDATE sending_domains SET dkim_waiting = 0 WHERE id = ?', d.id);
      ready.push(d.domain);
    }
  }
  return ready;
}
