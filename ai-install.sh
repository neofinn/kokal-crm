#!/usr/bin/env bash
# Install Kokal CRM with an AI agent, in one line:
#
#   curl -fsSL https://raw.githubusercontent.com/neofinn/kokal-crm/main/ai-install.sh | sudo bash -s crm.yourcompany.com
#
# It downloads the code to /opt/kokal-crm, installs an AI coding agent if there is none, and starts it with
# the installation task. The agent checks the server and your DNS, runs the installer, checks that it works
# and gives you the setup code. You sign in to the agent once and approve each command it runs.
#
# Choose the agent with a second word (default: claude):
#   ... | sudo bash -s crm.yourcompany.com claude     Claude Code (needs a Claude account)
#   ... | sudo bash -s crm.yourcompany.com codex      OpenAI Codex CLI (needs a ChatGPT account or OpenAI key)
#   KOKAL_REF=<branch or tag>   another version (default: main);  KOKAL_DIR=<folder>  default /opt/kokal-crm
set -euo pipefail

REPO="neofinn/kokal-crm"
REF="${KOKAL_REF:-main}"
DIR="${KOKAL_DIR:-/opt/kokal-crm}"
say() { printf '\n\033[1m%s\033[0m\n' "$*"; }

[ "$(id -u)" = 0 ] || { echo "Run it as root: add sudo before bash, e.g.  curl -fsSL ... | sudo bash -s crm.yourcompany.com"; exit 1; }
command -v apt-get >/dev/null || { echo "This installer is for Ubuntu or Debian."; exit 1; }
[ -r /dev/tty ] || { echo "Run this in an interactive terminal (ssh into the server): the agent needs you to answer it."; exit 1; }

# ---- The CRM's address, and which agent
CRM="${1:-}"
AGENT="${2:-}"
if [ -z "$CRM" ]; then read -rp "Address for the CRM (e.g. crm.yourcompany.com): " CRM </dev/tty; fi
CRM="$(echo "$CRM" | tr 'A-Z' 'a-z' | sed -E 's#^https?://##; s#/.*##')"
[[ "$CRM" =~ ^([a-z0-9-]+\.)+[a-z]{2,}$ ]] || { echo "\"$CRM\" is not a domain name."; exit 1; }
DOMAIN="${CRM#*.}"
if [ -z "$AGENT" ]; then
  if command -v claude >/dev/null 2>&1 || [ -x "$HOME/.local/bin/claude" ]; then AGENT=claude
  elif command -v codex >/dev/null 2>&1; then AGENT=codex
  else AGENT=claude; fi
fi
case "$AGENT" in claude|codex) ;; *) echo "Unknown agent \"$AGENT\": use claude or codex."; exit 1 ;; esac

# ---- 1. The code (same download as get.sh; an existing install keeps its settings)
say "1/3  Downloading Kokal CRM to $DIR"
apt-get update -qq && apt-get install -y -qq curl tar ca-certificates >/dev/null
curl -fsSL "https://raw.githubusercontent.com/$REPO/$REF/get.sh" | KOKAL_REF="$REF" KOKAL_DIR="$DIR" KOKAL_DOWNLOAD_ONLY=1 bash

# ---- 2. The agent
say "2/3  Getting the AI agent ($AGENT)"
export PATH="$HOME/.local/bin:/usr/local/bin:$PATH"
if [ "$AGENT" = claude ]; then
  command -v claude >/dev/null 2>&1 || curl -fsSL https://claude.ai/install.sh | bash
  command -v claude >/dev/null 2>&1 || { echo "Claude Code didn't install. See https://code.claude.com/docs/en/setup"; exit 1; }
else
  if ! command -v codex >/dev/null 2>&1; then
    if ! command -v npm >/dev/null 2>&1 || [ "$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)" -lt 22 ]; then
      curl -fsSL https://deb.nodesource.com/setup_22.x | bash - >/dev/null && apt-get install -y -qq nodejs >/dev/null
    fi
    npm install -g @openai/codex >/dev/null
  fi
  command -v codex >/dev/null 2>&1 || { echo "Codex didn't install. See https://github.com/openai/codex"; exit 1; }
fi

# ---- 3. Start it with the task
PROMPT="$(sed -e "s#{{CRM}}#$CRM#g; s#{{DOMAIN}}#$DOMAIN#g; s#{{DIR}}#$DIR#g" "$DIR/deploy/ai-install-prompt.txt")"
say "3/3  Starting $AGENT in $DIR"
cat <<EOF
  It will check this server, tell you which DNS records are missing, install the CRM at https://$CRM
  and give you the setup code. Sign in if it asks, then read and approve each command.
  To leave the agent: type /exit (or press Ctrl+C twice).
EOF
cd "$DIR"
exec "$AGENT" "$PROMPT" </dev/tty
