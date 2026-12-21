// Security tests (step 430): tenant isolation, identity hiding,
// port-proof tampering, report abuse, injection, role spoofing,
// bn/en error shape.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ReviewService, createReviewRoutes,
  screenForProductReviews } from "../index.js";

const buyer = { tenantId: "t1", userId: "b1", role: "buyer" };
const seller = { tenantId: "t1", userId: "s1", role: "creator" };
const guest = { tenantId: "t1", userId: "g1", role: "guest" };
const moderator = { tenantId: "t1", userId: "m1", role: "moderator" };
const ops = { tenantId: "t1", userId: "ops1", role: "ops", isOps: true };

const port = () => ({
  async verify({ tenantId, buyerId, productId, purchaseRef }) {
    if (purchaseRef !== "ref-1") return null;
    return { tenantId, buyerId, productId, status: "completed",
      purchaseId: "pur-1", sellerId: "s1", purchasedVersion: 1 };
  },
});
const code = (fn) => {
  try { fn(); } catch (e) { return e.code; }
  throw new Error("expected throw");
};
const acode = async (fn) => {
  try { await fn(); } catch (e) { return e.code; }
  throw new Error("expected throw");
};
async function seeded(opts = {}) {
  const s = new ReviewService({ purchasePort: port(), ...opts });
  const r = await s.createReview(buyer, {
    productId: "prod-1", purchaseRef: "ref-1", rating: 4,
    body: "ভালো মানের।", locale: "bn",
  });
  return { s, r };
}

test("tenant isolation: same ids in another tenant see nothing", async () => {
  const { s, r } = await seeded();
  for (const role of ["buyer", "creator", "moderator", "ops", "guest"]) {
    const other = { tenantId: "t2", userId: "b1", role,
      isOps: role === "ops" };
    assert.equal(code(() => s.getReview(other, r.id)), "NOT_FOUND", role);
    assert.equal(s.listProductReviews(other, "prod-1").reviews.length, 0);
    assert.equal(s.aggregate(other, "prod-1").average, null);
  }
  const otherMod = { tenantId: "t2", userId: "m1", role: "moderator" };
  assert.equal(s.listModerationQueue(otherMod).reviews.length, 0);
  assert.equal(s.listAudit(otherMod).length, 0);
  const otherSeller = { tenantId: "t2", userId: "s1", role: "creator" };
  assert.equal(code(() => s.respond(otherSeller, r.id, { body: "x" })),
    "NOT_FOUND");
  const otherOps = { tenantId: "t2", userId: "ops1", role: "ops", isOps: true };
  assert.equal(code(() => s.markPurchaseRefunded(otherOps,
    { purchaseId: "pur-1" })), "NOT_FOUND");
  // The original tenant is untouched.
  assert.equal(s.aggregate(guest, "prod-1").count, 1);
});

test("buyer identity hidden from public and seller; moderator sees it", async () => {
  const { s, r } = await seeded();
  for (const actor of [guest, seller]) {
    const seen = s.getReview(actor, r.id);
    const raw = JSON.stringify(seen);
    assert.equal(seen.buyerId, undefined);
    assert.equal(seen.purchaseId, undefined);
    assert.ok(!raw.includes("pur-1"));
    assert.ok(!raw.includes('"b1"'));
  }
  const mod = s.getReview(moderator, r.id);
  assert.equal(mod.buyerId, "b1");
  assert.equal(mod.sellerId, "s1");
  const html = screenForProductReviews(
    s.listProductReviews(guest, "prod-1"), "bn");
  assert.ok(!html.includes("b1"));
  assert.ok(!html.includes("pur-1"));
});

test("port proof tampering: mismatched product/buyer/tenant rejected", async () => {
  const mkSvc = (proof) => new ReviewService({
    purchasePort: { async verify() { return proof; } } });
  const input = { productId: "prod-1", purchaseRef: "ref-1",
    rating: 5, body: "ভালো।" };
  const base = { status: "completed", purchaseId: "pur-9",
    sellerId: "s1", productId: "prod-1", buyerId: "b1", tenantId: "t1" };
  assert.equal(await acode(() => mkSvc(
    { ...base, productId: "prod-2" }).createReview(buyer, input)),
    "PURCHASE_NOT_VERIFIED");
  assert.equal(await acode(() => mkSvc(
    { ...base, buyerId: "b9" }).createReview(buyer, input)),
    "PURCHASE_NOT_VERIFIED");
  assert.equal(await acode(() => mkSvc(
    { ...base, tenantId: "t9" }).createReview(buyer, input)),
    "PURCHASE_NOT_VERIFIED");
  assert.equal(await acode(() => mkSvc(
    { ...base, status: "pending" }).createReview(buyer, input)),
    "PURCHASE_NOT_VERIFIED");
  // Malformed proof is an honest 503, not a published review.
  assert.equal(await acode(() => mkSvc(
    { status: "completed" }).createReview(buyer, input)),
    "PURCHASE_VERIFICATION_UNAVAILABLE");
  const throwing = new ReviewService({ purchasePort: {
    async verify() { throw new Error("down"); } } });
  assert.equal(await acode(() => throwing.createReview(buyer, input)),
    "PURCHASE_VERIFICATION_UNAVAILABLE");
});

test("report abuse: volume cannot hide a rival's negative review", async () => {
  const { s, r } = await seeded();
  for (let i = 0; i < 10; i++)
    s.report({ tenantId: "t1", userId: `x${i}`, role: "buyer" }, r.id,
      { reasonCode: "misleading", detail: "সরিয়ে দিন" });
  assert.equal(s.getReview(guest, r.id).status, "published");
  assert.equal(s.aggregate(guest, "prod-1").count, 1);
  assert.equal(s.getReview(moderator, r.id).pendingReportCount, 10);
  // Seller cannot use moderation to remove it either.
  const sellerMod = { tenantId: "t1", userId: "s1", role: "moderator" };
  assert.equal(code(() => s.moderate(sellerMod, r.id,
    { decision: "remove", reasonCode: "policy", reason: "খারাপ রিভিউ" })),
    "CONFLICT_OF_INTEREST");
});

test("injection: markup stripped in storage, escaped on screen", async () => {
  const s = new ReviewService({ purchasePort: port() });
  const r = await s.createReview(buyer, {
    productId: "prod-1", purchaseRef: "ref-1", rating: 5,
    body: '<script>alert(1)</script> ভালো <img src=x onerror=alert(2)>',
  });
  assert.ok(!r.body.includes("<script>"));
  assert.ok(!r.body.includes("onerror"));
  const html = screenForProductReviews(
    s.listProductReviews(guest, "prod-1"), "bn");
  assert.ok(!html.includes("<script>"));
  assert.ok(!html.includes("onerror"));
});

test("role spoof via payload and unauthenticated access rejected", async () => {
  const { s, r } = await seeded();
  const handle = createReviewRoutes(s);
  const spoof = await handle({ method: "POST",
    path: `/api/reviews/${r.id}/moderate`, actor: guest,
    body: { decision: "remove", reasonCode: "policy",
      reason: "x", role: "moderator", isOps: true } });
  assert.equal(spoof.status, 403);
  assert.equal(s.getReview(guest, r.id).status, "published");
  assert.equal(code(() => s.getReview(null, r.id)), "UNAUTHENTICATED");
  assert.equal(code(() => s.listModerationQueue(buyer)), "FORBIDDEN");
  assert.equal(code(() => s.listAudit(buyer)), "FORBIDDEN");
  assert.equal(code(() => s.listReports(seller, r.id)), "FORBIDDEN");
});

test("removed review: history and audit retained for moderator only", async () => {
  const { s, r } = await seeded();
  s.editReview(buyer, r.id, { rating: 3 });
  s.moderate(moderator, r.id, { decision: "remove",
    reasonCode: "policy", reason: "নীতিমালা ভঙ্গ।" });
  assert.equal(code(() => s.getReview(guest, r.id)), "NOT_FOUND");
  assert.equal(code(() => s.getReview(seller, r.id)), "NOT_FOUND");
  const mod = s.getReview(moderator, r.id);
  assert.equal(mod.status, "removed");
  assert.equal(s.listEdits(moderator, r.id).length, 1);
  const audit = s.listAudit(moderator, r.id);
  assert.deepEqual(audit.map((x) => x.action),
    ["review_created", "review_edited", "review_removed"]);
  // Audit detail carries no review text.
  assert.ok(!JSON.stringify(audit).includes("ভালো মানের"));
});

test("bn/en error shape on every failure surface", async () => {
  const { s, r } = await seeded();
  const handle = createReviewRoutes(s);
  const cases = [
    await handle({ method: "GET", path: "/api/reviews/nope-1", actor: guest }),
    await handle({ method: "POST", path: "/api/reviews", actor: guest,
      body: { productId: "prod-1", purchaseRef: "ref-1",
        rating: 5, body: "x" } }),
    await handle({ method: "POST", path: `/api/reviews/${r.id}/report`,
      actor: buyer, body: { reasonCode: "spam" } }),
  ];
  for (const c of cases) {
    assert.ok(c.status >= 400);
    assert.ok(c.body.error.code);
    assert.ok(c.body.error.message.bn.length > 0);
    assert.ok(c.body.error.message.en.length > 0);
    assert.ok(!JSON.stringify(c.body).includes("pur-1"));
  }
});

test("rate limit stops mutation floods without corrupting state", async () => {
  const { s, r } = await seeded();
  let limited = false;
  for (let i = 0; i < 200 && !limited; i++) {
    try {
      s.report({ tenantId: "t1", userId: "flood", role: "buyer" }, r.id,
        { reasonCode: "spam" });
    } catch (e) {
      if (e.code === "RATE_LIMITED") limited = true;
    }
  }
  assert.equal(limited, true);
  assert.equal(s.getReview(guest, r.id).status, "published");
  assert.equal(s.listReports(moderator, r.id).length, 1);
});
