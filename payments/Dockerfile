FROM node:22-alpine

# Repo-relative layout, identical to the working tree: code in /app/payments,
# migrations in /app/deploy/db. The `../../deploy/db` math in
# src/migrations.mjs resolves to the same place on disk and in the image, so
# the boot guard and /metrics read one directory instead of a code constant.
# Build context is the repository root (deploy/docker-compose.payments.yml,
# deploy/hosting/container-run.sh): code copies carry the payments/ prefix, the
# migrations come from deploy/db.
WORKDIR /app/payments
ENV NODE_ENV=production

# Dependencies first so source changes do not invalidate the install layer.
COPY payments/package.json payments/package-lock.json ./
RUN npm ci --omit=dev

COPY payments/src ./src
COPY payments/scripts ./scripts
# Without this directory the service must not start and the scrape must not
# pretend: both fail loud instead of reporting zero pending migrations.
COPY deploy/db /app/deploy/db

USER node
EXPOSE 8090
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8090/api/payments/health >/dev/null || exit 1

CMD ["node", "src/server.mjs"]
