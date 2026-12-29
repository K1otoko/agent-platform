#!/usr/bin/env bash
# Enforce the production port allowlist in DOCKER-USER.
#
# Docker publishes ports through the FORWARD path, which bypasses UFW INPUT rules.
# Cloud firewalls are still required; this host-side allowlist is defense in depth.
# Usage: harden-docker-firewall.sh core|exec
set -euo pipefail

role="${1:?usage: harden-docker-firewall.sh core|exec}"
case "$role" in
  core)
    port=3000
    # Gateway and execution host, including their cloud-private addresses in case
    # same-provider traffic is routed without source NAT.
    allowed=(47.95.141.249 172.21.250.211 82.157.56.196 10.2.4.9)
    ;;
  exec)
    port=8080
    # Core host, public and cloud-private addresses.
    allowed=(82.157.201.240 10.2.0.16)
    ;;
  *)
    echo "unknown role: $role" >&2
    exit 2
    ;;
esac

iptables -w 10 -N DOCKER-USER 2>/dev/null || true
iptables -w 10 -F DOCKER-USER
iptables -w 10 -A DOCKER-USER -m conntrack --ctstate RELATED,ESTABLISHED -j RETURN
for source in "${allowed[@]}"; do
  iptables -w 10 -A DOCKER-USER -p tcp --dport "$port" -s "$source" -j RETURN
done
iptables -w 10 -A DOCKER-USER -p tcp --dport "$port" -j DROP
iptables -w 10 -A DOCKER-USER -j RETURN
