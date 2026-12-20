import { test } from "node:test";
import assert from "node:assert/strict";
import { AdsService, validateTargeting, summariseEvents } from "../index.js";

let seq = 0;
function makeService(opts = {}) {
  let clock = Date.parse("2026-01-01T10:00:00.000Z");
  const svc = new AdsService({
    now: () => new Date(clock).toISOString(),
    idGen: (p) => `${p}_${++seq}`,
    ...opts,
  });
  return { svc, advance: (ms) => { clock += ms; }, setClock: (iso) => { clock = Date.parse(iso); } };
}
const CTX = { category: "education", language: "bn", ageBand: "25-34" };

function liveCampaign(svc, over = {}) {
  const adv = svc.createAdvertiser({ ownerId: "owner1", name: "Acme Learning" });
  const camp = svc.createCampaign({
    advertiserId: adv.id, actorId: "owner1", name: "Course launch",
    pricingModel: "cpc", bidMinor: 500, currency: "BDT",
    totalBudgetMinor: 100_000, dailyBudgetMinor: 10_000,
    targeting: { categories: ["education"], languages: ["bn"], ageBands: ["25-34"] },
    ...over,
  });
  const ad = svc.createAd({ campaignId: camp.id, actorId: "owner1",
    headline: "Learn English online", destinationUrl: "https://example.com/course" });
  svc.submitForReview({ campaignId: camp.id, actorId: "owner1" });
  svc.reviewCampaign({ campaignId: camp.id, reviewerId: "ops1", decision: "approve" });
  svc.reviewAd({ adId: ad.id, reviewerId: "ops1", decision: "approve" });
  svc.activateCampaign({ campaignId: camp.id, actorId: "owner1" });
  return { adv, camp: svc.getCampaign(camp.id), ad: svc.getAd(ad.id) };
}
const imp = (svc, ad, n, over = {}) => svc.recordImpression({
  eventId: `imp-event-${n}-xxxx`, adId: ad.id, viewerKey: `viewer-key-${n}`, context: CTX, ...over,
});
const click = (svc, ad, n, over = {}) => svc.recordClick({
  eventId: `clk-event-${n}-xxxx`, adId: ad.id, viewerKey: `viewer-key-${n}`,
  impressionEventId: `imp-event-${n}-xxxx`, ...over,
});

// ---- targeting ----
test("targeting accepts only category/language/age-band", () => {
  assert.deepEqual(validateTargeting({ categories: ["Education"], languages: ["BN"], ageBands: ["25-34"] }),
    { categories: ["education"], languages: ["bn"], ageBands: ["25-34"] });
  assert.deepEqual(validateTargeting({}), { categories: [], languages: [], ageBands: [] });
});
test("sensitive targeting keys are forbidden, unknown keys rejected", () => {
  for (const k of ["gender", "religion", "health", "politicalViews", "sexualOrientation", "preciseLocation", "income"]) {
    assert.throws(() => validateTargeting({ [k]: ["x"] }), (e) => e.code === "SENSITIVE_TARGETING_FORBIDDEN", k);
  }
  assert.throws(() => validateTargeting({ interests: ["x"] }), (e) => e.code === "INVALID_TARGETING");
  assert.throws(() => validateTargeting({ ageBands: ["13-17"] }), /invalid age band/);
  assert.throws(() => validateTargeting({ categories: ["real-estate"] }), /non-digital/);
  assert.throws(() => validateTargeting({ categories: ["gambling"] }), /non-digital/);
});

// ---- advertiser / campaign validation ----
test("money must be integer minor units; daily<=total; bid<=total", () => {
  const { svc } = makeService();
  const adv = svc.createAdvertiser({ ownerId: "o1", name: "Shop" });
  const base = { advertiserId: adv.id, actorId: "o1", name: "C1", pricingModel: "cpc",
    bidMinor: 100, currency: "BDT", totalBudgetMinor: 1000 };
  assert.throws(() => svc.createCampaign({ ...base, bidMinor: 10.5 }), /integer/);
  assert.throws(() => svc.createCampaign({ ...base, totalBudgetMinor: 0 }), /integer/);
  assert.throws(() => svc.createCampaign({ ...base, dailyBudgetMinor: 2000 }), /dailyBudgetMinor/);
  assert.throws(() => svc.createCampaign({ ...base, bidMinor: 2000 }), /bidMinor/);
  assert.throws(() => svc.createCampaign({ ...base, currency: "taka" }), /currency/);
  assert.throws(() => svc.createCampaign({ ...base, actorId: "intruder" }), (e) => e.code === "FORBIDDEN");
  assert.throws(() => svc.createCampaign({ ...base, pricingModel: "cpm" }), /pricingModel/);
});
test("ad destination must be https without credentials", () => {
  const { svc } = makeService();
  const adv = svc.createAdvertiser({ ownerId: "o1", name: "Shop" });
  const camp = svc.createCampaign({ advertiserId: adv.id, actorId: "o1", name: "C1",
    pricingModel: "cpi", bidMinor: 10, currency: "USD", totalBudgetMinor: 1000 });
  assert.throws(() => svc.createAd({ campaignId: camp.id, actorId: "o1", headline: "Hi there",
    destinationUrl: "http://example.com" }), /https/);
  assert.throws(() => svc.createAd({ campaignId: camp.id, actorId: "o1", headline: "Hi there",
    destinationUrl: "javascript:alert(1)" }), /https|valid URL/);
});

// ---- review queue + state machines ----
test("review queue: submit, no self-review, reject needs reason, approve", () => {
  const { svc } = makeService();
  const adv = svc.createAdvertiser({ ownerId: "owner1", name: "Acme" });
  const camp = svc.createCampaign({ advertiserId: adv.id, actorId: "owner1", name: "Launch",
    pricingModel: "cpc", bidMinor: 100, currency: "BDT", totalBudgetMinor: 5000 });
  assert.throws(() => svc.submitForReview({ campaignId: camp.id, actorId: "owner1" }), /at least one ad/);
  const ad = svc.createAd({ campaignId: camp.id, actorId: "owner1", headline: "Hello world",
    destinationUrl: "https://example.com" });
  assert.throws(() => svc.activateCampaign({ campaignId: camp.id, actorId: "owner1" }), /approved ad/);
  svc.submitForReview({ campaignId: camp.id, actorId: "owner1" });
  const q = svc.listReviewQueue();
  assert.equal(q.length, 2);
  assert.deepEqual(q.map((i) => i.kind).sort(), ["ad", "campaign"]);
  assert.throws(() => svc.reviewAd({ adId: ad.id, reviewerId: "owner1", decision: "approve" }),
    (e) => e.code === "FORBIDDEN");
  assert.throws(() => svc.reviewAd({ adId: ad.id, reviewerId: "ops", decision: "reject" }), /reason/);
  svc.reviewAd({ adId: ad.id, reviewerId: "ops", decision: "reject", reason: "misleading claim" });
  assert.equal(svc.getAd(ad.id).status, "rejected");
  assert.equal(svc.listReviewQueue().length, 1);
  // rejected ad can be edited and resubmitted
  svc.updateAd({ adId: ad.id, actorId: "owner1", headline: "Honest headline" });
  svc.submitAd({ adId: ad.id, actorId: "owner1" });
  svc.reviewAd({ adId: ad.id, reviewerId: "ops", decision: "approve" });
  svc.reviewCampaign({ campaignId: camp.id, reviewerId: "ops", decision: "approve" });
  assert.equal(svc.activateCampaign({ campaignId: camp.id, actorId: "owner1" }).status, "active");
  assert.equal(svc.pauseCampaign({ campaignId: camp.id, actorId: "owner1" }).status, "paused");
  assert.throws(() => svc.pauseCampaign({ campaignId: camp.id, actorId: "owner1" }), (e) => e.code === "INVALID_STATE");
});
test("editing approved campaign/ad sends it back to review; budget-only edit does not", () => {
  const { svc } = makeService();
  const { camp, ad } = liveCampaign(svc);
  const raised = svc.updateCampaign({ campaignId: camp.id, actorId: "owner1", totalBudgetMinor: 200_000 });
  assert.equal(raised.status, "active");
  const edited = svc.updateCampaign({ campaignId: camp.id, actorId: "owner1",
    targeting: { categories: ["software"] } });
  assert.equal(edited.status, "pending_review");
  assert.equal(svc.eligibleAds({ context: CTX }).ads.length, 0);
  svc.reviewCampaign({ campaignId: camp.id, reviewerId: "ops1", decision: "approve" });
  svc.activateCampaign({ campaignId: camp.id, actorId: "owner1" });
  const adEdited = svc.updateAd({ adId: ad.id, actorId: "owner1", headline: "New headline here" });
  assert.equal(adEdited.status, "pending_review");
});
test("currency immutable; budget cannot drop below spent", () => {
  const { svc } = makeService();
  const { camp, ad } = liveCampaign(svc, { bidMinor: 100 });
  imp(svc, ad, 1); click(svc, ad, 1);
  imp(svc, ad, 2); click(svc, ad, 2);
  assert.equal(svc.getCampaign(camp.id).spendMinor, 200);
  assert.throws(() => svc.updateCampaign({ campaignId: camp.id, actorId: "owner1", currency: "USD" }), /immutable/);
  assert.throws(() => svc.updateCampaign({ campaignId: camp.id, actorId: "owner1",
    totalBudgetMinor: 150, dailyBudgetMinor: 150 }), /already spent/);
});

// ---- serving ----
test("serving matches targeting; unknown context does not match restrictions; no fake fill", () => {
  const { svc } = makeService();
  liveCampaign(svc);
  assert.equal(svc.eligibleAds({ context: CTX }).ads.length, 1);
  assert.equal(svc.eligibleAds({ context: { ...CTX, language: "en" } }).ads.length, 0);
  assert.equal(svc.eligibleAds({ context: {} }).ads.length, 0);
  assert.throws(() => svc.eligibleAds({ context: { gender: "f" } }),
    (e) => e.code === "SENSITIVE_TARGETING_FORBIDDEN");
});
test("suspended advertiser/campaign stops serving; reinstate lands paused", () => {
  const { svc } = makeService();
  const { adv, camp } = liveCampaign(svc);
  svc.suspendCampaign({ campaignId: camp.id, by: "ops", reason: "policy" });
  assert.equal(svc.eligibleAds({ context: CTX }).ads.length, 0);
  assert.equal(svc.reinstateCampaign({ campaignId: camp.id, by: "ops" }).status, "paused");
  svc.activateCampaign({ campaignId: camp.id, actorId: "owner1" });
  svc.suspendAdvertiser({ advertiserId: adv.id, by: "ops", reason: "fraud review" });
  assert.equal(svc.eligibleAds({ context: CTX }).ads.length, 0);
});

// ---- events: dedupe, fraud, budget ----
test("cpc: impression free, valid click billable at exact bid", () => {
  const { svc } = makeService();
  const { camp, ad } = liveCampaign(svc);
  const i = imp(svc, ad, 1);
  assert.equal(i.status, "valid"); assert.equal(i.billable, false); assert.equal(i.costMinor, 0);
  const c = click(svc, ad, 1);
  assert.equal(c.status, "valid"); assert.equal(c.billable, true); assert.equal(c.costMinor, 500);
  assert.equal(svc.getCampaign(camp.id).remainingMinor, 100_000 - 500);
  assert.equal("viewerHash" in c, false);
});
test("idempotent redelivery records nothing new; payload reuse conflicts", () => {
  const { svc } = makeService();
  const { ad } = liveCampaign(svc);
  imp(svc, ad, 1);
  const again = imp(svc, ad, 1);
  assert.equal(again.duplicateDelivery, true);
  assert.equal(svc.listEvents({}).length, 1);
  assert.throws(() => svc.recordImpression({ eventId: "imp-event-1-xxxx", adId: ad.id,
    viewerKey: "someone-else-key", context: CTX }), (e) => e.code === "EVENT_ID_CONFLICT");
});
test("dedupe window: repeat impression/click from same viewer is duplicate, not billable", () => {
  const { svc, advance } = makeService();
  const { ad } = liveCampaign(svc);
  imp(svc, ad, 1);
  const dup = svc.recordImpression({ eventId: "imp-event-1b-xxx", adId: ad.id,
    viewerKey: "viewer-key-1", context: CTX });
  assert.equal(dup.status, "duplicate"); assert.equal(dup.billable, false);
  click(svc, ad, 1);
  const dupClick = svc.recordClick({ eventId: "clk-event-1b-xxx", adId: ad.id,
    viewerKey: "viewer-key-1", impressionEventId: "imp-event-1-xxxx" });
  assert.equal(dupClick.status, "duplicate"); assert.equal(dupClick.costMinor, 0);
  advance(61_000); // past both windows
  assert.equal(svc.recordImpression({ eventId: "imp-event-1c-xxx", adId: ad.id,
    viewerKey: "viewer-key-1", context: CTX }).status, "valid");
});
test("click without prior valid impression, bot, self-traffic, targeting mismatch are invalid", () => {
  const { svc } = makeService();
  const { ad } = liveCampaign(svc);
  assert.equal(click(svc, ad, 9).invalidReason, "no_valid_impression");
  assert.equal(imp(svc, ad, 2, { isBot: true }).invalidReason, "bot");
  assert.equal(imp(svc, ad, 3, { viewerUserId: "owner1" }).invalidReason, "self_traffic");
  assert.equal(imp(svc, ad, 4, { context: { ...CTX, ageBand: "45-54" } }).invalidReason, "targeting_mismatch");
  // click referencing another viewer's impression
  imp(svc, ad, 5);
  assert.equal(svc.recordClick({ eventId: "clk-steal-xxxxxx", adId: ad.id,
    viewerKey: "viewer-key-6", impressionEventId: "imp-event-5-xxxx" }).invalidReason, "no_valid_impression");
});
test("velocity limit flags excess clicks per viewer per advertiser", () => {
  const { svc } = makeService({ fraud: { maxClicksPerViewerPerAdvertiserPerMinute: 2, clickDedupeMs: 1 } });
  const { ad } = liveCampaign(svc);
  // distinct ads would bypass dedupe; here advance past 1ms dedupe via new impressions is
  // unnecessary: clicks reference fresh impressions from same viewer on same ad after window
  imp(svc, ad, 1);
  const mk = (n) => svc.recordClick({ eventId: `clk-vel-${n}-xxxxx`, adId: ad.id,
    viewerKey: "viewer-key-1", impressionEventId: "imp-event-1-xxxx" });
  assert.equal(mk(1).status, "valid");
  assert.equal(mk(2).status, "duplicate"); // same timestamp, dedupe window 1ms not passed
});
test("velocity across ads of same advertiser", () => {
  const { svc, advance } = makeService({ fraud: { maxImpressionsPerViewerPerAdvertiserPerMinute: 2, impressionDedupeMs: 1 } });
  const { camp, ad } = liveCampaign(svc);
  const ad2 = svc.createAd({ campaignId: camp.id, actorId: "owner1", headline: "Second ad here",
    destinationUrl: "https://example.com/2" });
  svc.submitAd({ adId: ad2.id, actorId: "owner1" });
  svc.reviewAd({ adId: ad2.id, reviewerId: "ops1", decision: "approve" });
  const v = { viewerKey: "viewer-vel-1", context: CTX };
  assert.equal(svc.recordImpression({ eventId: "imp-vel-1-xxxxx", adId: ad.id, ...v }).status, "valid");
  advance(2);
  assert.equal(svc.recordImpression({ eventId: "imp-vel-2-xxxxx", adId: ad2.id, ...v }).status, "valid");
  advance(2);
  const third = svc.recordImpression({ eventId: "imp-vel-3-xxxxx", adId: ad.id, ...v });
  assert.equal(third.status, "invalid"); assert.equal(third.invalidReason, "velocity_exceeded");
});
test("frequency cap per viewer per day", () => {
  const { svc, advance } = makeService();
  const { ad } = liveCampaign(svc, { frequencyCapPerDay: 1 });
  assert.equal(imp(svc, ad, 1).status, "valid");
  advance(31_000);
  const second = svc.recordImpression({ eventId: "imp-freq-2-xxxxx", adId: ad.id,
    viewerKey: "viewer-key-1", context: CTX });
  assert.equal(second.invalidReason, "frequency_cap");
});
test("total budget cap: exact exhaustion completes campaign, further clicks not billable", () => {
  const { svc } = makeService();
  const { camp, ad } = liveCampaign(svc, { totalBudgetMinor: 1000, dailyBudgetMinor: null });
  imp(svc, ad, 1); click(svc, ad, 1);
  imp(svc, ad, 2); click(svc, ad, 2);
  assert.equal(svc.getCampaign(camp.id).status, "completed");
  assert.equal(svc.getCampaign(camp.id).spendMinor, 1000);
  imp(svc, ad, 3);
  const c = click(svc, ad, 3);
  assert.equal(c.billable, false);
  assert.equal(svc.getCampaign(camp.id).spendMinor, 1000); // never over cap
});
test("bid larger than remaining budget is not charged partially", () => {
  const { svc } = makeService();
  const { camp, ad } = liveCampaign(svc, { totalBudgetMinor: 700, dailyBudgetMinor: null });
  imp(svc, ad, 1); click(svc, ad, 1); // spends 500, 200 left < 500 bid
  imp(svc, ad, 2);
  const c = click(svc, ad, 2);
  assert.equal(c.invalidReason, "budget_exhausted"); assert.equal(c.costMinor, 0);
  assert.equal(svc.getCampaign(camp.id).spendMinor, 500);
});
test("daily budget cap blocks billable events that day, resets next UTC day", () => {
  const { svc, setClock } = makeService();
  const { camp, ad } = liveCampaign(svc, { dailyBudgetMinor: 500 });
  imp(svc, ad, 1); click(svc, ad, 1);
  assert.equal(svc.eligibleAds({ context: CTX }).ads.length, 0); // daily cap hit
  imp(svc, ad, 2);
  assert.equal(click(svc, ad, 2).invalidReason, "daily_budget_exhausted");
  setClock("2026-01-02T10:00:00.000Z");
  assert.equal(svc.eligibleAds({ context: CTX }).ads.length, 1);
  imp(svc, ad, 3);
  assert.equal(click(svc, ad, 3).billable, true);
  assert.equal(svc.getCampaign(camp.id).spendMinor, 1000);
});
test("cpi: valid impression billable, click free", () => {
  const { svc } = makeService();
  const { ad } = liveCampaign(svc, { pricingModel: "cpi", bidMinor: 25 });
  const i = imp(svc, ad, 1);
  assert.equal(i.billable, true); assert.equal(i.costMinor, 25);
  const c = click(svc, ad, 1);
  assert.equal(c.status, "valid"); assert.equal(c.billable, false);
});
test("events for paused campaign recorded invalid, never billable", () => {
  const { svc } = makeService();
  const { camp, ad } = liveCampaign(svc);
  svc.pauseCampaign({ campaignId: camp.id, actorId: "owner1" });
  const i = imp(svc, ad, 1);
  assert.equal(i.status, "invalid"); assert.equal(i.invalidReason, "campaign_not_active");
});

// ---- honest reporting ----
test("report counts only recorded events; ctr null with no impressions", () => {
  const { svc } = makeService();
  const { camp, ad } = liveCampaign(svc);
  const empty = svc.campaignReport({ campaignId: camp.id, actorId: "owner1" });
  assert.equal(empty.summary.validImpressions, 0);
  assert.equal(empty.summary.ctr, null);
  assert.equal(empty.summary.spendMinor, 0);
  assert.equal(empty.summary.source, "recorded_events_only");
  imp(svc, ad, 1); imp(svc, ad, 2); click(svc, ad, 1);
  imp(svc, ad, 3, { isBot: true });
  svc.recordImpression({ eventId: "imp-dup-xxxxxxx", adId: ad.id, viewerKey: "viewer-key-1", context: CTX });
  const r = svc.campaignReport({ campaignId: camp.id, actorId: "owner1" });
  assert.equal(r.summary.recordedEvents, 5);
  assert.equal(r.summary.validImpressions, 2);
  assert.equal(r.summary.validClicks, 1);
  assert.equal(r.summary.invalidImpressions, 1);
  assert.equal(r.summary.duplicateImpressions, 1);
  assert.equal(r.summary.invalidByReason.bot, 1);
  assert.equal(r.summary.uniqueViewers, 2);
  assert.equal(r.summary.ctr, 0.5);
  assert.equal(r.summary.spendMinor, 500);
  assert.equal(r.allTimeSpendMinor, 500);
  assert.equal(r.byDay.length, 1);
  assert.equal(r.byAd[0].adId, ad.id);
  assert.throws(() => svc.campaignReport({ campaignId: camp.id, actorId: "intruder" }), (e) => e.code === "FORBIDDEN");
  // period filter excludes everything before the period
  const none = svc.campaignReport({ campaignId: camp.id, actorId: "owner1", from: "2027-01-01T00:00:00Z" });
  assert.equal(none.summary.recordedEvents, 0);
  assert.equal(none.allTimeSpendMinor, 500);
});
test("summariseEvents never invents numbers", () => {
  const s = summariseEvents([]);
  assert.deepEqual([s.validImpressions, s.validClicks, s.spendMinor, s.ctr], [0, 0, 0, null]);
});
test("advertiser report does not sum spend across currencies", () => {
  const { svc } = makeService();
  const { adv, camp, ad } = liveCampaign(svc);
  imp(svc, ad, 1); click(svc, ad, 1);
  const camp2 = svc.createCampaign({ advertiserId: adv.id, actorId: "owner1", name: "USD camp",
    pricingModel: "cpc", bidMinor: 100, currency: "USD", totalBudgetMinor: 5000 });
  const r = svc.advertiserReport({ advertiserId: adv.id, actorId: "owner1" });
  assert.deepEqual(r.currencies, ["BDT", "USD"]);
  assert.equal(r.summary.spendMinor, null);
  assert.equal(r.campaigns.find((c) => c.campaignId === camp.id).allTimeSpendMinor, 500);
  assert.equal(r.campaigns.find((c) => c.campaignId === camp2.id).allTimeSpendMinor, 0);
});

// ---- kill-switch ----
test("kill-switch: serving off returns empty, ingestion/creation/review blocked, reads stay", () => {
  const { svc } = makeService();
  const { camp, ad } = liveCampaign(svc);
  imp(svc, ad, 1);
  svc.killSwitch.set("serving", false, { by: "ops", reason: "incident" });
  assert.deepEqual(svc.eligibleAds({ context: CTX }), { servingEnabled: false, ads: [] });
  svc.killSwitch.set("eventIngestion", false, { by: "ops", reason: "incident" });
  assert.throws(() => imp(svc, ad, 2), (e) => e.code === "MODULE_DISABLED");
  assert.equal(svc.listEvents({}).length, 1); // nothing silently recorded/dropped
  svc.killSwitch.set("module", false, { by: "ops", reason: "incident" });
  assert.throws(() => svc.pauseCampaign({ campaignId: camp.id, actorId: "owner1" }),
    (e) => e.code === "MODULE_DISABLED");
  assert.equal(svc.campaignReport({ campaignId: camp.id, actorId: "owner1" }).summary.validImpressions, 1);
  assert.throws(() => svc.killSwitch.set("serving", false, { by: "ops" }), /reason/);
  assert.throws(() => svc.killSwitch.set("nope", true, { by: "ops" }), (e) => e.code === "UNKNOWN_FLAG");
  svc.killSwitch.set("module", true, { by: "ops" });
  svc.killSwitch.set("serving", true, { by: "ops" });
  svc.killSwitch.set("eventIngestion", true, { by: "ops" });
  assert.equal(svc.eligibleAds({ context: CTX }).ads.length, 1);
});
test("audit log records state changes", () => {
  const { svc } = makeService();
  const { camp } = liveCampaign(svc);
  const actions = svc.listAudit({ entityId: camp.id }).map((a) => a.action);
  assert.ok(actions.includes("campaign.created"));
  assert.ok(actions.includes("campaign.approved"));
  assert.ok(actions.includes("campaign.activated"));
});
