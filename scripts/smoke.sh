#!/usr/bin/env bash
# Smoke test for a running Brenvio web instance.
#   scripts/smoke.sh http://127.0.0.1:3000          # container in CI
#   scripts/smoke.sh https://app.24rubridge.ru [expected-version]
# Checks routes, page titles, the preview banner, static assets, health, noindex and security headers.
set -euo pipefail

BASE="${1:?usage: smoke.sh <base-url> [expected-version]}"
BASE="${BASE%/}"
EXPECT_VERSION="${2:-}"
fail=0
tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT

ok() { echo "  ok   $*"; }
bad() { echo "  FAIL $*"; fail=1; }

check_page() {
  local path="$1" title="$2" body="$tmp/page.html" code
  code=$(curl -sS -o "$body" -w '%{http_code}' -m 20 "$BASE$path") || code=000
  if [[ "$code" != "200" ]]; then bad "$path -> HTTP $code"; return; fi
  grep -q "<title>$title</title>" "$body" && ok "$path title '$title'" || bad "$path missing title '$title'"
  if [[ "${3:-}" == preview ]]; then
    grep -q "Brenvio Preview" "$body" && ok "$path preview banner" || bad "$path missing preview banner"
  fi
}

check_cabinet_redirect() {
  local path="$1" headers location
  headers=$(curl -sS -D - -o /dev/null -m 10 "$BASE$path" | tr -d '\r') || true
  location=$(sed -n 's/^[Ll]ocation: //p' <<< "$headers")
  if [[ "$headers" == *" 307"* && ( "$location" == "$LOGIN_PATH" || "$location" == "$BASE$LOGIN_PATH" ) ]]; then
    ok "$path requires a session"
  else
    bad "$path did not redirect to $LOGIN_PATH"
  fi
}

check_status() {
  local path="$1" expected="$2" code
  code=$(curl -sS -o /dev/null -w '%{http_code}' -m 10 "$BASE$path") || code=000
  [[ "$code" == "$expected" ]] && ok "$path -> HTTP $expected" || bad "$path -> HTTP $code, expected $expected"
}

check_requires_session() {
  local path="$1" code
  code=$(curl -sS -o "$tmp/session.json" -w '%{http_code}' -m 10 "$BASE$path") || code=000
  [[ "$code" == "401" ]] && grep -q '"code":"unauthenticated"' "$tmp/session.json" &&
    ok "$path requires a session" || bad "$path -> HTTP $code, expected unauthenticated"
}

check_private_headers() {
  local path="$1" headers
  headers=$(curl -sS -D - -o /dev/null -m 10 "$BASE$path" | tr -d '\r' | tr 'A-Z' 'a-z') || true
  grep -Eq '^cache-control:.*(private.*no-store|no-store.*private)' <<< "$headers" && ok "$path disables caching" || bad "$path missing no-store"
  [[ "$headers" == *"referrer-policy: no-referrer"* ]] && ok "$path suppresses referrers" || bad "$path missing no-referrer"
}

echo "Smoke test: $BASE"

health=$(curl -fsS -m 10 "$BASE/api/health") || { bad "/api/health unreachable"; health=""; }
if [[ -n "$health" ]]; then
  [[ "$health" == *'"status":"ok"'* ]] && ok "/api/health $health" || bad "/api/health unexpected: $health"
  if [[ -n "$EXPECT_VERSION" ]]; then
    [[ "$health" == *"\"version\":\"$EXPECT_VERSION\""* ]] && ok "version $EXPECT_VERSION" || bad "expected version $EXPECT_VERSION"
  fi
fi

check_page "/auth/telegram" "Вход через Telegram · Brenvio"
ASSET_PAGE="/"
if [[ "${CABINET_ENABLED:-false}" == true ]]; then
  LOGIN_PATH="/auth/telegram"
  if [[ "${EMAIL_AUTH_UI_ENABLED:-false}" == true ]]; then
    LOGIN_PATH="/login"
    check_page "/login" "Вход в Brenvio · Brenvio"
    check_page "/register" "Регистрация · Brenvio"
    check_page "/verify-email" "Подтверждение почты · Brenvio"
    check_page "/forgot-password" "Восстановление доступа · Brenvio"
    check_page "/reset-password" "Новый пароль · Brenvio"
  fi
  ASSET_PAGE="$LOGIN_PATH"
  for path in / /workspace /projects /projects/p-little-feet /documents /settings; do
    check_cabinet_redirect "$path"
  done
  if [[ "$BASE" == https://* ]]; then
    check_requires_session "/api/v2/me"
    if [[ "${WORKSPACE_UI_ENABLED:-false}" == true ]]; then
      check_requires_session "/api/v2/projects/00000000-0000-4000-8000-000000000000/threads"
      if [[ "${WORKSPACE_IMAGES_UI_ENABLED:-false}" == true ]]; then
        check_requires_session "/api/v2/messages/00000000-0000-4000-8000-000000000000/artifacts/00000000000000000000000000000000"
      fi
    fi
  fi
else
  check_page "/" "Рабочий стол · Brenvio" preview
  check_page "/workspace" "AI Workspace · Brenvio" preview
  check_page "/projects" "Проекты · Brenvio" preview
  check_page "/projects/p-little-feet" "Проект · Brenvio" preview
  check_page "/documents" "Документы · Brenvio" preview
  check_page "/settings" "Настройки · Brenvio" preview
fi

if [[ "${CABINET_ENABLED:-false}" == true && "${EMAIL_AUTH_UI_ENABLED:-false}" == true && "${ACCOUNT_LINK_UI_ENABLED:-false}" == true ]]; then
  check_page "/link" "Подключение Telegram · Brenvio"
  check_private_headers "/link"
  check_cabinet_redirect "/telegram-archive"
  if [[ "${EMAIL_ATTACHMENT_UI_ENABLED:-false}" == true ]]; then
    check_page "/attach-email" "Добавление почты · Brenvio"
    check_page "/attach-email/confirm" "Управление почтой · Brenvio"
    check_private_headers "/attach-email/confirm"
  else
    check_status "/attach-email" 404
    check_status "/attach-email/confirm" 404
  fi
else
  check_status "/link" 404
  check_status "/attach-email" 404
  check_status "/attach-email/confirm" 404
fi

code=$(curl -s -o /dev/null -w '%{http_code}' -m 10 "$BASE/this-page-does-not-exist") || code=000
[[ "$code" == "404" ]] && ok "unknown route -> 404" || bad "unknown route -> HTTP $code"

curl -fsS -m 10 "$BASE$ASSET_PAGE" -o "$tmp/home.html" || true
asset=$(grep -oE '/_next/static/[^"]+\.(js|css)' "$tmp/home.html" | head -n1 || true)
if [[ -n "$asset" ]]; then
  code=$(curl -s -o /dev/null -w '%{http_code}' -m 10 "$BASE$asset") || code=000
  [[ "$code" == "200" ]] && ok "static asset $asset" || bad "static asset $asset -> HTTP $code"
else
  bad "no /_next/static asset referenced in HTML"
fi
grep -q 'name="robots" content="noindex' "$tmp/home.html" && ok "meta robots noindex" || bad "meta robots noindex missing"

robots=$(curl -fsS -m 10 "$BASE/robots.txt" || true)
[[ "$robots" == *"Disallow: /"* ]] && ok "robots.txt disallows all" || bad "robots.txt: $robots"

for path in /manifest.webmanifest /icon.svg /opengraph-image; do
  code=$(curl -s -o /dev/null -w '%{http_code}' -m 20 "$BASE$path") || code=000
  [[ "$code" == "200" ]] && ok "$path" || bad "$path -> HTTP $code"
done

headers=$(curl -sS -D - -o /dev/null -m 10 "$BASE$ASSET_PAGE" | tr -d '\r' | tr 'A-Z' 'a-z')
for h in "x-robots-tag: noindex" "x-content-type-options: nosniff" "x-frame-options: deny" "content-security-policy:" "referrer-policy:"; do
  [[ "$headers" == *"$h"* ]] && ok "header $h" || bad "header '$h' missing"
done
[[ "$headers" == *"x-powered-by"* ]] && bad "x-powered-by header exposed" || ok "no x-powered-by"
script_policy=$(sed -nE 's/^content-security-policy: .*script-src ([^;]+).*/\1/p' <<< "$headers")
[[ "$script_policy" =~ \'nonce-[^\']+\' && "$script_policy" != *"unsafe-inline"* && "$script_policy" != *"unsafe-eval"* ]] && \
  ok "CSP uses a production script nonce" || bad "script CSP is missing its nonce or permits unsafe scripts"
if [[ "$BASE" == https://* ]]; then
  [[ "$headers" == *"strict-transport-security:"* ]] && ok "HSTS" || bad "HSTS missing"
fi

if (( fail )); then echo "SMOKE TEST FAILED"; exit 1; fi
echo "SMOKE TEST PASSED"
