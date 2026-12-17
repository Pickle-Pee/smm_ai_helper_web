#!/usr/bin/env bash
# CI only. Share the disposable workspace container's loopback, never the host.
set -euo pipefail
web=${1:-web}
nginx=$(docker run --rm -d --network "container:$web" --read-only --tmpfs /tmp:uid=101,gid=101,mode=0700 \
  --user 101:101 --cap-drop ALL --security-opt no-new-privileges --entrypoint nginx \
  -v "$PWD/deploy/edge/login-throttle.conf:/etc/nginx/nginx.conf:ro" brenvio-nginx:rc -g 'daemon off;')
trap 'docker rm -f "$nginx" >/dev/null' EXIT
caddy=$(docker run --rm -d --network "container:$web" --cap-drop ALL --cap-add NET_BIND_SERVICE \
  --security-opt no-new-privileges -e BRENVIO_DOMAIN=localhost -e BRENVIO_PORT=3000 \
  -e WORKSPACE_EDGE_ENABLED=true -e DOCUMENTS_EDGE_ENABLED=true \
  -v "$PWD/deploy/edge/Caddyfile:/etc/caddy/Caddyfile:ro" brenvio-caddy:rc)
trap 'docker rm -f "$caddy" "$nginx" >/dev/null' EXIT
for i in {1..30}; do
  if ca=$(docker exec "$caddy" cat /data/caddy/pki/authorities/local/root.crt 2>/dev/null); then break; fi
  sleep 1
done
test -n "$ca"
docker exec -i -e EDGE_CA="$ca" "$web" node --input-type=module < scripts/test-edge.mjs
