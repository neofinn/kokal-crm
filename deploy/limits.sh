#!/usr/bin/env bash
# The CRM's share of this server, so other projects on it keep theirs (like a plan on a hosting platform).
#   sudo bash limits.sh                 show the CRM's share and what every project on this server uses
#   sudo bash limits.sh <cpus> <memory> set it, e.g.  1 512m   or  2 1g   (restarts the CRM, about 10 seconds)
# Defaults: 1 CPU and 512 MB for the CRM, half a CPU and 256 MB for Caddy. Updates keep what you set.
set -euo pipefail
DIR="${KOKAL_DIR:-$(cd "$(dirname "$0")" && pwd)}"
ENV="$DIR/.env"
cd "$DIR"
if [ -z "${1:-}" ]; then
  echo "The CRM's share: $(grep -E '^KOKAL_CPUS=' "$ENV" 2>/dev/null | cut -d= -f2 || true) CPU, $(grep -E '^KOKAL_MEMORY=' "$ENV" 2>/dev/null | cut -d= -f2 || true) memory (blank = the default: 1 CPU, 512m)"
  echo "This server: $(nproc) CPUs, $(free -m | awk '/Mem/ {print $2}') MB memory"
  echo
  docker stats --no-stream --format 'table {{.Name}}\t{{.CPUPerc}}\t{{.MemUsage}}\t{{.MemPerc}}'
  exit 0
fi
CPUS="$1"; MEM="${2:-}"
[[ "$CPUS" =~ ^[0-9]+(\.[0-9]+)?$ ]] && awk "BEGIN {exit !($CPUS >= 0.25 && $CPUS <= $(nproc))}" \
  || { echo "CPUs: give a number from 0.25 to $(nproc) (this server's CPUs), e.g. 1 or 0.5."; exit 1; }
[[ "$MEM" =~ ^[0-9]+[mMgG]$ ]] || { echo "Memory: give it with m or g, e.g. 512m or 1g."; exit 1; }
MB=$(( ${MEM%[mMgG]} * $( [[ "$MEM" =~ [gG]$ ]] && echo 1024 || echo 1 ) ))
[ "$MB" -ge 384 ] || { echo "The CRM needs at least 384m (512m is comfortable)."; exit 1; }
touch "$ENV"
sed -i '/^KOKAL_CPUS=/d; /^KOKAL_MEMORY=/d' "$ENV"
printf 'KOKAL_CPUS=%s\nKOKAL_MEMORY=%s\n' "$CPUS" "$MEM" >> "$ENV"
docker compose up -d kokal >/dev/null
echo "The CRM now has $CPUS CPU and $MEM memory. The rest of the server is free for other projects."
