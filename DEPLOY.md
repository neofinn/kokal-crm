# Going live on kokallogistics.com (Hostinger)

Kokal needs an always-on server: it is its own mail server (it sends every email itself and receives the replies
and bounces), and it serves the open-tracking pixel, click links and unsubscribe pages. A Hostinger **VPS**
(KVM 1 is enough) is the simplest home: unlike Hostinger's web and cloud hosting, a VPS may use port 25.
The CRM will live at **https://crm.kokallogistics.com**.

## 1. Server (about 10 minutes)

1. In hPanel buy or open a **VPS**, choose the **Ubuntu 24.04** template, and note its IP address.
2. In hPanel → **Domains → kokallogistics.com → DNS / Nameservers**, add:

   | Type | Name | Value |
   |---|---|---|
   | A | `crm` | your VPS IP |
   | A | `mail` | your VPS IP (the shared mail server; also set the VPS Reverse DNS to `mail.kokallogistics.com`) |

3. Connect to the server (hPanel → VPS → **Browser terminal**, or `ssh root@IP`) and run:

   ```bash
   apt-get update && apt-get install -y git
   git clone https://github.com/neofinn/kokal-crm.git && cd kokal-crm
   sudo bash deploy/install.sh crm.kokallogistics.com you@kokallogistics.com
   ```

   The email is yours as the person who runs Kokal: you'll see every company on the **All companies** page.

   The repository is private, so `git clone` asks for your GitHub username and a
   [personal access token](https://github.com/settings/tokens) (read access to this repository) as the password.

4. The script installs Docker, creates `deploy/.env` (encryption key, server IP, mail server name
   `mail.kokallogistics.com`), and starts Kokal behind Caddy, which gets the HTTPS certificate by itself.
5. Open **https://crm.kokallogistics.com**, choose **Create an account** and sign up with your
   `@kokallogistics.com` email. Confirm it from the email Kokal sends: you're the company's admin. Colleagues sign
   up the same way and you approve them on the **Users** page. Other companies sign up with their own work email
   and get their own separate workspace.

   The confirmation email needs the mail server records from step 2 (A record for `mail`, reverse DNS). Until they
   are live it may not arrive; the link is also written to the server log (`docker compose logs kokal`).

Update later with `git pull && cd deploy && docker compose up -d --build`. Data lives in the `kokal-data` Docker
volume. Back it up with `docker compose cp kokal:/app/data ./backup`.

## 2. Email (no mailboxes to create)

Your main email stays on Microsoft 365 / Outlook, and its DNS records stay as they are. Kokal never sends
outreach from `kokallogistics.com` itself.

1. In Kokal open **Email setup**, type `kokallogistics.com`, choose how many sending subdomains you want (3 is a
   good start) and, if you like, the Outlook address replies should be forwarded to.
2. Kokal lists every DNS record. **Add** them where `kokallogistics.com`'s DNS is hosted; don't change the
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

Hostinger's shared and cloud hosting plans can run Node.js apps on some plans, but Kokal needs Node.js 22.5 or newer
and a process that keeps running for its send queue and inbox checks. If your plan can't guarantee both, use a VPS.
Any other Docker host works with the same `deploy/` folder.
