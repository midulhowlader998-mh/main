# Order (steps 396–400)

Order state, digital entitlement, receipt and refund rules after
checkout — an order is the record of a verified payment, and
every state change is audited. Separate from the shop core
beside it (checkout/order/escrow, read-only); one seller per
order, digital products only, no shipping/delivered state.

Plain JS ESM, no dependencies, in-memory reference store.
Run: `node --test tests/*.test.js`

```js
import { OrderService } from "./index.js";
const svc = new OrderService({
  paymentVerifier,   // host port: verify({paymentRef, amountMinor, currency, …})
  entitlementPort,   // host port: {grant, revoke}
  refundProcessor,   // host port: process({amountMinor, currency, …})
  receiptExporter,   // host port: exportReceipt(receipt) -> {url}
});
const order = await svc.createOrder(checkoutActor, {
  buyerId, sellerId, checkoutRef, paymentRef, currency: "BDT",
  items: [{ productId, productVersion: "1", titleBn, titleEn,
    deliveryType: "download", quantity: 1, unitPriceMinor: 50000 }],
});
svc.listMine(buyer);                 // buyer scope
svc.listSold(seller);                // seller scope
svc.getReceipt(buyer, order.id);     // only after verified payment
svc.requestRefund(buyer, order.id, { reason });
await svc.decideRefund(admin, order.id, { decision: "approve" });
```

## Honest by construction

- **Fulfilment only on verified payment + entitlement port.**
  Verifier unbound → `pending_payment`; entitlement port unbound
  → `paid_pending_fulfilment`; port failure →
  `fulfilment_failed` (partial grants are real per item, retry
  grants only what is missing). There is no delivered state.
- **Only host checkout creates orders.** Buyers cannot claim
  payment; `status`/`paymentVerified`/`delivered`/discount/
  shipping fields are rejected. Totals and refund amounts are
  computed server-side from item snapshots.
- **Refund approval ≠ money back.** Approval suspends access
  and enters `refund_pending`; `refunded` only when the refund
  port confirms the exact amount/currency. Verified refund
  revokes access locally at once (`revocationPending` is
  reported if port revocation lags). Rejection restores the
  prior state. Decider is never the buyer or seller.
- **Receipt is derived, never caller-made.** Issued once on
  verified payment as an immutable snapshot with an integrity
  hash re-checked on read; refunds show as adjustments. Export
  needs the host port — unbound is an honest 503.
- **Scope and tenant isolation.** Buyer sees own orders, seller
  sees own product orders, admin/ops decide within the tenant;
  everyone else (and every other tenant) gets `NOT_FOUND`.
  `paymentRef`/`entitlementRef`/`checkoutRef` never leave the
  service; the receipt shows only a masked payment reference.
- **Idempotent checkout.** Same key + same data replays/resumes
  the same order; same key + different data conflicts; a
  payment reference cannot fund two orders.

## Honest limits

In-memory reference store; `migrations/` mirrors it in
PostgreSQL (composite tenant FKs, forced RLS, state/amount
CHECKs, unique payment reference and receipt) but has not been
run against a live database here. The route factory is not
wired into shared routing/OpenAPI — Coordinator work. Real
payment, entitlement, refund and export providers remain host
work: unbound ports mean pending/503, never fake success.
Customers 0, revenue 0, pilot 0.
