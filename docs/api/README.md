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
- **Real body schemas on core routes (528 operations):** auth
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
  blackouts/slots/book/cancel/confirm-payment (13),
  site-builder templates/sites/members/publish/domain/entries/
  pages/render (16), miniapps store/scopes/apps/versions/review/
  publish/installs/upgrade/can-launch/launch (14), developer
  register/listings/versions/review/publish/rollback/api-keys/
  revenue-split (15), search query/suggest/documents/stats/
  kill-switch (8 — every search route), reputation profiles/
  events/moderate/score/badges/privacy/credential/disputes (14),
  tenant my-invites + invite-by-identifier (2) and identity terms
  versions list/register/make-effective (3), and every
  sso client/authorize/consent/token/revoke/introspect/userinfo/
  kill-switch (18), ads advertiser/campaign/ad/review/serving/
  events/report/audit/kill-switch (37), automation catalogue/
  definitions/workflows/runs/quota/templates/webhook/kill-switch
  (22) and analytics ingest/batch/summary/timeseries/funnel/
  retention/breakdown/export/count/privacy/purge/kill-switch (16),
  and every files upload/list/quota/scan-state/audit/sweep/link/
  scan-callback/complete/abort/delete/kill-switch (17), audit
  entries/head/verify/export/legal-hold/retention/kill-switch
  (10), domains slug check/suggest/claim/rename/release/ban,
  custom-domain add/reissue/verify/ssl/routing, reserved,
  resolve, audit and kill-switch (23), language health/
  enrollments/vocab/frames/packs/cards/drills/progress/attempts/
  kill-switch (24), ai status/complete/tutor/usage/budgets/
  kill-switch (7) and earning listings/coupons/orders/
  entitlements/balance/ledger/payouts/affiliate/reviews/
  kill-switch (35), and every remaining tenant route incl.
  kill-switch/list/platform-list/settings/members/invites/accept/
  decline/revoke/role/remove/submit-review/activate/suspension/
  exports/quotas (19 more; tenant 23/23), wallet statement/limits/
  transfers/escrow create/release/refund/dispute/resolve/freeze/
  unfreeze (10 more; wallet 25/25), billing prices/webhook/refunds/
  splits (6 more; billing 12/12), payments providers/summary/list/
  get/reconcile (5 more; payments 9/9) and every rbac matrix/
  effective/check/assignments/custom-roles route (10)
  route carry
  request/response schemas read
  out of the handlers/services/validation code
  (`apps/api/src/server/openapi-overrides/`, one file per module
  merged by `openapi-overrides.js`), marked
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
  non-numeric values ignored, site locale/timezone/settings and
  developer listing description stored exactly as sent, search
  limit/offset truncation+clamping and future-publishedAt clamping,
  reputation exact-"true" includeRevoked, invite identifier
  trim/lowercase/@-stripping, tenant suspension only-literal-false
  reactivates and settings brandColor lowercasing vs exact locale,
  wallet/billing non-string ids treated as "" and statement/price
  paging parseInt/clamp with non-numeric limit as an empty page,
  billing taxInclusive/trialDays non-number defaults and split
  non-array shares as [], payments empty status/providerId filters
  as no filter, rbac canDelegate Boolean() and activeOnly exact-
  "true")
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
  hostId, slot from/to/onlyAvailable and book `Idempotency-Key`,
  site-builder entry filters/sort/paging, miniapps store
  category/q, developer listings kind, search suggest
  prefix/q/limit, reputation score context and badges
  includeRevoked, sso authorize/token aliases and Bearer userinfo,
  ads eligible context/limit, campaign events status/limit and
  report from/to, automation runs workflowId/status, template
  install and webhook signature/event-id headers, analytics
  range/name, bucket, retention and breakdown/export params,
  files list status/owner/search/limit/cursor, audit entry
  filters/limit/cursor/order and verify anchors, domains slug
  check/suggestions and resolve host, language content/due/
  progress/attempts filters, earning catalog filters, order
  role, balance/ledger currency and paging, tenant platform-list
  status/kind/limit/offset, wallet statement walletId/limit/cursor
  and limits walletId, billing price paging and webhook signature,
  payments list status/providerId, rbac scope/tenantId/userId/
  activeOnly and assignment-revoke reason).
  Paid/escrow honesty is in the schemas: the wired app injects no
  freelance escrow verifier (fund is 503, milestone stays
  pending_funding; approve records ledger instructions, not a
  payment), no creator entitlement lookup (paid/members bodies stay
  locked, payout requests are `requested`, never paid), no
  portfolio institution resolver (owner claims stay self_reported)
  and no booking paymentVerifier/refundProcessor (paid bookings
  stay pending_payment, refunds stay pending). Platform honesty
  likewise: no DNS checker is wired (domain verify is 503, the
  domain stays pending_dns, and a TXT mismatch with a checker
  would be a 200 still-pending, not an error), no reputation
  credential secret (export/verify 503), developer API keys are
  issued/verified but are not an auth path for any route, search
  document reputation is derived from the owner's real score,
  invite-by-identifier answers one uniform 202 whether the target
  exists, is already a member, or does not exist, and terms admin
  registration is real-versions-only (contentRef + SHA-256 hash;
  the seeded v1 stays an honestly-marked placeholder). Growth
  honesty likewise: sso is OAuth 2.0 + userinfo, not certified
  OIDC (no id_token/JWKS/discovery; JSON bodies only, authorize
  needs a session); an ads budget cap is a cap, not collected
  money, serving has no auction, and the event viewer is the
  session account (anonymous ingestion is not offered); automation
  has no scheduler/worker and no injected handlers/secret
  resolver/payment verifier by default (handlerRequired steps end
  no_handler, inbound webhooks 503 NO_HANDLER, paid template
  installs stay 402); analytics rejects PII-looking keys/values
  (422, never stripped), rates with a zero denominator are null,
  and privacy operations are never kill-switch gated.
  Infra/AI/earning honesty likewise: file bytes never pass
  through the JSON server and no transfer/scanner/delivery port
  is wired, so complete/scan-callback/link-redeem are honest
  503s (the link is not consumed, no file is reported clean or
  bytes-deleted); audit evidence has no HTTP append route, reads
  and legal-hold setting are never kill-switch gated, and an
  invalid chain verifies as 200 valid:false with named errors;
  domains has no DNS resolver or SSL provider, so verify stays
  pending_dns (200 dns_resolver_not_configured) and SSL pending,
  and servable needs verified + SSL-active + routing evidence;
  language ships zero content (admin packs with provenance,
  published-only for learners, CEFR labelled content mastery);
  ai has no provider/model catalogue and a zero default budget,
  so complete/tutor are 503 AI_PROVIDER_NOT_CONFIGURED, never
  fabricated; earning's payment-confirmed route is not mounted
  over HTTP (paid orders stay pending_payment until the host
  confirms a verified webhook in-process), refunds/payout-paid
  record ledger/provider-reference facts without moving money,
  and raw account-number payout destinations are rejected.
  Money/tenant/rbac honesty likewise: no licensed wallet provider,
  billing gateway or payments provider is wired by default
  (wallets stay pending_provider and outgoing transfers/escrow are
  refused, billing webhooks/refunds and payment charges are honest
  503s, the providers list is empty, summaries count recorded
  settlements only); billing split reads answer 409 (no 404) and a
  refund.succeeded webhook takes the success-settle path as
  implemented; tenant identifier invites stay anonymized in the
  owner list, platform tenant list includes closed tenants, and
  the membership kill-switch check in accept/decline/revoke/
  change-role/remove-member sits inside the not-found/self/
  non-self branches exactly as implemented; rbac bootstrap and
  kill-switch toggling are host-only (not routed), tenant system
  roles are managed through membership (409 over rbac assignment),
  custom-role grants need tenant membership, checks fail closed
  (empty effective list) while the module switch is off, and
  revocation is never kill-switch gated.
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

Add the schema to the module's file under
`apps/api/src/server/openapi-overrides/` (shared builders live in
`helpers.js`; a new module gets a new file registered in the
`openapi-overrides.js` aggregator, whose merge throws on a
duplicate operation key across modules — the former single file
outgrew the 450 KiB auto-push limit and was split in Wave 28, and
a test keeps every override file under that limit), keyed by
`"METHOD /path"`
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
