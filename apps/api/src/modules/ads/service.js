import { randomUUID, createHash } from "node:crypto";
import { fail } from "./errors.js";
import { KillSwitch } from "./kill-switch.js";
import { validateTargeting, validateContext, targetingMatches } from "./targeting.js";
import { hashKey, validateFraudConfig, countInWindow } from "./fraud.js";
import { reqString, optString, minorUnits, currency as validateCurrency, httpsUrl, isoDate, positiveInt } from "./validation.js";
import { summariseEvents, groupByDay, groupByAd } from "./reporting.js";

export const ADVERTISER_STATUSES = Object.freeze(["active", "suspended"]);
export const CAMPAIGN_STATUSES = Object.freeze([
  "draft", "pending_review", "approved", "rejected", "active", "paused",
  "suspended", "completed", "archived",
]);
export const AD_STATUSES = Object.freeze([
  "draft", "pending_review", "approved", "rejected", "paused", "suspended", "archived",
]);
/** cpc = pay per valid click, cpi = pay per valid impression. The bid is the
 *  exact price per billable event (integer minor units); there is no auction
 *  and no modelled pricing. CPM is deliberately unsupported rather than
 *  faked with fractional minor units. */
export const PRICING_MODELS = Object.freeze(["cpc", "cpi"]);

const clone = (v) => structuredClone(v);

/**
 * In-memory reference implementation. The parent app must wire HTTP routes,
 * authentication (actorId/reviewerId/isOps are inputs, not proof of identity
 * or role), advertiser payment/funding (a budget cap here is a cap, not
 * collected money), and persistence via migrations/. Nothing here claims a
 * live ad network, real traffic, or collected payment.
 */
export class AdsService {
  constructor({
    now = () => new Date().toISOString(),
    idGen = (prefix) => `${prefix}_${randomUUID()}`,
    killSwitch = new KillSwitch({ now }),
    fraud = {},
    limits = {},
  } = {}) {
    this.now = now;
    this.idGen = idGen;
    this.killSwitch = killSwitch;
    this.fraud = validateFraudConfig(fraud);
    this.limits = {
      maxCampaignsPerAdvertiser: limits.maxCampaignsPerAdvertiser ?? 100,
      maxAdsPerCampaign: limits.maxAdsPerCampaign ?? 50,
    };
    for (const [k, v] of Object.entries(this.limits)) {
      if (!Number.isSafeInteger(v) || v < 1) fail("VALIDATION", `limit ${k} must be a positive integer`);
    }
    this.advertisers = new Map();
    this.campaigns = new Map();
    this.ads = new Map();
    this.events = [];               // recorded events, internal shape (hashes kept)
    this.eventsByClientId = new Map();
    this.audit = [];
  }

  // ---------- helpers ----------
  #audit(actorId, action, entityKind, entityId, detail = {}) {
    this.audit.push({ id: this.idGen("audit"), actorId, action, entityKind, entityId, detail, at: this.now() });
  }
  listAudit({ entityId = null } = {}) {
    return clone(entityId ? this.audit.filter((a) => a.entityId === entityId) : this.audit);
  }
  #advertiser(id) {
    const a = this.advertisers.get(id);
    if (!a) fail("NOT_FOUND", `advertiser not found: ${id}`);
    return a;
  }
  #campaign(id) {
    const c = this.campaigns.get(id);
    if (!c) fail("NOT_FOUND", `campaign not found: ${id}`);
    return c;
  }
  #ad(id) {
    const a = this.ads.get(id);
    if (!a) fail("NOT_FOUND", `ad not found: ${id}`);
    return a;
  }
  #assertOwner(advertiser, actorId) {
    if (!actorId) fail("ACTOR_REQUIRED", "actorId is required");
    if (advertiser.ownerId !== actorId) fail("FORBIDDEN", "actor does not own this advertiser");
  }
  #spendMinor(campaignId, day = null) {
    let total = 0;
    for (const e of this.events) {
      if (e.campaignId === campaignId && e.billable && (!day || e.at.slice(0, 10) === day)) total += e.costMinor;
    }
    return total;
  }
  #campaignView(c) {
    const spendMinor = this.#spendMinor(c.id);
    return { ...clone(c), spendMinor, remainingMinor: c.totalBudgetMinor - spendMinor };
  }
  #publicEvent(e) {
    const { viewerHash, ipHash, fingerprint, ...pub } = e;
    return clone(pub);
  }
  #transition(entity, allowed, to, kind) {
    if (!allowed.includes(entity.status)) {
      fail("INVALID_STATE", `${kind} in status ${entity.status} cannot become ${to}`);
    }
    entity.status = to;
    entity.updatedAt = this.now();
  }

  // ---------- advertisers ----------
  createAdvertiser({ ownerId, name, contactEmail = null } = {}) {
    this.killSwitch.assertEnabled("campaignCreation");
    const adv = {
      id: this.idGen("adv"),
      ownerId: reqString(ownerId, "ownerId", { max: 128 }),
      name: reqString(name, "name", { min: 2, max: 100 }),
      contactEmail: optString(contactEmail, "contactEmail", { max: 254 }),
      status: "active", suspendedReason: null,
      createdAt: this.now(), updatedAt: this.now(),
    };
    if (adv.contactEmail && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(adv.contactEmail)) {
      fail("VALIDATION", "contactEmail must be an email address");
    }
    this.advertisers.set(adv.id, adv);
    this.#audit(ownerId, "advertiser.created", "advertiser", adv.id);
    return clone(adv);
  }
  getAdvertiser(id) { return clone(this.#advertiser(id)); }
  suspendAdvertiser({ advertiserId, by, reason } = {}) {
    this.killSwitch.assertEnabled("module");
    if (!by) fail("ACTOR_REQUIRED", "by is required");
    const adv = this.#advertiser(advertiserId);
    this.#transition(adv, ["active"], "suspended", "advertiser");
    adv.suspendedReason = reqString(reason, "reason", { max: 500 });
    this.#audit(by, "advertiser.suspended", "advertiser", adv.id, { reason: adv.suspendedReason });
    return clone(adv);
  }
  reinstateAdvertiser({ advertiserId, by } = {}) {
    this.killSwitch.assertEnabled("module");
    if (!by) fail("ACTOR_REQUIRED", "by is required");
    const adv = this.#advertiser(advertiserId);
    this.#transition(adv, ["suspended"], "active", "advertiser");
    adv.suspendedReason = null;
    this.#audit(by, "advertiser.reinstated", "advertiser", adv.id);
    return clone(adv);
  }

  // ---------- campaigns ----------
  #validateCampaignFields(input, base = {}) {
    const out = { ...base };
    if (input.name !== undefined) out.name = reqString(input.name, "name", { min: 2, max: 120 });
    if (input.pricingModel !== undefined) {
      if (!PRICING_MODELS.includes(input.pricingModel)) fail("VALIDATION", `pricingModel must be one of ${PRICING_MODELS.join(", ")}`);
      out.pricingModel = input.pricingModel;
    }
    if (input.bidMinor !== undefined) out.bidMinor = minorUnits(input.bidMinor, "bidMinor");
    if (input.totalBudgetMinor !== undefined) out.totalBudgetMinor = minorUnits(input.totalBudgetMinor, "totalBudgetMinor");
    if (input.dailyBudgetMinor !== undefined) {
      out.dailyBudgetMinor = input.dailyBudgetMinor === null ? null : minorUnits(input.dailyBudgetMinor, "dailyBudgetMinor");
    }
    if (input.startsAt !== undefined) out.startsAt = isoDate(input.startsAt, "startsAt");
    if (input.endsAt !== undefined) out.endsAt = isoDate(input.endsAt, "endsAt");
    if (input.targeting !== undefined) out.targeting = validateTargeting(input.targeting);
    if (input.frequencyCapPerDay !== undefined) {
      out.frequencyCapPerDay = input.frequencyCapPerDay === null
        ? null : positiveInt(input.frequencyCapPerDay, "frequencyCapPerDay", { max: 1000 });
    }
    if (out.dailyBudgetMinor !== null && out.dailyBudgetMinor !== undefined
        && out.totalBudgetMinor !== undefined && out.dailyBudgetMinor > out.totalBudgetMinor) {
      fail("VALIDATION", "dailyBudgetMinor cannot exceed totalBudgetMinor");
    }
    if (out.bidMinor !== undefined && out.totalBudgetMinor !== undefined && out.bidMinor > out.totalBudgetMinor) {
      fail("VALIDATION", "bidMinor cannot exceed totalBudgetMinor");
    }
    if (out.startsAt && out.endsAt && out.startsAt >= out.endsAt) {
      fail("VALIDATION", "startsAt must be before endsAt");
    }
    return out;
  }

  createCampaign(input = {}) {
    this.killSwitch.assertEnabled("campaignCreation");
    const adv = this.#advertiser(input.advertiserId);
    this.#assertOwner(adv, input.actorId);
    if (adv.status !== "active") fail("INVALID_STATE", "suspended advertiser cannot create campaigns");
    const count = [...this.campaigns.values()].filter((c) => c.advertiserId === adv.id && c.status !== "archived").length;
    if (count >= this.limits.maxCampaignsPerAdvertiser) fail("LIMIT_EXCEEDED", "campaign limit reached for advertiser");
    const fields = this.#validateCampaignFields({
      targeting: {}, dailyBudgetMinor: null, startsAt: null, endsAt: null, frequencyCapPerDay: null, ...input,
    });
    for (const f of ["name", "pricingModel", "bidMinor", "totalBudgetMinor"]) {
      if (fields[f] === undefined) fail("VALIDATION", `${f} is required`);
    }
    const campaign = {
      id: this.idGen("camp"), advertiserId: adv.id,
      ...fields,
      currency: validateCurrency(input.currency),
      status: "draft",
      submittedAt: null, reviewedBy: null, reviewedAt: null, reviewReason: null,
      suspendedFrom: null, completedReason: null,
      createdAt: this.now(), updatedAt: this.now(),
    };
    this.campaigns.set(campaign.id, campaign);
    this.#audit(input.actorId, "campaign.created", "campaign", campaign.id);
    return this.#campaignView(campaign);
  }

  getCampaign(id) { return this.#campaignView(this.#campaign(id)); }
  listCampaigns({ advertiserId } = {}) {
    return [...this.campaigns.values()]
      .filter((c) => !advertiserId || c.advertiserId === advertiserId)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
      .map((c) => this.#campaignView(c));
  }

  updateCampaign({ campaignId, actorId, ...patch } = {}) {
    this.killSwitch.assertEnabled("module");
    const c = this.#campaign(campaignId);
    this.#assertOwner(this.#advertiser(c.advertiserId), actorId);
    if (["archived", "completed", "suspended", "pending_review"].includes(c.status)) {
      fail("INVALID_STATE", `campaign in status ${c.status} cannot be edited`);
    }
    if (patch.currency !== undefined && validateCurrency(patch.currency) !== c.currency) {
      fail("VALIDATION", "currency is immutable after campaign creation");
    }
    const allowed = ["name", "pricingModel", "bidMinor", "totalBudgetMinor", "dailyBudgetMinor",
      "startsAt", "endsAt", "targeting", "frequencyCapPerDay", "currency"];
    for (const k of Object.keys(patch)) if (!allowed.includes(k)) fail("VALIDATION", `unknown campaign field: ${k}`);
    const next = this.#validateCampaignFields(patch, c);
    const spent = this.#spendMinor(c.id);
    if (next.totalBudgetMinor < spent) fail("VALIDATION", "totalBudgetMinor cannot be below amount already spent");
    const budgetOnly = Object.keys(patch).every((k) => ["totalBudgetMinor", "dailyBudgetMinor"].includes(k));
    Object.assign(c, next, { updatedAt: this.now() });
    // Material changes to an already-approved campaign go back through review;
    // serving stops until re-approved. Budget-cap changes alone do not.
    if (!budgetOnly && ["approved", "active", "paused"].includes(c.status)) {
      c.status = "pending_review";
      c.submittedAt = this.now(); c.reviewedBy = null; c.reviewedAt = null; c.reviewReason = null;
    }
    this.#audit(actorId, "campaign.updated", "campaign", c.id, { fields: Object.keys(patch), status: c.status });
    return this.#campaignView(c);
  }

  /** Submit campaign and its draft/rejected ads to the review queue together. */
  submitForReview({ campaignId, actorId } = {}) {
    this.killSwitch.assertEnabled("module");
    const c = this.#campaign(campaignId);
    const adv = this.#advertiser(c.advertiserId);
    this.#assertOwner(adv, actorId);
    if (adv.status !== "active") fail("INVALID_STATE", "suspended advertiser cannot submit campaigns");
    const ads = [...this.ads.values()].filter((a) => a.campaignId === c.id && a.status !== "archived");
    if (!ads.length) fail("VALIDATION", "campaign needs at least one ad before review");
    this.#transition(c, ["draft", "rejected"], "pending_review", "campaign");
    c.submittedAt = this.now(); c.reviewedBy = null; c.reviewedAt = null; c.reviewReason = null;
    const submittedAds = [];
    for (const ad of ads) {
      if (["draft", "rejected"].includes(ad.status)) {
        ad.status = "pending_review"; ad.submittedAt = this.now();
        ad.reviewedBy = null; ad.reviewedAt = null; ad.reviewReason = null; ad.updatedAt = this.now();
        submittedAds.push(ad.id);
      }
    }
    this.#audit(actorId, "campaign.submitted_for_review", "campaign", c.id, { submittedAds });
    return { campaign: this.#campaignView(c), submittedAdIds: submittedAds };
  }

  activateCampaign({ campaignId, actorId } = {}) {
    this.killSwitch.assertEnabled("module");
    const c = this.#campaign(campaignId);
    const adv = this.#advertiser(c.advertiserId);
    this.#assertOwner(adv, actorId);
    if (adv.status !== "active") fail("INVALID_STATE", "suspended advertiser's campaigns cannot activate");
    if (![...this.ads.values()].some((a) => a.campaignId === c.id && a.status === "approved")) {
      fail("INVALID_STATE", "campaign needs at least one approved ad to activate");
    }
    if (this.#spendMinor(c.id) >= c.totalBudgetMinor) fail("INVALID_STATE", "campaign budget already exhausted");
    if (c.endsAt && this.now() >= c.endsAt) fail("INVALID_STATE", "campaign end date has passed");
    this.#transition(c, ["approved", "paused"], "active", "campaign");
    this.#audit(actorId, "campaign.activated", "campaign", c.id);
    return this.#campaignView(c);
  }
  pauseCampaign({ campaignId, actorId } = {}) {
    this.killSwitch.assertEnabled("module");
    const c = this.#campaign(campaignId);
    this.#assertOwner(this.#advertiser(c.advertiserId), actorId);
    this.#transition(c, ["active"], "paused", "campaign");
    this.#audit(actorId, "campaign.paused", "campaign", c.id);
    return this.#campaignView(c);
  }
  completeCampaign({ campaignId, actorId } = {}) {
    this.killSwitch.assertEnabled("module");
    const c = this.#campaign(campaignId);
    this.#assertOwner(this.#advertiser(c.advertiserId), actorId);
    this.#transition(c, ["approved", "active", "paused"], "completed", "campaign");
    c.completedReason = "manual";
    this.#audit(actorId, "campaign.completed", "campaign", c.id);
    return this.#campaignView(c);
  }
  archiveCampaign({ campaignId, actorId } = {}) {
    this.killSwitch.assertEnabled("module");
    const c = this.#campaign(campaignId);
    this.#assertOwner(this.#advertiser(c.advertiserId), actorId);
    this.#transition(c, ["draft", "rejected", "paused", "completed"], "archived", "campaign");
    this.#audit(actorId, "campaign.archived", "campaign", c.id);
    return this.#campaignView(c);
  }
  suspendCampaign({ campaignId, by, reason } = {}) {
    this.killSwitch.assertEnabled("module");
    if (!by) fail("ACTOR_REQUIRED", "by is required");
    const c = this.#campaign(campaignId);
    if (["archived", "completed", "suspended"].includes(c.status)) {
      fail("INVALID_STATE", `campaign in status ${c.status} cannot be suspended`);
    }
    c.suspendedFrom = c.status;
    c.status = "suspended"; c.updatedAt = this.now();
    const r = reqString(reason, "reason", { max: 500 });
    this.#audit(by, "campaign.suspended", "campaign", c.id, { reason: r, from: c.suspendedFrom });
    return this.#campaignView(c);
  }
  reinstateCampaign({ campaignId, by } = {}) {
    this.killSwitch.assertEnabled("module");
    if (!by) fail("ACTOR_REQUIRED", "by is required");
    const c = this.#campaign(campaignId);
    this.#transition(c, ["suspended"], "paused", "campaign");
    // Never auto-resume serving: reinstated campaigns land in paused (or back
    // to draft if they had never been approved) for the owner to re-activate.
    if (["draft", "rejected", "pending_review"].includes(c.suspendedFrom)) c.status = c.suspendedFrom;
    c.suspendedFrom = null;
    this.#audit(by, "campaign.reinstated", "campaign", c.id, { status: c.status });
    return this.#campaignView(c);
  }

  // ---------- ads ----------
  createAd({ campaignId, actorId, headline, body = null, destinationUrl } = {}) {
    this.killSwitch.assertEnabled("campaignCreation");
    const c = this.#campaign(campaignId);
    this.#assertOwner(this.#advertiser(c.advertiserId), actorId);
    if (["archived", "completed", "suspended"].includes(c.status)) {
      fail("INVALID_STATE", `cannot add ads to a ${c.status} campaign`);
    }
    const count = [...this.ads.values()].filter((a) => a.campaignId === c.id && a.status !== "archived").length;
    if (count >= this.limits.maxAdsPerCampaign) fail("LIMIT_EXCEEDED", "ad limit reached for campaign");
    const ad = {
      id: this.idGen("ad"), campaignId: c.id, advertiserId: c.advertiserId,
      headline: reqString(headline, "headline", { min: 2, max: 90 }),
      body: optString(body, "body", { max: 280 }),
      destinationUrl: httpsUrl(destinationUrl),
      status: "draft",
      submittedAt: null, reviewedBy: null, reviewedAt: null, reviewReason: null,
      createdAt: this.now(), updatedAt: this.now(),
    };
    this.ads.set(ad.id, ad);
    this.#audit(actorId, "ad.created", "ad", ad.id, { campaignId: c.id });
    return clone(ad);
  }
  getAd(id) { return clone(this.#ad(id)); }
  listAds({ campaignId } = {}) {
    return [...this.ads.values()]
      .filter((a) => !campaignId || a.campaignId === campaignId)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
      .map(clone);
  }
  updateAd({ adId, actorId, ...patch } = {}) {
    this.killSwitch.assertEnabled("module");
    const ad = this.#ad(adId);
    this.#assertOwner(this.#advertiser(ad.advertiserId), actorId);
    if (["archived", "suspended", "pending_review"].includes(ad.status)) {
      fail("INVALID_STATE", `ad in status ${ad.status} cannot be edited`);
    }
    for (const k of Object.keys(patch)) {
      if (!["headline", "body", "destinationUrl"].includes(k)) fail("VALIDATION", `unknown ad field: ${k}`);
    }
    if (patch.headline !== undefined) ad.headline = reqString(patch.headline, "headline", { min: 2, max: 90 });
    if (patch.body !== undefined) ad.body = optString(patch.body, "body", { max: 280 });
    if (patch.destinationUrl !== undefined) ad.destinationUrl = httpsUrl(patch.destinationUrl);
    // Editing approved creative sends it back through review.
    if (["approved", "paused"].includes(ad.status)) {
      ad.status = "pending_review"; ad.submittedAt = this.now();
      ad.reviewedBy = null; ad.reviewedAt = null; ad.reviewReason = null;
    }
    ad.updatedAt = this.now();
    this.#audit(actorId, "ad.updated", "ad", ad.id, { fields: Object.keys(patch), status: ad.status });
    return clone(ad);
  }
  submitAd({ adId, actorId } = {}) {
    this.killSwitch.assertEnabled("module");
    const ad = this.#ad(adId);
    this.#assertOwner(this.#advertiser(ad.advertiserId), actorId);
    this.#transition(ad, ["draft", "rejected"], "pending_review", "ad");
    ad.submittedAt = this.now(); ad.reviewedBy = null; ad.reviewedAt = null; ad.reviewReason = null;
    this.#audit(actorId, "ad.submitted_for_review", "ad", ad.id);
    return clone(ad);
  }
  pauseAd({ adId, actorId } = {}) {
    this.killSwitch.assertEnabled("module");
    const ad = this.#ad(adId);
    this.#assertOwner(this.#advertiser(ad.advertiserId), actorId);
    this.#transition(ad, ["approved"], "paused", "ad");
    this.#audit(actorId, "ad.paused", "ad", ad.id);
    return clone(ad);
  }
  resumeAd({ adId, actorId } = {}) {
    this.killSwitch.assertEnabled("module");
    const ad = this.#ad(adId);
    this.#assertOwner(this.#advertiser(ad.advertiserId), actorId);
    this.#transition(ad, ["paused"], "approved", "ad");
    this.#audit(actorId, "ad.resumed", "ad", ad.id);
    return clone(ad);
  }
  archiveAd({ adId, actorId } = {}) {
    this.killSwitch.assertEnabled("module");
    const ad = this.#ad(adId);
    this.#assertOwner(this.#advertiser(ad.advertiserId), actorId);
    this.#transition(ad, ["draft", "rejected", "paused", "approved"], "archived", "ad");
    this.#audit(actorId, "ad.archived", "ad", ad.id);
    return clone(ad);
  }
  suspendAd({ adId, by, reason } = {}) {
    this.killSwitch.assertEnabled("module");
    if (!by) fail("ACTOR_REQUIRED", "by is required");
    const ad = this.#ad(adId);
    if (["archived", "suspended"].includes(ad.status)) fail("INVALID_STATE", `ad in status ${ad.status} cannot be suspended`);
    ad.status = "suspended"; ad.updatedAt = this.now();
    const r = reqString(reason, "reason", { max: 500 });
    this.#audit(by, "ad.suspended", "ad", ad.id, { reason: r });
    return clone(ad);
  }

  // ---------- review queue ----------
  listReviewQueue() {
    const items = [];
    for (const c of this.campaigns.values()) {
      if (c.status === "pending_review") {
        items.push({ kind: "campaign", id: c.id, campaignId: c.id, advertiserId: c.advertiserId,
          submittedAt: c.submittedAt, name: c.name, targeting: clone(c.targeting) });
      }
    }
    for (const a of this.ads.values()) {
      if (a.status === "pending_review") {
        items.push({ kind: "ad", id: a.id, campaignId: a.campaignId, advertiserId: a.advertiserId,
          submittedAt: a.submittedAt, headline: a.headline, destinationUrl: a.destinationUrl });
      }
    }
    return items.sort((x, y) => (x.submittedAt ?? "").localeCompare(y.submittedAt ?? "") || x.id.localeCompare(y.id));
  }
  #review(entity, kind, { reviewerId, decision, reason }) {
    this.killSwitch.assertEnabled("review");
    if (!reviewerId) fail("ACTOR_REQUIRED", "reviewerId is required");
    if (!["approve", "reject"].includes(decision)) fail("VALIDATION", "decision must be approve or reject");
    const adv = this.#advertiser(entity.advertiserId);
    if (adv.ownerId === reviewerId) fail("FORBIDDEN", "advertiser owner cannot review their own submission");
    if (entity.status !== "pending_review") fail("INVALID_STATE", `${kind} is not pending review (status ${entity.status})`);
    if (decision === "reject") entity.reviewReason = reqString(reason, "reason", { max: 500 });
    else entity.reviewReason = optString(reason, "reason", { max: 500 });
    entity.status = decision === "approve" ? "approved" : "rejected";
    entity.reviewedBy = reviewerId; entity.reviewedAt = this.now(); entity.updatedAt = this.now();
    this.#audit(reviewerId, `${kind}.${entity.status}`, kind, entity.id, { reason: entity.reviewReason });
  }
  reviewCampaign({ campaignId, ...rest } = {}) {
    const c = this.#campaign(campaignId);
    this.#review(c, "campaign", rest);
    return this.#campaignView(c);
  }
  reviewAd({ adId, ...rest } = {}) {
    const ad = this.#ad(adId);
    this.#review(ad, "ad", rest);
    return clone(ad);
  }

  // ---------- serving ----------
  #withinSchedule(c, atIso) {
    if (c.startsAt && atIso < c.startsAt) return false;
    if (c.endsAt && atIso >= c.endsAt) return false;
    return true;
  }
  #budgetAllows(c, atIso) {
    const spent = this.#spendMinor(c.id);
    if (spent >= c.totalBudgetMinor) return false;
    if (c.pricingModel === "cpi" && spent + c.bidMinor > c.totalBudgetMinor) return false;
    if (c.dailyBudgetMinor !== null) {
      const daySpent = this.#spendMinor(c.id, atIso.slice(0, 10));
      if (daySpent >= c.dailyBudgetMinor) return false;
      if (c.pricingModel === "cpi" && daySpent + c.bidMinor > c.dailyBudgetMinor) return false;
    }
    return true;
  }
  /**
   * Eligible ads for a context. Deterministic creation order — no auction,
   * no quality score, no invented ranking. Empty result is a real empty
   * result, never backfilled with house/fake ads.
   */
  eligibleAds({ context = {}, limit = 10 } = {}) {
    const ctx = validateContext(context);
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 50) fail("VALIDATION", "limit must be an integer 1-50");
    if (!this.killSwitch.isEnabled("serving")) return { servingEnabled: false, ads: [] };
    const at = this.now();
    const out = [];
    const ads = [...this.ads.values()]
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
    for (const ad of ads) {
      if (out.length >= limit) break;
      if (ad.status !== "approved") continue;
      const c = this.campaigns.get(ad.campaignId);
      const adv = this.advertisers.get(ad.advertiserId);
      if (!c || c.status !== "active" || !adv || adv.status !== "active") continue;
      if (!this.#withinSchedule(c, at) || !this.#budgetAllows(c, at)) continue;
      if (!targetingMatches(c.targeting, ctx)) continue;
      out.push({ adId: ad.id, campaignId: c.id, advertiserId: adv.id,
        headline: ad.headline, body: ad.body, destinationUrl: ad.destinationUrl });
    }
    return { servingEnabled: true, ads: out };
  }

  // ---------- events ----------
  recordImpression(input = {}) { return this.recordEvent({ ...input, type: "impression" }); }
  recordClick(input = {}) { return this.recordEvent({ ...input, type: "click" }); }

  /**
   * Record one impression/click at server time (client timestamps are never
   * trusted). Outcomes:
   *  - idempotent redelivery of the same client eventId + payload returns the
   *    original record with duplicateDelivery:true and records nothing new;
   *    same eventId with a different payload is EVENT_ID_CONFLICT.
   *  - status 'duplicate': same viewer+ad+type inside the dedupe window.
   *  - status 'invalid' + invalidReason: bot, self-traffic, not serving,
   *    targeting mismatch, click without a prior valid impression, frequency
   *    cap, velocity limit, or budget cap. Recorded, never billable.
   *  - status 'valid': billable only when the type matches the pricing model.
   */
  recordEvent(input = {}) {
    this.killSwitch.assertEnabled("eventIngestion");
    const { eventId, type, adId } = input;
    if (!["impression", "click"].includes(type)) fail("VALIDATION", "type must be impression or click");
    const clientEventId = reqString(eventId, "eventId", { min: 8, max: 128 });
    const ad = this.#ad(adId);
    const campaign = this.#campaign(ad.campaignId);
    const adv = this.#advertiser(ad.advertiserId);
    const viewerHash = hashKey(input.viewerKey, "viewerKey");
    const ipHash = input.ipKey === undefined || input.ipKey === null ? null : hashKey(input.ipKey, "ipKey");
    const ctx = input.context === undefined ? null : validateContext(input.context);
    if (type === "impression" && ctx === null) fail("VALIDATION", "impression requires a context");
    const impressionEventId = input.impressionEventId ?? null;

    const fingerprint = createHash("sha256")
      .update([type, ad.id, viewerHash, impressionEventId ?? ""].join("|")).digest("hex");
    const prior = this.eventsByClientId.get(clientEventId);
    if (prior) {
      if (prior.fingerprint !== fingerprint) fail("EVENT_ID_CONFLICT", "eventId already used with a different payload");
      return { ...this.#publicEvent(prior), duplicateDelivery: true };
    }

    const at = this.now();
    const atMs = Date.parse(at);
    const day = at.slice(0, 10);
    let status = "valid";
    let invalidReason = null;
    const invalidate = (reason) => { status = "invalid"; invalidReason = reason; };

    // Dedupe window against the last valid event of same viewer+ad+type.
    const dedupeMs = type === "impression" ? this.fraud.impressionDedupeMs : this.fraud.clickDedupeMs;
    const isDuplicate = this.events.some((e) => e.status === "valid" && e.type === type
      && e.adId === ad.id && e.viewerHash === viewerHash
      && atMs - Date.parse(e.at) < dedupeMs && atMs >= Date.parse(e.at));

    if (input.isBot === true) invalidate("bot");
    else if (input.viewerUserId && input.viewerUserId === adv.ownerId) invalidate("self_traffic");
    else if (isDuplicate) { status = "duplicate"; invalidReason = "duplicate_window"; }
    else if (adv.status !== "active") invalidate("advertiser_suspended");
    else if (campaign.status !== "active") invalidate("campaign_not_active");
    else if (ad.status !== "approved") invalidate("ad_not_approved");
    else if (!this.#withinSchedule(campaign, at)) invalidate("outside_schedule");
    else if (type === "impression" && !targetingMatches(campaign.targeting, ctx)) invalidate("targeting_mismatch");
    else if (type === "click" && !this.#hasValidImpression(ad, viewerHash, impressionEventId, atMs)) {
      invalidate("no_valid_impression");
    } else if (type === "impression" && campaign.frequencyCapPerDay !== null
        && this.events.filter((e) => e.status === "valid" && e.type === "impression"
          && e.campaignId === campaign.id && e.viewerHash === viewerHash
          && e.at.slice(0, 10) === day).length >= campaign.frequencyCapPerDay) {
      invalidate("frequency_cap");
    } else if (this.#velocityExceeded(type, adv.id, viewerHash, ipHash, atMs)) {
      invalidate("velocity_exceeded");
    }

    const billableType = (campaign.pricingModel === "cpc" && type === "click")
      || (campaign.pricingModel === "cpi" && type === "impression");
    let billable = false;
    let costMinor = 0;
    if (status === "valid" && billableType) {
      if (this.#spendMinor(campaign.id) + campaign.bidMinor > campaign.totalBudgetMinor) {
        invalidate("budget_exhausted");
      } else if (campaign.dailyBudgetMinor !== null
          && this.#spendMinor(campaign.id, day) + campaign.bidMinor > campaign.dailyBudgetMinor) {
        invalidate("daily_budget_exhausted");
      } else {
        billable = true;
        costMinor = campaign.bidMinor;
      }
    }

    const event = {
      id: this.idGen("evt"), clientEventId, type,
      adId: ad.id, campaignId: campaign.id, advertiserId: adv.id,
      status, invalidReason, billable, costMinor,
      currency: campaign.currency,
      context: ctx, impressionEventId,
      viewerHash, ipHash, fingerprint,
      at,
    };
    this.events.push(event);
    this.eventsByClientId.set(clientEventId, event);

    if (billable && this.#spendMinor(campaign.id) >= campaign.totalBudgetMinor
        && campaign.status === "active") {
      campaign.status = "completed";
      campaign.completedReason = "budget_exhausted";
      campaign.updatedAt = this.now();
      this.#audit("system", "campaign.completed", "campaign", campaign.id, { reason: "budget_exhausted" });
    }
    return { ...this.#publicEvent(event), duplicateDelivery: false };
  }

  #hasValidImpression(ad, viewerHash, impressionEventId, atMs) {
    if (!impressionEventId) return false;
    const imp = this.eventsByClientId.get(impressionEventId)
      ?? this.events.find((e) => e.id === impressionEventId);
    if (!imp || imp.type !== "impression" || imp.status !== "valid") return false;
    if (imp.adId !== ad.id || imp.viewerHash !== viewerHash) return false;
    const age = atMs - Date.parse(imp.at);
    return age >= 0 && age <= this.fraud.clickImpressionWindowMs;
  }

  #velocityExceeded(type, advertiserId, viewerHash, ipHash, atMs) {
    const minute = 60_000;
    const mine = this.events.filter((e) => e.advertiserId === advertiserId && e.type === type && e.status !== "duplicate");
    const viewerTimes = mine.filter((e) => e.viewerHash === viewerHash).map((e) => Date.parse(e.at));
    const viewerLimit = type === "click"
      ? this.fraud.maxClicksPerViewerPerAdvertiserPerMinute
      : this.fraud.maxImpressionsPerViewerPerAdvertiserPerMinute;
    if (countInWindow(viewerTimes, atMs, minute) >= viewerLimit) return true;
    if (ipHash) {
      const ipTimes = mine.filter((e) => e.ipHash === ipHash).map((e) => Date.parse(e.at));
      const ipLimit = type === "click"
        ? this.fraud.maxClicksPerIpPerAdvertiserPerMinute
        : this.fraud.maxImpressionsPerIpPerAdvertiserPerMinute;
      if (countInWindow(ipTimes, atMs, minute) >= ipLimit) return true;
    }
    return false;
  }

  listEvents({ campaignId = null, adId = null, status = null, limit = 100 } = {}) {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000) fail("VALIDATION", "limit must be an integer 1-1000");
    return this.events
      .filter((e) => (!campaignId || e.campaignId === campaignId)
        && (!adId || e.adId === adId) && (!status || e.status === status))
      .slice(-limit)
      .map((e) => this.#publicEvent(e));
  }

  // ---------- reporting (recorded events only) ----------
  #report(events, { from, to }) {
    const fromIso = isoDate(from, "from");
    const toIso = isoDate(to, "to");
    if (fromIso && toIso && fromIso >= toIso) fail("VALIDATION", "from must be before to");
    const inPeriod = events.filter((e) => (!fromIso || e.at >= fromIso) && (!toIso || e.at < toIso));
    return {
      period: { from: fromIso, to: toIso },
      summary: summariseEvents(inPeriod),
      byDay: groupByDay(inPeriod),
      byAd: groupByAd(inPeriod),
    };
  }
  campaignReport({ campaignId, actorId, isOps = false, from = null, to = null } = {}) {
    const c = this.#campaign(campaignId);
    if (!isOps) this.#assertOwner(this.#advertiser(c.advertiserId), actorId);
    const spendMinor = this.#spendMinor(c.id);
    return {
      campaignId: c.id, advertiserId: c.advertiserId, status: c.status,
      currency: c.currency, pricingModel: c.pricingModel, bidMinor: c.bidMinor,
      totalBudgetMinor: c.totalBudgetMinor, dailyBudgetMinor: c.dailyBudgetMinor,
      allTimeSpendMinor: spendMinor, remainingMinor: c.totalBudgetMinor - spendMinor,
      ...this.#report(this.events.filter((e) => e.campaignId === c.id), { from, to }),
    };
  }
  advertiserReport({ advertiserId, actorId, isOps = false, from = null, to = null } = {}) {
    const adv = this.#advertiser(advertiserId);
    if (!isOps) this.#assertOwner(adv, actorId);
    const campaigns = [...this.campaigns.values()].filter((c) => c.advertiserId === adv.id);
    const report = {
      advertiserId: adv.id, status: adv.status,
      campaigns: campaigns.map((c) => ({
        campaignId: c.id, status: c.status, currency: c.currency,
        totalBudgetMinor: c.totalBudgetMinor,
        allTimeSpendMinor: this.#spendMinor(c.id),
        remainingMinor: c.totalBudgetMinor - this.#spendMinor(c.id),
      })),
      ...this.#report(this.events.filter((e) => e.advertiserId === adv.id), { from, to }),
    };
    // Spend across currencies is never summed into one number.
    const currencies = new Set(campaigns.map((c) => c.currency));
    if (currencies.size > 1) {
      report.summary = { ...report.summary, spendMinor: null };
      report.byDay = report.byDay.map((d) => ({ ...d, spendMinor: null }));
      report.byAd = report.byAd.map((a) => ({ ...a, spendMinor: null }));
    }
    report.currencies = [...currencies].sort();
    return report;
  }
}
