# Going live on kokallogistics.com (Hostinger)

Kokal needs an always-on server: it sends through SMTP, reads replies over IMAP every 2 minutes, and serves the
open-tracking pixel, click links and unsubscribe pages. A Hostinger **VPS** (KVM 1 is enough) is the simplest home.
The CRM will live at **https://crm.kokallogistics.com**.

## 1. Server (about 10 minutes)

1. In hPanel buy or open a **VPS**, choose the **Ubuntu 24.04** template, and note its IP address.
2. In hPanel → **Domains → kokallogistics.com → DNS / Nameservers**, add:

   | Type | Name | Value |
   |---|---|---|
   | A | `crm` | your VPS IP |

3. Connect to the server (hPanel → VPS → **Browser terminal**, or `ssh root@IP`) and run:

   ```bash
   apt-get update && apt-get install -y git
   git clone https://github.com/neofinn/kokal-crm.git && cd kokal-crm
   sudo bash deploy/install.sh crm.kokallogistics.com
   ```

   The repository is private, so `git clone` asks for your GitHub username and a
   [personal access token](https://github.com/settings/tokens) (read access to this repository) as the password.

4. The script installs Docker, creates `deploy/.env` with a strong admin password and encryption key (it prints the
   password once), and starts Kokal behind Caddy, which gets the HTTPS certificate by itself.
   Open **https://crm.kokallogistics.com** and sign in.

Update later with `git pull && cd deploy && docker compose up -d --build`. Data lives in the `kokal-data` Docker
volume. Back it up with `docker compose cp kokal:/app/data ./backup`.

## 2. Mailboxes for outreach

Keep cold email **off `kokallogistics.com` itself**: that is where your invoices and customer email live.
If outreach from it gets marked as spam, that everyday email starts landing in junk too.

* **Best:** register one or two lookalike domains in Hostinger (Kokal → **Domains → Suggest sending domains**
  checks which are free, e.g. `getkokallogistics.com`, `kokallogisticshq.com`). Point their website at your main
  site, and add **Hostinger Email** with 2–3 mailboxes each (`alex@`, `sam@`…).
* **Or** a subdomain such as `outreach.kokallogistics.com`, if your email plan lets you add it as its own email domain.

Domains that use Hostinger nameservers get their MX, SPF and DKIM records automatically. In Kokal, open
**Domains → Add a sending domain**, choose **Hostinger Email**, and press **Check DNS**: it verifies SPF, the three
`hostingermail-a/b/c` DKIM records, MX and DMARC, and checks the domain against spam blocklists. Add the DMARC TXT
record it shows (start with `p=none`).

Then in **Settings → Add account** choose **Hostinger Email**. Kokal fills in `smtp.hostinger.com:465` and
`imap.hostinger.com:993`; enter the mailbox address and password, and press **Test SMTP + IMAP now**.

## 3. Sending safely

* New mailboxes: keep the **Outlook-safe** speed preset with warm-up on (it starts at 10 a day, adds 5 a day, and
  stops at 120 per mailbox). Hostinger also enforces its own per-plan sending limits; Kokal pauses a mailbox if
  the server starts refusing.
* Fill in **Settings → Your company name** and **Postal address**: they go in the email footer, which anti-spam laws
  (CAN-SPAM, GDPR/PECR) require.
* Use **Rotate across all outreach mailboxes** when sending to a whole list.

## Not on a VPS?

Hostinger's shared and cloud hosting plans can run Node.js apps on some plans, but Kokal needs Node.js 22.5 or newer
and a process that keeps running for its send queue and inbox checks. If your plan can't guarantee both, use a VPS.
Any other Docker host works with the same `deploy/` folder.
