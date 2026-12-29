#!/usr/bin/env bash
set -euo pipefail

host="ubuntu@82.157.201.240"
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
docker compose --env-file .env -f deploy/docker-compose.core.yml up -d --build --wait --wait-timeout 300
docker compose --env-file .env -f deploy/docker-compose.core.yml ps
docker compose --env-file .env -f deploy/docker-compose.core.yml exec -T orchestrator \
  node --input-type=module < scripts/verify-orchestrator.mjs
REMOTE
rm -f "$archive"
