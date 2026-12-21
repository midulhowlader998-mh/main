# Identity module (registration, email verification, sessions, recovery)

One person, one lifetime account. This module owns registration with email
verification, login sessions, recovery, backup codes, public/private
profiles, contacts and account closure. Framework-agnostic TypeScript, zero
runtime dependencies; the HTTP/server layer wires the route table, resolves
the session cookie, enforces CSRF on writes and enforces the declared
rate-limit policies.

Run: `node --test identity.test.ts routes.test.ts validation.test.ts postgres-repository.test.ts`

## API contract (registration)

| Route | Permission | Success | Notes |
| --- | --- | --- | --- |
| `POST /api/v1/identity/accounts` | public | `202` acceptance body | Canonical registration route |
| `POST /api/v1/auth/register` | public | `202` acceptance body | Alias, same handler and rules |
| `POST /api/v1/auth/verify-email` | public | `200 { verified: true }` | Body: `{ token }` |
| `POST /api/v1/auth/verify-email/resend` | public | `202` acceptance body | Body: `{ email }` |
| `POST /api/v1/auth/recovery` | public | `202 { accepted, delivery }` | Same answer, account or not |

The acceptance body is exactly
`{ accepted: true, emailVerified: false, verificationDelivery }` where
`verificationDelivery` is one honest state: `queued` (a real mailer
accepted it; register only), `not_configured` (no mail provider, nothing
was sent), `failed` (mailer tried and failed; register only) or
`accepted`. Recovery's `delivery` uses the same states. The
same shape and status answer a
fresh registration, a duplicate email and a duplicate phone — no
`accountId`, no `handle`, nothing that reveals whether the contact already
has an account. If a mailer exists, the "you already have an account"
notice goes to the mailbox owner, never to the requester. Handle
availability stays explicit (`HANDLE_TAKEN` / `HANDLE_RESERVED`) because a
handle is a public identity. `IDENTITY_DUPLICATE` and `CONTACT_IN_USE`
never leave the route layer: registration converts even a core-thrown
duplicate into the acceptance shape, and adding a contact converts it to a
generic `VALIDATION_ERROR`.

**What `accepted` means (resend/recovery).** Mail is not sent inside the
request. The request only records a mail job (`kind` + normalized email)
on a queue and answers at once; the token is created and the mail sent by
the queue worker after the response, so response timing cannot reveal
whether the account exists. `accepted` therefore means exactly "the
request was accepted" — it does **not** claim mail was sent, queued
durably, or will arrive. Known, unknown, already-verified and closed
emails all answer `accepted` when a mailer is configured, and repeated
requests for the same email and kind coalesce into one pending job, so
pressing resend repeatedly does not send repeated mail. Without a mailer
the answer is `not_configured`, no job is queued, and any earlier live
verification/recovery link stays valid. If the send later fails, the
previous live link also stays valid (the new token is only a candidate
until the mailer accepts it). Honest limit: until a durable queue and
worker are wired by the server layer, pending jobs live in the process
and are lost on restart — `accepted` makes no durability claim.

Every verify-email failure — unknown, expired, already used, superseded
token, closed account — is the single error code `VERIFICATION_INVALID`
with no details; recovery-consume failures are likewise the single
`RECOVERY_INVALID`. Resend and recovery answer identically for known and
unknown emails.

**Login error shape.** Unknown email, wrong password, wrong password on a
closed account and wrong password on a locked account all answer the same
bare `AUTH_INVALID` with no details. `ACCOUNT_CLOSED` and `LOGIN_LOCKED`
are returned only after the correct password has matched, and never with
`lockedUntil` or any other detail — the route layer strips details from
all three codes even if the core attaches some. A successful login body is
exactly `{ mfaRequired: false, accountId, emailVerified, expiresAt }`
(the session token goes in the httpOnly cookie, never the body), with
`emailVerified: false` explicit for pending-verification accounts.

**MFA is a second factor (SEC-35, Wave 23).** When MFA is active the
password alone never issues a session: `POST /auth/login` answers
`200 { mfaRequired: true, challengeToken, challengeExpiresAt, methods:
["totp", "backup_code"] }` with **no session cookie and no accountId**,
and the client completes with `POST /auth/login/mfa`
`{ challengeToken, totpCode }` or `{ challengeToken, backupCode }`
(exactly one factor), which answers the normal login body + cookies.
A client that collects both on one screen may instead send
`totpCode`/`backupCode` inline with the password. The challenge token
authenticates nothing else, expires in 5 minutes, dies after 5 wrong
factors, and is spent atomically once; backup codes stay single-use
and TOTP replay/lockout are unchanged. Wrong password/unknown email
are still the same bare `AUTH_INVALID` — the challenge is revealed
only after the correct password, so no enumeration oracle is added.
Step-up rule: with MFA active, password-only step-up is refused
(`MFA_REQUIRED`) — step-up needs the factor (TOTP or backup code);
without MFA password step-up remains. Backup-code issue/reissue
needs password + factor when MFA is active. Disable already needed
password + factor.

**Session stamps (session design 2.5).** There is no generic
`updateSession` copy path in either repository adapter, so a stale
session copy can never revive a dead session. Activity and step-up
persist only through `stampSessionActivity(accountId, sessionId,
nowIso)` and `stampSessionStepUp(accountId, sessionId, nowIso)`:
each stamps only the account's own live session (not revoked,
unexpired) and returns `false` — changing nothing — for a missing,
another account's, revoked or expired session. Activity moves only
`lastActivityAt`; step-up moves `stepUpVerifiedAt` and
`lastActivityAt` together; stamps never move backwards
(`GREATEST` in PostgreSQL, the identical comparison in memory,
columns from migration `0004`). Session insert is a plain insert in
both adapters: a duplicate id or token hash is `IDENTITY_DUPLICATE`,
never an upsert.

**Kill switch (Wave 23).** Identity was the last module without one.
Flags `module` (all identity mutations), `registration`, `recovery`
(recovery + resend mail), toggled via `GET/POST
/api/v1/identity/kill-switch` (`platform.audit.read` /
`platform.kill_switch.toggle`, reason mandatory to disable,
append-only history in `identity_kill_switch_history`, migration
0005, deny-all RLS; postgres-wiring hydrates + write-through).
Deliberately **no login flag**: login (incl. MFA completion),
authenticate, logout, session revoke/list, step-up and reads stay
available under any freeze — a freeze must never lock existing users
or the operator out. Frozen mutations answer `503 MODULE_DISABLED`,
never fake success.

**Terms registry (Wave 23).** The server injects the terms registry
(`apps/api/src/server/terms-registry.js`) into the service:
registration reads current/accepted versions from it and records a
real acceptance record per fresh registration (duplicates record
nothing). `GET /api/v1/identity/terms` serves the current version
publicly; `GET /identity/terms/me` and `POST /identity/terms/accept`
are the authenticated status/accept pair. Today's `v1` is a
**placeholder** (`placeholder: true`, `contentRef: null`) — no
approved legal text exists yet, and acceptance records carry the
flag so consent can never later be read as agreement to approved
text. SEC-36 (Wave 25): that consent is named
`consentKind: "placeholder-consent"` on every path (register
answer, acceptance record, `terms/me`, `terms/accept`), readiness
fails its `terms` gate with the reason while a placeholder is
effective, and a real version needs operator `contentRef` +
SHA-256 `contentHash` with the actual content verifying against
the pin before it can become effective (mismatch refuses, nothing
changes). Placeholder acceptances never count toward a real
version — `terms/me` reports `requiresReconsent` until the
account accepts the real version itself. The legal text is the
operator's to write; none is invented here. In database mode the
registry hydrates from `platform_terms_versions/acceptances`
(migration 0005 seeds v1, 0006 adds hash/consent-kind) and
acceptances write through. Wave 26 admin routes:
`GET /identity/terms/versions` (`platform.audit.read`, list +
current + readiness), `POST /identity/terms/versions` and
`POST /identity/terms/versions/:version/effective`
(`platform.terms.manage`, super-admin only, rbac migration 0004).
Admin registration takes real versions only (`contentRef` +
`contentHash` mandatory, `content` verified when supplied) — a
placeholder cannot be created there or edited into a real
version. In database mode each admin change writes all version
rows back in one transaction (retired before effective) before
success is reported; a write-back failure rolls the registry
back and fails the call.

**Contacts are claims until verified.** `POST /api/v1/identity/contacts`
requires `kind` to be exactly `"email"` or `"phone"` (anything else is a
`VALIDATION_ERROR` on field `kind`, never silently treated as email) and
answers exactly `{ id, kind, value, verified }`. An unverified contact is
only a claim: several accounts may hold unverified claims on the same
value, a claim blocks nobody's registration and proves no ownership, and
claim expiry/cancellation marks never appear in the response. Uniqueness
applies to verified contacts and to the account's primary email.
Verification and recovery tokens are claimed atomically before any
side effect (`claimEmailVerification` / `claimRecoveryToken` on the
repository port), so concurrent double-submission of one token wins
exactly once; a PostgreSQL adapter must implement the claim as a
conditional UPDATE checked by rowcount. Login likewise reveals
`ACCOUNT_CLOSED` / `LOGIN_LOCKED` only to whoever presented the
correct password — a wrong password is `AUTH_INVALID` for unknown,
closed and locked accounts alike.

## Validation rules (`validation.ts`)

- **Email**: trimmed and lowercased; plus-addressing and dots are kept
  (providers differ, merging them would risk account takeover). Total
  ≤ 254 chars, local part ≤ 64, exactly one `@`, domain has at least one
  dot, no empty part, no whitespace/control characters.
- **Display name**: required, trimmed, 1–80 chars, no control characters.
- **Password**: 10–128 chars; known-weak list and single-repeated-character
  passwords rejected; a password equal to or containing the email local
  part or the handle (any case) rejected. No forced character-class mix.
- **Terms**: `termsAccepted` must be `true` and `termsVersion` must be a
  non-blank version string (≤ 64 chars); both are mandatory and the
  version is stored on the account.
- **Avatar URL**: `null` (no photo; UI shows name initials, never a fake
  photo) or a well-formed public `https://` URL ≤ 2048 chars. Rejected:
  every other scheme (`javascript:`, `data:`, `http:`, …), malformed
  shapes the URL parser would silently repair (`https:example.com`,
  `https:///x.png`), backslashes, embedded username/password, and hosts
  that are loopback, private, link-local (including cloud-metadata
  addresses), reserved, multicast or unspecified IPs, `localhost`, or
  local-network names (`.local`, `.internal`, …). The stored form is the
  normalized URL (lowercase scheme/host, default port dropped).
- **Handle**: lowercase, reserved names and look-alikes (`0ps`, `adm1n`)
  rejected.

## Errors

Every error is an `IdentityError` with a machine `code`, an HTTP `status`,
Bangla and English messages, and optional `details` (for validation, the
offending `field`). Codes include `VALIDATION_ERROR`,
`VERIFICATION_INVALID`, `HANDLE_TAKEN`, `HANDLE_RESERVED`,
`AGE_NOT_ELIGIBLE`, `AUTH_INVALID`, `SESSION_REVOKED`, `RECOVERY_INVALID`,
`LOGIN_LOCKED`, `ACCOUNT_CLOSED` (full catalog in `errors.ts`).

## Rate limits: declared here, enforced by the server

Every route in `routes.ts` declares a `rateLimit` policy: buckets keyed by
`ip`, authenticated `account`, or a hash of the presented `token`, each
with a limit and window (defaults in `DEFAULT_IDENTITY_RATE_LIMITS`,
overridable per route through `identityRoutes(service, { rateLimits })`).
Verify and recovery-consume declare IP + token buckets; authenticated
routes declare IP + account buckets.

**Why register/resend/recovery/login have no email bucket.** They used to
declare an email bucket (5/hour; login 10/15 min). That bucket could be
filled by an attacker from any IP using the victim's address, after which
the victim's own registration, resend, recovery or login was refused —
the limit punished the mailbox owner, not the attacker. Those four routes
now declare only an IP bucket (resend/recovery tightened to 5/hour per
IP), so nobody can spend someone else's address to lock them out. Mail
volume to one mailbox is bounded instead by the queue coalescing
same-email jobs; login guessing is bounded by the IP bucket plus the
core's progressive lockout. Residual risk, stated plainly: a distributed
attacker is bounded per-IP only, so cross-IP mail-bombing and credential
stuffing still need server-layer defences (shared counters across
instances, queue coalescing actually wired) — the declaration alone does
not close them.

**Declaration is not enforcement**: the HTTP/server layer must apply these
and answer `429` with a generic message that does not say which bucket
tripped. Until the server layer does, rate limiting is not proven live.

## Honest status

- **No mail provider is configured.** Nothing is actually emailed;
  `verificationDelivery: "not_configured"` is the truthful state, and
  accounts stay `pending_verification`. Tests use a clearly marked fake
  mailer/service; that proves logic, not delivery to a real mailbox.
- **No durable mail queue/worker is wired yet.** Resend/recovery answer
  `accepted` once a job is recorded; until the server layer provides a
  durable queue, pending jobs are in-process only and lost on restart.
- **PostgreSQL adapter exists, live server not proven.**
  `postgres-repository.ts` implements the full `IdentityRepository` port
  over a packages/db adapter (atomic consume/recordFailedLogin,
  candidate/delivered token transactions, registration transaction with
  contact advisory locks), and `migrations/0002_identity_pg_adapter.sql`
  aligns the 0001 schema with design 7.2-7.4 (unverified claims, token
  state). It is verified against the real packages/db adapter over a
  recording fake pool (`postgres-repository.test.ts`, 20 tests), NOT a
  live PostgreSQL server (none exists in this environment), and the
  running server still uses the in-memory repository until the
  coordinator wires it -- so no production persistence claim is made.
- **No approved-host allowlist for avatar URLs yet** — that waits for the
  file service; external tracking images remain a residual risk, and the
  UI must render avatars with `referrerpolicy="no-referrer"`.
- Customers 0, revenue 0, pilot 0. Nothing here is a launched service.
