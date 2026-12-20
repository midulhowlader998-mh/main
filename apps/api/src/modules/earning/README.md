# Earning module

Digital-only earning: listings (course/ebook/software/template/theme/plugin/
audio/video/design asset/consulting), orders, coupons, affiliate commission,
escrow-style hold, append-only ledger, payouts, verified-purchase reviews.
No physical goods, stock or shipping anywhere in this module.

## Rules enforced in code

- Money is integer minor units only; floats are rejected. Splits
  (platform fee / affiliate / seller) always sum exactly to the paid amount.
- An order becomes `paid` only through `confirmPayment` with a provider
  reference and an exact amount/currency match — the payments module calls
  this after verifying the gateway webhook server-side. Buyers have no route
  to confirm their own payment.
- Checkout and refunds are idempotent (idempotency keys); coupon slots are
  reserved during checkout and released on cancel/expire, so limited coupons
  cannot be oversold.
- Earnings sit in a hold window (default 7 days) before they are
  withdrawable; buyer receipt confirmation ends the hold early.
- A payout request debits the ledger immediately (no double-spend);
  rejection writes a reversal; `paid` requires a real provider reference.
- Refunds (full/partial) debit seller/platform/affiliate proportionally and
  converge exactly on the original split. Only a full refund revokes the
  buyer's entitlement; archiving/suspending a listing never does.
- No self-purchase, self-review, or self/seller affiliate commission.
  Reviews require a paid order, one per order.

## Integration

Framework-agnostic. `EarningService` is the domain facade; `earningRoutes()`
returns a route table (`method`, `pattern`, declared `permission`, handler)
under `/api/v1/earning/...`. The integrator supplies `actorId` + `roles`
from identity/RBAC (`platform_admin` for review/payout decisions,
`internal_payments` for the payment-confirmed callback) — never from the
request body. `dispatchEarning()` matches and runs a route without a
framework, returning `{status, body}` with bilingual (EN/BN) errors.

Wired over HTTP in Wave 13 Dev4 (`apps/api/src/server/ai-earning-wiring.js`,
33 of 34 routes): public redacted catalog/reviews, authenticated
seller/buyer flows, listing/review moderation
`platform.content.moderate`, payout decisions
`platform.wallet.operate`, platform order read/refund
`platform.billing.refund`. The internal payment-confirmed route is
deliberately **not mounted over HTTP** — the host calls
`confirmPayment` in-process after verifying a real gateway webhook
server-side, so no session can claim an order paid.

Storage is a port (`EarningStore`); `createMemoryStore()` is the reference
implementation. Schema: `migrations/0001_earning.sql` (exact-split
CHECKs, idempotency uniques, append-only ledger trigger).
`postgres-store.ts` (`PostgresEarningStore`, Wave 16 Dev3) is the
durable layer beside the synchronous service over the `packages/db`
adapter: `hydrate()` restores listings/coupons/affiliates/orders/
entitlements/payouts/ledger/refunds/reviews and rebuilds the
idempotency indexes; order/refund inserts dedupe on their
idempotency keys and the ledger stays append-only (only hold
shortening). Wave 18 Dev3 wired write-through persistence into the live service (`server/money-content-write-through.js`): mutations resolve only after the diff is persisted, and a persistence failure rolls back with 503 `PERSISTENCE_FAILED`. Payout balance
checks must still serialise per account in the host transaction.
Tests use a recording fake pool (`tests/postgres-store.test.ts`,
4 tests), no live PostgreSQL claimed.

Config (`EarningConfig`): `platformFeeBps` (default 1000 = 10%), `holdMs`
(7 days), `minPayoutMinor` (1000), `orderTtlMs` (30 min). Clock and ID
generation are injectable for tests.

## Tests

```bash
node --test "apps/api/src/modules/earning/tests/*.test.ts"
```

TypeScript uses erasable syntax only and explicit `.ts` import extensions,
so Node ≥ 22.6 runs it directly; bundlers/tsx handle the same imports.
