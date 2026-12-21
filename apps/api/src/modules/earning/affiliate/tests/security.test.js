import test from "node:test";
import assert from "node:assert/strict";
import { createAffiliateService } from "../service.js";
import { createAffiliateRoutes } from "../routes.js";

const promoter = { tenantId: "t1", actorId: "promoter-1", role: "promoter" };
const buyer = { tenantId: "t1", actorId: "buyer-1", role: "buyer" };
const ops = { tenantId: "t1", actorId: "ops-1", role: "ops" };
const DISC = { disclosureBn: "এটি সুপারিশ-লিংক।", disclosureEn: "This is a referral link." };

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
  return { svc, sales, refunds, addSale, advance: (ms) => { clock += ms; } };
}
async function linkAndClick(h, who = promoter, visitorKey = "visitor-1") {
  const link = await h.svc.createLink({ ...who, productId: "course-1", ...DISC });
  const click = h.svc.recordClick({ tenantId: who.tenantId, code: link.code, visitorKey });
  return { link, click };
}

test("নিজের ক্রয়ে ও বিক্রেতার নিজের পণ্যে কমিশন হয় না", async () => {
  const h = harness(); const { link, click } = await linkAndClick(h);
  h.addSale("s1", { buyerId: "promoter-1" });
  await assert.rejects(h.svc.recordConversion(
    { tenantId: "t1", actorId: "promoter-1", role: "buyer", code: link.code, clickToken: click.clickToken, saleEventId: "s1" }),
    (e) => e.code === "SELF_REFERRAL");
  await assert.rejects(h.svc.createLink(
    { tenantId: "t1", actorId: "seller-1", role: "promoter", productId: "course-1", ...DISC }),
    (e) => e.code === "SELF_REFERRAL");
  assert.deepEqual(h.svc.earnings(promoter).byCurrency, {});
});

test("যাচাইহীন বিক্রি/ফেরতে হিসাব হয় না; port না থাকলে সৎভাবে বন্ধ", async () => {
  const h = harness(); const { link, click } = await linkAndClick(h);
  await assert.rejects(h.svc.recordConversion({ ...buyer, code: link.code, clickToken: click.clickToken, saleEventId: "ghost" }),
    (e) => e.code === "SALE_UNVERIFIED");
  h.addSale("s1", { status: "pending_payment" });
  await assert.rejects(h.svc.recordConversion({ ...buyer, code: link.code, clickToken: click.clickToken, saleEventId: "s1" }),
    (e) => e.code === "SALE_UNVERIFIED");
  const bare = createAffiliateService({});
  await assert.rejects(bare.createLink({ ...promoter, productId: "course-1", ...DISC }),
    (e) => e.code === "CATALOG_UNAVAILABLE");
  h.addSale("s2");
  const conv = await h.svc.recordConversion({ ...buyer, code: link.code, clickToken: click.clickToken, saleEventId: "s2" });
  await assert.rejects(h.svc.recordRefund({ ...ops, conversionId: conv.id, refundEventId: "ghost" }),
    (e) => e.code === "REFUND_UNVERIFIED");
  assert.equal(h.svc.earnings(promoter).byCurrency.BDT.pendingMinor, 10_000);
});

test("client-এর পাঠানো কমিশন, হার, অঙ্ক বা অবস্থা বাতিল; প্রকাশ-লেখা ছাড়া লিংক নয়", async () => {
  const h = harness();
  for (const extra of [{ commissionMinor: 999 }, { commissionBps: 9000 }, { status: "finalized" },
    { promoterId: "promoter-2" }, { earnings: 1 }, { verified: true }]) {
    await assert.rejects(h.svc.createLink({ ...promoter, productId: "course-1", ...DISC, ...extra }),
      (e) => e.code === "FORBIDDEN_FIELD");
  }
  await assert.rejects(h.svc.createLink({ ...promoter, productId: "course-1", disclosureBn: DISC.disclosureBn }),
    (e) => e.code === "DISCLOSURE_REQUIRED");
  const { link, click } = await linkAndClick(h);
  h.addSale("s1");
  await assert.rejects(h.svc.recordConversion(
    { ...buyer, code: link.code, clickToken: click.clickToken, saleEventId: "s1", paidMinor: 999_999 }),
    (e) => e.code === "FORBIDDEN_FIELD");
});

test("অন্য প্রচারক ও অন্য tenant: লিংক/আয়/audit কিছুই আসে না, অস্তিত্ব ফাঁস নয়", async () => {
  const h = harness(); const { link, click } = await linkAndClick(h);
  h.addSale("s1");
  await h.svc.recordConversion({ ...buyer, code: link.code, clickToken: click.clickToken, saleEventId: "s1" });
  const stranger = { tenantId: "t1", actorId: "promoter-2", role: "promoter" };
  const otherTenant = { tenantId: "t2", actorId: "promoter-1", role: "promoter" };
  for (const who of [stranger, otherTenant]) {
    assert.throws(() => h.svc.getLink({ ...who, linkId: link.id }), (e) => e.code === "NOT_FOUND");
    assert.deepEqual(h.svc.listLinks(who), []);
    assert.deepEqual(h.svc.earnings(who).byCurrency, {});
    assert.deepEqual(h.svc.listAudit(who), []);
  }
  assert.throws(() => h.svc.recordClick({ tenantId: "t2", code: link.code, visitorKey: "v" }),
    (e) => e.code === "NOT_FOUND");
  // Promoter view never carries the buyer's identity.
  assert.ok(!JSON.stringify(h.svc.earnings(promoter)).includes("buyer-1"));
  assert.ok(!JSON.stringify(h.svc.listAudit(promoter)).includes("buyer-1"));
});

test("লিংকের পরিচয় বদলে অন্যের কমিশন নিজের করা যায় না; ভুল টোকেনে রূপান্তর নয়", async () => {
  const h = harness(); const mine = await linkAndClick(h);
  const other = { tenantId: "t1", actorId: "promoter-2", role: "promoter" };
  const theirs = await linkAndClick(h, other, "visitor-2");
  h.addSale("s1");
  // My click token presented against their link code does not match.
  await assert.rejects(h.svc.recordConversion(
    { ...buyer, code: theirs.link.code, clickToken: mine.click.clickToken, saleEventId: "s1" }),
    (e) => e.code === "CLICK_INVALID");
  await assert.rejects(h.svc.recordConversion(
    { ...buyer, code: mine.link.code, clickToken: "forged-token", saleEventId: "s1" }),
    (e) => e.code === "CLICK_INVALID");
  // A buyer session that is not the verified buyer cannot claim the sale.
  await assert.rejects(h.svc.recordConversion(
    { tenantId: "t1", actorId: "buyer-2", role: "buyer", code: mine.link.code, clickToken: mine.click.clickToken, saleEventId: "s1" }),
    (e) => e.code === "FORBIDDEN");
});

test("ছদ্ম হিসাবের ইঙ্গিতে রূপান্তর আটকে থাকে; পরিচালনা শুধু ছাড়তে বা বাতিল করতে পারেন", async () => {
  const h = harness({ identityRisk: async () => ({ sameCluster: true }) });
  const { link, click } = await linkAndClick(h);
  h.addSale("s1");
  const conv = await h.svc.recordConversion({ ...buyer, code: link.code, clickToken: click.clickToken, saleEventId: "s1" });
  assert.equal(conv.state, "held_review");
  h.advance(6_000);
  assert.throws(() => h.svc.finalizeConversion({ ...promoter, conversionId: conv.id }),
    (e) => e.code === "INVALID_STATE");
  assert.equal(h.svc.earnings(promoter).byCurrency.BDT.heldMinor, 10_000);
  assert.equal(h.svc.opsReviewQueue(ops).held.length, 1);
  assert.throws(() => h.svc.opsReviewQueue(promoter), (e) => e.code === "FORBIDDEN");
  assert.throws(() => h.svc.reviewConversion({ ...promoter, conversionId: conv.id, decision: "release", confirm: true }),
    (e) => e.code === "FORBIDDEN");
  const released = h.svc.reviewConversion({ ...ops, conversionId: conv.id, decision: "release", confirm: true });
  assert.equal(released.state, "pending");
  assert.equal(h.svc.finalizeConversion({ ...promoter, conversionId: conv.id }).state, "finalized");
});

test("পরিচালনার বাতিলে আটকে থাকা কমিশন পুরো ফিরে যায়, বাড়ে না", async () => {
  const h = harness({ identityRisk: async () => ({ sameCluster: true }) });
  const { link, click } = await linkAndClick(h);
  h.addSale("s1");
  const conv = await h.svc.recordConversion({ ...buyer, code: link.code, clickToken: click.clickToken, saleEventId: "s1" });
  const rejected = h.svc.reviewConversion({ ...ops, conversionId: conv.id, decision: "reject", confirm: true });
  assert.equal(rejected.state, "rejected"); assert.equal(rejected.netMinor, 0);
  const earn = h.svc.earnings(promoter);
  assert.equal(earn.byCurrency.BDT.pendingMinor, 0);
  assert.equal(earn.payoutEligibleByCurrency.BDT, 0);
});

test("ভুয়া ক্লিকের বন্যা ঊর্ধ্বসীমায় আটকায় ও লিংক চিহ্নিত হয়; ব্যবস্থা ভাঙে না", async () => {
  const h = harness({ limits: { clicksPerLink: 5, clicksPerVisitor: 100 } });
  const link = await h.svc.createLink({ ...promoter, productId: "course-1", ...DISC });
  for (let i = 0; i < 5; i++) h.svc.recordClick({ tenantId: "t1", code: link.code, visitorKey: `bot-${i}` });
  assert.throws(() => h.svc.recordClick({ tenantId: "t1", code: link.code, visitorKey: "bot-9" }),
    (e) => e.code === "RATE_LIMITED");
  assert.equal(h.svc.getLink({ ...promoter, linkId: link.id }).flagged, true);
  assert.equal(h.svc.opsReviewQueue(ops).flaggedLinks.length, 1);
  assert.deepEqual(h.svc.earnings(promoter).byCurrency, {}); // clicks still earn nothing
});

test("বিক্রেতা শুধু নিজের পণ্যের সামগ্রিক চিত্র দেখেন, কারও পরিচয় নয়", async () => {
  const h = harness(); const { link, click } = await linkAndClick(h);
  h.addSale("s1");
  await h.svc.recordConversion({ ...buyer, code: link.code, clickToken: click.clickToken, saleEventId: "s1" });
  const summary = h.svc.sellerSummary({ tenantId: "t1", actorId: "seller-1", role: "seller" });
  assert.equal(summary.byCurrency.BDT.conversions, 1);
  assert.ok(!JSON.stringify(summary).includes("promoter-1"));
  assert.ok(!JSON.stringify(summary).includes("buyer-1"));
  assert.deepEqual(h.svc.sellerSummary({ tenantId: "t1", actorId: "seller-2", role: "seller" }).byCurrency, {});
  assert.throws(() => h.svc.sellerSummary(promoter), (e) => e.code === "FORBIDDEN");
});

test("kill-switch: নতুন লিংক/ক্লিক/রূপান্তর বন্ধ, দেখা ও ফেরতের হিসাব চলে", async () => {
  const h = harness(); const { link, click } = await linkAndClick(h);
  h.addSale("s1");
  const conv = await h.svc.recordConversion({ ...buyer, code: link.code, clickToken: click.clickToken, saleEventId: "s1" });
  h.svc.setEnabled(false);
  await assert.rejects(h.svc.createLink({ ...promoter, productId: "course-1", ...DISC }),
    (e) => e.code === "MODULE_DISABLED");
  assert.throws(() => h.svc.recordClick({ tenantId: "t1", code: link.code, visitorKey: "v9" }),
    (e) => e.code === "MODULE_DISABLED");
  assert.equal(h.svc.earnings(promoter).byCurrency.BDT.pendingMinor, 10_000);
  h.refunds.set("r1", { verified: true, orderId: "order-s1", refundedMinor: 100_000, currency: "BDT" });
  const after = await h.svc.recordRefund({ ...ops, conversionId: conv.id, refundEventId: "r1" });
  assert.equal(after.state, "reversed");
  h.svc.disableLink({ ...promoter, linkId: link.id, confirm: true });
});

test("audit বাংলা+ইংরেজি, তাতে ক্রেতার পরিচয় নেই; route ত্রুটি দুই ভাষায়", async () => {
  const h = harness(); const { link, click } = await linkAndClick(h);
  h.addSale("s1");
  await h.svc.recordConversion({ ...buyer, code: link.code, clickToken: click.clickToken, saleEventId: "s1" });
  const audit = h.svc.listAudit(promoter);
  assert.ok(audit.length >= 2 && audit.every((a) => a.messageBn && a.messageEn));
  const handle = createAffiliateRoutes(h.svc);
  const bad = { method: "POST", path: "/api/me/affiliate-links",
    body: { productId: "course-1", disclosureBn: DISC.disclosureBn } };
  const bn = await handle({ ...bad, context: { ...promoter, locale: "bn" } });
  const en = await handle({ ...bad, context: { ...promoter, locale: "en" } });
  assert.equal(bn.body.error.code, "DISCLOSURE_REQUIRED");
  assert.match(bn.body.error.message, /প্রকাশ/);
  assert.match(en.body.error.message, /disclosure/);
});
