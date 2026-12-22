// ধাপ ৯২২–৯২৫ সাধারণ ডিরেক্টরি মূল প্রবাহ। স্মৃতিভিত্তিক রেফারেন্স
// সেবা: উৎপাদনে Map-এর জায়গায় টেবিল বসবে, অনুমতি ও সততাই চুক্তি।
// পরিধি Midul-এর সংশোধন অনুযায়ী ডিজিটাল সেবা, অনলাইন
// প্রতিষ্ঠান, পেশাজীবী এবং শারীরিক ব্যবসা/দোকান — সবই
// তালিকাভুক্ত হতে পারে; digital-only বাধা এখানে নেই।
// শারীরিক ব্যবসার ওয়েবসাইট না থাকলেও চলে (websiteUrl null,
// যাচাই তখন সৎ unverified), বাকি ধরনে নিরাপদ https বাধ্যতামূলক।
// তালিকাভুক্তি সুপারিশ নয়, রেটিং নেই, অর্থে যাচাই-চিহ্ন কেনা
// যায় না। যাচাই শুধু সংযুক্ত verificationPort মিলিয়ে দিলে;
// অসংযুক্ত/ব্যর্থ/অমিলে সৎ `unverified`, ভুয়া চিহ্ন কখনো নয়।
// ব্যক্তিগত যোগাযোগের তথ্য শুধু আলাদা সম্মতি থাকলে, বিবরণে নয়।
import { fail } from "./errors.js";

// ভূমিকা ভাড়াটে-সদস্যপদ থেকে; কর্মী ভূমিকা (super_admin) শুধু
// staffGrant === true বাঁধা থাকলেই কার্যকর, নইলে denied। দেহ থেকে
// ভূমিকা/grant কখনো আসে না।
export const DIRECTORY_ROLES = Object.freeze([
  "category_admin", "moderator", "listing_owner", "viewer",
  "super_admin",
]);
export const STAFF_ROLES = Object.freeze(["super_admin"]);
export const LISTING_KINDS = Object.freeze([
  "digital_service", "online_institution", "professional",
  "physical_business",
]);
export const CATEGORY_STATES = Object.freeze(["active", "withdrawn"]);
export const LISTING_STATES = Object.freeze([
  "pending", "published", "rejected", "suspended", "withdrawn",
]);
export const VERIFICATION_LEVELS = Object.freeze([
  "unverified", "domain_verified", "identity_verified",
]);
export const REVIEW_STATES = Object.freeze([
  "pending", "approved", "rejected",
]);
export const CORRECTION_FIELDS = Object.freeze([
  "titleBn", "titleEn", "summaryBn", "summaryEn", "websiteUrl",
  "categorySlug",
]);
export const MAX_CATEGORY_DEPTH = 3;

const FORBIDDEN_BODY = ["tenantId", "tenant_id", "actorId", "actor_id",
  "role", "staffGrant", "isAdmin", "superAdmin", "status", "state",
  "ownerId", "owner_id", "claimantId", "reporterId",
  "verificationLevel", "verification_level", "verified",
  "rating", "ratings", "reviewCount", "stars", "featured", "paid",
  "payment", "ranking", "rank", "linkState", "depth", "childCount",
  "listingCount", "publishedListingCount", "createdBy", "reviewedBy",
  "onBehalfOf", "auditChain", "writesEnabled", "killSwitch",
  "verificationPortBound"];
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,63}$/;
const REF_RE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{1,255}$/;
const MARKUP_RE = /<[^>]*>|javascript:|on\w+\s*=|https?:\/\/|www\./i;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const EMAIL_IN_TEXT_RE = /[^\s@]+@[^\s@]+\.[^\s@]{2,}/;
const PHONE_IN_TEXT_RE = /(?:\+?880|0)1[3-9]\d{8}/;
const PHONE_RE = /^\+?[0-9][0-9 -]{6,19}$/;
const isText = (v, min, max) =>
  typeof v === "string" && v.trim().length >= min && v.length <= max
  && !/[\u0000-\u001f]/.test(v);
const norm = (v) => v.trim().toLocaleLowerCase("en");

export class DirectoryService {
  // verificationPort: async ({tenantId, listingSlug, websiteUrl,
  //   ownerId}) => {verified:true, tenantId, listingSlug, websiteUrl,
  //   ownerId, level:'domain_verified'|'identity_verified',
  //   evidenceRef, linkAlive:true|false}
  // অসংযুক্ত (null) হলে স্তর সৎ unverified থাকে, লিংকের অবস্থা
  // unknown; মৃত লিংক পোর্ট নিশ্চিত করলেই dead।
  constructor({ writesEnabled = true, killSwitch = null,
    verificationPort = null, portTimeoutMs = 5000,
    maxCategoriesPerTenant = 500, maxListingsPerTenant = 5000,
    maxListingsPerOwner = 100, maxPendingClaimsPerClaimant = 20,
    maxPendingCorrectionsPerReporter = 50,
    maxAuditRows = 5000 } = {}) {
    this.writesEnabled = writesEnabled;
    this.killSwitch = killSwitch;
    this.verificationPort = verificationPort;
    this.portTimeoutMs = portTimeoutMs;
    this.maxCategoriesPerTenant = maxCategoriesPerTenant;
    this.maxListingsPerTenant = maxListingsPerTenant;
    this.maxListingsPerOwner = maxListingsPerOwner;
    this.maxPendingClaimsPerClaimant = maxPendingClaimsPerClaimant;
    this.maxPendingCorrectionsPerReporter =
      maxPendingCorrectionsPerReporter;
    this.maxAuditRows = maxAuditRows;
    this.categories = new Map(); // `${tenantId}\0${slug}` -> record
    this.listings = new Map();
    this.claims = new Map();
    this.corrections = new Map();
    this.audit = []; this.auditDropped = 0; this.seq = 0;
  }
  #actor(actor) {
    if (!actor || !ID_RE.test(actor.tenantId ?? "")
      || !ID_RE.test(actor.actorId ?? "")
      || !DIRECTORY_ROLES.includes(actor.role)) fail("FORBIDDEN", 403);
    return actor;
  }
  #isStaff(actor) {
    return STAFF_ROLES.includes(actor.role)
      && actor.staffGrant === true;
  }
  #role(actor, ...roles) {
    this.#actor(actor);
    const ok = roles.some((r) => STAFF_ROLES.includes(r)
      ? actor.role === r && this.#isStaff(actor)
      : actor.role === r);
    if (!ok) fail("FORBIDDEN", 403);
  }
  #body(body, allowed) {
    if (!body || typeof body !== "object" || Array.isArray(body))
      fail("VALIDATION");
    for (const f of Object.keys(body))
      if (FORBIDDEN_BODY.includes(f) || !allowed.includes(f))
        fail("FORBIDDEN_FIELD");
    return body;
  }
  #frozen() {
    if (!this.writesEnabled) return true;
    if (this.killSwitch) {
      try { return this.killSwitch.isEnabled("directory") === false; }
      catch { return true; }
    }
    return false;
  }
  #writable() { if (this.#frozen()) fail("MODULE_DISABLED", 503); }
  isFrozen() { return this.#frozen(); }
  verificationPortBound() {
    return typeof this.verificationPort === "function";
  }
  #audit(actor, action, targetId, outcome = "ok") {
    // অডিটে যোগাযোগের তথ্য, প্রমাণের সূত্র বা প্রস্তাবিত মান থাকে না।
    this.audit.push({ seq: ++this.seq, tenantId: actor.tenantId,
      actorId: actor.actorId, role: actor.role, action, targetId,
      outcome });
    if (this.audit.length > this.maxAuditRows) {
      const removed = this.audit.length - this.maxAuditRows;
      this.audit.splice(0, removed); this.auditDropped += removed;
    }
  }
  #plain(value, min, max) {
    if (!isText(value, min, max)) fail("VALIDATION");
    if (MARKUP_RE.test(value)) fail("PLAIN_TEXT_ONLY", 422);
    if (EMAIL_IN_TEXT_RE.test(value) || PHONE_IN_TEXT_RE.test(value))
      fail("PERSONAL_DATA", 422);
    return value.trim();
  }
  #names(body) {
    return { nameBn: this.#plain(body.nameBn, 2, 120),
      nameEn: this.#plain(body.nameEn, 2, 120) };
  }
  #sortOrder(value) {
    if (value === undefined) return 0;
    if (!Number.isInteger(value) || value < 0 || value > 100000)
      fail("VALIDATION");
    return value;
  }
  #expectedRevision(body, rec) {
    if (body.expectedRevision !== undefined
      && body.expectedRevision !== rec.revision)
      fail("REVISION_CONFLICT", 409);
  }
  #reason(body) {
    if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED", 422);
    return this.#plain(body.reason, 3, 500);
  }
  #websiteUrl(value) {
    if (!isText(value, 8, 500)) fail("INVALID_URL", 422);
    let url;
    try { url = new URL(value.trim()); } catch {
      fail("INVALID_URL", 422);
    }
    const host = url.hostname.toLocaleLowerCase("en");
    // শুধু https, ব্যবহারকারীর তথ্য/খণ্ড/IP-ঠিকানা/localhost নয় —
    // ভুয়া লিংকে প্রতারণার সহজ পথগুলো বন্ধ; যাচাই তবু পোর্টের কাজ।
    if (url.protocol !== "https:" || url.username || url.password
      || url.hash || (url.port && url.port !== "443")
      || !host.includes(".") || host === "localhost"
      || host.endsWith(".local") || /^[0-9.]+$/.test(host)
      || host.includes(":"))
      fail("INVALID_URL", 422);
    url.hostname = host;
    return url.toString();
  }
  #contact(body, current = null) {
    const consent = body.contactConsent === undefined
      ? (current?.contactConsent ?? false) : body.contactConsent;
    if (typeof consent !== "boolean") fail("VALIDATION");
    const email = body.contactEmail === undefined
      ? (current?.contactEmail ?? null) : body.contactEmail;
    const phone = body.contactPhone === undefined
      ? (current?.contactPhone ?? null) : body.contactPhone;
    if (!consent && (email || phone)) fail("CONSENT_REQUIRED", 422);
    if (email !== null && email !== undefined
      && !(typeof email === "string" && EMAIL_RE.test(email.trim())))
      fail("VALIDATION");
    if (phone !== null && phone !== undefined
      && !(typeof phone === "string" && PHONE_RE.test(phone.trim())))
      fail("VALIDATION");
    return { contactConsent: consent,
      contactEmail: consent && email ? email.trim() : null,
      contactPhone: consent && phone ? phone.trim() : null };
  }
  #mine(map, actor) {
    return [...map.values()]
      .filter((r) => r.tenantId === actor.tenantId);
  }
  #categoryRec(actor, slug) {
    // অন্য ভাড়াটের রেকর্ড এই ভাড়াটের কাছে নেই বলেই উত্তর।
    const rec = typeof slug === "string"
      ? this.categories.get(`${actor.tenantId}\0${slug}`) : undefined;
    if (!rec) fail("NOT_FOUND", 404);
    return rec;
  }
  #categoryVisible(actor, rec) {
    if (rec.status !== "active"
      && !["category_admin", "moderator"].includes(actor.role))
      fail("NOT_FOUND", 404);
    return rec;
  }
  #depth(actor, rec) {
    let depth = 1, cur = rec;
    const seen = new Set([rec.slug]);
    while (cur.parentSlug) {
      cur = this.categories.get(`${actor.tenantId}\0${cur.parentSlug}`);
      if (!cur || seen.has(cur.slug)) fail("CYCLE", 422);
      seen.add(cur.slug); depth += 1;
    }
    return depth;
  }
  #categoryView(actor, rec) {
    const listings = this.#mine(this.listings, actor)
      .filter((l) => l.categorySlug === rec.slug);
    const privileged = ["category_admin", "moderator"]
      .includes(actor.role);
    return { slug: rec.slug, parentSlug: rec.parentSlug,
      nameBn: rec.nameBn, nameEn: rec.nameEn,
      sortOrder: rec.sortOrder, status: rec.status,
      depth: this.#depth(actor, rec),
      childCount: this.#mine(this.categories, actor)
        .filter((c) => c.parentSlug === rec.slug
          && (privileged || c.status === "active")).length,
      publishedListingCount: listings
        .filter((l) => l.status === "published").length,
      totalListingCount: privileged ? listings.length : null,
      revision: rec.revision };
  }
  #listingRec(actor, slug) {
    const rec = typeof slug === "string"
      ? this.listings.get(`${actor.tenantId}\0${slug}`) : undefined;
    if (!rec) fail("NOT_FOUND", 404);
    return rec;
  }
  #listingVisible(actor, rec) {
    const own = actor.role === "listing_owner"
      && rec.ownerId === actor.actorId;
    if (rec.status !== "published" && !own
      && actor.role !== "moderator") fail("NOT_FOUND", 404);
    return rec;
  }
  #listingView(actor, rec, detail = false) {
    const own = actor.role === "listing_owner"
      && rec.ownerId === actor.actorId;
    const privileged = own || actor.role === "moderator";
    return { slug: rec.slug, categorySlug: rec.categorySlug,
      kind: rec.kind, titleBn: rec.titleBn, titleEn: rec.titleEn,
      summaryBn: rec.summaryBn, summaryEn: rec.summaryEn,
      websiteUrl: rec.websiteUrl, status: rec.status,
      // যাচাই স্তর সবার কাছে সৎভাবে; কারণ শুধু মালিক/মডারেটরের।
      verificationLevel: rec.verificationLevel,
      verificationReason: privileged ? rec.verificationReason : null,
      linkState: rec.linkState,
      ownerId: privileged ? rec.ownerId : null,
      // যোগাযোগ শুধু সম্মতি থাকলে ও বিস্তারিত পর্দায়; খোঁজার
      // তালিকা থেকে সংগ্রহ করে স্প্যামের পথ বন্ধ।
      contactConsent: rec.contactConsent,
      contactEmail: detail && rec.contactConsent
        ? rec.contactEmail : null,
      contactPhone: detail && rec.contactConsent
        ? rec.contactPhone : null,
      revision: rec.revision };
  }
  #claimView(actor, rec) {
    const privileged = actor.role === "moderator"
      || (actor.role === "listing_owner"
        && rec.claimantId === actor.actorId);
    return { id: rec.id, listingSlug: rec.listingSlug,
      claimantId: privileged ? rec.claimantId : null,
      evidenceRef: privileged ? rec.evidenceRef : null,
      statement: privileged ? rec.statement : null,
      status: rec.status, reviewReason: rec.reviewReason,
      revision: rec.revision };
  }
  #correctionView(actor, rec) {
    const privileged = actor.role === "moderator"
      || rec.reporterId === actor.actorId;
    return { id: rec.id, listingSlug: rec.listingSlug,
      reporterId: privileged ? rec.reporterId : null,
      fieldName: rec.fieldName,
      suggestedValue: privileged ? rec.suggestedValue : null,
      status: rec.status, reviewReason: rec.reviewReason,
      revision: rec.revision };
  }
  #resetVerification(rec, reason) {
    rec.verificationLevel = "unverified";
    rec.verificationEvidenceRef = null;
    rec.verificationReason = reason;
    rec.linkState = "unknown";
  }

  createCategory(actor, body = {}) {
    this.#role(actor, "category_admin");
    this.#body(body, ["slug", "nameBn", "nameEn", "parentSlug",
      "sortOrder"]);
    if (!SLUG_RE.test(body.slug ?? "")) fail("VALIDATION");
    const names = this.#names(body);
    const sortOrder = this.#sortOrder(body.sortOrder);
    const parentSlug = body.parentSlug ?? null;
    const existing = this.categories
      .get(`${actor.tenantId}\0${body.slug}`);
    if (existing) {
      if (existing.nameBn === names.nameBn
        && existing.nameEn === names.nameEn
        && existing.parentSlug === parentSlug
        && existing.sortOrder === sortOrder)
        return this.#categoryView(actor, existing);
      fail("CATEGORY_EXISTS", 409);
    }
    this.#writable();
    if (this.#mine(this.categories, actor).length
      >= this.maxCategoriesPerTenant) fail("LIMIT_REACHED", 409);
    let parent = null;
    if (parentSlug !== null) {
      if (parentSlug === body.slug) fail("CYCLE", 422);
      parent = this.#categoryRec(actor, parentSlug);
      if (parent.status !== "active") fail("INVALID_STATE", 409);
      if (this.#depth(actor, parent) + 1 > MAX_CATEGORY_DEPTH)
        fail("DEPTH_LIMIT", 422);
    }
    for (const c of this.#mine(this.categories, actor)) {
      if (c.status === "active" && c.parentSlug === parentSlug
        && (norm(c.nameBn) === norm(names.nameBn)
          || norm(c.nameEn) === norm(names.nameEn)))
        fail("DUPLICATE_CATEGORY", 409);
    }
    const rec = { tenantId: actor.tenantId, slug: body.slug, ...names,
      parentSlug, sortOrder, status: "active", revision: 1 };
    this.categories.set(`${actor.tenantId}\0${body.slug}`, rec);
    this.#audit(actor, "category.create", body.slug);
    return this.#categoryView(actor, rec);
  }
  listCategories(actor) {
    this.#role(actor, "category_admin", "moderator", "listing_owner",
      "viewer");
    const privileged = ["category_admin", "moderator"]
      .includes(actor.role);
    const categories = this.#mine(this.categories, actor)
      .filter((c) => privileged || c.status === "active")
      .sort((a, b) => a.sortOrder - b.sortOrder
        || a.slug.localeCompare(b.slug))
      .map((c) => this.#categoryView(actor, c));
    return { categories, verificationPortBound:
      this.verificationPortBound(), writesFrozen: this.isFrozen(),
      auditChain: false };
  }
  getCategory(actor, slug) {
    this.#role(actor, "category_admin", "moderator", "listing_owner",
      "viewer");
    const rec = this.#categoryVisible(actor,
      this.#categoryRec(actor, slug));
    return this.#categoryView(actor, rec);
  }
  withdrawCategory(actor, slug, body = {}) {
    this.#role(actor, "category_admin", "super_admin");
    this.#body(body, ["reason", "expectedRevision"]);
    const rec = this.#categoryRec(actor, slug);
    this.#expectedRevision(body, rec);
    if (rec.status === "withdrawn")
      return this.#categoryView(
        { ...actor, role: "category_admin" }, rec);
    this.#reason(body);
    // শ্রেণি মুছলে আইটেমের অবস্থা: কঠিন মোছা নেই; সক্রিয়
    // উপশ্রেণি/আইটেম থাকলে প্রত্যাহারও নয় — প্রতিদ্বন্দ্বীকে
    // শ্রেণি বদলে লুকানোর পথ এখানেই বন্ধ। কিল-সুইচেও চলে।
    const inUse = this.#mine(this.categories, actor)
      .some((c) => c.parentSlug === slug && c.status === "active")
      || this.#mine(this.listings, actor)
        .some((l) => l.categorySlug === slug
          && l.status !== "withdrawn");
    if (inUse) fail("CATEGORY_IN_USE", 409);
    rec.status = "withdrawn"; rec.revision += 1;
    this.#audit(actor, "category.withdraw", slug);
    return this.#categoryView(
      { ...actor, role: "category_admin" }, rec);
  }

  #listingFields(actor, body, current = null) {
    const categorySlug = body.categorySlug
      ?? current?.categorySlug;
    if (!SLUG_RE.test(categorySlug ?? "")) fail("VALIDATION");
    const category = this.#categoryRec(actor, categorySlug);
    if (category.status !== "active") fail("INVALID_STATE", 409);
    const kind = body.kind ?? current?.kind;
    if (!LISTING_KINDS.includes(kind)) fail("VALIDATION");
    const publicConsent = body.publicConsent === undefined
      ? (current?.publicConsent ?? false) : body.publicConsent;
    if (publicConsent !== true) fail("CONSENT_REQUIRED", 422);
    return { categorySlug, kind, publicConsent,
      titleBn: body.titleBn === undefined && current
        ? current.titleBn : this.#plain(body.titleBn, 2, 160),
      titleEn: body.titleEn === undefined && current
        ? current.titleEn : this.#plain(body.titleEn, 2, 160),
      summaryBn: body.summaryBn === undefined && current
        ? current.summaryBn : this.#plain(body.summaryBn, 10, 1000),
      summaryEn: body.summaryEn === undefined && current
        ? current.summaryEn : this.#plain(body.summaryEn, 10, 1000),
      // শারীরিক ব্যবসা/দোকানের ওয়েবসাইট ঐচ্ছিক (null চলবে);
      // বাকি ধরনে নিরাপদ https ছাড়া জমা নয়।
      websiteUrl: body.websiteUrl === undefined && current
        ? current.websiteUrl
        : body.websiteUrl === null && kind === "physical_business"
          ? null : this.#websiteUrl(body.websiteUrl),
      ...this.#contact(body, current) };
  }
  #checkDuplicateListing(actor, fields, exceptSlug = null) {
    for (const l of this.#mine(this.listings, actor)) {
      if (l.slug === exceptSlug || l.status === "withdrawn") continue;
      if ((fields.websiteUrl !== null
          && l.websiteUrl === fields.websiteUrl)
        || (l.categorySlug === fields.categorySlug
          && (norm(l.titleBn) === norm(fields.titleBn)
            || norm(l.titleEn) === norm(fields.titleEn))))
        fail("DUPLICATE_LISTING", 409,
          l.status === "published"
            ? { existingSlug: l.slug } : undefined);
    }
  }
  createListing(actor, body = {}) {
    this.#role(actor, "listing_owner");
    this.#body(body, ["slug", "categorySlug", "kind", "titleBn",
      "titleEn", "summaryBn", "summaryEn", "websiteUrl",
      "publicConsent", "contactConsent", "contactEmail",
      "contactPhone"]);
    if (!SLUG_RE.test(body.slug ?? "")) fail("VALIDATION");
    const fields = this.#listingFields(actor, body);
    const existing = this.listings.get(`${actor.tenantId}\0${body.slug}`);
    if (existing) {
      const same = existing.ownerId === actor.actorId
        && Object.keys(fields).every((k) => existing[k] === fields[k]);
      if (same) return this.#listingView(actor, existing, true);
      fail("LISTING_EXISTS", 409);
    }
    this.#writable();
    const mine = this.#mine(this.listings, actor);
    if (mine.length >= this.maxListingsPerTenant
      || mine.filter((l) => l.ownerId === actor.actorId
        && l.status !== "withdrawn").length
        >= this.maxListingsPerOwner)
      fail("LIMIT_REACHED", 409);
    this.#checkDuplicateListing(actor, fields);
    const rec = { tenantId: actor.tenantId, slug: body.slug,
      ownerId: actor.actorId, ...fields, status: "pending",
      verificationLevel: "unverified",
      verificationEvidenceRef: null,
      verificationReason: "not_requested", linkState: "unknown",
      revision: 1 };
    this.listings.set(`${actor.tenantId}\0${body.slug}`, rec);
    this.#audit(actor, "listing.create", body.slug);
    return this.#listingView(actor, rec, true);
  }
  getListing(actor, slug) {
    this.#role(actor, "category_admin", "moderator", "listing_owner",
      "viewer");
    const rec = this.#listingVisible(actor,
      this.#listingRec(actor, slug));
    return this.#listingView(actor, rec, true);
  }
  updateListing(actor, slug, body = {}) {
    this.#role(actor, "listing_owner");
    this.#body(body, ["categorySlug", "kind", "titleBn", "titleEn",
      "summaryBn", "summaryEn", "websiteUrl", "publicConsent",
      "contactConsent", "contactEmail", "contactPhone",
      "expectedRevision"]);
    const rec = this.#listingRec(actor, slug);
    if (rec.ownerId !== actor.actorId) fail("NOT_FOUND", 404);
    if (rec.status === "withdrawn" || rec.status === "suspended")
      fail("INVALID_STATE", 409);
    this.#writable();
    this.#expectedRevision(body, rec);
    const fields = this.#listingFields(actor, body, rec);
    this.#checkDuplicateListing(actor, fields, slug);
    const substantive = ["categorySlug", "kind", "titleBn", "titleEn",
      "summaryBn", "summaryEn", "websiteUrl"]
      .some((k) => fields[k] !== rec[k]);
    Object.assign(rec, fields);
    if (substantive) {
      // প্রকাশিত আইটেম বদলে অন্য সেবা বসানো নয়: আবার পর্যালোচনা,
      // আর আগের যাচাই-চিহ্ন নতুন তথ্যে টেকে না।
      if (rec.status === "published" || rec.status === "rejected")
        rec.status = "pending";
      this.#resetVerification(rec, "listing_changed");
    }
    rec.revision += 1;
    this.#audit(actor, "listing.update", slug);
    return this.#listingView(actor, rec, true);
  }
  withdrawListing(actor, slug, body = {}) {
    this.#role(actor, "listing_owner", "moderator", "super_admin");
    this.#body(body, ["reason", "expectedRevision"]);
    const rec = this.#listingRec(actor, slug);
    if (actor.role === "listing_owner"
      && rec.ownerId !== actor.actorId) fail("NOT_FOUND", 404);
    this.#expectedRevision(body, rec);
    if (rec.status === "withdrawn")
      return this.#listingView(
        actor.role === "super_admin"
          ? { ...actor, role: "moderator" } : actor, rec, true);
    this.#reason(body);
    // প্রত্যাহার কিল-সুইচ/বন্ধ অবস্থাতেও চলে; তথ্য মুছে যায় না।
    rec.status = "withdrawn"; rec.revision += 1;
    this.#audit(actor, "listing.withdraw", slug);
    return this.#listingView(
      actor.role === "super_admin"
        ? { ...actor, role: "moderator" } : actor, rec, true);
  }
  reviewListing(actor, slug, body = {}) {
    this.#role(actor, "moderator");
    this.#body(body, ["decision", "reason", "expectedRevision"]);
    const rec = this.#listingRec(actor, slug);
    this.#writable();
    this.#expectedRevision(body, rec);
    const reason = this.#reason(body);
    if (body.decision === "approve") {
      if (!["pending", "suspended"].includes(rec.status))
        fail("INVALID_STATE", 409);
      rec.status = "published";
    } else if (body.decision === "reject") {
      if (rec.status !== "pending") fail("INVALID_STATE", 409);
      rec.status = "rejected";
    } else if (body.decision === "suspend") {
      if (rec.status !== "published") fail("INVALID_STATE", 409);
      rec.status = "suspended";
    } else fail("VALIDATION");
    rec.revision += 1;
    this.#audit(actor, `listing.review.${body.decision}`, slug);
    return { ...this.#listingView(actor, rec, true),
      reviewReason: reason };
  }
  async #callPort(port, arg) {
    let timer;
    try {
      return await Promise.race([port(arg),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error("timeout")),
            this.portTimeoutMs);
        })]);
    } finally { clearTimeout(timer); }
  }
  async verifyListing(actor, slug, body = {}) {
    this.#role(actor, "listing_owner", "moderator");
    this.#body(body, ["expectedRevision"]);
    const rec = this.#listingRec(actor, slug);
    if (actor.role === "listing_owner"
      && rec.ownerId !== actor.actorId) fail("NOT_FOUND", 404);
    if (rec.status !== "published") fail("INVALID_STATE", 409);
    this.#writable();
    this.#expectedRevision(body, rec);
    let level = "unverified", evidenceRef = null, reason = null;
    let linkState = "unknown";
    if (!this.verificationPortBound()) reason = "port_unbound";
    else {
      try {
        const echo = await this.#callPort(this.verificationPort,
          { tenantId: actor.tenantId, listingSlug: rec.slug,
            websiteUrl: rec.websiteUrl, ownerId: rec.ownerId });
        const matches = echo?.tenantId === actor.tenantId
          && echo.listingSlug === rec.slug
          && echo.websiteUrl === rec.websiteUrl
          && echo.ownerId === rec.ownerId;
        if (!matches) reason = "port_mismatch";
        else if (echo.linkAlive === false) {
          linkState = "dead"; reason = "link_dead";
        } else if (echo.verified === true
          && ["domain_verified", "identity_verified"]
            .includes(echo.level)
          && REF_RE.test(echo.evidenceRef ?? "")) {
          level = echo.level; evidenceRef = echo.evidenceRef;
          linkState = echo.linkAlive === true ? "alive" : "unknown";
        } else reason = "not_verified";
      } catch { reason = "port_failed"; }
    }
    // পুনঃযাচাইয়ে আগের চিহ্ন টেকে না: পোর্ট এখন মিলিয়ে না দিলে
    // স্তর নেমে unverified — মেয়াদোত্তীর্ণ চিহ্ন দেখানো নয়।
    rec.verificationLevel = level;
    rec.verificationEvidenceRef = evidenceRef;
    rec.verificationReason = reason;
    rec.linkState = linkState;
    rec.revision += 1;
    this.#audit(actor, "listing.verify", slug,
      level === "unverified" ? `unverified:${reason}` : "ok");
    return this.#listingView(actor, rec, true);
  }
  revokeVerification(actor, slug, body = {}) {
    this.#role(actor, "moderator");
    this.#body(body, ["reason", "expectedRevision"]);
    const rec = this.#listingRec(actor, slug);
    this.#expectedRevision(body, rec);
    this.#reason(body);
    this.#resetVerification(rec, "revoked");
    rec.revision += 1;
    this.#audit(actor, "listing.verification.revoke", slug);
    return this.#listingView(actor, rec, true);
  }

  claimListing(actor, slug, body = {}) {
    this.#role(actor, "listing_owner");
    this.#body(body, ["evidenceRef", "statement"]);
    const rec = this.#listingVisible(actor,
      this.#listingRec(actor, slug));
    if (rec.status !== "published") fail("INVALID_STATE", 409);
    if (rec.ownerId === actor.actorId) fail("OWN_LISTING", 409);
    if (!REF_RE.test(body.evidenceRef ?? ""))
      fail("EVIDENCE_REQUIRED", 422);
    const statement = this.#plain(body.statement, 10, 1000);
    const duplicate = this.#mine(this.claims, actor).find((c) =>
      c.listingSlug === slug && c.claimantId === actor.actorId
      && c.status === "pending");
    if (duplicate) return this.#claimView(actor, duplicate);
    this.#writable();
    if (this.#mine(this.claims, actor).filter((c) =>
      c.claimantId === actor.actorId && c.status === "pending")
      .length >= this.maxPendingClaimsPerClaimant)
      fail("LIMIT_REACHED", 409);
    const claim = { tenantId: actor.tenantId,
      id: `claim-${this.seq + 1}`, listingSlug: slug,
      claimantId: actor.actorId, evidenceRef: body.evidenceRef,
      statement, status: "pending", reviewReason: null, revision: 1 };
    this.claims.set(`${actor.tenantId}\0${claim.id}`, claim);
    this.#audit(actor, "claim.create", slug);
    // দাবি জমা মানেই মালিকানা বদল নয়; পর্যালোচনা পর্যন্ত আগের
    // মালিকই থাকে।
    return this.#claimView(actor, claim);
  }
  listClaims(actor) {
    this.#role(actor, "moderator");
    return { claims: this.#mine(this.claims, actor)
      .map((c) => this.#claimView(actor, c)), auditChain: false };
  }
  reviewClaim(actor, claimId, body = {}) {
    this.#role(actor, "moderator");
    this.#body(body, ["decision", "reason", "expectedRevision"]);
    const claim = typeof claimId === "string"
      ? this.claims.get(`${actor.tenantId}\0${claimId}`) : undefined;
    if (!claim) fail("NOT_FOUND", 404);
    this.#writable();
    this.#expectedRevision(body, claim);
    if (claim.status !== "pending") fail("INVALID_STATE", 409);
    const reason = this.#reason(body);
    if (body.decision === "approve") {
      const rec = this.#listingRec(actor, claim.listingSlug);
      if (rec.status !== "published") fail("INVALID_STATE", 409);
      rec.ownerId = claim.claimantId;
      // হস্তান্তরে আগের যাচাই ও যোগাযোগ-সম্মতি টেকে না; নতুন
      // মালিকের সম্মতি/পর্যালোচনা ছাড়া আবার প্রকাশ নয়।
      rec.contactConsent = false;
      rec.contactEmail = null; rec.contactPhone = null;
      rec.status = "pending";
      this.#resetVerification(rec, "ownership_transferred");
      rec.revision += 1;
      claim.status = "approved";
    } else if (body.decision === "reject") {
      claim.status = "rejected";
    } else fail("VALIDATION");
    claim.reviewReason = reason; claim.revision += 1;
    this.#audit(actor, `claim.review.${body.decision}`,
      claim.listingSlug);
    return this.#claimView(actor, claim);
  }

  #correctionValue(actor, fieldName, value) {
    if (fieldName === "websiteUrl") return this.#websiteUrl(value);
    if (fieldName === "categorySlug") {
      if (!SLUG_RE.test(value ?? "")) fail("VALIDATION");
      const category = this.#categoryRec(actor, value);
      if (category.status !== "active") fail("INVALID_STATE", 409);
      return value;
    }
    return this.#plain(value,
      fieldName.startsWith("summary") ? 10 : 2,
      fieldName.startsWith("summary") ? 1000 : 160);
  }
  submitCorrection(actor, slug, body = {}) {
    this.#role(actor, "viewer", "listing_owner");
    this.#body(body, ["fieldName", "suggestedValue"]);
    const rec = this.#listingVisible(actor,
      this.#listingRec(actor, slug));
    if (rec.status !== "published") fail("INVALID_STATE", 409);
    if (!CORRECTION_FIELDS.includes(body.fieldName))
      fail("VALIDATION");
    const suggestedValue = this.#correctionValue(actor,
      body.fieldName, body.suggestedValue);
    const duplicate = this.#mine(this.corrections, actor).find((c) =>
      c.listingSlug === slug && c.reporterId === actor.actorId
      && c.fieldName === body.fieldName
      && c.suggestedValue === suggestedValue && c.status === "pending");
    if (duplicate) return this.#correctionView(actor, duplicate);
    this.#writable();
    if (this.#mine(this.corrections, actor).filter((c) =>
      c.reporterId === actor.actorId && c.status === "pending")
      .length >= this.maxPendingCorrectionsPerReporter)
      fail("LIMIT_REACHED", 409);
    const correction = { tenantId: actor.tenantId,
      id: `correction-${this.seq + 1}`, listingSlug: slug,
      reporterId: actor.actorId, fieldName: body.fieldName,
      suggestedValue, status: "pending", reviewReason: null,
      revision: 1 };
    this.corrections.set(`${actor.tenantId}\0${correction.id}`,
      correction);
    this.#audit(actor, "correction.create", slug);
    return this.#correctionView(actor, correction);
  }
  listCorrections(actor) {
    this.#role(actor, "moderator");
    return { corrections: this.#mine(this.corrections, actor)
      .map((c) => this.#correctionView(actor, c)),
      auditChain: false };
  }
  reviewCorrection(actor, correctionId, body = {}) {
    this.#role(actor, "moderator");
    this.#body(body, ["decision", "reason", "expectedRevision"]);
    const correction = typeof correctionId === "string"
      ? this.corrections.get(`${actor.tenantId}\0${correctionId}`)
      : undefined;
    if (!correction) fail("NOT_FOUND", 404);
    this.#writable();
    this.#expectedRevision(body, correction);
    if (correction.status !== "pending") fail("INVALID_STATE", 409);
    const reason = this.#reason(body);
    if (body.decision === "approve") {
      const rec = this.#listingRec(actor, correction.listingSlug);
      if (rec.status !== "published") fail("INVALID_STATE", 409);
      const value = this.#correctionValue(actor,
        correction.fieldName, correction.suggestedValue);
      const fields = { categorySlug: rec.categorySlug,
        kind: rec.kind, titleBn: rec.titleBn, titleEn: rec.titleEn,
        summaryBn: rec.summaryBn, summaryEn: rec.summaryEn,
        websiteUrl: rec.websiteUrl, publicConsent: rec.publicConsent,
        contactConsent: rec.contactConsent,
        contactEmail: rec.contactEmail,
        contactPhone: rec.contactPhone,
        [correction.fieldName]: value };
      this.#checkDuplicateListing(actor, fields, rec.slug);
      rec[correction.fieldName] = value;
      if (["titleBn", "titleEn", "websiteUrl", "categorySlug"]
        .includes(correction.fieldName))
        this.#resetVerification(rec, "correction_applied");
      rec.revision += 1;
      correction.status = "approved";
    } else if (body.decision === "reject") {
      correction.status = "rejected";
    } else fail("VALIDATION");
    correction.reviewReason = reason; correction.revision += 1;
    this.#audit(actor, `correction.review.${body.decision}`,
      correction.listingSlug);
    return this.#correctionView(actor, correction);
  }

  search(actor, query = {}) {
    this.#role(actor, "category_admin", "moderator", "listing_owner",
      "viewer");
    if (!query || typeof query !== "object" || Array.isArray(query))
      fail("VALIDATION");
    for (const f of Object.keys(query))
      if (!["q", "categorySlug", "kind", "verificationLevel", "limit"]
        .includes(f)) fail("FORBIDDEN_FIELD");
    const q = query.q === undefined ? "" : query.q;
    if (typeof q !== "string" || q.length > 100) fail("VALIDATION");
    if (query.kind !== undefined
      && !LISTING_KINDS.includes(query.kind)) fail("VALIDATION");
    if (query.verificationLevel !== undefined
      && !VERIFICATION_LEVELS.includes(query.verificationLevel))
      fail("VALIDATION");
    const limit = query.limit === undefined ? 20 : query.limit;
    if (!Number.isInteger(limit) || limit < 1 || limit > 50)
      fail("VALIDATION");
    let categorySlugs = null;
    if (query.categorySlug !== undefined) {
      const root = this.#categoryVisible(actor,
        this.#categoryRec(actor, query.categorySlug));
      categorySlugs = new Set([root.slug]);
      let grew = true;
      while (grew) {
        grew = false;
        for (const c of this.#mine(this.categories, actor))
          if (c.status === "active" && c.parentSlug
            && categorySlugs.has(c.parentSlug)
            && !categorySlugs.has(c.slug)) {
            categorySlugs.add(c.slug); grew = true;
          }
      }
    }
    // বিশেষ চিহ্ন আক্ষরিক লেখা হিসেবেই মেলে; বন্ধ/প্রত্যাহার/
    // মৃত-লিংকের আইটেম দর্শকের ফলাফলে আসে না।
    const needle = norm(q);
    const privileged = actor.role === "moderator";
    const results = this.#mine(this.listings, actor)
      .filter((l) => l.status === "published")
      .filter((l) => privileged || l.linkState !== "dead")
      .filter((l) => !categorySlugs
        || categorySlugs.has(l.categorySlug))
      .filter((l) => !query.kind || l.kind === query.kind)
      .filter((l) => !query.verificationLevel
        || l.verificationLevel === query.verificationLevel)
      .filter((l) => !needle
        || [l.titleBn, l.titleEn, l.summaryBn, l.summaryEn, l.slug]
          .some((v) => norm(v).includes(needle)))
      .sort((a, b) =>
        VERIFICATION_LEVELS.indexOf(b.verificationLevel)
          - VERIFICATION_LEVELS.indexOf(a.verificationLevel)
        || a.titleEn.localeCompare(b.titleEn)
        || a.slug.localeCompare(b.slug))
      .slice(0, limit)
      .map((l) => this.#listingView(actor, l, false));
    return { results, resultCount: results.length,
      verificationPortBound: this.verificationPortBound(),
      writesFrozen: this.isFrozen(), auditChain: false };
  }
  screenData(actor) {
    const categories = this.listCategories(actor);
    const found = this.search(actor, {});
    return { role: actor.role, categories: categories.categories,
      listings: found.results,
      verificationPortBound: this.verificationPortBound(),
      writesFrozen: this.isFrozen(), auditChain: false };
  }
  auditTrail(actor) {
    this.#role(actor, "super_admin");
    return { auditChain: false, auditDropped: this.auditDropped,
      rows: this.audit.filter((r) => r.tenantId === actor.tenantId)
        .map((r) => ({ ...r })) };
  }
  stats(actor) {
    this.#role(actor, "super_admin");
    const listings = this.#mine(this.listings, actor);
    const by = (rows, key) => Object.fromEntries(
      [...new Set(rows.map((r) => r[key]))].sort()
        .map((v) => [v, rows.filter((r) => r[key] === v).length]));
    return { customers: 0, revenue: 0, pilot: 0, auditChain: false,
      categories: this.#mine(this.categories, actor).length,
      listings: listings.length,
      listingsByStatus: by(listings, "status"),
      listingsByVerification: by(listings, "verificationLevel"),
      pendingClaims: this.#mine(this.claims, actor)
        .filter((c) => c.status === "pending").length,
      pendingCorrections: this.#mine(this.corrections, actor)
        .filter((c) => c.status === "pending").length,
      verificationPortBound: this.verificationPortBound(),
      writesFrozen: this.isFrozen() };
  }
}
