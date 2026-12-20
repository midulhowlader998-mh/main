# Shop module (digital-only shop, escrow, refunds)

Shops, digital products, checkout, orders, escrow hold/release, disputes and
refunds. Plain JS ESM, no dependencies, in-memory reference store.

Run: `node --test tests/*.test.js`

## Digital only

Product kinds are a fixed digital list (`ebook, course, software, template,
audio, video, document, dataset, license, other_digital`) with delivery
`download` (opaque `assetRef`, e.g. a files-module id — no raw secret URLs
stored), `access_grant`, or `license_key` (keys generated, shown in plaintext
exactly once at delivery, only SHA-256 hashes stored; `verifyLicenseKey`
checks a presented key). There is no physical kind, and physical fields
(`shippingAddress`, `weightGrams`, `trackingNumber`, …) on products,
checkouts or items are rejected with `PHYSICAL_GOODS_FORBIDDEN`, never
silently ignored. The migration likewise has no shipping columns.

## Model & states

- **Shop**: owner, unique live slug, `active | suspended` (ops) `| closed`.
  Suspension blocks publishing/checkout for its products but existing escrow
  and refunds continue. Closing is blocked while any escrow is held, so
  buyer money is never stranded; closing pauses published products.
- **Product**: `draft → published ⇄ paused → archived`, ops `suspended`
  (reinstates to `paused`). Price is integer minor units (0 = free); floats
  rejected, never rounded. Kind/currency/delivery type are immutable after
  creation. Optional sale window and finite `licenseStock` (`null` =
  unlimited).
- **Checkout/order**: one shop + one currency per checkout (escrow is per
  seller; multi-shop carts split in the parent app). Lines merge, prices are
  snapshotted (later price edits never change an order), license stock is
  **reserved** at checkout and restored on cancel/expiry, consumed on
  payment. Idempotent on `(buyerId, idempotencyKey)` — same payload replays,
  different payload conflicts. Self-purchase is forbidden. Unpaid checkouts
  expire after `checkoutTtlMinutes` (lazy + `expireCheckouts()` sweep).
- **Order states**: `pending_payment → paid_escrow → delivered → completed`,
  plus `disputed`, `cancelled`, `refunded`, `partially_refunded`.
- **Escrow states**: `none → held → released`, `frozen_dispute`, `refunded`,
  `partially_refunded`, with exact `held/released/refunded` minor amounts.

## Payment, escrow, delivery

This module never collects money. `confirmPayment` records a payment the
parent app already verified at a real gateway: exact total, exact currency,
unique `paymentRef` (reuse for another order conflicts; replay for the same
order returns deliveries with license keys redacted). On payment, funds are
recorded as escrow **held** and digital entitlements are granted immediately
(`delivered`).

Escrow releases to the seller when the buyer confirms delivery, or after
`escrowHoldDays` via system/ops — never by the seller, never while disputed.
Platform fee is integer basis points (`feeBps`, default 1000 = 10%),
`fee = floor(kept × feeBps / 10000)`, computed on what the seller actually
keeps after any partial refunds. Every movement writes append-only ledger
entries (`escrow_held/release/refund`, `seller_payout`, `platform_fee`,
`buyer_refund`, `refund_clawback`, `platform_fee_reversal`); the parent app
executes real payouts from these records.

**Disputes**: buyer may dispute while escrow is held, within
`disputeWindowDays` of delivery; escrow freezes. Ops resolves to
`release_to_seller`, `refund_buyer` (full remaining) or `partial_refund`;
refund resolutions require the parent's executed gateway `refundRef`.

## Refunds

`requested → approved/rejected → processed/failed`. Buyer requests, seller or
ops decides (buyer cannot approve their own; rejection needs a reason);
seller-initiated refunds are auto-approved. The refundable cap
(`total − refunded − pending requested/approved`) reserves pending requests,
so parallel requests cannot over-refund. `processRefund` (ops/system)
records the parent's executed gateway refund under a unique `refundRef`:
from held escrow the held amount drops; after release it writes seller
clawback + platform-fee-reversal ledger entries for the parent to settle.
A full refund revokes all entitlements and restores license stock; partial
refunds leave the remainder following its escrow state.

## Kill-switch & reporting

Flags: `module`, `shopCreation`, `publishing`, `checkout`, `payments`,
`refunds`. Disabling requires actor + reason and is audit-logged; reads stay
available. `sellerReport` counts recorded orders only
(`source: "recorded_orders_only"`), money split per currency — never summed
across currencies.

## Honest limits

Storage is an in-memory reference implementation; `migrations/` contains the
matching PostgreSQL schema (up/down, same statuses/checks) but it has not
been applied to a live database here. `postgres-store.js`
(`PostgresShopStore`, Wave 15 Dev1) is the durable layer beside the
synchronous service over the `packages/db` adapter: `hydrate()` restores
shops/products/orders/entitlements/refunds/ledger/audit and rebuilds
checkout idempotency (fingerprint recomputed from stored items),
paymentRef and refundRef indexes; write methods persist each record
(license keys as hashes only). Wave 18 Dev3 wired write-through persistence into the live service (`server/money-content-write-through.js`): mutations resolve only after the diff is persisted, and a persistence failure rolls back with 503 `PERSISTENCE_FAILED`. Kill-switch history persists via migration 0002. Tests use a recording fake pool (`tests/postgres-store.test.js`, 6 tests),
no live PostgreSQL claimed. The parent app must wire HTTP routes,
authentication and ops roles (`actorId`/`buyerId`/`isOps` are inputs, not
proof of identity), real gateway payment verification before
`confirmPayment`, real payout/refund execution (ledger rows are accounting,
not money movement), asset hosting/signed download links for `assetRef`,
tax/invoicing, and notifications. Nothing here claims collected payment,
paid-out sellers, or a live storefront.

HTTP is wired (Wave 12 Dev3): `routes.js` (37 routes under `/api/v1/shop`) mounted by `server/marketplace-wiring.js`; actor/buyer/seller come from the session only, moderation is `platform.content.moderate`, refund/dispute money is `platform.billing.refund`, and paid orders confirm only through host-injected `shopDeps.verifyPayment` (none configured = 503, order stays `pending_payment`). Proven in `server/tests/marketplace-wiring.test.js`.
