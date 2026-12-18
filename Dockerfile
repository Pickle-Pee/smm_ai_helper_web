# syntax=docker/dockerfile:1.7
# Brenvio web — production image (Next.js standalone output).
# Build:  docker build --build-arg SITE_URL=https://app.example.com --build-arg APP_VERSION=$(git rev-parse --short HEAD) -t brenvio-web:local .

ARG NODE_IMAGE=node:22-alpine@sha256:2dcba0c1231f6aeb65339ab6c76a46f4c1e5f697de5a48243abdcbf50edbc498

# ---------- 1. Dependencies (reproducible: package-lock.json + npm ci) ----------
FROM ${NODE_IMAGE} AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

# ---------- 2. Build ----------
FROM ${NODE_IMAGE} AS build
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
# Build-time only. Not secrets; never use NEXT_PUBLIC_* for anything sensitive.
ARG SITE_URL=http://localhost:3000
ARG APP_VERSION=dev
ARG ALLOW_INDEXING=false
ARG CABINET_ENABLED=false
ARG DOCUMENTS_UI_ENABLED=false
ARG WORKSPACE_UI_ENABLED=false
ARG WORKSPACE_IMAGES_UI_ENABLED=false
ARG EMAIL_AUTH_UI_ENABLED=false
ARG ACCOUNT_LINK_UI_ENABLED=false
ARG EMAIL_ATTACHMENT_UI_ENABLED=false
ARG PRIVACY_UI_ENABLED=false
ENV SITE_URL=${SITE_URL} APP_VERSION=${APP_VERSION} ALLOW_INDEXING=${ALLOW_INDEXING} CABINET_ENABLED=${CABINET_ENABLED} DOCUMENTS_UI_ENABLED=${DOCUMENTS_UI_ENABLED} WORKSPACE_UI_ENABLED=${WORKSPACE_UI_ENABLED} WORKSPACE_IMAGES_UI_ENABLED=${WORKSPACE_IMAGES_UI_ENABLED} EMAIL_AUTH_UI_ENABLED=${EMAIL_AUTH_UI_ENABLED} ACCOUNT_LINK_UI_ENABLED=${ACCOUNT_LINK_UI_ENABLED} EMAIL_ATTACHMENT_UI_ENABLED=${EMAIL_ATTACHMENT_UI_ENABLED} PRIVACY_UI_ENABLED=${PRIVACY_UI_ENABLED}
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN npm run build

# ---------- 3. Runtime ----------
FROM ${NODE_IMAGE} AS runner
WORKDIR /app
ARG APP_VERSION=dev
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    HOSTNAME=0.0.0.0 \
    APP_VERSION=${APP_VERSION}

# The standalone server runs directly with Node. Package managers are build-time only.
RUN apk --no-cache add --upgrade busybox=1.38.0-r13 && rm -f /var/log/apk.log \
    && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack /opt/yarn-v* \
    && rm -f /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /usr/local/bin/yarn /usr/local/bin/yarnpkg \
    && addgroup -S -g 1001 brenvio && adduser -S -u 1001 -G brenvio -H brenvio

COPY --from=build --chown=brenvio:brenvio /app/.next/standalone ./
COPY --from=build --chown=brenvio:brenvio /app/.next/static ./.next/static

LABEL org.opencontainers.image.title="brenvio-web" \
      org.opencontainers.image.source="https://github.com/Pickle-Pee/smm_ai_helper_web" \
      org.opencontainers.image.version="${APP_VERSION}"

USER brenvio
EXPOSE 3000
STOPSIGNAL SIGTERM

# No curl/wget needed: Node's fetch hits the liveness endpoint.
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "server.js"]
