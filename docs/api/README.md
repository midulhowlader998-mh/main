# API documentation (OpenAPI)

`openapi.json` in this directory is an **OpenAPI 3.1** document
**generated from the live wired route table** — never hand-edit it.
The full file exceeds the auto-push per-file limit (450 KiB), so it is
gitignored and the committed copy is its exact byte partition under
[`parts/`](parts/) (`openapi-part-01.txt` …, each ≤ 360,000 bytes, line
boundaries — the same pattern as the master plan and developer docs).
Reassemble with `cat docs/api/parts/openapi-part-*.txt > docs/api/openapi.json`;
generation always rewrites both, and the drift test reads the parts.
The generator boots the real app (`createWiredApp()`, in-memory, no
database/mail env) and documents `router.list()`: the routes actually
mounted, with the permission each was registered under. Static parsing
of `routes.*` files would be wrong here — wiring overrides some
module-declared permissions and deliberately does not mount some
routes.

## Commands

```sh
npm run openapi:generate   # rewrite docs/api/openapi.json + docs/api/parts/
npm run openapi:check      # exit 1 with SPEC_DRIFT + added/removed operations
node tools/generate-openapi.mjs --stdout   # print, write nothing
```

Drift is also a test: `apps/api/src/server/tests/openapi.test.js`
regenerates from the wired app and fails if the committed file differs
(developer-docs V1-API-08: document/implementation mismatch blocks
release). So: change a route → regenerate → commit both together.

## Live endpoint

`GET /api/v1/openapi.json` serves the same document generated from
that server instance's own route table (a stub `createApp()` honestly
documents only its stub routes). It is **ops-only**
(`platform.audit.read`, same SEC-19 gate as `GET /api/v1`): the
document carries every path + permission, so publishing it to
anonymous callers would undo the route-map protection. A
public/redacted developer variant is a separate product decision, not
yet made. The response uses the standard `{ data, requestId }`
envelope; the raw document is this directory's `openapi.json`.

## What the document does and does not claim

- **Exact:** every mounted method + path (`:param` → `{param}`),
  module tag, and `x-permission` — the gate the server enforces
  (`public`, `public:signature-verified` webhooks, `authenticated`,
  or a dotted RBAC code, deny-by-default).
- **Exact:** session-cookie auth (`__Host-session`; the wired app
  accepts no bearer token), `x-csrf-token` on cookie-authenticated
  writes to non-public routes, and the pipeline error responses
  (400/401/403/413/415/429/500 as applicable; `GET /health` is
  rate-limit-exempt and claims no 429).
- **Envelope-only bodies:** the route table carries no body schemas,
  so none are invented. Operations are marked
  `x-schema-status: "envelope-only"`; success is the proven
  `{ data, requestId }` envelope with free-form `data`, errors are
  `{ error: { code, message: { en, bn }, details? }, requestId }`,
  and the exact 2xx status is documented as `2XX`, not guessed.
  Query parameters are likewise not invented per endpoint.
- **Wildcard mounts** (`/api/v1/<module>/*`, function-style handlers)
  appear as `{wildcard}` with `x-wildcard-handler: true`; their
  internal sub-paths are not separate operations.

## Adding a real schema for an endpoint

Pass `overrides` to `buildOpenApiDocument(routes, { overrides })`
keyed by `"METHOD /path"` (router pattern form) with any of
`summary`, `description`, `requestBody`, `parameters`, `responses`.
The operation's `x-schema-status` becomes `"documented"`.
`operationId`, tags and `x-permission` are route-table facts and
cannot be overridden. An override naming a route that no longer
exists throws `SPEC_DRIFT` at generation time, so stale schemas
cannot survive a route removal.

Generator: `apps/api/src/server/openapi.js` (pure, deterministic —
sorted output, no timestamps; duplicate routes / operationId
collisions / invalid permissions fail loudly). Structural self-check:
`validateOpenApiDocument()` (unique operationIds, declared path
params/tags, resolvable `$ref`s, security consistent with
`x-permission`) — a consistency check, not a full OpenAPI schema
validation; no external validator dependency is taken.
