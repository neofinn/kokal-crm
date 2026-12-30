# Notes for AI coding agents

Kokal CRM is a self-hosted outreach CRM. Each company runs its own copy on its own server, under its own domain.
It is its own mail server: it sends email directly to recipients' servers on port 25, and receives replies and
bounces on port 25. Node.js 22.5+, Express, SQLite through `node:sqlite`, and a plain-JS front end in `public/`
with no build step.

## Installing it on a server (the usual task)

Follow [INSTALL.md](INSTALL.md). In short:

1. **Check first, then report:**
   * Ubuntu/Debian, with root access;
   * at least 1 GB of free memory and 5 GB of disk;
   * outgoing port 25 open: `timeout 8 bash -c '</dev/tcp/gmail-smtp-in.l.google.com/25'`;
   * the public IP: `curl -4 -fsS https://api.ipify.org`;
   * whether `crm.<domain>` and `mail.<domain>` resolve to that IP: `dig +short A crm.<domain> @1.1.1.1`.
2. If a DNS record is missing, tell the user the exact record (type, name, value) and wait. You can't add DNS
   records for them. Reverse DNS (PTR) is set in their VPS provider's panel: tell them, don't guess.
3. Install with the installer. If the code isn't on the server yet:
   `curl -fsSL https://raw.githubusercontent.com/neofinn/kokal-crm/main/get.sh | sudo bash -s crm.<domain>`
   downloads it to `/opt/kokal-crm` and runs the installer. From a copy of the repository, run
   `sudo bash install.sh crm.<domain>` in its root folder. It installs Docker,
   opens ports 22/80/443/25 with ufw (and 53 for its DNS server, when port 53 is free), writes `deploy/.env`, starts the app behind Caddy (HTTPS), and schedules
   backups. It's safe to run again. Prefer it over doing the steps by hand. Use the "Other ways to install" in INSTALL.md only
   if the user asks, or the installer can't run (no apt, no Docker).
4. **Verify:**
   * `cd deploy && docker compose ps` shows `kokal` and `caddy` running;
   * `curl -fsS https://crm.<domain>/api/brand` returns JSON;
   * `ss -ltn | grep ':25 '` shows port 25 listening;
   * `dig +short SOA <a sending subdomain> @<server IP>` answers, if `COMPOSE_FILE` in `deploy/.env` includes
     `docker-compose.dns.yml` (the CRM's DNS server for its sending subdomains).

   If HTTPS fails, it's almost always DNS: check `docker compose logs caddy`.
5. Hand over the setup code (`grep SETUP_CODE deploy/.env`) and the next steps in INSTALL.md under "After installing". The
   user finishes setup in the browser: company, branding, first admin, then Email setup.

The task you were given may come from `ai-install.sh` or an `/install-kokal` command. Both use
`deploy/ai-install-prompt.txt`, so follow that prompt's steps.

Updating an existing install: it updates itself every night (`deploy/updater.sh`, run by the `kokal-update` systemd timer, and by
`kokal-update.path` when an admin presses Update now in Settings). By hand: run the `get.sh` line again without the address
(it follows `KOKAL_REF` in `deploy/.env`), or `sudo bash deploy/update.sh` if the files were replaced by hand. All back up first.

## Don't

* Print, rewrite or commit `deploy/.env`, except to read `SETUP_CODE`.
  * `APP_SECRET` encrypts stored passwords. Changing it breaks them.
* Delete the `kokal-data` Docker volume, `/var/lib/kokal-crm` or `/var/backups/kokal`, or run
  `docker compose down -v`. That's the company's data.
* Open the SQLite databases for writing while the app runs.
* Turn off the firewall, or open ports other than 22, 80, 443, 25 and 53 (53 only through `deploy/ports.sh`).
* Point a domain's own nameservers at the CRM, or delegate the main domain: only the sending subdomains and the
  reply domain are handed to it, with one NS record each.
* Put the app behind shared hosting or cPanel: it needs root, Docker or a long-running Node process, and port 25.
* Raise the sending speed or turn off warm-up to "fix" slow sending. Slow sending is deliberate: it protects
  the new IP and subdomains.
* Set `KOKAL_NO_AUTH=1` on a public server. It turns off sign-in, for local development only.

## Working on the code

```bash
npm install
npm test                     # all tests (node:test), a few seconds
KOKAL_NO_AUTH=1 npm start    # local, no sign-in, http://localhost:3000
npm run build:demo           # the in-browser demo, in demo/dist
npm run package              # the zip given to companies, in dist/ (packs the last commit)
```

* `src/server.js`: the app and its background workers (send queue, inbox, sweeps).
* `src/platform.js` and `src/routes/auth.js`: first-run setup, branding, sign-up, sign-in and users.
* `src/setup.js`: Email setup (domain in, DNS records out, checks).
* `src/health.js`: the health report (server, queue, senders, replies, backups) at `GET /api/health`, read with the
  health key an admin makes in Settings → Health checks (`Authorization: Bearer <key>`). It only reads.
* `src/technician.js`: runs in the app every 5 minutes. Reads the health report, server rules first (`serverRules` in
  `src/health.js`: port 25 out from the server and the container, port 25 in, the firewall, the send gap, timeouts), checks DNS every 30 minutes and adds
  missing records at Hostinger when an admin gave it a token (never edits or deletes one), and emails admins new urgent
  problems. `deploy/watchdog.sh` (systemd `kokal-watchdog.timer`, every 5 minutes) is its server side: starts or
  restarts the app, looks after Caddy and every site it serves (CRM and other Kokal apps in `/etc/kokal/caddy-sites`:
  HTTPS, the app behind each site, certificates, settings; reloads Caddy when only Caddy is stuck, never edits another
  app's site file or restarts Caddy on settings that don't load), restarts Docker (at most hourly) when the server reaches port 25 but the container can't, frees disk
  (old images and logs only), takes missed backups, and reports the firewall and port 25.
  Neither changes sending speed, warm-up, pauses or settings.
  Server commands (`src/server-commands.js`, `deploy/commands.sh`, systemd `kokal-command.path`): a fixed list the technician
  runs by itself (Docker's routed traffic once a day when the firewall drops it, a port 25 test when sending is blocked)
  and admins run in Settings → Health checks. Never a free shell: keep both lists in step, and check arguments on both sides.
  Deletes (`delete-project`, `delete-site`, `delete-container`, after `projects` lists them) are admin-only, need the name
  typed again, are never run by the technician, refuse the CRM's own Compose project and `kokal-data`, and back up a
  project's volumes and site files to `/var/backups/kokal/deleted` before removing them; bind-mounted folders are left.
* `src/ai/`: the CRM's AI. `llm.js` is one connection for the whole CRM, the same way RelayDock connects (Settings → AI):
  ScaleMax by default (credit keys at `/v1`, token-pack keys at `/token/v1`; Claude models over the Anthropic Messages API,
  the rest OpenAI-compatible), or Anthropic, OpenAI, Gemini, xAI, OpenRouter and other OpenAI-compatible services. A pasted
  key is detected by its prefix, checked by listing models (`isChatModel` drops image/voice ones), and stored encrypted.
  Tests swap HTTP through `globalThis.__kokalAiFetch`. `agent.js` runs a chat with tools (`ai_threads`, `ai_messages`,
  `ai_actions`): read-only tools run at once, changes wait for an approval card, destructive ones need a second confirm,
  blocked ones are refused. `sales.js` is the sales bot: reply drafts (`ai_drafts`, Inbox), lead scores (`contacts.ai_score`,
  scored in the background when `ai_auto_score` is on), "Write with AI" in the template editor, and the Assistant page's
  chat (read-only SQL, changes behind approval). It never sends anything itself.
* The AI technician (`src/ai/tech-agent.js`, Settings → Health checks) is the one exception to "never a free shell": a
  RelayDock-style terminal as root through `deploy/exec.sh` (systemd `kokal-exec.path`, requests in
  `/var/lib/kokal-update/exec`). It is off until an admin picks Ask (changes need approval) or Auto (only destructive ones
  do). `src/ai/risk.js` sorts commands (read / write / destructive / blocked); `exec.sh` refuses the blocked ones again on
  the server: deleting `kokal-data`, `/var/lib/kokal-crm` or `/var/backups/kokal`, Docker volumes, turning off the firewall,
  opening ports other than 22/80/443/25/53, reading or writing `deploy/.env` (except `grep SETUP_CODE`), writing the
  SQLite databases, raising sending speed. Keep both block lists in step. `touch /etc/kokal/no-ai-terminal` switches it
  off on a server for good. The watchdog hands new urgent problems to its chat (`handOver`).
* Port 25 sending takes turns: one email (or one address check) at a time for the whole server, then a gap
  (`send_gap_sec`, Email setup → Sending pace, never under 20 seconds, so under the provider's limit; `TURNS` in
  `src/mail/direct.js`). Subdomains take turns. Replies are forwarded through the main mailbox's own login when it
  has one, so they don't use port 25. Emails are given a sender when queued; "Rebalance queue" in Email setup (`rebalanceQueue` in
  `src/mail/queue.js`) spreads queued first emails over all ready subdomains after new ones are added, keeping a
  company with one sender and follow-ups with theirs.
* `src/verify.js`: checks addresses with their mail server (RCPT TO, never DATA) before sending; by default only
  confirmed addresses are emailed (`verify_before_send`). `src/scout.js`: the Prospect scout finds a work email from
  a name and company website by trying the usual patterns the same way. Both take port 25 turns. By default (`verify_hours`) both ask mail servers only outside sending hours (`serverChecksNow`), so port 25 is all for sending in them; unconfirmed emails wait for the night's check.
* `src/followups.js`: a campaign's follow-ups (1st–4th follow-up, Final reminder). Automatic by default: a template's
  follow-up category (`templates.followup_step`, `followup_when`: opened / not_opened / any) is queued as soon as the email
  before is labelled Opened, no reply or Ignored (right after the sweep, and every 5 minutes). A campaign can pick its own
  template with a wait, or turn a step off (and the ones after). Sent as replies in the same thread from the same sender
  (`messages.step`, `kind = 'followup'`); they stop for anyone who replied, or whose company did, bounced, unsubscribed or left.
* `src/responses.js`: Download responses (Campaigns page): every email sent with contact, company, campaign, the response bundled into a category (Replied, Opened, Out of office, Auto-reply, ...) and the email type (first email, follow-up, referral from an out-of-office / auto-reply / left-company reply, back-in-office follow-up). Excel (a sheet per category and type) or CSV. Both it and the address checks list (`checkRows`, Contacts → Download checks) take a period (Today, Yesterday, Last 7/30 days) in the office time zone (`periodRange`).
* `src/insights.js`: dashboard numbers by the office's day: Today tiles (sent, verified, opened, replied), the 30-day chart, and one day in detail (`GET /api/day/:date`, page `#/day/YYYY-MM-DD`). The day page groups that day's emails by hour, campaign, sender, response and email type in the browser; clicking any bar filters the rest.
* `src/duplicates.js`: Contacts → Duplicates. Groups the same person saved twice (same name at the same company, the same mailbox written differently, same LinkedIn or phone; a phone on more than 3 contacts is a switchboard). Merge keeps one contact and moves emails, lists, history and replies to it (a stop such as unsubscribed wins; extra queued emails per campaign step are cancelled); "Not duplicates" is kept in `duplicate_ignores`.
* `src/mail/connectors.js`: third-party email services (Settings → Connectors). SMTP relays (SMTPProvider, Brevo, SendGrid,
  Mailgun, SES, Mailjet, SMTP2GO, Elastic Email) are ordinary SMTP senders on 587/465/2525 (`mail_accounts.provider`), so they
  never take port 25 turns. SMTPProvider's Send Mail API is `transport = 'smtpprovider'` (HTTPS, `api_token` encrypted; it
  can't set Reply-To or thread headers). With a token, SMTPProvider's bounce report is read every 15 minutes (`syncBounces`).
* `src/mail/oauth.js`: "Sign in with Google / Microsoft" for senders (Settings → Mailboxes). An admin pastes the company's
  own Google Cloud / Microsoft Entra app (client ID, secret encrypted; redirect `PUBLIC_URL/api/oauth/callback`); then anyone
  signs in (PKCE, one-use state) and the mailbox becomes an outreach sender (`transport = 'oauth'`) that sends over SMTP and is
  read over IMAP with XOAUTH2. Refresh tokens are encrypted and replaced when Microsoft rotates them; a revoked sign-in shows
  "Sign in again". These senders never take port 25 turns.
* `src/email-lock.js`: Email setup is for admins only; "Lock now" freezes it until an admin unlocks it with their password.
* `src/mail/*`: direct sending (`direct.js`), the reply inbox (`inbound-server.js`, `receive.js`), reply
  classification and pacing.
* `src/import/*`: CSV and Excel import.
* `src/places.js`: 34,000 real cities with their time zones (`src/data/places.js`, generated from GeoNames by
  `scripts/build-places.mjs`). `src/timezones.js`: a company's time zone from its office location or website; `src/mail/pacing.js` has the sending-hours rules.
* `public/app.js`: the whole UI. Pages are live: every 5 s the page asks `GET /api/live` (`liveVersion` in `src/db.js`, a
  counter that moves on writes to the tables pages show) and redraws in place when it changed, never while someone types, picks rows or has a window open. `public/dnspdf.js` builds the DNS settings PDF.
* `deploy/apps.sh`: other apps on the CRM's server (`install mailflare|openclaw <address> [mail domain]`, also the admin-only
  `install-app` server command in Settings → Health checks). Each is its own Compose project in `/opt/kokal-apps/<app>` with
  its own share, on the `kokal-web` network behind the CRM's Caddy, never with ports of its own. The CRM keeps port 25: mail
  for Mailflare's domain is passed on unchanged (`src/mail/routes.js`, `/etc/kokal/mail/routes`), and a 451 asks the sender
  to retry if Mailflare is down. Mailflare sends through an SMTP relay, never port 25.
* `src/tms.js`: the link to Kokal TMS (github.com/neofinn/kokal-tms). Active accounts are queued in `tms_outbox` and
  sent, signed, to the TMS, which creates the customer profile. Keep its signature format in step with the TMS's `src/crm.js`.
* `src/dns/`: the CRM's own DNS server, authoritative only for the sending subdomains and reply domain
  (`zones.js` builds them, `server.js` answers; it refuses every other name).
* `deploy/`: the installer, Docker Compose, Caddy, backups and updates (`updater.sh`; the CRM side is `src/updates.js`).
  A standby server: `offsite.sh` (main server) copies every backup to it over SSH, `standby.sh` gives that key one folder
  (rrsync), `restore.sh` brings the CRM up there from the newest copy and refuses while the main CRM still answers.
  Each container has its own share of the server (`cpus`/`mem_limit` in `docker-compose.yml`: the CRM 1 CPU and 512m,
  Caddy 0.5 and 256m; `limits.sh` changes the CRM's in `deploy/.env`), so several Kokal projects share one server.

Keep tests passing. Add a test with each behaviour change. User-facing text is plain, short and specific.
