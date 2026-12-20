# MAIN Mobile (Wave 20 Dev2) — code only, no APK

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
    session.js          session state reducer + preference-storage allowlist
    screens.js          pure screen models the shell renders (no JSX)
    index.js            public surface for the shell
  tests/                api-client / i18n-navigation-session / screens-structure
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
  notifications inbox/mark-read, learning courses/my-enrollments.
  Registration validation mirrors web/identity (age 18–60, terms v1).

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

## Not done yet (needs later waves / Midul)

- Native shell itself (React Native/Expo choice, native projects,
  store accounts, signing keys, APK/AAB/IPA builds) — **not** started.
- Real-device verification: cookie-jar persistence, login/logout,
  CSRF writes, deep links, push notifications (no push keys yet).
- Per-module native screens beyond home/systems/module/auth/
  notifications/profile/settings models; offline cache/sync;
  biometric unlock (device passkeys only, never on the server).
- Production API domain/TLS for the mobile base URL.
- Tenant context: a freshly registered user with no tenant gets an
  honest 403 `TENANT_CONTEXT_REQUIRED` from notifications and 403
  `PERMISSION_DENIED` from learning (verified live Wave 20 against the
  in-memory server). The screens surface that server message; a
  tenant-picker/onboarding flow is a later wave, not faked here.

## Run

```bash
cd apps/mobile && npm test   # Node >= 22.18, no install needed
```
