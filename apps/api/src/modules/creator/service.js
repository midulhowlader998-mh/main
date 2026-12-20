import { fail } from "./errors.js";
import { KillSwitch } from "./kill-switch.js";
import {
  ACCESS_KINDS, EARNING_SOURCES, PAYOUT_METHOD_KINDS, assertDigitalOnly,
  assertNoIncomeGuarantee, assertNoRawSecrets, validateCategories,
  validateCategory, validateKind,
} from "./catalog.js";
import {
  currency as currencyOf, httpsUrl, isoDate, languageList, minorUnits,
  optString, pageParams, reqString, slugList,
} from "./validation.js";
import { feeSplit, validateBps } from "./money.js";

const clone = (v) => structuredClone(v);
const HANDLE_RE = /^[a-z0-9][a-z0-9_-]{2,29}$/;
const RESERVED_HANDLES = new Set(["admin", "ops", "system", "support", "creator", "creators", "api", "www"]);
const LIVE_PAYOUT = ["requested", "approved", "processing"];

/**
 * Creator publishing + earnings + payouts (digital only).
 *
 * Honest money is the core rule: this module never collects or pays money
 * and never reports a payout as paid on its own word. Earnings are recorded
 * only by the parent system/ops after a verified payment, sit in a hold,
 * become available, are reserved by a payout request, and a payout reaches
 * `paid` ONLY when the parent system/ops confirms it with the provider's
 * confirmation reference and an exactly matching amount/currency, after it
 * has gone through `processing` with a provider reference. Every earlier
 * state (requested/approved/processing) is shown as exactly that. A failed
 * payout releases its reservation back to available; a refund/chargeback
 * after payout creates an open debit against future earnings instead of
 * quietly rewriting history. Balances are always derived from recorded
 * rows, per currency, never summed across currencies, never projected.
 */
export class CreatorService {
  constructor({
    now = () => new Date().toISOString(),
    idGen = null,
    killSwitch = null,
    platformFeeBps = 1000,
    holdDays = 14,
    minPayoutMinor = 1000,
    requireReview = true,
    stuckPayoutHours = 72,
  } = {}) {
    validateBps(platformFeeBps, "platformFeeBps", { max: 5_000 });
    if (!Number.isSafeInteger(holdDays) || holdDays < 0 || holdDays > 365) fail("VALIDATION", "holdDays must be an integer 0-365");
    minorUnits(minPayoutMinor, "minPayoutMinor");
    if (!Number.isSafeInteger(stuckPayoutHours) || stuckPayoutHours < 1) fail("VALIDATION", "stuckPayoutHours must be a positive integer");
    this.now = now;
    let seq = 0;
    this.idGen = idGen ?? ((prefix) => `${prefix}_${++seq}`);
    this.killSwitch = killSwitch ?? new KillSwitch({ now });
    this.platformFeeBps = platformFeeBps;
    this.holdDays = holdDays;
    this.minPayoutMinor = minPayoutMinor;
    this.requireReview = Boolean(requireReview);
    this.stuckPayoutHours = stuckPayoutHours;
    this.profiles = new Map();      // id -> profile
    this.tiers = new Map();         // id -> tier
    this.contents = new Map();      // id -> content
    this.follows = new Map();       // `${followerId}:${profileId}` -> row
    this.earnings = new Map();      // id -> earning
    this.methods = new Map();       // id -> payout method
    this.payouts = new Map();       // id -> payout
    this.debits = [];               // refund/chargeback debits against future earnings
    this.audit = [];
  }

  // ---- internals ----
  #audit(actorId, action, entityKind, entityId, profileId, detail = {}) {
    this.audit.push({
      id: this.idGen("audit"), actorId, action, entityKind, entityId,
      profileId: profileId ?? null, detail, at: this.now(),
    });
  }
  #profile(idOrHandle) {
    const byId = this.profiles.get(idOrHandle);
    if (byId) return byId;
    for (const p of this.profiles.values()) if (p.handle === idOrHandle) return p;
    fail("NOT_FOUND", `creator profile not found: ${idOrHandle}`);
  }
  #ownProfile(profileId, actorId) {
    const p = this.#profile(profileId);
    if (p.ownerId !== actorId) fail("FORBIDDEN", "only the profile owner may do this");
    return p;
  }
  #ops(actorId, isOps, isSystem = false) {
    if (!actorId) fail("ACTOR_REQUIRED", "actorId is required");
    if (!isOps && !isSystem) fail("FORBIDDEN", "this action requires ops/system (parent-verified) actor");
  }
  #tier(id) {
    const t = this.tiers.get(id);
    if (!t) fail("NOT_FOUND", `membership tier not found: ${id}`);
    return t;
  }
  #content(id) {
    const c = this.contents.get(id);
    if (!c) fail("NOT_FOUND", `content not found: ${id}`);
    return c;
  }
  #touch(row) { row.updatedAt = this.now(); row.version += 1; }

  setKillSwitch(flag, value, { by, reason = null, isOps = false } = {}) {
    if (!isOps) fail("FORBIDDEN", "kill-switch changes require ops");
    const rec = this.killSwitch.set(flag, value, { by, reason });
    this.#audit(by, "kill_switch.set", "creator", flag, null, { value: Boolean(value), reason });
    return rec;
  }

  // ---- profiles ----
  createProfile(input = {}) {
    this.killSwitch.assertEnabled("publishing");
    assertDigitalOnly(input, { deliveryMode: input.deliveryMode });
    const ownerId = reqString(input.ownerId, "ownerId", { max: 200 });
    for (const p of this.profiles.values()) {
      if (p.ownerId === ownerId && p.status !== "closed") {
        fail("PROFILE_EXISTS", "owner already has a creator profile; one identity, one creator profile");
      }
    }
    const handle = reqString(input.handle, "handle", { max: 30 }).toLowerCase();
    if (!HANDLE_RE.test(handle) || RESERVED_HANDLES.has(handle)) {
      fail("VALIDATION", "handle must be 3-30 chars of a-z 0-9 _ - and not reserved");
    }
    for (const p of this.profiles.values()) {
      if (p.handle === handle) fail("HANDLE_TAKEN", `handle is taken: ${handle}`);
    }
    const displayName = reqString(input.displayName, "displayName", { min: 2, max: 80 });
    const bio = optString(input.bio, "bio", { max: 1000 });
    assertNoIncomeGuarantee(displayName, bio);
    const at = this.now();
    const profile = {
      id: this.idGen("creator"), ownerId, handle, displayName, bio,
      categories: validateCategories(input.categories),
      languages: languageList(input.languages),
      status: "draft", // draft -> active <-> suspended -> closed
      payoutEligibility: "not_verified", // not_verified | verified | rejected (KYC, set by ops)
      payoutEligibilityRef: null, payoutEligibilityReason: null,
      suspendedReason: null, closedReason: null,
      version: 1, createdAt: at, updatedAt: at,
    };
    this.profiles.set(profile.id, profile);
    this.#audit(ownerId, "profile.create", "profile", profile.id, profile.id, { handle });
    return clone(profile);
  }

  updateProfile({ profileId, actorId, ...patch } = {}) {
    this.killSwitch.assertEnabled("publishing");
    assertDigitalOnly(patch, { deliveryMode: patch.deliveryMode });
    const p = this.#ownProfile(profileId, actorId);
    if (p.status === "closed" || p.status === "suspended") fail("INVALID_STATE", `a ${p.status} profile cannot be edited`);
    assertNoIncomeGuarantee(patch.displayName, patch.bio);
    if (patch.handle !== undefined) fail("VALIDATION", "handle is permanent once created (links must not break or be recycled)");
    if (patch.displayName !== undefined) p.displayName = reqString(patch.displayName, "displayName", { min: 2, max: 80 });
    if (patch.bio !== undefined) p.bio = optString(patch.bio, "bio", { max: 1000 });
    if (patch.categories !== undefined) p.categories = validateCategories(patch.categories);
    if (patch.languages !== undefined) p.languages = languageList(patch.languages);
    assertNoIncomeGuarantee(p.displayName, p.bio);
    this.#touch(p);
    this.#audit(actorId, "profile.update", "profile", p.id, p.id, {});
    return clone(p);
  }

  activateProfile({ profileId, actorId } = {}) {
    this.killSwitch.assertEnabled("publishing");
    const p = this.#ownProfile(profileId, actorId);
    if (p.status !== "draft") fail("INVALID_STATE", `only a draft profile can activate (is ${p.status})`);
    if (!p.bio || p.categories.length === 0) fail("VALIDATION", "activation requires a bio and at least one category");
    p.status = "active";
    this.#touch(p);
    this.#audit(actorId, "profile.activate", "profile", p.id, p.id, {});
    return clone(p);
  }

  suspendProfile({ profileId, actorId, isOps = false, reason } = {}) {
    this.killSwitch.assertEnabled("module");
    this.#ops(actorId, isOps);
    const p = this.#profile(profileId);
    if (p.ownerId === actorId) fail("FORBIDDEN", "ops cannot suspend their own profile");
    if (p.status !== "active") fail("INVALID_STATE", `only an active profile can be suspended (is ${p.status})`);
    p.suspendedReason = reqString(reason, "reason", { min: 3, max: 500 });
    p.status = "suspended";
    this.#touch(p);
    this.#audit(actorId, "profile.suspend", "profile", p.id, p.id, { reason: p.suspendedReason });
    return clone(p);
  }

  reinstateProfile({ profileId, actorId, isOps = false } = {}) {
    this.killSwitch.assertEnabled("module");
    this.#ops(actorId, isOps);
    const p = this.#profile(profileId);
    if (p.status !== "suspended") fail("INVALID_STATE", `only a suspended profile can be reinstated (is ${p.status})`);
    p.status = "active";
    p.suspendedReason = null;
    this.#touch(p);
    this.#audit(actorId, "profile.reinstate", "profile", p.id, p.id, {});
    return clone(p);
  }

  /** Safety exit (module gate only). Published/scheduled content is archived,
   *  pending review returns to draft; buyers' entitlements live in the parent
   *  app and are not revoked here. Earnings remain withdrawable after closing. */
  closeProfile({ profileId, actorId, isOps = false, reason } = {}) {
    this.killSwitch.assertEnabled("module");
    const p = this.#profile(profileId);
    if (p.ownerId !== actorId && !isOps) fail("FORBIDDEN", "only the owner or ops may close a profile");
    if (p.status === "closed") fail("INVALID_STATE", "profile is already closed");
    p.closedReason = reqString(reason, "reason", { min: 3, max: 500 });
    p.status = "closed";
    this.#touch(p);
    let archived = 0;
    for (const c of this.contents.values()) {
      if (c.profileId !== p.id) continue;
      if (["published", "scheduled"].includes(c.status)) { c.status = "archived"; this.#touch(c); archived += 1; }
      else if (c.status === "pending_review") { c.status = "draft"; this.#touch(c); }
    }
    this.#audit(actorId, "profile.close", "profile", p.id, p.id, { reason: p.closedReason, archivedContents: archived });
    return { ...clone(p), archivedContents: archived };
  }

  /** KYC/payout eligibility is an ops decision with a verification reference;
   *  a creator can never mark themselves eligible. */
  setPayoutEligibility({ profileId, actorId, isOps = false, status, verificationRef = null, reason = null } = {}) {
    this.killSwitch.assertEnabled("module");
    this.#ops(actorId, isOps);
    const p = this.#profile(profileId);
    if (p.ownerId === actorId) fail("FORBIDDEN", "a creator cannot set their own payout eligibility");
    if (!["verified", "rejected", "not_verified"].includes(status)) {
      fail("VALIDATION", "status must be verified, rejected or not_verified");
    }
    if (status === "verified") p.payoutEligibilityRef = reqString(verificationRef, "verificationRef", { max: 200 });
    if (status === "rejected") p.payoutEligibilityReason = reqString(reason, "reason", { min: 3, max: 500 });
    if (status !== "verified") p.payoutEligibilityRef = null;
    if (status !== "rejected") p.payoutEligibilityReason = null;
    p.payoutEligibility = status;
    this.#touch(p);
    this.#audit(actorId, "profile.payout_eligibility", "profile", p.id, p.id, { status });
    return clone(p);
  }

  getProfile(idOrHandle, { viewerId = null, isOps = false } = {}) {
    const p = this.#profile(idOrHandle);
    const privileged = isOps || viewerId === p.ownerId;
    if (p.status === "draft" && !privileged) fail("NOT_FOUND", `creator profile not found: ${idOrHandle}`);
    const view = clone(p);
    if (!privileged) {
      // Public view never carries payout/KYC internals or suspension detail.
      delete view.payoutEligibility; delete view.payoutEligibilityRef;
      delete view.payoutEligibilityReason; delete view.suspendedReason;
      delete view.closedReason; delete view.ownerId;
    }
    view.followerCount = this.followerCount(p.id);
    view.publishedCount = [...this.contents.values()]
      .filter((c) => c.profileId === p.id && c.status === "published").length;
    view.activeTierCount = [...this.tiers.values()]
      .filter((t) => t.profileId === p.id && t.status === "active").length;
    return view;
  }

  listCreators({ category = null, language = null, query = null, limit, offset } = {}) {
    const page = pageParams({ limit, offset });
    const cat = category ? validateCategory(category) : null;
    const q = query ? String(query).toLowerCase() : null;
    const rows = [...this.profiles.values()]
      .filter((p) => p.status === "active")
      .filter((p) => !cat || p.categories.includes(cat))
      .filter((p) => !language || p.languages.includes(String(language).toLowerCase()))
      .filter((p) => !q || p.displayName.toLowerCase().includes(q) || p.handle.includes(q)
        || (p.bio ?? "").toLowerCase().includes(q))
      .sort((a, b) => a.handle.localeCompare(b.handle));
    return {
      total: rows.length,
      items: rows.slice(page.offset, page.offset + page.limit).map((p) => this.getProfile(p.id)),
    };
  }

  // ---- membership tiers ----
  createTier(input = {}) {
    this.killSwitch.assertEnabled("memberships");
    assertDigitalOnly(input, { deliveryMode: input.deliveryMode });
    const p = this.#ownProfile(input.profileId, input.actorId);
    if (p.status === "closed" || p.status === "suspended") fail("INVALID_STATE", `a ${p.status} profile cannot create tiers`);
    const name = reqString(input.name, "name", { min: 2, max: 80 });
    const description = optString(input.description, "description", { max: 1000 });
    assertNoIncomeGuarantee(name, description);
    if (!["monthly", "yearly"].includes(input.interval)) fail("VALIDATION", "interval must be monthly or yearly");
    const benefits = input.benefits === undefined ? [] : input.benefits;
    if (!Array.isArray(benefits) || benefits.length > 20) fail("VALIDATION", "benefits must be an array of at most 20");
    const at = this.now();
    const tier = {
      id: this.idGen("tier"), profileId: p.id, name, description,
      priceMinor: minorUnits(input.priceMinor, "priceMinor"),
      currency: currencyOf(input.currency), interval: input.interval,
      benefits: benefits.map((b) => reqString(b, "benefit", { max: 200 })),
      status: "draft", // draft -> active <-> paused -> archived
      version: 1, createdAt: at, updatedAt: at,
    };
    this.tiers.set(tier.id, tier);
    this.#audit(input.actorId, "tier.create", "tier", tier.id, p.id, { name });
    return clone(tier);
  }

  #tierTransition({ tierId, actorId }, from, to, action, flag = "memberships") {
    this.killSwitch.assertEnabled(flag);
    const t = this.#tier(tierId);
    this.#ownProfile(t.profileId, actorId);
    if (!from.includes(t.status)) fail("INVALID_STATE", `tier cannot go ${t.status} -> ${to}`);
    if (to === "active") {
      const p = this.#profile(t.profileId);
      if (p.status !== "active") fail("INVALID_STATE", "tier can activate only while the profile is active");
    }
    t.status = to;
    this.#touch(t);
    this.#audit(actorId, action, "tier", t.id, t.profileId, {});
    return clone(t);
  }
  activateTier(args) { return this.#tierTransition(args, ["draft", "paused"], "active", "tier.activate"); }
  pauseTier(args) { return this.#tierTransition(args, ["active"], "paused", "tier.pause", "module"); }
  /** Archiving stops new memberships; existing members' paid period is
   *  honoured by the parent app, never silently cut here. */
  archiveTier(args) { return this.#tierTransition(args, ["draft", "active", "paused"], "archived", "tier.archive", "module"); }

  updateTier({ tierId, actorId, ...patch } = {}) {
    this.killSwitch.assertEnabled("memberships");
    const t = this.#tier(tierId);
    this.#ownProfile(t.profileId, actorId);
    if (!["draft", "paused"].includes(t.status)) {
      fail("INVALID_STATE", "pause the tier before editing it; active members keep the price they joined at");
    }
    assertNoIncomeGuarantee(patch.name, patch.description);
    if (patch.name !== undefined) t.name = reqString(patch.name, "name", { min: 2, max: 80 });
    if (patch.description !== undefined) t.description = optString(patch.description, "description", { max: 1000 });
    if (patch.priceMinor !== undefined) t.priceMinor = minorUnits(patch.priceMinor, "priceMinor");
    if (patch.currency !== undefined) t.currency = currencyOf(patch.currency);
    assertNoIncomeGuarantee(t.name, t.description);
    this.#touch(t);
    this.#audit(actorId, "tier.update", "tier", t.id, t.profileId, {});
    return clone(t);
  }

  listTiers(profileId, { viewerId = null, isOps = false } = {}) {
    const p = this.#profile(profileId);
    const privileged = isOps || viewerId === p.ownerId;
    return [...this.tiers.values()]
      .filter((t) => t.profileId === p.id && (privileged || t.status === "active"))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .map(clone);
  }

  // ---- content publishing ----
  #validateAccess(input, profile, existing = null) {
    const access = input.access ?? existing?.access ?? "free";
    if (!ACCESS_KINDS.includes(access)) fail("VALIDATION", `access must be one of ${ACCESS_KINDS.join(", ")}`);
    let priceMinor = null; let cur = null; let tierId = null;
    if (access === "paid") {
      priceMinor = minorUnits(input.priceMinor ?? existing?.priceMinor, "priceMinor");
      cur = currencyOf(input.currency ?? existing?.currency);
    } else if (access === "members") {
      tierId = reqString(input.tierId ?? existing?.tierId, "tierId", { max: 200 });
      const tier = this.#tier(tierId);
      if (tier.profileId !== profile.id) fail("VALIDATION", "members content must reference the creator's own tier");
      if (tier.status === "archived") fail("INVALID_STATE", "members content cannot reference an archived tier");
    }
    return { access, priceMinor, currency: cur, tierId };
  }

  createContent(input = {}) {
    this.killSwitch.assertEnabled("publishing");
    assertDigitalOnly(input, { deliveryMode: input.deliveryMode });
    const p = this.#ownProfile(input.profileId, input.actorId);
    if (p.status === "closed" || p.status === "suspended") fail("INVALID_STATE", `a ${p.status} profile cannot create content`);
    const title = reqString(input.title, "title", { min: 3, max: 160 });
    const summary = optString(input.summary, "summary", { max: 1000 });
    assertNoIncomeGuarantee(title, summary);
    // Body lives behind a reference (file/object storage in the parent app)
    // or inline text for articles; metadata views never expose either for
    // paid/members content without a parent-verified entitlement.
    const bodyRef = input.bodyRef ? httpsUrl(input.bodyRef, "bodyRef") : null;
    const bodyText = optString(input.bodyText, "bodyText", { max: 200_000 });
    if (!bodyRef && !bodyText) fail("VALIDATION", "content requires bodyRef (https) or bodyText");
    const at = this.now();
    const content = {
      id: this.idGen("content"), profileId: p.id,
      kind: validateKind(input.kind), title, summary, bodyRef, bodyText,
      category: validateCategory(input.category),
      languages: languageList(input.languages),
      tags: slugList(input.tags, "tags", { max: 15 }),
      ...this.#validateAccess(input, p),
      deliveryMode: "digital",
      status: "draft", // draft -> pending_review -> published/scheduled | rejected
                       // published <-> unpublished -> archived; taken_down by ops
      reviewStatus: "not_submitted", // not_submitted | pending | approved | rejected
      reviewReason: null, reviewedBy: null, rejectedAtVersion: null,
      takedownReason: null, takedownAppeal: null, // null | {note, at, status}
      publishAt: isoDate(input.publishAt, "publishAt"),
      publishedAt: null,
      version: 1, createdAt: at, updatedAt: at,
    };
    this.contents.set(content.id, content);
    this.#audit(input.actorId, "content.create", "content", content.id, p.id, { kind: content.kind, access: content.access });
    return clone(content);
  }

  updateContent({ contentId, actorId, ...patch } = {}) {
    this.killSwitch.assertEnabled("publishing");
    assertDigitalOnly(patch, { deliveryMode: patch.deliveryMode });
    const c = this.#content(contentId);
    const p = this.#ownProfile(c.profileId, actorId);
    if (["archived", "taken_down", "pending_review"].includes(c.status)) {
      fail("INVALID_STATE", `${c.status} content cannot be edited`);
    }
    assertNoIncomeGuarantee(patch.title, patch.summary);
    if (patch.kind !== undefined && validateKind(patch.kind) !== c.kind) {
      fail("VALIDATION", "kind cannot change after creation; create new content instead");
    }
    if (patch.title !== undefined) c.title = reqString(patch.title, "title", { min: 3, max: 160 });
    if (patch.summary !== undefined) c.summary = optString(patch.summary, "summary", { max: 1000 });
    if (patch.bodyRef !== undefined) c.bodyRef = patch.bodyRef ? httpsUrl(patch.bodyRef, "bodyRef") : null;
    if (patch.bodyText !== undefined) c.bodyText = optString(patch.bodyText, "bodyText", { max: 200_000 });
    if (!c.bodyRef && !c.bodyText) fail("VALIDATION", "content requires bodyRef (https) or bodyText");
    if (patch.category !== undefined) c.category = validateCategory(patch.category);
    if (patch.languages !== undefined) c.languages = languageList(patch.languages);
    if (patch.tags !== undefined) c.tags = slugList(patch.tags, "tags", { max: 15 });
    if (patch.publishAt !== undefined) c.publishAt = isoDate(patch.publishAt, "publishAt");
    if (patch.access !== undefined || patch.priceMinor !== undefined
        || patch.currency !== undefined || patch.tierId !== undefined) {
      Object.assign(c, this.#validateAccess(patch, p, c));
    }
    assertNoIncomeGuarantee(c.title, c.summary);
    // Editing published content never revokes existing buyers (parent
    // entitlements); a price change applies to new sales only.
    this.#touch(c);
    this.#audit(actorId, "content.update", "content", c.id, c.profileId, { status: c.status });
    return clone(c);
  }

  /** Publish = submit for review when review is required and not yet
   *  approved; otherwise go live (or scheduled if publishAt is future).
   *  The returned status is the honest one — pending_review is not published. */
  publishContent({ contentId, actorId } = {}) {
    this.killSwitch.assertEnabled("publishing");
    const c = this.#content(contentId);
    const p = this.#ownProfile(c.profileId, actorId);
    if (p.status !== "active") fail("INVALID_STATE", `profile must be active to publish (is ${p.status})`);
    if (!["draft", "unpublished", "rejected"].includes(c.status)) {
      fail("INVALID_STATE", `${c.status} content cannot be published`);
    }
    if (c.status === "rejected" && c.version <= (c.rejectedAtVersion ?? 0)) {
      fail("INVALID_STATE", "rejected content must be edited before resubmission");
    }
    if (c.access === "members") {
      const tier = this.#tier(c.tierId);
      if (tier.status !== "active") fail("INVALID_STATE", "members content can publish only while its tier is active");
    }
    if (this.requireReview && c.reviewStatus !== "approved") {
      c.status = "pending_review";
      c.reviewStatus = "pending";
      c.reviewReason = null;
      this.#touch(c);
      this.#audit(actorId, "content.submit_review", "content", c.id, c.profileId, {});
      return clone(c);
    }
    return this.#goLive(c, actorId);
  }

  #goLive(c, actorId) {
    const now = this.now();
    if (c.publishAt && c.publishAt > now) {
      c.status = "scheduled";
    } else {
      c.status = "published";
      c.publishedAt = now;
    }
    this.#touch(c);
    this.#audit(actorId, c.status === "scheduled" ? "content.schedule" : "content.publish",
      "content", c.id, c.profileId, { publishAt: c.publishAt });
    return clone(c);
  }

  reviewContent({ contentId, actorId, isOps = false, decision, reason = null } = {}) {
    this.killSwitch.assertEnabled("publishing");
    this.#ops(actorId, isOps);
    const c = this.#content(contentId);
    const p = this.#profile(c.profileId);
    if (p.ownerId === actorId) fail("FORBIDDEN", "a creator cannot review their own content");
    if (c.status !== "pending_review") fail("INVALID_STATE", `only pending_review content can be reviewed (is ${c.status})`);
    if (!["approve", "reject"].includes(decision)) fail("VALIDATION", "decision must be approve or reject");
    c.reviewedBy = actorId;
    if (decision === "reject") {
      c.reviewReason = reqString(reason, "reason", { min: 3, max: 500 });
      c.status = "rejected";
      c.reviewStatus = "rejected";
      this.#touch(c);
      c.rejectedAtVersion = c.version;
      this.#audit(actorId, "content.reject", "content", c.id, c.profileId, { reason: c.reviewReason });
      return clone(c);
    }
    c.reviewStatus = "approved";
    c.reviewReason = null;
    this.#audit(actorId, "content.approve", "content", c.id, c.profileId, {});
    if (p.status !== "active") {
      // Approved but the profile was suspended/closed meanwhile: stay
      // unpublished honestly instead of going live under a suspended profile.
      c.status = "unpublished";
      this.#touch(c);
      return clone(c);
    }
    return this.#goLive(c, actorId);
  }

  withdrawFromReview({ contentId, actorId } = {}) {
    this.killSwitch.assertEnabled("module");
    const c = this.#content(contentId);
    this.#ownProfile(c.profileId, actorId);
    if (c.status !== "pending_review") fail("INVALID_STATE", "only pending_review content can be withdrawn");
    c.status = "draft";
    c.reviewStatus = "not_submitted";
    this.#touch(c);
    this.#audit(actorId, "content.withdraw_review", "content", c.id, c.profileId, {});
    return clone(c);
  }

  unpublishContent({ contentId, actorId } = {}) {
    this.killSwitch.assertEnabled("module");
    const c = this.#content(contentId);
    this.#ownProfile(c.profileId, actorId);
    if (!["published", "scheduled"].includes(c.status)) fail("INVALID_STATE", `${c.status} content cannot be unpublished`);
    c.status = "unpublished";
    this.#touch(c);
    this.#audit(actorId, "content.unpublish", "content", c.id, c.profileId, {});
    return clone(c);
  }

  archiveContent({ contentId, actorId } = {}) {
    this.killSwitch.assertEnabled("module");
    const c = this.#content(contentId);
    this.#ownProfile(c.profileId, actorId);
    if (c.status === "archived") fail("INVALID_STATE", "content is already archived");
    if (c.status === "taken_down") fail("INVALID_STATE", "taken-down content stays taken down; appeal instead of archiving");
    c.status = "archived";
    this.#touch(c);
    this.#audit(actorId, "content.archive", "content", c.id, c.profileId, {});
    return clone(c);
  }

  takedownContent({ contentId, actorId, isOps = false, reason } = {}) {
    this.killSwitch.assertEnabled("module");
    this.#ops(actorId, isOps);
    const c = this.#content(contentId);
    if (this.#profile(c.profileId).ownerId === actorId) fail("FORBIDDEN", "ops cannot take down their own content; unpublish instead");
    if (!["published", "scheduled", "pending_review"].includes(c.status)) {
      fail("INVALID_STATE", `${c.status} content cannot be taken down`);
    }
    c.takedownReason = reqString(reason, "reason", { min: 3, max: 500 });
    c.status = "taken_down";
    c.takedownAppeal = null;
    this.#touch(c);
    this.#audit(actorId, "content.takedown", "content", c.id, c.profileId, { reason: c.takedownReason });
    return clone(c);
  }

  appealTakedown({ contentId, actorId, note } = {}) {
    this.killSwitch.assertEnabled("module");
    const c = this.#content(contentId);
    this.#ownProfile(c.profileId, actorId);
    if (c.status !== "taken_down") fail("INVALID_STATE", "only taken-down content can be appealed");
    if (c.takedownAppeal?.status === "pending") fail("INVALID_STATE", "an appeal is already pending");
    c.takedownAppeal = { note: reqString(note, "note", { min: 10, max: 1000 }), at: this.now(), status: "pending" };
    this.#touch(c);
    this.#audit(actorId, "content.appeal_takedown", "content", c.id, c.profileId, {});
    return clone(c);
  }

  resolveTakedownAppeal({ contentId, actorId, isOps = false, decision } = {}) {
    this.killSwitch.assertEnabled("module");
    this.#ops(actorId, isOps);
    const c = this.#content(contentId);
    if (c.status !== "taken_down" || c.takedownAppeal?.status !== "pending") {
      fail("INVALID_STATE", "no pending takedown appeal on this content");
    }
    if (!["restore", "uphold"].includes(decision)) fail("VALIDATION", "decision must be restore or uphold");
    c.takedownAppeal.status = decision === "restore" ? "restored" : "upheld";
    if (decision === "restore") {
      // Restored to unpublished, not straight back to live: the creator
      // chooses when to republish.
      c.status = "unpublished";
      c.takedownReason = null;
    }
    this.#touch(c);
    this.#audit(actorId, "content.resolve_appeal", "content", c.id, c.profileId, { decision });
    return clone(c);
  }

  /** Explicit transition for scheduled content — no silent timer claims a
   *  publish happened; the parent scheduler calls this and gets counts. */
  publishDueContents({ actorId, isOps = false, isSystem = false } = {}) {
    this.killSwitch.assertEnabled("publishing");
    this.#ops(actorId, isOps, isSystem);
    const now = this.now();
    let published = 0; let skippedProfileNotActive = 0;
    for (const c of this.contents.values()) {
      if (c.status !== "scheduled" || !c.publishAt || c.publishAt > now) continue;
      if (this.#profile(c.profileId).status !== "active") { skippedProfileNotActive += 1; continue; }
      c.status = "published";
      c.publishedAt = now;
      this.#touch(c);
      published += 1;
      this.#audit(actorId, "content.publish_due", "content", c.id, c.profileId, {});
    }
    return { published, skippedProfileNotActive };
  }

  #contentView(c, { viewerId = null, isOps = false, entitlementRef = null, membershipRef = null } = {}) {
    const p = this.#profile(c.profileId);
    const privileged = isOps || viewerId === p.ownerId;
    if (c.status !== "published" && !privileged) fail("NOT_FOUND", `content not found: ${c.id}`);
    const view = clone(c);
    // Body is exposed only to owner/ops, for free content, or with a
    // parent-verified entitlement/membership reference. A bare client flag
    // like {paid:true} is never read.
    const entitled = privileged || c.access === "free"
      || (c.access === "paid" && Boolean(entitlementRef))
      || (c.access === "members" && Boolean(membershipRef));
    view.locked = !entitled;
    if (!entitled) { delete view.bodyRef; delete view.bodyText; }
    if (!privileged) {
      delete view.reviewReason; delete view.reviewedBy;
      delete view.takedownReason; delete view.takedownAppeal;
    }
    return view;
  }

  getContent(contentId, viewer = {}) {
    return this.#contentView(this.#content(contentId), viewer);
  }

  listContents({ profileId = null, category = null, kind = null, access = null,
    language = null, query = null, limit, offset } = {}) {
    const page = pageParams({ limit, offset });
    const cat = category ? validateCategory(category) : null;
    const k = kind ? validateKind(kind) : null;
    if (access && !ACCESS_KINDS.includes(access)) fail("VALIDATION", `access must be one of ${ACCESS_KINDS.join(", ")}`);
    const q = query ? String(query).toLowerCase() : null;
    const rows = [...this.contents.values()]
      .filter((c) => c.status === "published")
      .filter((c) => this.#profile(c.profileId).status === "active")
      .filter((c) => !profileId || c.profileId === this.#profile(profileId).id)
      .filter((c) => !cat || c.category === cat)
      .filter((c) => !k || c.kind === k)
      .filter((c) => !access || c.access === access)
      .filter((c) => !language || c.languages.includes(String(language).toLowerCase()))
      .filter((c) => !q || c.title.toLowerCase().includes(q) || (c.summary ?? "").toLowerCase().includes(q)
        || c.tags.some((t) => t.includes(q)))
      .sort((a, b) => (b.publishedAt ?? "").localeCompare(a.publishedAt ?? ""));
    return {
      total: rows.length,
      items: rows.slice(page.offset, page.offset + page.limit).map((c) => this.#contentView(c)),
    };
  }

  listMyContents({ profileId, actorId, status = null } = {}) {
    const p = this.#ownProfile(profileId, actorId);
    return [...this.contents.values()]
      .filter((c) => c.profileId === p.id && (!status || c.status === status))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map((c) => this.#contentView(c, { viewerId: actorId }));
  }

  // ---- follows (counts are derived from rows; follower identities are
  // never exposed to the creator) ----
  follow({ profileId, followerId } = {}) {
    this.killSwitch.assertEnabled("follows");
    const p = this.#profile(profileId);
    reqString(followerId, "followerId", { max: 200 });
    if (p.ownerId === followerId) fail("VALIDATION", "a creator cannot follow themselves");
    if (p.status !== "active") fail("INVALID_STATE", "only an active creator can be followed");
    const key = `${followerId}:${p.id}`;
    if (!this.follows.has(key)) {
      this.follows.set(key, { followerId, profileId: p.id, at: this.now() });
      this.#audit(followerId, "follow.create", "profile", p.id, p.id, {});
    }
    return { profileId: p.id, following: true, followerCount: this.followerCount(p.id) };
  }

  unfollow({ profileId, followerId } = {}) {
    this.killSwitch.assertEnabled("module");
    const p = this.#profile(profileId);
    const removed = this.follows.delete(`${followerId}:${p.id}`);
    if (removed) this.#audit(followerId, "follow.remove", "profile", p.id, p.id, {});
    return { profileId: p.id, following: false, followerCount: this.followerCount(p.id) };
  }

  followerCount(profileId) {
    const p = this.#profile(profileId);
    let n = 0;
    for (const f of this.follows.values()) if (f.profileId === p.id) n += 1;
    return n;
  }

  isFollowing({ profileId, followerId } = {}) {
    const p = this.#profile(profileId);
    return this.follows.has(`${followerId}:${p.id}`);
  }

  listFollowing({ followerId } = {}) {
    reqString(followerId, "followerId", { max: 200 });
    return [...this.follows.values()]
      .filter((f) => f.followerId === followerId)
      .map((f) => this.getProfile(f.profileId));
  }

  // ---- earnings ----
  /**
   * Recorded ONLY by parent system/ops after a verified payment (webhook /
   * order check in the parent app). A creator can never credit themselves,
   * and a client-supplied paid flag is never read. Idempotent by sourceRef:
   * a replayed webhook returns the original row; the same ref with a
   * different amount/profile is a conflict, never a second credit.
   */
  recordEarning(input = {}) {
    this.killSwitch.assertEnabled("earnings");
    this.#ops(input.actorId, input.isOps, input.isSystem);
    const p = this.#profile(input.profileId);
    if (p.ownerId === input.actorId) fail("FORBIDDEN", "a creator cannot record their own earnings");
    if (!EARNING_SOURCES.includes(input.sourceKind)) {
      fail("VALIDATION", `sourceKind must be one of ${EARNING_SOURCES.join(", ")}`);
    }
    const sourceRef = reqString(input.sourceRef, "sourceRef", { min: 3, max: 200 });
    const grossMinor = minorUnits(input.grossMinor, "grossMinor");
    const cur = currencyOf(input.currency);
    for (const e of this.earnings.values()) {
      if (e.sourceRef !== sourceRef) continue;
      if (e.profileId === p.id && e.grossMinor === grossMinor && e.currency === cur
          && e.sourceKind === input.sourceKind) {
        return { ...clone(e), replayed: true };
      }
      fail("CONFLICT", `sourceRef ${sourceRef} was already recorded with different details`);
    }
    let contentId = null; let tierId = null;
    if (input.contentId) {
      const c = this.#content(input.contentId);
      if (c.profileId !== p.id) fail("VALIDATION", "contentId belongs to another creator");
      contentId = c.id;
    }
    if (input.tierId) {
      const t = this.#tier(input.tierId);
      if (t.profileId !== p.id) fail("VALIDATION", "tierId belongs to another creator");
      tierId = t.id;
    }
    const feeBps = input.platformFeeBps === undefined
      ? this.platformFeeBps : validateBps(input.platformFeeBps, "platformFeeBps", { max: 5_000 });
    const { feeMinor, netMinor } = feeSplit(grossMinor, feeBps);
    const at = this.now();
    const availableAt = new Date(Date.parse(at) + this.holdDays * 86_400_000).toISOString();
    const earning = {
      id: this.idGen("earning"), profileId: p.id,
      sourceKind: input.sourceKind, sourceRef, contentId, tierId,
      grossMinor, feeBps, feeMinor, netMinor, currency: cur,
      status: this.holdDays === 0 ? "available" : "pending_hold",
      availableAt, reversedMinor: 0, allocatedMinor: 0, paidOutMinor: 0, settledCoverMinor: 0,
      reversals: [], // [{ref, amountMinor, reason, at, debitMinor}]
      occurredAt: isoDate(input.occurredAt, "occurredAt") ?? at,
      version: 1, createdAt: at, updatedAt: at,
    };
    this.earnings.set(earning.id, earning);
    this.#audit(input.actorId, "earning.record", "earning", earning.id, p.id,
      { sourceKind: earning.sourceKind, grossMinor, feeMinor, netMinor, currency: cur });
    return clone(earning);
  }

  /** Explicit hold release — the parent scheduler calls this; nothing here
   *  claims a timer ran. Safety path: gated only by `module`. */
  releaseDueEarnings({ actorId, isOps = false, isSystem = false } = {}) {
    this.killSwitch.assertEnabled("module");
    this.#ops(actorId, isOps, isSystem);
    const now = this.now();
    let released = 0; const byCurrency = {};
    for (const e of this.earnings.values()) {
      if (e.status !== "pending_hold" || e.availableAt > now) continue;
      e.status = "available";
      this.#touch(e);
      released += 1;
      byCurrency[e.currency] = (byCurrency[e.currency] ?? 0) + (e.netMinor - e.reversedMinor);
      this.#audit(actorId, "earning.release", "earning", e.id, e.profileId, { currency: e.currency });
    }
    return { released, netMinorByCurrency: byCurrency };
  }

  /**
   * Refund/chargeback reversal (parent system/ops only, safety path).
   * Unpaid portion is simply reversed; any portion already paid out becomes
   * an open debit against future earnings — history is never rewritten and
   * the creator sees exactly why. Reserved (in a live payout) earnings
   * cannot be reversed until that payout resolves.
   */
  reverseEarning({ earningId, actorId, isOps = false, isSystem = false, amountMinor = null, reason, reversalRef } = {}) {
    this.killSwitch.assertEnabled("module");
    this.#ops(actorId, isOps, isSystem);
    const e = this.earnings.get(earningId);
    if (!e) fail("NOT_FOUND", `earning not found: ${earningId}`);
    if (this.#profile(e.profileId).ownerId === actorId) fail("FORBIDDEN", "a creator cannot reverse their own earnings");
    const ref = reqString(reversalRef, "reversalRef", { min: 3, max: 200 });
    const prior = e.reversals.find((r) => r.ref === ref);
    if (prior) return { ...clone(e), replayed: true };
    const remaining = e.netMinor - e.reversedMinor;
    if (remaining <= 0) fail("INVALID_STATE", "earning is already fully reversed");
    const amount = amountMinor === null ? remaining : minorUnits(amountMinor, "amountMinor");
    if (amount > remaining) fail("VALIDATION", `reversal ${amount} exceeds remaining net ${remaining}`);
    const reservedLive = this.#liveReservedForEarning(e.id);
    if (reservedLive > 0) {
      fail("EARNING_RESERVED", "earning is reserved by a live payout; resolve or cancel that payout before reversing");
    }
    const cleanReason = reqString(reason, "reason", { min: 3, max: 500 });
    const unpaidPortion = Math.min(amount, remaining - e.paidOutMinor - e.settledCoverMinor);
    const debitMinor = amount - unpaidPortion;
    e.reversedMinor += amount;
    if (e.reversedMinor >= e.netMinor) e.status = "reversed";
    const rec = { ref, amountMinor: amount, debitMinor, reason: cleanReason, at: this.now() };
    e.reversals.push(rec);
    this.#touch(e);
    if (debitMinor > 0) {
      this.debits.push({
        id: this.idGen("debit"), profileId: e.profileId, earningId: e.id,
        amountMinor: debitMinor, currency: e.currency, reason: rec.reason,
        reversalRef: ref, at: rec.at,
      });
    }
    this.#audit(actorId, "earning.reverse", "earning", e.id, e.profileId,
      { amountMinor: amount, debitMinor, currency: e.currency, reason: rec.reason });
    return clone(e);
  }

  listEarnings({ profileId, actorId, isOps = false, status = null } = {}) {
    const p = this.#profile(profileId);
    if (!isOps && p.ownerId !== actorId) fail("FORBIDDEN", "earnings are visible to the creator and ops only");
    return [...this.earnings.values()]
      .filter((e) => e.profileId === p.id && (!status || e.status === status))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map(clone);
  }

  /**
   * Balance derived from recorded rows only, per currency. `availableMinor`
   * is what can actually be requested right now (spendable minus open
   * debits, floored at 0); any debit beyond spendable shows as
   * `shortfallMinor`, never hidden and never as a negative "available".
   */
  balanceFor(profileId) {
    const p = this.#profile(profileId);
    const byCurrency = {};
    const bucket = (cur) => (byCurrency[cur] ??= {
      currency: cur, grossMinor: 0, feesMinor: 0, pendingMinor: 0,
      spendableMinor: 0, reservedMinor: 0, paidOutMinor: 0,
      reversedMinor: 0, debitMinor: 0, availableMinor: 0, shortfallMinor: 0,
    });
    for (const e of this.earnings.values()) {
      if (e.profileId !== p.id) continue;
      const b = bucket(e.currency);
      b.grossMinor += e.grossMinor;
      b.feesMinor += e.feeMinor;
      b.reversedMinor += e.reversedMinor;
      b.paidOutMinor += e.paidOutMinor;
      b.reservedMinor += this.#liveReservedForEarning(e.id);
      const unallocated = e.netMinor - e.reversedMinor - e.allocatedMinor;
      if (e.status === "pending_hold") b.pendingMinor += Math.max(0, unallocated);
      else if (e.status === "available" || e.status === "paid_out") b.spendableMinor += Math.max(0, unallocated);
    }
    for (const d of this.debits) {
      if (d.profileId === p.id) bucket(d.currency).debitMinor += d.amountMinor;
    }
    for (const payout of this.payouts.values()) {
      if (payout.profileId === p.id && LIVE_PAYOUT.includes(payout.status)) {
        bucket(payout.currency).debitCoveredByReservedMinor =
          (bucket(payout.currency).debitCoveredByReservedMinor ?? 0) + payout.debitCoverMinor;
      }
    }
    for (const b of Object.values(byCurrency)) {
      b.debitCoveredByReservedMinor ??= 0;
      const uncoveredDebit = Math.max(0, b.debitMinor - b.debitCoveredByReservedMinor);
      b.availableMinor = Math.max(0, b.spendableMinor - uncoveredDebit);
      b.shortfallMinor = Math.max(0, uncoveredDebit - b.spendableMinor);
      delete b.spendableMinor;
    }
    return { profileId: p.id, source: "recorded_rows_only", byCurrency };
  }

  // ---- payout methods (tokenised destinations only) ----
  addPayoutMethod(input = {}) {
    this.killSwitch.assertEnabled("payouts");
    assertNoRawSecrets(input);
    const p = this.#ownProfile(input.profileId, input.actorId);
    if (!PAYOUT_METHOD_KINDS.includes(input.kind)) {
      fail("VALIDATION", `kind must be one of ${PAYOUT_METHOD_KINDS.join(", ")}`);
    }
    const destinationRef = reqString(input.destinationRef, "destinationRef", { min: 3, max: 200 });
    for (const m of this.methods.values()) {
      if (m.profileId === p.id && m.destinationRef === destinationRef && m.status !== "disabled") {
        fail("CONFLICT", "this payout destination is already registered");
      }
    }
    let last4 = null;
    if (input.last4 !== undefined && input.last4 !== null) {
      last4 = reqString(input.last4, "last4", { min: 2, max: 4 });
      if (!/^[0-9]{2,4}$/.test(last4)) fail("VALIDATION", "last4 must be 2-4 digits (masked display only)");
    }
    const at = this.now();
    const method = {
      id: this.idGen("method"), profileId: p.id, kind: input.kind,
      destinationRef, label: optString(input.label, "label", { max: 80 }), last4,
      status: "pending_verification", // pending_verification -> verified | rejected -> disabled
      verificationRef: null, rejectionReason: null,
      version: 1, createdAt: at, updatedAt: at,
    };
    this.methods.set(method.id, method);
    this.#audit(input.actorId, "payout_method.add", "payout_method", method.id, p.id, { kind: method.kind });
    return clone(method);
  }

  verifyPayoutMethod({ methodId, actorId, isOps = false, isSystem = false, verificationRef } = {}) {
    this.killSwitch.assertEnabled("module");
    this.#ops(actorId, isOps, isSystem);
    const m = this.methods.get(methodId);
    if (!m) fail("NOT_FOUND", `payout method not found: ${methodId}`);
    if (this.#profile(m.profileId).ownerId === actorId) fail("FORBIDDEN", "a creator cannot verify their own payout method");
    if (m.status !== "pending_verification") fail("INVALID_STATE", `only a pending_verification method can be verified (is ${m.status})`);
    m.status = "verified";
    m.verificationRef = reqString(verificationRef, "verificationRef", { max: 200 });
    this.#touch(m);
    this.#audit(actorId, "payout_method.verify", "payout_method", m.id, m.profileId, {});
    return clone(m);
  }

  rejectPayoutMethod({ methodId, actorId, isOps = false, reason } = {}) {
    this.killSwitch.assertEnabled("module");
    this.#ops(actorId, isOps);
    const m = this.methods.get(methodId);
    if (!m) fail("NOT_FOUND", `payout method not found: ${methodId}`);
    if (m.status !== "pending_verification") fail("INVALID_STATE", `only a pending_verification method can be rejected (is ${m.status})`);
    m.rejectionReason = reqString(reason, "reason", { min: 3, max: 500 });
    m.status = "rejected";
    this.#touch(m);
    this.#audit(actorId, "payout_method.reject", "payout_method", m.id, m.profileId, { reason: m.rejectionReason });
    return clone(m);
  }

  disablePayoutMethod({ methodId, actorId } = {}) {
    this.killSwitch.assertEnabled("module");
    const m = this.methods.get(methodId);
    if (!m) fail("NOT_FOUND", `payout method not found: ${methodId}`);
    this.#ownProfile(m.profileId, actorId);
    if (m.status === "disabled") fail("INVALID_STATE", "payout method is already disabled");
    for (const payout of this.payouts.values()) {
      if (payout.methodId === m.id && LIVE_PAYOUT.includes(payout.status)) {
        fail("INVALID_STATE", "a live payout uses this method; resolve or cancel it before disabling");
      }
    }
    m.status = "disabled";
    this.#touch(m);
    this.#audit(actorId, "payout_method.disable", "payout_method", m.id, m.profileId, {});
    return clone(m);
  }

  listPayoutMethods({ profileId, actorId, isOps = false } = {}) {
    const p = this.#profile(profileId);
    if (!isOps && p.ownerId !== actorId) fail("FORBIDDEN", "payout methods are visible to the creator and ops only");
    return [...this.methods.values()]
      .filter((m) => m.profileId === p.id)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .map((m) => {
        const view = clone(m);
        if (!isOps) delete view.destinationRef; // creator sees label/last4, not the token
        return view;
      });
  }

  // ---- payouts: requested -> approved -> processing -> paid | failed
  //      requested/approved -> rejected | cancelled (reservation released).
  //      `paid` is reachable ONLY from processing with a provider
  //      confirmation reference and exact amount/currency match. ----
  requestPayout(input = {}) {
    this.killSwitch.assertEnabled("payouts");
    assertNoRawSecrets(input);
    const p = this.#ownProfile(input.profileId, input.actorId);
    const idempotencyKey = reqString(input.idempotencyKey, "idempotencyKey", { min: 8, max: 200 });
    const amountMinor = minorUnits(input.amountMinor, "amountMinor");
    const cur = currencyOf(input.currency);
    for (const payout of this.payouts.values()) {
      if (payout.profileId !== p.id || payout.idempotencyKey !== idempotencyKey) continue;
      if (payout.amountMinor === amountMinor && payout.currency === cur && payout.methodId === input.methodId) {
        return { ...clone(payout), replayed: true };
      }
      fail("CONFLICT", "idempotencyKey was already used with different payout details");
    }
    if (p.payoutEligibility !== "verified") {
      fail("PAYOUT_NOT_ELIGIBLE", `payout eligibility is ${p.payoutEligibility}; identity/KYC verification must complete first`);
    }
    const method = this.methods.get(input.methodId);
    if (!method || method.profileId !== p.id) fail("NOT_FOUND", `payout method not found: ${input.methodId}`);
    if (method.status !== "verified") {
      fail("METHOD_NOT_VERIFIED", `payout method is ${method.status}; only a verified method can receive payouts`);
    }
    if (amountMinor < this.minPayoutMinor) {
      fail("BELOW_MINIMUM", `payout ${amountMinor} is below the minimum ${this.minPayoutMinor} minor units`);
    }
    const balance = this.balanceFor(p.id).byCurrency[cur];
    const available = balance?.availableMinor ?? 0;
    if (amountMinor > available) {
      fail("INSUFFICIENT_AVAILABLE",
        `requested ${amountMinor} ${cur} but only ${available} is available`
        + (balance?.pendingMinor ? ` (${balance.pendingMinor} still in hold` : "")
        + (balance?.shortfallMinor ? `, shortfall ${balance.shortfallMinor} from reversals` : "")
        + (balance?.pendingMinor || balance?.shortfallMinor ? ")" : ""));
    }
    // Reserve FIFO from available earnings; allocations make every minor
    // unit traceable and releasable if the payout does not complete.
    // Available is net of debits, so reserve amount + debit coverage: the
    // debit portion stays allocated to this payout's earnings and is
    // consumed when it pays (see confirmPayoutPaid), never double-counted.
    const debitCover = Math.min(balance.debitMinor, balance.reservedMinor + amountMinor);
    let toReserve = amountMinor + Math.max(0, debitCover - balance.reservedMinor);
    const allocations = [];
    const spendable = [...this.earnings.values()]
      .filter((e) => e.profileId === p.id && e.currency === cur && e.status === "available")
      .sort((a, b) => a.availableAt.localeCompare(b.availableAt) || a.createdAt.localeCompare(b.createdAt));
    for (const e of spendable) {
      if (toReserve <= 0) break;
      const free = e.netMinor - e.reversedMinor - e.allocatedMinor;
      if (free <= 0) continue;
      const take = Math.min(free, toReserve);
      e.allocatedMinor += take;
      this.#touch(e);
      allocations.push({ earningId: e.id, amountMinor: take, status: "reserved" });
      toReserve -= take;
    }
    if (toReserve > 0) fail("INSUFFICIENT_AVAILABLE", "available balance changed during reservation; retry");
    const at = this.now();
    const payout = {
      id: this.idGen("payout"), profileId: p.id, methodId: method.id,
      amountMinor, currency: cur, idempotencyKey,
      status: "requested",
      allocations, debitCoverMinor: allocations.reduce((s, a) => s + a.amountMinor, 0) - amountMinor,
      approvedBy: null, rejectedReason: null, cancelledBy: null,
      providerRef: null, processingStartedAt: null,
      confirmationRef: null, paidAt: null,
      failureReason: null, providerFailureRef: null,
      version: 1, createdAt: at, updatedAt: at,
    };
    this.payouts.set(payout.id, payout);
    this.#audit(input.actorId, "payout.request", "payout", payout.id, p.id, { amountMinor, currency: cur });
    return clone(payout);
  }

  #payout(id) {
    const payout = this.payouts.get(id);
    if (!payout) fail("NOT_FOUND", `payout not found: ${id}`);
    return payout;
  }

  #liveReservedForEarning(earningId, exceptPayoutId = null) {
    let n = 0;
    for (const payout of this.payouts.values()) {
      if (payout.id === exceptPayoutId || !LIVE_PAYOUT.includes(payout.status)) continue;
      for (const a of payout.allocations) {
        if (a.earningId === earningId && a.status === "reserved") n += a.amountMinor;
      }
    }
    return n;
  }

  #releaseAllocations(payout) {
    for (const a of payout.allocations) {
      if (a.status !== "reserved") continue;
      const e = this.earnings.get(a.earningId);
      if (e) { e.allocatedMinor -= a.amountMinor; this.#touch(e); }
      a.status = "released";
    }
  }

  approvePayout({ payoutId, actorId, isOps = false } = {}) {
    this.killSwitch.assertEnabled("payouts");
    this.#ops(actorId, isOps);
    const payout = this.#payout(payoutId);
    if (this.#profile(payout.profileId).ownerId === actorId) fail("FORBIDDEN", "a creator cannot approve their own payout");
    if (payout.status !== "requested") fail("INVALID_STATE", `only a requested payout can be approved (is ${payout.status})`);
    payout.status = "approved";
    payout.approvedBy = actorId;
    this.#touch(payout);
    this.#audit(actorId, "payout.approve", "payout", payout.id, payout.profileId, {});
    return clone(payout);
  }

  rejectPayout({ payoutId, actorId, isOps = false, reason } = {}) {
    this.killSwitch.assertEnabled("module");
    this.#ops(actorId, isOps);
    const payout = this.#payout(payoutId);
    if (!["requested", "approved"].includes(payout.status)) {
      fail("INVALID_STATE", `a ${payout.status} payout cannot be rejected`);
    }
    payout.rejectedReason = reqString(reason, "reason", { min: 3, max: 500 });
    payout.status = "rejected";
    this.#releaseAllocations(payout);
    this.#touch(payout);
    this.#audit(actorId, "payout.reject", "payout", payout.id, payout.profileId, { reason: payout.rejectedReason });
    return clone(payout);
  }

  cancelPayout({ payoutId, actorId } = {}) {
    this.killSwitch.assertEnabled("module");
    const payout = this.#payout(payoutId);
    this.#ownProfile(payout.profileId, actorId);
    if (!["requested", "approved"].includes(payout.status)) {
      fail("INVALID_STATE", `a ${payout.status} payout cannot be cancelled; processing payouts must resolve as paid or failed`);
    }
    payout.status = "cancelled";
    payout.cancelledBy = actorId;
    this.#releaseAllocations(payout);
    this.#touch(payout);
    this.#audit(actorId, "payout.cancel", "payout", payout.id, payout.profileId, {});
    return clone(payout);
  }

  /** Hands the payout to the licensed provider: records the provider
   *  reference and moves to `processing`. This is an instruction, NOT a
   *  payment — the creator-facing state stays `processing` until the
   *  provider confirms. */
  startPayoutProcessing({ payoutId, actorId, isOps = false, isSystem = false, providerRef } = {}) {
    this.killSwitch.assertEnabled("module");
    this.#ops(actorId, isOps, isSystem);
    const payout = this.#payout(payoutId);
    if (this.#profile(payout.profileId).ownerId === actorId) fail("FORBIDDEN", "a creator cannot process their own payout");
    if (payout.status !== "approved") fail("INVALID_STATE", `only an approved payout can enter processing (is ${payout.status})`);
    const ref = reqString(providerRef, "providerRef", { min: 3, max: 200 });
    for (const other of this.payouts.values()) {
      if (other.id !== payout.id && other.providerRef === ref) {
        fail("CONFLICT", `providerRef ${ref} is already attached to another payout`);
      }
    }
    payout.status = "processing";
    payout.providerRef = ref;
    payout.processingStartedAt = this.now();
    this.#touch(payout);
    this.#audit(actorId, "payout.processing", "payout", payout.id, payout.profileId, { providerRef: ref });
    return clone(payout);
  }

  confirmPayoutPaid({ payoutId, actorId, isOps = false, isSystem = false, confirmationRef, amountMinor, currency } = {}) {
    this.killSwitch.assertEnabled("module");
    this.#ops(actorId, isOps, isSystem);
    const payout = this.#payout(payoutId);
    if (this.#profile(payout.profileId).ownerId === actorId) fail("FORBIDDEN", "a creator cannot confirm their own payout as paid");
    const ref = reqString(confirmationRef, "confirmationRef", { min: 3, max: 200 });
    if (payout.status === "paid") {
      if (payout.confirmationRef === ref) return { ...clone(payout), replayed: true };
      fail("CONFLICT", "payout is already paid under a different confirmation reference");
    }
    if (payout.status !== "processing") {
      fail("INVALID_STATE", `a ${payout.status} payout cannot be confirmed paid; it must go through provider processing first`);
    }
    const reportedAmount = minorUnits(amountMinor, "amountMinor");
    const reportedCurrency = currencyOf(currency);
    if (reportedAmount !== payout.amountMinor || reportedCurrency !== payout.currency) {
      fail("AMOUNT_MISMATCH",
        `provider confirmed ${reportedAmount} ${reportedCurrency} but payout is ${payout.amountMinor} ${payout.currency}; not marking paid`);
    }
    payout.status = "paid";
    payout.confirmationRef = ref;
    payout.paidAt = this.now();
    // Settle allocations: payout amount is paid out; any debit-cover portion
    // consumes open debits (oldest first) instead of reaching the creator.
    let debitToConsume = payout.debitCoverMinor;
    for (const a of payout.allocations) {
      if (a.status !== "reserved") continue;
      const e = this.earnings.get(a.earningId);
      const coverPart = Math.min(a.amountMinor, debitToConsume);
      debitToConsume -= coverPart;
      a.status = "settled";
      a.paidOutMinor = a.amountMinor - coverPart;
      a.debitCoverMinor = coverPart;
      if (e) {
        e.paidOutMinor += a.paidOutMinor;
        e.settledCoverMinor += coverPart;
        const fullySettled = e.allocatedMinor >= e.netMinor - e.reversedMinor
          && this.#liveReservedForEarning(e.id, payout.id) === 0;
        if (fullySettled && e.status === "available") e.status = "paid_out";
        this.#touch(e);
      }
    }
    if (payout.debitCoverMinor > 0) {
      let left = payout.debitCoverMinor;
      this.debits = this.debits.filter((d) => {
        if (d.profileId !== payout.profileId || d.currency !== payout.currency || left <= 0) return true;
        if (d.amountMinor <= left) { left -= d.amountMinor; return false; }
        d.amountMinor -= left; left = 0; return true;
      });
    }
    this.#touch(payout);
    this.#audit(actorId, "payout.paid", "payout", payout.id, payout.profileId,
      { amountMinor: payout.amountMinor, currency: payout.currency, confirmationRef: ref });
    return clone(payout);
  }

  failPayout({ payoutId, actorId, isOps = false, isSystem = false, reason, providerFailureRef = null } = {}) {
    this.killSwitch.assertEnabled("module");
    this.#ops(actorId, isOps, isSystem);
    const payout = this.#payout(payoutId);
    if (!["approved", "processing"].includes(payout.status)) {
      fail("INVALID_STATE", `a ${payout.status} payout cannot be failed`);
    }
    payout.failureReason = reqString(reason, "reason", { min: 3, max: 500 });
    payout.status = "failed";
    payout.providerFailureRef = optString(providerFailureRef, "providerFailureRef", { max: 200 });
    this.#releaseAllocations(payout);
    this.#touch(payout);
    this.#audit(actorId, "payout.failed", "payout", payout.id, payout.profileId,
      { reason: payout.failureReason, providerFailureRef: payout.providerFailureRef });
    return clone(payout);
  }

  getPayout({ payoutId, actorId, isOps = false } = {}) {
    const payout = this.#payout(payoutId);
    if (!isOps && this.#profile(payout.profileId).ownerId !== actorId) {
      fail("FORBIDDEN", "payouts are visible to the creator and ops only");
    }
    return clone(payout);
  }

  listPayouts({ profileId, actorId, isOps = false, status = null } = {}) {
    const p = this.#profile(profileId);
    if (!isOps && p.ownerId !== actorId) fail("FORBIDDEN", "payouts are visible to the creator and ops only");
    return [...this.payouts.values()]
      .filter((x) => x.profileId === p.id && (!status || x.status === status))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map(clone);
  }

  /** Processing payouts older than the threshold need operator attention.
   *  They are reported stuck — never auto-paid and never auto-failed,
   *  because the provider outcome is genuinely unknown. */
  listStuckPayouts({ actorId, isOps = false } = {}) {
    this.#ops(actorId, isOps);
    const cutoff = Date.parse(this.now()) - this.stuckPayoutHours * 3_600_000;
    return [...this.payouts.values()]
      .filter((x) => x.status === "processing" && Date.parse(x.processingStartedAt) <= cutoff)
      .map((x) => ({
        ...clone(x),
        processingHours: Math.floor((Date.parse(this.now()) - Date.parse(x.processingStartedAt)) / 3_600_000),
      }));
  }

  // ---- summary / audit ----
  summaryForCreator({ profileId, actorId, isOps = false } = {}) {
    const p = this.#profile(profileId);
    if (!isOps && p.ownerId !== actorId) fail("FORBIDDEN", "summary is visible to the creator and ops only");
    const countBy = (rows, key) => rows.reduce((acc, r) => ((acc[r[key]] = (acc[r[key]] ?? 0) + 1), acc), {});
    const contents = [...this.contents.values()].filter((c) => c.profileId === p.id);
    const payouts = [...this.payouts.values()].filter((x) => x.profileId === p.id);
    return {
      profileId: p.id, handle: p.handle, status: p.status,
      payoutEligibility: p.payoutEligibility,
      source: "recorded_rows_only",
      followerCount: this.followerCount(p.id),
      contentsByStatus: countBy(contents, "status"),
      tiersByStatus: countBy([...this.tiers.values()].filter((t) => t.profileId === p.id), "status"),
      payoutsByStatus: countBy(payouts, "status"),
      // Per-currency only; amounts are never summed across currencies and
      // no projected/expected earnings are reported.
      balance: this.balanceFor(p.id).byCurrency,
    };
  }

  listAudit({ actorId, isOps = false, profileId = null, limit, offset } = {}) {
    const page = pageParams({ limit, offset });
    let rows = this.audit;
    if (profileId) {
      const p = this.#profile(profileId);
      if (!isOps && p.ownerId !== actorId) fail("FORBIDDEN", "audit is visible to the creator and ops only");
      rows = rows.filter((a) => a.profileId === p.id);
    } else if (!isOps) {
      fail("FORBIDDEN", "global audit requires ops");
    }
    return { total: rows.length, items: clone(rows.slice(page.offset, page.offset + page.limit)) };
  }
}
