#!/usr/bin/env bash
set -euo pipefail

repo=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
export BRENVIO_APP_DIR="$tmp/app"
export PATH="$tmp/bin:$PATH"
mkdir -p "$tmp/bin" "$BRENVIO_APP_DIR/state"

cat >"$tmp/bin/docker" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
case "$1 $2" in
  'image inspect') echo "image-${@: -1}" ;;
  'image ls') ;;
  'inspect -f')
    if [[ "$3" == '{{.Image}}' ]]; then
      printf 'image-brenvio-web:%s\n' "$(cat "$BRENVIO_APP_DIR/running")"
    elif [[ -e "$BRENVIO_APP_DIR/stale-image-observed" ]]; then
      echo exited
    else
      echo healthy
    fi
    ;;
  'compose --project-name')
    case "$8" in
      up)
        tag=$(sed -n 's/^BRENVIO_TAG=//p' "$BRENVIO_APP_DIR/.env")
        [[ "$tag" != rejected ]] || exit 1
        [[ "$tag" != stale ]] || exit 0
        rm -f -- "$BRENVIO_APP_DIR/stale-image-observed"
        printf '%s\n' "$tag" >"$BRENVIO_APP_DIR/running"
        ;;
      ps) echo container ;;
      logs) ;;
      *) exit 1 ;;
    esac
    ;;
  *) exit 1 ;;
esac
EOF
printf '#!/usr/bin/env bash\nexit 0\n' >"$tmp/bin/curl"
cat >"$tmp/bin/sleep" <<'EOF'
#!/usr/bin/env bash
touch "$BRENVIO_APP_DIR/stale-image-observed"
EOF
chmod +x "$tmp/bin/docker" "$tmp/bin/curl" "$tmp/bin/sleep"

remote() { bash "$repo/deploy/bin/remote.sh" "$@"; }
assert_release() {
  [[ "$(cat "$BRENVIO_APP_DIR/.env")" == "BRENVIO_TAG=$1" ]]
  [[ "$(cat "$BRENVIO_APP_DIR/running")" == "$1" ]]
  [[ "$(cat "$BRENVIO_APP_DIR/state/current_tag")" == "$1" ]]
  [[ "$(cat "$BRENVIO_APP_DIR/state/previous_tag")" == "$2" ]]
}

printf 'BRENVIO_TAG=baseline\n' >"$BRENVIO_APP_DIR/.env"
remote deploy first
remote deploy newer
remote rollback-current first
assert_release newer first

(
  exec 8>"$BRENVIO_APP_DIR/state/lock"
  flock -n 8
  code=0
  remote rollback-current newer || code=$?
  [[ "$code" -eq 75 ]]
)
assert_release newer first

remote rollback-current newer
assert_release first newer

if remote deploy rejected; then
  echo 'A Compose failure was accepted as a deployment' >&2
  exit 1
fi
assert_release first newer

if remote deploy stale; then
  echo 'A healthy container running the previous image was accepted as the new release' >&2
  exit 1
fi
assert_release first newer

if remote rollback rejected; then
  echo 'A failed rollback was accepted' >&2
  exit 1
fi
assert_release first newer
