---
mode: agent
description: Install Kokal CRM on this server (checks, DNS, installer, verification, setup code)
---
Install Kokal CRM on this server from this workspace folder.

The CRM's address is: ${input:crm:crm.yourcompany.com}

Read `deploy/ai-install-prompt.txt` and follow it exactly. Fill in its placeholders:
- `{{CRM}}`: the address;
- `{{DOMAIN}}`: the address without its first part (crm.yourcompany.com → yourcompany.com);
- `{{DIR}}`: this workspace folder's full path.

Also follow AGENTS.md. Run the commands in the terminal on the server, not on my computer.
