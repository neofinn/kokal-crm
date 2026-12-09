#!/usr/bin/env bash
# Install or update Kokal CRM straight from GitHub, in one line:
#
#   curl -fsSL https://raw.githubusercontent.com/neofinn/kokal-crm/main/get.sh | sudo bash -s crm.yourcompany.com
#
# It downloads the latest code to /opt/kokal-crm and runs the installer. Run the same line again later
# to update: your settings (deploy/.env) and data are kept, and a backup is taken first.
#   KOKAL_REF=<branch or tag>   install another version (default: main). Kept: later updates follow it.
#   KOKAL_SHA=<commit>          install this exact commit of KOKAL_REF (the updater uses this)
#   KOKAL_DIR=<folder>          install somewhere else (default: /opt/kokal-crm)
#   KOKAL_SETUP_CODE=<code>     the first-run setup code to use, for unattended installs (default: a new random one)
#   KOKAL_DOWNLOAD_ONLY=1       only download the code (ai-install.sh uses this, then lets an AI agent install)
set -euo pipefail
# All of it runs inside main(), so bash has read the whole script before any of it runs. With
# "curl ... | bash" the rest of the script would otherwise still be in the pipe, where a command
# that reads its input (docker compose exec, in the backup) could swallow it.
main() {
  REPO="neofinn/kokal-crm"
  DIR="${KOKAL_DIR:-/opt/kokal-crm}"
  # An update follows the branch this server was installed from, unless another is given.
  [ -z "${KOKAL_REF:-}" ] && [ -f "$DIR/deploy/.env" ] && KOKAL_REF="$(grep -E '^KOKAL_REF=' "$DIR/deploy/.env" | head -1 | cut -d= -f2- || true)"
  REF="${KOKAL_REF:-main}"

  [ "$(id -u)" = 0 ] || { echo "Run it as root: add sudo before bash, e.g.  curl -fsSL ... | sudo bash -s crm.yourcompany.com"; exit 1; }
  command -v apt-get >/dev/null || { echo "This installer is for Ubuntu or Debian."; exit 1; }
  command -v curl >/dev/null && command -v tar >/dev/null || { apt-get update -qq && apt-get install -y -qq curl tar >/dev/null; }

  # The exact version (commit) to install, so the CRM knows which one it runs and when a newer one is out.
  SHA="${KOKAL_SHA:-$(curl -fsS --max-time 20 -H 'Accept: application/vnd.github.sha' "https://api.github.com/repos/$REPO/commits/$REF" 2>/dev/null || true)}"
  [[ "$SHA" =~ ^[0-9a-f]{40}$ ]] || SHA=""

  echo "Downloading Kokal CRM ($REF${SHA:+, ${SHA:0:7}}) from github.com/$REPO…"
  TMP="$(mktemp -d)"
  trap 'rm -rf "$TMP"' EXIT
  curl -fsSL "https://codeload.github.com/$REPO/tar.gz/${SHA:-$REF}" | tar -xz -C "$TMP"
  NEW="$(find "$TMP" -mindepth 1 -maxdepth 1 -type d | head -1)"
  [ -f "$NEW/deploy/install.sh" ] || { echo "The download doesn't look like Kokal CRM. Check KOKAL_REF."; exit 1; }

  if [ -d "$DIR" ]; then
    echo "Updating the copy in $DIR (settings and data are kept)…"
    # Your settings and secrets first, so nothing can lose them; then a backup of the data.
    [ -f "$DIR/deploy/.env" ] && cp -p "$DIR/deploy/.env" "$TMP/.env.keep"
    [ -x /usr/local/bin/kokal-backup ] && { /usr/local/bin/kokal-backup </dev/null || echo "Backup failed; continuing."; }
    rm -rf "$DIR.old" && mv "$DIR" "$DIR.old"
  fi
  mkdir -p "$(dirname "$DIR")"
  mv "$NEW" "$DIR"
  [ -f "$TMP/.env.keep" ] && cp -p "$TMP/.env.keep" "$DIR/deploy/.env"
  [ -n "$SHA" ] && echo "$SHA" > "$DIR/VERSION"
  export KOKAL_REF="$REF"
  rm -rf "$DIR.old"

  if [ "${KOKAL_DOWNLOAD_ONLY:-}" = 1 ]; then echo "Code is in $DIR"; exit 0; fi
  exec bash "$DIR/deploy/install.sh" "$@"
}
main "$@"
