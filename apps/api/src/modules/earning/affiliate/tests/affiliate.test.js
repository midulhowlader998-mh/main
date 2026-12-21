import test from "node:test";
import assert from "node:assert/strict";
import { createAffiliateService } from "../service.js";
import { createAffiliateRoutes } from "../routes.js";
import { affiliateLinksScreen, affiliateEarningsScreen, affiliateDisclosureScreen } from "../screen.js";

const promoter = { tenantId: "t1", actorId: "promoter-1", role: "promoter" };
const buyer = { tenantId: "t1", actorId: "buyer-1", role: "buyer" };
const DISC = { disclosureBn: "এটি সুপারিশ-লিংক; কিনলে আমি কমিশন পেতে পারি।",
  disclosureEn: "This is a referral link; I may earn a commission if you buy." };

function harness(opts = {}) {
  let clock = 1_000_000;
  const sales = new Map(); const refunds = new Map();
  const svc = createAffiliateService({
    now: () => clock, attributionWindowMs: 10_000, holdMs: 5_000,
    catalog: async ({ productId }) => productId === "course-1"
      ? { exists: true, published: true, affiliateEnabled: true, sellerId: "seller-1" } : null,
    saleVerifier: async ({ saleEventId }) => sales.get(saleEventId) ?? null,
    refundVerifier: async ({ refundEventId }) => refunds.get(refundEventId) ?? null,
    ...opts,
  });
  const addSale = (id, over = {}) => sales.set(id, { verified: true, status: "paid",
    orderId: `order-${id}`, buyerId: "buyer-1", sellerId: "seller-1", productId: "course-1",
    paidMinor: 100_000, currency: "BDT", couponApplied: false, commissionBps: 1000,
    policyVersion: "policy-v1", sellerShareBps: 7000, paidAt: clock, refundHoldMs: 5_000, ...over });
  return { svc, sales, refunds, addSale, advance: (ms) => { clock += ms; }, clock: () => clock };
}
async function linkAndClick(h, visitorKey = "visitor-1") {
  const link = await h.svc.createLink({ ...promoter, productId: "course-1", ...DISC });
  const click = h.svc.recordClick({ tenantId: "t1", code: link.code, visitorKey });
  return { link, click };
}

test("লিংক থেকে যাচাইকৃত বিক্রিতে অপেক্ষমাণ, শর্ত পেরোলে চূড়ান্ত ও পেআউট-যোগ্য", async () => {
  const h = harness(); const { link, click } = await linkAndClick(h);
  assert.match(click.disclosureBn, /সুপারিশ/);
  h.addSale("s1");
  const conv = await h.svc.recordConversion({ ...buyer, code: link.code, clickToken: click.clickToken, saleEventId: "s1" });
  assert.equal(conv.state, "pending"); assert.equal(conv.commissionMinor, 10_000);
  assert.equal(conv.sellerShareMinor + conv.platformShareMinor, 10_000);
  assert.equal(conv.policyVersion, "policy-v1");
  assert.throws(() => h.svc.finalizeConversion({ ...promoter, conversionId: conv.id }),
    (e) => e.code === "INVALID_STATE");
  let earn = h.svc.earnings(promoter);
  assert.equal(earn.byCurrency.BDT.pendingMinor, 10_000);
  assert.equal(earn.payoutEligibleByCurrency.BDT, 0);
  h.advance(5_001);
  assert.equal(h.svc.finalizeConversion({ ...promoter, conversionId: conv.id }).state, "finalized");
  earn = h.svc.earnings(promoter);
  assert.equal(earn.byCurrency.BDT.finalizedMinor, 10_000);
  assert.equal(earn.payoutEligibleByCurrency.BDT, 10_000);
  const exported = h.svc.exportEarnings(promoter);
  assert.deepEqual(exported.ledger.map((l) => l.kind), ["pending", "finalized"]);
  assert.ok(exported.ledger.every((l) => l.sellerShareMinor + l.platformShareMinor === l.amountMinor));
});

test("ক্লিকে অর্থ হয় না; একই visitor-এর বারবার ক্লিক গণনায় একবার", async () => {
  const h = harness(); const { link } = await linkAndClick(h);
  h.svc.recordClick({ tenantId: "t1", code: link.code, visitorKey: "visitor-1" });
  h.svc.recordClick({ tenantId: "t1", code: link.code, visitorKey: "visitor-2" });
  const view = h.svc.getLink({ ...promoter, linkId: link.id });
  assert.equal(view.clicks, 2); assert.equal(view.conversions, 0);
  assert.deepEqual(h.svc.earnings(promoter).byCurrency, {});
});

test("কুপন থাকলে কমিশন ছাড়ের পর পরিশোধিত অঙ্কে; হার বদলালে পুরোনো রূপান্তর বদলায় না", async () => {
  const h = harness(); const { link, click } = await linkAndClick(h);
  h.addSale("s1", { paidMinor: 80_000, couponApplied: true });
  const conv = await h.svc.recordConversion({ ...buyer, code: link.code, clickToken: click.clickToken, saleEventId: "s1" });
  assert.equal(conv.commissionMinor, 8_000); assert.equal(conv.couponApplied, true);
  const click2 = h.svc.recordClick({ tenantId: "t1", code: link.code, visitorKey: "visitor-9" });
  h.addSale("s2", { commissionBps: 2000, policyVersion: "policy-v2" });
  const conv2 = await h.svc.recordConversion({ ...buyer, code: link.code, clickToken: click2.clickToken, saleEventId: "s2" });
  assert.equal(conv2.commissionMinor, 20_000);
  const earn = h.svc.earnings(promoter);
  assert.equal(earn.conversions.find((c) => c.id === conv.id).commissionMinor, 8_000);
  assert.equal(earn.conversions.find((c) => c.id === conv.id).policyVersion, "policy-v1");
});

test("আংশিক ফেরতে আনুপাতিক, পূর্ণ ফেরতে পুরো কমিশন ফিরে যায়; দ্বৈত ফেরত নয়", async () => {
  const h = harness(); const { link, click } = await linkAndClick(h);
  h.addSale("s1");
  const conv = await h.svc.recordConversion({ ...buyer, code: link.code, clickToken: click.clickToken, saleEventId: "s1" });
  h.advance(5_001); h.svc.finalizeConversion({ ...promoter, conversionId: conv.id });
  const ops = { tenantId: "t1", actorId: "ops-1", role: "ops" };
  h.refunds.set("r1", { verified: true, orderId: "order-s1", refundedMinor: 25_000, currency: "BDT" });
  let after = await h.svc.recordRefund({ ...ops, conversionId: conv.id, refundEventId: "r1" });
  assert.equal(after.reversedMinor, 2_500); assert.equal(after.state, "partially_reversed");
  after = await h.svc.recordRefund({ ...ops, conversionId: conv.id, refundEventId: "r1" });
  assert.equal(after.reversedMinor, 2_500); // idempotent
  h.refunds.set("r2", { verified: true, orderId: "order-s1", refundedMinor: 75_000, currency: "BDT" });
  after = await h.svc.recordRefund({ ...ops, conversionId: conv.id, refundEventId: "r2" });
  assert.equal(after.reversedMinor, 10_000); assert.equal(after.state, "reversed");
  assert.equal(h.svc.earnings(promoter).payoutEligibleByCurrency.BDT, 0);
  const kinds = h.svc.exportEarnings(promoter).ledger.map((l) => [l.kind, l.amountMinor]);
  assert.deepEqual(kinds, [["pending", 10_000], ["finalized", 10_000], ["reversed", -2_500], ["reversed", -7_500]]);
});

test("দুই লিংক ধরে এলে সর্বশেষ ক্লিক জেতে; মেয়াদ পেরোনো ক্লিকে কমিশন নয়", async () => {
  const h = harness();
  const first = await linkAndClick(h);
  const other = { tenantId: "t1", actorId: "promoter-2", role: "promoter" };
  const link2 = await h.svc.createLink({ ...other, productId: "course-1", ...DISC });
  h.advance(10);
  const click2 = h.svc.recordClick({ tenantId: "t1", code: link2.code, visitorKey: "visitor-1" });
  h.addSale("s1");
  await assert.rejects(
    h.svc.recordConversion({ ...buyer, code: first.link.code, clickToken: first.click.clickToken, saleEventId: "s1" }),
    (e) => e.code === "CLICK_INVALID");
  const conv = await h.svc.recordConversion({ ...buyer, code: link2.code, clickToken: click2.clickToken, saleEventId: "s1" });
  assert.equal(conv.commissionMinor, 10_000);
  assert.deepEqual(h.svc.earnings(promoter).byCurrency, {});
  const stale = h.svc.recordClick({ tenantId: "t1", code: first.link.code, visitorKey: "visitor-3" });
  h.advance(10_001); h.addSale("s2");
  await assert.rejects(
    h.svc.recordConversion({ ...buyer, code: first.link.code, clickToken: stale.clickToken, saleEventId: "s2" }),
    (e) => e.code === "CLICK_INVALID");
});

test("লিংক বন্ধ করলে পুরোনো রূপান্তর থাকে, নতুন ক্লিক/রূপান্তর হয় না", async () => {
  const h = harness(); const { link, click } = await linkAndClick(h);
  h.addSale("s1");
  await h.svc.recordConversion({ ...buyer, code: link.code, clickToken: click.clickToken, saleEventId: "s1" });
  assert.throws(() => h.svc.disableLink({ ...promoter, linkId: link.id }), (e) => e.code === "CONFIRM_REQUIRED");
  h.svc.disableLink({ ...promoter, linkId: link.id, confirm: true });
  assert.equal(h.svc.earnings(promoter).byCurrency.BDT.pendingMinor, 10_000);
  assert.throws(() => h.svc.recordClick({ tenantId: "t1", code: link.code, visitorKey: "v9" }),
    (e) => e.code === "LINK_INACTIVE");
  h.addSale("s2");
  await assert.rejects(
    h.svc.recordConversion({ ...buyer, code: link.code, clickToken: click.clickToken, saleEventId: "s2" }),
    (e) => e.code === "LINK_INACTIVE");
});

test("একই বিক্রি ঘটনা দ্বিতীয়বার এলে একটাই রূপান্তর; লিংক তৈরি idempotent", async () => {
  const h = harness();
  const a = await h.svc.createLink({ ...promoter, productId: "course-1", idempotencyKey: "k1", ...DISC });
  const b = await h.svc.createLink({ ...promoter, productId: "course-1", idempotencyKey: "k1", ...DISC });
  assert.equal(a.id, b.id);
  const click = h.svc.recordClick({ tenantId: "t1", code: a.code, visitorKey: "visitor-1" });
  h.addSale("s1");
  const c1 = await h.svc.recordConversion({ ...buyer, code: a.code, clickToken: click.clickToken, saleEventId: "s1" });
  const c2 = await h.svc.recordConversion({ ...buyer, code: a.code, clickToken: click.clickToken, saleEventId: "s1" });
  assert.equal(c1.id, c2.id);
  assert.equal(h.svc.earnings(promoter).conversions.length, 1);
});

test("পর্দা বাংলা/ইংরেজি: খালি অবস্থায় শূন্য, নমুনা আয় নয়; অপেক্ষমাণ ও চূড়ান্ত আলাদা", async () => {
  const h = harness();
  const emptyLinks = affiliateLinksScreen([], "bn");
  assert.ok(emptyLinks.emptyState); assert.deepEqual(emptyLinks.cards, []);
  const emptyEarn = affiliateEarningsScreen(h.svc.earnings(promoter), "en");
  assert.ok(emptyEarn.emptyState); assert.deepEqual(emptyEarn.totals, []);
  const { link, click } = await linkAndClick(h);
  h.addSale("s1");
  await h.svc.recordConversion({ ...buyer, code: link.code, clickToken: click.clickToken, saleEventId: "s1" });
  const bn = affiliateEarningsScreen(h.svc.earnings(promoter), "bn");
  assert.match(bn.totals[0].pendingLabel, /অপেক্ষমাণ: 10000/);
  assert.match(bn.totals[0].finalizedLabel, /চূড়ান্ত: 0/);
  const en = affiliateLinksScreen(h.svc.listLinks(promoter), "en");
  assert.match(en.cards[0].clicksLabel, /Clicks: 1/);
  assert.match(en.cards[0].disclosure, /referral link/);
  const disc = affiliateDisclosureScreen(h.svc.disclosure({ tenantId: "t1", code: link.code }), "bn");
  assert.match(disc.disclosure, /সুপারিশ/);
});

test("route-এ session-এর tenant/actor জেতে, body-র ছদ্ম মান উপেক্ষিত", async () => {
  const h = harness(); const handle = createAffiliateRoutes(h.svc);
  const ctx = { tenantId: "t1", actorId: "promoter-1", role: "promoter", locale: "bn" };
  const created = await handle({ method: "POST", path: "/api/me/affiliate-links", context: ctx,
    body: { productId: "course-1", tenantId: "evil", actorId: "evil", ...DISC } });
  assert.equal(created.status, 201);
  const earn = await handle({ method: "GET", path: "/api/me/affiliate-earnings", context: ctx, body: {} });
  assert.equal(earn.status, 200); assert.deepEqual(earn.body.data.byCurrency, {});
  const screen = await handle({ method: "GET", path: "/api/me/affiliate-earnings/screen", context: ctx, body: {} });
  assert.equal(screen.body.data.screen, "affiliate_earnings");
});
