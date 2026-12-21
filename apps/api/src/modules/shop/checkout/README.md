# Checkout (steps 391–395)

Cart, server-side totals, discount codes, checkout sessions and
payment attempts for digital products. Fills the gaps the shop core,
digital-shop and product-catalog beside it do not cover: a buyer's
cart, coupons, and the cart-to-payment flow. This submodule owns no
price — every amount is read from the host catalog port at cart view,
snapshotted at session creation, and re-checked before payment.

Plain JS ESM, no dependencies, in-memory reference store.
Run: `node --test tests/*.test.js`

```js
import { CheckoutService } from "./index.js";
const svc = new CheckoutService({ catalog, payment, entitlements }); // host wires all
await svc.addToCart(buyer, { productId });
const s = await svc.createSession(buyer, { couponCode, idempotencyKey });
await svc.pay(buyer, s.id, { paymentRef, idempotencyKey }); // paid only if verified + granted
```

## Honest by construction

- **Server amount only.** Caller-sent price/total/discount fields are
  rejected (`CLIENT_AMOUNT_FORBIDDEN`), never ignored. A price that
  changes between session and pay blocks payment at either amount
  (`PRICE_CHANGED`); the cart view flags the change.
- **Unbound port = pending, never paid.** Without the payment or
  entitlement port the session stays `pending_payment` and the answer
  is an honest 503. Both ports are checked before verification, so
  money is never verified into a checkout that cannot deliver. A
  verified payment whose grant fails stays `payment_verified`;
  retrying pay retries only the grant, never a second verification.
- **Idempotent.** Session creation and pay require an idempotency
  key; same key + same data returns the prior result, same key +
  different data conflicts. Paying a paid session returns it again
  with no new attempt.
- **Coupons counted at paid.** Discount is server-computed (percent
  floor, fixed capped at subtotal); redemption counts only on `paid`,
  one per buyer, cap and validity re-checked before payment.
- **Tenant isolation.** Cross-tenant and other-buyer carts/sessions
  are `NOT_FOUND`; actor/tenant/role/child claims come from the host
  session, payload spoofs are dropped. Payment references never
  appear in buyer/seller views (ops dispute view only).

## Honest limits

In-memory reference store; `migrations/` mirrors it in PostgreSQL
(composite tenant FKs, forced RLS, totals and paid-requires-
verification CHECKs, one-redemption uniques) but has not been run
against a live database here. Routes are exported unwired — the
Coordinator binds the catalog/payment/entitlement/audit ports, the
gate and OpenAPI. Until a real payment provider and entitlement
store are bound, no session can reach `paid` in production and no
money moves. Customers 0, revenue 0, pilot 0 — nothing here claims
a live checkout or collected money.
