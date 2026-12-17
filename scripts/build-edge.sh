#!/usr/bin/env bash
# Produce local linux/amd64 OCI archives. No push or service restart.
set -euo pipefail
out=${1:?output directory required}
mkdir -p "$out"
for service in nginx caddy; do
  archive="$out/$service.tar"
  pin=$(awk -v prefix="brenvio-$service@" '$1=="image:" && index($2,prefix)==1 {print $2}' deploy/edge/compose.yaml)
  [[ "$pin" =~ ^brenvio-$service@sha256:[0-9a-f]{64}$ ]]
  docker buildx build --platform linux/amd64 --provenance=false --build-arg SOURCE_DATE_EPOCH=1797465600 \
    --target "$service" -t "brenvio-$service:rc" --output "type=oci,rewrite-timestamp=true,dest=$archive" deploy/edge
  digest=$(tar -xOf "$archive" index.json | jq -er 'select(.manifests|length==1) | .manifests[0].digest')
  echo "$service $digest"
  [[ "$digest" == "${pin#*@}" ]]
  tar -xOf "$archive" "blobs/sha256/${digest#*:}" | sha256sum -c <(echo "${digest#*:}  -")
  docker load -i "$archive"
  docker image inspect "$pin" >/dev/null
done
