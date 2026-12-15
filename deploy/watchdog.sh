#!/usr/bin/env bash
# Kokal's watchdog: runs on the server every 5 minutes (kokal-watchdog.timer, set up by install.sh).
# It keeps the CRM running and tells the CRM's technician what it saw and did, in
# /var/lib/kokal-update/watchdog.json (Settings → Health checks shows it).
# What it does by itself:
#   - starts the app or Caddy when they aren't running, and restarts the app when it stops answering;
#   - frees disk when under 2 GB: old Docker images and build cache, old system logs (never data or volumes);
#   - takes a backup when the last one is more than 36 hours old;
#   - restarts Docker (at most once an hour) when the server reaches port 25 but the CRM's container can't.
# What it only reports: the firewall being off, outgoing port 25 being blocked.
set -uo pipefail
DIR="${KOKAL_DIR:-/opt/kokal-crm}/deploy"
ST="${KOKAL_UPDATE_DIR:-/var/lib/kokal-update}"
LOG="$ST/watchdog.log"
mkdir -p "$ST"
cd "$DIR" 2>/dev/null || exit 0
# An update is running: leave it alone.
[ -f "$ST/request" ] && exit 0
grep -q '"state":"updating"' "$ST/status.json" 2>/dev/null && exit 0

DOMAIN="$(grep -E '^DOMAIN=' .env 2>/dev/null | head -1 | cut -d= -f2-)"
now() { date -u +%FT%TZ; }
did() { printf '%s|%s\n' "$(now)" "$1" >> "$LOG"; }
running() { [ "$(docker compose ps --status running --services 2>/dev/null | grep -cx "$1")" = 1 ]; }
answers() { [ -n "$DOMAIN" ] && curl -kfsS -m 10 -o /dev/null --resolve "$DOMAIN:443:127.0.0.1" "https://$DOMAIN/api/brand"; }

# ---- the app and Caddy
APP=ok; HTTPS=ok
for svc in kokal caddy; do
  if ! running "$svc"; then
    docker compose up -d "$svc" >/dev/null 2>&1 && did "Started $svc, which wasn't running." || did "Couldn't start $svc."
    sleep 10
  fi
done
running kokal || APP=down
if ! answers; then
  sleep 20
  if ! answers; then
    docker compose restart kokal >/dev/null 2>&1 && did "Restarted the app: it didn't answer over HTTPS."
    sleep 30
    answers || { HTTPS=down; did "The app still doesn't answer over HTTPS after a restart. Look at: cd $DIR && docker compose logs --tail 100 kokal caddy"; }
  fi
fi

# ---- port 25 in (replies) and out (sending)
P25IN=ok; ss -ltn 2>/dev/null | grep -q ':25 ' || P25IN=closed
if [ "$P25IN" = closed ] && running kokal; then
  docker compose restart kokal >/dev/null 2>&1 && did "Port 25 wasn't listening: restarted the app."
fi
P25OUT=ok
timeout 8 bash -c '</dev/tcp/gmail-smtp-in.l.google.com/25' 2>/dev/null || timeout 8 bash -c '</dev/tcp/outlook-com.olc.protection.outlook.com/25' 2>/dev/null || P25OUT=blocked
# The CRM sends from inside its container, which can be cut off while the server itself is fine
# (a firewall that drops Docker's forwarded traffic). Check from where the email really leaves.
P25APP=unknown
if [ "$APP" = ok ]; then
  P25APP="$(docker compose exec -T kokal node -e "
const tries=['gmail-smtp-in.l.google.com','outlook-com.olc.protection.outlook.com'];let left=tries.length;
for(const h of tries){const s=require('net').connect(25,h);s.setTimeout(8000);
s.on('connect',()=>{console.log('ok');process.exit(0)});
const no=()=>{s.destroy();if(--left===0){console.log('blocked');process.exit(0)}};s.on('error',no);s.on('timeout',no);}
" 2>/dev/null | tr -dc a-z)"
  [ -n "$P25APP" ] || P25APP=unknown
fi
# The server reaches port 25 but the container can't: Docker's own network rules are usually gone
# (a firewall reload can drop them). Restarting Docker puts them back. At most once an hour.
p25app() { docker compose exec -T kokal node -e "
const s=require('net').connect(25,'gmail-smtp-in.l.google.com');s.setTimeout(8000);
s.on('connect',()=>{console.log('ok');process.exit(0)});const no=()=>{console.log('blocked');process.exit(0)};s.on('error',no);s.on('timeout',no);
" 2>/dev/null | tr -dc a-z; }
if [ "$P25OUT" = ok ] && [ "$P25APP" = blocked ] && [ -z "$(find "$ST/docker-restarted" -mmin -60 2>/dev/null)" ]; then
  touch "$ST/docker-restarted"
  if systemctl restart docker >/dev/null 2>&1; then
    docker compose up -d >/dev/null 2>&1
    for _ in 1 2 3 4 5 6; do answers && break; sleep 10; done
    P25APP="$(p25app)"; [ -n "$P25APP" ] || P25APP=unknown
    if [ "$P25APP" = ok ]; then did "The CRM couldn't reach port 25 though the server could: restarted Docker, and sending works again."
    else did "The CRM couldn't reach port 25 though the server could. Restarting Docker didn't fix it. Run: sudo ufw default allow routed && sudo ufw reload"; fi
  else did "The CRM couldn't reach port 25 though the server could, and Docker didn't restart. Run: sudo systemctl restart docker"; fi
fi

# ---- disk
FREE_MB="$(df -Pm / | awk 'NR==2 {print $4}')"
if [ "${FREE_MB:-0}" -lt 2048 ]; then
  docker image prune -af --filter until=72h >/dev/null 2>&1
  docker builder prune -af >/dev/null 2>&1
  journalctl --vacuum-size=200M >/dev/null 2>&1
  AFTER="$(df -Pm / | awk 'NR==2 {print $4}')"
  did "Disk was low (${FREE_MB} MB free): removed old Docker images, build cache and old logs. Now ${AFTER} MB free."
  FREE_MB="$AFTER"
fi

# ---- backups
LAST="$(ls -1dt /var/backups/kokal/kokal-* 2>/dev/null | head -1)"
AGE_H=999
[ -n "$LAST" ] && AGE_H=$(( ( $(date +%s) - $(stat -c %Y "$LAST") ) / 3600 ))
if [ "$AGE_H" -gt 36 ] && [ "$APP" = ok ] && [ -x /usr/local/bin/kokal-backup ]; then
  /usr/local/bin/kokal-backup >/var/log/kokal-backup.log 2>&1 && did "Took a backup: the last one was more than 36 hours old." || did "A backup failed. See /var/log/kokal-backup.log"
fi

# ---- firewall
FW=unknown
FWR=unknown
if command -v ufw >/dev/null 2>&1; then
  ufw status 2>/dev/null | grep -q 'Status: active' && FW=active || FW=inactive
  # "deny (routed)" can cut the CRM's container off from the internet; "allow (routed)" can't.
  FWR="$(ufw status verbose 2>/dev/null | sed -n 's/.*, \([a-z]*\) (routed).*/\1/p' | head -1)"; [ -n "$FWR" ] || FWR=unknown
fi

# ---- tell the CRM
touch "$LOG"; tail -n 50 "$LOG" > "$LOG.tmp" && mv "$LOG.tmp" "$LOG"
ACTIONS="$(tail -n 20 "$LOG" | while IFS='|' read -r at text; do
  text="${text//\\/\\\\}"; text="${text//\"/\\\"}"; printf '{"at":"%s","text":"%s"},' "$at" "$text"; done)"
printf '{"at":"%s","checks":{"app":"%s","https":"%s","port25_in":"%s","port25_out":"%s","port25_out_app":"%s","firewall":"%s","fw_routed":"%s","disk_free_mb":%s,"backup_age_hours":%s},"actions":[%s]}\n' \
  "$(now)" "$APP" "$HTTPS" "$P25IN" "$P25OUT" "$P25APP" "$FW" "$FWR" "${FREE_MB:-0}" "$AGE_H" "${ACTIONS%,}" > "$ST/watchdog.json.tmp" && mv "$ST/watchdog.json.tmp" "$ST/watchdog.json"
