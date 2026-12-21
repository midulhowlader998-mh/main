# Notifications module (notification / mail queue)

Real, dependency-free queue logic: in-app inbox + email/SMS/push provider
adapters, BN/EN templates, preferences + quiet hours, dedupe/idempotency,
retry with exponential backoff, and a kill-switch (global + per channel).

## Honest delivery states — never fake delivered

Per-channel delivery state machine:

```
queued -> sending -> sent -> delivered | bounced   (provider receipt only)
queued -> suppressed     preference opt-out (recorded, with reason)
queued -> no_provider    no adapter configured; NOT sent, requeueable
queued -> failed         permanent error / missing destination
sending -> queued        retryable error, backoff via nextAttemptAt
sending -> failed        attempts exhausted (dead letter)
queued|no_provider -> cancelled
in_app: queued -> delivered, only after the inbox write succeeds
```

- Provider acceptance is **`sent`**, never `delivered`. `delivered` /
  `bounced` for email/SMS/push is set **only** by
  `recordReceipt({ deliveryId, providerMessageId, status })` with a
  matching provider message id (duplicate receipts are idempotent).
- No provider configured → `no_provider`. The message stays visible and
  can be sent later via `setProvider(...)` + `requeueNoProvider()`.
  Nothing is silently dropped and nothing claims success.
- A transport that resolves **without** a `providerMessageId` is treated
  as not sent (`PROVIDER_BAD_RESPONSE`, retryable). Ids are never invented.
- Missing destination, invalid address (email / E.164 phone / push token),
  permanent 4xx, and exhausted retries all land in `failed` with a reason.
- The SQL migration enforces the same rules: external `sent`/`delivered`/
  `bounced` rows require `provider_message_id`; `delivered` requires
  `delivered_at`.

## Pieces

- `templates.js` — registry; BN **and** EN mandatory, placeholder parity
  across locales/channel variants, strict rendering (missing var = error,
  HTML-escaped email body). Built-ins: `welcome`, `otp_code`,
  `password_reset`, `payment_receipt`, `learning_reminder`,
  `tenant_invite` (Wave 27, system-only: the host enqueues it
  in_app-only under the inviting tenant when a tenant invite is
  created; HTTP enqueue refuses it).
  Categories: `security` (critical: bypasses opt-out + quiet hours, still
  honours kill-switch), `transactional`, `learning`, `social`, `marketing`.
- `preferences.js` — per-user locale, channel/category opt-outs, quiet
  hours with explicit UTC offset (wraps midnight; deferred, not dropped).
- `providers.js` — `createEmailProvider/createSmsProvider/createPushProvider`
  wrap an injected transport; the parent app supplies real credentials
  (SES/SMTP, SMS gateway, FCM/APNs). No transport = `NO_PROVIDER`.
- `retry.js` — exponential backoff + bounded jitter, retryable
  classification (408/429/5xx/network/timeout; other 4xx permanent).
- `service.js` — `enqueue` (idempotency key + payload-hash conflict
  detection, dedupe window, priority, scheduling; both keys scoped
  tenant+principal+operation per SEC-17 Wave 15 — principal is the
  sending account when `senderId` is named, else the recipient, so a
  key can neither replay/conflict-oracle nor dedupe-suppress another
  user's notification), `processQueue`
  (priority order, synchronous claim, provider timeout; transport gets
  `idempotencyKey = deliveryId` so a timeout-retry cannot double-send at
  a provider that honours idempotency), `recordReceipt`, inbox
  (`listInbox`/`unreadCount`/`markRead`, plus Wave 27
  `listOwnInbox`/`unreadOwnCount`/`markOwnRead`: bound-tenant
  items plus the caller's own `tenant_invite` notifications,
  stored under the inviting tenant the invitee has not joined
  yet — nothing else crosses tenant contexts), `cancel`, `stats`,
  `setKillSwitch` (holds the queue; work resumes, never fake-sent).
- `store.js` — in-memory reference store; swap Maps for the tables in
  `migrations/0001_notifications.sql` (up/down included, tenant RLS)
  keeping the same transitions. A DB-backed queue should claim rows with
  `SELECT ... FOR UPDATE SKIP LOCKED` on `status='queued'`.

Honest limits: storage is in-memory here; no real email/SMS/push leaves
the process until the parent app injects a configured transport, and
delivery receipts must be wired from the provider's webhook. Parent app
wires HTTP routes/auth and the queue worker loop; nothing here claims a
live mail service.

Run: `node --test tests/*.test.js`

## Mail provider adapters — SMTP / Resend (Wave 18 Dev5)

`mail-config.js` + `mail-transports.js`: real zero-dependency transports
(Resend HTTPS API; SMTP over `node:net`/`node:tls` with STARTTLS, AUTH
PLAIN/LOGIN, base64 MIME, Bangla subjects via RFC 2047) behind the
`providers.js` email contract. Config from env (see `.env.example`):
`MAIL_PROVIDER=none|smtp|resend`, `MAIL_FROM`, `RESEND_API_KEY`, or
`SMTP_HOST/PORT/SECURE/USER/PASS`.

Honest config: unset/none = `not_configured` (queue lands in
`no_provider`, stray provider vars reported by name as ignored); a named
provider with incomplete/invalid settings throws `MAIL_CONFIG_INVALID`
naming the variables — never silently active, never silently off, and no
secret value in any error or in `describeMailConfig()`. Complete config
is only `configured_unverified`: success requires provider evidence
(Resend 2xx **with** id + `Idempotency-Key` replay protection; SMTP 250
after DATA, queue id when reported) and means `sent`, not `delivered`.
SMTP credentials/mail are refused over plaintext unless
`SMTP_ALLOW_INSECURE=true` (dev/loopback only). `verify()` really
connects/authenticates for SMTP (sends nothing); for Resend it honestly
returns unverified — there is no trusted no-send probe, first real send
to a real inbox is the proof.

Wiring: done in the server (Wave 19 Dev5, `server/mail-wiring.js`).
`node server.js` builds `createMailFromEnv(process.env)` once and
wires the same provider into this module's email channel (via
`setProvider`, unless the caller supplied one; prior `no_provider`
deliveries are requeued) and into identity's mailer, with a queue
worker draining both. Readiness `mail` is ok only after provider
proof (acceptance or SMTP `verify()`), never on config alone. No
real provider account exists yet, so no live mail has been sent or
claimed.
Tests: `tests/mail-provider.test.js` (13; fake Resend fetch + real
loopback SMTP server, no secrets, no external network).

## PostgreSQL adapter (Wave 16)

`postgres-store.js` (`PostgresNotificationsStore`) persists preferences,
notifications, deliveries, attempts and kill switches over the
packages/db port (migrations 0001+0002+0003+0004; 0004 lets a requeued
delivery log attempt 1 again): SEC-17 enqueue replay returns the
original, `claimDelivery` only claims a queued row, `recordReceipt`
only applies to a sent row with a matching provider message id, and
`hydrate(tenantId)` rebuilds the idempotency/dedupe scope maps. It is
the durable layer beside the synchronous service, not yet wired into
the live path (host/coordinator work), and is tested against a
recording fake pool (`tests/postgres-store.test.js`, 8 tests), NOT a
live PostgreSQL.

## Inbox steps 71-75 (notifications topic)

- Category is fixed by the template; a caller relabelling a
  learning/marketing message `security` to bypass opt-out/quiet
  hours is a loud `INVALID_REQUEST`. Preferences are re-checked
  at dispatch, so opting out while queued stops delivery
  (security still bypasses opt-out, never the kill-switch).
- One sorted source feeds list, page and unread count:
  `listInboxPage`/`listOwnInboxPage` return
  `{ items, total, unreadCount, nextCursor }` (limit 1-100,
  opaque cursor, tampered/foreign cursor = `INVALID_CURSOR`);
  `markAllRead`/`markAllOwnRead` are idempotent (double tap
  marks 0). Preference scope is JSON `[tenantId, userId]`, never
  a separator-joined string another id can forge.
- Optional `action: { type, id?, path }` — internal absolute
  path only (no scheme/`//host`/backslash). `openOwnNotification`
  marks read and, when the host's `targetExists` says the
  subject is gone, returns `action: null, targetMissing: true`
  for the honest BN/EN "no longer exists" screen state
  (`presentation.js`: labels, badge 0-hidden/`99+`, empty state,
  escaped subject/body HTML, honest push `no_provider` wording).
- Input bounds (`validation.js`): flat scalar vars (<=20,
  <=2000 chars), ids/keys bounded strings, priority [-100,100],
  schedule <=366 days, destinations bounded. Views leaving the
  service redact secret vars (OTP/reset link) and mask
  email/phone/push-token destinations; stored records unchanged.
- `routes.js` is the module-owned route table (inbox page,
  read-all, open, preferences, in_app-only enqueue with
  session-forced sender; `tenant_invite` system-only), NOT yet
  mounted by shared wiring — coordinator ports/mounts it and
  updates OpenAPI. Migration `0006` adds the action column +
  path/priority/vars checks + unread index (0005 is the mail
  topic's). Push/SMS still have no provider: `no_provider`,
  never fake sent/delivered. Tests:
  `tests/steps-0071-0075.test.js` (18).
