#!/usr/bin/env bash
# Kokal's watchdog: runs on the server every 5 minutes (kokal-watchdog.timer, set up by install.sh).
# It keeps the CRM running and tells the CRM's technician what it saw and did, in
# /var/lib/kokal-update/watchdog.json (Settings → Health checks shows it).
# What it does by itself:
#   - starts the app or Caddy when they aren't running, and restarts the app when it stops answering;
#   - looks after Caddy and every site it serves (the CRM and other Kokal apps): HTTPS answers, the app behind
#     each site answers Caddy, certificates renew, settings load. Reloads Caddy when it alone is stuck (once an hour);
#     never edits another app's site file;
#   - frees disk when under 2 GB: old Docker images and build cache, old system logs (never data or volumes);
#   - takes a backup when the last one is more than 36 hours old;
#   - reports every project's container on this server: its CPU and memory share, and what it uses;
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
  if ! answers && running caddy && running kokal && docker compose exec -T caddy wget -q -T 5 -O /dev/null http://kokal:3000/api/brand >/dev/null 2>&1; then
    # The app answers Caddy, so Caddy is the one stuck: reload it rather than restart the app.
    docker compose exec -T caddy caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null 2>&1 || docker compose restart caddy >/dev/null 2>&1
    sleep 5
    answers && did "The CRM answered Caddy but not over HTTPS: reloaded Caddy, and it answers again."
  fi
  if ! answers; then
    docker compose restart kokal >/dev/null 2>&1 && did "Restarted the app: it didn't answer over HTTPS."
    sleep 30
    answers || { HTTPS=down; did "The app still doesn't answer over HTTPS after a restart. Look at: cd $DIR && docker compose logs --tail 100 kokal caddy"; }
  fi
fi

# ---- Caddy and every site it serves (the CRM, and other Kokal apps such as Kokal TMS in /etc/kokal/caddy-sites).
# Caddy is the front door: each site must answer over HTTPS, reach its app, and keep a valid certificate.
# The watchdog never edits another app's site file and never restarts Caddy while its settings don't load
# (a running Caddy keeps its last good settings; a restart would take every site down).
SITES_DIR="${KOKAL_CADDY_SITES:-/etc/kokal/caddy-sites}"
CADDY_CONF=unknown; CADDY_ERR=""; SITES_JSON=""
hourly() { local f="$ST/said-${1//[^a-zA-Z0-9.-]/_}"; [ -n "$(find "$f" -mmin -60 2>/dev/null)" ] && return 1; touch "$f"; }   # say it once an hour
fixed_caddy() { [ -z "$(find "$ST/caddy-fixed" -mmin -60 2>/dev/null)" ]; }   # one Caddy fix an hour
reach() {   # can Caddy reach this app? (an HTTP error still means it answered)
  local out; out="$(docker compose exec -T caddy wget -q -T 5 -O /dev/null "http://$1/" 2>&1)" && return 0
  printf '%s' "$out" | grep -qi 'server returned error'
}
site_ok() {   # the site answers over HTTPS on this server (5xx from Caddy means the app behind it doesn't)
  local code; code="$(curl -ksS -m 10 -o /dev/null -w '%{http_code}' --resolve "$1:443:127.0.0.1" "https://$1/" 2>/dev/null)" || return 1
  ! [[ "$code" =~ ^(000|502|503|504)$ ]]
}
cert_days() {
  local end; end="$(timeout 10 openssl s_client -connect 127.0.0.1:443 -servername "$1" </dev/null 2>/dev/null | openssl x509 -noout -enddate 2>/dev/null | cut -d= -f2)"
  [ -n "$end" ] && echo $(( ( $(date -d "$end" +%s) - $(date +%s) ) / 86400 ))
}
if running caddy; then
  if docker compose exec -T caddy caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile >"$ST/caddy-validate.log" 2>&1; then CADDY_CONF=ok
  else
    CADDY_CONF=invalid
    CADDY_ERR="$(grep -iv '^\s*$' "$ST/caddy-validate.log" | grep -i 'error\|invalid\|unrecognized' | tail -1 | cut -c1-200)"
    hourly caddy-conf && did "Caddy's settings don't load: ${CADDY_ERR:-see docker compose exec caddy caddy validate --config /etc/caddy/Caddyfile}. Caddy keeps its last good settings; fix the site file in $SITES_DIR before restarting it."
  fi
  # Every site: the CRM first, then each site file's hosts with the app it proxies to.
  LIST="$DOMAIN kokal:3000"
  for f in "$SITES_DIR"/*.caddy; do
    [ -f "$f" ] || continue
    up="$(sed -n 's/^\s*reverse_proxy\s\+\([^ {]*\).*/\1/p' "$f" | head -1)"
    for h in $(grep -E '^[^#[:space:]][^{]*\{' "$f" | sed 's/{.*//; s/,/ /g'); do
      [[ "$h" == *'$'* || "$h" == *'('* ]] && continue
      LIST="$LIST
${h#https://} ${up:-none}"
    done
  done
  while read -r host up; do
    [ -n "$host" ] || continue
    HS=ok; US=ok; DAYS=""
    site_ok "$host" || HS=down
    if [ "$up" != none ]; then reach "$up" || US=down; fi
    if [ "$HS" = down ]; then
      if [ "$US" = down ]; then
        # The app behind the site doesn't answer. The CRM is ours to restart; another app is reported only.
        [ "$host" = "$DOMAIN" ] || ! hourly "app-$host" || did "$host: Caddy can't reach its app ($up). That app's own server needs a look."
      elif [ "$CADDY_CONF" = ok ] && fixed_caddy; then
        touch "$ST/caddy-fixed"
        docker compose exec -T caddy caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null 2>&1 || docker compose restart caddy >/dev/null 2>&1
        sleep 5
        if site_ok "$host"; then HS=ok; did "$host didn't answer over HTTPS though its app did: reloaded Caddy, and it answers again."
        else did "$host doesn't answer over HTTPS though its app does, even after reloading Caddy. Look at: cd $DIR && docker compose logs --tail 100 caddy"; fi
      fi
    fi
    DAYS="$(cert_days "$host")"
    if [ -n "$DAYS" ] && [ "$DAYS" -lt 7 ] && [ "$CADDY_CONF" = ok ] && [ -z "$(find "$ST/caddy-renew" -mmin -1440 2>/dev/null)" ]; then
      touch "$ST/caddy-renew"
      docker compose exec -T caddy caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile --force >/dev/null 2>&1
      did "The HTTPS certificate of $host runs out in $DAYS days: reloaded Caddy so it renews. Renewal needs ports 80 and 443 open and the name pointing at this server."
    fi
    SITES_JSON="$SITES_JSON{\"host\":\"$host\",\"https\":\"$HS\",\"app\":\"$US\",\"cert_days\":${DAYS:-null}},"
  done <<< "$LIST"
fi
CADDY_ERR="${CADDY_ERR//\\/\\\\}"; CADDY_ERR="${CADDY_ERR//\"/\\\"}"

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

# ---- every project's container on this server: its share (CPU, memory) and what it uses now
CONTAINERS="$(docker stats --no-stream --format '{{.Name}}|{{.CPUPerc}}|{{.MemUsage}}|{{.MemPerc}}' 2>/dev/null | while IFS='|' read -r n c m p; do
  [ -n "$n" ] || continue
  nano="$(docker inspect -f '{{.HostConfig.NanoCpus}}' "$n" 2>/dev/null || echo 0)"
  cpus="$(awk -v x="${nano:-0}" 'BEGIN {printf (x > 0 ? "%.2f" : "0"), x / 1e9}')"
  printf '{"name":"%s","cpu_pct":"%s","mem":"%s","mem_pct":"%s","cpus":%s},' "${n//\"/}" "${c//\"/}" "${m//\"/}" "${p//\"/}" "$cpus"
done)"

# ---- tell the CRM
touch "$LOG"; tail -n 50 "$LOG" > "$LOG.tmp" && mv "$LOG.tmp" "$LOG"
ACTIONS="$(tail -n 20 "$LOG" | while IFS='|' read -r at text; do
  text="${text//\\/\\\\}"; text="${text//\"/\\\"}"; printf '{"at":"%s","text":"%s"},' "$at" "$text"; done)"
printf '{"at":"%s","checks":{"app":"%s","https":"%s","port25_in":"%s","port25_out":"%s","port25_out_app":"%s","firewall":"%s","fw_routed":"%s","disk_free_mb":%s,"backup_age_hours":%s},"caddy":{"config":"%s","error":"%s","sites":[%s]},"containers":[%s],"actions":[%s]}\n' \
  "$(now)" "$APP" "$HTTPS" "$P25IN" "$P25OUT" "$P25APP" "$FW" "$FWR" "${FREE_MB:-0}" "$AGE_H" "$CADDY_CONF" "$CADDY_ERR" "${SITES_JSON%,}" "${CONTAINERS%,}" "${ACTIONS%,}" > "$ST/watchdog.json.tmp" && mv "$ST/watchdog.json.tmp" "$ST/watchdog.json"
