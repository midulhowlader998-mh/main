// ধাপ ৯৫১–৯৫৫ QA: মূল প্রবাহের পরীক্ষা, নাম বাংলায়।
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { AuctionService, AUCTION_ROLES, ITEM_KINDS,
  AUCTION_STATES, BID_STATES, CATEGORIES, DISPUTE_REASONS,
  WINDOW_LABELS, DEPOSIT_RATE_PERCENT }
  from "../service.js";
import { auctionScreen } from "../screen.js";
import { createAuctionRoutes, AUCTION_ROUTES }
  from "../routes.js";

const admin = { tenantId: "shop-1", actorId: "ta-1", role: "tenant_admin" };
const editor = { tenantId: "shop-1", actorId: "ed-1", role: "editor" };
const seller = { tenantId: "shop-1", actorId: "s-1", role: "member" };
const bidder1 = { tenantId: "shop-1", actorId: "b-1", role: "member" };
const bidder2 = { tenantId: "shop-1", actorId: "b-2", role: "member" };
const code = (fn, expected) => assert.throws(fn,
  (e) => e.code === expected);
const rejects = async (fn, expected) => assert.rejects(fn,
  (e) => e.code === expected);
const physicalAuction = (over = {}) => ({
  slug: "used-laptop-1", itemKind: "physical",
  categorySlug: "electronics",
  titleBn: "ব্যবহৃত ল্যাপটপ নিলাম", titleEn: "Used laptop auction",
  descriptionBn: "ভালো অবস্থার ব্যবহৃত ল্যাপটপ, ব্যাটারি ঠিক আছে।",
  descriptionEn: "Used laptop in good condition, battery is fine.",
  startPriceMinor: 100000, reservePriceMinor: null,
  minIncrementMinor: 5000, currency: "BDT",
  condition: "used", deliveryKind: "pickup", windowLabel: "days_7",
  areaBn: "বরিশাল সদর", areaEn: "Barishal Sadar",
  sellerAttestsAdult: true, sellerAttestsOwnership: true,
  sellerAttestsNotCounterfeitOrStolen: true, ...over });
const digitalAuction = (over = {}) => physicalAuction({
  slug: "design-template-1", itemKind: "digital",
  categorySlug: "digital-goods",
  titleBn: "ডিজাইন টেমপ্লেট নিলাম", titleEn: "Design template auction",
  descriptionBn: "নিজের বানানো ডিজাইন টেমপ্লেটের প্যাক।",
  descriptionEn: "A pack of self-made design templates.",
  startPriceMinor: 20000, minIncrementMinor: 1000,
  condition: null, deliveryKind: "digital_delivery",
  areaBn: null, areaEn: null, ...over });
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
async function opened(svc, body = physicalAuction()) {
  svc.createAuction(seller, body);
  return svc.submitAuction(seller, body.slug, {});
}

test("গণনা বাঁধা: ভূমিকা ৩, ধরন ২, অবস্থা ৯, দরের অবস্থা ৬, শ্রেণি ১০, বিরোধ ৭, মেয়াদ ৪, পথ ২২, জামানত ১০%", () => {
  assert.equal(AUCTION_ROLES.length, 3);
  assert.equal(ITEM_KINDS.length, 2);
  assert.equal(AUCTION_STATES.length, 9);
  assert.equal(BID_STATES.length, 6);
  assert.equal(CATEGORIES.length, 10);
  assert.equal(DISPUTE_REASONS.length, 7);
  assert.equal(WINDOW_LABELS.length, 4);
  assert.equal(AUCTION_ROUTES.length, 22);
  assert.equal(DEPOSIT_RATE_PERCENT, 10);
});

test("শারীরিক পণ্যের নিলামও চলে: digital-only বাধা নেই, শারীরিক ও ডিজিটাল দুটোই খোলে", async () => {
  const svc = new AuctionService(fullPorts);
  const p = await opened(svc);
  assert.equal(p.status, "open");
  assert.equal(p.itemKind, "physical");
  assert.equal(p.publicVisible, true);
  const d = await opened(svc, digitalAuction());
  assert.equal(d.status, "open");
  assert.equal(d.itemKind, "digital");
  assert.equal(svc.listAuctions(bidder1).total, 2);
  assert.equal(svc.listAuctions(bidder1,
    { itemKind: "physical" }).total, 1);
  assert.equal(svc.listAuctions(bidder1,
    { itemKind: "digital" }).total, 1);
});

test("moderation port অসংযুক্ত হলে pending, খোলা নয়, দরদাতা দেখে না", async () => {
  const svc = new AuctionService({ escrowPort, paymentPort });
  svc.createAuction(seller, physicalAuction());
  const r = await svc.submitAuction(seller, "used-laptop-1", {});
  assert.equal(r.status, "pending_moderation");
  assert.equal(r.processingStatus, "pending_port_unbound");
  assert.equal(r.open, false);
  assert.equal(r.publicVisible, false);
  code(() => svc.getAuction(bidder1, "used-laptop-1"), "NOT_FOUND");
  await rejects(svc.placeBid(bidder1, "used-laptop-1",
    bidBody(100000, "k-1")), "NOT_FOUND");
  assert.equal(svc.listAuctions(bidder1).total, 0);
});

test("moderation প্রত্যাখ্যানে rejected, অমিল উত্তরে pending", async () => {
  const rejecting = new AuctionService({
    moderationPort: async () => ({ decision: "rejected" }) });
  rejecting.createAuction(seller, physicalAuction());
  const r = await rejecting.submitAuction(seller, "used-laptop-1", {});
  assert.equal(r.status, "rejected");
  const mismatch = new AuctionService({
    moderationPort: async () => ({ decision: "approved",
      contentDigest: "0".repeat(64), moderationRef: "mod:x" }) });
  mismatch.createAuction(seller, physicalAuction());
  const m = await mismatch.submitAuction(seller, "used-laptop-1", {});
  assert.equal(m.status, "pending_moderation");
  assert.equal(m.processingStatus, "pending_port_mismatch");
});

test("escrow port অসংযুক্ত হলে দর pending, held নয়, সর্বোচ্চ দরে গোনা হয় না; পরে একই চাবিতে সক্রিয় হয়", async () => {
  let escrowImpl = null;
  const svc = new AuctionService({ moderationPort, paymentPort,
    escrowPort: (p) => escrowImpl
      ? escrowImpl(p) : Promise.resolve({ held: false }) });
  await opened(svc);
  const pending = await svc.placeBid(bidder1, "used-laptop-1",
    bidBody(100000, "k-1"));
  assert.equal(pending.status, "pending_escrow");
  assert.equal(pending.held, false);
  assert.equal(pending.depositStatus, "not_held");
  assert.equal(pending.currentHighestMinor, null);
  assert.equal(svc.getAuction(bidder2, "used-laptop-1")
    .currentHighestMinor, null);
  assert.equal(svc.getAuction(bidder2, "used-laptop-1")
    .activeBidCount, 0);
  assert.equal(svc.listBids(bidder2, "used-laptop-1").total, 0);
  assert.equal(svc.myBids(bidder1).total, 1);
  escrowImpl = escrowPort;
  const active = await svc.placeBid(bidder1, "used-laptop-1",
    bidBody(100000, "k-1"));
  assert.equal(active.status, "leading");
  assert.equal(active.held, true);
  assert.equal(active.depositMinor, 10000);
  assert.equal(active.currentHighestMinor, 100000);
});

test("দরের নিয়ম: কম দর, সমান দর, নিজের নিলাম, নিজের দর ছাড়ানো ও অস্বাভাবিক বড় দর আটকায়", async () => {
  const svc = new AuctionService(fullPorts);
  await opened(svc);
  await rejects(svc.placeBid(bidder1, "used-laptop-1",
    bidBody(90000, "k-low")), "BID_TOO_LOW");
  await rejects(svc.placeBid(seller, "used-laptop-1",
    bidBody(100000, "k-self")), "SELF_BID");
  await svc.placeBid(bidder1, "used-laptop-1", bidBody(100000, "k-1"));
  // সমান দর: আগের দরই এগিয়ে থাকে।
  await rejects(svc.placeBid(bidder2, "used-laptop-1",
    bidBody(100000, "k-eq")), "BID_TOO_LOW");
  await rejects(svc.placeBid(bidder2, "used-laptop-1",
    bidBody(104999, "k-inc")), "BID_TOO_LOW");
  await rejects(svc.placeBid(bidder1, "used-laptop-1",
    bidBody(110000, "k-own")), "SELF_BID");
  await rejects(svc.placeBid(bidder2, "used-laptop-1",
    bidBody(5000000, "k-big")), "BID_CONFIRM_REQUIRED");
  const big = await svc.placeBid(bidder2, "used-laptop-1",
    bidBody(5000000, "k-big", { confirmHighBid: true }));
  assert.equal(big.status, "leading");
  assert.equal(svc.getAuction(seller, "used-laptop-1")
    .currentHighestMinor, 5000000);
});

test("ছাড়িয়ে গেলে আগের দরদাতার জামানত ছাড়া হয়, পরিচয় ছদ্ম-চিহ্নে ঢাকা", async () => {
  const svc = new AuctionService(fullPorts);
  await opened(svc);
  await svc.placeBid(bidder1, "used-laptop-1", bidBody(100000, "k-1"));
  await svc.placeBid(bidder2, "used-laptop-1", bidBody(110000, "k-2"));
  const ledger = svc.listBids(seller, "used-laptop-1");
  assert.equal(ledger.total, 2);
  assert.equal(ledger.activeBidCount, 2);
  assert.equal(ledger.currentHighestMinor, 110000);
  const [first, second] = ledger.bids;
  assert.equal(first.status, "outbid");
  assert.equal(first.depositStatus, "released");
  assert.equal(first.held, false);
  assert.equal(second.status, "leading");
  assert.equal(second.depositStatus, "held");
  assert.equal(first.bidderId, null);
  assert.equal(second.bidderId, null);
  assert.ok(first.bidderAlias.startsWith("bidder-"));
  assert.notEqual(first.bidderAlias, second.bidderAlias);
  // নিজের দর নিজে চেনে।
  assert.equal(svc.myBids(bidder1).bids[0].bidderId, "b-1");
});

test("বন্ধে বিজয়ী খাতা থেকে, বিজয়ী ছাড়া জামানত ছাড়া, পরিশোধ pending ও paid নয়", async () => {
  const svc = new AuctionService({ moderationPort, escrowPort });
  await opened(svc);
  await svc.placeBid(bidder1, "used-laptop-1", bidBody(100000, "k-1"));
  await svc.placeBid(bidder2, "used-laptop-1", bidBody(110000, "k-2"));
  await svc.placeBid(bidder1, "used-laptop-1", bidBody(120000, "k-3"));
  const closed = await svc.closeAuction(seller, "used-laptop-1", {});
  assert.equal(closed.status, "closed");
  assert.equal(closed.winnerId, "b-1");
  assert.equal(closed.finalAmountMinor, 120000);
  assert.equal(closed.settlementStatus, "pending_payment");
  assert.equal(closed.paid, false);
  const bids = svc.listBids(editor, "used-laptop-1").bids;
  assert.equal(bids.filter((b) => b.status === "won").length, 1);
  assert.equal(bids.filter((b) => b.status === "lost").length, 2);
  assert.equal(bids.find((b) => b.status === "won").depositStatus,
    "held");
  assert.ok(bids.filter((b) => b.status === "lost")
    .every((b) => b.depositStatus === "released"));
  await rejects(svc.placeBid(bidder2, "used-laptop-1",
    bidBody(130000, "k-late")), "AUCTION_NOT_OPEN");
  const again = await svc.closeAuction(seller, "used-laptop-1", {});
  assert.equal(again.alreadyClosed, true);
  assert.equal(again.finalAmountMinor, 120000);
});

test("reserve না মিললে ও দর না থাকলে বিজয়ীহীন বন্ধ, জামানত ছাড়া", async () => {
  const svc = new AuctionService(fullPorts);
  await opened(svc, physicalAuction({ reservePriceMinor: 150000 }));
  await svc.placeBid(bidder1, "used-laptop-1", bidBody(100000, "k-1"));
  const view = svc.getAuction(bidder2, "used-laptop-1");
  assert.equal(view.reservePriceMinor, null);
  assert.equal(view.hasReserve, true);
  assert.equal(view.reserveMet, false);
  assert.equal(svc.getAuction(seller, "used-laptop-1")
    .reservePriceMinor, 150000);
  const closed = await svc.closeAuction(seller, "used-laptop-1", {});
  assert.equal(closed.winnerId, null);
  assert.equal(closed.settlementStatus, "reserve_not_met");
  assert.equal(svc.listBids(editor, "used-laptop-1").bids[0]
    .depositStatus, "released");
  await opened(svc, digitalAuction());
  const empty = await svc.closeAuction(seller,
    "design-template-1", {});
  assert.equal(empty.settlementStatus, "no_bids");
  assert.equal(empty.winnerId, null);
});

test("payment port অসংযুক্ত হলে পরিশোধ pending; নিশ্চিত হলে settled, জামানত ছাড়া, প্রাপ্তি-ঘোষণা যাচাই নয়", async () => {
  let paymentImpl = null;
  let payCalls = 0;
  const svc = new AuctionService({ moderationPort, escrowPort,
    paymentPort: (p) => { payCalls++;
      return paymentImpl ? paymentImpl(p)
        : Promise.resolve({ paid: false }); } });
  await opened(svc);
  await svc.placeBid(bidder1, "used-laptop-1", bidBody(100000, "k-1"));
  await svc.closeAuction(seller, "used-laptop-1", {});
  const pending = await svc.payWinner(bidder1, "used-laptop-1",
    { idempotencyKey: "pay-1" });
  assert.equal(pending.status, "closed");
  assert.equal(pending.settlementStatus, "pending_port_declined");
  assert.equal(pending.paid, false);
  paymentImpl = paymentPort;
  const settled = await svc.payWinner(bidder1, "used-laptop-1",
    { idempotencyKey: "pay-1" });
  assert.equal(settled.status, "settled");
  assert.equal(settled.paid, true);
  assert.equal(settled.transferStatus, "pending_handover");
  assert.equal(settled.handoverVerified, false);
  assert.equal(svc.listBids(editor, "used-laptop-1").bids[0]
    .depositStatus, "released");
  const callsBefore = payCalls;
  const again = await svc.payWinner(bidder1, "used-laptop-1",
    { idempotencyKey: "pay-1" });
  assert.equal(again.alreadyPaid, true);
  assert.equal(payCalls, callsBefore);
  const handover = svc.confirmHandover(bidder1, "used-laptop-1",
    { receiptAttested: true });
  assert.equal(handover.transferStatus, "winner_confirmed_receipt");
  assert.equal(handover.handoverVerified, false);
});

test("payment port একেবারে অসংযুক্ত হলেও paid নয়", async () => {
  const svc = new AuctionService({ moderationPort, escrowPort });
  await opened(svc);
  await svc.placeBid(bidder1, "used-laptop-1", bidBody(100000, "k-1"));
  await svc.closeAuction(seller, "used-laptop-1", {});
  const r = await svc.payWinner(bidder1, "used-laptop-1",
    { idempotencyKey: "pay-1" });
  assert.equal(r.settlementStatus, "pending_port_unbound");
  assert.equal(r.paid, false);
  assert.equal(r.status, "closed");
});

test("বিজয়ী খেলাপি হলে পরের সর্বোচ্চ স্বতন্ত্র দরদাতা, তার দামেই", async () => {
  let payImpl = async () => ({ paid: false });
  const svc = new AuctionService({ moderationPort, escrowPort,
    paymentPort: (p) => payImpl(p) });
  await opened(svc);
  await svc.placeBid(bidder1, "used-laptop-1", bidBody(100000, "k-1"));
  await svc.placeBid(bidder2, "used-laptop-1", bidBody(110000, "k-2"));
  await svc.placeBid(bidder1, "used-laptop-1", bidBody(120000, "k-3"));
  await svc.closeAuction(seller, "used-laptop-1", {});
  await svc.payWinner(bidder1, "used-laptop-1",
    { idempotencyKey: "pay-1" });
  const next = await svc.markWinnerDefault(editor, "used-laptop-1",
    { reason: "বিজয়ীর পরিশোধ পোর্ট অস্বীকার করেছে" });
  assert.equal(next.winnerId, "b-2"); // মডারেটর বিজয়ী দেখে
  assert.equal(next.finalAmountMinor, 110000);
  assert.equal(svc.getAuction(bidder2, "used-laptop-1").winnerId,
    "b-2");
  const bids = svc.listBids(editor, "used-laptop-1").bids;
  const nextBid = bids.find((b) => b.bidderId === "b-2");
  assert.equal(nextBid.status, "won");
  assert.equal(nextBid.depositStatus, "held");
  payImpl = paymentPort;
  const settled = await svc.payWinner(bidder2, "used-laptop-1",
    { idempotencyKey: "pay-2" });
  assert.equal(settled.status, "settled");
  assert.equal(settled.finalAmountMinor, 110000);
});

test("সক্রিয় দর থাকলে বিক্রেতা মাঝপথে তুলতে বা শর্ত বদলাতে পারে না", async () => {
  const svc = new AuctionService(fullPorts);
  await opened(svc);
  code(() => svc.updateAuction(seller, "used-laptop-1",
    { startPriceMinor: 1 }), "INVALID_STATE");
  await svc.placeBid(bidder1, "used-laptop-1", bidBody(100000, "k-1"));
  await rejects(svc.withdrawAuction(seller, "used-laptop-1",
    { reason: "মন বদলেছে তাই তুলি" }), "INVALID_STATE");
  assert.equal(svc.getAuction(bidder1, "used-laptop-1").status,
    "open");
  await opened(svc, digitalAuction());
  const withdrawn = await svc.withdrawAuction(seller,
    "design-template-1", { reason: "আইটেম আর নেই" });
  assert.equal(withdrawn.status, "withdrawn");
});

test("একই নিলাম বারবার ও বিভ্রান্তিকর দর আটকায়", async () => {
  const svc = new AuctionService(fullPorts);
  svc.createAuction(seller, physicalAuction());
  const again = svc.createAuction(seller, physicalAuction());
  assert.equal(again.alreadyExists, true);
  code(() => svc.createAuction(seller, physicalAuction({
    slug: "used-laptop-2" })), "DUPLICATE_AUCTION");
  code(() => svc.createAuction(bidder1, physicalAuction({
    titleBn: "অন্য ল্যাপটপ নিলাম", titleEn: "Another laptop" })),
    "SLUG_EXISTS");
  code(() => svc.createAuction(seller, physicalAuction({
    slug: "bad-reserve-1", titleBn: "অন্য জিনিস নিলাম",
    titleEn: "Other item auction", reservePriceMinor: 50000 })),
    "PRICE_MISLEADING");
  code(() => svc.createAuction(seller, physicalAuction({
    slug: "bad-start-1", titleBn: "আরেক জিনিস নিলাম",
    titleEn: "Yet another auction", startPriceMinor: 0 })),
    "PRICE_MISLEADING");
});

test("বিরোধ uphold হলে বাতিল ও জামানত ছাড়া; dismiss হলে অবস্থা অপরিবর্তিত", async () => {
  const svc = new AuctionService(fullPorts);
  await opened(svc);
  await svc.placeBid(bidder1, "used-laptop-1", bidBody(100000, "k-1"));
  const dispute = svc.disputeAuction(bidder2, "used-laptop-1",
    { reasonKind: "shill_bidding",
      note: "সঙ্গী দরদাতা দিয়ে দাম বাড়ানো হচ্ছে বলে সন্দেহ।" });
  assert.equal(dispute.reporterId, null);
  const reviewed = await svc.reviewDispute(editor, "used-laptop-1",
    dispute.disputeId,
    { decision: "uphold", reason: "খাতায় কারসাজি মিলেছে" });
  assert.equal(reviewed.auctionStatus, "cancelled");
  const bid = svc.listBids(editor, "used-laptop-1").bids[0];
  assert.equal(bid.status, "void");
  assert.equal(bid.depositStatus, "released");
  await opened(svc, digitalAuction());
  const d2 = svc.disputeAuction(bidder1, "design-template-1",
    { reasonKind: "other", note: "বিবরণ অস্পষ্ট মনে হচ্ছে।" });
  const dismissed = await svc.reviewDispute(editor,
    "design-template-1", d2.disputeId,
    { decision: "dismiss", reason: "অভিযোগের ভিত্তি নেই" });
  assert.equal(dismissed.auctionStatus, "open");
});

test("পর্দা: একটিমাত্র বাংলা|EN, মোবাইল-প্রথম, pending-এর সৎ লেবেল, আমার দর", async () => {
  const svc = new AuctionService({ moderationPort });
  await opened(svc);
  await svc.placeBid(bidder1, "used-laptop-1", bidBody(100000, "k-1"));
  const data = await svc.screenData(bidder1, "used-laptop-1");
  const bn = auctionScreen(data, "bn");
  assert.equal(bn.languageToggle.count, 1);
  assert.equal(bn.layout, "mobile_first_cards");
  assert.equal(bn.minTouchTargetPx, 44);
  assert.equal(bn.live, false);
  assert.equal(bn.auctionCards[0].kindLabel, "শারীরিক পণ্য");
  assert.equal(bn.auctionCards[0].currentHighestMinor, null);
  assert.ok(bn.escrowPortLabel.includes("pending"));
  assert.ok(bn.paymentPortLabel.includes("pending"));
  assert.equal(bn.myBidCards.length, 1);
  assert.equal(bn.myBidCards[0].held, false);
  assert.ok(bn.myBidCards[0].depositLabel.includes("pending"));
  const en = auctionScreen(data, "en");
  assert.equal(en.headline, "Auctions");
  assert.equal(en.languageToggle.selected, "en");
});

test("পথ-কারখানা: তৈরি থেকে পরিশোধ পর্যন্ত unwired অবস্থায়", async () => {
  const svc = new AuctionService(fullPorts);
  const handle = createAuctionRoutes(svc);
  const created = await handle({ method: "POST",
    path: "/api/platform/auction/auctions", actor: seller,
    body: physicalAuction() });
  assert.equal(created.status, 201);
  const submitted = await handle({ method: "POST",
    path: "/api/platform/auction/auctions/used-laptop-1/submit",
    actor: seller, body: {} });
  assert.equal(submitted.body.status, "open");
  const bid = await handle({ method: "POST",
    path: "/api/platform/auction/auctions/used-laptop-1/bids",
    actor: bidder1, body: bidBody(100000, "k-1") });
  assert.equal(bid.status, 201);
  assert.equal(bid.body.held, true);
  const closed = await handle({ method: "POST",
    path: "/api/platform/auction/auctions/used-laptop-1/close",
    actor: seller, body: {} });
  assert.equal(closed.body.winnerId, "b-1");
  const paid = await handle({ method: "POST",
    path: "/api/platform/auction/auctions/used-laptop-1/pay",
    actor: bidder1, body: { idempotencyKey: "pay-1" } });
  assert.equal(paid.body.status, "settled");
  assert.equal(paid.body.paid, true);
  const screen = await handle({ method: "GET",
    path: "/api/platform/auction/screen", actor: bidder1,
    query: { slug: "used-laptop-1" } });
  assert.equal(screen.body.screen.languageToggle.count, 1);
});

test("মাইগ্রেশন পাঠে: RLS, খাতা-trigger, পোর্ট-CHECK আছে; digital-only ও তারিখ/সময়ের কলাম নেই", () => {
  const sql = readFileSync(new URL(
    "../migrations/0001_auction.sql", import.meta.url), "utf8");
  assert.ok(sql.includes("ENABLE ROW LEVEL SECURITY"));
  assert.ok(sql.includes("FORCE ROW LEVEL SECURITY"));
  assert.ok(sql.includes("platform_auction_bids_immutable"));
  assert.ok(sql.includes("moderation_ref IS NOT NULL"));
  assert.ok(sql.includes("escrow_ref IS NOT NULL"));
  assert.ok(sql.includes("payment_ref IS NOT NULL"));
  assert.ok(!sql.includes("is_digital_only"));
  assert.ok(!/timestamptz|timestamp|created_at|closed_at|placed_at/
    .test(sql));
  const down = readFileSync(new URL(
    "../migrations/0001_auction.down.sql", import.meta.url), "utf8");
  assert.ok(down.includes("DROP TABLE IF EXISTS "
    + "platform_auction_bids"));
});

test("পরিসংখ্যানে গ্রাহক/আয়/পাইলট ০/০/০, paid শুধু পোর্ট-নিশ্চিত", async () => {
  const svc = new AuctionService(fullPorts);
  await opened(svc);
  await svc.placeBid(bidder1, "used-laptop-1", bidBody(100000, "k-1"));
  await svc.closeAuction(seller, "used-laptop-1", {});
  let stats = svc.stats(admin);
  assert.equal(stats.paidSettlements, 0);
  assert.equal(stats.pendingSettlements, 1);
  assert.equal(stats.depositsHeld, 1);
  await svc.payWinner(bidder1, "used-laptop-1",
    { idempotencyKey: "pay-1" });
  stats = svc.stats(admin);
  assert.equal(stats.paidSettlements, 1);
  assert.equal(stats.customers, 0);
  assert.equal(stats.revenue, 0);
  assert.equal(stats.pilot, 0);
  assert.equal(stats.auditChain, false);
});
