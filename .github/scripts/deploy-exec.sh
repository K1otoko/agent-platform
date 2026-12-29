#!/usr/bin/env bash
set -euo pipefail

host="ubuntu@82.157.56.196"
sha="${GITHUB_SHA:-manual}"
archive="/tmp/agent-platform-source-${sha}.tgz"
ssh_opts=(
  -i "$HOME/.ssh/id_ed25519"
  -o BatchMode=yes
  -o IdentitiesOnly=yes
  -o StrictHostKeyChecking=yes
  -o UserKnownHostsFile="$HOME/.ssh/known_hosts"
  -o ConnectTimeout=20
)

git archive --format=tar.gz -o "$archive" HEAD
scp -q "${ssh_opts[@]}" "$archive" "${host}:/tmp/agent-platform-source.tgz"
ssh "${ssh_opts[@]}" "$host" 'bash -s' <<'REMOTE'
set -euo pipefail
cd /opt/agent-platform
test -f .env
tar -xzf /tmp/agent-platform-source.tgz
rm -f /tmp/agent-platform-source.tgz
chmod 600 .env

mirror_pid=""
ufw_rule_added=0
cleanup() {
  if [ -n "$mirror_pid" ] && kill -0 "$mirror_pid" 2>/dev/null; then
    kill "$mirror_pid" 2>/dev/null || true
    wait "$mirror_pid" 2>/dev/null || true
  fi
  if [ "$ufw_rule_added" -eq 1 ]; then
    sudo -n ufw delete allow from 172.17.0.0/16 to any port 18080 proto tcp >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT

mirror_dir=/opt/agent-platform/playwright-mirror
if [ -d "$mirror_dir/builds" ] && find "$mirror_dir/builds" -type f -name '*.zip' | grep -q .; then
  if ss -ltn | awk '{print $4}' | grep -q ':18080$'; then
    echo "internal Playwright mirror port 18080 is already in use" >&2
    exit 1
  fi
  sudo -n ufw allow from 172.17.0.0/16 to any port 18080 proto tcp >/dev/null
  ufw_rule_added=1
  python3 -m http.server 18080 --bind 172.17.0.1 --directory "$mirror_dir" \
    >/tmp/agent-platform-playwright-mirror.log 2>&1 &
  mirror_pid=$!
  sleep 1
  PLAYWRIGHT_DOWNLOAD_HOST=http://172.17.0.1:18080 \
    docker compose --env-file .env -f deploy/docker-compose.mcp.yml build
else
  docker compose --env-file .env -f deploy/docker-compose.mcp.yml build
fi
cleanup
trap - EXIT

docker compose --env-file .env -f deploy/docker-compose.mcp.yml up -d --no-build --wait --wait-timeout 300
docker compose --env-file .env -f deploy/docker-compose.mcp.yml ps
docker compose --env-file .env -f deploy/docker-compose.mcp.yml exec -T mcp-server \
  node --input-type=module < scripts/verify-browser.mjs
REMOTE
rm -f "$archive"
