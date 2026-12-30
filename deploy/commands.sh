#!/usr/bin/env bash
# Server commands the CRM may ask for: its technician, or an admin in Settings → Health checks.
# A fixed list, never a free shell: the CRM writes "<id> <command> [args]" to /var/lib/kokal-update/command,
# systemd (kokal-command.path) runs this script as root, and the result goes to commands.jsonl.
# Anything not on the list, or with odd arguments, is refused. Nothing here turns the firewall off, opens ports,
# or changes sending speed or warm-up. Only the delete-* commands delete, only what an admin named and typed again
# to confirm, and never the CRM itself or its data: a project's volumes and websites are backed up first, to
# /var/backups/kokal/deleted.
set -uo pipefail
DIR="${KOKAL_DIR:-/opt/kokal-crm}/deploy"
ST="${KOKAL_UPDATE_DIR:-/var/lib/kokal-update}"
REQ="$ST/command"
[ -f "$REQ" ] || exit 0
LINE="$(head -c 300 "$REQ" | head -1)"; rm -f "$REQ"
read -r ID NAME A1 A2 A3 _ <<< "$LINE"
[[ "$ID" =~ ^[a-z0-9]{6,32}$ ]] || exit 0
cd "$DIR" 2>/dev/null || exit 0
OUT="$(mktemp)"; trap 'rm -f "$OUT"' EXIT
STARTED="$(date -u +%FT%TZ)"
SITES="${KOKAL_CADDY_SITES:-/etc/kokal/caddy-sites}"
DELETED="${KOKAL_DELETED_DIR:-/var/backups/kokal/deleted}"
# The CRM's own Compose project (it and its Caddy): never deleted from here.
own() { OWN="$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project"}}' "$(docker compose ps -q kokal 2>/dev/null | head -1)" 2>/dev/null)"; OWN="${OWN:-deploy}"; }
caddy_check() { docker compose exec -T caddy caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null 2>&1; }
caddy_reload() { docker compose exec -T caddy caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null 2>&1 && echo "Caddy reloaded: the other websites stay up."; }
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
    projects)
      # One line each, tab separated, for the CRM to read: project, site, container.
      own
      docker ps -a --format '{{.Label "com.docker.compose.project"}}' | sort -u | grep -v '^$' | while read -r p; do
        n="$(docker ps -aq --filter "label=com.docker.compose.project=$p" | wc -l)"
        up="$(docker ps -q --filter "label=com.docker.compose.project=$p" | wc -l)"
        vols="$(docker volume ls -q --filter "label=com.docker.compose.project=$p" | paste -sd, -)"
        printf 'project\t%s\t%s\t%s\t%s\t%s\n' "$p" "$n" "$up" "${vols:--}" "$([ "$p" = "$OWN" ] && echo crm || echo other)"
      done
      for f in "$SITES"/*.caddy; do
        [ -f "$f" ] || continue
        hosts="$(grep -oE '^[^#[:space:]{][^{]*\{' "$f" | tr -d '{' | xargs | tr ' ' ',')"
        printf 'site\t%s\t%s\n' "$(basename "$f")" "${hosts:--}"
      done
      docker ps -a --filter status=exited --filter status=created --filter status=dead \
        --format '{{.Names}}	{{.Status}}	{{.Label "com.docker.compose.project"}}' | while IFS=$'\t' read -r n st p; do
        [ "$p" = "$OWN" ] && continue
        printf 'container\t%s\t%s\t%s\n' "$n" "$st" "${p:--}"
      done ;;
    install-app)
      # An admin's choice in Settings: Mailflare or OpenClaw, its own Compose project behind Caddy (apps.sh checks again).
      [[ "$A1" =~ ^(mailflare|openclaw)$ ]] || { echo "Apps: mailflare or openclaw."; return 1; }
      for h in "$A2" ${A3:+"$A3"}; do [[ "$h" =~ ^[a-z0-9][a-z0-9.-]{1,200}$ && "$h" == *.* ]] || { echo "Give the app's address, e.g. mail.example.com."; return 1; }; done
      [ "$A1" = openclaw ] && [ -n "$A3" ] && { echo "OpenClaw takes only its address."; return 1; }
      KOKAL_DIR="${DIR%/deploy}" bash "$DIR/apps.sh" install "$A1" "$A2" ${A3:+"$A3"} ;;
    delete-project)
      [[ "$A1" =~ ^[a-z0-9][a-z0-9_-]{0,62}$ ]] || { echo "Give a project's name."; return 1; }
      own
      [ "$A1" = "$OWN" ] && { echo "$A1 is the CRM itself: it can't delete itself."; return 1; }
      ids="$(docker ps -aq --filter "label=com.docker.compose.project=$A1")"
      vols="$(docker volume ls -q --filter "label=com.docker.compose.project=$A1")"
      [ -n "$ids$vols" ] || { echo "No project called $A1 on this server."; return 1; }
      for v in $vols; do case "$v" in *kokal-data*) echo "Refused: $v holds the CRM's data."; return 1 ;; esac; done
      BK="$DELETED/$A1-$(date -u +%Y%m%d-%H%M%S)"; mkdir -p "$BK" && chmod 700 "$DELETED" "$BK"
      img="$(docker inspect -f '{{.Config.Image}}' "$(docker compose ps -q kokal | head -1)" 2>/dev/null)"
      for v in $vols; do
        docker run --rm --network none -v "$v":/v:ro -v "$BK":/b --entrypoint tar "$img" czf "/b/$v.tar.gz" -C /v . \
          || { echo "The backup of $v failed, so nothing was deleted."; return 1; }
        echo "Backed up volume $v"
      done
      names="$(docker ps -a --filter "label=com.docker.compose.project=$A1" --format '{{.Names}}')"
      sites=()
      for f in "$SITES"/*.caddy; do
        [ -f "$f" ] || continue
        hit=0; [ "$(basename "$f" .caddy)" = "$A1" ] && hit=1
        for n in $names; do grep -qE "reverse_proxy[[:space:]]+(https?://)?${n//./\\.}(:|[[:space:]]|$)" "$f" && hit=1; done
        [ $hit = 1 ] && sites+=("$f") && cp "$f" "$BK/"
      done
      binds="$(for i in $ids; do docker inspect -f '{{range .Mounts}}{{if eq .Type "bind"}}{{.Source}} {{end}}{{end}}' "$i"; done | tr ' ' '\n' | grep -v '^$' | sort -u | paste -sd' ' -)"
      [ -n "$ids" ] && docker rm -f $ids >/dev/null && echo "Removed its containers."
      for v in $vols; do docker volume rm "$v" >/dev/null && echo "Deleted volume $v"; done
      docker network ls -q --filter "label=com.docker.compose.project=$A1" | xargs -r docker network rm >/dev/null 2>&1
      for f in "${sites[@]}"; do rm -f "$f" && echo "Removed its website $(basename "$f")"; done
      if [ ${#sites[@]} -gt 0 ]; then caddy_check && caddy_reload || echo "Caddy's settings don't load: run Reload Caddy after fixing them."; fi
      echo "Backup: $BK"
      [ -n "$binds" ] && echo "Folders on the server it used, left as they are: $binds"
      true ;;
    delete-site)
      [[ "$A1" =~ ^[A-Za-z0-9][A-Za-z0-9._-]{0,100}\.caddy$ && -f "$SITES/$A1" ]] || { echo "No website file called $A1."; return 1; }
      BK="$DELETED/site-$(date -u +%Y%m%d-%H%M%S)"; mkdir -p "$BK" && chmod 700 "$DELETED" "$BK"
      cp "$SITES/$A1" "$BK/" && rm -f "$SITES/$A1"
      if caddy_check; then caddy_reload; echo "Removed the website $A1. The app behind it still runs. Copy: $BK/$A1"
      else cp "$BK/$A1" "$SITES/$A1"; echo "Without $A1 Caddy's settings don't load, so it was put back."; return 1; fi ;;
    delete-container)
      [[ "$A1" =~ ^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$ ]] || { echo "Give a container's name."; return 1; }
      st="$(docker inspect -f '{{.State.Status}}' "$A1" 2>/dev/null)" || { echo "No container called $A1."; return 1; }
      own
      [ "$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project"}}' "$A1")" = "$OWN" ] && { echo "$A1 belongs to the CRM: it can't be removed here."; return 1; }
      case "$st" in
        exited|created|dead) docker rm "$A1" >/dev/null && echo "Removed the stopped container $A1. Its volumes stay." ;;
        *) echo "$A1 is $st: only stopped containers are removed here. Delete its project instead."; return 1 ;;
      esac ;;
    *) echo "Not a command the CRM may run: $NAME"; return 1 ;;
  esac
}
run >"$OUT" 2>&1 </dev/null; OK=$?
# The result: JSON-escape the output (backslashes, quotes, control characters).
TEXT="$(tail -c 4000 "$OUT" | sed 's/\\/\\\\/g; s/"/\\"/g; s/\t/ /g' | tr -d '\r\000-\010\013\014\016-\037' | awk '{printf "%s\\n", $0}')"
ENTRY="{\"id\":\"$ID\",\"command\":\"${NAME//[^a-z0-9-]/}\",\"args\":\"${A1//[^A-Za-z0-9._-]/} ${A2//[^A-Za-z0-9._-]/} ${A3//[^A-Za-z0-9._-]/}\",\"at\":\"$STARTED\",\"done_at\":\"$(date -u +%FT%TZ)\",\"ok\":$([ $OK = 0 ] && echo true || echo false),\"output\":\"$TEXT\"}"
# One result per line, newest first (commands.jsonl): output can't break the others.
{ printf '%s\n' "$ENTRY"; head -19 "$ST/commands.jsonl" 2>/dev/null || true; } > "$ST/commands.jsonl.tmp" && mv "$ST/commands.jsonl.tmp" "$ST/commands.jsonl"
