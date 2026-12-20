# SSO — "Login with platform" for third-party sites

OAuth 2.0 authorization-code flow with mandatory PKCE, so any third-party
site can offer "Login with platform" without ever seeing the user's
password. Digital-only: identity claims are the only thing shared.

## What it does

- **Client registry** — owners register apps (`confidential` with a secret
  shown exactly once, or `public` for SPAs/mobile with no secret), 1–10
  redirect URIs, and the scopes the client may ever request. Secret
  rotation (old secret dies immediately), disable (revokes all its
  tokens and unused codes), and scope-narrowing / redirect-URI removal
  (revokes tokens and unused codes that now exceed the allowance) are
  built in. Owner isolation: other owners get "not found".
- **Authorization code + PKCE** — `response_type=code` only (no
  implicit/hybrid). PKCE S256 is mandatory for every client, `plain` is
  refused. Codes live 5 minutes, are single-use, and are burned on first
  presentation by their own client so verifiers cannot be brute-forced.
  Replaying a spent code revokes every token it minted. Unused codes are
  revoked on consent withdrawal, client disable, and scope/redirect
  narrowing, and exchange re-validates consent, allowed scopes and the
  registered redirect URI (SEC-10/Wave11) — a code minted before any of
  those changes cannot exchange afterwards.
- **Exact-match redirect URIs** — string equality against the registered
  value at both authorize and exchange time: no prefix, subdomain,
  trailing-slash or query tolerance. Registration requires https (http
  only on loopback), and rejects fragments, embedded credentials and
  wildcards. Errors before redirect validation are thrown, never
  redirected to an unvalidated target.
- **Scopes & consent** — the complete catalog is `openid`, `profile`,
  `email`, `offline_access`. First use (or new scopes, or
  `prompt=consent`) requires explicit user consent with a plain-language
  descriptor of exactly what is shared; the user may approve a subset
  (never dropping `openid`). Prior consent is reused only until it expires
  (`consentTtlMs`, default 180 days, tracked per scope — approving one
  scope never extends another); `prompt=none`
  returns `consent_required` instead of a screen. `prompt=login` forces
  re-authentication: no code issues (prior consent notwithstanding) until
  the host retries with host-asserted `reauthenticated: true` — never a
  client-supplied parameter. Users can list and
  revoke consents — revoking kills that client's tokens and unused codes
  for the user.
- **Tokens hashed at rest** — codes, access/refresh tokens and client
  secrets are 256-bit random values stored only as SHA-256 digests;
  plaintext exists solely in the minting response. Access tokens are
  opaque, 1 hour. Refresh tokens exist only with `offline_access`,
  rotate on every use, have a 30-day sliding expiry inside a 90-day
  absolute family cap, and reuse of a rotated token revokes the whole
  family (theft detection). Refresh may only narrow scopes.
- **Revoke & introspect** — RFC 7009 revocation (idempotent,
  non-revealing; revoking a refresh token kills its family; another
  client's token cannot be revoked) and RFC 7662 introspection
  (authenticated confidential clients only, and only the token's own
  client — or one listed in `trustedIntrospectClientIds` — so no client
  can use introspection as an oracle for another client's tokens).
- **Userinfo** — claims filtered by consented scopes through an
  allowlist (`sub`, plus `name`/`picture`/`locale` for `profile`,
  `email`/`email_verified` for `email`). Even if the profile provider
  returns password hashes or private fields, they cannot leak.
- **No password sharing, structurally** — there is no password grant,
  no `client_credentials`, no password field anywhere in the schema,
  and this module never authenticates passwords; the host app supplies
  the signed-in session user (`authUserId`).
- **Kill-switch** — `module`, `clientRegistration`, `authorization`,
  `tokenIssuance` flags with actor/reason audit. `module` off also makes
  introspection report every token inactive and refuses userinfo, so
  resource servers stop accepting existing tokens. Revocation is never
  gated.
- **Audit log** — client/consent/code/token lifecycle events, never
  containing codes, tokens, secrets or their hashes.

## Honest limitations

- **Not OpenID Connect.** This is OAuth 2.0 + userinfo: there is no
  signed `id_token`, JWKS endpoint or discovery document, and no OIDC
  certification. The `openid` scope means "release the stable `sub`".
  Adding OIDC later means signing keys and key rotation — deliberately
  not faked here.
- **In-memory reference store.** `SsoStore` is the contract; production
  needs an adapter over `migrations/0001_sso.sql` (same records,
  hash-only columns, CHECK constraints mirroring the JS validation).
  The migration has not been run against a live PostgreSQL in this
  module's tests.
- **Host app responsibilities:** platform session authentication,
  rendering the consent screen from the descriptor, re-authenticating on
  `login_required`/`prompt=login` and passing host-asserted
  `reauthenticated`, redirecting the
  browser to `redirectTo`, TLS, and rate limiting on `/sso/token`
  (code burning limits verifier guessing, but IP/client throttling
  belongs at the edge).
- Secret rotation is immediate with no grace window; clients must
  deploy the new secret before rotating or accept a brief outage.
- `state` is mandatory (missing/empty is rejected, SEC-10/Wave11) and
  echoed back; generating an unguessable value and verifying the echo
  remains the client's CSRF duty, as in OAuth.

## Layout

| File | Purpose |
|---|---|
| `service.js` | `SsoService`: registry, authorize/consent, token, revoke, introspect, userinfo |
| `routes.js` | framework-agnostic handler (`/sso/...`, Basic or body client auth) |
| `scopes.js` | scope catalog, consent descriptors, claim allowlist |
| `validation.js` | redirect URI / PKCE / prompt rules |
| `crypto.js` | token generation, SHA-256 at rest, PKCE S256 verify |
| `store.js` | in-memory store; `snapshot()` is the hash-only at-rest view |
| `kill-switch.js`, `errors.js` | flags; OAuth wire errors |
| `migrations/` | PostgreSQL up/down (`sso_*` tables) |
| `tests/sso.test.js` | `node --test` suite |

## Run tests

```sh
node --test tests/*.test.js   # or: npm test
```

## PostgreSQL adapter (Wave 16)

`postgres-store.js` exports `PostgresSsoStore` over the `packages/db` adapter port,
persisting hash-only clients/codes/tokens (plaintext-shaped fields refused before SQL), conditional single-use code consumption and refresh rotation, consents, audit and kill-switch history. Migration `0002_sso_pg_adapter.sql` adds `sso_kill_switch_history`. `hydrate()` loads a snapshot at boot into the existing
synchronous service; the write methods persist each record in the exact
shapes the service produces. Honest scope: this is the durable layer
beside the in-memory service, not yet a drop-in database-backed service —
wiring every mutation through to these writes (and the service/BYPASSRLS
connection for hydrate) is host/coordinator work. Tests
(`tests/postgres-store.test.js`) run the real `packages/db` adapter over a
recording fake pool; no live PostgreSQL has been exercised.
