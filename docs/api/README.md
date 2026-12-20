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
- **Real body schemas on core routes (197 operations):** auth
  register/login/step-up/MFA (9), tenant create/context (2), wallet
  payout-destinations (5), wallet account/balance/top-up/payout/
  points (10), billing checkout/payment-intent/subscription/
  invoices (6), payments charge/refund/webhook (4), institution
  onboarding + preview (2), exam attempt start/submit (2), fees
  invoices/collections (9), community groups/posts/comments/
  reactions/Q&A (12), chat conversations/messages/read/reactions
  (10), support tickets/replies/notes/status/assign/priority/CSAT/
  stats (10) and notifications inbox/preferences/enqueue/stats/
  process-queue/cancel (9 — every notifications route), learning
  courses/lessons/enrol/progress (11), courses catalog/authoring/
  lessons/enrol (11), books catalog/shelf/bookmarks/authoring/
  chapter-read (11), shop catalog/shops/products/checkout/
  orders (12), freelance gigs/proposals/contract/milestone
  fund/submit/approve (12), creator profiles/tiers/content/
  access/follow/payout-request (13), portfolio profile/publish/
  projects/skills/CV/public snapshot+CV (12), jobs board/employers/
  job/application pipeline (12) and booking offerings/availability/
  blackouts/slots/book/cancel/confirm-payment (13) carry
  request/response schemas read
  out of the handlers/services/validation code
  (`apps/api/src/server/openapi-overrides.js`), marked
  `x-schema-status: "documented"` with exact 2xx statuses and the
  real error codes. Where the server coerces instead of rejecting
  (locale, rememberMe, atPeriodEnd, non-string ids treated as `""`,
  community `String(body ?? "")`, chat/support `Number()` query and
  cursor values, clamped notification limits, null meaning "use the
  default", courses `Boolean()` flags, books clamped
  `Number()`/truncated paging and exact-`"true"` query flags, shop
  currency uppercasing and `new Date()` sale dates, learning/books/
  shop slug lowercasing vs courses' exact slug, freelance/creator/
  jobs currency uppercasing vs booking's exact-uppercase currency,
  gig kind/category and job enum lowercasing, portfolio ""/null
  clearing and slug derivation, booking absent-only defaults where
  an explicit null is refused, Number()-truncated list paging with
  non-numeric values ignored)
  or answers malformed credentials with the generic `AUTH_INVALID`,
  the schema description says so. Query/header parameters are
  documented only where the handler actually reads them
  (`walletId`, invoice paging/filters, `Idempotency-Key`,
  webhook signature, community paging/search, chat
  `beforeSeq`/`limit`, support ticket filters, inbox
  `unreadOnly`/`limit`, learning paging/status/level/search and
  enrol `Idempotency-Key`, courses `includeDrafts`, books catalog/
  shelf filters, shop product filters, checkout `Idempotency-Key`
  and orders `as`, freelance gig filters, creator/profile/content
  paging and payout `Idempotency-Key`, portfolio public
  skill/q/theme/paging, jobs board/employer filters, booking
  hostId, slot from/to/onlyAvailable and book `Idempotency-Key`).
  Paid/escrow honesty is in the schemas: the wired app injects no
  freelance escrow verifier (fund is 503, milestone stays
  pending_funding; approve records ledger instructions, not a
  payment), no creator entitlement lookup (paid/members bodies stay
  locked, payout requests are `requested`, never paid), no
  portfolio institution resolver (owner claims stay self_reported)
  and no booking paymentVerifier/refundProcessor (paid bookings
  stay pending_payment, refunds stay pending).
- **Envelope-only bodies everywhere else:** the
  route table carries no body schemas, so none are invented. Those
  operations are marked `x-schema-status: "envelope-only"`; success
  is the proven `{ data, requestId }` envelope with free-form
  `data`, errors are
  `{ error: { code, message: { en, bn }, details? }, requestId }`,
  and the exact 2xx status is documented as `2XX`, not guessed.
  Query parameters are likewise not invented per endpoint.
- **Wildcard mounts** (`/api/v1/<module>/*`, function-style handlers)
  appear as `{wildcard}` with `x-wildcard-handler: true`; their
  internal sub-paths are not separate operations.

## Adding a real schema for an endpoint

Add the schema to `CORE_SCHEMA_OVERRIDES` in
`apps/api/src/server/openapi-overrides.js`, keyed by `"METHOD /path"`
(router pattern form) with any of `summary`, `description`,
`requestBody`, `parameters`, `responses` — fields/types/required
read from the handler and service code, never guessed from the route
name. The generator passes the overrides to
`buildOpenApiDocument(routes, { overrides })`; an operation with a
real `requestBody`/`responses` becomes `x-schema-status:
"documented"` (a summary alone does not), and an exact 2xx in the
override replaces the generated `2XX`. `operationId`, tags and
`x-permission` are route-table facts and cannot be overridden.
Overrides are validated at generation time: unknown keys, malformed
schemas (bad type, required field without a property schema,
uncompilable pattern, contradictory bounds — `minimum` above
`maximum`, exclusive bounds closing the range, length/item/property
counts that are not non-negative integers; negative numeric bounds
such as `utcOffsetMinutes` minimum −720 are legitimate and allowed),
non-exact response keys — and an override
naming a route that no longer exists — all throw `SPEC_DRIFT`, so
stale or broken schemas cannot survive silently.

Generator: `apps/api/src/server/openapi.js` (pure, deterministic —
sorted output, no timestamps; duplicate routes / operationId
collisions / invalid permissions fail loudly). Structural self-check:
`validateOpenApiDocument()` (unique operationIds, declared path
params/tags, resolvable `$ref`s, security consistent with
`x-permission`) — a consistency check, not a full OpenAPI schema
validation; no external validator dependency is taken.
