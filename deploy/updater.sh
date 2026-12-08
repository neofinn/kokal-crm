#!/usr/bin/env bash
# Kokal's updater, run on the server by systemd (install.sh sets it up):
#   kokal-update.timer  every night at 03:30: updates when a newer version is out, unless auto-updates are off
#   kokal-update.path   when an admin presses "Update now" or "Check for updates" in the CRM
# The CRM and this script talk through files in /var/lib/kokal-update (the app sees it as /app/update):
#   request      from the CRM: "update" or "check"
#   auto         from the CRM: 1 (update every night, the default) or 0
#   status.json  from here: the branch, the version installed, the newest version, how the last run went
#   last.log     the last update's output
# Every update goes through get.sh, which takes a backup first and keeps deploy/.env and the data.
set -uo pipefail
DIR="${KOKAL_DIR:-/opt/kokal-crm}"
ST="${KOKAL_UPDATE_DIR:-/var/lib/kokal-update}"
REPO="${KOKAL_REPO:-neofinn/kokal-crm}"
GITHUB_API="${KOKAL_GITHUB_API:-https://api.github.com}"
mkdir -p "$ST"
REF="$(grep -E '^KOKAL_REF=' "$DIR/deploy/.env" 2>/dev/null | head -1 | cut -d= -f2-)"; REF="${REF:-main}"
MODE="${1:-}"
if [ -z "$MODE" ]; then
  MODE="$(tr -dc a-z < "$ST/request" 2>/dev/null || true)"
  rm -f "$ST/request"
  [ -n "$MODE" ] || MODE=nightly
fi
INSTALLED="$(tr -dc 0-9a-f < "$DIR/VERSION" 2>/dev/null || true)"
LATEST=""
status() {   # state, message (plain text, no quotes)
  printf '{"ref":"%s","installed":"%s","latest":"%s","state":"%s","message":"%s","at":"%s"}\n' \
    "$REF" "$INSTALLED" "$LATEST" "$1" "$2" "$(date -u +%FT%TZ)" > "$ST/status.json.tmp" && mv "$ST/status.json.tmp" "$ST/status.json"
}

LATEST="$(curl -fsS --max-time 20 -H 'Accept: application/vnd.github.sha' "$GITHUB_API/repos/$REPO/commits/$REF" 2>/dev/null || true)"
if ! [[ "$LATEST" =~ ^[0-9a-f]{40}$ ]]; then
  LATEST=""; status failed "Could not reach GitHub to look for a new version. Try again later."; exit 1
fi
if [ "$MODE" = check ] || { [ "$MODE" = nightly ] && [ "$(tr -dc 01 < "$ST/auto" 2>/dev/null || true)" = 0 ]; }; then
  status idle ""; exit 0
fi
if [ "$LATEST" = "$INSTALLED" ]; then status idle ""; exit 0; fi

status updating ""
cp "$DIR/get.sh" "$ST/get.sh"   # get.sh replaces $DIR while it runs
if KOKAL_REF="$REF" KOKAL_SHA="$LATEST" KOKAL_DIR="$DIR" bash "$ST/get.sh" > "$ST/last.log" 2>&1; then
  INSTALLED="$LATEST"; status done ""
else
  INSTALLED="$(tr -dc 0-9a-f < "$DIR/VERSION" 2>/dev/null || true)"
  status failed "The update did not finish. Details are in /var/lib/kokal-update/last.log on the server."
fi
rm -f "$ST/get.sh"
