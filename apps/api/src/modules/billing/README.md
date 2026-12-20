# Billing module

Owner: Backend. Tables: `billing_prices`, `billing_checkout_sessions`,
`billing_payment_intents`, `billing_webhook_events`,
`billing_subscriptions`, `billing_invoices`, `billing_refunds`,
`billing_ledger_splits`. Other modules call `BillingService` from
`index.ts`; gateway adapters and the wallet ledger sit behind
`GatewayPort` / `LedgerPort` (architecture 02: foundation modules do not
import each other).

## Honest state

No merchant account exists today, so production config is
`gateways: {}` and every payment attempt fails with
`GATEWAY_UNAVAILABLE` — no money taken, nothing unlocked, no fake
success. A gateway is registered only when its official documentation
and merchant arrangement exist; the adapter implements signature
verification over the raw webhook body. The gateway in `tests/` is a
test double (real HMAC, fake money) and must never ship.

## Rules implemented

- Checkout totals are server-computed snapshots (subtotal + tax = total,
  all visible up front); client-sent amounts are never trusted and later
  price changes never alter an open checkout. Prices are immutable —
  a change is a new version. Checkout sessions expire (default 30 min).
- Nothing unlocks without proof: a signature-verified webhook whose
  amount + currency exactly match the intent. Bad signature →
  `WEBHOOK_SIGNATURE_INVALID`; amount mismatch →
  `PAYMENT_AMOUNT_MISMATCH`; both change no state.
- Webhook events dedupe by (gateway, eventId): replays return
  `duplicate` and never double-credit or double-invoice. The ledger port
  is recorded before the payment is marked succeeded; if it fails, the
  event is not marked processed and the gateway retry completes it.
- `payment.failed` leaves the checkout open for retry until expiry.
- Subscriptions: `incomplete` until a verified payment activates them
  (entitlement never precedes proof), `trialing`, `active`, `past_due`.
  Trial length is the seller-set `price.trialDays` (≤90, recurring
  only) — buyer-sent `trialDays` is ignored — and a trial is granted
  once per account per product ever (cancel/re-subscribe or a new price
  version must pay; no parallel entitled subscription per product).
  with configurable grace, `cancelled`, `expired` after configurable
  failed renewals. Cancel-at-period-end keeps benefit until the period
  end recorded on the subscription; the renewal worker then cancels
  instead of charging. Month/year periods clamp month-end correctly.
- Invoices: sequential per-tenant numbers, lines + tax recomputed
  server-side, paid only from a verified payment or successful renewal.
  Correction = old invoice voided and kept + new invoice linked via
  `replacesInvoiceId`; paid invoices are never edited or simply voided.
- Refunds go to the original payment method only (the gateway port has
  no destination input), cumulative refunds never exceed the captured
  amount, gateway failure leaves an honest `failed` record.
- Splits: basis-point shares must sum to 10000; largest-remainder
  rounding (ties by party order) makes parts sum exactly to the total.
- Permissions: `billing:read`, `billing:write` (buyer: checkout,
  payment, subscription), `billing:seller` (prices, splits — buyers must
  not hold it), `billing:ops` (refunds, renewal outcomes, corrections).
  Tenant + owner isolation: other tenants'/buyers' records return
  not-found (IDOR). Kill-switch via `enabled: false`.
- Idempotency key required on every money write, scoped
  tenant+principal+operation (SEC-17, Wave 14): same scope + same
  payload replays, same scope + different payload conflicts; another
  actor in the tenant reusing a key gets their own record, never a
  replay or conflict oracle. Principal is the acting account, except
  ops-on-resource renew/refund where it is the resource (permission-
  gated before the claim), so a different operator's retry dedupes
  instead of double-charging/refunding. Gateway calls receive a
  SHA-256 of the scope, never the raw client key.

## HTTP contract

`routes.ts` exports framework-agnostic routes under
`/api/v1/billing/...` plus `createBillingRouter(service)`. The webhook
route (`POST /api/v1/billing/webhooks/:gateway`) is authenticated by
gateway signature, not a user session — the shared server layer must
pass the **raw body** and signature header through untouched. Errors:
`{ error: { code, message: {bn, en} }, requestId }`.

Wired (Wave 11 Dev1, `server/money-wiring.js`): all 12 routes mounted
with dotted RBAC gates — `tenant.billing.read/write/sell`, webhook
`public:signature-verified` (raw body passed through), refunds
`platform.billing.refund` only. Default gateways `{}` (honest
`GATEWAY_UNAVAILABLE`); host injects `billingDeps.gateways`/`ledger`.

## Persistence

`InMemoryBillingStore` is real working storage for local dev/tests, not
production persistence. `migrations/0001_billing.sql` is the PostgreSQL
schema (tenant_id + RLS, processed-webhook uniqueness, idempotency
uniques, subtotal+tax=total and refund≤paid checks), with 0002 FORCE RLS
(webhook events deny-all for the app role) and 0003 SEC-17 scope.
`postgres-store.ts` (`PostgresBillingStore`, Wave 15 Dev1) is the durable
layer beside the synchronous service over the `packages/db` adapter:
`hydrate(tenantId)` loads a tenant snapshot (operation index rebuilt,
invoice sequence derived from issued numbers), write methods persist
prices/checkouts/intents/subscriptions/invoices/refunds/splits inside
`withTenant`, and webhook events run on the service-role connection
only. It is **not** yet wired into the live service (one DB transaction
per money movement incl. the wallet ledger write, ADR-008, is
host/coordinator work) and has not run against a live PostgreSQL —
tests use a recording fake pool (`tests/postgres-store.test.ts`, 7 tests).

Known limits, stated plainly: renewal charging itself (calling the
gateway on schedule) is a worker outside this module — `renewSubscription`
records its outcome. `refund.succeeded` webhooks are recorded/deduped;
refund state is driven synchronously by `createRefund`. No FX/conversion
is implemented; checkout is single-currency from the price.

## Tests

```bash
node --test "apps/api/src/modules/billing/tests/*.test.ts"
```

Zero dependencies; Node ≥ 22 type-stripping runs the TypeScript directly
(erasable syntax only, `.ts` import extensions for NodeNext).
