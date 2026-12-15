#!/usr/bin/env bash
# Server commands the CRM may ask for: its technician, or an admin in Settings → Health checks.
# A fixed list, never a free shell: the CRM writes "<id> <command> [args]" to /var/lib/kokal-update/command,
# systemd (kokal-command.path) runs this script as root, and the result goes to commands.jsonl.
# Anything not on the list, or with odd arguments, is refused. Nothing here deletes data, turns the firewall
# off, opens ports, or changes sending speed or warm-up.
set -uo pipefail
DIR="${KOKAL_DIR:-/opt/kokal-crm}/deploy"
ST="${KOKAL_UPDATE_DIR:-/var/lib/kokal-update}"
REQ="$ST/command"
[ -f "$REQ" ] || exit 0
LINE="$(head -c 300 "$REQ" | head -1)"; rm -f "$REQ"
read -r ID NAME A1 A2 _ <<< "$LINE"
[[ "$ID" =~ ^[a-z0-9]{6,32}$ ]] || exit 0
cd "$DIR" 2>/dev/null || exit 0
OUT="$(mktemp)"; trap 'rm -f "$OUT"' EXIT
STARTED="$(date -u +%FT%TZ)"
mx() { for h in gmail-smtp-in.l.google.com outlook-com.olc.protection.outlook.com mx2-us1.ppe-hosted.com; do printf '%-42s ' "$h"; "$@" "$h"; done; }
run() {
  case "$NAME" in
    restart-app)    docker compose restart kokal && echo "The CRM restarted." ;;
    reload-caddy)
      if docker compose exec -T caddy caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile; then
        docker compose exec -T caddy caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile && echo "Caddy reloaded its settings."
      else echo "Caddy's settings don't load, so it wasn't reloaded. Fix the site file named above first."; return 1; fi ;;
    restart-docker) systemctl restart docker && docker compose up -d && echo "Docker restarted and the CRM is up." ;;
    fix-docker-network)
      ufw status 2>/dev/null | grep -q 'Status: active' || { echo "The firewall is off: nothing to change here."; return 0; }
      ufw default allow routed && ufw reload && systemctl restart docker && docker compose up -d \
        && echo "Docker's containers may reach the internet again (routed traffic allowed; the firewall stays on and no port was opened)." ;;
    port25-test)
      echo "From the server:"; mx bash -c 'timeout 8 bash -c "</dev/tcp/$0/25" 2>/dev/null && echo OK || echo BLOCKED'
      echo; echo "From inside the CRM:"
      mx bash -c 'docker compose exec -T kokal node -e "const s=require(\"net\").connect(25,process.argv[1]);s.setTimeout(8000);s.on(\"connect\",()=>{console.log(\"OK\");process.exit(0)});const no=()=>{console.log(\"BLOCKED\");process.exit(0)};s.on(\"error\",no);s.on(\"timeout\",no)" "$0" </dev/null' ;;
    backup-now)     KOKAL_DIR="$DIR" bash "$DIR/backup.sh" ;;
    free-disk)
      df -h / | awk 'NR==2 {print "Before: "$4" free"}'
      docker image prune -af --filter until=72h; docker builder prune -af; journalctl --vacuum-size=200M
      df -h / | awk 'NR==2 {print "After: "$4" free"}' ;;
    shares)         KOKAL_DIR="$DIR" bash "$DIR/limits.sh" ;;
    set-share)      KOKAL_DIR="$DIR" bash "$DIR/limits.sh" "$A1" "$A2" ;;
    logs)
      [[ "$A1" =~ ^(kokal|caddy)$ ]] || { echo "Logs of: kokal or caddy."; return 1; }
      docker compose logs --no-color --tail 80 "$A1" ;;
    *) echo "Not a command the CRM may run: $NAME"; return 1 ;;
  esac
}
run >"$OUT" 2>&1 </dev/null; OK=$?
# The result: JSON-escape the output (backslashes, quotes, control characters).
TEXT="$(tail -c 4000 "$OUT" | sed 's/\\/\\\\/g; s/"/\\"/g; s/\t/ /g' | tr -d '\r\000-\010\013\014\016-\037' | awk '{printf "%s\\n", $0}')"
ENTRY="{\"id\":\"$ID\",\"command\":\"${NAME//[^a-z0-9-]/}\",\"args\":\"${A1//[^A-Za-z0-9.]/} ${A2//[^A-Za-z0-9.]/}\",\"at\":\"$STARTED\",\"done_at\":\"$(date -u +%FT%TZ)\",\"ok\":$([ $OK = 0 ] && echo true || echo false),\"output\":\"$TEXT\"}"
# One result per line, newest first (commands.jsonl): output can't break the others.
{ printf '%s\n' "$ENTRY"; head -19 "$ST/commands.jsonl" 2>/dev/null || true; } > "$ST/commands.jsonl.tmp" && mv "$ST/commands.jsonl.tmp" "$ST/commands.jsonl"
