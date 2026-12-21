# Creator product reviews (steps 426–430)

Reviews that exist only on a host-verified purchase: star rating
and written opinion for a digital product, course or service,
with seller response, reports and moderation — and an aggregate
that is honest null when there are no reviews. Plain JS ESM, no
dependencies, in-memory reference store.
Run: `node --test tests/*.test.js`

```js
import { ReviewService } from "./index.js";
const svc = new ReviewService({ purchasePort, reputationPort });
// purchasePort.verify({tenantId, buyerId, productId, purchaseRef})
//   -> null | { purchaseId, sellerId, purchasedVersion, refunded,
//               status: "completed" }
const r = await svc.createReview(buyer, {
  productId: "prod-1", purchaseRef: "orders/abc-123",
  rating: 5, body: "…", locale: "bn",
});
svc.listProductReviews(guest, "prod-1");
// { aggregate: { count, average /* null when count is 0 */,
//     distribution, refundedCount, byVersion }, reviews: [...] }
svc.respond(seller, r.id, { body: "…" }); // one active response
```

## Honest by construction

- **Verified purchase only.** Seller, purchased version and refund
  state come from the host purchase/entitlement port proof, never
  the payload; aggregate/identity claim fields are rejected. An
  unbound or malformed port is an honest 503, an unmatched purchase
  is refused, self-review is refused, and one purchase carries one
  review ever (withdrawn/removed included).
- **No fake ratings.** Average and distribution are computed from
  published rows only; zero reviews means count 0 and average
  `null`, on the API and on screen. No sample reviews, no stored
  aggregate column, no paid or discounted reviews.
- **Moderation, not disappearance.** Personal info, external links
  or duplicate text hold a review (or seller response) in
  `pending_moderation`, uncounted, until a moderator decides.
  Reports never hide a review by volume — only a moderator
  decision does — and the moderator is never the author, seller or
  reporter. Removal needs a reason code and a reason; history and
  audit are retained.
- **Refund transparency.** A refunded purchase cannot receive a
  new review; a review published before a refund stays, is marked
  as a refunded purchase, and stays counted, so refunding cannot
  hide a negative review.
- **Privacy and tenant isolation.** Public and seller views carry
  no buyer or purchase identity; the moderator sees identity for
  investigation. Cross-tenant reads are `NOT_FOUND`; actor, tenant
  and role come from the host session. Edit history is scoped so
  moderated personal info in a seller response never reaches the
  author.
- **Reputation by outbox.** Publish/update/unpublish effects are
  recorded as pending outbox events and delivered only through the
  host reputation port; unbound means pending, never claimed sent.

## Honest limits

In-memory reference store; `migrations/` mirrors it in PostgreSQL
(composite tenant FKs, forced RLS, one-review-per-purchase and
one-report/one-vote uniqueness, no aggregate column) but has not
been run against a live database here. Route factory is not wired
into shared routing or OpenAPI — that is the Coordinator's work.
The real purchase/entitlement and reputation ports remain host
work. Customers 0, revenue 0, pilot 0 — nothing here claims a real
purchase, review or rating.
