#!/usr/bin/env bash
set -euo pipefail

host="root@47.95.141.249"
sha="${GITHUB_SHA:-manual}"
archive="/tmp/agent-platform-web-${sha}.tgz"
ssh_opts=(
  -i "$HOME/.ssh/id_ed25519"
  -o BatchMode=yes
  -o IdentitiesOnly=yes
  -o StrictHostKeyChecking=yes
  -o UserKnownHostsFile="$HOME/.ssh/known_hosts"
  -o ConnectTimeout=20
)

test -s web-dist/index.html
tar -C web-dist -czf "$archive" .
scp -q "${ssh_opts[@]}" "$archive" "${host}:/tmp/agent-platform-web.tgz"
scp -q "${ssh_opts[@]}" deploy/nginx.gateway.conf "${host}:/tmp/agent-platform-nginx.conf"
ssh "${ssh_opts[@]}" "$host" 'bash -s' <<'REMOTE'
set -euo pipefail
test -d /etc/letsencrypt/live/xpeach.top
new_site=/tmp/agent-platform-nginx.conf
site=/etc/nginx/sites-available/agent-platform.conf
if ! cmp -s "$new_site" "$site"; then
  cp "$site" /tmp/agent-platform-nginx.backup
  install -m 644 "$new_site" "$site"
  if ! nginx -t; then
    cp /tmp/agent-platform-nginx.backup "$site"
    rm -f "$new_site"
    nginx -t
    exit 1
  fi
fi
ln -sfn "$site" /etc/nginx/sites-enabled/agent-platform.conf
rm -f /etc/nginx/sites-enabled/default
rm -rf /var/www/agent-platform.new
mkdir -p /var/www/agent-platform.new
tar -xzf /tmp/agent-platform-web.tgz -C /var/www/agent-platform.new
chmod -R u=rwX,go=rX /var/www/agent-platform.new
rm -rf /var/www/agent-platform.old
if [ -d /var/www/agent-platform ]; then
  mv /var/www/agent-platform /var/www/agent-platform.old
fi
mv /var/www/agent-platform.new /var/www/agent-platform
rm -rf /var/www/agent-platform.old
nginx -t
systemctl reload nginx
rm -f /tmp/agent-platform-web.tgz /tmp/agent-platform-nginx.conf /tmp/agent-platform-nginx.backup
REMOTE
rm -f "$archive"
