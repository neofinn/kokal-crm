# Installing Kokal CRM on your own server

Kokal CRM runs on **your** server, under **your** domain, with **your** company's name, colour and logo.
Pick whichever way of installing suits you; they all end in the same place:

| Way | Best for | Time |
|---|---|---|
| [A. One command](#a-one-command-recommended) | Everyone. The installer does every step by itself. | ~10 min |
| [B. Docker, step by step](#b-docker-step-by-step) | People who want to see and control each step. | ~20 min |
| [C. Without Docker (Node.js + systemd)](#c-without-docker-nodejs--systemd--caddy) | Servers where you can't or don't want to run Docker. | ~30 min |
| [D. With an AI coding agent](#d-with-an-ai-coding-agent-claude-code-codex-vs-code-cursor) | Let Claude Code, Codex, VS Code Copilot or Cursor do it for you. | ~15 min |

Throughout this guide, replace **`yourcompany.com`** with your own domain. The CRM will open at
**`https://crm.yourcompany.com`**. You can use another name than `crm` if you like.

---

## 1. Before you start

**A server.** A VPS with **Ubuntu 24.04** (or Debian 12), root access, and **port 25 open**. The CRM is its
own mail server: it sends every email itself and receives replies and bounces.

* 1 vCPU and 2–4 GB RAM is plenty: an import of 20,000 contacts takes a few seconds.
  Example: Hostinger KVM 1.
* **Shared or cPanel hosting will not work.** It has no root access and no Docker, and port 25 is blocked.

**Your domain's DNS.** You need to be able to add records wherever `yourcompany.com`'s DNS is hosted:
Hostinger, GoDaddy, Cloudflare, Microsoft and so on. Your existing email (Outlook, Google) is not touched.
The CRM only adds records on new names.

**Three records, added before installing** (so HTTPS works at the first try):

| Where | Type | Name | Value |
|---|---|---|---|
| DNS of yourcompany.com | A | `crm` | your server's IP |
| DNS of yourcompany.com | A | `mail` | your server's IP |
| Your VPS panel (Reverse DNS / PTR) | PTR | your server's IP | `mail.yourcompany.com` |

The rest of the DNS records (sending subdomains, DKIM, reply inbox) come later: the CRM lists them for you in
**Email setup**, and **Download PDF** prints them as a checklist.

**The code.** Either:

* **the zip** you were given (`kokal-crm-<version>.zip`): upload it to the server with your VPS panel's file
  manager, or from your computer:

  ```bash
  scp kokal-crm-1.0.0.zip root@YOUR_SERVER_IP:/root/
  ```

* **or from GitHub**, if you have access to the repository:

  ```bash
  git clone https://github.com/neofinn/kokal-crm.git
  ```

  For a private repository, git asks for your GitHub username, and a
  [personal access token](https://github.com/settings/tokens) as the password.

Connect to the server: `ssh root@YOUR_SERVER_IP`, or use the **browser terminal** in your VPS panel.

---

## A. One command (recommended)

```bash
apt-get update && apt-get install -y unzip
unzip kokal-crm-*.zip && cd kokal-crm        # or: cd kokal-crm  after git clone
sudo bash install.sh crm.yourcompany.com
```

The installer does all of this by itself, and tells you what it found at each step:

1. Installs Docker.
2. Finds the server's public IP.
3. Opens the firewall for SSH, web and mail: ports 22, 80, 443 and 25.
4. Checks that the server can send email (outgoing port 25).
5. Writes `deploy/.env`. It holds a new encryption key and a one-time **setup code**, plus the server IP and the
   mail name `mail.yourcompany.com`.
6. Checks that `crm.yourcompany.com` points to this server, and if not, prints the record to add.
7. Builds and starts the CRM behind Caddy, which gets and renews the HTTPS certificate.
8. Schedules a nightly backup.
9. Prints the **setup code** and what to do next.

Running it again is safe: it keeps your secrets and data and just updates and restarts.

Then continue with [2. First run in the browser](#2-first-run-in-the-browser).

---

## B. Docker, step by step

The same result as the installer, one command at a time.

```bash
# 1. Docker
curl -fsSL https://get.docker.com | sh

# 2. Firewall: SSH, web, and mail (port 25 receives replies and bounces)
ufw allow 22/tcp && ufw allow 80/tcp && ufw allow 443/tcp && ufw allow 25/tcp

# 3. Can this server send email? This must print "open".
timeout 8 bash -c '</dev/tcp/gmail-smtp-in.l.google.com/25' && echo open || echo "blocked: ask your host to open port 25"

# 4. Settings
cd kokal-crm/deploy
cp .env.example .env
nano .env
```

In `.env`, fill in:

```ini
DOMAIN=crm.yourcompany.com
PUBLIC_URL=https://crm.yourcompany.com
SETUP_CODE=           # any code you choose, e.g. the output of: openssl rand -hex 5
SERVER_IP=            # this server's public IPv4: curl -4 https://api.ipify.org
MAIL_HOST=mail.yourcompany.com
APP_SECRET=           # output of: openssl rand -hex 32   (keep it: it encrypts stored passwords)
```

```bash
chmod 600 .env

# 5. Start (builds the image; restarts by itself after a reboot)
docker compose up -d --build
docker compose logs -f kokal        # Ctrl+C to stop watching

# 6. Nightly backups (optional but recommended)
printf '#!/bin/sh\nKOKAL_DIR="%s" exec bash "%s/backup.sh" "$@"\n' "$PWD" "$PWD" > /usr/local/bin/kokal-backup
chmod 755 /usr/local/bin/kokal-backup
echo "30 2 * * * root /usr/local/bin/kokal-backup >/var/log/kokal-backup.log 2>&1" > /etc/cron.d/kokal-backup
```

Then continue with [2. First run in the browser](#2-first-run-in-the-browser).

---

## C. Without Docker (Node.js + systemd + Caddy)

For servers where you'd rather run the app directly.

```bash
# 1. Node.js 22 (the CRM needs 22.5 or newer) and the tools
curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
apt-get install -y nodejs unzip
node --version

# 2. Caddy, for HTTPS (official package repository)
apt-get install -y debian-keyring debian-archive-keyring apt-transport-https curl gpg
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' > /etc/apt/sources.list.d/caddy-stable.list
apt-get update && apt-get install -y caddy

# 3. The app, in /opt/kokal-crm, run by its own user
useradd --system --home /var/lib/kokal-crm --create-home kokal
unzip kokal-crm-*.zip -d /opt          # or: git clone ... /opt/kokal-crm
cd /opt/kokal-crm && npm ci --omit=dev
```

Settings, in `/etc/kokal-crm.env`:

```bash
cat > /etc/kokal-crm.env <<EOF
HOST=127.0.0.1
PORT=3000
DATA_DIR=/var/lib/kokal-crm
INBOUND_SMTP_PORT=25
PUBLIC_URL=https://crm.yourcompany.com
SETUP_CODE=$(openssl rand -hex 5 | tr a-f A-F)
SERVER_IP=$(curl -4 -fsS https://api.ipify.org)
MAIL_HOST=mail.yourcompany.com
APP_SECRET=$(openssl rand -hex 32)
EOF
chmod 600 /etc/kokal-crm.env
grep SETUP_CODE /etc/kokal-crm.env      # you'll need it in the browser
```

The service, in `/etc/systemd/system/kokal-crm.service`:

```ini
[Unit]
Description=Kokal CRM
After=network-online.target
Wants=network-online.target

[Service]
User=kokal
WorkingDirectory=/opt/kokal-crm
EnvironmentFile=/etc/kokal-crm.env
ExecStart=/usr/bin/node --disable-warning=ExperimentalWarning src/server.js
Restart=always
# Lets the app receive replies and bounces on port 25 without running as root
AmbientCapabilities=CAP_NET_BIND_SERVICE

[Install]
WantedBy=multi-user.target
```

HTTPS, in `/etc/caddy/Caddyfile` (replace the whole file):

```
crm.yourcompany.com {
	encode gzip
	reverse_proxy 127.0.0.1:3000
}
```

```bash
systemctl daemon-reload
systemctl enable --now kokal-crm
systemctl reload caddy
ufw allow 22/tcp && ufw allow 80/tcp && ufw allow 443/tcp && ufw allow 25/tcp
journalctl -u kokal-crm -f              # Ctrl+C to stop watching
```

Backups: copy `/var/lib/kokal-crm` and `/etc/kokal-crm.env` somewhere safe. Stop the service first, or use
`sqlite3 kokal.sqlite ".backup copy.sqlite"`. Updating: replace the files in `/opt/kokal-crm`, run
`npm ci --omit=dev`, then `systemctl restart kokal-crm`.

Then continue with [2. First run in the browser](#2-first-run-in-the-browser).

---

## D. With an AI coding agent (Claude Code, Codex, VS Code, Cursor)

An AI coding agent can run the installation for you on the server, check each step and fix problems. The
repository has an [`AGENTS.md`](AGENTS.md) file that tells agents how this project is installed and what not to
touch. Claude Code, Codex, GitHub Copilot and Cursor read it by themselves.

> The agent runs commands **as root on your server**. Read what it proposes before you approve. Don't
> paste passwords or API keys into the chat. The setup code it prints is fine to see.

### Option 1: run the agent on the server (terminal)

Connect with `ssh root@YOUR_SERVER_IP`, go to the code (`cd kokal-crm`), then start one of these:

**Claude Code**

```bash
curl -fsSL https://claude.ai/install.sh | bash
claude
```

**OpenAI Codex CLI** (needs Node.js, see step 1 of [C](#c-without-docker-nodejs--systemd--caddy))

```bash
npm install -g @openai/codex
codex
```

Sign in when it asks, then paste the prompt below.

### Option 2: from VS Code or Cursor on your computer

1. Install the **Remote - SSH** extension, then press **F1 → Remote-SSH: Connect to Host…** and enter
   `root@YOUR_SERVER_IP`.
2. **File → Open Folder…** and open the `kokal-crm` folder on the server.
3. Open your agent: **GitHub Copilot Chat in Agent mode**, the **Claude Code** or **Codex** extension, or
   **Cursor's Agent**.
4. Paste the prompt below. Commands run on the server, in VS Code's terminal, and you approve each one.

### The prompt

Copy it and change the two values on the first lines:

```text
Install Kokal CRM on this server, following INSTALL.md and AGENTS.md in this folder.

My CRM address: crm.yourcompany.com
My company domain: yourcompany.com

1. Check the server first and tell me what you find: OS version, root access, free memory and disk,
   whether outgoing port 25 is open, this server's public IP, and whether crm.<domain> and mail.<domain>
   already point to it (dig +short A ... @1.1.1.1).
2. If a DNS record is missing, tell me exactly which record to add and wait for me.
3. Run: sudo bash install.sh <my CRM address>
4. Check that it worked: the containers are up (docker compose ps in deploy/), the app answers
   (curl -fsS https://<my CRM address>/api/brand), and port 25 is listening.
5. Give me the setup code, and the next steps from section 2 of INSTALL.md.

Don't edit or print deploy/.env except to read SETUP_CODE. Don't change the app's code, the firewall rules
beyond what install.sh does, or anything outside this folder without asking me first.
```

For an update later:

```text
Update Kokal CRM on this server to the new version in this folder: run deploy/update.sh, then check that
the app answers on https://<my CRM address>/api/brand and tell me if anything failed.
```

---

## 2. First run in the browser

1. Open **https://crm.yourcompany.com**. A one-time setup screen appears.
2. Enter:
   * the **setup code**: the installer printed it. It's also `SETUP_CODE` in `deploy/.env` (or
     `/etc/kokal-crm.env` for way C);
   * your **company name** and **domain** (`yourcompany.com`);
   * **branding**: the CRM's name, colour and logo;
   * **your** name, your email on that domain, and a password. You become the admin.
3. Colleagues sign up at `https://crm.yourcompany.com/#/signup` with their `@yourcompany.com` email. They
   confirm it from the email they receive, and you approve them on the **Users** page. Other domains can't sign
   up.

## 3. Email setup

1. Open **Email setup** and type `yourcompany.com`.
2. Choose how many **sending subdomains** you want. **5** is a good start if you'll email 1,000+ contacts at a
   time: once warmed up, they send up to 600 emails a day. The screen shows how long your first 1,000 take.
   There is no mailbox provider to choose and no passwords: the CRM is the mail server.
3. Press **Show my DNS settings**. **Add** every record listed wherever `yourcompany.com`'s DNS is hosted, and
   don't change the records already there. **Download PDF** gives the list as a printable checklist. Copy the
   long DKIM keys with the **Copy** button rather than typing them.
4. Make sure the reverse DNS (PTR) from [Before you start](#1-before-you-start) is set.
5. Press **Check everything**. It checks every record, reverse DNS, port 25 and spam blocklists.
6. **Send test email** to your own Gmail or Outlook, then reply to it. The reply should appear in the CRM's
   **Inbox**.

New subdomains warm up on their own: 10 emails a day each at first, rising to 120 over about five weeks.
Fill in **Settings → Your company name** and **Postal address**: anti-spam laws require them in the email footer.

## 4. Backups, updates, moving

| | One command / Docker (A, B, D) | Without Docker (C) |
|---|---|---|
| Backup now | `sudo kokal-backup`. Nightly at 02:30 into `/var/backups/kokal`, 14 days kept, `.env` included. | Copy `/var/lib/kokal-crm` and `/etc/kokal-crm.env` |
| Update | Unzip the new version over the folder (data and `deploy/.env` are kept), then `sudo bash deploy/update.sh` | Replace the files, `npm ci --omit=dev`, `systemctl restart kokal-crm` |
| Logs | `cd deploy && docker compose logs -f kokal` | `journalctl -u kokal-crm -f` |
| Restart | `cd deploy && docker compose restart` | `systemctl restart kokal-crm` |

**Moving to a new server:**
1. Install there the same way.
2. Stop the CRM on both servers.
3. Copy the data (the `kokal-data` Docker volume, or `/var/lib/kokal-crm`) and the **same `APP_SECRET`**.
4. Point the `crm` and `mail` records, and the reverse DNS, at the new IP.
5. Update the SPF records: Email setup shows the new values.

Copy backups off the server now and then. A backup on the same disk doesn't survive losing the server.

## 5. Troubleshooting

| What you see | What to do |
|---|---|
| The browser says the site can't be reached, or there's a certificate error | `crm.yourcompany.com` must point to this server: `dig +short A crm.yourcompany.com @1.1.1.1`. DNS can take up to an hour. Caddy retries by itself. Check `docker compose logs caddy`. |
| Installer: "Outgoing port 25 looks blocked" | Your host blocks email sending. Ask them to open port 25 (Hostinger VPS allows it), or pick another VPS host. |
| No confirmation email arrives at sign-up | The `mail` A record and reverse DNS aren't live yet. The link is also in the logs (`docker compose logs kokal`). |
| Test email lands in junk | Press **Check everything**. Usually the reverse DNS or a DKIM record is missing or mistyped. A brand-new IP needs the warm-up: keep the default speed. |
| Replies don't show in the Inbox | Port 25 must be open in the firewall and at your host (`ufw status`), and the `reply` MX record must be in DNS. **Email setup → Check everything** shows both. |
| "Wrong setup code" | Use `SETUP_CODE` from `deploy/.env` (or `/etc/kokal-crm.env`). It's only needed once. |
| Forgot the admin password | Use **Forgot password?** on the sign-in page. The reset email needs the mail records to be live. |

More detail on DNS and sending: [DEPLOY.md](DEPLOY.md). Features and configuration: [README.md](README.md).
