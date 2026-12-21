# Webhook verification (steps 116–120)

Provider events are applied to the ledger/invoice only after signature,
amount and identity all match. Plain JS ESM, no dependencies, in-memory
reference store; `migrations/0001` holds the matching PostgreSQL schema
(not applied to a live database here).

## Honest by construction — no merchant, no fake success

Ships **no provider and invents no endpoint**. The host registers the
real merchant's webhook secret (host-only, never routed); the secret is
never stored in a view, event, audit entry or response, and weak secrets
(<32 chars, placeholder, low variety) are refused at registration.
Unknown provider → 404, disabled → 503, unverifiable → rejected with a
rejection record only — never applied, never reported paid.

```js
import { WebhookService } from "./index.js";
const svc = new WebhookService({ attemptPort, invoicePort, ledgerPort });
svc.registerProvider({ id: "my-gateway", secret, previousSecret });
// attemptPort.findAttempt({providerId, providerSessionId, invoiceId, attemptId})
// attemptPort.transitionAttempt({tenantId, attemptId, toStatus, eventId, idempotencyKey})
// ledgerPort.postDoubleEntry(...) / invoicePort.markPaid(...)
//   — all idempotent by idempotencyKey (host contract)
```

- Signature: HMAC-SHA256 over the **raw bytes**, header
  `t=<unixSeconds>,v1=<hex hmac of "t.rawBody">`, timestamp mandatory
  (default tolerance 300s, cap 900s), constant-time compare, parse only
  after verification. Re-encoded bodies and bare-hex signatures fail.
- Dedup on verified `(provider, eventId)` only — an unverified eventId
  never claims the key, so forged deliveries cannot poison a real event.
  Same id + different body → quarantined conflict (409). Replay outside
  the timestamp window → stale rejection; inside → duplicate, no new
  ledger entry. The dedup claim is taken before any `await`.
- Amount + currency + identity (session and/or invoice) must match the
  attempt exactly. Missing → `held` incomplete; unknown invoice →
  `held` unmatched (202, stored for admin reprocess); mismatch →
  quarantined. Success after terminal failure → quarantined
  contradiction; failure after success → ignored out-of-order (paid is
  never un-paid); unknown type → ignored, stored.
- Settlement posts the double entry + mark-paid + attempt transition
  under the adapter's `attempt:{id}:settlement` key, so webhook and
  verify paths cannot settle twice. Port missing/failing →
  `settlement_pending` (502; provider retry or admin reprocess re-runs
  with the same key). Already `verified_paid` → no-op, ports untouched.

## API (pure handler, Coordinator wires it)

`POST /api/webhooks/payments/{provider}` (raw body + `x-webhook-signature`
header; a parsed object is refused), `GET /api/admin/webhooks/events`,
`GET /api/admin/webhooks/events/{id}`,
`POST /api/admin/webhooks/events/{id}/reprocess` — admin actor from the
host session, `platform_admin` only; responses carry the honest admin
screen model (bn/en, empty state, reprocess button state).

## Honest limits

Reference store is in-memory; durable store, shared wiring (with raw-body
preservation), OpenAPI, real merchant secret, live PostgreSQL proof, and
non-HMAC provider schemes are Coordinator/host follow-ups. Nothing here
claims a live gateway, collected money, customers, or revenue.
