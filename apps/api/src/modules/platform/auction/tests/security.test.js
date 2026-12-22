// ধাপ ৯৫৫ Security যাচাই: হুমকির পথ বন্ধ কিনা, নাম বাংলায়।
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { AuctionService } from "../service.js";
import { createAuctionRoutes } from "../routes.js";

const admin = { tenantId: "shop-1", actorId: "ta-1", role: "tenant_admin" };
const editor = { tenantId: "shop-1", actorId: "ed-1", role: "editor" };
const seller = { tenantId: "shop-1", actorId: "s-1", role: "member" };
const bidder1 = { tenantId: "shop-1", actorId: "b-1", role: "member" };
const bidder2 = { tenantId: "shop-1", actorId: "b-2", role: "member" };
const otherTenant = { tenantId: "shop-2", actorId: "s-9", role: "member" };
const code = (fn, expected) => assert.throws(fn,
  (e) => e.code === expected);
const rejects = async (fn, expected) => assert.rejects(fn,
  (e) => e.code === expected);
const auction = (over = {}) => ({
  slug: "used-phone-1", itemKind: "physical",
  categorySlug: "electronics",
  titleBn: "ব্যবহৃত ফোন নিলাম", titleEn: "Used phone auction",
  descriptionBn: "ভালো অবস্থার ব্যবহৃত ফোন।",
  descriptionEn: "Used phone in good condition.",
  startPriceMinor: 100000, minIncrementMinor: 5000,
  currency: "BDT", condition: "used", deliveryKind: "pickup",
  areaBn: "বরিশাল সদর", areaEn: "Barishal Sadar",
  sellerAttestsAdult: true, sellerAttestsOwnership: true,
  sellerAttestsNotCounterfeitOrStolen: true, ...over });
const bidBody = (amountMinor, key, over = {}) => ({
  amountMinor, idempotencyKey: key,
  bidderAttestsAdult: true, bidderAttestsBinding: true, ...over });
const moderationPort = async ({ auctionSlug, contentDigest }) => ({
  decision: "approved", auctionSlug, contentDigest,
  moderationRef: `mod:${auctionSlug}` });
const escrowPort = async ({ auctionSlug, bidderId, purpose,
  amountMinor, currency }) => purpose === "bid_deposit_hold"
  ? { held: true, auctionSlug, bidderId, amountMinor, currency,
      escrowRef: `esc:${bidderId}` }
  : { released: true, auctionSlug, bidderId, amountMinor, currency,
      escrowRef: `esc:${bidderId}` };
const paymentPort = async ({ auctionSlug, winnerId,
  amountMinor, currency }) => ({
  paid: true, auctionSlug, winnerId, amountMinor, currency,
  paymentRef: `pay:${auctionSlug}` });
const fullPorts = { moderationPort, escrowPort, paymentPort };
async function opened(svc, body = auction()) {
  svc.createAuction(seller, body);
  return svc.submitAuction(seller, body.slug, {});
}

test("কর্মী ভূমিকা denied, staffGrant থাকলেও", async () => {
  const svc = new AuctionService(fullPorts);
  await opened(svc);
  for (const role of ["staff", "super_admin", "qa", "verifier"]) {
    const staff = { tenantId: "shop-1", actorId: "x-1", role,
      staffGrant: true };
    code(() => svc.listAuctions(staff), "FORBIDDEN");
    code(() => svc.getAuction(staff, "used-phone-1"), "FORBIDDEN");
    code(() => svc.createAuction(staff, auction({
      slug: "staff-auction-1" })), "FORBIDDEN");
    await rejects(svc.placeBid(staff, "used-phone-1",
      bidBody(100000, "k-staff")), "FORBIDDEN");
  }
});

test("অন্য ভাড়াটের নিলাম সব পথে NOT_FOUND", async () => {
  const svc = new AuctionService(fullPorts);
  await opened(svc);
  code(() => svc.getAuction(otherTenant, "used-phone-1"),
    "NOT_FOUND");
  code(() => svc.updateAuction(otherTenant, "used-phone-1",
    { startPriceMinor: 1 }), "NOT_FOUND");
  await rejects(svc.placeBid(otherTenant, "used-phone-1",
    bidBody(100000, "k-x")), "NOT_FOUND");
  code(() => svc.listBids(otherTenant, "used-phone-1"),
    "NOT_FOUND");
  code(() => svc.disputeAuction(otherTenant, "used-phone-1",
    { reasonKind: "fake_item", note: "ভুয়া আইটেম মনে হয়।" }),
    "NOT_FOUND");
  assert.equal(svc.listAuctions(otherTenant).total, 0);
  assert.equal(svc.myBids(otherTenant).total, 0);
});

test("অন্যের নিলাম সম্পাদনা/প্রত্যাহার/বন্ধ/পরিশোধ করা যায় না, তথ্য অপরিবর্তিত", async () => {
  const svc = new AuctionService(fullPorts);
  await opened(svc);
  await svc.placeBid(bidder1, "used-phone-1", bidBody(100000, "k-1"));
  code(() => svc.updateAuction(bidder2, "used-phone-1",
    { startPriceMinor: 1 }), "NOT_FOUND");
  await rejects(svc.withdrawAuction(bidder2, "used-phone-1",
    { reason: "আমার নয় তবু সরাই" }), "NOT_FOUND");
  await rejects(svc.closeAuction(bidder2, "used-phone-1", {}),
    "NOT_FOUND");
  await svc.closeAuction(seller, "used-phone-1", {});
  await rejects(svc.payWinner(bidder2, "used-phone-1",
    { idempotencyKey: "pay-x" }), "NOT_FOUND");
  const view = svc.getAuction(seller, "used-phone-1");
  assert.equal(view.startPriceMinor, 100000);
  assert.equal(view.finalAmountMinor, 100000);
  assert.equal(view.paid, false);
});

test("নিষিদ্ধ পণ্য: শ্রেণি, শিরোনাম, কোড-ভাষা ও জুয়া সব আটকায়", () => {
  const svc = new AuctionService();
  code(() => svc.createAuction(seller, auction({
    slug: "bad-cat-1", categorySlug: "weapons" })),
    "PROHIBITED_CATEGORY");
  code(() => svc.createAuction(seller, auction({
    slug: "bad-title-1", titleEn: "Counterfeit goods auction" })),
    "PROHIBITED_CONTENT");
  code(() => svc.createAuction(seller, auction({
    slug: "bad-code-1",
    descriptionEn: "c0unterfeit items, cheap" })),
    "PROHIBITED_CONTENT");
  code(() => svc.createAuction(seller, auction({
    slug: "bad-gamble-1", titleEn: "Betting account auction",
    descriptionEn: "A betting account with balance." })),
    "PROHIBITED_CONTENT");
  code(() => svc.createAuction(seller, auction({
    slug: "bad-contact-1",
    descriptionEn: "Call me at seller@example.com please." })),
    "CONTACT_NOT_ALLOWED");
});

test("নিষিদ্ধ ক্ষেত্র: winnerId, paid, held, সুনাম, যোগাযোগ ও শিশুর তথ্য দেহে নয়", async () => {
  const svc = new AuctionService(fullPorts);
  for (const field of ["winnerId", "paid", "held",
    "reputationScore", "currentHighestMinor", "phone",
    "childName", "status", "tenantId", "role"]) {
    code(() => svc.createAuction(seller, auction({
      slug: `bad-field-${field.length}-${field.charCodeAt(0)}`,
      [field]: "x" })), "FORBIDDEN_FIELD");
  }
  await opened(svc);
  await rejects(svc.placeBid(bidder1, "used-phone-1",
    bidBody(100000, "k-1", { held: true })), "FORBIDDEN_FIELD");
  assert.equal(svc.getAuction(seller, "used-phone-1")
    .activeBidCount, 0);
});

test("শিশু সুরক্ষা: সুরক্ষা-নোট ছাড়া নয়, শ্রেণি বদলে এড়ানো নয়, দরে অভিভাবক-ঘোষণা", async () => {
  const svc = new AuctionService(fullPorts);
  const kids = (over = {}) => auction({
    slug: "kids-bicycle-1", categorySlug: "kids-items",
    titleBn: "শিশুদের সাইকেল নিলাম", titleEn: "Kids bicycle auction",
    descriptionBn: "ভালো অবস্থার শিশুদের সাইকেল।",
    descriptionEn: "Kids bicycle in good condition.", ...over });
  code(() => svc.createAuction(seller, kids()), "CHILD_SAFETY");
  const created = svc.createAuction(seller, kids({
    safeguardingNoteBn: "যোগাযোগ শুধু অভিভাবকের সঙ্গে হবে।",
    safeguardingNoteEn: "Contact is with a guardian only." }));
  assert.equal(created.audienceClass, "child_directed");
  code(() => svc.updateAuction(seller, "kids-bicycle-1",
    { audienceClass: "general" }), "CHILD_SAFETY");
  await svc.submitAuction(seller, "kids-bicycle-1", {});
  await rejects(svc.placeBid(bidder1, "kids-bicycle-1",
    bidBody(100000, "k-kid")), "CHILD_SAFETY");
  const bid = await svc.placeBid(bidder1, "kids-bicycle-1",
    bidBody(100000, "k-kid", { guardianAttested: true }));
  assert.equal(bid.status, "leading");
});

test("দরদাতার পরিচয় ফাঁস নয়: ছদ্ম-চিহ্ন, বিজয়ী বিক্রেতার কাছে বন্ধের পরই", async () => {
  const svc = new AuctionService(fullPorts);
  await opened(svc);
  await svc.placeBid(bidder1, "used-phone-1", bidBody(100000, "k-1"));
  await svc.placeBid(bidder2, "used-phone-1", bidBody(110000, "k-2"));
  for (const viewer of [seller, bidder1, bidder2]) {
    const bids = svc.listBids(viewer, "used-phone-1").bids;
    for (const b of bids)
      if (!b.isMine) assert.equal(b.bidderId, null);
  }
  assert.equal(svc.getAuction(seller, "used-phone-1").winnerId,
    null);
  await svc.closeAuction(seller, "used-phone-1", {});
  assert.equal(svc.getAuction(seller, "used-phone-1").winnerId,
    "b-2");
  const bids = svc.listBids(seller, "used-phone-1").bids;
  assert.equal(bids.find((b) => b.status === "won").bidderId, "b-2");
  assert.equal(bids.find((b) => b.status === "lost").bidderId, null);
  const dispute = svc.disputeAuction(bidder1, "used-phone-1",
    { reasonKind: "other", note: "বন্ধের প্রক্রিয়া নিয়ে প্রশ্ন।" });
  assert.equal(dispute.reporterId, null);
  assert.equal(svc.listDisputes(editor, "used-phone-1")
    .disputes[0].reporterId, "b-1");
});

test("কিল-সুইচ: নতুন কাজ বন্ধ, প্রত্যাহার/বন্ধ/স্থগিত/পর্যালোচনা/জামানত-ছাড় চলে", async () => {
  let enabled = true;
  const svc = new AuctionService({ ...fullPorts,
    killSwitch: { isEnabled: (name) =>
      name === "auction" ? enabled : true } });
  await opened(svc);
  await svc.placeBid(bidder1, "used-phone-1", bidBody(100000, "k-1"));
  const dispute = svc.disputeAuction(bidder2, "used-phone-1",
    { reasonKind: "other", note: "সন্দেহজনক আচরণ দেখা গেছে।" });
  enabled = false;
  code(() => svc.createAuction(seller, auction({
    slug: "frozen-1", titleBn: "জমে যাওয়া নিলাম",
    titleEn: "Frozen auction" })), "MODULE_DISABLED");
  await rejects(svc.placeBid(bidder2, "used-phone-1",
    bidBody(110000, "k-2")), "MODULE_DISABLED");
  code(() => svc.disputeAuction(bidder2, "used-phone-1",
    { reasonKind: "other", note: "আরেকটি অভিযোগ।" }),
    "MODULE_DISABLED");
  // নিরাপত্তার পথ চলে: বিরোধ-পর্যালোচনা, বন্ধ করা।
  const reviewed = await svc.reviewDispute(editor, "used-phone-1",
    dispute.disputeId,
    { decision: "dismiss", reason: "ভিত্তি পাওয়া যায়নি" });
  assert.equal(reviewed.auctionStatus, "open");
  const closed = await svc.closeAuction(seller, "used-phone-1", {});
  assert.equal(closed.status, "closed");
  await rejects(svc.payWinner(bidder1, "used-phone-1",
    { idempotencyKey: "pay-1" }), "MODULE_DISABLED");
  const suspended = svc.suspendAuction(editor, "used-phone-1",
    { reason: "তদন্তের জন্য স্থগিত" });
  assert.equal(suspended.status, "suspended");
});

test("escrow অমিল/অস্বীকারে দর pending; ছাড় ব্যর্থ হলে release_pending, ফেরত নয়, আবার চেষ্টায় ছাড়া", async () => {
  let releaseImpl = async () => ({ released: false });
  const svc = new AuctionService({ moderationPort, paymentPort,
    escrowPort: (p) => p.purpose === "bid_deposit_hold"
      ? escrowPort(p) : releaseImpl(p) });
  await opened(svc);
  await svc.placeBid(bidder1, "used-phone-1", bidBody(100000, "k-1"));
  await svc.placeBid(bidder2, "used-phone-1", bidBody(110000, "k-2"));
  let first = svc.listBids(editor, "used-phone-1").bids[0];
  assert.equal(first.depositStatus, "release_pending");
  assert.equal(first.held, false);
  const retry = await svc.retryDepositRelease(bidder1,
    "used-phone-1", { bidId: first.bidId });
  assert.equal(retry.released, false);
  releaseImpl = escrowPort;
  const done = await svc.retryDepositRelease(bidder1,
    "used-phone-1", { bidId: first.bidId });
  assert.equal(done.released, true);
  assert.equal(done.depositStatus, "released");
  // অমিল পরিমাণের escrow উত্তর held নয়।
  const mismatch = new AuctionService({ moderationPort,
    escrowPort: async () => ({ held: true, amountMinor: 1,
      currency: "BDT", escrowRef: "esc:x" }) });
  await opened(mismatch);
  const bid = await mismatch.placeBid(bidder1, "used-phone-1",
    bidBody(100000, "k-1"));
  assert.equal(bid.status, "pending_escrow");
  assert.equal(bid.held, false);
  assert.equal(bid.currentHighestMinor, null);
});

test("payment অমিলে paid নয়; পোর্ট অসংযুক্ত থাকলে খেলাপি ঘোষণা নয়", async () => {
  const mismatch = new AuctionService({ moderationPort, escrowPort,
    paymentPort: async () => ({ paid: true, amountMinor: 1,
      currency: "BDT", paymentRef: "pay:x" }) });
  await opened(mismatch);
  await mismatch.placeBid(bidder1, "used-phone-1",
    bidBody(100000, "k-1"));
  await mismatch.closeAuction(seller, "used-phone-1", {});
  const r = await mismatch.payWinner(bidder1, "used-phone-1",
    { idempotencyKey: "pay-1" });
  assert.equal(r.settlementStatus, "pending_port_mismatch");
  assert.equal(r.paid, false);
  const unbound = new AuctionService({ moderationPort, escrowPort });
  await opened(unbound);
  await unbound.placeBid(bidder1, "used-phone-1",
    bidBody(100000, "k-1"));
  await unbound.closeAuction(seller, "used-phone-1", {});
  await unbound.payWinner(bidder1, "used-phone-1",
    { idempotencyKey: "pay-1" });
  await rejects(unbound.markWinnerDefault(editor, "used-phone-1",
    { reason: "পরিশোধ আসেনি বলে দাবি" }), "INVALID_STATE");
  assert.equal(unbound.getAuction(seller, "used-phone-1").winnerId,
    "b-1");
});

test("নিজের নিলাম নিজে স্থগিত/বাতিল/পর্যালোচনা নয়", async () => {
  const svc = new AuctionService(fullPorts);
  const modSeller = { tenantId: "shop-1", actorId: "ed-9",
    role: "editor" };
  svc.createAuction(modSeller, auction());
  await svc.submitAuction(modSeller, "used-phone-1", {});
  code(() => svc.suspendAuction(modSeller, "used-phone-1",
    { reason: "নিজেই স্থগিত করি" }), "SELF_REVIEW");
  await rejects(svc.cancelAuction(modSeller, "used-phone-1",
    { reason: "নিজেই বাতিল করি" }), "SELF_REVIEW");
  const dispute = svc.disputeAuction(bidder1, "used-phone-1",
    { reasonKind: "fake_item", note: "আইটেম ভুয়া মনে হচ্ছে।" });
  await rejects(svc.reviewDispute(modSeller, "used-phone-1",
    dispute.disputeId,
    { decision: "dismiss", reason: "নিজেই খারিজ করি" }),
    "SELF_REVIEW");
});

test("দর-খাতা অপরিবর্তনীয়: মোছা/বদলের পদ্ধতি নেই, পরিমাণ বদলায় না", async () => {
  const svc = new AuctionService(fullPorts);
  assert.equal(typeof svc.deleteBid, "undefined");
  assert.equal(typeof svc.updateBid, "undefined");
  assert.equal(typeof svc.deleteAuction, "undefined");
  await opened(svc);
  const bid = await svc.placeBid(bidder1, "used-phone-1",
    bidBody(100000, "k-1"));
  await rejects(svc.placeBid(bidder1, "used-phone-1",
    bidBody(200000, "k-1")), "REVISION_CONFLICT");
  const ledger = svc.listBids(editor, "used-phone-1").bids;
  assert.equal(ledger.length, 1);
  assert.equal(ledger[0].bidId, bid.bidId);
  assert.equal(ledger[0].amountMinor, 100000);
  const sql = readFileSync(new URL(
    "../migrations/0001_auction.sql", import.meta.url), "utf8");
  assert.ok(sql.includes("append-only"));
  assert.ok(sql.includes("ledger core is immutable"));
});

test("অডিট শুধু tenant_admin, auditChain false, অডিটে দরের পরিমাণ নেই", async () => {
  const svc = new AuctionService(fullPorts);
  await opened(svc);
  await svc.placeBid(bidder1, "used-phone-1", bidBody(100000, "k-1"));
  code(() => svc.auditTrail(editor), "FORBIDDEN");
  code(() => svc.stats(bidder1), "FORBIDDEN");
  const trail = svc.auditTrail(admin);
  assert.equal(trail.auditChain, false);
  assert.ok(trail.total >= 3);
  for (const entry of trail.entries) {
    assert.deepEqual(Object.keys(entry).sort(),
      ["action", "actorId", "outcome", "role", "seq",
        "targetId", "tenantId"]);
  }
  assert.ok(!JSON.stringify(trail.entries).includes("100000"));
});

test("পথে দেহ থেকে ভূমিকা/ভাড়াটে বদলানো যায় না, ত্রুটিতে বাংলা+ইংরেজি", async () => {
  const svc = new AuctionService(fullPorts);
  const handle = createAuctionRoutes(svc);
  await opened(svc);
  const spoof = await handle({ method: "POST",
    path: "/api/platform/auction/auctions/used-phone-1/bids",
    actor: bidder1,
    body: bidBody(100000, "k-1", { role: "tenant_admin",
      tenantId: "shop-2" }) });
  assert.equal(spoof.status, 400);
  assert.equal(spoof.body.error.code, "FORBIDDEN_FIELD");
  assert.ok(spoof.body.error.messages.bn.length > 0);
  assert.ok(spoof.body.error.messages.en.length > 0);
  assert.equal(spoof.body.screen.languageToggle.count, 1);
  const staff = await handle({ method: "GET",
    path: "/api/platform/auction/auctions",
    actor: { tenantId: "shop-1", actorId: "x-1", role: "staff",
      staffGrant: true } });
  assert.equal(staff.status, 403);
  assert.equal(staff.body.error.code, "FORBIDDEN");
});
