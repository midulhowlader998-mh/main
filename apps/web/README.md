# @main/web — frontend shell + auth/dashboard + all 38 module pages (every API module except identity, which is the auth/profile screens)

Zero-dependency BN/EN web shell for MAIN (plain ESM, matching the rest of the
repo; no install step). Bangla is the default locale; exactly one বাংলা|EN
toggle in the header on every route, auth screens included. Light/Dark/কাগজ
themes mirror `packages/design` tokens. Mobile-first: bottom nav +
safe-area padding on small screens, top nav from 900px, 44px+ touch targets,
52px auth inputs.

Routes (hash-based, works on any static host): `#/` landing, `#/login`,
`#/register`, `#/recovery`, `#/reset?token=…`, `#/dashboard`,
`#/modules` + `#/modules/<slug>` (all-modules navigation, Wave 14),
`#/learning`, `#/wallet`, `#/shop`, `#/community` (Wave 15),
`#/tenants`, `#/institution`, `#/exam`, `#/fees` (Wave 16),
`#/creator` … `#/notifications` (Wave 17),
`#/attendance`, `#/admission`, `#/books`, `#/courses`, `#/language`,
`#/ai`, `#/ads`, `#/automation`, `#/analytics`, `#/domains`, `#/files`,
`#/audit`, `#/miniapps`, `#/sso`, `#/billing`, `#/payments`, `#/earning`,
`#/rbac` (Wave 18 Dev4 — the remaining pages), `#/terms`,
`#/settings/security`, `#/ops/kill-switch` (platform admin, Wave 24),
`#/ops/kill-switch-post-only` (search/reputation/miniapps, Wave 30),
anything else an honest not-found page.

**Wired to the API** (`src/api.js`, contract read from `apps/api`):
`POST /api/v1/auth/login`, `POST /api/v1/identity/accounts` (register;
`/auth/register` alias exists server-side), `POST /api/v1/auth/logout`,
`GET /api/v1/auth/me`, `GET /api/v1/identity/profile`,
`POST /api/v1/auth/recovery`, `POST /api/v1/auth/recovery/consume`.
Envelope `{data, requestId}` / `{error:{code, message:{en,bn}}, requestId}`;
session is the server's httpOnly cookie (this client never sees or stores a
token or password); cookie writes send the session-bound `x-csrf-token`
(read from the `__Host-csrf` cookie, else `GET /api/v1/auth/csrf`, cached
in memory only). Client validation mirrors `identity/validation.ts`
(email/handle/phone/password 10–128/age 18–60); the server re-validates.

**Honest errors, never fake success:** only a 401 from `/auth/me` means
"signed out". 501 `AUTH_NOT_CONFIGURED` (auth not wired server-side),
network failure, timeout and unreadable responses render as errors with the
server's own bn/en message + machine code. Register/recovery notices follow
the server's delivery state (`queued` / `not_configured` / `failed`) —
mail is never claimed sent when it was not. Dashboard overview shows the
signed-in account's real profile (escaped); learning/wallet link to their
pages; notifications has no web page yet and stays an explicit
"তথ্য নেই / No data yet" empty state. No fake users, balances, counts or
testimonials — the build fails if fake-claim patterns appear on any route.

**Learning / wallet / shop / community (Wave 15 Dev3, `src/pages.js`):**
real API pages, BN/EN, one toggle. Learning: courses + enrol
(idempotency key), my enrolments, paths, due SRS cards + grading.
Wallet: open/fetch by currency or id (server has no list-my-wallets API;
the id is kept in localStorage, cleared on logout), balance/held/points
(points never merged into money), limits, statement; `pending_provider`
is labelled not active with no top-up form — top-up appears only when
the server says `active`, and a request is never shown as credited.
Shop: public products/shops, my orders/entitlements, checkout
(idempotency key); orders stay `pending_payment` until server payment
verification. Community: public groups, my groups, join/leave, create
group (no personal feed). Each section loads independently: a failed
section shows the server's own error + code while loaded sections show
their real data; empty lists are stated, never filled. Learning/wallet
data is tenant-scoped server-side — without a tenant context the API
answers 403 and the page says so plainly, linking to the tenant
picker. Writes send the session CSRF token (one refresh-retry on
`CSRF_FORBIDDEN`).

**Tenant picker + institution / exam / fees (Wave 16 Dev4):**
`#/tenants` lists my tenants (`GET /api/v1/tenants`), switches the
session context (`POST /api/v1/tenants/context`; success claimed only
after `/auth/me` confirms the bound tenant, and every other page's
cached data is dropped), creates a tenant (draft — activation is a
platform review decision, never self-service) and submits drafts for
review. `#/institution`: summary/classes/subjects/terms, onboarding
preview (creates nothing) + onboard (idempotency key) when absent,
add-class when present. `#/exam`: exam list, start attempt, MCQ
checkbox + CQ part answer form, submit (idempotency key; the submit
answer's computed result is NOT displayed — student results stay
publication-gated by the server), result lookup where
`pending_marking` shows no total, staff publish/close/publish-results.
`#/fees`: plans/invoices/collections/summary, create plan/invoice
(idempotency keys), issue, record manual collection
(`pending_verification` — never shown paid), four-eyes verify/reject,
receipt only for settled collections. The client never sends a
tenantId to institution/exam/fees; the session-bound context decides.
Proven against the real wired API (in-memory) over HTTP with the web
client itself: register → tenant create/switch/submit-review →
institution preview/onboard (counts matched) → exam
publish/attempt/submit/result-gated/pending-CQ → fees
plan/invoice/issue/collect/self-verify refused
`FOUR_EYES_REQUIRED`/second-staff verify/paid/receipt — 32/32 checks.

**Remaining pages (Wave 18 Dev4, `src/remaining-pages.js`):**
attendance (routines/slots/sessions/leave), admission (cycles/apply),
books (catalog/library/continue/bookmarks/entitlements), courses
(catalog/mine/enrolments/lessons/certificate verify), language
(enrolments/vocab/frames/due cards/progress), ai (status/usage/tutor —
not-configured shown honestly), ads (advertisers/campaigns/ads),
automation (catalogue/workflows/runs/templates/stats), analytics
(summary/count/timeseries/ingest/opt-out), domains (slug check/claim,
custom domains), files (list/quota/upload record — byte transfer
honesty note), audit (entries/head/verify/export), miniapps
(store/scopes/installs/my apps), sso (clients/consents, one-time
secret memory-only), billing (prices/invoices/subscribe/checkout),
payments (providers/list/refunds/create), earning (listings/balance/
orders/ledger/payouts/affiliate), rbac (effective/matrix/assignments/
custom roles/check). Public sections load signed out; tenant-scoped
pages rely on the session-bound tenant context (no tenantId sent);
money states render the server's own status — a request is never
shown as paid. Proven against the real wired API (in-memory) over
HTTP with the web client itself: register → tenant → reads for all
18 pages + write flows (routine+slot+publish, cycle+open+apply,
book, course+lesson+publish, language enrol/due, advertiser+
campaign+ad+submit, analytics ingest, slug claim, custom domain,
upload record, audit export, mini-app create, SSO client+secret,
billing price, earning listing+submit, RBAC check+custom role) and
honest refusals (AI tutor 503, payments 503, own-course enrol) —
108/108 checks.

**Terms consent + kill-switch admin (Wave 24 Dev4):** registration
carries **no terms-version literal** — the consent box reads the
current version from `GET /api/v1/identity/terms`, shows exactly that
version (placeholder state included), and submit re-reads it: a
changed version unchecks consent and asks again, a failed read sends
nothing and shows the server error with retry, and a current version
missing from the server's accepted list keeps the mismatch warning
and blocks consent. `#/ops/kill-switch` (linked from the signed-in
dashboard) is the platform-ops admin page for all fifteen
snapshot-GET modules (Wave 25 added sso, site-builder, ads,
automation, analytics, files, audit, domains, language; infra
modules send the boolean as `value`, the rest as `enabled` —
verified per wiring handler; POST-only switches miniapps/search/
reputation have no snapshot and stay absent here rather than faked —
Wave 30 gave them `#/ops/kill-switch-post-only`, reading each
system's audit-gated state surface: search stats, reputation status,
miniapps audit-derived with no platform event honestly unknown;
server reason rules per system, success only on re-read proof):
the gate is the server's
effective platform permissions — no `platform.audit.read` means
snapshots are not even fetched and no state/control is shown,
audit-read alone is view-only, and `platform.kill_switch.toggle`
offers one reason-mandatory form per flag the server reported
(reason required for every change; server refusals verbatim, flag
never flipped locally, state re-read after a 2xx). Proven in
`tests/real-api-e2e.test.js` against the real wired API: member
refused 403 with no control, super-admin reads all fifteen snapshots,
reason-less disable refused, freezing identity `registration` makes
a real registration fail 503 `MODULE_DISABLED`, community toggles
the same way, files (`value`) and analytics (`enabled`) flip and
restore (wrong-field toggle refused), restore re-opens registration.

**Tenant member management (Wave 25 Dev4, `src/tenant-members.js`
on `#/tenants`):** scoped to the session's bound tenant context —
the tenant id travels only in the route path, never in a body.
Member list + pending invites show the server's answer or refusal
verbatim per section; invite (accountId + role, owner/admin only)
creates a pending invite, no membership until the invited account
accepts itself; accept/decline work by invite id (the server has
no my-invites list, and the page says so); revoke, role change,
remove and self-leave all surface server refusals verbatim
(`LAST_OWNER`, `ESCALATION_BLOCKED`, `PERMISSION_DENIED`,
`INVITE_NOT_FOUND`/`INVITE_INVALID`). Proven end to end in
`tests/real-api-e2e.test.js` against the real wired API.

**All-modules navigation (Wave 14 Dev3):** the dashboard (signed in),
header/bottom nav and `#/modules` link **every** API module
(`src/modules.js`, grouped account/education/money/market/community/
platform; a test proves the catalog equals `apps/api/src/modules/*`
exactly — nothing omitted, nothing invented). Each module's
wired/not-wired state and route count come **live from the server**
(`GET /health/modules`, pagination followed, shape validated); until
the server answers — or if it errors — badges say "অবস্থা জানা যায়নি /
State unknown" with the real error + retry, never assumed wired.
"API wired" is never presented as "web page ready": a
`#/modules/<slug>` page links to its web page for every module
except identity (auth/profile screens); it never shows sample data. The dev server proxies `/health/*` as well
as `/api/*` so this works same-origin in development.

**API base:** same origin by default. `npm start` serves the shell and
proxies `/api/*` to `API_ORIGIN` (default `http://127.0.0.1:4000`,
`API_ORIGIN=off` disables), so cookies stay first-party in development;
API-down answers an honest 502 `API_UNREACHABLE` envelope. For split-origin
deploys set `<meta name="main-api-base" content="https://api…">` in
`index.html` and allowlist the web origin in the API's `CORS_ORIGINS`.

```bash
npm test        # node --test: i18n parity, toggle, auth forms/states,
                # dashboard states, all-modules navigation + honest state,
                # learning/wallet/shop/community + tenant/institution/exam/fees pages + API shapes,
                # API client (fake fetch), validation, proxy
npm run build   # validate + copy to dist/ (gitignored)
npm start       # build, then preview dist/ only on HOST:PORT
                # (default 127.0.0.1:4173, SEC-18) + /api proxy to API_ORIGIN
# full local stack:  (cd ../api/src/server && node server.js)  # :4000
#                    npm start                                 # :4173
```

Structure: `src/i18n.js` dictionary (bn/en parity enforced), `src/api.js`
API client + validation (injectable fetch, unit-tested), `src/modules.js`
module catalog + live-state mapping, `src/pages.js` learning/wallet/shop/community/
tenants/institution/exam/fees renderers, `src/terms-page.js` / `src/kill-switch-page.js` standalone page renderers,
`src/app.js` pure render functions
(unit-tested without a DOM), `src/main.js` browser wiring (hash routing,
persisted locale/theme, session/form/module state), `src/styles.css`,
`index.html`, `build.mjs` (also renders every module page in both
locales), `server.mjs` (static + /api + /health proxy), `tests/`.

Not done yet (needs later waves): tenant member/invite management UI,
exam authoring + CQ marking UI, fee waiver/late-fee/gateway UI,
profile editing
UI, sessions/backup-codes UI, SEO/prerendering, framework migration if
the product outgrows a static shell.
