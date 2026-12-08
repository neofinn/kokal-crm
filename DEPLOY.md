# Installing on your own server

> The full guide, with the other ways to install (Docker by hand, without Docker, with an AI agent), is
> **[INSTALL.md](INSTALL.md)**. This page is the walk-through for kokallogistics.com on Hostinger.

Every company runs its own copy of the CRM on its own server, with its own name, colour and logo. You receive
the code as a zip (`kokal-crm-<version>.zip`, made with `npm run package`); the installer does the rest.

The CRM needs an always-on server with **root access and port 25**: it is its own mail server (it sends every
email itself and receives replies and bounces), and it serves the open-tracking pixel, click links and
unsubscribe pages. That means a **VPS** (for example Hostinger KVM 1: 1 vCPU, 4 GB RAM is plenty).
cPanel / shared web hosting can't run it: no root, no Docker, and port 25 is blocked.

The example below uses **kokallogistics.com** with the CRM at **https://crm.kokallogistics.com**.

## 1. Server (about 10 minutes)

1. Create a VPS with **Ubuntu 24.04** (or Debian 12) and note its IP address.
2. At the DNS host of `kokallogistics.com`, add:

   | Type | Name | Value |
   |---|---|---|
   | A | `crm` | the VPS IP |
   | A | `mail` | the VPS IP |

   In the VPS panel, set **Reverse DNS (PTR)** for the IP to `mail.kokallogistics.com`.
3. Connect (`ssh root@IP` or the panel's browser terminal) and run:

   ```bash
   curl -fsSL https://raw.githubusercontent.com/neofinn/kokal-crm/main/get.sh | sudo bash -s crm.kokallogistics.com
   ```

   It downloads the code from GitHub to `/opt/kokal-crm` and runs the installer.

   The installer, by itself: installs Docker; opens the firewall (22, 80, 443, 25, and 53 for its DNS server); checks outgoing port 25;
   creates `deploy/.env` with a fresh encryption key, a **setup code**, the server IP and the mail name
   `mail.kokallogistics.com`; checks the DNS record; starts the CRM behind Caddy, which gets the HTTPS
   certificate; and installs a nightly backup. At the end it prints the setup code.
4. Open **https://crm.kokallogistics.com**. The first-run screen asks for:
   * the **setup code**;
   * company name and domain (`kokallogistics.com`);
   * **branding**: the CRM's name, colour and logo;
   * your name, email on that domain and password. You become the admin.
5. Colleagues sign up at `https://crm.kokallogistics.com/#/signup` with their `@kokallogistics.com` email,
   confirm it, and you approve them on the **Users** page. Other domains can't sign up.

   Confirmation emails need the mail records from step 2. Until they are live a confirmation may not arrive;
   the link is also written to the log (`cd deploy && docker compose logs kokal`).

### Backups and updates

* Backups run every night at 02:30 into `/var/backups/kokal` (14 days kept), including `deploy/.env`. Run one now
  with `sudo kokal-backup`. Copy them off the server now and then.
* To update, run the same line without the address:
  `curl -fsSL https://raw.githubusercontent.com/neofinn/kokal-crm/main/get.sh | sudo bash`. It backs up, keeps
  `deploy/.env` and your data, rebuilds and restarts.
* Running `install.sh` again is safe: it keeps the existing secrets.
* Data lives in the `kokal-data` Docker volume.

## 2. Email (no mailboxes to create)

Your main email stays on Microsoft 365 / Outlook, and its DNS records stay as they are. Kokal never sends
outreach from `kokallogistics.com` itself.

1. In Kokal open **Email setup**, type `kokallogistics.com`, choose how many sending subdomains you want
   (5 is recommended for imports of 1,000+ contacts: up to 600 emails a day once warmed up; the screen shows how long
   your first 1,000 take) and, if you like, the Outlook address replies that need you should be forwarded to. There is
   no mailbox provider to pick: Kokal is the mail server.
2. Kokal lists every DNS record. **Download PDF** gives the same list as a printable checklist for whoever edits
   your DNS. **Add** them where `kokallogistics.com`'s DNS is hosted; don't change the
   records already there. They are all on new names:

   | Name | What it is |
   |---|---|
   | `mail` (A) | this server, as a mail server |
   | `reply` (MX, SPF, DKIM, DMARC) | the one reply inbox: every email says Reply-To `replies@reply.kokallogistics.com` |
   | each sending subdomain (SPF, DKIM, DMARC, MX) | where outreach is sent from |

3. In hPanel → **VPS → Settings → Reverse DNS (PTR)**, set the server IP's name to `mail.kokallogistics.com`.
   Outlook and Gmail reject or junk mail from servers without it.
4. Back in Kokal press **Check everything**: it checks every record, reverse DNS, outgoing port 25 and whether the
   server's IP is on a spam blocklist. Then **Send test email** to your own Gmail or Outlook and reply to it: the
   reply should appear in Kokal's **Inbox**.

How replies reach you: everything sent to `reply.kokallogistics.com` arrives at this server on port 25
(the deploy kit maps it). Kokal files each reply, bounce and out-of-office under the email it answers, flags
questions as **Needs reply**, and forwards human replies to your Outlook address if you gave one. Press
**Reply** in Outlook and you answer the prospect directly from your main mailbox.

## 3. Sending safely

* A new server IP and new subdomains have no reputation yet. Every sender starts at 10 emails a day, adds 5 a day
  and stops at 120, inside office hours. Keep it that way for the first weeks; Kokal pauses a subdomain if
  receiving servers start refusing it.
* Check **Email setup** now and then: a blocklisted IP or a missing reverse DNS hurts every subdomain at once.
* Fill in **Settings → Your company name** and **Postal address**: they go in the email footer, which anti-spam laws
  (CAN-SPAM, GDPR/PECR) require.
* Leave the sender on **All sending subdomains, spread evenly** (the default).

## Not on a VPS?

Shared/cPanel hosting (Hostinger web hosting, HostyCare cPanel plans and similar) can't run the CRM: there is no
root access or Docker, the plan can't receive mail on port 25, outgoing port 25 is usually blocked, and you can't set
reverse DNS for a shared IP. Any VPS or cloud server where port 25 is open works with the same installer.
