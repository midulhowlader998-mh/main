import { test } from "node:test";
import assert from "node:assert/strict";
import { AdsStructureService } from "../service.js";
import { createAdsStructureRoutes } from "../routes.js";

const advertiser = { accountId: "adv1", role: "advertiser", tenantId: "t1" };
const reviewer = { accountId: "rev1", role: "ads_reviewer", tenantId: "t1" };
const viewer = { accountId: "view1", role: "viewer", tenantId: "t1",
  audience: "adult" };
const fakePaymentPort = {
  async charge({ amountMinor }) {
    return { status: "collected", amountMinor };
  },
};
function input(over = {}) {
  return {
    category: "online_course", pricing: "cpc", currency: "BDT",
    creative: { headline: "গণিত কোর্স",
      destinationUrl: "https://example.com/course",
      advertiserName: "শিক্ষা প্রতিষ্ঠান" },
    targeting: { ageBands: ["18-24"] },
    placements: ["home_feed"],
    totalMinor: 10000, bidMinor: 100, idempotencyKey: "k1", ...over,
  };
}
async function activeCampaign(svc) {
  const c = await svc.createCampaign(advertiser, input());
  await svc.submitForReview(advertiser, c.campaignId);
  await svc.review(reviewer, c.campaignId, { decision: "approve" });
  await svc.fundCampaign(advertiser, c.campaignId,
    { amountMinor: 10000, idempotencyKey: "fund1" });
  await svc.setStatus(advertiser, c.campaignId, "start");
  return c.campaignId;
}
const serveInput = { placement: "home_feed", ageBand: "18-24" };

test("অন্য ভাড়াটের প্রচার পড়া, প্রতিবেদন ও অনুমোদন সবই NOT_FOUND", async () => {
  const svc = new AdsStructureService({ paymentPort: fakePaymentPort });
  const id = await activeCampaign(svc);
  const otherAdv = { accountId: "adv9", role: "advertiser",
    tenantId: "t2" };
  const otherReviewer = { accountId: "rev9", role: "ads_reviewer",
    tenantId: "t2" };
  await assert.rejects(svc.report(otherAdv, id),
    (e) => e.code === "NOT_FOUND");
  await assert.rejects(svc.review(otherReviewer, id,
    { decision: "approve" }), (e) => e.code === "NOT_FOUND");
  await assert.rejects(svc.setStatus(otherAdv, id, "pause"),
    (e) => e.code === "NOT_FOUND");
  assert.deepEqual(svc.listOwnCampaigns(otherAdv), []);
  assert.deepEqual(svc.reviewQueue(otherReviewer), []);
});

test("অন্য ভাড়াটের দর্শককে এই ভাড়াটের বিজ্ঞাপন দেখানো হয় না", async () => {
  const svc = new AdsStructureService({ paymentPort: fakePaymentPort });
  await activeCampaign(svc);
  const served = svc.serve(
    { accountId: "v9", role: "viewer", tenantId: "t2",
      audience: "adult" }, serveInput);
  assert.equal(served.served, false);
});

test("body-তে tenant/role/status ঢোকালে প্রত্যাখ্যাত হয়", async () => {
  const svc = new AdsStructureService();
  for (const extra of [{ tenantId: "t2" }, { role: "platform_admin" },
    { status: "active" }, { spentMinor: -100 }]) {
    await assert.rejects(svc.createCampaign(advertiser,
      input(extra)), (e) => e.code === "VALIDATION_FAILED");
  }
});

test("অন্যের টোকেন দিয়ে প্রদর্শন বা ক্লিক গণনা করা যায় না", async () => {
  const svc = new AdsStructureService({ paymentPort: fakePaymentPort });
  await activeCampaign(svc);
  const served = svc.serve(viewer, serveInput);
  const thief = { accountId: "view2", role: "viewer", tenantId: "t1",
    audience: "adult" };
  assert.throws(() => svc.confirmImpression(thief,
    { impressionToken: served.impressionToken }),
    (e) => e.code === "NOT_FOUND");
  assert.throws(() => svc.click(thief,
    { impressionToken: served.impressionToken }),
    (e) => e.code === "NOT_FOUND");
  assert.throws(() => svc.confirmImpression(viewer,
    { impressionToken: "জাল-টোকেন" }), (e) => e.code === "NOT_FOUND");
});

test("বিজ্ঞাপনদাতা নিজের বিজ্ঞাপনে ক্লিক করে বাজেট খরচ করতে পারেন না", async () => {
  const svc = new AdsStructureService({ paymentPort: fakePaymentPort });
  await activeCampaign(svc);
  const served = svc.serve(
    { accountId: "adv1", role: "viewer", tenantId: "t1",
      audience: "adult" }, serveInput);
  assert.equal(served.served, false);
});

test("bot সংকেত থাকলে প্রদর্শন ও ক্লিক অবৈধ, খরচ শূন্য", async () => {
  const svc = new AdsStructureService({ paymentPort: fakePaymentPort });
  const id = await activeCampaign(svc);
  const bot = { ...viewer, isBot: true };
  const served = svc.serve(bot, serveInput);
  const imp = svc.confirmImpression(bot,
    { impressionToken: served.impressionToken });
  assert.equal(imp.counted, false);
  assert.equal(imp.reason, "bot");
  const report = await svc.report(advertiser, id);
  assert.equal(report.impressions.valid, 0);
  assert.equal(report.spentMinor, 0);
});

test("ভূমিকা ছাড়া বা ভুল ভূমিকায় কাজ হয় না", async () => {
  const svc = new AdsStructureService({ paymentPort: fakePaymentPort });
  const id = await activeCampaign(svc);
  await assert.rejects(svc.createCampaign(viewer, input()),
    (e) => e.code === "FORBIDDEN");
  await assert.rejects(svc.review(viewer, id, { decision: "approve" }),
    (e) => e.code === "FORBIDDEN");
  await assert.rejects(svc.createCampaign(null, input()),
    (e) => e.code === "UNAUTHENTICATED");
  await assert.rejects(svc.setServing(reviewer,
    { enabled: false, reason: "x" }), (e) => e.code === "FORBIDDEN");
});

test("প্রতিবেদনে দর্শকের পরিচয় বা ব্যক্তিগত তথ্য থাকে না", async () => {
  const svc = new AdsStructureService({ paymentPort: fakePaymentPort });
  const id = await activeCampaign(svc);
  const served = svc.serve(viewer, serveInput);
  svc.confirmImpression(viewer, { impressionToken: served.impressionToken });
  svc.click(viewer, { impressionToken: served.impressionToken });
  const report = await svc.report(advertiser, id);
  const text = JSON.stringify(report);
  assert.ok(!text.includes("view1"));
  assert.ok(!/viewerHash|email|phone/.test(text));
});

test("platform_admin প্রতিবেদন পড়লে audit হয়", async () => {
  const svc = new AdsStructureService({ paymentPort: fakePaymentPort });
  const id = await activeCampaign(svc);
  await svc.report({ accountId: "root", role: "platform_admin" }, id);
  const entry = svc.auditLog.find((e) => e.action === "ads.report_read");
  assert.ok(entry);
  assert.equal(entry.messages.bn, "প্রতিবেদন দেখা হয়েছে");
  assert.equal(entry.messages.en, "report read");
});

test("পেমেন্ট পোর্ট ব্যর্থ বা ভুল অঙ্ক দিলে অর্থ যুক্ত হয় না", async () => {
  const failing = new AdsStructureService({
    paymentPort: { async charge() { throw new Error("down"); } } });
  const c = await failing.createCampaign(advertiser, input());
  await assert.rejects(failing.fundCampaign(advertiser, c.campaignId,
    { amountMinor: 1000, idempotencyKey: "f" }),
    (e) => e.code === "SERVICE_UNAVAILABLE");
  const lying = new AdsStructureService({
    paymentPort: { async charge() {
      return { status: "collected", amountMinor: 1 }; } } });
  const c2 = await lying.createCampaign(advertiser, input());
  await assert.rejects(lying.fundCampaign(advertiser, c2.campaignId,
    { amountMinor: 1000, idempotencyKey: "f" }),
    (e) => e.code === "SERVICE_UNAVAILABLE");
  const report = await lying.report(advertiser, c2.campaignId);
  assert.equal(report.fundedMinor, 0);
});

test("স্থগিত প্রচার পরিবেশিত হয় না", async () => {
  const svc = new AdsStructureService({ paymentPort: fakePaymentPort });
  const id = await activeCampaign(svc);
  await svc.setStatus(reviewer, id, "suspend");
  assert.equal(svc.serve(viewer, serveInput).served, false);
});

test("Route-এ ত্রুটি বার্তায় ভিতরের বিবরণ ফাঁস হয় না", async () => {
  const svc = new AdsStructureService();
  const handle = createAdsStructureRoutes(svc);
  const res = await handle({ method: "GET",
    path: "/ads/campaigns/cmp_999/report",
    actor: { accountId: "a", role: "advertiser", tenantId: "t9" } });
  assert.equal(res.status, 404);
  assert.equal(res.body.error.messages.bn, "পাওয়া যায়নি");
  assert.ok(!JSON.stringify(res.body).includes("t9"));
});

test("অজানা placement প্রত্যাখ্যাত হয়, নীরবে বিজ্ঞাপন বসে না", async () => {
  const svc = new AdsStructureService({ paymentPort: fakePaymentPort });
  await activeCampaign(svc);
  assert.throws(() => svc.serve(viewer, { placement: "child_game" }),
    (e) => e.code === "VALIDATION_FAILED");
});
