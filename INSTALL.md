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

### Or let an AI agent install it

Paste this on the server instead of the command in step 3:

```bash
curl -fsSL https://raw.githubusercontent.com/neofinn/kokal-crm/main/ai-install.sh | sudo bash -s crm.yourcompany.com
```

It downloads Kokal and installs **Claude Code** if needed (add ` codex` at the end to use OpenAI Codex
instead). Then it starts the agent with the job already written. The agent:
* checks the server and your DNS;
* tells you exactly which record is missing, if any;
* runs the installer and checks that it works;
* gives you the setup code.

You sign in to the agent once and approve each command.

Already have the code open in **Claude Code**, **VS Code (Copilot)** or **Cursor**? Type `/install-kokal`
(in Claude Code, `/install-kokal crm.yourcompany.com`). [More about installing with an AI](#with-an-ai-agent-step-by-step).

---

<details>
<summary><b>What the command does</b></summary>

1. Downloads the latest code from GitHub to `/opt/kokal-crm`.
2. Installs Docker.
3. Finds the server's IP address.
4. Opens the firewall: ports 22, 80, 443 and 25.
5. Checks that the server can send email.
6. Frees port 53 and opens it for the CRM's DNS server, which answers for your sending subdomains. On Ubuntu
   it turns off only systemd-resolved's local helper on 127.0.0.53; name lookups keep working. If another
   program uses port 53, the CRM runs without its DNS server and you add every record at your DNS host.
7. Creates the secrets and the one-time setup code in `/opt/kokal-crm/deploy/.env`.
8. Checks that `crm.yourcompany.com` points to this server.
9. Starts the CRM with automatic HTTPS (Caddy).
10. Schedules a nightly backup.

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
7. When every check is green, press **Lock now** at the top of Email setup. Nothing about email can then be
   changed by mistake. To change something later, an admin types their sign-in password: it unlocks for 15
   minutes, then locks again by itself.

Only admins see Email setup. Sending, checks and test emails keep working while it's locked.

New subdomains warm up on their own: 10 emails a day each at first, rising to 120 over about five weeks.
Fill in **Settings → Your company name** and **Postal address**: anti-spam laws require them in the email footer.

## Backups, updates, moving

| | Installed with the command, Docker or an agent | Without Docker |
|---|---|---|
| Backup now | `sudo kokal-backup`. Nightly at 02:30 into `/var/backups/kokal`, 14 days kept, `.env` included. | Copy `/var/lib/kokal-crm` and `/etc/kokal-crm.env` |
| Update | By itself every night at 03:30, or **Settings → Updates → Update now** in the CRM (admins). A backup is taken first. By hand: run the install line again without the address. It follows the branch you installed from. | Replace the files, `npm ci --omit=dev`, `systemctl restart kokal-crm` |
| Logs | `cd deploy && docker compose logs -f kokal` | `journalctl -u kokal-crm -f` |
| Restart | `cd deploy && docker compose restart` | `systemctl restart kokal-crm` |
| Its share of the server | 1 CPU and 512 MB by default, so other projects on the server (Kokal TMS, your own apps) keep theirs. `sudo bash deploy/limits.sh` shows every project's use; `sudo bash deploy/limits.sh 2 1g` gives the CRM more. | Set `CPUQuota=` and `MemoryMax=` in the systemd unit |

**Moving to a new server:**
1. Install there the same way.
2. Stop the CRM on both servers.
3. Copy the data (the `kokal-data` Docker volume, or `/var/lib/kokal-crm`) and the **same `APP_SECRET`**.
4. Point the `crm` and `mail` records, and the reverse DNS, at the new IP.
5. Update the SPF records: Email setup shows the new values.

A backup on the same disk doesn't survive losing the server. Keep a copy on a second server, the **standby**:

**A standby server** (any cheap Ubuntu or Debian VPS) gets every nightly backup, and can run the CRM if the main server fails.
It doesn't run the CRM until then: two CRMs would send the same emails twice.
1. On the main server: `sudo bash /opt/kokal-crm/deploy/offsite.sh <standby IP>`. It makes a key and prints one line.
2. Run that line on the standby. The key can only copy into `/srv/kokal-standby/copies`: no shell, no other folder.
3. Back on the main server: `sudo bash /opt/kokal-crm/deploy/offsite.sh test`. From then on every backup is copied too, and
   **Settings → Health checks** warns your admins when a copy fails.

If the main server fails: switch it off if you can, then on the standby run
`curl -fsSL https://raw.githubusercontent.com/neofinn/kokal-crm/main/deploy/restore.sh | sudo bash`. It installs the CRM
with the main server's settings and the newest copy, and refuses while the main server still answers. Then point `crm` and
`mail` at the standby's IP and set its reverse DNS.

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

**The one-line way** (on the server, `ssh root@YOUR_SERVER_IP`):

```bash
curl -fsSL https://raw.githubusercontent.com/neofinn/kokal-crm/main/ai-install.sh | sudo bash -s crm.yourcompany.com          # Claude Code
curl -fsSL https://raw.githubusercontent.com/neofinn/kokal-crm/main/ai-install.sh | sudo bash -s crm.yourcompany.com codex    # OpenAI Codex
```

`ai-install.sh` downloads the code to `/opt/kokal-crm`, installs the agent if it's missing, and starts it there
with the task in [`deploy/ai-install-prompt.txt`](deploy/ai-install-prompt.txt), filled in with your address.
Claude Code needs a Claude account; Codex needs a ChatGPT account or an OpenAI API key.

**From VS Code or Cursor on your computer:**
1. Install the **Remote - SSH** extension.
2. Press **F1 → Remote-SSH: Connect to Host…** and enter `root@YOUR_SERVER_IP`.
3. In the server's terminal, get the code:
   `curl -fsSL https://raw.githubusercontent.com/neofinn/kokal-crm/main/get.sh | sudo KOKAL_DOWNLOAD_ONLY=1 bash`.
   Then **File → Open Folder… → /opt/kokal-crm**.
4. Run the ready-made command in your agent:

| Agent | Type | Lives in |
|---|---|---|
| Claude Code (terminal or extension) | `/install-kokal crm.yourcompany.com` | `.claude/commands/install-kokal.md` |
| GitHub Copilot Chat (Agent mode) | `/install-kokal`, then enter the address | `.github/prompts/install-kokal.prompt.md` |
| Cursor Agent | `/install-kokal crm.yourcompany.com` | `.cursor/commands/install-kokal.md` |
| Codex, or any other agent | paste the contents of `deploy/ai-install-prompt.txt` with your address filled in | |

All of them follow the same steps, and [`AGENTS.md`](AGENTS.md) tells them how to check their work and what never to touch.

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
