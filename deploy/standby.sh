#!/usr/bin/env bash
# Makes this server a standby for a Kokal CRM: it receives the main server's nightly backups and can bring
# the CRM up from the newest one (deploy/restore.sh). It doesn't run the CRM until then: two CRMs would send
# the same emails twice. Run as root:
#   sudo bash standby.sh "<the key line offsite.sh printed on the main server>"
# The key can only copy files into /srv/kokal-standby/copies (rrsync): no shell, no other folder.
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "Run it as root: sudo bash $0 \"<key>\""; exit 1; }
KEYLINE="${1:-}"
[[ "$KEYLINE" =~ ^ssh-(ed25519|rsa)\ [A-Za-z0-9+/=]+ ]] || { echo "Give the key line that offsite.sh printed on the main server (it starts with ssh-ed25519)."; exit 1; }
ROOT="${KOKAL_STANDBY_DIR:-/srv/kokal-standby}"
command -v rsync >/dev/null || { apt-get update -qq && apt-get install -y -qq rsync >/dev/null; }
RRSYNC="$(command -v rrsync || ls /usr/share/doc/rsync/scripts/rrsync 2>/dev/null || true)"
[ -n "$RRSYNC" ] || { echo "rrsync wasn't found (it comes with rsync 3.2 or newer)."; exit 1; }
id kokal-backup >/dev/null 2>&1 || useradd --system --home-dir "$ROOT" --shell /bin/sh kokal-backup
install -d -o kokal-backup -g kokal-backup -m 700 "$ROOT" "$ROOT/.ssh" "$ROOT/copies"
AUTH="$ROOT/.ssh/authorized_keys"
touch "$AUTH"
grep -qF "$(echo "$KEYLINE" | awk '{print $2}')" "$AUTH" || echo "command=\"$RRSYNC $ROOT/copies\",restrict $KEYLINE" >> "$AUTH"
chown kokal-backup:kokal-backup "$AUTH"; chmod 600 "$AUTH"
command -v ufw >/dev/null && ufw allow 22/tcp >/dev/null 2>&1 || true
echo "This server is a standby now. The main server's backups arrive in $ROOT/copies every night."
echo "If the main server fails: sudo bash restore.sh   (from the Kokal CRM folder, deploy/restore.sh)"
