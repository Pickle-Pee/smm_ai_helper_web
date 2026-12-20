FROM caddy:2-builder-alpine@sha256:9b3b78b3c3217d80a9c3b1ed0bef225f88a08b13b6ab49d2acb9c25236ce2d8b AS builder
ENV GOTOOLCHAIN=local CGO_ENABLED=0
WORKDIR /src
RUN --mount=type=cache,target=/go/pkg/mod --mount=type=cache,target=/root/.cache/go-build \
    go mod init brenvio.local/edge && \
    go get github.com/caddyserver/caddy/v2/cmd/caddy@v2.11.9 \
        github.com/smallstep/certificates@v0.31.0 \
        github.com/klauspost/compress@v1.20.2 golang.org/x/net@v0.65.0 go.opentelemetry.io/otel/sdk/log@v1.47.0 && \
    go build -trimpath -ldflags="-s -w" -o /usr/bin/caddy /go/pkg/mod/github.com/caddyserver/caddy/v2@v2.11.9/cmd/caddy/main.go

FROM caddy:2-alpine@sha256:003a97808e781aa9f7e75cc2f43d34d461099031faf5e20faefb9f61126836f0 AS caddy
# BusyBox creates the locked klogd account with the build day in shadow.
# Keep the release baseline day (2026-12-18 UTC) without changing the lock.
RUN apk --no-cache add --upgrade busybox=1.37.0-r35 zlib=1.4-r0 libssl3=3.5.10-r0 libcrypto3=3.5.10-r0 \
    && rm -f /var/log/apk.log \
    && sed -i 's/^klogd:!:[0-9]*:/klogd:!:20805:/' /etc/shadow \
    && grep -q '^klogd:!:20805:' /etc/shadow
COPY --from=builder /usr/bin/caddy /usr/bin/caddy

FROM nginx:stable-alpine@sha256:83cc137be6094da4a311e2882a048eb15d463ff06250f4c05dd611d27468bdce AS nginx
# BusyBox creates the locked klogd account with the build day in shadow.
# Keep the release baseline day (2026-12-18 UTC) without changing the lock.
RUN apk --no-cache add --upgrade busybox=1.37.0-r35 zlib=1.4-r0 \
    && rm -f /var/log/apk.log \
    && sed -i 's/^klogd:!:[0-9]*:/klogd:!:20805:/' /etc/shadow \
    && grep -q '^klogd:!:20805:' /etc/shadow
