# syntax=docker/dockerfile:1
# MAIN deployment image. Two targets from one codebase (one pinned
# runtime dependency: pg, SEC-33).
#   docker build --target api -t main-api .
#   docker build --target web -t main-web .
# Node 24 matches .nvmrc (engines: >=22.18; .ts modules use type stripping).
# No secrets are baked in: every value arrives via the environment at run
# time (see .env.example and docs/DEPLOYMENT.md).

FROM node:24-alpine AS base
ENV NODE_ENV=production
WORKDIR /app

# --- API -------------------------------------------------------------------
# apps/api plus packages/db (Wave 17: postgres-wiring.js imports the
# db adapter by relative path when DATABASE_URL is set). The pinned
# `pg` driver (SEC-33) is installed lockfile-exact into /app, where
# Node resolution from packages/db finds it. Tests are excluded by
# .dockerignore.
FROM base AS api
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund \
 && npm cache clean --force
COPY --chown=node:node apps/api ./apps/api
COPY --chown=node:node packages/db ./packages/db
USER node
ENV HOST=0.0.0.0 \
    PORT=4000
EXPOSE 4000
# Liveness only: /health says the process is up. /health/ready is a
# readiness gate (503 while persistence is in-memory or partial) and must
# never be the container healthcheck, or Docker would restart-loop a
# process that is honestly reporting "not ready yet".
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||4000)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
STOPSIGNAL SIGTERM
CMD ["node", "apps/api/src/server/server.js"]

# --- Web build -------------------------------------------------------------
FROM base AS web-build
COPY apps/web ./apps/web
RUN node apps/web/build.mjs

# --- Web runtime -----------------------------------------------------------
# Static shell + same-origin /api and /health proxy to API_ORIGIN.
FROM base AS web
COPY --chown=node:node apps/web/server.mjs ./apps/web/server.mjs
COPY --from=web-build --chown=node:node /app/apps/web/dist ./apps/web/dist
USER node
ENV PORT=4173 \
    API_ORIGIN=http://api:4000
EXPOSE 4173
# Liveness of the web process itself: the static shell. /health on this
# port is proxied to the API, so it would report API state, not web state.
HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||4173)+'/').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
STOPSIGNAL SIGTERM
CMD ["node", "apps/web/server.mjs"]
