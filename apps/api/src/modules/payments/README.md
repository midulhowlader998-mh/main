# Payments module (gateway adapters framework)

Provider-agnostic payment framework: adapter interface, signed-webhook
verification, idempotent exact-amount settlement, refund states, kill-switch.
Plain JS ESM, no dependencies, in-memory reference store.

Run: `node --test tests/*.test.js`

## Honest by construction — no provider, no fake success

This module ships **no gateway** and invents none (no sandbox/demo/fallback
that reports success). The parent app registers a real adapter per provider:

```js
import { PaymentsService } from "./index.js";
const svc = new PaymentsService();
svc.registerProvider({ id: "my-gateway", adapter, webhookSecret, currencies: ["BDT"] });
const payment = await svc.createPayment({ providerId: "my-gateway", amountMinor: 50000,
  currency: "BDT", idempotencyKey, reference: "order-1", payerId });
```

- Unregistered provider → `PROVIDER_NOT_CONFIGURED`, nothing is created.
- Disabled provider → `PROVIDER_DISABLED` for new charges/refunds (webhooks
  for in-flight money still settle — disabling must not strand a payment).
- No `adapter.createRefund` → `REFUND_NOT_SUPPORTED`. No `adapter.getCharge`
  → `RECONCILE_NOT_SUPPORTED`. No webhook secret/verifier → webhooks rejected
  (`WEBHOOK_NOT_CONFIGURED`), never trusted unverified.
- Provider secrets are held only in the registry, never returned by
  `getProvider`/`listProviders`, never audited, never stored in the schema.

## Adapter interface

See `provider.js` for the full contract. Required: `createCharge`.
Optional: `createRefund`, `getCharge` (reconcile), `verifyWebhook`,
`parseWebhook` (default: JSON body in the normalized event shape).
Charge status: `pending | requires_action | succeeded | failed`;
refund status: `pending | succeeded | failed`; webhook types:
`payment.succeeded|failed`, `refund.succeeded|failed`. Responses are
validated/normalised — unknown statuses and non-https redirect URLs are
`PROVIDER_BAD_RESPONSE`.

## Exact minor amounts, idempotent settlement

- All money is integer minor units; floats/zero/negatives/unsafe integers
  are rejected, never rounded. Currency is an uppercase ISO-4217 code.
- A `succeeded` claim (sync response, reconcile, or webhook) settles **only**
  with an exact `amountMinor` + `currency` echo. No echo →
  `pending_verification` (a claim, not proof). Wrong echo → `quarantined`
  with the mismatch recorded; a later correct event can still settle.
- Exactly one settlement per payment. Duplicate webhook redelivery returns
  the original outcome (`duplicate: true`); a second success event returns
  `duplicate_settlement`. Neither settles twice. `payment.failed` after
  settlement is `ignored_out_of_order`; success after failure is
  `quarantined_contradiction` for human review, not auto-settled.
- `createPayment`/`requestRefund` require an idempotency key; the record and
  key are claimed **before** the provider call, so retries/concurrency can
  never double-charge. Keys are scoped tenant+principal+operation
  (SEC-17, Wave 15): charge principal is the payer account, refund
  principal is the payment resource, so another payer/tenant reusing a
  key gets neither a replay nor a conflict oracle, a different
  operator's refund retry dedupes instead of double-refunding, and the
  provider only sees a hash of the scope. Same scope + key + different
  payload → `IDEMPOTENCY_CONFLICT`.
  A provider throw leaves `provider_error` (outcome unknown) — resolve via
  reconcile/webhook, never a blind re-charge.
- Card data never touches this module: sensitive metadata keys
  (card/cvv/pan/secret/…) are refused.

## HTTP routes (Wave 11 Dev1, `routes.js`)

`paymentsRoutes` (9) + `createPaymentsRouter(service)`, mounted by
`server/money-wiring.js`: `GET /api/v1/payments/providers`
(`tenant.payment.read`, secrets never returned), `POST /api/v1/payments`
(`tenant.payment.write`, payer + tenant forced from the session;
SEC-17 key scoping is in the service, not the route), `GET /api/v1/payments[/:id]` +
`GET …/:id/refunds` (payer-owned; another payer's payment is
`PAYMENT_NOT_FOUND`), `POST …/:id/refunds` + `POST …/:id/reconcile`
(`platform.payment.operate` — payers/tenant admins never refund
themselves), `GET /api/v1/payments/summary` (`platform.payment.read`),
`POST /api/v1/payments/webhooks/:provider`
(`public:signature-verified`, raw body). Provider registration,
enable/disable and the kill-switch are host-only, never routed.
Errors carry code + bn/en message + requestId (`PAYMENT_ERROR_HTTP`).

## Webhook signature verification

Default scheme (`provider.js`): HMAC-SHA256 over the **raw body**, header
`t=<unixSeconds>,v1=<hex hmac of "t.rawBody">` (Stripe-style);
constant-time compare. The timestamp is mandatory (SEC-26): a bare-hex
signature is rejected as replayable, headers outside the tolerance
window (default 300s, cap 900s) are rejected as replays, and the webhook
secret must be at least 32 chars. Providers with another scheme
implement `adapter.verifyWebhook({ rawBody, headers, secret })`.
Signature failure / unknown provider / stale timestamp / unknown
payment-or-refund all **throw** — the parent returns non-2xx so the provider
retries (or the forged sender is rejected); a verified event is never
acked-and-dropped, and unverified events never touch money state and are
never recorded. Same `eventId` with a different body → `WEBHOOK_EVENT_CONFLICT`.
Every money-moving event must carry `amountMinor` + `currency`; without an
exact amount there is nothing to settle against.

## Refund states

`pending → pending_verification | succeeded | failed | provider_error | quarantined`.
Only settled payments can be refunded. Partial refunds are supported;
pending/verification/quarantined/provider-error refunds **reserve** against
the settled amount, so concurrent partials can never exceed what was
collected (`REFUND_EXCEEDS_SETTLED`); a failed refund frees its reservation.
Refund success needs the same exact amount echo as settlement. Payment
status derives honestly: `succeeded → partially_refunded → refunded` only
from proven refund settlements; duplicate refund success never double-counts.

## Kill-switch

Flags: `module`, `checkout`, `webhooks`, `refunds`. Disabling requires actor
+ reason and is audit-logged. Reads stay available. With `webhooks` off,
events are **rejected** (throw) rather than acked-and-dropped, so providers
retry after re-enable and no event is lost.

## Reporting

`summary()` counts recorded settlements/refunds only
(`source: "recorded_settlements_only"`), per currency — never summed across
currencies. No estimated revenue.

## Honest limits

Storage is an in-memory reference implementation; `migrations/` holds the
matching PostgreSQL schema (up/down: one-settlement UNIQUE, webhook dedupe
UNIQUE, refund-cap trigger, same statuses; `0003_rls_tenant_isolation`
Wave 16 reclassifies payments as a tenant module under forced RLS —
payments/refunds by `tenant_id`, settlements through their payment,
providers read-only, webhook events/audit deny-all for the app role,
NULL-tenant platform rows service-role only) but it has not been applied to a
live database here. `postgres-store.js` (`PostgresPaymentsStore`, Wave 15
Dev1) is the durable layer beside the synchronous service over the
`packages/db` adapter: `hydrate()` restores payments/settlements/refunds/
webhooks/audit plus idempotency maps, and write methods persist each
record (provider public view only — adapters and webhook secrets are
never stored, so the host re-registers providers at boot). Wave 18 Dev3 wired write-through persistence into the live service (`server/money-content-write-through.js`): mutations resolve only after the diff is persisted, and a persistence failure rolls back with 503 `PERSISTENCE_FAILED`. Kill-switch history persists via migration 0004. Tests use a recording fake pool
(`tests/postgres-store.test.js`, 6 tests), no live PostgreSQL claimed. HTTP routes are wired (`routes.js` +
`server/money-wiring.js`: raw webhook body passed through, payer/actor
forced from the verified session). The parent app must still supply real provider
adapters + merchant accounts + secrets from its secret store, and fulfilment
on settlement. Nothing here claims a live gateway, collected money, or a
completed refund.
