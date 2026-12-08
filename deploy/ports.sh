# Sourced by install.sh and update.sh. Expects ENV (path to deploy/.env), ok and warn.
#
# Port 53 for the CRM's DNS server, which answers for your sending subdomains. Ubuntu's
# systemd-resolved keeps a local helper on 127.0.0.53:53: only that helper is turned off, and this
# server still looks names up through the same resolvers. If anything else uses port 53, the CRM
# runs without its DNS server and Email setup lists every record to add at your DNS host instead.
port53() { { ss -lnup; ss -lntp; } 2>/dev/null | awk '$4 ~ /:53$/'; }

kokal_dns_setup() {
  if port53 | grep -q systemd-resolve; then
    mkdir -p /etc/systemd/resolved.conf.d
    printf '[Resolve]\nDNSStubListener=no\n' > /etc/systemd/resolved.conf.d/kokal.conf
    [ -e /run/systemd/resolve/resolv.conf ] && ln -sf /run/systemd/resolve/resolv.conf /etc/resolv.conf
    systemctl restart systemd-resolved
    sleep 1
  fi
  local others
  others="$(port53 | grep -v docker-proxy || true)"    # docker-proxy on 53 is this CRM's own DNS server
  sed -i '/^COMPOSE_FILE=/d' "$ENV"
  if [ -z "$others" ]; then
    echo "COMPOSE_FILE=docker-compose.yml:docker-compose.dns.yml" >> "$ENV"
    if command -v ufw >/dev/null 2>&1; then ufw allow 53/udp >/dev/null; ufw allow 53/tcp >/dev/null; fi
    ok "DNS server for your sending subdomains on port 53"
  else
    warn "Port 53 is used by $(echo "$others" | head -1 | grep -o 'users:(("[^"]*' | cut -d'"' -f2 || echo 'another program'). The CRM runs without its DNS server: Email setup lists every record to add at your DNS host."
  fi
}
