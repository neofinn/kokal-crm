# Kokal CRM

Outreach CRM: upload a CSV or Excel sheet of leads, have them cleaned up and grouped by company, and email
any contact, company, list or your whole database in one click. Kokal is its own mail server: it sends from
sending subdomains of your domain, receives every reply and bounce in one built-in reply inbox (or reads a mailbox
over IMAP), and labels every email automatically: **replied, opened, clicked, ignored, opened with no reply,
out of office, left the company, bounced, blocked, unsubscribed**.

## Main points

* **Yours, on your own server.** Each company installs its own copy under its own domain
  (`crm.yourcompany.com`), with its own name, colour and logo. Only people with an email on your domain can
  sign up, and an admin approves each one.
* **Its own mail server.** There's no mailbox provider or SMTP password to set up. Kokal sends from 1–8 sending
  subdomains of your domain, never from the main domain, so your Outlook or Google mail and its DNS stay as they
  are. Every email has the same reply address, so replies and bounces come back to one inbox, inside Kokal.
* **Only real questions reach your Outlook.** Replies are sorted automatically: replied, out of office, bounced,
  unsubscribed and so on. Replies from a person that need an answer are forwarded to your Outlook. Everything
  else stays in Kokal.
* **Safe sending.** Each sending subdomain warms up on its own, from 10 emails a day to 120. Kokal pauses a sender
  by itself if receiving servers push back or bounces rise.
* **Sending hours: your team's working hours.** Set a start and end time and a first and last day (Monday to
  Friday, or Sunday to Thursday for the Gulf). They run in your office's time zone: type your city and pick it from
  34,000 real places worldwide, each with its real time zone, daylight saving included. Selling abroad? Switch to
  each client's own time zone: Kokal finds each company's from the city in its address, or its website's country
  domain, and you can change it on the company's page. **Send now** skips sending hours for one email, a campaign
  or a new send; the safe pace and each subdomain's daily warm-up limit still apply.
* **Its own DNS for the sending subdomains.** Add a few records at your DNS host once, and Kokal answers for SPF,
  DKIM, DMARC and MX on every sending subdomain itself.
* **Big imports are quick.** An Excel or CSV file of 1,000 contacts imports in under a second, and 20,000 in a few
  seconds. Contacts are cleaned up, de-duplicated and grouped by company.
* **DNS made simple.** Type your domain in **Email setup**. Kokal lists every DNS record, checks them, and gives
  them as a printable **PDF** checklist.
* **One-line install, or let an AI do it.** Updates are the same line again. Backups run every night.

## Install in 3 steps

1. **Get a server:** a VPS with Ubuntu 24.04 where port 25 is allowed (see [Which server](#which-server)).
2. **Add two DNS records** pointing to its IP, `crm` and `mail`. In the VPS panel, set **Reverse DNS** to
   `mail.yourcompany.com`.
3. **Run one line** on the server:

   ```bash
   curl -fsSL https://raw.githubusercontent.com/neofinn/kokal-crm/main/get.sh | sudo bash -s crm.yourcompany.com
   ```

Open `https://crm.yourcompany.com` and enter the setup code it prints. To update later, run the same line
without the address.

**Or let an AI agent install it.** Claude Code is used by default; add ` codex` at the end for OpenAI Codex. It
checks the server and your DNS, installs, checks that it worked, and hands you the setup code:

```bash
curl -fsSL https://raw.githubusercontent.com/neofinn/kokal-crm/main/ai-install.sh | sudo bash -s crm.yourcompany.com
```

Already have the code open in Claude Code, VS Code (Copilot) or Cursor? Type **`/install-kokal`**.
Full guide, with other ways to install: **[INSTALL.md](INSTALL.md)**.

## Which server

| | |
|---|---|
| ✅ **Works** | A **VPS** with root access, Ubuntu 24.04 or Debian 12, and port 25 open. 1 vCPU and 2–4 GB RAM is plenty. Example: **Hostinger KVM 1** (1 vCPU, 4 GB RAM, 50 GB disk). Take **KVM 2** (8 GB) only if you'll import files of 20,000+ contacts often, or host other things on it. |
| ❌ **Doesn't work** | **Shared or cPanel hosting** (Hostinger web hosting, HostyCare cPanel plans and similar). There's no root access or Docker, port 25 is blocked, and you can't set reverse DNS on a shared IP. |

Check a new server's IP against spam blocklists before you rely on it. **Email setup → Check everything** does
that for you.

## How fast you can send

Each sending subdomain warms up on its own. More subdomains send more each day without pushing any single one
harder. **Email setup** shows these numbers for the count you pick.

| Sending subdomains | First 1,000 emails (while warming up) | Per day once warmed up (after about 5 weeks) |
|---|---|---|
| 3 | about 11 working days | 360 |
| **5 (recommended)** | about 8 working days | 600 |
| 8 (the most) | about 6 working days | 960 |

## Guides

| | |
|---|---|
| [INSTALL.md](INSTALL.md) | Every way to install: one line, AI agent, Docker step by step, without Docker. Also first run, Email setup, backups, updates and troubleshooting. |
| [DEPLOY.md](DEPLOY.md) | A walk-through for yourcompany.com on a Hostinger VPS, and the DNS and sending details. |
| [AGENTS.md](AGENTS.md) | Instructions that AI coding agents read: how to install and check the result, and what never to touch. |

## What it does

| Area | Behaviour |
|---|---|
| **Import** | CSV, TSV or `.xlsx`. Columns are recognised automatically (Apollo, LinkedIn, ZoomInfo, Hunter or hand-made sheets) and you can adjust them before importing. Unknown columns are kept as extra fields, so nothing is lost. Each import becomes a **list**. |
| **Dedupe & enrich** | One contact per email address. Re-importing fills empty fields and never overwrites existing data unless you ask it to. Names are split and their capitalisation fixed. |
| **Companies** | Contacts are grouped into a company profile by website or email domain, then by normalised company name (`ACME, Inc.` = `Acme Inc`). Free email domains like gmail.com never create a company. |
| **One-click send** | Send a saved template to one contact, the selected contacts, a company, a list, every contact that matches a filter, or *all new contacts*. You can also send automatically to contacts as soon as an import saves them. |
| **Safe sending** | Emails go through a queue with per-account **per-minute and daily limits**. Bounced, blocked and unsubscribed addresses are suppressed automatically. A template is never sent twice to the same person. Transient SMTP errors are retried. |
| **Personalisation** | `{{first_name}}`, `{{company}}`, `{{title}}`… plus any imported column. `{{first_name\|there}}` gives a fallback. |
| **Tracking** | Open pixel, click tracking (redirects only to links that were in the email), an unsubscribe link, and the one-click `List-Unsubscribe` headers that Gmail and Yahoo require. |
| **Reply detection** | Replies arrive at Kokal's own reply inbox (or, for a mailbox you connect by hand, Kokal reads it over IMAP every 2 minutes). Kokal matches each message to the email it answers, using the `Message-ID` and `In-Reply-To` headers or the bounce report. It then classifies the message: |
| | • **Reply**, with positive or negative sentiment. The contact is set to *Interested* or *Not interested* and any pending follow-ups are cancelled. |
| | • **Out of office**: Kokal reads the **return date** ("back on Monday 15th", "until Dec 18", "from 1 to 10 Jan") and **schedules a follow-up for the day after the person returns**, sent as a reply in the same thread. |
| | • **Alternate contact** ("for urgent matters contact Jane Doe, jane@acme.com"): Jane is **added to the same company profile** and emailed. `{{referred_by_name}}` lets your template say who referred you. |
| | • **Left the company**: the contact is marked and the person named as their replacement is contacted instead. |
| | • **Bounce / blocked**: hard bounces (`5.1.1` and similar) and spam or policy blocks (`5.7.x`, Spamhaus and so on) are labelled and the address is suppressed. *Delayed* notices are ignored. |
| | • **Unsubscribe** ("remove me", "stop emailing"): the address is suppressed. |
| **Sending speed** | Each mailbox has its own speed settings: a random gap between emails, a daily maximum, a **warm-up** ramp, and **hourly caps per recipient provider** (Microsoft, Google, other), found with an MX lookup. The **Outlook-safe** preset is the default. If Outlook or Gmail throttles (`4.7.500`, `S3150`, `5.7.708`, quota errors), the mailbox **pauses itself** and the email stays queued. A high bounce rate pauses it too. The form shows warnings and how long 1,000 emails would take. |
| **Mailbox rotation** | "Rotate across all outreach mailboxes" spreads a send over every mailbox, keeping each recipient company on the same one. With *Protect main domain* on, mailboxes on your main domain are never used for outreach. |
| **Email setup** | Type your main domain and choose how many sending subdomains (1–8; the screen shows the daily capacity and how long 1,000 emails take). Kokal is the mail server: it creates the senders, DKIM keys and the SPF, DKIM, DMARC, MX and reply-inbox records, checks DNS, reverse DNS, port 25 and blocklists, and gives the records as a copyable list or a printable **PDF**. Admins only. **Lock now** freezes it once everything works; an admin's password unlocks it for 15 minutes. |
| **Built-in mail server** | Senders created in Email setup need no login: Kokal delivers directly and receives replies itself. |
| **SMTP + IMAP (optional)** | A mailbox added by hand has SMTP for sending and IMAP for reading replies. The IMAP host is filled in from the provider, the same login can be reused, and **Test SMTP + IMAP now** checks both before you save. |
| **Team & account managers** | The client is the **company**, not one person. Press **Convert to active account** on the company page, or set anyone at the company to **Customer**: either way the whole company becomes the active account, with everyone whose address is at its domain. Pick the account manager there or later on the Team tab; nobody is assigned automatically. From that moment Kokal **never emails that company again**: anything queued to its contacts is cancelled, new sends skip them, and a check at send time cancels anything that slips through. The company and contact pages switch to **Email in Outlook** buttons instead. The Team tab shows each manager's accounts against a target, the accounts waiting for a manager, and assignment history. An optional handover note goes to the manager only. |
| **Kokal TMS link** | Link the CRM to [Kokal TMS](https://github.com/neofinn/kokal-tms) under **Settings → TMS link** (the TMS address and a secret made in the TMS). Every company you convert to an active account becomes a customer in the TMS, with its contacts and account manager, ready for loads. Later changes follow, and a churned account becomes inactive there. Changes wait and retry while the TMS is down. Active accounts get an **Open in TMS** button. |
| **Time-based labels** | After *N* days an email that was never opened becomes **Ignored**, and one that was opened but never answered becomes **Opened, no reply**. You can change *N* in Settings. |
| **Dashboard** | Open, reply and bounce rates, where every email stands, a 30-day chart, and the latest responses. |

### Honest limits

* **"Opened and deleted" cannot be detected by any email tool.** No mail server tells the sender when an email is deleted.
  Kokal's closest label is *Opened, no reply*. Apollo and others work the same way.
* **Open tracking is approximate.** Apple Mail Privacy Protection and some corporate scanners load images automatically.
  Kokal flags opens that happen within seconds of sending as bot opens, but some false opens will remain. Replies and clicks are reliable signals.
* Open and click tracking only work if `PUBLIC_URL` is a public address that recipients' mail clients can reach.
* Reply, auto-reply and bounce detection need either the built-in reply inbox (port 25 reachable) or IMAP access to the mailbox you send from.

## Quick start

Requires **Node.js 22.5+**. The database is the SQLite engine built into Node, so there is nothing to compile.

```bash
npm install
KOKAL_NO_AUTH=1 npm start   # one company, no sign-in, http://localhost:3000
# or with sign-in: npm start, open http://localhost:3000 and enter the setup code from data/.setup-code
```

1. **Email setup**: type your main domain, add the DNS records it lists, press **Check everything** (see below). Or add an SMTP mailbox in **Settings → Add one by hand**.
2. **Templates → New template**.
3. **Import**: drop your file, check the column mapping, and optionally tick *Email the contacts as soon as they're saved*.
4. Or open **Contacts** and click **Send to all**, or open a **List** and click **Send to whole list**.
5. Watch **Campaigns** and **Inbox** fill in as people respond.

### Configuration (`.env`)

| Variable | Default | |
|---|---|---|
| `SETUP_CODE` | random, in `data/.setup-code` | Needed once, on the first-run screen, to create the first admin and set the branding. |
| `MAIL_HOST` / `SERVER_IP` | `mail.<your domain>` / detected | This server's mail name (A record + reverse DNS) and public IPv4. The installer sets both. |
| `MULTI_COMPANY` / `PLATFORM_ADMINS` | off | Optional hosted mode: many companies on one server, each with its own database; `PLATFORM_ADMINS` see **All companies**. |
| `KOKAL_NO_AUTH` | | `1`: one company, no sign-in, localhost only (development and tests). |
| `PUBLIC_URL` | `http://localhost:3000` | Public address used in tracking and unsubscribe links. |
| `PORT` / `HOST` | `3000` / auto | |
| `DATA_DIR` | `./data` | `kokal.sqlite` (the CRM), `platform.sqlite` (people, branding), the setup code and the generated secret. In multi-company mode, also `workspaces/<domain>.sqlite`. |
| `APP_SECRET` | auto-generated | Encrypts stored SMTP/IMAP passwords (AES-256-GCM) and signs the login cookie. |
| `DISABLE_WORKERS` | | Set to `1` to run the web UI without the send queue and inbox poller. |

### Deploying

Each company runs its own copy on its own server. Build the package to hand over:

```bash
npm run package        # dist/kokal-crm-<version>.zip: the code and installer, no tests or data
```

On the company's fresh Ubuntu/Debian VPS:

```bash
curl -fsSL https://raw.githubusercontent.com/neofinn/kokal-crm/main/get.sh | sudo bash -s crm.theircompany.com
```

(or, from the zip: `unzip kokal-crm-*.zip && cd kokal-crm && sudo bash install.sh crm.theircompany.com`)

The installer sets everything up by itself (Docker, firewall, HTTPS, mail ports, secrets, nightly backups) and
prints a **setup code**. Opening the address shows the first-run screen: setup code, company name and domain,
CRM name, colour, logo, and the first admin's account. From then on the CRM carries that branding, and only
people with an email on that domain can sign up (an admin approves them). See [DEPLOY.md](DEPLOY.md).

**Deliverability checklist**: set up SPF, DKIM and DMARC for your sending domain. Warm up new mailboxes and start at
about 20–50 emails a day. Keep the per-minute limit low, and keep the unsubscribe link switched on.

## Test bench

`npm run build:testbench` builds `testbench/dist/index.html`. This single file runs Kokal's real reply classifier, pacing rules and domain planner in a browser. You can paste a raw reply to see what Kokal would do, simulate a campaign at a given speed, test an SMTP error message, or plan DNS for a sending domain. It sends no email.

* Subdomains get their own SPF, DKIM and reputation, but mailbox providers still link some reputation to the parent domain. Lookalike domains isolate it completely.
* With Microsoft 365, every sending domain needs real mailboxes in your tenant. Kokal cannot create them.

## Development

```bash
npm run dev     # restarts on file changes
npm test        # unit tests + an end-to-end test against a local SMTP server
```

```
src/
  server.js            Express app, login, background workers
  db.js                SQLite schema and helpers
  import/              spreadsheet parsing, column detection, dedupe/enrich, company grouping
  mail/
    render.js          template variables, tracking links, unsubscribe footer
    sender.js          builds and sends each email (DKIM, Reply-To, bounce address)
    direct.js          Kokal's own outgoing mail server: MX lookup, delivery on port 25
    receive.js         the reply inbox: files replies and bounces, forwards human replies
    inbound-server.js  receive-only SMTP server for the reply domain
    queue.js           one-click enqueue, rotation, paced sending worker
    pacing.js          speed presets, sending hours, warm-up, provider caps, throttle detection
    mx.js              recipient provider lookup (MX, cached)
    inbox.js           IMAP polling (hand-added mailboxes), matching replies to sent emails, automatic follow-up actions
    classify.js        reply / auto-reply / out-of-office / left-company / bounce / blocked / unsubscribe detection
    lifecycle.js       outreach labels and contact status
  team.js              manual lead → active account conversion, account-manager assignment, CRM email block, handover note
  domains/             subdomain/lookalike planner, DNS records, DKIM, checks, Cloudflare
  routes/              REST API, tracking pixel, click redirect, unsubscribe pages
public/                single-page UI (vanilla JS, no build step)
test/                  node:test suites + sample emails
testbench/             in-browser test bench (build with npm run build:testbench)
```

## Browser demo

`npm run build:demo` builds `demo/dist/`: the whole app, meaning the real UI and the real server code (routes, queue, pacing, inbox classifier, team rules), running in the browser on SQLite compiled to WebAssembly. SMTP, IMAP and DNS are simulated: no email leaves the page, and simulated recipients open, click, reply, go out of office, auto-reply, bounce and unsubscribe. Each viewer's demo data stays in their own browser (IndexedDB) and resets from the Demo badge. Serve the folder from any static host to show the app without a server.

## Sign-in and branding

Each company's copy is its own: its own server, database, branding and people.

* **First run**: the installer prints a setup code. Whoever enters it names the company and its domain, sets the CRM's name, colour and logo, and becomes the first **admin**. Admins can change the branding later in **Settings → Branding**; it shows on every page, the sign-in screen and the emails the CRM sends the team.
* **Sign-up** at `/#/signup` is only for emails on the company's domain. People confirm their email, then **wait for an admin to approve them** on the **Users** page (admins get an email). Admins can make others admin or turn an account off, which signs it out at once.
* Forgotten passwords are reset by email; passwords are stored as scrypt hashes.
* Optional hosted mode (`MULTI_COMPANY=1`): one server for many companies, each with its own database file, sign-up with any work email (the domain is the company), and an **All companies** page for `PLATFORM_ADMINS` with **Suspend**. Companies then share one sending IP.

## Email setup in one step

Kokal is its own mail server: no mailboxes to create, no SMTP passwords. Open **Email setup** and type your main domain (e.g. `yourcompany.com`). Kokal:

1. picks 2–6 sending subdomains (`go.`, `hi.`, …) and creates a sender on each (`hello@go.yourcompany.com`);
2. lists every DNS record, with the host names your DNS editor asks for and a "Copy all records" button: SPF, DKIM, DMARC and MX for each subdomain, plus `mail.` (A, and the reverse DNS to set at the VPS) and `reply.` (MX, SPF, DKIM, DMARC). Nothing on the main domain itself changes, so Outlook / Microsoft 365 keeps working as it is;
3. checks the records, reverse DNS, outgoing port 25 and IP blocklists, and sends a test email.

**Kokal's own DNS for the subdomains.** Kokal also runs a DNS server (port 53, `DNS_PORT`). Choose "Kokal
answers DNS for your subdomains" in Email setup and you add only a few records at your DNS host, once: `mail.` (A
and its SPF), and one NS record per sending subdomain and for `reply.`, pointing at `mail.<domain>`. From then on
Kokal serves SPF, DKIM, DMARC and MX for them itself, and new DKIM keys or a stricter DMARC policy need nothing at
your DNS host. A subdomain you add later needs its one NS record. The server answers only for those zones and
refuses every other name, so it is not an open resolver. Your main domain stays with your DNS host.

**Sending.** Each email goes straight from the server to the recipient's mail server (MX lookup, port 25, STARTTLS when offered), DKIM-signed for its subdomain. The bounce address is `bounce+<id>@reply.<domain>`, so every bounce is tied to the exact email.

**One reply inbox.** Every email has the same Reply-To, `replies@reply.<domain>`. That domain's MX is Kokal, which receives the replies and bounces itself on port 25 (`INBOUND_SMTP_PORT`, mapped by the deploy kit; it accepts mail only for its own domains and never relays). Human replies can also be forwarded to your Outlook address, with Reply-To set to the prospect. Optionally connect your main mailbox to answer from inside Kokal.

**The main domain never sends outreach.** Mailboxes on it are refused for campaigns, and anything queued on one is moved to a subdomain. Sending rotates across the subdomains by default: each new company goes to the mailbox with the most room left today (warm-up aware), and everyone at one company hears from the same sender.

## Needs reply

A human reply that asks a question or shows interest goes to **Inbox → Needs reply** (count shown in the menu and on the dashboard). Outreach to that person has already stopped. Answer it with **Send reply** (from your main mailbox, threaded, no tracking) or **Outlook** (opens a reply with their email quoted), or mark it done.

## Credits

City and time zone data: [GeoNames](https://www.geonames.org), licensed under
[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Rebuild it with `node scripts/build-places.mjs <folder>`
(the script says which files to download).
