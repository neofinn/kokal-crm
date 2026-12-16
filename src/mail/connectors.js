// Connectors: third-party email services a sender can go through instead of Kokal's own mail server.
//   SMTP relays (SMTPProvider, Brevo, SendGrid, …): a login on port 587/465/2525, so port 25 is never used
//   and they send side by side, not in port 25 turns.
//   SMTPProvider's Send Mail API (HTTPS): for servers where even those ports are closed.
// SMTPProvider's bounce report is read every 15 minutes when the sender has an API token, so bounces there
// are labelled and suppressed like any other.
import { all, get, run, logEvent, sqlTime } from '../db.js';
import { decrypt } from '../crypto.js';
import { applyLabel } from './lifecycle.js';

export const CONNECTORS = {
  smtpprovider: { name: 'SMTPProvider', kind: 'smtp', smtp_host: 'smtp.smtpprovider.com', smtp_port: 587, smtp_secure: false, bounces: true,
    user: 'Username SMTPProvider gave you', site: 'https://smtpprovider.com/smtp-server',
    note: 'Enter the host name, port, username and password SMTPProvider gave you (they replace the ones filled in here). Add your API token (profile page) too, so bounces there are marked here.' },
  smtpprovider_api: { name: 'SMTPProvider Send Mail API', kind: 'api', transport: 'smtpprovider', smtp_host: 'app.smtpprovider.com', smtp_port: 443, smtp_secure: true, bounces: true,
    site: 'https://smtpprovider.com/api-document',
    note: 'Sends over HTTPS with the API token from your SMTPProvider profile page: for servers where SMTP ports are closed. The API can\'t set Reply-To or thread headers: replies go to the From address, and follow-ups arrive as new emails.' },
  brevo: { name: 'Brevo', kind: 'smtp', smtp_host: 'smtp-relay.brevo.com', smtp_port: 587, smtp_secure: false,
    user: 'Your Brevo SMTP login', site: 'https://app.brevo.com/settings/keys/smtp', note: 'Brevo → SMTP & API → SMTP: the login and an SMTP key (not your account password).' },
  sendgrid: { name: 'SendGrid', kind: 'smtp', smtp_host: 'smtp.sendgrid.net', smtp_port: 587, smtp_secure: false, smtp_user: 'apikey',
    site: 'https://app.sendgrid.com/settings/api_keys', note: 'Username is the word apikey; the password is a SendGrid API key with Mail Send access.' },
  mailgun: { name: 'Mailgun', kind: 'smtp', smtp_host: 'smtp.mailgun.org', smtp_port: 587, smtp_secure: false,
    user: 'postmaster@your-domain', site: 'https://app.mailgun.com', note: 'Sending → Domain settings → SMTP credentials. EU accounts use smtp.eu.mailgun.org.' },
  ses: { name: 'Amazon SES', kind: 'smtp', smtp_host: 'email-smtp.us-east-1.amazonaws.com', smtp_port: 587, smtp_secure: false,
    user: 'SES SMTP username', site: 'https://console.aws.amazon.com/ses/home#/smtp', note: 'SES → SMTP settings → Create SMTP credentials. Change us-east-1 to your SES region.' },
  mailjet: { name: 'Mailjet', kind: 'smtp', smtp_host: 'in-v3.mailjet.com', smtp_port: 587, smtp_secure: false,
    user: 'API key', site: 'https://app.mailjet.com/account/apikeys', note: 'Username is your Mailjet API key, password the secret key.' },
  smtp2go: { name: 'SMTP2GO', kind: 'smtp', smtp_host: 'mail.smtp2go.com', smtp_port: 2525, smtp_secure: false,
    user: 'SMTP username', site: 'https://app.smtp2go.com', note: 'Sending → SMTP Users. Port 2525 also works where 587 is blocked.' },
  elastic: { name: 'Elastic Email', kind: 'smtp', smtp_host: 'smtp.elasticemail.com', smtp_port: 2525, smtp_secure: false,
    user: 'Your Elastic Email address', site: 'https://app.elasticemail.com', note: 'Settings → Create SMTP credentials.' },
};
/** The connectors list for the UI (no secrets, nothing to hide). */
export const connectorList = () => Object.entries(CONNECTORS).map(([key, c]) => ({ key, ...c }));

const base = () => (process.env.KOKAL_SMTPPROVIDER_URL || 'https://app.smtpprovider.com').replace(/\/$/, '');
const tokenOf = (account) => (account.api_token ? decrypt(account.api_token) : '');
const addr = (x) => (typeof x === 'string' ? x : x?.address || '');

/** A nodemailer-like transport that sends through SMTPProvider's Send Mail API. */
export function smtpProviderTransport(account) {
  return {
    async sendMail(mail) {
      const form = new FormData();
      form.set('to', addr(mail.to));
      form.set('from', account.from_email);
      form.set('from_name', account.from_name || account.from_email);
      form.set('subject', mail.subject || '');
      form.set('body', mail.html || '');
      form.set('token', tokenOf(account));
      let r;
      try {
        r = await fetch(`${base()}/api/send-mail`, { method: 'POST', body: form, signal: AbortSignal.timeout(30000) });
      } catch (e) {
        throw Object.assign(new Error(`SMTPProvider didn't answer: ${e.message}`), { responseCode: 0 });
      }
      const data = await r.json().catch(() => ({}));
      const why = data?.data?.message || data?.message || `HTTP ${r.status}`;
      if (r.status === 401 || r.status === 403) throw Object.assign(new Error(`SMTPProvider refused the API token: ${why}`), { code: 'KOKAL_ACCOUNT' });
      if (r.status === 429) throw Object.assign(new Error(`SMTPProvider: too many emails this hour (${why})`), { code: 'KOKAL_ACCOUNT', pauseMinutes: 60 });
      if (r.status === 422) throw Object.assign(new Error(`SMTPProvider refused this email: ${why}`), { responseCode: 550, response: `550 ${why}` });
      if (!r.ok || !data?.success) throw Object.assign(new Error(`SMTPProvider: ${why}`), { responseCode: r.status >= 500 ? 0 : 450 });
      return { accepted: [addr(mail.to)], rejected: [], response: `250 ${data.message_id || 'accepted'}`, providerId: data.message_id || null };
    },
    async verify() {
      await report(account, 'transaction-report', { per_page: 1 });
      return true;
    },
    close() {},
  };
}

/** GET one page of an SMTPProvider report (transaction-report or bounce-report). */
async function report(account, name, params) {
  const token = tokenOf(account);
  if (!token) throw new Error('No SMTPProvider API token');
  const q = new URLSearchParams({ token, ...Object.fromEntries(Object.entries(params).map(([k, v]) => [k, String(v)])) });
  const r = await fetch(`${base()}/api/${name}?${q}`, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(20000) });
  const data = await r.json().catch(() => ({}));
  if (r.status === 401 || r.status === 403) throw new Error(`SMTPProvider refused the API token (${data?.data?.message || data?.message || r.status})`);
  if (!r.ok) throw new Error(`SMTPProvider report: ${data?.data?.message || data?.message || `HTTP ${r.status}`}`);
  return data?.data || {};
}

const day = (d) => d.toISOString().slice(0, 10);

/**
 * Bounces reported by SMTPProvider since the last look, for every sender with an API token: each bounced
 * recipient's latest email from that sender is labelled Bounced (or Blocked) and the address suppressed.
 * Returns how many were marked.
 */
export async function syncBounces({ now = new Date() } = {}) {
  const accounts = all("SELECT * FROM mail_accounts WHERE provider IN ('smtpprovider', 'smtpprovider_api') AND api_token IS NOT NULL");
  let marked = 0;
  for (const a of accounts) {
    const since = a.bounce_sync_at ? new Date(`${a.bounce_sync_at.replace(' ', 'T')}Z`) : new Date(now - 3 * 864e5);
    try {
      for (let page = 1; page <= 20; page++) {
        const d = await report(a, 'bounce-report', { from_date: day(new Date(since - 864e5)), to_date: day(now), page, per_page: 100 });
        for (const row of d.data || []) {
          const to = String(row.recipient || '').trim().toLowerCase();
          if (!to) continue;
          const m = get(`SELECT id, label FROM messages WHERE account_id = ? AND lower(to_email) = ? AND sent_at IS NOT NULL
            ORDER BY sent_at DESC LIMIT 1`, a.id, to);
          if (!m || m.label === 'bounced' || m.label === 'blocked') continue;
          const why = [row.bounce_cat, row.bounce_reason].filter(Boolean).join(': ').slice(0, 300) || 'Bounced (SMTPProvider report)';
          const blocked = /block|spam|policy|reputation|blacklist|denied/i.test(why) && !/user|mailbox|exist|unknown/i.test(why);
          if (applyLabel(m.id, blocked ? 'blocked' : 'bounced', { detail: `SMTPProvider: ${why}` })) marked++;
        }
        if (!d.has_more_pages) break;
      }
      run('UPDATE mail_accounts SET bounce_sync_at = ?, bounce_sync_error = NULL WHERE id = ?', sqlTime(now), a.id);
    } catch (e) {
      run('UPDATE mail_accounts SET bounce_sync_error = ? WHERE id = ?', e.message.slice(0, 300), a.id);
    }
  }
  if (marked) logEvent('connector_bounces', { detail: `${marked} bounces from SMTPProvider` });
  return marked;
}

/** Connection test for a connector sender: the API token (and SMTP, which testConnection does). */
export async function testApiToken(account) {
  try { await report(account, 'transaction-report', { per_page: 1 }); return 'ok'; } catch (e) { return e.message; }
}
