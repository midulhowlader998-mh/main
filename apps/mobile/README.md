# MAIN Mobile (Wave 20 Dev2, Wave 22 Dev3, Wave 23 Dev5, Wave 24 Dev5, Wave 25 Dev5, Wave 26 Dev5, Wave 27 Dev5, Wave 28 Dev5, Wave 30 Dev5) — code only, no APK

Mobile app **code structure** for the MAIN platform. This folder contains
**no APK, AAB or IPA**, no `android/`/`ios/` native projects, no signing
keys and no bundled navigation/UI framework. It is the framework-agnostic
core a native shell (React Native/Expo or equivalent) will wrap; building
and signing binaries is a later, separate step on Midul's instruction.

## Structure

```
apps/mobile/
  package.json          zero dependencies; `npm test` = Node built-in runner
  src/
    config.js           app id/scheme, locales, themes, API-base validation
    i18n.js             BN/EN dictionary (Bangla default, parity enforced),
                        exactly one language toggle model
    api-client.js       API client + form validation (injectable fetch)
    modules.js          39-module catalog (drift-tested vs API dirs + web)
    navigation.js       5 tabs, routes, auth guard, deep-link allowlist
    session.js          session state reducer (+ server tenantId) + preference allowlist
    tenant.js           tenant picker state/flows, switch confirmation, scoped cache/loaders
    tenant-members.js   tenant member/invite + my-invites state/flows (Wave 25/26/27/28)
    security.js         step-up/MFA state/flows (secret + backup codes shown once)
                        + MFA login challenge flow (SEC-35)
    payout.js           payout destination state/flows (SEC-03, step-up prompt)
    terms.js            terms version/placeholder + acceptance + registration submit
    kill-switch.js      platform kill-switch state/flows (audit/toggle gate)
    ops-summary.js      ops summary state/flow: readiness + module state
                        behind the platform.audit.read gate (Wave 28)
    kill-switch-post-only.js  POST-only kill-switch systems (search/
                        reputation/miniapps): state from each system's
                        audit-gated read, re-read proof (Wave 29)
    ops-tenants.js      ops tenant actions: own-membership list +
                        exact-id manual form behind platform.tenant.*
                        (activate/suspend/reactivate, Wave 30)
    screens.js          pure screen models the shell renders (no JSX)
    index.js            public surface for the shell
  tests/                api-client / i18n-navigation-session / screens-structure /
                        tenant-security / payout-terms-login /
                        real-api-e2e (boots the wired API)
```

Root `npm test` already covers this folder (`apps/**/*.test.js`).

## API / session contract (read before wiring a shell)

- The server is **cookie-session only** (`__Host-session`, httpOnly; a
  presented `Authorization` header without the cookie is 401). This client
  therefore sends **no Authorization header, invents no bearer flow, and
  never sees or stores a session token**.
- Every request uses `credentials: "include"`. The shell **must** use a
  platform fetch whose cookie jar persists across app restarts, or login
  will not survive a restart. Verify this on a real device before calling
  login done — unit tests here use a fake fetch and prove nothing about
  the platform jar.
- Cookie writes need the session-bound CSRF token: fetched from
  `GET /api/v1/auth/csrf`, cached **in memory only**, retried once on
  `CSRF_FORBIDDEN`. There is no `document.cookie` on mobile.
- API base must be absolute and **https** in production
  (`config.resolveApiBase`); plain http is accepted only for
  loopback/emulator-host (`10.0.2.2`) with explicit `{ dev: true }`.
  An invalid base renders an honest config-error state and makes **zero**
  network calls. Deep links can never set the API base.
- Envelope `{ data, requestId }` / `{ error: { code, message: {en,bn} } }`;
  server bn/en messages are shown verbatim (401/501 included). Transport
  failures claim nothing about the server. List answers without an
  `items` array are `bad_response`, never an empty list.
- Endpoints wired: login, register, verify-email (+resend), me, profile,
  logout, recovery (+consume), `/health/modules` (paginated),
  notifications inbox/mark-read, learning courses/my-enrollments,
  tenants (list/create-draft/context-switch/submit-review),
  tenant members (list/invite by accountId + by email/handle/
  pending-invites/my-invites/accept/
  decline/revoke/role-change/remove incl. self-leave),
  step-up/MFA (status/enroll/confirm/disable/backup-codes),
  payout destinations (list/register/verify/reject/disable) +
  wallet open/payout request, terms (current/me/accept), the
  MFA login challenge (login/mfa) and kill-switch snapshots/toggles
  for the 15 catalog systems, all with response shape validation —
  a malformed answer is `bad_response`, never rendered half-true.
  Registration validation mirrors web/identity (age 18–60); the
  consent version is fetched fresh from `GET /identity/terms` at
  submit — there is no client-side literal/fallback version.

## BN/EN

Bangla is the default locale. Every dictionary key exists in both `bn`
and `en` (test-enforced), a missing key throws instead of silently
falling back, and each screen model carries **exactly one** language
toggle whose label is the target language (`EN` ⇄ `বাংলা`).

## Honesty rules

- No fake users, counts, balances or sample rows in any screen model;
  lists carry only items fetched from the API, or an explicit
  loading/empty/error state.
- Module state comes live from `/health/modules`; without a server
  answer it is **unknown**, never assumed wired. "API wired" is not
  "native screen ready" — module screens say no data yet.
- `emailVerified: false` renders the unverified notice, never verified.
- Password fields are secure-entry and never prefilled; device storage
  may persist **only locale + theme** (`session.createPreferenceStore`
  refuses everything else by construction).
- One account = one role: no workspace/role switcher. Auth-required
  tabs stay visible but locked; the guard redirects to login and
  remembers the intended route for after a real login.
- Deep links are an allowlist (`main://<route>[/<slug>]`, readable slugs
  only, never raw ids); anything else is not-found.

## Tenant picker + step-up/MFA (Wave 22)

- Current tenant is **server session state**: `POST /tenants/context`
  binds it, `GET /auth/me` reports it. `tenant.switchTenant()` drops
  the tenant-scoped cache before switching and claims success only
  when a fresh `/auth/me` names the target; otherwise the picker
  shows an honest unconfirmed state (current = whatever `/auth/me`
  said, or none). No request body carries `tenantId` except the
  context-switch call itself, whose contract that is — notifications,
  learning and create bodies never do.
- Create makes a **draft**; submit-review moves it to
  `pending_review`. Neither is shown as active/live; approval is the
  platform's. Suspended/closed tenants offer no switch action.
- Tenant-less notifications/learning render a picker-pointing empty
  state with **zero network calls** (the raw endpoints' honest 403
  `TENANT_CONTEXT_REQUIRED` is still surfaced if called directly).
  With context, rows are the API's, cached per tenant in memory
  only and dropped on every switch attempt.
- Step-up takes exactly one proof (password / TOTP / backup code);
  success is the server stamp. MFA enroll secret and backup codes
  exist in state only in their shown-once phase and are cleared on
  confirm/dismiss; passwords/codes are never stored in state or on
  device. `tests/real-api-e2e.test.js` proves the whole chain
  against the real wired server (register → login → draft → switch
  → notifications/learning → review → step-up → MFA
  enroll/confirm/backup/disable) with a cookie-jar stand-in — that
  proves the client contract, not device jar persistence.

## Payout destinations, terms, MFA login challenge (Wave 23)

- Destination status is only the server's word
  (`pending_verification` / `verified` / `rejected` / `disabled`);
  registering lands pending, never verified. Registering and
  requesting a payout need a fresh step-up stamp: a
  `STEP_UP_REQUIRED` answer opens the prompt step holding the
  (masked, non-secret) input, and a server-confirmed step-up
  retries it exactly once. Passwords/codes are never in state.
  With MFA active, password-only step-up is refused
  (`MFA_REQUIRED`, SEC-35) and the prompt defaults to TOTP.
- Ops verify/reject renders only behind the server's
  `platform.wallet.operate` permission and never for the viewer's
  own destination; the flow also refuses self-review locally with
  zero network calls. A payout to an unverified destination is
  refused `DESTINATION_NOT_VERIFIED` and shown verbatim; a created
  payout is `requested`, never paid. Tenant-less is an explicit
  no-tenant state with zero network calls.
- Terms: current version comes from `GET /identity/terms`
  (today `v1`, `placeholder: true`, no approved legal text — none
  is invented or shown). Acceptance state comes from
  `GET /identity/terms/me`; the accept action posts
  `POST /identity/terms/accept` and re-reads the record.
  Registration (`terms.submitRegistration`, Wave 24) fetches the
  version fresh at submit and consents to exactly that; if the
  fetch fails, registration is not attempted and the honest error
  shows — no literal fallback version exists in the client.
- MFA login challenge (SEC-35): password login on an MFA account
  answers `{ mfaRequired: true, challengeToken, methods }` and
  **no session** — the model stays on the challenge step (not
  signed in) until `POST /auth/login/mfa` with one TOTP/backup
  code answers a real session. The challenge token lives in
  memory only, is never rendered or persisted; password/code are
  never in state. Backup-code reissue with MFA active likewise
  needs password + a second factor.
- `tests/real-api-e2e.test.js` proves the chain against the real
  wired server (register → login → tenant → step-up prompt →
  destination pending → payout honest refusal → disable → terms
  → MFA enroll → logout → challenge → wrong code → TOTP login).
  That proves the client contract, not device behaviour.

## Ops verify + kill-switch (Wave 24)

- Ops verify/reject is now proven end to end against the real
  wired server (`tests/real-api-e2e.test.js`): a host-bootstrap
  super-admin fixture (`services.rbac.bootstrapPlatformSuperAdmin`,
  host-only, never HTTP) verifies one member destination and
  rejects another through the mobile model; the member re-read
  agrees. (Wave 25 replaced that test's raw-HTTP invite fixture
  with the mobile member model — see below.)
- Kill-switch: 15 systems with a snapshot endpoint are catalogued
  (`api-client.KILL_SWITCH_SYSTEMS`); reading needs
  `platform.audit.read`, toggling `platform.kill_switch.toggle`
  (model withholds state/controls without them, server gates
  anyway). Disabling requires a reason (local refusal, zero
  network); a toggle counts only after the snapshot re-read shows
  the new value. Infra modules take `{flag, value}`, the rest
  `{flag, enabled}` — both are the server's own contract.
  POST-only toggles without a readable snapshot (search/miniapps/
  reputation) are deliberately not offered: no state is invented
  for them. The E2E freezes identity registration, proves the
  mobile registration honestly refuses `503 MODULE_DISABLED`
  while login still works, then revives and registers for real.

## Tenant member management (Wave 25)

- `src/tenant-members.js` + `tenantMembersScreen` (route
  `tenant-members`, profile entry): member list, pending invites,
  invite by accountId, revoke, role change, remove, self-leave,
  and my-invite accept/decline — all server state verbatim
  (members are `{accountId, role, joinedAt}`; the server sends no
  name/handle and none is invented). Inviting answers a PENDING
  invite; membership exists only after the invited account
  accepts for itself. Controls follow the server-reported own
  role (owner/admin manage, manager read-only, member/viewer get
  the server's 403 as an honest forbidden state); every refusal
  (`ACCOUNT_NOT_FOUND`, `MEMBER_DUPLICATE`, `ESCALATION_BLOCKED`,
  `LAST_OWNER`, `INVITE_INVALID`, `PERMISSION_DENIED`…) is shown
  verbatim with loaded rows left standing.
- Management is scoped to the me-confirmed current tenant:
  no-tenant / not-current is a zero-network local state, rows are
  cached per tenant in memory and dropped on every switch
  attempt, and self-leave drops the cache (the server unbinds
  the session context too). `refresh: true` re-reads past cache.
- Honest server limits, not papered over (Wave 25): there was
  NO "my invites" list endpoint and NO account lookup by
  email/handle, so invites were sent to an accountId and my-invite
  accept/decline took an inviteId the shell was handed
  (notification/link/manual entry); tenant/role were claimed only
  from the accept answer, and accepting does not switch context.
  Wave 26 below supersedes the my-invites part.
- `tests/real-api-e2e.test.js` proves the whole chain against
  the real wired server with four mobile-registered accounts
  (invite → supersede → stale/wrong-accepter refusals → accept →
  member-list 403 → decline → revoke → role up/down → manager
  invite refusal → duplicate refusal → remove + context unbind →
  re-invite → self-leave → last-owner refusal), and the Wave 24
  ops test now invites/accepts through the model too — the
  raw-HTTP fixture is gone.

## Not done yet (needs later waves / Midul)

- Native shell itself (React Native/Expo choice, native projects,
  store accounts, signing keys, APK/AAB/IPA builds) — **not** started.
- Real-device verification: cookie-jar persistence, login/logout,
  CSRF writes, deep links, push notifications (no push keys yet).
- Per-module native screens beyond home/systems/module/auth/
  notifications/profile/settings/tenant/tenant-members/learning/
  security/payout/terms/kill-switch models; offline
  cache/sync; biometric unlock (device passkeys only, never on
  the server).
- Production API domain/TLS for the mobile base URL.
- Per-module native screens for the other 39 systems, offline
  sync, push, and production domain remain later waves.

## Run

```bash
cd apps/mobile && npm test   # Node >= 22.18, no install needed
```

## My invites + terms consent kind (Wave 26)

- `GET /api/v1/tenants/my-invites` is wired end to end:
  `api.myTenantInvites()` validates each row as the server's
  `MyTenantInviteView` (`id, tenantId, tenantSlug, tenantName,
  tenantStatus, role, status:"pending", expiresAt, createdAt`;
  a non-pending status, unknown tenant status/role, empty tenant
  name or duplicate id is `bad_response`, never rendered), and
  `tenant-members.loadMyTenantInvites()` keeps the rows verbatim
  in server order. The list is account-scoped: no tenant context
  is needed or sent, it is not tenant-cached, and tenant
  switch/self-leave do not drop it. Not-loaded is `null`, an
  empty server list is `[]`, and a load refusal keeps loaded rows
  standing with the server error verbatim.
- Accept/decline work from a list row
  (`acceptMyTenantInvite(api, state, row.id)`): a server-confirmed
  answer removes exactly that row; a refusal keeps the row and
  shows the server error. Suspended/closed tenants stay listed
  with their status — the screen withholds accept with the reason
  and still offers decline (the server refuses accept there,
  decline works). A handed-in inviteId (notification/link/manual)
  remains a fallback. Accepting still does not switch tenant
  context. Invite *sending* by accountId remained the only
  mobile path until Wave 27 below.
- Terms state now carries the server's `consentKind`,
  `acceptedConsentKind`, `acceptedPlaceholder`,
  `hasAcceptedCurrent` and `requiresReconsent` verbatim
  (SEC-36), on current/status/accept and the register answer's
  terms summary. `placeholder` is the server boolean exactly —
  never inferred from a missing `contentRef` — and a
  contradictory placeholder/kind pair, a missing kind, or
  `requiresReconsent` agreeing with `hasAcceptedCurrent` is
  `bad_response` (client) / not-reported (model), never rendered
  half-true. Same version string consented as placeholder with
  real terms now current is `reconsent-required` (acceptance
  follows the server's `hasAcceptedCurrent`, not version-string
  equality), and the terms/register screens label placeholder
  consent as placeholder consent. Today the server still seeds
  placeholder `v1`, so no approved legal text is shown.
- `tests/real-api-e2e.test.js` proves both against the real wired
  server: my-invites lists only the live invite addressed to the
  invitee (superseded/declined/revoked rows absent, inviter's own
  list empty), accept/decline run from list rows, and terms
  answers carry `placeholder-consent` + `requiresReconsent:false`
  after acceptance. That proves the client contract, not device
  behaviour.

## Invite by email/handle + notification path (Wave 27)

- `POST /api/v1/tenants/:id/members/invite` is wired end to
  end (`api.inviteTenantMemberByIdentifier`,
  `tenant-members.inviteTenantMemberByIdentifier`, identifier
  form on the members screen next to the accountId form). The
  server answer is **uniform** — `202 { inviteSent: true }`
  for an existing account, an existing member, a nonexistent
  identifier and an ineligible one alike, with no account or
  invite id — and the client treats any other shape (including
  an answer carrying an id or a found flag) as `bad_response`.
  The model adds no invite row and claims no existence: it
  shows the uniform notice ("if an eligible account exists…")
  and marks the loaded invite list stale until re-read.
  Normalization mirrors the server (trim, lowercase, `@handle`
  drops the `@`); shape validation is the server's only (1–254
  chars, no whitespace/control) so no local rule becomes an
  existence signal. The identifier is never stored in state.
  Actor-side refusals (permission, rank, suspended, rate
  limit, kill switch) surface verbatim. Server eligibility,
  stated plainly: email resolves only for a **verified**
  account, handle only for an **active** one — an unverified
  invitee silently receives nothing, which is exactly why the
  notice says "eligible".
- Notification → my-invites path: creating an invite enqueues
  a `tenant_invite` **in-app** notification server-side (no
  mail/SMS/push claimed), readable by the invitee tenant-less
  through the own-inbox exception. `loadNotifications` therefore
  fetches tenant-less (account-scoped, never tenant-cached;
  learning stays a zero-network no-tenant state), tapping a
  `tenant_invite` item routes via
  `navigation.routeForNotification` to route `my-invites`
  (auth-guarded, deep link `main://my-invites`), which opens
  the members screen focused on the my-invites section under
  the notifications tab. The notifications screen also carries
  a standing "See my invites" entry in every state for invites
  whose notification was suppressed/queued or already read.
  The notification proves nothing alone — accept/decline run
  against the server my-invites list.
- `tests/real-api-e2e.test.js` proves it against the real
  wired server: seven identifier targets (existing by email,
  same by `@handle`, already-member, nonexistent email/handle,
  unverified email/handle) answer byte-identically through the
  model; server truth on re-read is the SEC-37 anonymized list (Wave 28);
  the unverified stranger's my-invites is empty; the invitee
  walks notifications (tenant-less) → my-invites route → list →
  accept; a plain member's identifier invite is the server's
  403 verbatim; the invitee's tenant-less own inbox carries
  exactly one `tenant_invite` item routing to my-invites, the
  stranger's is empty, and mark-read works tenant-less. The
  invitee's email verification is flipped in
  the identity repo fixture, standing in for the mailed-token
  flow (as the server's own Wave 26 test does) — that proves
  the client contract, not mail delivery or device behaviour.

## SEC-37 invite list + ops summary (Wave 28)

- Invite list, new server shape: account-addressed rows carry
  `source:"account"` + the accountId the inviter named;
  identifier-addressed rows carry `source:"identifier"` + only
  the identifier the inviter typed (`identifier`, `@handle` for
  handles, `null` on a pre-SEC-37 row) and **never** an
  accountId — deliverable, already-member, unverified and
  nonexistent targets leave identical rows (blind rows
  included), so the list is no longer an existence oracle. The
  client parses exactly that (`anonymized` derived from
  `source`, counted `anonymizedCount`), refuses a leaking
  identifier row that carries an accountId as `bad_response`,
  renders the typed identifier (or the hidden-identity label
  when null) with revoke by row id, and an anonymized upsert
  never wipes other anonymized rows. Absence/presence of a row
  is never read as an existence answer in the UI copy.
- Ops summary (`src/ops-summary.js`, route `ops-summary`,
  profile entry for audit holders only, deep link
  `main://ops-summary`): read-only readiness gates
  (`GET /health/ready`; 503-with-body is the not-ready answer,
  parsed identically, `ready` cross-checked against every
  check's `ok`) + counted module state (`GET /health/modules`
  records vs the 39-module catalog, server summary counts
  publicly / name lists for ops). Behind the platform gate:
  own permissions are read first and without
  `platform.audit.read` the phase is `forbidden` with zero
  health calls and no counts shown. If the server still answers
  in the public shape (SEC-19), `detailLevel:"public"` is stated
  as withheld detail, never upgraded. Partial failure keeps the
  other section standing with its verbatim error. Nothing here
  writes; kill-switch stays its own gated screen.
- Tests: `tests/ops-summary-invite-anon.test.js` (8) plus a
  real-server E2E (member forbidden + public shape only; ops
  detail, honestly not-ready in-memory boot naming the failing
  gates, 39/39 modules counted). Mobile suite 101/101.

## POST-only kill-switch systems (Wave 29)

- Platform ops tenant list was checked first and honestly does
  not exist server-side: `platform.tenant.read` is in the RBAC
  catalog but no route uses it; `GET /api/v1/tenants` is
  `listMyTenants` (own memberships only), so it is never shown
  as a platform list. This wave instead covers the POST-only
  kill-switch systems.
- `src/kill-switch-post-only.js` (route `kill-switch-post-only`,
  deep link `main://kill-switch-post-only`): search, reputation
  and miniapps have no GET snapshot pair — toggling is POST-only
  (`platform.kill_switch.toggle`). State comes from each
  system's own audit-gated read (`platform.audit.read`): search
  `GET /search/stats` (enabled + killedTenants), reputation
  `GET /reputation/status` (enabled + killReason), miniapps
  `GET /miniapps/audit` — no direct state read exists there, so
  state is audit-derived from the last
  `platform.killed`/`platform.revived` event, labelled as such,
  and stays unknown (`enabled: null`, both explicit set actions
  offered) when the log holds no such event; absence is never
  read as enabled.
- Gate/reason/proof discipline matches kill-switch.js: own
  platform permissions first, forbidden = zero state calls and
  loaded state dropped; partial read failure stays partial with
  verbatim errors; reason rules are the server's own (search
  records none — none asked or sent; reputation disable-only;
  miniapps always), refused locally with zero network; a toggle
  counts only after the state re-read shows the new value.
- Tests: `tests/kill-switch-post-only.test.js` (10: catalog
  drift vs module catalog + snapshot systems, client parsing /
  invariants, audit-derived unknown, gate, partial failure,
  local refusals, stale re-read, screen bn/en one toggle, i18n
  parity) plus a real-server E2E (member forbidden + raw 403s;
  ops load with miniapps honestly unknown; search/reputation/
  miniapps kill+revive with re-read proof). Mobile suite
  112/112.

## Ops tenant actions (Wave 30)

- `src/ops-tenants.js` (route `ops-tenants`, deep link
  `main://ops-tenants`, profile entry for `platform.tenant.*`
  holders): mobile mirror of web `#/ops/tenants`. The platform
  tenant list endpoint still does not exist server-side
  (`platform.tenant.read` is catalog-only; Dev1 is building it
  this wave and this model does not depend on it), so the rows
  are the caller's own memberships (`GET /tenants`), labelled as
  such with the missing endpoint stated plainly; a foreign
  tenant is acted on only by its exact id in the manual form.
- Gate from the server's effective platform permissions:
  read-only shows the own list with no control, review unlocks
  only activate (pending_review), suspend unlocks only
  suspend (draft/pending_review/active) + reactivate
  (suspended, restoring the suspended-from status); none of
  the three is `forbidden` with zero tenant calls and loaded
  rows dropped. Suspension always sends an explicit boolean
  (the route reads anything except explicit false as suspend;
  the client refuses a non-boolean locally, zero network), and
  the answer must name the same tenant in the promised status
  or it is `bad_response`.
- Status is never flipped locally: refusals
  (`PERMISSION_DENIED` / `TENANT_NOT_FOUND` /
  `INVALID_TRANSITION`) show the server code + bn/en message
  verbatim with rows standing; success counts only after the
  own list is re-read (own row must agree; a foreign tenant's
  result stands on the server answer and the notice says so;
  a failed/disagreeing re-read claims no confirmation). A
  manual reactivate on a non-suspended tenant is the server's
  call (its restore falls back to draft), as on web.
- Tests: `tests/ops-tenants.test.js` (12: gate, counted load,
  status×permission actions, form validation, zero-network
  local refusals, re-read/foreign/unconfirmed, verbatim
  refusal, wire boolean + answer cross-checks, screen bn/en
  one toggle, i18n parity) plus a real-server E2E (member
  forbidden + raw 403s incl. unknown id; ops unknown-id and
  illegal-move refusals verbatim; foreign activate/suspend/
  reactivate with member re-read proof; own-tenant activate
  re-read-confirmed). Native shell/device not seen — this is
  the framework-agnostic core only, no APK.
