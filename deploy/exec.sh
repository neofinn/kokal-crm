#!/usr/bin/env bash
# The AI technician's terminal (Settings → Health checks → AI technician), run as root by systemd (kokal-exec.path)
# whenever the CRM leaves a request in /var/lib/kokal-update/exec/<id>.cmd. The CRM decides what needs an admin's
# approval (src/ai/risk.js); this script refuses, again, what is never allowed: deleting the company's data or
# backups, Docker volumes, turning the firewall off or opening other ports, reading or writing deploy/.env (except
# grep SETUP_CODE), writing the CRM's databases. Output is capped and secrets in it are hidden.
# To switch the AI technician's terminal off for good on this server: touch /etc/kokal/no-ai-terminal
set -uo pipefail
ST="${KOKAL_UPDATE_DIR:-/var/lib/kokal-update}"
Q="$ST/exec"
DIR="${KOKAL_DIR:-/opt/kokal-crm}"
OFF="${KOKAL_NO_AI_TERMINAL:-/etc/kokal/no-ai-terminal}"
[ -d "$Q" ] || exit 0

blocked() {   # prints why a command is never run, or nothing
  local c="$1"
  if grep -Eq 'kokal-data|/var/lib/kokal-crm|/var/backups/kokal' <<<"$c" && grep -Eq '(^|[^a-z])(rm|rmdir|mv|shred|truncate|dd)([^a-z]|$)|docker +volume +rm|-delete|>' <<<"$c"; then
    echo "the company's data and backups are never deleted or moved"; return; fi
  if grep -Eq 'docker +(volume|system) +prune|docker +volume +rm|docker +compose.*down.*(-v|--volumes)' <<<"$c"; then
    echo "Docker volumes hold the company's data: they are never deleted from here"; return; fi
  if grep -Eq 'ufw +(disable|reset|default +allow +(incoming|in))|iptables +(-F|--flush|-X|-P +INPUT +ACCEPT)|nft +flush|systemctl +(stop|disable|mask) +ufw' <<<"$c"; then
    echo "the firewall stays on"; return; fi
  if grep -Eq 'ufw +allow' <<<"$c" && ! grep -Eq 'ufw +allow +((from +[^ ]+ +to +any +port +)?)(22|80|443|25|53)(/(tcp|udp))?( |$)' <<<"$c"; then
    echo "only ports 22, 80, 443, 25 and 53 are opened"; return; fi
  if grep -Eq '(^|[ /"'"'"'])\.env([^a-zA-Z]|$)' <<<"$c" && ! grep -Eq '^ *grep +SETUP_CODE +([^ ]*/)?deploy/\.env *$' <<<"$c"; then
    echo "deploy/.env holds APP_SECRET: only grep SETUP_CODE deploy/.env may read it"; return; fi
  if grep -Eq '(^|[^a-z])sqlite3([^a-z]|$)' <<<"$c" && ! grep -q -- '-readonly' <<<"$c"; then
    echo "the CRM's databases are opened read-only (sqlite3 -readonly) while it runs"; return; fi
}
hide() { sed -E 's/\b([A-Z0-9_]*(SECRET|TOKEN|PASSWORD|PASSWD|API_KEY|PRIVATE_KEY|SETUP_CODE)[A-Z0-9_]*)[[:space:]]*[=:][[:space:]]*[^[:space:]]+/\1=***/g'; }

for req in "$Q"/*.cmd; do
  [ -f "$req" ] || continue
  id="$(basename "$req" .cmd)"
  [[ "$id" =~ ^[a-z0-9]{8,40}$ ]] || { rm -f "$req"; continue; }
  mv "$req" "$Q/$id.running" 2>/dev/null || continue
  t="$(head -1 "$Q/$id.running" | tr -dc 0-9)"; t="${t:-60}"; [ "$t" -gt 600 ] && t=600; [ "$t" -lt 1 ] && t=60
  cmd="$(tail -n +2 "$Q/$id.running" | head -c 8000)"
  out="$Q/$id.out"
  if [ -e "$OFF" ]; then
    echo "The AI technician's terminal is switched off on this server ($OFF)." > "$out"; code=126
  elif why="$(blocked "$cmd")"; [ -n "$why" ]; then
    echo "Refused on the server: $why." > "$out"; code=126
  else
    ( cd "$DIR" 2>/dev/null || cd /; timeout --kill-after=5 "$t" bash -c "$cmd" ) </dev/null 2>&1 | head -c 60000 | hide > "$out.tmp"
    code="${PIPESTATUS[0]}"; mv "$out.tmp" "$out"
    [ "$code" = 124 ] && echo "(stopped after $t seconds)" >> "$out"
  fi
  chmod 644 "$out"; echo "$code" > "$Q/$id.done"; rm -f "$Q/$id.running"
  printf '%s\t%s\t%s\n' "$(date -u +%FT%TZ)" "$code" "$(printf '%s' "$cmd" | tr '\n\t' '  ' | head -c 300)" >> "$ST/exec.log"
done
# Results nobody collected are removed after a day.
find "$Q" -maxdepth 1 -type f \( -name '*.out' -o -name '*.done' \) -mmin +1440 -delete 2>/dev/null
tail -n 500 "$ST/exec.log" > "$ST/exec.log.tmp" 2>/dev/null && mv "$ST/exec.log.tmp" "$ST/exec.log"
exit 0
