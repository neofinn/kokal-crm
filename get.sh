#!/usr/bin/env bash
# Install or update Kokal CRM straight from GitHub, in one line:
#
#   curl -fsSL https://raw.githubusercontent.com/neofinn/kokal-crm/main/get.sh | sudo bash -s crm.yourcompany.com
#
# It downloads the latest code to /opt/kokal-crm and runs the installer. Run the same line again later
# to update: your settings (deploy/.env) and data are kept, and a backup is taken first.
#   KOKAL_REF=<branch or tag>   install another version (default: main)
#   KOKAL_DIR=<folder>          install somewhere else (default: /opt/kokal-crm)
#   KOKAL_SETUP_CODE=<code>     the first-run setup code to use, for unattended installs (default: a new random one)
#   KOKAL_DOWNLOAD_ONLY=1       only download the code (ai-install.sh uses this, then lets an AI agent install)
set -euo pipefail

REPO="neofinn/kokal-crm"
REF="${KOKAL_REF:-main}"
DIR="${KOKAL_DIR:-/opt/kokal-crm}"

[ "$(id -u)" = 0 ] || { echo "Run it as root: add sudo before bash, e.g.  curl -fsSL ... | sudo bash -s crm.yourcompany.com"; exit 1; }
command -v apt-get >/dev/null || { echo "This installer is for Ubuntu or Debian."; exit 1; }
command -v curl >/dev/null && command -v tar >/dev/null || { apt-get update -qq && apt-get install -y -qq curl tar >/dev/null; }

echo "Downloading Kokal CRM ($REF) from github.com/$REPO…"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
curl -fsSL "https://codeload.github.com/$REPO/tar.gz/$REF" | tar -xz -C "$TMP"
NEW="$(find "$TMP" -mindepth 1 -maxdepth 1 -type d | head -1)"
[ -f "$NEW/deploy/install.sh" ] || { echo "The download doesn't look like Kokal CRM. Check KOKAL_REF."; exit 1; }

if [ -d "$DIR" ]; then
  echo "Updating the copy in $DIR (settings and data are kept)…"
  [ -x /usr/local/bin/kokal-backup ] && { /usr/local/bin/kokal-backup || echo "Backup failed; continuing."; }
  [ -f "$DIR/deploy/.env" ] && cp -p "$DIR/deploy/.env" "$TMP/.env.keep"
  rm -rf "$DIR.old" && mv "$DIR" "$DIR.old"
fi
mkdir -p "$(dirname "$DIR")"
mv "$NEW" "$DIR"
[ -f "$TMP/.env.keep" ] && cp -p "$TMP/.env.keep" "$DIR/deploy/.env"
rm -rf "$DIR.old"

if [ "${KOKAL_DOWNLOAD_ONLY:-}" = 1 ]; then echo "Code is in $DIR"; exit 0; fi
exec bash "$DIR/deploy/install.sh" "$@"
