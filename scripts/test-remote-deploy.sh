#!/usr/bin/env bash
set -euo pipefail
(( EUID == 0 )) || { echo "run this test as root to provision the release lock fixture" >&2; exit 1; }

repo=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
export BRENVIO_APP_DIR="$tmp/app"
export TEST_BACKEND_RELEASE_LOCK="$tmp/backend.lock"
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
        if flock -n "$TEST_BACKEND_RELEASE_LOCK" true; then
          echo "backend release lock was available during a Web change" >&2
          exit 1
        fi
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
assert_exit() {
  local expected="$1" code=0
  shift
  remote "$@" || code=$?
  [[ "$code" -eq "$expected" ]] || { echo "$* returned $code, expected $expected" >&2; exit 1; }
}
assert_release() {
  [[ "$(cat "$BRENVIO_APP_DIR/.env")" == "BRENVIO_TAG=$1" ]]
  [[ "$(cat "$BRENVIO_APP_DIR/running")" == "$1" ]]
  [[ "$(cat "$BRENVIO_APP_DIR/state/current_tag")" == "$1" ]]
  [[ "$(cat "$BRENVIO_APP_DIR/state/previous_tag")" == "$2" ]]
}

printf 'BRENVIO_TAG=baseline\n' >"$BRENVIO_APP_DIR/.env"
lock_link="$BRENVIO_APP_DIR/state/backend-release.lock"
assert_exit 78 deploy first
assert_exit 78 rollback baseline
[[ ! -e "$BRENVIO_APP_DIR/state/lock" ]]
grep -Fxq 'current: baseline' <<< "$(remote status)"

printf 'backend lock contents\n' >"$TEST_BACKEND_RELEASE_LOCK"
ln -s -- "$TEST_BACKEND_RELEASE_LOCK" "$lock_link"
chown -h 65534 "$lock_link"
assert_exit 78 rollback baseline
chown -h 0 "$lock_link"
remote deploy first
remote deploy newer
remote rollback-current first
assert_release newer first

(
  exec 8<"$TEST_BACKEND_RELEASE_LOCK"
  flock -n 8
  printf 'local lock contents\n' >"$BRENVIO_APP_DIR/state/lock"
  assert_exit 75 deploy held
  assert_exit 75 rollback
  assert_exit 75 rollback-current newer
  [[ "$(cat "$BRENVIO_APP_DIR/state/lock")" == 'local lock contents' ]]
  grep -Fxq 'current: newer' <<< "$(remote status)"
)
assert_release newer first

(
  exec 8>"$BRENVIO_APP_DIR/state/lock"
  flock -n 8
  assert_exit 75 rollback-current newer
  assert_exit 75 status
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

[[ "$(cat "$TEST_BACKEND_RELEASE_LOCK")" == "backend lock contents" ]]
