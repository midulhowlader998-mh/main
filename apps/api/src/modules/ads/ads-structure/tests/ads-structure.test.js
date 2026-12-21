import { test } from "node:test";
import assert from "node:assert/strict";
import { AdsStructureService } from "../service.js";
import { createAdsStructureRoutes } from "../routes.js";
import { screenForAdSlot, screenForReport } from "../screen.js";

const advertiser = { accountId: "adv1", role: "advertiser", tenantId: "t1" };
const reviewer = { accountId: "rev1", role: "ads_reviewer", tenantId: "t1" };
const viewer = { accountId: "view1", role: "viewer", tenantId: "t1",
  audience: "adult" };
const viewer2 = { accountId: "view2", role: "viewer", tenantId: "t1",
  audience: "adult" };

// Test double only: production default is an unbound port (503).
const fakePaymentPort = {
  async charge({ amountMinor }) {
    return { status: "collected", amountMinor };
  },
};

function input(over = {}) {
  return {
    category: "online_course", pricing: "cpc", currency: "BDT",
    creative: { headline: "গণিত কোর্স", body: "সরাসরি ক্লাস",
      destinationUrl: "https://example.com/course",
      advertiserName: "শিক্ষা প্রতিষ্ঠান" },
    targeting: { categories: ["online_course"], languages: ["bn"],
      ageBands: ["18-24"] },
    placements: ["home_feed"],
    totalMinor: 10000, dailyMinor: 5000, bidMinor: 100,
    idempotencyKey: "k1", ...over,
  };
}
async function activeCampaign(svc, over = {}) {
  const c = await svc.createCampaign(advertiser, input(over));
  await svc.submitForReview(advertiser, c.campaignId);
  await svc.review(reviewer, c.campaignId, { decision: "approve" });
  await svc.fundCampaign(advertiser, c.campaignId,
    { amountMinor: 10000, idempotencyKey: "fund1" });
  await svc.setStatus(advertiser, c.campaignId, "start");
  return c.campaignId;
}
const serveInput = { placement: "home_feed", category: "online_course",
  language: "bn", ageBand: "18-24" };

test("মূল প্রবাহ: তৈরি, অনুমোদন, অর্থ, চালু, লেবেলসহ পরিবেশন, গণনা, প্রতিবেদন", async () => {
  const svc = new AdsStructureService({ paymentPort: fakePaymentPort });
  const id = await activeCampaign(svc);
  const served = svc.serve(viewer, serveInput);
  assert.equal(served.served, true);
  assert.equal(served.ad.isAd, true);
  assert.deepEqual(served.ad.label,
    { bn: "বিজ্ঞাপন", en: "Advertisement" });
  assert.equal(served.ad.advertiserName, "শিক্ষা প্রতিষ্ঠান");
  assert.equal(served.ad.destinationUrl, null);
  const imp = svc.confirmImpression(viewer,
    { impressionToken: served.impressionToken });
  assert.equal(imp.counted, true);
  const click = svc.click(viewer,
    { impressionToken: served.impressionToken });
  assert.equal(click.counted, true);
  assert.equal(click.destinationUrl, "https://example.com/course");
  const report = await svc.report(advertiser, id);
  assert.equal(report.source, "recorded_events_only");
  assert.equal(report.impressions.valid, 1);
  assert.equal(report.clicks.valid, 1);
  assert.equal(report.spentMinor, 100);
  assert.equal(report.ctr, 1);
});

test("পেমেন্ট পোর্ট না বাঁধা থাকলে অর্থ ও চালু দুটোই সৎ 503, ভুয়া সাফল্য নয়", async () => {
  const svc = new AdsStructureService();
  assert.equal(svc.paymentBound, false);
  const c = await svc.createCampaign(advertiser, input());
  await svc.submitForReview(advertiser, c.campaignId);
  await svc.review(reviewer, c.campaignId, { decision: "approve" });
  await assert.rejects(
    svc.fundCampaign(advertiser, c.campaignId,
      { amountMinor: 1000, idempotencyKey: "f" }),
    (e) => e.code === "PAYMENT_NOT_BOUND" && e.statusCode === 503);
  await assert.rejects(svc.setStatus(advertiser, c.campaignId, "start"),
    (e) => e.code === "PAYMENT_NOT_BOUND");
  const report = await svc.report(advertiser, c.campaignId);
  assert.equal(report.fundingStatus, "not_collected");
  assert.equal(report.fundedMinor, 0);
  assert.equal(report.ctr, null);
});

test("অনুমোদন ছাড়া প্রচার পরিবেশিত হয় না; খালি জায়গা সৎ খালি", async () => {
  const svc = new AdsStructureService({ paymentPort: fakePaymentPort });
  const c = await svc.createCampaign(advertiser, input());
  const served = svc.serve(viewer, serveInput);
  assert.equal(served.served, false);
  assert.equal(served.ad, null);
  const screen = screenForAdSlot(served, "bn");
  assert.equal(screen.state, "empty");
  assert.equal(screen.adLabel.label, "বিজ্ঞাপন");
  assert.equal(c.status, "draft");
});

test("শিশুদের শেখার পর্দা বিজ্ঞাপনমুক্ত এবং সেখানে প্রচার বসানোও যায় না", async () => {
  const svc = new AdsStructureService({ paymentPort: fakePaymentPort });
  await activeCampaign(svc);
  const served = svc.serve(viewer, { placement: "child_learning" });
  assert.equal(served.served, false);
  assert.equal(served.reason, "ad_free_surface");
  await assert.rejects(
    svc.createCampaign(advertiser,
      input({ placements: ["child_learning"], idempotencyKey: "k2" })),
    (e) => e.code === "VALIDATION_FAILED");
});

test("শিশু বা অজানা দর্শককে বিজ্ঞাপন দেখানো হয় না", async () => {
  const svc = new AdsStructureService({ paymentPort: fakePaymentPort });
  await activeCampaign(svc);
  for (const audience of ["child", "unknown", undefined]) {
    const served = svc.serve({ ...viewer, audience }, serveInput);
    assert.equal(served.served, false);
    assert.equal(served.reason, "audience_not_adult");
  }
});

test("শিশু-লক্ষ্য ও সংবেদনশীল লক্ষ্য প্রত্যাখ্যাত হয়", async () => {
  const svc = new AdsStructureService();
  await assert.rejects(svc.createCampaign(advertiser,
    input({ targeting: { ageBands: ["13-17"] } })),
    (e) => e.code === "CHILD_TARGETING_FORBIDDEN");
  await assert.rejects(svc.createCampaign(advertiser,
    input({ targeting: { audience: "children" } })),
    (e) => e.code === "CHILD_TARGETING_FORBIDDEN");
  await assert.rejects(svc.createCampaign(advertiser,
    input({ targeting: { religion: "x" } })),
    (e) => e.code === "SENSITIVE_TARGETING_FORBIDDEN");
  await assert.rejects(svc.createCampaign(advertiser,
    input({ category: "gambling" })),
    (e) => e.code === "PROHIBITED_CATEGORY");
});

test("একই প্রদর্শন দুবার গণনা হয় না, ক্লিকও দুবার নয়", async () => {
  const svc = new AdsStructureService({ paymentPort: fakePaymentPort });
  const id = await activeCampaign(svc);
  const served = svc.serve(viewer, serveInput);
  svc.confirmImpression(viewer, { impressionToken: served.impressionToken });
  const again = svc.confirmImpression(viewer,
    { impressionToken: served.impressionToken });
  assert.equal(again.duplicateDelivery, true);
  svc.click(viewer, { impressionToken: served.impressionToken });
  const clickAgain = svc.click(viewer,
    { impressionToken: served.impressionToken });
  assert.equal(clickAgain.duplicateDelivery, true);
  assert.equal(clickAgain.counted, false);
  const report = await svc.report(advertiser, id);
  assert.equal(report.impressions.valid, 1);
  assert.equal(report.clicks.valid, 1);
  assert.equal(report.spentMinor, 100);
});

test("প্রদর্শন নিশ্চিত না করে ক্লিক গণনা হয় না", async () => {
  const svc = new AdsStructureService({ paymentPort: fakePaymentPort });
  const id = await activeCampaign(svc);
  const served = svc.serve(viewer, serveInput);
  const click = svc.click(viewer,
    { impressionToken: served.impressionToken });
  assert.equal(click.counted, false);
  assert.equal(click.reason, "no_valid_impression");
  assert.equal(click.destinationUrl, null);
  const report = await svc.report(advertiser, id);
  assert.equal(report.clicks.valid, 0);
  assert.equal(report.clicks.invalid, 1);
  assert.equal(report.spentMinor, 0);
});

test("ছোট বাজেটে এক ক্লিকের পর আর পরিবেশন হয় না", async () => {
  const svc = new AdsStructureService({ paymentPort: fakePaymentPort,
    dedupeMs: 0 });
  const c = await svc.createCampaign(advertiser,
    input({ totalMinor: 100, dailyMinor: null, bidMinor: 100 }));
  await svc.submitForReview(advertiser, c.campaignId);
  await svc.review(reviewer, c.campaignId, { decision: "approve" });
  await svc.fundCampaign(advertiser, c.campaignId,
    { amountMinor: 100, idempotencyKey: "f" });
  await svc.setStatus(advertiser, c.campaignId, "start");
  const s1 = svc.serve(viewer, serveInput);
  svc.confirmImpression(viewer, { impressionToken: s1.impressionToken });
  svc.click(viewer, { impressionToken: s1.impressionToken });
  const s2 = svc.serve(viewer2, serveInput);
  assert.equal(s2.served, false);
  const report = await svc.report(advertiser, c.campaignId);
  assert.equal(report.spentMinor, 100);
  assert.equal(report.remainingFundedMinor, 0);
});

test("অনুমোদিত বিজ্ঞাপনের বিষয় বদলালে আবার পর্যালোচনা, পরিবেশন বন্ধ", async () => {
  const svc = new AdsStructureService({ paymentPort: fakePaymentPort });
  const id = await activeCampaign(svc);
  const edited = await svc.editCreative(advertiser, id, {
    creative: { headline: "নতুন শিরোনাম",
      destinationUrl: "https://example.com/new",
      advertiserName: "শিক্ষা প্রতিষ্ঠান" } });
  assert.equal(edited.status, "pending_review");
  assert.equal(edited.creativeVersion, 2);
  assert.equal(svc.serve(viewer, serveInput).served, false);
});

test("প্রত্যাখ্যানে কারণ বাধ্যতামূলক; নিজের প্রচার নিজে অনুমোদন করা যায় না", async () => {
  const svc = new AdsStructureService();
  const c = await svc.createCampaign(advertiser, input());
  await svc.submitForReview(advertiser, c.campaignId);
  await assert.rejects(
    svc.review(reviewer, c.campaignId, { decision: "reject" }),
    (e) => e.code === "VALIDATION_FAILED");
  const rejected = await svc.review(reviewer, c.campaignId,
    { decision: "reject", reason: "misleading_claim" });
  assert.equal(rejected.status, "rejected");
  assert.equal(rejected.rejectReason, "misleading_claim");
  const c2 = await svc.createCampaign(advertiser,
    input({ idempotencyKey: "k9" }));
  await svc.submitForReview(advertiser, c2.campaignId);
  await assert.rejects(svc.review(
    { accountId: "adv1", role: "ads_reviewer", tenantId: "t1" },
    c2.campaignId, { decision: "approve" }),
    (e) => e.code === "FORBIDDEN");
});

test("দ্বৈত জমায় একই প্রচার ফেরে, ভিন্ন তথ্যে একই চাবি সংঘাত", async () => {
  const svc = new AdsStructureService();
  const a = await svc.createCampaign(advertiser, input());
  const b = await svc.createCampaign(advertiser, input());
  assert.equal(a.campaignId, b.campaignId);
  assert.equal(svc.campaignCount, 1);
  await assert.rejects(svc.createCampaign(advertiser,
    input({ totalMinor: 999 })),
    (e) => e.code === "IDEMPOTENCY_CONFLICT");
});

test("ভগ্নাংশ অর্থ ও http লিংক প্রত্যাখ্যাত হয়", async () => {
  const svc = new AdsStructureService();
  await assert.rejects(svc.createCampaign(advertiser,
    input({ totalMinor: 100.5 })),
    (e) => e.code === "VALIDATION_FAILED");
  await assert.rejects(svc.createCampaign(advertiser, input({
    creative: { headline: "x", destinationUrl: "http://example.com",
      advertiserName: "y" } })),
    (e) => e.code === "VALIDATION_FAILED");
  await assert.rejects(svc.createCampaign(advertiser, input({
    creative: { headline: "<script>alert(1)</script>",
      destinationUrl: "https://example.com", advertiserName: "y" } })),
    (e) => e.code === "VALIDATION_FAILED");
});

test("দর্শক বিজ্ঞাপনদাতা লুকাতে ও অভিযোগ করতে পারেন", async () => {
  const svc = new AdsStructureService({ paymentPort: fakePaymentPort });
  const id = await activeCampaign(svc);
  await svc.reportAd(viewer, { campaignId: id, reason: "misleading" });
  await svc.hideAdvertiser(viewer, { campaignId: id });
  assert.equal(svc.serve(viewer, serveInput).served, false);
  assert.equal(svc.serve(viewer2, serveInput).served, true);
});

test("পরিবেশন বন্ধের সুইচে সৎ খালি ফল আসে, ভুয়া বিজ্ঞাপন নয়", async () => {
  const svc = new AdsStructureService({ paymentPort: fakePaymentPort });
  await activeCampaign(svc);
  const admin = { accountId: "root", role: "platform_admin" };
  await svc.setServing(admin, { enabled: false, reason: "রক্ষণাবেক্ষণ" });
  const served = svc.serve(viewer, serveInput);
  assert.equal(served.served, false);
  assert.equal(served.reason, "serving_disabled");
});

test("পর্দায় লেবেল দুই ভাষায় থাকে এবং প্রতিবেদন পর্দা সৎ সংখ্যা দেখায়", async () => {
  const svc = new AdsStructureService({ paymentPort: fakePaymentPort });
  const id = await activeCampaign(svc);
  const served = svc.serve(viewer, serveInput);
  const bn = screenForAdSlot(served, "bn");
  const en = screenForAdSlot(served, "en");
  assert.equal(bn.adLabel.label, "বিজ্ঞাপন");
  assert.equal(en.adLabel.label, "Advertisement");
  assert.equal(bn.coversPrimaryAction, false);
  assert.ok(bn.minTouchTargetPx >= 44);
  const report = await svc.report(advertiser, id);
  const screen = screenForReport(report, "bn");
  assert.equal(screen.ctr, null);
  assert.equal(screen.rows[0].value, 0);
});

test("Route প্রবাহ: spec পথগুলো দিয়ে পুরো যাত্রা", async () => {
  const svc = new AdsStructureService({ paymentPort: fakePaymentPort });
  const handle = createAdsStructureRoutes(svc);
  const created = await handle({ method: "POST", path: "/ads/campaigns",
    actor: advertiser, body: input() });
  assert.equal(created.status, 201);
  const id = created.body.campaignId;
  await handle({ method: "POST",
    path: `/ads/campaigns/${id}/submit`, actor: advertiser });
  const approved = await handle({ method: "POST",
    path: `/admin/ads/${id}/approve`, actor: reviewer });
  assert.equal(approved.body.status, "approved");
  await handle({ method: "POST", path: `/ads/campaigns/${id}/fund`,
    actor: advertiser, body: { amountMinor: 10000,
      idempotencyKey: "f1" } });
  await handle({ method: "POST", path: `/ads/campaigns/${id}/start`,
    actor: advertiser });
  const served = await handle({ method: "GET", path: "/ads/serve",
    actor: viewer, query: { placement: "home_feed",
      category: "online_course", language: "bn", ageBand: "18-24",
      locale: "bn" } });
  assert.equal(served.body.served, true);
  assert.equal(served.body.screen.adLabel.label, "বিজ্ঞাপন");
  await handle({ method: "POST", path: "/ads/impressions",
    actor: viewer, body: { impressionToken: served.body.impressionToken } });
  const clicked = await handle({ method: "POST", path: "/ads/click",
    actor: viewer, body: { impressionToken: served.body.impressionToken } });
  assert.equal(clicked.body.counted, true);
  const report = await handle({ method: "GET",
    path: `/ads/campaigns/${id}/report`, actor: advertiser });
  assert.equal(report.body.clicks.valid, 1);
  const wrong = await handle({ method: "DELETE", path: "/ads/serve",
    actor: viewer });
  assert.equal(wrong.status, 405);
  assert.equal(wrong.body.error.messages.bn, "পদ্ধতি অনুমোদিত নয়");
});

test("audit ব্যর্থ হলে অবস্থা বদলায় না", async () => {
  const svc = new AdsStructureService({
    paymentPort: fakePaymentPort,
    auditPort: { async record() { throw new Error("down"); } } });
  await assert.rejects(svc.createCampaign(advertiser, input()),
    (e) => e.code === "SERVICE_UNAVAILABLE");
  assert.equal(svc.campaignCount, 0);
});

test("মেয়াদোত্তীর্ণ টোকেনে প্রদর্শন গণনা হয় না", async () => {
  let now = 1_000_000;
  const svc = new AdsStructureService({ paymentPort: fakePaymentPort,
    now: () => now, tokenTtlMs: 1000 });
  await activeCampaign(svc);
  const served = svc.serve(viewer, serveInput);
  now += 2000;
  const imp = svc.confirmImpression(viewer,
    { impressionToken: served.impressionToken });
  assert.equal(imp.counted, false);
  assert.equal(imp.reason, "token_expired");
});
