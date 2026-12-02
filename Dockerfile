# Build the static site, then serve it from an unprivileged nginx.
# The Debian-slim build stage is the only stage that runs npm. Server-only
# native modules are deliberately not compiled (--ignore-scripts below): the
# static build never imports them, and a slim image has no Python/compiler.
# The runtime stage stays Alpine and only serves files.
FROM node:22-bookworm-slim AS build
WORKDIR /app

# Build args let CI inject the public site configuration without baking a .env.
ARG PUBLIC_SITE_URL=https://apinex.bond
ARG PUBLIC_APP_URL=https://apinex.bond
ARG PUBLIC_API_BASE_URL=https://api.apinex.bond/v1
ARG PUBLIC_STATUS_URL=
ARG PUBLIC_CONTACT_ENDPOINT=
ENV PUBLIC_SITE_URL=$PUBLIC_SITE_URL \
    PUBLIC_APP_URL=$PUBLIC_APP_URL \
    PUBLIC_API_BASE_URL=$PUBLIC_API_BASE_URL \
    PUBLIC_STATUS_URL=$PUBLIC_STATUS_URL \
    PUBLIC_CONTACT_ENDPOINT=$PUBLIC_CONTACT_ENDPOINT

COPY package.json package-lock.json ./
# This stage only builds the static site (`build:site`). Server-only native
# modules from the lockfile (better-sqlite3) are never imported by it, and
# compiling them would need python3/make/g++ in this slim image. Without
# --ignore-scripts npm ci tries exactly that and the build dies in node-gyp.
# If a future site-build step imports a native module, this fails loudly here —
# add the toolchain then, not a compiler to every build.
RUN npm ci --no-audit --no-fund --ignore-scripts

COPY . .
# `build` is the gate bundle in package.json; this image serves the Astro site.
RUN npm run build:site

FROM nginxinc/nginx-unprivileged:1.27-alpine AS runtime
COPY deploy/security-headers.conf /etc/nginx/snippets/security-headers.conf
COPY deploy/nginx.conf /etc/nginx/conf.d/default.conf
# Rate-limit zones (http context). Must ship with the server file above:
# default.conf references the zone names, nginx refuses to start without them.
# Prefix 00-/01- is load order, not style: conf.d/*.conf is included
# alphabetically and default.conf (d) references both the zone names and the
# json_analytics format. Unprefixed files (l/r) load after it and nginx exits
# with "unknown log format" / "unknown limit_req_zone".
COPY deploy/ratelimit-zones.conf /etc/nginx/conf.d/01-ratelimit-zones.conf
# http-level hardening (version disclosure off).
COPY deploy/http-hardening.conf /etc/nginx/conf.d/http-hardening.conf
# Structured JSON access log format, referenced by default.conf.
COPY deploy/log-format-json.conf /etc/nginx/conf.d/00-log-format-json.conf
COPY --from=build /app/dist /usr/share/nginx/html

EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s \
  CMD wget -q -O /dev/null http://127.0.0.1:8080/ || exit 1
