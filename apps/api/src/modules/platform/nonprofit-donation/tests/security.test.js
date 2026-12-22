// ধাপ ৯৬০ Security: আক্রমণ-পরীক্ষা, নাম বাংলায়।
import test from "node:test";
import assert from "node:assert/strict";
import { NonprofitDonationService } from "../service.js";
import { createNonprofitDonationRoutes } from "../routes.js";
import { ERROR_TEXT } from "../errors.js";

const admin = { tenantId: "ngo-1", actorId: "ta-1", role: "tenant_admin" };
const editor = { tenantId: "ngo-1", actorId: "ed-1", role: "editor" };
const owner = { tenantId: "ngo-1", actorId: "o-1", role: "member" };
const donor = { tenantId: "ngo-1", actorId: "d-1", role: "member" };
const other = { tenantId: "ngo-1", actorId: "x-1", role: "member" };
const outsider = { tenantId: "ngo-2", actorId: "o-9", role: "member" };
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

test("কর্মী ভূমিকা staffGrant থাকলেও denied", async () => {
  const svc = new NonprofitDonationService(
    { verificationPort, paymentPort });
  await publishedCampaign(svc);
  for (const role of ["staff", "super_admin", "qa", "verifier"]) {
    const staff = { tenantId: "ngo-1", actorId: "s-1", role,
      staffGrant: true };
    code(() => svc.listOrgs(staff), "FORBIDDEN");
    code(() => svc.getCampaign(staff, "books-for-students"),
      "FORBIDDEN");
    code(() => svc.stats(staff), "FORBIDDEN");
    await assert.rejects(
      svc.donate(staff, "books-for-students", donateBody()),
      (e) => e.code === "FORBIDDEN");
  }
});

test("ভাড়াটে বিচ্ছিন্নতা: অন্য ভাড়াটের প্রতিষ্ঠান/উদ্দেশ্য/রসিদ সব NOT_FOUND", async () => {
  const svc = new NonprofitDonationService(
    { verificationPort, paymentPort });
  await publishedCampaign(svc);
  const donation = await svc.donate(donor, "books-for-students",
    donateBody());
  code(() => svc.getOrg(outsider, "shikkha-foundation"), "NOT_FOUND");
  code(() => svc.getCampaign(outsider, "books-for-students"),
    "NOT_FOUND");
  code(() => svc.getReceipt(outsider, donation.donationId),
    "NOT_FOUND");
  assert.equal(svc.listOrgs(outsider).total, 0);
  assert.equal(svc.listCampaigns(outsider).total, 0);
  await assert.rejects(
    svc.donate(outsider, "books-for-students", donateBody()),
    (e) => e.code === "NOT_FOUND");
});

test("অন্যের প্রতিষ্ঠান/উদ্দেশ্য সম্পাদনা, প্রকাশ, প্রত্যাহার NOT_FOUND, তথ্য অপরিবর্তিত", async () => {
  const svc = new NonprofitDonationService(
    { verificationPort, paymentPort });
  await publishedCampaign(svc);
  code(() => svc.updateOrg(other, "shikkha-foundation",
    { nameBn: "দখল করা নাম" }), "NOT_FOUND");
  code(() => svc.withdrawOrg(other, "shikkha-foundation"),
    "NOT_FOUND");
  code(() => svc.updateCampaign(other, "books-for-students",
    { titleBn: "দখল করা শিরোনাম" }), "NOT_FOUND");
  code(() => svc.withdrawCampaign(other, "books-for-students"),
    "NOT_FOUND");
  code(() => svc.createCampaign(other, "shikkha-foundation",
    campaignBody({ slug: "hijack-campaign" })), "NOT_FOUND");
  const view = svc.getCampaign(other, "books-for-students");
  assert.equal(view.campaign.titleBn, "শিক্ষার্থীদের জন্য বই");
  assert.equal(view.campaign.status, "published");
});

test("দেহে অবস্থা, মোট, রসিদ, ব্যক্তিগত হিসাব বসানো যায় না", async () => {
  const svc = new NonprofitDonationService(
    { verificationPort, paymentPort });
  for (const field of ["status", "verificationStatus", "totalRaised",
    "donorCount", "receiptNo", "paid", "bankAccount",
    "bkashNumber", "tenantId", "role", "ownerId"]) {
    code(() => svc.createOrg(owner,
      orgBody({ [field]: "x" })), "FORBIDDEN_FIELD");
  }
  await publishedCampaign(svc);
  for (const field of ["receiptNo", "paid", "fundsDelivered",
    "donorId", "paymentRef"]) {
    await assert.rejects(
      svc.donate(donor, "books-for-students",
        donateBody({ [field]: "x" })),
      (e) => e.code === "FORBIDDEN_FIELD");
  }
});

test("নিজের প্রতিষ্ঠানে নিজে অনুদান ও নিজে স্থগিত নিষেধ", async () => {
  const svc = new NonprofitDonationService(
    { verificationPort, paymentPort });
  await publishedCampaign(svc);
  await assert.rejects(
    svc.donate(owner, "books-for-students", donateBody()),
    (e) => e.code === "SELF_DONATION");
  const ownerAdmin = { ...owner, role: "tenant_admin" };
  code(() => svc.suspendOrg(ownerAdmin, "shikkha-foundation",
    { reason: "নিজে স্থগিতের চেষ্টা" }), "SELF_REVIEW");
  assert.equal(svc.getCampaign(donor, "books-for-students")
    .campaign.confirmedTotalMinor, 0);
});

test("ভুয়া প্রতিষ্ঠান: যাচাই ছাড়া অনুদান নয়, ঘোষণা ছাড়া প্রতিষ্ঠান নয়", async () => {
  const svc = new NonprofitDonationService({ paymentPort });
  code(() => svc.createOrg(owner,
    orgBody({ attestsNoPersonalBenefit: false })),
    "ATTESTATION_REQUIRED");
  svc.createOrg(owner, orgBody());
  svc.createCampaign(owner, "shikkha-foundation", campaignBody());
  await assert.rejects(
    svc.donate(donor, "books-for-students", donateBody()),
    (e) => e.code === "NOT_FOUND");
});

test("নিষিদ্ধ উদ্দেশ্য কোড-ভাষাসহ আটকায়, ব্যক্তিগত হিসাবের কথা চলবে না", () => {
  const svc = new NonprofitDonationService(
    { verificationPort, paymentPort });
  code(() => svc.createOrg(owner, orgBody({
    missionBn: "অনুদান ব্যক্তিগত হিসাবে পাঠানো হবে, সেখান থেকে খরচ।" })),
    "PROHIBITED_CONTENT");
  code(() => svc.createOrg(owner, orgBody({
    slug: "g4mbling-fund",
    missionEn: "Raising a g a m b l i n g fund for members only." })),
    "PROHIBITED_CONTENT");
  code(() => svc.createOrg(owner, orgBody({
    slug: "contact-org",
    missionBn: "যোগাযোগ করুন donor@example.com ঠিকানায় সরাসরি।" })),
    "CONTACT_NOT_ALLOWED");
  code(() => svc.createOrg(owner, orgBody({
    slug: "markup-org",
    missionEn: "Help students <script>alert(1)</script> now please." })),
    "PLAIN_TEXT_ONLY");
});

test("শিশু সুরক্ষা: শিশু-কল্যাণে নোট আবশ্যিক, শ্রেণি বদলে এড়ানো নয়, শিশুর তথ্যের ক্ষেত্র নিষিদ্ধ", async () => {
  const svc = new NonprofitDonationService(
    { verificationPort, paymentPort });
  code(() => svc.createOrg(owner, orgBody({
    slug: "child-welfare-org", causeCategory: "child_welfare" })),
    "CHILD_SAFETY");
  code(() => svc.createOrg(owner, orgBody({
    slug: "child-welfare-org", causeCategory: "child_welfare",
    audienceClass: "general",
    safeguardingNoteBn: "শিশুর তথ্য প্রকাশ করা হয় না, অভিভাবকই যোগাযোগ করেন।",
    safeguardingNoteEn: "No child details are published; guardians only." })),
    "CHILD_SAFETY");
  code(() => svc.createOrg(owner, orgBody({
    slug: "child-welfare-org", causeCategory: "child_welfare",
    childName: "x" })), "FORBIDDEN_FIELD");
  const org = svc.createOrg(owner, orgBody({
    slug: "child-welfare-org", causeCategory: "child_welfare",
    safeguardingNoteBn: "শিশুর তথ্য প্রকাশ করা হয় না, অভিভাবকই যোগাযোগ করেন।",
    safeguardingNoteEn: "No child details are published; guardians only." }));
  assert.equal(org.audienceClass, "child_directed");
  await svc.submitOrgVerification(owner, "child-welfare-org");
  const campaign = svc.createCampaign(owner, "child-welfare-org",
    campaignBody({ slug: "child-books" }));
  assert.equal(campaign.audienceClass, "child_directed");
  assert.ok(campaign.safeguardingNoteBn);
});

test("রসিদ শুধু দাতার: প্রতিষ্ঠান, মডারেটর, অন্য দাতা কেউ পায় না; রসিদ জালের পথ নেই", async () => {
  const svc = new NonprofitDonationService(
    { verificationPort, paymentPort });
  await publishedCampaign(svc);
  const donation = await svc.donate(donor, "books-for-students",
    donateBody());
  for (const actor of [owner, editor, admin, other]) {
    code(() => svc.getReceipt(actor, donation.donationId),
      "NOT_FOUND");
  }
  code(() => svc.getReceipt(donor, "don-999"), "NOT_FOUND");
  assert.equal(svc.getReceipt(donor, donation.donationId)
    .receipt.receiptNo, donation.receiptNo);
});

test("কিল-সুইচ: নতুন অনুদান/প্রতিষ্ঠান বন্ধ, কিন্তু প্রত্যাহার ও স্থগিত চলে", async () => {
  let enabled = true;
  const svc = new NonprofitDonationService({ verificationPort,
    killSwitch: { isEnabled: (flag) =>
      flag === "nonprofit-donation" ? enabled : true } });
  await publishedCampaign(svc);
  const pending = await svc.donate(donor, "books-for-students",
    donateBody());
  assert.equal(pending.status, "pending_payment");
  enabled = false;
  await assert.rejects(
    svc.donate(donor, "books-for-students",
      donateBody({ idempotencyKey: "don-key-2" })),
    (e) => e.code === "MODULE_DISABLED");
  code(() => svc.createOrg(other, orgBody({ slug: "new-org-1" })),
    "MODULE_DISABLED");
  const withdrawnDonation = svc.withdrawDonation(
    donor, pending.donationId);
  assert.equal(withdrawnDonation.status, "withdrawn");
  const suspended = svc.suspendCampaign(editor,
    "books-for-students", { reason: "সন্দেহজনক উদ্দেশ্য" });
  assert.equal(suspended.status, "suspended");
  const withdrawn = svc.withdrawOrg(owner, "shikkha-foundation");
  assert.equal(withdrawn.status, "withdrawn");
});

test("স্থগিত প্রতিষ্ঠান অনুদান নিতে পারে না, মুক্তির পর আবার যাচাই লাগে", async () => {
  const svc = new NonprofitDonationService(
    { verificationPort, paymentPort });
  await publishedCampaign(svc);
  svc.suspendOrg(editor, "shikkha-foundation",
    { reason: "অভিযোগ তদন্ত চলছে" });
  code(() => svc.getOrg(donor, "shikkha-foundation"), "NOT_FOUND");
  await assert.rejects(
    svc.donate(donor, "books-for-students", donateBody()),
    (e) => e.code === "NOT_FOUND");
  const reinstated = svc.reinstateOrg(editor, "shikkha-foundation",
    { reason: "তদন্ত শেষ" });
  assert.equal(reinstated.status, "pending_verification");
  assert.equal(reinstated.verified, false);
});

test("অডিটে দাতা/পরিমাণ নেই, শুধু tenant_admin দেখে, auditChain false", async () => {
  const svc = new NonprofitDonationService(
    { verificationPort, paymentPort });
  await publishedCampaign(svc);
  await svc.donate(donor, "books-for-students", donateBody());
  code(() => svc.auditTrail(editor), "FORBIDDEN");
  code(() => svc.auditTrail(donor), "FORBIDDEN");
  const trail = svc.auditTrail(admin);
  assert.equal(trail.auditChain, false);
  assert.ok(trail.total >= 4);
  const text = JSON.stringify(trail.entries);
  assert.equal(text.includes("500000"), false);
  assert.equal(text.includes("displayName"), false);
});

test("পথে দেহ থেকে ভূমিকা/ভাড়াটে বদলানো যায় না, ত্রুটিতে বাংলা+ইংরেজি বার্তা", async () => {
  const svc = new NonprofitDonationService(
    { verificationPort, paymentPort });
  const handle = createNonprofitDonationRoutes(svc);
  const base = "/api/platform/nonprofit-donation";
  const forged = await handle({ method: "POST", path: `${base}/orgs`,
    actor: owner, body: orgBody({ role: "tenant_admin",
      tenantId: "ngo-2" }) });
  assert.equal(forged.status, 400);
  assert.equal(forged.body.error.code, "FORBIDDEN_FIELD");
  assert.ok(forged.body.error.messages.bn);
  assert.ok(forged.body.error.messages.en);
  assert.equal(forged.body.screen.languageToggle.count, 1);
  const missing = await handle({ method: "GET",
    path: `${base}/orgs/nope-org`, actor: donor });
  assert.equal(missing.status, 404);
  assert.equal(missing.body.error.code, "NOT_FOUND");
});

test("সব ত্রুটির বাংলা ও ইংরেজি বার্তা আছে", () => {
  for (const [codeName, text] of Object.entries(ERROR_TEXT)) {
    assert.ok(text.bn.length > 0, codeName);
    assert.ok(text.en.length > 0, codeName);
  }
  assert.ok(Object.keys(ERROR_TEXT).length >= 20);
});
