#!/usr/bin/env bash
# Copies every nightly backup to a standby server too, so the CRM can be brought up there if this server fails.
# Run on the main server (the one running the CRM):
#   sudo bash offsite.sh <standby server IP> [ssh port]   make a key, save the setting, print the line for the standby
#   sudo bash offsite.sh test                            copy the backups now and say if it worked
#   sudo bash offsite.sh off                             stop copying (copies already there stay)
# On the standby server, deploy/standby.sh gives this key one folder and nothing else.
set -euo pipefail
CONF="${KOKAL_OFFSITE_CONF:-/etc/kokal/offsite}"
KEY="${KOKAL_OFFSITE_KEY:-/root/.ssh/kokal_offsite}"
HERE="$(cd "$(dirname "$0")" && pwd)"
case "${1:-}" in
  ""|-h|--help) sed -n '2,8p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
  off) rm -f "$CONF"; echo "Stopped copying backups to the standby server. Copies already there stay."; exit 0 ;;
  test)
    [ -f "$CONF" ] || { echo "No standby server set. Run: sudo bash $0 <standby server IP>"; exit 1; }
    KOKAL_DIR="$HERE" bash "$HERE/backup.sh" ;;
  *)
    HOST="$1"; PORT="${2:-22}"
    [[ "$HOST" =~ ^[A-Za-z0-9.:-]+$ ]] || { echo "That doesn't look like a server address: $HOST"; exit 1; }
    command -v rsync >/dev/null || { apt-get update -qq && apt-get install -y -qq rsync >/dev/null; }
    mkdir -p "$(dirname "$KEY")" "$(dirname "$CONF")"; chmod 700 "$(dirname "$KEY")"
    [ -f "$KEY" ] || ssh-keygen -q -t ed25519 -N '' -C "kokal-backup@$(hostname)" -f "$KEY"
    printf 'OFFSITE_HOST=%s\nOFFSITE_PORT=%s\nOFFSITE_USER=kokal-backup\nOFFSITE_KEY=%s\n' "$HOST" "$PORT" "$KEY" > "$CONF"
    chmod 600 "$CONF"
    echo "Saved: nightly backups will also go to $HOST."
    echo
    echo "Now, on the standby server ($HOST), run this as root (one line):"
    echo
    echo "  curl -fsSL https://raw.githubusercontent.com/neofinn/kokal-crm/main/deploy/standby.sh | sudo bash -s -- \"$(cat "$KEY.pub")\""
    echo
    echo "Then, back here: sudo bash $0 test" ;;
esac
