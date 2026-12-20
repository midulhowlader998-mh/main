# Deployment

How to run MAIN (API + web) with Docker or bare Node, what every
environment variable does, and how health/readiness probes must be wired.

**Honest current state.** The API entry point
(`apps/api/src/server/server.js`) wires the real modules. Without
`DATABASE_URL` persistence is **in-memory**: a restart loses
accounts/tenants/assignments. With `DATABASE_URL` set (Wave 17,
`apps/api/src/server/postgres-wiring.js`) PostgreSQL is wired in
partially: **identity + tenant are durable** (async SQL repositories),
**26 modules hydrate a boot snapshot** from the DB (runtime writes
are not write-through yet), and **11 tenant-scoped modules stay
in-memory**. Either way `GET /health/ready` returns **503 by design**
(`persistence.mode` is `in-memory` or `postgres-partial`, with the
exact module lists) until write-through persistence lands for every
module. That is the readiness system telling the truth, not a bug to
silence. Consequences for deployment today:

- Run **exactly one API replica**. More replicas would each hold
  different in-memory/snapshot state.
- Do not put real user data on it yet (accounts/tenants survive a
  restart in database mode; most other writes do not).
- Setting `DATABASE_URL` requires the `pg` driver installed where
  the API runs and **every module's migrations applied first**
  (`packages/db` CLI, one scope per module). An unreachable or
  unmigrated database **aborts boot** — there is no silent fallback
  to in-memory.

## Images

One `Dockerfile`, two targets (Node 24, matching `.nvmrc`; zero npm
dependencies, so there is no install step to cache or audit):

```bash
docker build --target api -t main-api .
docker build --target web -t main-web .
```

- `api` — copies `apps/api` plus `packages/db` (the adapter
  `postgres-wiring.js` imports when `DATABASE_URL` is set; the `pg`
  driver itself is not bundled — install it into the image for
  database mode, or boot aborts with `DB_DRIVER_MISSING`). Tests,
  docs, tools and `.env*` are excluded by
  `.dockerignore`. Runs as the unprivileged `node` user, `HOST=0.0.0.0`,
  `PORT=4000`, `SIGTERM` stops it (the entry point closes gracefully).
- `web` — builds `apps/web/dist` in a build stage (the build validates
  i18n parity and rejects fake-claim copy), then ships `dist/` plus
  `server.mjs`: the static shell with a same-origin proxy of `/api/*`
  and `/health*` to `API_ORIGIN` (default `http://api:4000`, the compose
  service name). `PORT=4173`, unprivileged `node` user.

No secret is ever baked into an image. Configuration arrives only via
the environment at run time.

## Run

Compose (recommended for local/staging):

```bash
cp .env.example .env        # fill in real values in .env only
docker compose up --build   # web on :4173, api on :4000
docker compose --profile db up --build   # + Postgres (needs POSTGRES_PASSWORD in .env)
```

Host ports are overridable: `WEB_PORT`, `API_PORT`, `DB_PORT`.
Containers run read-only with all capabilities dropped and
`no-new-privileges`.

Plain Docker:

```bash
docker run --rm --env-file .env -p 4000:4000 main-api
docker run --rm -e API_ORIGIN=http://host.docker.internal:4000 -p 4173:4173 main-web
```

Bare Node (>= 22.18, 24 pinned):

```bash
HOST=0.0.0.0 PORT=4000 node apps/api/src/server/server.js
node apps/web/build.mjs && PORT=4173 API_ORIGIN=http://127.0.0.1:4000 node apps/web/server.mjs
```

The code reads `process.env` only — there is no dotenv loader, so a
`.env` file does nothing unless your shell, compose `env_file`, or your
platform's secret manager injects it.

## Environment variables

Authoritative list with comments: [`.env.example`](../.env.example).
Summary (`configFromEnv` in `apps/api/src/server/app.js` validates and
fails fast on malformed values):

| Variable | Default | Notes |
|---|---|---|
| `NODE_ENV` | — | Set `production` when deployed. |
| `PORT` / `HOST` | `4000` / `127.0.0.1` | API listen address; containers set `HOST=0.0.0.0`. Web uses `PORT` too (4173 in its image). |
| `CORS_ORIGINS` | empty | Comma-separated cross-origin browser allowlist. Empty = same-origin only (the web-proxy setup). |
| `TENANT_ROOT_DOMAIN` | `localhost` | Root domain tenant subdomains hang off. |
| `SESSION_COOKIE_SECURE` | `true` | Keep `true` (HTTPS). `false` is dev-only plain-http. |
| `SESSION_COOKIE_SAMESITE` | `Lax` | Session cookie SameSite. |
| `RATE_LIMIT_ENABLED` | `true` | Keep enabled in production. |
| `RATE_LIMIT_MAX` / `RATE_LIMIT_WINDOW_MS` | `300` / `60000` | Per-IP global bucket. |
| `RATE_LIMIT_AUTH_MAX` / `RATE_LIMIT_AUTH_WINDOW_MS` | `30` / `900000` | Strict credential bucket. |
| `RATE_LIMIT_ACCOUNT_MAX` / `RATE_LIMIT_ACCOUNT_WINDOW_MS` | `600` / `60000` | Per-account bucket after session verify. |
| `TRUST_PROXY` | `false` | `true` **only** behind a proxy you control that overwrites `X-Forwarded-For`; otherwise clients spoof IPs past rate limits. |
| `API_ORIGIN` | `http://127.0.0.1:4000` | Web proxy target; `off` disables the proxy. |
| `DATABASE_URL` | — | API PostgreSQL wiring + `packages/db` migration CLI. Empty = in-memory. Needs `pg` driver + all module migrations. Real value only in `.env`/secret manager. |
| `DATABASE_SSL_MODE` | auto | `disable` (loopback only, refused remotely) \| `require` \| `verify-full`. Unset = verify-full remotely. |
| `MAIL_PROVIDER` | `none` | `smtp` \| `resend` \| `none`. Unset/none = mail honestly `not_configured` (verification/recovery cannot send, readiness `mail` fails). A named provider with incomplete settings aborts boot (`MAIL_CONFIG_INVALID`). |
| `MAIL_FROM` | — | Sender for smtp/resend: `Name <no-reply@your-domain>`; domain must be provider-verified (SPF/DKIM). |
| `RESEND_API_KEY` | — | Resend only. Secret. |
| `SMTP_HOST` / `SMTP_PORT` / `SMTP_SECURE` | — / `587` / by port | SMTP only; 587 = STARTTLS, 465 = implicit TLS. Credentials/mail refused over plaintext. |
| `SMTP_USER` / `SMTP_PASS` | — | SMTP auth, both or neither. Secret. |
| `SMTP_ALLOW_INSECURE` | `false` | Dev/loopback plaintext SMTP only. Never in production. |
| `APP_BASE_URL` | — | Public web origin for `#/verify` / `#/reset` mail links. Unset = token-only mail. |
| `POSTGRES_USER` / `POSTGRES_DB` / `POSTGRES_PASSWORD` | `main` / `main` / **none** | Compose `db` profile only. Password has no default; compose refuses to start without one set in `.env`. |

Secrets rules: real values live in `.env` (git- and docker-ignored) or
your platform secret manager — never in the repo, image, compose file,
or logs. `.env.example` contains placeholders only.

## Health and readiness

Liveness is not readiness (`apps/api/src/server/health.js`):

| Endpoint | Meaning | Use as |
|---|---|---|
| `GET /health` | Process is up. Claims nothing more. `200 {status:"ok", service, uptimeSeconds}` | **Liveness probe** and container `HEALTHCHECK`. |
| `GET /health/ready` | `200` only when every check passes; otherwise `503` with the exact failing checks. | **Readiness probe** (traffic gating) only. |
| `GET /health/modules` | Paginated per-module state (`?limit=&offset=`, max 100). | Diagnostics / module navigation. |

Readiness checks: `auth` configured, `rbac` checker present when
dotted-permission routes exist, `csrf` enforced, `rateLimit` state,
`modulesLoaded` (all discovered modules loaded, none failed/missing),
`modulesWired` (at least one module actually wired), plus
caller-declared gates: `mail` (Wave 19; present when the server is
started via `server.js` — ok only after proof: a provider acceptance
or SMTP verify probe, so configured-but-unverified and
not_configured both fail it) and `persistence`, which fails while persistence
is in-memory or Postgres-partial, and — in database mode — a live
`database` check (fresh `SELECT 1` per readiness call, never a
cached boot result; a DB that dies after boot turns it red). So
today `/health/ready` is `503` with `persistence.ok=false` in both
modes; it turns `200` only when every module's persistence is
durable write-through and every other check passes. Never "fix" a red readiness
by pointing probes at `/health` and calling it ready, and never use
`/health/ready` as a liveness probe — an orchestrator would
restart-loop a healthy process that is honestly not ready.

The web process has no health endpoint of its own: `/health*` on the
web port is proxied to the API (so module navigation reads live API
state). Web liveness is `GET /` (the static shell). If the API is down,
the proxy answers an honest `502 API_UNREACHABLE` envelope instead of
pretending.

### Probe wiring

Docker/compose healthchecks are already in the `Dockerfile` and
`docker-compose.yml` (liveness only). Kubernetes equivalent:

```yaml
livenessProbe:
  httpGet: { path: /health, port: 4000 }
  periodSeconds: 30
readinessProbe:
  httpGet: { path: /health/ready, port: 4000 }
  periodSeconds: 10
```

Until persistence is durable, readiness will keep the pod out of the
Service endpoints — correct behaviour for real traffic, and the reason
staging access today goes through the web proxy / direct port instead.

### Verify a deployment by hand

```bash
curl -s localhost:4000/health            # {"data":{"status":"ok",...}}
curl -s -o /dev/null -w '%{http_code}\n' localhost:4000/health/ready   # 503 today (persistence partial/in-memory)
curl -s 'localhost:4000/health/modules?limit=5'
curl -s localhost:4173/ | head           # web shell
curl -s localhost:4173/health            # proxied API liveness
```

A deployment is only "working" when a real flow completes end to end
(e.g. register → login → authenticated request through the web origin),
not when `/health` answers. And until `/health/ready` is `200`, it is
not production-ready for user data, whatever else passes.

## Reverse proxy / TLS

Terminate TLS at your proxy/load balancer and forward to web (4173)
and/or API (4000). Keep web and API same-origin where possible (the web
proxy exists for exactly this; session + CSRF cookies stay first-party).
If the API is exposed cross-origin instead, set `CORS_ORIGINS` to the
exact web origin and the `main-api-base` meta tag in the web shell.
Behind your own proxy that overwrites `X-Forwarded-For`, set
`TRUST_PROXY=true`; anywhere else leave it `false`. Keep
`SESSION_COOKIE_SECURE=true` — it requires HTTPS (or localhost).

## Rollback

Images are immutable and config is environment-only, so rollback is
redeploying the previous image tag with the same environment. In
in-memory mode there is no upgrade state to unwind; in database
mode identity/tenant rows (and any snapshot data) are real, so
follow `packages/db` migration discipline (forward + paired down
migrations) before rolling back code past a schema change.
