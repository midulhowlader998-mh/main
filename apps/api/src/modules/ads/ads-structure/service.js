// Ads structure (steps 516-520): clearly labelled advertising with an
// approval gate, honest impression/click counting and a payment port
// that is honestly unbound until the host connects a real collector.
//
// Architect decisions (step 516), enforced in code below:
// - An ad never pretends to be content: every serve response carries
//   isAd:true plus the mandatory label {bn:"বিজ্ঞাপন",en:"Advertisement"}
//   and the advertiser's name. There is no code path that serves an
//   unlabelled ad, and no house/fake ad backfill: an empty slot is an
//   honest empty result, so a failing ads path never breaks the page.
// - Children are never targeted and never served: targeting age bands
//   start at 18 (any younger band / child audience is rejected with
//   CHILD_TARGETING_FORBIDDEN), child-learning / exam / checkout /
//   login surfaces are ad-free by registry, and a viewer whose host-
//   declared audience is "child" or "unknown" is served nothing.
//   Targeting axes are only category, language and adult age band;
//   sensitive attributes are rejected, never stored, and no personal
//   data is ever handed to an advertiser (reports are counts only).
// - No fake impressions or clicks: serving only reserves a one-time
//   token (stored hashed, bound to tenant+viewer+campaign+placement,
//   expiring); an impression counts only when that token is confirmed,
//   once, by the same viewer. A click counts only against a confirmed
//   valid impression, once per impression. Duplicates and invalid
//   events are recorded with their reason and are never billable.
//   Reports count recorded events only; CTR is null (not 0) with no
//   valid impressions; there are no reach estimates or conversions.
// - Money is honest: budgets are integer-minor caps, not collected
//   money. Funding goes through an injected payment port; with no
//   port bound, funding and campaign start fail PAYMENT_NOT_BOUND
//   (503) instead of pretending payment happened. Spend can never
//   exceed the funded amount or the budget cap; an event that would
//   exceed either is recorded invalid, never partially charged.
// - Approval gate: draft -> pending_review -> approved/rejected ->
//   active <-> paused -> ended, plus reviewer suspension. A reviewer
//   cannot approve their own campaign; rejection needs a reason code.
//   Editing the creative of an approved/active campaign sends it back
//   to pending_review and stops serving until re-approved.
// - Tenant isolation: tenant/role/audience come only from the host
//   actor, never the body. Cross-tenant access is the same NOT_FOUND
//   as a missing record; platform_admin is global by role and its
//   report reads are audited. Viewer identity is stored only as a
//   tenant-scoped SHA-256 hash and never returned.
// - Explicit failure: audit-port failure blocks the state change,
//   idempotent create/fund/confirm/click, capacity caps refuse new
//   work instead of dropping records. Reference state is per-process
//   in memory; shared wiring, a real database and the payment
//   collector are the Coordinator's / host's. Customers 0, revenue 0,
//   pilot 0: no real advertising, traffic or income is claimed.
import { createHash, randomBytes } from "node:crypto";
import { fail } from "./errors.js";

export const AD_LABEL = Object.freeze(
  { bn: "বিজ্ঞাপন", en: "Advertisement" });

// Placement registry: where an ad may sit, and which surfaces are
// ad-free by policy (child learning first). Unknown placement keys
// are rejected, so a new surface cannot silently start showing ads.
export const PLACEMENTS = Object.freeze({
  home_feed: { adFree: false },
  course_catalogue: { adFree: false },
  search_results: { adFree: false },
  community_sidebar: { adFree: false },
  child_learning: { adFree: true },
  exam_session: { adFree: true },
  checkout: { adFree: true },
  login: { adFree: true },
});
export const AD_FREE_PLACEMENTS = Object.freeze(
  Object.keys(PLACEMENTS).filter((k) => PLACEMENTS[k].adFree));

export const CATEGORIES = Object.freeze([
  "education", "online_course", "ebook", "software", "saas", "app",
  "game", "digital_service", "physical_goods", "local_service",
  "event", "job_training",
]);
export const PROHIBITED_CATEGORIES = Object.freeze(
  ["gambling", "dating", "alcohol", "tobacco", "weapons", "adult"]);
export const AGE_BANDS = Object.freeze(
  ["18-24", "25-34", "35-44", "45-54", "55-60"]);
export const PRICING = Object.freeze(["cpc", "cpi"]);
export const REJECT_REASONS = Object.freeze([
  "misleading_claim", "prohibited_content", "broken_destination",
  "label_or_identity_unclear", "other_policy",
]);
export const REPORT_REASONS = Object.freeze([
  "misleading", "offensive", "broken_link", "not_relevant", "other",
]);
const SENSITIVE_KEYS = Object.freeze([
  "gender", "race", "ethnicity", "religion", "health", "disability",
  "politicalViews", "sexualOrientation", "income", "preciseLocation",
  "deviceFingerprint", "behaviourProfile", "behaviorProfile",
  "contactList", "emailList", "phoneList",
]);
const CHILD_VALUES = /^(child|children|teen|minor|under_?18|0-|1[0-7]-)/i;

const AUDIT_MESSAGES = {
  "ads.campaign_created": ["প্রচার তৈরি হয়েছে", "campaign created"],
  "ads.campaign_submitted": ["প্রচার পর্যালোচনায় গেছে",
    "campaign submitted for review"],
  "ads.campaign_approved": ["প্রচার অনুমোদিত হয়েছে", "campaign approved"],
  "ads.campaign_rejected": ["প্রচার প্রত্যাখ্যাত হয়েছে", "campaign rejected"],
  "ads.campaign_funded": ["প্রচারে অর্থ যুক্ত হয়েছে", "campaign funded"],
  "ads.campaign_started": ["প্রচার চালু হয়েছে", "campaign started"],
  "ads.campaign_paused": ["প্রচার বিরত আছে", "campaign paused"],
  "ads.campaign_ended": ["প্রচার শেষ হয়েছে", "campaign ended"],
  "ads.campaign_suspended": ["প্রচার স্থগিত হয়েছে", "campaign suspended"],
  "ads.creative_edited": ["বিজ্ঞাপনের বিষয় বদলেছে, আবার পর্যালোচনা হবে",
    "creative edited; re-review required"],
  "ads.serving_toggled": ["বিজ্ঞাপন পরিবেশনের অবস্থা বদলেছে",
    "ad serving state changed"],
  "ads.report_read": ["প্রতিবেদন দেখা হয়েছে", "report read"],
  "ads.ad_reported": ["বিজ্ঞাপন সম্পর্কে অভিযোগ এসেছে", "ad reported"],
  "ads.advertiser_hidden": ["বিজ্ঞাপনদাতা লুকানো হয়েছে",
    "advertiser hidden by viewer"],
};

const hash = (v) => createHash("sha256").update(String(v)).digest("hex");
const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const PII_RE = /[^\s@]+@[^\s@]+\.[^\s@]+|(?:\+?\d[\s-]?){9,}\d/;

function rejectExtra(obj, allowed) {
  for (const k of Object.keys(obj)) {
    if (!allowed.includes(k)) fail("VALIDATION_FAILED", { field: k });
  }
}
function reqString(v, field, max) {
  if (typeof v !== "string" || !v.trim() || v.length > max) {
    fail("VALIDATION_FAILED", { field });
  }
  return v.trim();
}
function reqMinor(v, field, { min = 1 } = {}) {
  if (!Number.isInteger(v) || v < min) fail("VALIDATION_FAILED", { field });
  return v;
}
function httpsUrl(v, field) {
  const s = reqString(v, field, 2048);
  let u;
  try { u = new URL(s); } catch { fail("VALIDATION_FAILED", { field }); }
  if (u.protocol !== "https:" || u.username || u.password ||
      !u.hostname.includes(".")) {
    fail("VALIDATION_FAILED", { field });
  }
  return s;
}
function cleanText(v, field, max) {
  const s = reqString(v, field, max);
  if (/<[^>]*>|javascript:|data:text/i.test(s)) {
    fail("VALIDATION_FAILED", { field });
  }
  return s;
}

export class AdsStructureService {
  #campaigns = new Map(); #tokens = new Map(); #events = [];
  #idem = new Map(); #hidden = new Set(); #audit = [];
  #now; #auditPort; #paymentPort; #maxCampaigns; #maxEvents;
  #tokenTtlMs; #dedupeMs; #seq = 0; #servingEnabled = true;

  constructor({ now = Date.now, auditPort = null, paymentPort = null,
    maxCampaigns = 10_000, maxEvents = 1_000_000,
    tokenTtlMs = 10 * 60_000, dedupeMs = 30_000 } = {}) {
    this.#now = now; this.#auditPort = auditPort;
    this.#paymentPort = paymentPort;
    this.#maxCampaigns = maxCampaigns; this.#maxEvents = maxEvents;
    this.#tokenTtlMs = tokenTtlMs; this.#dedupeMs = dedupeMs;
  }

  get campaignCount() { return this.#campaigns.size; }
  get eventCount() { return this.#events.length; }
  get paymentBound() { return this.#paymentPort !== null; }
  get servingEnabled() { return this.#servingEnabled; }
  get auditLog() {
    return this.#audit.map((e) => ({ ...e, messages: { ...e.messages } }));
  }

  async #recordAudit(entry) {
    const [bn, en] = AUDIT_MESSAGES[entry.action] ?? ["", ""];
    const full = { ...entry, messages: { bn, en },
      at: new Date(this.#now()).toISOString() };
    // Audit before commit: an unauditable state change must not happen.
    if (this.#auditPort) {
      try { await this.#auditPort.record({ ...full }); }
      catch { fail("SERVICE_UNAVAILABLE"); }
    }
    this.#audit.push(full);
    return full;
  }

  #requireActor(actor, roles) {
    if (!actor?.accountId) fail("UNAUTHENTICATED");
    if (!roles.includes(actor.role)) fail("FORBIDDEN");
    if (actor.role !== "platform_admin" && !actor.tenantId) {
      fail("VALIDATION_FAILED", { field: "tenant" });
    }
  }
  // Cross-tenant access is indistinguishable from a missing record.
  #visible(actor, id) {
    const c = this.#campaigns.get(id);
    if (!c) fail("NOT_FOUND");
    if (actor.role !== "platform_admin" && c.tenantId !== actor.tenantId) {
      fail("NOT_FOUND");
    }
    return c;
  }
  #own(actor, id) {
    const c = this.#visible(actor, id);
    if (c.advertiserId !== actor.accountId) fail("NOT_FOUND");
    return c;
  }
  #viewerHash(actor) {
    return hash(`${actor.tenantId}:${actor.accountId}`);
  }

  #validateTargeting(t) {
    if (t === undefined) return { categories: [], languages: [], ageBands: [] };
    if (!isObj(t)) fail("VALIDATION_FAILED", { field: "targeting" });
    for (const k of Object.keys(t)) {
      if (SENSITIVE_KEYS.includes(k)) fail("SENSITIVE_TARGETING_FORBIDDEN");
      if (!["categories", "languages", "ageBands", "audience"].includes(k)) {
        fail("VALIDATION_FAILED", { field: k });
      }
    }
    if (t.audience !== undefined) {
      if (CHILD_VALUES.test(String(t.audience))) {
        fail("CHILD_TARGETING_FORBIDDEN");
      }
      fail("VALIDATION_FAILED", { field: "audience" });
    }
    const list = (v, field, ok, bad) => {
      if (v === undefined) return [];
      if (!Array.isArray(v) || v.length > 20) {
        fail("VALIDATION_FAILED", { field });
      }
      const out = [...new Set(v)];
      for (const x of out) if (!ok(x)) bad(x);
      return out;
    };
    return {
      categories: list(t.categories, "categories",
        (x) => CATEGORIES.includes(x),
        (x) => fail(PROHIBITED_CATEGORIES.includes(x)
          ? "PROHIBITED_CATEGORY" : "VALIDATION_FAILED",
          { field: "categories" })),
      languages: list(t.languages, "languages",
        (x) => typeof x === "string" && /^[a-z]{2,3}$/.test(x),
        () => fail("VALIDATION_FAILED", { field: "languages" })),
      ageBands: list(t.ageBands, "ageBands",
        (x) => AGE_BANDS.includes(x),
        (x) => fail(CHILD_VALUES.test(String(x))
          ? "CHILD_TARGETING_FORBIDDEN" : "VALIDATION_FAILED",
          { field: "ageBands" })),
    };
  }

  #validateCreative(cr) {
    if (!isObj(cr)) fail("VALIDATION_FAILED", { field: "creative" });
    rejectExtra(cr, ["headline", "body", "destinationUrl", "imageUrl",
      "imageAlt", "advertiserName"]);
    const out = {
      headline: cleanText(cr.headline, "headline", 90),
      body: cr.body === undefined ? null : cleanText(cr.body, "body", 180),
      destinationUrl: httpsUrl(cr.destinationUrl, "destinationUrl"),
      advertiserName: cleanText(cr.advertiserName, "advertiserName", 80),
      imageUrl: null, imageAlt: null,
    };
    if (cr.imageUrl !== undefined && cr.imageUrl !== null) {
      out.imageUrl = httpsUrl(cr.imageUrl, "imageUrl");
      // An image ad without alt text is inaccessible; require it.
      out.imageAlt = cleanText(cr.imageAlt, "imageAlt", 160);
    }
    return out;
  }

  #view(c) {
    return {
      campaignId: c.id, status: c.status, category: c.category,
      pricing: c.pricing, currency: c.currency,
      creative: { ...c.creative }, creativeVersion: c.creativeVersion,
      targeting: { categories: [...c.targeting.categories],
        languages: [...c.targeting.languages],
        ageBands: [...c.targeting.ageBands] },
      placements: [...c.placements],
      budget: { totalMinor: c.totalMinor, dailyMinor: c.dailyMinor,
        bidMinor: c.bidMinor },
      fundedMinor: c.fundedMinor, spentMinor: c.spentMinor,
      paymentBound: this.paymentBound,
      fundingStatus: c.fundedMinor > 0 ? "funded" : "not_collected",
      rejectReason: c.rejectReason,
    };
  }

  async createCampaign(actor, input = {}) {
    this.#requireActor(actor, ["advertiser"]);
    if (!isObj(input)) fail("VALIDATION_FAILED");
    rejectExtra(input, ["category", "pricing", "currency", "creative",
      "targeting", "placements", "totalMinor", "dailyMinor", "bidMinor",
      "idempotencyKey"]);
    const key = reqString(input.idempotencyKey, "idempotencyKey", 128);
    const fingerprint = hash(JSON.stringify(input));
    const idemKey = `${actor.tenantId}:${actor.accountId}:create:${key}`;
    const prior = this.#idem.get(idemKey);
    if (prior) {
      if (prior.fingerprint !== fingerprint) fail("IDEMPOTENCY_CONFLICT");
      return this.#view(this.#campaigns.get(prior.campaignId));
    }
    if (PROHIBITED_CATEGORIES.includes(input.category)) {
      fail("PROHIBITED_CATEGORY");
    }
    if (!CATEGORIES.includes(input.category)) {
      fail("VALIDATION_FAILED", { field: "category" });
    }
    if (!PRICING.includes(input.pricing)) {
      fail("VALIDATION_FAILED", { field: "pricing" });
    }
    const currency = reqString(input.currency, "currency", 3);
    if (!/^[A-Z]{3}$/.test(currency)) {
      fail("VALIDATION_FAILED", { field: "currency" });
    }
    const totalMinor = reqMinor(input.totalMinor, "totalMinor");
    const bidMinor = reqMinor(input.bidMinor, "bidMinor");
    if (bidMinor > totalMinor) fail("VALIDATION_FAILED", { field: "bidMinor" });
    let dailyMinor = null;
    if (input.dailyMinor !== undefined && input.dailyMinor !== null) {
      dailyMinor = reqMinor(input.dailyMinor, "dailyMinor");
      if (dailyMinor > totalMinor) {
        fail("VALIDATION_FAILED", { field: "dailyMinor" });
      }
    }
    if (!Array.isArray(input.placements) || input.placements.length === 0 ||
        input.placements.length > 10) {
      fail("VALIDATION_FAILED", { field: "placements" });
    }
    const placements = [...new Set(input.placements)];
    for (const p of placements) {
      if (!PLACEMENTS[p]) fail("VALIDATION_FAILED", { field: "placements" });
      if (PLACEMENTS[p].adFree) {
        fail("VALIDATION_FAILED", { field: "placements" });
      }
    }
    const creative = this.#validateCreative(input.creative);
    const targeting = this.#validateTargeting(input.targeting);
    if (this.#campaigns.size >= this.#maxCampaigns) {
      fail("SERVICE_UNAVAILABLE");
    }
    const c = {
      id: `cmp_${++this.#seq}`, tenantId: actor.tenantId,
      advertiserId: actor.accountId, status: "draft",
      category: input.category, pricing: input.pricing, currency,
      creative, creativeVersion: 1, targeting, placements,
      totalMinor, dailyMinor, bidMinor,
      fundedMinor: 0, spentMinor: 0, rejectReason: null,
      createdSeq: this.#seq,
    };
    await this.#recordAudit({ action: "ads.campaign_created",
      actorId: actor.accountId, tenantId: actor.tenantId,
      campaignId: c.id });
    this.#campaigns.set(c.id, c);
    this.#idem.set(idemKey, { fingerprint, campaignId: c.id });
    return this.#view(c);
  }

  async submitForReview(actor, id) {
    this.#requireActor(actor, ["advertiser"]);
    const c = this.#own(actor, id);
    if (!["draft", "rejected"].includes(c.status)) fail("STATE_CONFLICT");
    await this.#recordAudit({ action: "ads.campaign_submitted",
      actorId: actor.accountId, tenantId: c.tenantId, campaignId: c.id });
    c.status = "pending_review"; c.rejectReason = null;
    return this.#view(c);
  }

  async editCreative(actor, id, input = {}) {
    this.#requireActor(actor, ["advertiser"]);
    const c = this.#own(actor, id);
    if (["ended", "suspended"].includes(c.status)) fail("STATE_CONFLICT");
    if (!isObj(input)) fail("VALIDATION_FAILED");
    rejectExtra(input, ["creative"]);
    const creative = this.#validateCreative(input.creative);
    await this.#recordAudit({ action: "ads.creative_edited",
      actorId: actor.accountId, tenantId: c.tenantId, campaignId: c.id });
    c.creative = creative; c.creativeVersion += 1;
    // Approved creative is what was reviewed; a change re-enters review
    // and stops serving until re-approved.
    if (["approved", "active", "paused"].includes(c.status)) {
      c.status = "pending_review";
    }
    return this.#view(c);
  }

  async review(actor, id, input = {}) {
    this.#requireActor(actor, ["ads_reviewer", "platform_admin"]);
    const c = this.#visible(actor, id);
    if (!isObj(input)) fail("VALIDATION_FAILED");
    rejectExtra(input, ["decision", "reason"]);
    if (c.advertiserId === actor.accountId) fail("FORBIDDEN");
    if (c.status !== "pending_review") fail("STATE_CONFLICT");
    if (input.decision === "reject") {
      if (!REJECT_REASONS.includes(input.reason)) {
        fail("VALIDATION_FAILED", { field: "reason" });
      }
      await this.#recordAudit({ action: "ads.campaign_rejected",
        actorId: actor.accountId, tenantId: c.tenantId, campaignId: c.id,
        reason: input.reason });
      c.status = "rejected"; c.rejectReason = input.reason;
    } else if (input.decision === "approve") {
      await this.#recordAudit({ action: "ads.campaign_approved",
        actorId: actor.accountId, tenantId: c.tenantId, campaignId: c.id });
      c.status = "approved"; c.rejectReason = null;
    } else {
      fail("VALIDATION_FAILED", { field: "decision" });
    }
    return this.#view(c);
  }

  async fundCampaign(actor, id, input = {}) {
    this.#requireActor(actor, ["advertiser"]);
    const c = this.#own(actor, id);
    if (!isObj(input)) fail("VALIDATION_FAILED");
    rejectExtra(input, ["amountMinor", "idempotencyKey"]);
    const amountMinor = reqMinor(input.amountMinor, "amountMinor");
    const key = reqString(input.idempotencyKey, "idempotencyKey", 128);
    const idemKey = `${c.tenantId}:${actor.accountId}:fund:${c.id}:${key}`;
    const prior = this.#idem.get(idemKey);
    if (prior) {
      if (prior.amountMinor !== amountMinor) fail("IDEMPOTENCY_CONFLICT");
      return this.#view(c);
    }
    if (["ended", "suspended", "rejected"].includes(c.status)) {
      fail("STATE_CONFLICT");
    }
    if (c.fundedMinor + amountMinor > c.totalMinor) {
      fail("VALIDATION_FAILED", { field: "amountMinor" });
    }
    // Unbound port: honest 503, no funded state is invented.
    if (!this.#paymentPort) fail("PAYMENT_NOT_BOUND");
    let receipt;
    try {
      receipt = await this.#paymentPort.charge({
        tenantId: c.tenantId, advertiserId: actor.accountId,
        campaignId: c.id, amountMinor, currency: c.currency,
        idempotencyKey: key,
      });
    } catch { fail("SERVICE_UNAVAILABLE"); }
    if (!receipt || receipt.status !== "collected" ||
        receipt.amountMinor !== amountMinor) {
      fail("SERVICE_UNAVAILABLE");
    }
    await this.#recordAudit({ action: "ads.campaign_funded",
      actorId: actor.accountId, tenantId: c.tenantId, campaignId: c.id,
      amountMinor });
    c.fundedMinor += amountMinor;
    this.#idem.set(idemKey, { amountMinor });
    return this.#view(c);
  }

  async setStatus(actor, id, action) {
    if (action === "suspend") {
      this.#requireActor(actor, ["ads_reviewer", "platform_admin"]);
      const c = this.#visible(actor, id);
      if (!["approved", "active", "paused", "pending_review"]
        .includes(c.status)) fail("STATE_CONFLICT");
      await this.#recordAudit({ action: "ads.campaign_suspended",
        actorId: actor.accountId, tenantId: c.tenantId, campaignId: c.id });
      c.status = "suspended";
      return this.#view(c);
    }
    this.#requireActor(actor, ["advertiser"]);
    const c = this.#own(actor, id);
    const transitions = {
      start: { from: ["approved", "paused"], to: "active",
        audit: "ads.campaign_started" },
      pause: { from: ["active"], to: "paused",
        audit: "ads.campaign_paused" },
      end: { from: ["draft", "approved", "active", "paused", "rejected"],
        to: "ended", audit: "ads.campaign_ended" },
    };
    const t = transitions[action];
    if (!t) fail("VALIDATION_FAILED", { field: "action" });
    if (!t.from.includes(c.status)) fail("STATE_CONFLICT");
    if (action === "start") {
      // No collected money, no serving: never run ads on a promise.
      if (!this.#paymentPort) fail("PAYMENT_NOT_BOUND");
      if (c.fundedMinor - c.spentMinor < c.bidMinor) {
        fail("STATE_CONFLICT");
      }
    }
    await this.#recordAudit({ action: t.audit,
      actorId: actor.accountId, tenantId: c.tenantId, campaignId: c.id });
    c.status = t.to;
    return this.#view(c);
  }

  async setServing(actor, input = {}) {
    this.#requireActor(actor, ["platform_admin"]);
    if (!isObj(input)) fail("VALIDATION_FAILED");
    rejectExtra(input, ["enabled", "reason"]);
    if (typeof input.enabled !== "boolean") {
      fail("VALIDATION_FAILED", { field: "enabled" });
    }
    const reason = reqString(input.reason, "reason", 280);
    if (PII_RE.test(reason)) fail("VALIDATION_FAILED", { field: "reason" });
    await this.#recordAudit({ action: "ads.serving_toggled",
      actorId: actor.accountId, tenantId: actor.tenantId ?? null,
      enabled: input.enabled, reason });
    this.#servingEnabled = input.enabled;
    return { servingEnabled: this.#servingEnabled };
  }

  listOwnCampaigns(actor) {
    this.#requireActor(actor, ["advertiser"]);
    return [...this.#campaigns.values()]
      .filter((c) => c.tenantId === actor.tenantId &&
        c.advertiserId === actor.accountId)
      .sort((a, b) => a.createdSeq - b.createdSeq)
      .map((c) => this.#view(c));
  }

  reviewQueue(actor) {
    this.#requireActor(actor, ["ads_reviewer", "platform_admin"]);
    return [...this.#campaigns.values()]
      .filter((c) => c.status === "pending_review" &&
        (actor.role === "platform_admin" || c.tenantId === actor.tenantId))
      .sort((a, b) => a.createdSeq - b.createdSeq)
      .map((c) => this.#view(c));
  }

  #spentToday(c) {
    const day = new Date(this.#now()).toISOString().slice(0, 10);
    return this.#events
      .filter((e) => e.campaignId === c.id && e.billable &&
        e.at.slice(0, 10) === day)
      .reduce((s, e) => s + e.amountMinor, 0);
  }
  #canAfford(c) {
    if (c.spentMinor + c.bidMinor > c.totalMinor) return "budget_exhausted";
    if (c.spentMinor + c.bidMinor > c.fundedMinor) return "funding_exhausted";
    if (c.dailyMinor !== null &&
        this.#spentToday(c) + c.bidMinor > c.dailyMinor) {
      return "daily_budget_exhausted";
    }
    return null;
  }

  // Serve never throws for policy reasons and never backfills: the
  // caller gets an honest empty slot and the page renders normally.
  serve(actor, input = {}) {
    this.#requireActor(actor, ["viewer", "advertiser", "ads_reviewer",
      "platform_admin"]);
    if (!isObj(input)) fail("VALIDATION_FAILED");
    rejectExtra(input, ["placement", "category", "language", "ageBand"]);
    const placement = input.placement;
    if (!PLACEMENTS[placement]) {
      fail("VALIDATION_FAILED", { field: "placement" });
    }
    const empty = (reason) => ({ served: false, reason, ad: null,
      impressionToken: null, label: { ...AD_LABEL } });
    if (!this.#servingEnabled) return empty("serving_disabled");
    if (PLACEMENTS[placement].adFree) return empty("ad_free_surface");
    // Child or unknown audience: no ads, no targeting, no exceptions.
    if (actor.audience !== "adult") return empty("audience_not_adult");
    const viewerHash = this.#viewerHash(actor);
    const eligible = [...this.#campaigns.values()]
      .filter((c) => c.tenantId === actor.tenantId &&
        c.status === "active" &&
        c.placements.includes(placement) &&
        !this.#hidden.has(`${viewerHash}:${c.advertiserId}`) &&
        c.advertiserId !== actor.accountId &&
        (c.targeting.categories.length === 0 ||
          (input.category && c.targeting.categories.includes(input.category))) &&
        (c.targeting.languages.length === 0 ||
          (input.language && c.targeting.languages.includes(input.language))) &&
        (c.targeting.ageBands.length === 0 ||
          (input.ageBand && c.targeting.ageBands.includes(input.ageBand))) &&
        this.#canAfford(c) === null)
      .sort((a, b) => a.createdSeq - b.createdSeq);
    if (eligible.length === 0) return empty("no_eligible_ad");
    const c = eligible[0];
    const token = randomBytes(24).toString("base64url");
    this.#tokens.set(hash(token), {
      campaignId: c.id, tenantId: c.tenantId, viewerHash,
      placement, creativeVersion: c.creativeVersion,
      expiresAt: this.#now() + this.#tokenTtlMs,
      impression: null, clicked: false,
    });
    return {
      served: true, reason: null, impressionToken: token,
      ad: {
        isAd: true, label: { ...AD_LABEL },
        campaignId: c.id, category: c.category,
        advertiserName: c.creative.advertiserName,
        headline: c.creative.headline, body: c.creative.body,
        imageUrl: c.creative.imageUrl, imageAlt: c.creative.imageAlt,
        // Destination is revealed only through the counted click path.
        destinationUrl: null,
      },
    };
  }

  #tokenRecord(actor, token) {
    const t = typeof token === "string" ? this.#tokens.get(hash(token)) : null;
    if (!t || t.tenantId !== actor.tenantId ||
        t.viewerHash !== this.#viewerHash(actor)) {
      fail("NOT_FOUND");
    }
    return t;
  }

  #recordEvent(c, t, type, outcome, reason) {
    if (this.#events.length >= this.#maxEvents) {
      fail("SERVICE_UNAVAILABLE");
    }
    const billable = outcome === "valid" &&
      ((type === "impression" && c.pricing === "cpi") ||
       (type === "click" && c.pricing === "cpc"));
    const e = {
      campaignId: c.id, tenantId: c.tenantId, type, outcome, reason,
      billable, amountMinor: billable ? c.bidMinor : 0,
      viewerHash: t.viewerHash, placement: t.placement,
      at: new Date(this.#now()).toISOString(),
    };
    this.#events.push(e);
    if (billable) c.spentMinor += c.bidMinor;
    return e;
  }

  confirmImpression(actor, input = {}) {
    this.#requireActor(actor, ["viewer", "advertiser", "ads_reviewer",
      "platform_admin"]);
    if (!isObj(input)) fail("VALIDATION_FAILED");
    rejectExtra(input, ["impressionToken"]);
    const t = this.#tokenRecord(actor, input.impressionToken);
    if (t.impression) {
      return { outcome: t.impression.outcome, reason: t.impression.reason,
        duplicateDelivery: true, counted: t.impression.outcome === "valid" };
    }
    const c = this.#campaigns.get(t.campaignId);
    let outcome = "valid"; let reason = null;
    if (this.#now() > t.expiresAt) { outcome = "invalid"; reason = "token_expired"; }
    else if (actor.isBot === true) { outcome = "invalid"; reason = "bot"; }
    else if (c.status !== "active") {
      outcome = "invalid"; reason = "campaign_not_active";
    } else if (c.creativeVersion !== t.creativeVersion) {
      outcome = "invalid"; reason = "creative_changed";
    } else {
      const recent = this.#events.some((e) =>
        e.campaignId === c.id && e.type === "impression" &&
        e.outcome === "valid" && e.viewerHash === t.viewerHash &&
        this.#now() - Date.parse(e.at) < this.#dedupeMs);
      if (recent) { outcome = "duplicate"; reason = "duplicate_window"; }
      else if (c.pricing === "cpi") {
        const afford = this.#canAfford(c);
        if (afford) { outcome = "invalid"; reason = afford; }
      }
    }
    const e = this.#recordEvent(c, t, "impression", outcome, reason);
    t.impression = e;
    return { outcome, reason, duplicateDelivery: false,
      counted: outcome === "valid" };
  }

  click(actor, input = {}) {
    this.#requireActor(actor, ["viewer", "advertiser", "ads_reviewer",
      "platform_admin"]);
    if (!isObj(input)) fail("VALIDATION_FAILED");
    rejectExtra(input, ["impressionToken"]);
    const t = this.#tokenRecord(actor, input.impressionToken);
    const c = this.#campaigns.get(t.campaignId);
    if (t.clicked) {
      return { outcome: "duplicate", reason: "already_clicked",
        duplicateDelivery: true, counted: false,
        destinationUrl: c.creative.destinationUrl };
    }
    let outcome = "valid"; let reason = null;
    if (!t.impression || t.impression.outcome !== "valid") {
      outcome = "invalid"; reason = "no_valid_impression";
    } else if (actor.isBot === true) { outcome = "invalid"; reason = "bot"; }
    else if (c.status !== "active") {
      outcome = "invalid"; reason = "campaign_not_active";
    } else if (c.pricing === "cpc") {
      const afford = this.#canAfford(c);
      if (afford) { outcome = "invalid"; reason = afford; }
    }
    this.#recordEvent(c, t, "click", outcome, reason);
    t.clicked = true;
    return { outcome, reason, duplicateDelivery: false,
      counted: outcome === "valid",
      destinationUrl: outcome === "valid" ? c.creative.destinationUrl : null };
  }

  async hideAdvertiser(actor, input = {}) {
    this.#requireActor(actor, ["viewer", "advertiser"]);
    if (!isObj(input)) fail("VALIDATION_FAILED");
    rejectExtra(input, ["campaignId"]);
    const c = this.#visible(actor, input.campaignId);
    await this.#recordAudit({ action: "ads.advertiser_hidden",
      actorId: actor.accountId, tenantId: actor.tenantId,
      campaignId: c.id });
    this.#hidden.add(`${this.#viewerHash(actor)}:${c.advertiserId}`);
    return { hidden: true };
  }

  async reportAd(actor, input = {}) {
    this.#requireActor(actor, ["viewer", "advertiser"]);
    if (!isObj(input)) fail("VALIDATION_FAILED");
    rejectExtra(input, ["campaignId", "reason"]);
    if (!REPORT_REASONS.includes(input.reason)) {
      fail("VALIDATION_FAILED", { field: "reason" });
    }
    const c = this.#visible(actor, input.campaignId);
    await this.#recordAudit({ action: "ads.ad_reported",
      actorId: actor.accountId, tenantId: actor.tenantId,
      campaignId: c.id, reason: input.reason });
    return { reported: true };
  }

  async report(actor, id) {
    this.#requireActor(actor, ["advertiser", "ads_reviewer",
      "platform_admin"]);
    const c = actor.role === "advertiser"
      ? this.#own(actor, id) : this.#visible(actor, id);
    if (actor.role === "platform_admin") {
      await this.#recordAudit({ action: "ads.report_read",
        actorId: actor.accountId, tenantId: c.tenantId, campaignId: c.id });
    }
    const ev = this.#events.filter((e) => e.campaignId === c.id);
    const count = (type, outcome) =>
      ev.filter((e) => e.type === type && e.outcome === outcome).length;
    const validImpressions = count("impression", "valid");
    const validClicks = count("click", "valid");
    const invalidByReason = {};
    for (const e of ev) {
      if (e.outcome === "invalid") {
        invalidByReason[e.reason] = (invalidByReason[e.reason] ?? 0) + 1;
      }
    }
    return {
      campaignId: c.id, status: c.status,
      source: "recorded_events_only",
      impressions: { valid: validImpressions,
        invalid: count("impression", "invalid"),
        duplicate: count("impression", "duplicate") },
      clicks: { valid: validClicks,
        invalid: count("click", "invalid"),
        duplicate: count("click", "duplicate") },
      invalidByReason,
      ctr: validImpressions === 0 ? null : validClicks / validImpressions,
      currency: c.currency, fundedMinor: c.fundedMinor,
      spentMinor: c.spentMinor,
      remainingFundedMinor: c.fundedMinor - c.spentMinor,
      budgetTotalMinor: c.totalMinor,
      paymentBound: this.paymentBound,
      fundingStatus: c.fundedMinor > 0 ? "funded" : "not_collected",
    };
  }
}
