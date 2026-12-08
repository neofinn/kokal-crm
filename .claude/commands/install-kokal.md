---
description: Install Kokal CRM on this server (checks, DNS, installer, verification, setup code)
argument-hint: crm.yourcompany.com
---
Install Kokal CRM on this server from this folder.

The CRM's address is: $ARGUMENTS
If no address was given, ask me for it first, e.g. crm.yourcompany.com.

Read `deploy/ai-install-prompt.txt` and follow it exactly. Fill in its placeholders:
- `{{CRM}}`: the address;
- `{{DOMAIN}}`: the address without its first part (crm.yourcompany.com → yourcompany.com);
- `{{DIR}}`: this folder's full path.

Also follow AGENTS.md.
