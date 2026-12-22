// ধাপ ৯৫৬–৯৬০ QA: মূল প্রবাহের পরীক্ষা, নাম বাংলায়।
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { NonprofitDonationService, NONPROFIT_ROLES,
  CAUSE_CATEGORIES, ORG_STATES, CAMPAIGN_STATES, DONATION_STATES,
  REPORT_STATES, VISIBILITY_PREFS } from "../service.js";
import { nonprofitDonationScreen } from "../screen.js";
import { createNonprofitDonationRoutes, NONPROFIT_DONATION_ROUTES }
  from "../routes.js";

const admin = { tenantId: "ngo-1", actorId: "ta-1", role: "tenant_admin" };
const editor = { tenantId: "ngo-1", actorId: "ed-1", role: "editor" };
const owner = { tenantId: "ngo-1", actorId: "o-1", role: "member" };
const donor = { tenantId: "ngo-1", actorId: "d-1", role: "member" };
const donor2 = { tenantId: "ngo-1", actorId: "d-2", role: "member" };
const guest = { tenantId: "ngo-1", actorId: "g-1", role: "member" };
const code = (fn, expected) => assert.throws(fn,
  (e) => e.code === expected);
const orgBody = (over = {}) => ({
  slug: "shikkha-foundation",
  nameBn: "শিক্ষা ফাউন্ডেশন", nameEn: "Shikkha Foundation",
  missionBn: "গ্রামের শিক্ষার্থীদের বই ও শিক্ষা উপকরণ পৌঁছে দেওয়া।",
  missionEn: "Deliver books and learning materials to rural students.",
  registrationLabel: "সমাজসেবা নিবন্ধন (লেবেল)",
  causeCategory: "education",
  attestsNonprofitPurpose: true, attestsNoPersonalBenefit: true,
  attestsRegistrationTruthful: true, ...over });
const campaignBody = (over = {}) => ({
  slug: "books-for-students",
  titleBn: "শিক্ষার্থীদের জন্য বই", titleEn: "Books for students",
  purposeBn: "এক হাজার শিক্ষার্থীর জন্য পাঠ্যবই কেনা হবে।",
  purposeEn: "Textbooks will be bought for one thousand students.",
  goalAmountMinor: 10000000, currency: "BDT", ...over });
const donateBody = (over = {}) => ({
  amountMinor: 500000, currency: "BDT",
  visibilityPref: "anonymous", idempotencyKey: "don-key-1",
  donorAttestsAdult: true, ...over });
const verificationPort = async ({ orgSlug, contentDigest }) => ({
  decision: "verified", orgSlug, contentDigest,
  verificationRef: `ver:${orgSlug}` });
const paymentPort = async ({ donationId, amountMinor, currency }) => ({
  paid: true, donationId, amountMinor, currency,
  paymentRef: `pay:${donationId}` });
async function publishedCampaign(svc) {
  svc.createOrg(owner, orgBody());
  await svc.submitOrgVerification(owner, "shikkha-foundation");
  svc.createCampaign(owner, "shikkha-foundation", campaignBody());
  return svc.publishCampaign(owner, "books-for-students");
}

test("গণনা বাঁধা: ভূমিকা ৩, কারণ ১০, প্রতিষ্ঠান-অবস্থা ৫, উদ্দেশ্য-অবস্থা ৬, অনুদান-অবস্থা ৩, প্রতিবেদন-অবস্থা ৩, নাম-পছন্দ ২, পথ ২৭", () => {
  assert.equal(NONPROFIT_ROLES.length, 3);
  assert.equal(CAUSE_CATEGORIES.length, 10);
  assert.equal(ORG_STATES.length, 5);
  assert.equal(CAMPAIGN_STATES.length, 6);
  assert.equal(DONATION_STATES.length, 3);
  assert.equal(REPORT_STATES.length, 3);
  assert.equal(VISIBILITY_PREFS.length, 2);
  assert.equal(NONPROFIT_DONATION_ROUTES.length, 27);
});

test("পুরো প্রবাহ: যাচাই → উদ্দেশ্য প্রকাশ → অনুদান নিশ্চিত → রসিদ ও খতিয়ানের মোট মেলে", async () => {
  const svc = new NonprofitDonationService(
    { verificationPort, paymentPort });
  const campaign = await publishedCampaign(svc);
  assert.equal(campaign.status, "published");
  assert.equal(campaign.confirmedTotalMinor, 0);
  const donation = await svc.donate(donor, "books-for-students",
    donateBody());
  assert.equal(donation.status, "confirmed");
  assert.equal(donation.paid, true);
  assert.ok(donation.receiptNo);
  // পোর্ট নিশ্চিত করলেও প্রতিষ্ঠানে পৌঁছানো প্রমাণিত নয়।
  assert.equal(donation.fundsDelivered, false);
  assert.equal(donation.settlementStatus, "pending_settlement");
  const view = svc.getCampaign(guest, "books-for-students");
  assert.equal(view.campaign.confirmedTotalMinor, 500000);
  assert.equal(view.campaign.confirmedDonationCount, 1);
  const receipt = svc.getReceipt(donor, donation.donationId);
  assert.equal(receipt.receipt.receiptNo, donation.receiptNo);
});

test("যাচাই পোর্ট অসংযুক্ত: প্রতিষ্ঠান pending, উদ্দেশ্য প্রকাশ ও অনুদান দুটোই বন্ধ, ভুয়া যাচাই নয়", async () => {
  const svc = new NonprofitDonationService({ paymentPort });
  const org = svc.createOrg(owner, orgBody());
  assert.equal(org.status, "pending_verification");
  assert.equal(org.verified, false);
  const submitted = await svc.submitOrgVerification(
    owner, "shikkha-foundation");
  assert.equal(submitted.status, "pending_verification");
  assert.equal(submitted.processingStatus, "pending_port_unbound");
  svc.createCampaign(owner, "shikkha-foundation", campaignBody());
  code(() => svc.publishCampaign(owner, "books-for-students"),
    "ORG_NOT_VERIFIED");
  code(() => svc.getOrg(guest, "shikkha-foundation"), "NOT_FOUND");
  assert.equal(svc.listOrgs(guest).total, 0);
});

test("যাচাই প্রত্যাখ্যান ও digest অমিলে যাচাইকৃত হয় না", async () => {
  const rejecting = new NonprofitDonationService({
    verificationPort: async ({ orgSlug, contentDigest }) => ({
      decision: "rejected", orgSlug, contentDigest }) });
  rejecting.createOrg(owner, orgBody());
  const rejected = await rejecting.submitOrgVerification(
    owner, "shikkha-foundation");
  assert.equal(rejected.status, "rejected");
  const mismatched = new NonprofitDonationService({
    verificationPort: async ({ orgSlug }) => ({
      decision: "verified", orgSlug, contentDigest: "0".repeat(64),
      verificationRef: "ver:x" }) });
  mismatched.createOrg(owner, orgBody());
  const pending = await mismatched.submitOrgVerification(
    owner, "shikkha-foundation");
  assert.equal(pending.status, "pending_verification");
  assert.equal(pending.processingStatus, "pending_port_mismatch");
});

test("payment পোর্ট অসংযুক্ত: অনুদান pending, রসিদ নেই, মোটে যোগ হয় না, পৌঁছেছে দাবি নয়", async () => {
  const svc = new NonprofitDonationService({ verificationPort });
  await publishedCampaign(svc);
  const donation = await svc.donate(donor, "books-for-students",
    donateBody());
  assert.equal(donation.status, "pending_payment");
  assert.equal(donation.processingStatus, "pending_port_unbound");
  assert.equal(donation.paid, false);
  assert.equal(donation.receiptNo, null);
  assert.equal(donation.fundsDelivered, false);
  const view = svc.getCampaign(guest, "books-for-students");
  assert.equal(view.campaign.confirmedTotalMinor, 0);
  assert.equal(view.campaign.confirmedDonationCount, 0);
  assert.equal(view.campaign.pendingTotalMinor, null);
  const ownerView = svc.getCampaign(owner, "books-for-students");
  assert.equal(ownerView.campaign.pendingTotalMinor, 500000);
});

test("payment অমিল বা ব্যর্থতায় paid হয় না", async () => {
  const wrong = new NonprofitDonationService({ verificationPort,
    paymentPort: async ({ donationId, currency }) => ({
      paid: true, donationId, amountMinor: 1, currency,
      paymentRef: "pay:x" }) });
  await publishedCampaign(wrong);
  const d1 = await wrong.donate(donor, "books-for-students",
    donateBody());
  assert.equal(d1.status, "pending_payment");
  assert.equal(d1.processingStatus, "pending_port_mismatch");
  const failing = new NonprofitDonationService({ verificationPort,
    paymentPort: async () => { throw new Error("down"); } });
  await publishedCampaign(failing);
  const d2 = await failing.donate(donor, "books-for-students",
    donateBody());
  assert.equal(d2.status, "pending_payment");
  assert.equal(d2.processingStatus, "pending_port_error");
});

test("দ্বৈত জমা: একই চাবিতে একই রেকর্ড, পোর্ট একবারই ডাকা হয়; ভিন্ন পরিমাণে সংঘর্ষ", async () => {
  let calls = 0;
  const counting = async (payload) => {
    calls++; return paymentPort(payload);
  };
  const svc = new NonprofitDonationService(
    { verificationPort, paymentPort: counting });
  await publishedCampaign(svc);
  const first = await svc.donate(donor, "books-for-students",
    donateBody());
  const again = await svc.donate(donor, "books-for-students",
    donateBody());
  assert.equal(again.donationId, first.donationId);
  assert.equal(again.receiptNo, first.receiptNo);
  assert.equal(calls, 1);
  await assert.rejects(
    svc.donate(donor, "books-for-students",
      donateBody({ amountMinor: 600000 })),
    (e) => e.code === "IDEMPOTENCY_CONFLICT");
  const view = svc.getCampaign(guest, "books-for-students");
  assert.equal(view.campaign.confirmedTotalMinor, 500000);
});

test("রসিদ নম্বর অনন্য: দুই দাতার রসিদ আলাদা", async () => {
  const svc = new NonprofitDonationService(
    { verificationPort, paymentPort });
  await publishedCampaign(svc);
  const a = await svc.donate(donor, "books-for-students",
    donateBody());
  const b = await svc.donate(donor2, "books-for-students",
    donateBody({ idempotencyKey: "don-key-2" }));
  assert.notEqual(a.receiptNo, b.receiptNo);
  assert.equal(svc.getCampaign(guest, "books-for-students")
    .campaign.confirmedTotalMinor, 1000000);
});

test("গোপন দাতা: নাম সংরক্ষণই হয় না, প্রতিষ্ঠান/মডারেটর/অতিথি কোথাও পরিচয় পায় না", async () => {
  const svc = new NonprofitDonationService(
    { verificationPort, paymentPort });
  await publishedCampaign(svc);
  await svc.donate(donor, "books-for-students", donateBody());
  await svc.donate(donor2, "books-for-students", donateBody({
    idempotencyKey: "don-key-2", visibilityPref: "public_name",
    displayName: "রহিম উদ্দিন" }));
  const publicView = svc.getCampaign(guest, "books-for-students");
  assert.equal(publicView.publicDonors.length, 1);
  assert.equal(publicView.publicDonors[0].displayName, "রহিম উদ্দিন");
  const ownerList = svc.listDonations(owner, "books-for-students");
  assert.equal(ownerList.total, 2);
  for (const d of ownerList.donations) {
    assert.equal("donorId" in d, false);
  }
  assert.equal(ownerList.donations[0].displayName, null);
  assert.equal(JSON.stringify(ownerList).includes("d-1"), false);
  const editorList = svc.listDonations(editor, "books-for-students");
  assert.equal(JSON.stringify(editorList).includes("d-1"), false);
  await assert.rejects(
    svc.donate(donor, "books-for-students", donateBody({
      idempotencyKey: "don-key-3", displayName: "গোপন নাম" })),
    (e) => e.code === "VALIDATION");
});

test("লক্ষ্য: বেশি পরিমাণ ও লক্ষ্য পূরণের পর অনুদান বন্ধ", async () => {
  const svc = new NonprofitDonationService(
    { verificationPort, paymentPort });
  await publishedCampaign(svc);
  await assert.rejects(
    svc.donate(donor, "books-for-students",
      donateBody({ amountMinor: 10000001 })),
    (e) => e.code === "AMOUNT_EXCEEDS_GOAL");
  const full = await svc.donate(donor, "books-for-students",
    donateBody({ amountMinor: 10000000 }));
  assert.equal(full.status, "confirmed");
  const view = svc.getCampaign(guest, "books-for-students");
  assert.equal(view.campaign.status, "goal_reached");
  assert.equal(view.campaign.goalReached, true);
  assert.equal(view.campaign.acceptingDonations, false);
  await assert.rejects(
    svc.donate(donor2, "books-for-students",
      donateBody({ idempotencyKey: "don-key-2" })),
    (e) => e.code === "GOAL_REACHED");
});

test("প্রতিবেদন: খতিয়ানের বেশি ব্যবহারের দাবি নয়, প্রতিবেদন ছাড়া নতুন উদ্দেশ্য নয়", async () => {
  const svc = new NonprofitDonationService(
    { verificationPort, paymentPort });
  await publishedCampaign(svc);
  await svc.donate(donor, "books-for-students", donateBody());
  code(() => svc.createReport(owner, "shikkha-foundation", {
    slug: "report-1", titleBn: "ব্যয় প্রতিবেদন",
    titleEn: "Spending report",
    bodyBn: "বই কেনায় অর্থ ব্যয় হয়েছে, হিসাব এখানে দেওয়া হলো।",
    bodyEn: "Funds were spent on books; accounts are given here.",
    campaignSlug: "books-for-students",
    amountUsedMinor: 600000, currency: "BDT" }),
    "REPORT_EXCEEDS_LEDGER");
  svc.closeCampaign(owner, "books-for-students");
  svc.createCampaign(owner, "shikkha-foundation", campaignBody({
    slug: "winter-clothes", titleBn: "শীতের পোশাক",
    titleEn: "Winter clothes" }));
  code(() => svc.publishCampaign(owner, "winter-clothes"),
    "REPORT_REQUIRED");
  svc.createReport(owner, "shikkha-foundation", {
    slug: "report-1", titleBn: "ব্যয় প্রতিবেদন",
    titleEn: "Spending report",
    bodyBn: "বই কেনায় অর্থ ব্যয় হয়েছে, হিসাব এখানে দেওয়া হলো।",
    bodyEn: "Funds were spent on books; accounts are given here.",
    campaignSlug: "books-for-students",
    amountUsedMinor: 500000, currency: "BDT" });
  const published = svc.publishReport(
    owner, "shikkha-foundation", "report-1");
  assert.equal(published.status, "published");
  assert.equal(published.fundUseVerified, false);
  assert.equal(svc.publishCampaign(owner, "winter-clothes").status,
    "published");
  assert.equal(svc.listReports(guest, "shikkha-foundation").total, 1);
});

test("সম্পাদনায় যাচাই ও প্রকাশ দুটোই আবার অপেক্ষায় যায়", async () => {
  const svc = new NonprofitDonationService(
    { verificationPort, paymentPort });
  await publishedCampaign(svc);
  const edited = svc.updateOrg(owner, "shikkha-foundation", {
    missionBn: "গ্রামের শিক্ষার্থীদের বই, খাতা ও শিক্ষা উপকরণ দেওয়া।" });
  assert.equal(edited.status, "pending_verification");
  assert.equal(edited.verified, false);
  code(() => svc.getOrg(guest, "shikkha-foundation"), "NOT_FOUND");
  await svc.submitOrgVerification(owner, "shikkha-foundation");
  const campaign = svc.updateCampaign(owner, "books-for-students", {
    purposeBn: "দুই হাজার শিক্ষার্থীর জন্য পাঠ্যবই কেনা হবে।" });
  assert.equal(campaign.status, "draft");
  code(() => svc.getCampaign(guest, "books-for-students"),
    "NOT_FOUND");
});

test("পরিমাণ ও মুদ্রা: শূন্য, ছোট, ভুল মুদ্রা ও ঘোষণাহীন অনুদান আটকায়", async () => {
  const svc = new NonprofitDonationService(
    { verificationPort, paymentPort });
  await publishedCampaign(svc);
  for (const over of [{ amountMinor: 0 }, { amountMinor: 50 },
    { amountMinor: -100 }, { currency: "USD" },
    { amountMinor: 100.5 }]) {
    await assert.rejects(
      svc.donate(donor, "books-for-students", donateBody(over)),
      (e) => e.code === "AMOUNT_INVALID");
  }
  await assert.rejects(
    svc.donate(donor, "books-for-students",
      donateBody({ donorAttestsAdult: false })),
    (e) => e.code === "ATTESTATION_REQUIRED");
  assert.equal(svc.getCampaign(guest, "books-for-students")
    .campaign.confirmedTotalMinor, 0);
});

test("পর্দা: একটিমাত্র বাংলা|EN, মোবাইল-প্রথম, pending ও settlement-এর সৎ লেবেল", async () => {
  const svc = new NonprofitDonationService({ verificationPort });
  await publishedCampaign(svc);
  await svc.donate(donor, "books-for-students", donateBody());
  const screen = nonprofitDonationScreen(
    svc.screenData(guest, "shikkha-foundation",
      "books-for-students"), "bn");
  assert.equal(screen.languageToggle.count, 1);
  assert.equal(screen.layout, "mobile_first_cards");
  assert.equal(screen.minTouchTargetPx, 44);
  assert.equal(screen.live, false);
  assert.equal(screen.auditChain, false);
  assert.equal(screen.campaign.confirmedTotalMinor, 0);
  assert.ok(screen.campaign.pendingLabel.includes("যোগ হয়নি"));
  assert.ok(screen.settlementLabel.includes("প্রমাণিত নয়"));
  assert.ok(screen.paymentPortLabel.includes("pending"));
  assert.equal(screen.verificationPortLabel, null);
  const en = nonprofitDonationScreen(
    svc.screenData(guest), "en");
  assert.equal(en.headline, "Nonprofit donations");
  assert.equal(en.languageToggle.selected, "en");
});

test("পথ-কারখানা: প্রতিষ্ঠান → যাচাই → উদ্দেশ্য → অনুদান → রসিদ, unwired অবস্থায়", async () => {
  const svc = new NonprofitDonationService(
    { verificationPort, paymentPort });
  const handle = createNonprofitDonationRoutes(svc);
  const base = "/api/platform/nonprofit-donation";
  const created = await handle({ method: "POST",
    path: `${base}/orgs`, actor: owner, body: orgBody() });
  assert.equal(created.status, 201);
  const verified = await handle({ method: "POST",
    path: `${base}/orgs/shikkha-foundation/verify`,
    actor: owner, body: {} });
  assert.equal(verified.body.status, "verified");
  await handle({ method: "POST",
    path: `${base}/orgs/shikkha-foundation/campaigns`,
    actor: owner, body: campaignBody() });
  await handle({ method: "POST",
    path: `${base}/campaigns/books-for-students/publish`,
    actor: owner, body: {} });
  const donated = await handle({ method: "POST",
    path: `${base}/campaigns/books-for-students/donate`,
    actor: donor, body: donateBody() });
  assert.equal(donated.status, 201);
  assert.equal(donated.body.status, "confirmed");
  const receipt = await handle({ method: "GET",
    path: `${base}/donations/${donated.body.donationId}/receipt`,
    actor: donor });
  assert.equal(receipt.status, 200);
  assert.ok(receipt.body.receipt.receiptNo);
});

test("মাইগ্রেশন পাঠে: RLS আছে, তারিখ/সময় ও মোট/ব্যক্তিগত-হিসাবের কলাম নেই, যাচাই/নিশ্চিত CHECK বাঁধা আছে", () => {
  const sql = readFileSync(new URL(
    "../migrations/0001_nonprofit_donation.sql", import.meta.url),
    "utf8");
  assert.ok(sql.includes("ENABLE ROW LEVEL SECURITY"));
  assert.ok(sql.includes("FORCE ROW LEVEL SECURITY"));
  assert.equal(/timestamptz|timestamp|created_at|updated_at/i
    .test(sql), false);
  assert.equal(/total_raised|donor_count|bank_account|bkash/i
    .test(sql), false);
  assert.ok(sql.includes("status <> 'verified'"));
  assert.ok(sql.includes("status <> 'confirmed'"));
  assert.ok(sql.includes("visibility_pref <> 'anonymous'"));
  const down = readFileSync(new URL(
    "../migrations/0001_nonprofit_donation.down.sql", import.meta.url),
    "utf8");
  assert.ok(down.includes("DROP TABLE IF EXISTS platform_nonprofit_orgs"));
});

test("পরিসংখ্যান সৎ: নিশ্চিত মোট খতিয়ান থেকে, পৌঁছানো অর্থ ০, গ্রাহক/আয়/পাইলট ০/০/০", async () => {
  const svc = new NonprofitDonationService(
    { verificationPort, paymentPort });
  await publishedCampaign(svc);
  await svc.donate(donor, "books-for-students", donateBody());
  const stats = svc.stats(admin);
  assert.equal(stats.verifiedOrgs, 1);
  assert.equal(stats.confirmedDonations, 1);
  assert.equal(stats.confirmedDonationMinorByCurrency.BDT, 500000);
  assert.equal(stats.fundsDelivered, 0);
  assert.equal(stats.customers, 0);
  assert.equal(stats.revenue, 0);
  assert.equal(stats.pilot, 0);
  assert.equal(stats.auditChain, false);
});
