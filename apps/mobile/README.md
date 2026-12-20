# MAIN Mobile (Wave 20 Dev2, Wave 22 Dev3, Wave 23 Dev5) — code only, no APK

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
    security.js         step-up/MFA state/flows (secret + backup codes shown once)
                        + MFA login challenge flow (SEC-35)
    payout.js           payout destination state/flows (SEC-03, step-up prompt)
    terms.js            terms version/placeholder + acceptance state/flows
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
  step-up/MFA (status/enroll/confirm/disable/backup-codes),
  payout destinations (list/register/verify/reject/disable) +
  wallet open/payout request, terms (current/me/accept) and the
  MFA login challenge (login/mfa), all with
  response shape validation — a malformed answer is `bad_response`,
  never rendered half-true. Registration validation mirrors
  web/identity (age 18–60, terms v1).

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
  Registration consent sends the same version and the server
  refuses registration without it.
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

## Not done yet (needs later waves / Midul)

- Native shell itself (React Native/Expo choice, native projects,
  store accounts, signing keys, APK/AAB/IPA builds) — **not** started.
- Real-device verification: cookie-jar persistence, login/logout,
  CSRF writes, deep links, push notifications (no push keys yet).
- Per-module native screens beyond home/systems/module/auth/
  notifications/profile/settings models; offline cache/sync;
  biometric unlock (device passkeys only, never on the server).
- Production API domain/TLS for the mobile base URL.
- Per-module native screens for the other 39 systems, offline
  sync, push, and production domain remain later waves.

## Run

```bash
cd apps/mobile && npm test   # Node >= 22.18, no install needed
```
