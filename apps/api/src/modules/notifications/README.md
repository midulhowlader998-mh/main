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
  `password_reset`, `payment_receipt`, `learning_reminder`.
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
  detection, dedupe window, priority, scheduling), `processQueue`
  (priority order, synchronous claim, provider timeout; transport gets
  `idempotencyKey = deliveryId` so a timeout-retry cannot double-send at
  a provider that honours idempotency), `recordReceipt`, inbox
  (`listInbox`/`unreadCount`/`markRead`), `cancel`, `stats`,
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
