# Install Kokal CRM

Your own CRM, on your own server, under your own domain. Three steps.
Replace `yourcompany.com` with your domain.

### 1. Get a server

A VPS with **Ubuntu 24.04**. Example: Hostinger KVM 1, with 1 vCPU and 4 GB RAM.
It must allow **port 25**, because the CRM sends and receives its own email.
Shared or cPanel hosting won't work.

### 2. Point two names at it

Where your domain's DNS is managed, add:

| Type | Name | Value |
|---|---|---|
| A | `crm` | your server's IP |
| A | `mail` | your server's IP |

In your VPS panel, set **Reverse DNS** for the IP to `mail.yourcompany.com`. Your existing email isn't touched.

### 3. Run one command on the server

Connect (`ssh root@YOUR_SERVER_IP`, or your VPS panel's browser terminal) and paste:

```bash
curl -fsSL https://raw.githubusercontent.com/neofinn/kokal-crm/main/get.sh | sudo bash -s crm.yourcompany.com
```

It installs everything by itself and finishes by printing a **setup code**.

Then open **https://crm.yourcompany.com**, enter the setup code, your company name, logo and colour, and
your own account. You're the admin. Then go to [Email setup](#email-setup).

**Update later** with the same line, without the address:

```bash
curl -fsSL https://raw.githubusercontent.com/neofinn/kokal-crm/main/get.sh | sudo bash
```

Your settings and data are kept, and a backup is taken first.

### Or let an AI agent do it

In **Claude Code**, **Codex**, **VS Code (Copilot agent)** or **Cursor**, connected to your server, say:

```text
Install Kokal CRM (https://github.com/neofinn/kokal-crm) on this server for crm.yourcompany.com.
Follow its INSTALL.md and AGENTS.md, tell me if a DNS record is missing, and give me the setup code at the end.
```

[How to connect an agent to your server](#with-an-ai-agent-step-by-step).

---

<details>
<summary><b>What the command does</b></summary>

1. Downloads the latest code from GitHub to `/opt/kokal-crm`.
2. Installs Docker.
3. Finds the server's IP address.
4. Opens the firewall: ports 22, 80, 443 and 25.
5. Checks that the server can send email.
6. Creates the secrets and the one-time setup code in `/opt/kokal-crm/deploy/.env`.
7. Checks that `crm.yourcompany.com` points to this server.
8. Starts the CRM with automatic HTTPS (Caddy).
9. Schedules a nightly backup.

It's safe to run again.
</details>

## After installing

### First run in the browser

1. Open **https://crm.yourcompany.com**. A one-time setup screen appears.
2. Enter:
   * the **setup code**: the installer printed it. It's also `SETUP_CODE` in `deploy/.env` (or
     `/etc/kokal-crm.env` without Docker);
   * your **company name** and **domain** (`yourcompany.com`);
   * **branding**: the CRM's name, colour and logo;
   * **your** name, your email on that domain, and a password. You become the admin.
3. Colleagues sign up at `https://crm.yourcompany.com/#/signup` with their `@yourcompany.com` email. They
   confirm it from the email they receive, and you approve them on the **Users** page. Other domains can't sign
   up.

### Email setup

1. Open **Email setup** and type `yourcompany.com`.
2. Choose how many **sending subdomains** you want. **5** is a good start if you'll email 1,000+ contacts at a
   time: once warmed up, they send up to 600 emails a day. The screen shows how long your first 1,000 take.
   There is no mailbox provider to choose and no passwords: the CRM is the mail server.
3. Press **Show my DNS settings**. **Add** every record listed wherever `yourcompany.com`'s DNS is hosted, and
   don't change the records already there. **Download PDF** gives the list as a printable checklist. Copy the
   long DKIM keys with the **Copy** button rather than typing them.
4. Make sure the reverse DNS (PTR) from step 2 at the top is set.
5. Press **Check everything**. It checks every record, reverse DNS, port 25 and spam blocklists.
6. **Send test email** to your own Gmail or Outlook, then reply to it. The reply should appear in the CRM's
   **Inbox**.

New subdomains warm up on their own: 10 emails a day each at first, rising to 120 over about five weeks.
Fill in **Settings → Your company name** and **Postal address**: anti-spam laws require them in the email footer.

## Backups, updates, moving

| | Installed with the command, Docker or an agent | Without Docker |
|---|---|---|
| Backup now | `sudo kokal-backup`. Nightly at 02:30 into `/var/backups/kokal`, 14 days kept, `.env` included. | Copy `/var/lib/kokal-crm` and `/etc/kokal-crm.env` |
| Update | Run the install line again without the address: `curl -fsSL https://raw.githubusercontent.com/neofinn/kokal-crm/main/get.sh \| sudo bash` | Replace the files, `npm ci --omit=dev`, `systemctl restart kokal-crm` |
| Logs | `cd deploy && docker compose logs -f kokal` | `journalctl -u kokal-crm -f` |
| Restart | `cd deploy && docker compose restart` | `systemctl restart kokal-crm` |

**Moving to a new server:**
1. Install there the same way.
2. Stop the CRM on both servers.
3. Copy the data (the `kokal-data` Docker volume, or `/var/lib/kokal-crm`) and the **same `APP_SECRET`**.
4. Point the `crm` and `mail` records, and the reverse DNS, at the new IP.
5. Update the SPF records: Email setup shows the new values.

Copy backups off the server now and then. A backup on the same disk doesn't survive losing the server.

## Troubleshooting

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

---

## Other ways to install

You only need these if you'd rather not use the one-line command.

**From a zip instead of GitHub.** Upload `kokal-crm-<version>.zip`, made with `npm run package`, to the server:
```bash
scp kokal-crm-1.0.0.zip root@YOUR_SERVER_IP:/root/
```
Then on the server:
```bash
apt-get install -y unzip && unzip kokal-crm-*.zip && cd kokal-crm && sudo bash install.sh crm.yourcompany.com
```

### With an AI agent, step by step

The agent runs commands **as root on your server**. Read what it proposes before you approve. Never paste
passwords or API keys into the chat.

**On the server, in a terminal** (`ssh root@YOUR_SERVER_IP`):

* Claude Code: `curl -fsSL https://claude.ai/install.sh | bash`, then `claude`.
* Codex CLI: install Node.js first (see [Without Docker](#without-docker-nodejs--systemd--caddy), step 1),
  then `npm install -g @openai/codex`, then `codex`.

**From VS Code or Cursor on your computer:**
1. Install the **Remote - SSH** extension.
2. Press **F1 → Remote-SSH: Connect to Host…** and enter `root@YOUR_SERVER_IP`.
3. Open your agent: Copilot Chat in **Agent** mode, the Claude Code or Codex extension, or Cursor's Agent.

Then paste the prompt from [the top of this page](#or-let-an-ai-agent-do-it). The agent fetches the repository
and runs the same installer. [`AGENTS.md`](AGENTS.md) tells it how to check its work and what never to touch.

### Docker, step by step

The same result as the installer, one command at a time.

```bash
# 1. Docker
curl -fsSL https://get.docker.com | sh

# 2. Firewall: SSH, web, and mail (port 25 receives replies and bounces)
ufw allow 22/tcp && ufw allow 80/tcp && ufw allow 443/tcp && ufw allow 25/tcp

# 3. Can this server send email? This must print "open".
timeout 8 bash -c '</dev/tcp/gmail-smtp-in.l.google.com/25' && echo open || echo "blocked: ask your host to open port 25"

# 4. Settings
git clone https://github.com/neofinn/kokal-crm.git && cd kokal-crm/deploy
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

Then continue with [First run in the browser](#first-run-in-the-browser).

### Without Docker (Node.js + systemd + Caddy)

For servers where you'd rather run the app directly.

```bash
# 1. Node.js 22 (the CRM needs 22.5 or newer) and the tools
curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
apt-get install -y nodejs git
node --version

# 2. Caddy, for HTTPS (official package repository)
apt-get install -y debian-keyring debian-archive-keyring apt-transport-https curl gpg
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' > /etc/apt/sources.list.d/caddy-stable.list
apt-get update && apt-get install -y caddy

# 3. The app, in /opt/kokal-crm, run by its own user
useradd --system --home /var/lib/kokal-crm --create-home kokal
git clone https://github.com/neofinn/kokal-crm.git /opt/kokal-crm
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
`sqlite3 kokal.sqlite ".backup copy.sqlite"`. Updating: `cd /opt/kokal-crm && git pull`, then
`npm ci --omit=dev`, then `systemctl restart kokal-crm`.

Then continue with [First run in the browser](#first-run-in-the-browser).
