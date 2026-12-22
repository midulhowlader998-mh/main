// ধাপ ৫৮১–৫৮৫ ডিরেক্টরি সেবা-স্তর। একটিমাত্র নিয়ম-জায়গা: পর্দা ও
// পথ সবাই এই চুক্তি মানে। বিদ্যমান developer মডিউল ছোঁয়া হয়নি।
//
// সততার ভিত্তি:
// - প্রকাশ্য তালিকায় শুধু public + approved + published + অনুমোদন-প্রমাণ
//   থাকা বস্তু; private/draft/rejected/yanked/withdrawn কখনো নয়, আর
//   সরাসরি ঠিকানাতেও একই NOT_FOUND (অস্তিত্ব ফাঁস নয়)।
// - তালিকা হাতে ঢোকানো যায় না: sync শুধু পরিচালক/সুপার-অ্যাডমিনের,
//   অনুমোদিত সিদ্ধান্তের প্রমাণসহ; ডেভেলপার নিজে তালিকাভুক্ত হন না।
// - মূল্য free/paid আসল তথ্য থেকে; paid অধিকার entitlement port
//   অসংযুক্ত থাকলে "pending" — ভুয়া owned কখনো নয়।
// - রেটিং/পর্যালোচনা শুধু যাচাইকৃত বসানো থেকে; install port অসংযুক্ত
//   থাকলে সৎ খালি/unavailable। ডাউনলোড/বসানোর সংখ্যা দেখানোই হয় না
//   (উৎস নেই, ভুয়া সংখ্যা নয়)।
// - ঠিকানা শুধু স্লাগ দিয়ে; কাঁচা পরিচয়-সংখ্যা URL-এ নেই।
import { randomBytes } from "node:crypto";
import { fail } from "./errors.js";

export const DIRECTORY_KINDS = Object.freeze(["theme", "plugin", "app"]);
export const DIRECTORY_ROLES = Object.freeze(
  ["visitor", "site_owner", "developer", "directory_manager", "super_admin"]);
export const REVIEW_STATES = Object.freeze(["draft", "approved", "rejected"]);
export const PUBLISH_STATES = Object.freeze(["unpublished", "published", "yanked", "withdrawn"]);
export const REPORT_REASONS = Object.freeze(
  ["spam", "malware", "copyright", "misleading", "broken", "other"]);
export const SORTS = Object.freeze(["name", "newest", "price_asc", "price_desc", "rating"]);
const RESERVED_SLUGS = new Set(["categories", "developers", "private", "admin", "api",
  "directory", "reports", "reviews", "screen", "stats", "audit"]);
const FORBIDDEN_BODY = ["tenantId", "tenant_id", "actorId", "actor_id", "role",
  "rating", "ratings", "reviewCount", "downloads", "downloadCount", "installs",
  "installCount", "owned", "entitlement", "verifiedInstall", "isAdmin", "superAdmin"];
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const TOKEN_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const VERSION_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z.-]+))?$/;

const cleanText = (v, max, min = 1) => {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t.length >= min && t.length <= max && !/[<>\u0000-\u001f]/.test(t) ? t : null;
};
const cleanSlug = (v) =>
  typeof v === "string" && v.length >= 3 && v.length <= 64 && SLUG_RE.test(v)
    && !RESERVED_SLUGS.has(v) ? v : null;
const cleanTokens = (v, maxItems) => {
  if (!Array.isArray(v) || v.length > maxItems) return null;
  const out = [];
  for (const item of v) {
    if (typeof item !== "string" || item.length < 2 || item.length > 40
      || !TOKEN_RE.test(item) || out.includes(item)) return null;
    out.push(item);
  }
  return out;
};
export const isPublicListing = (l) => Boolean(l)
  && l.visibility === "public" && l.reviewState === "approved"
  && l.publishState === "published" && Boolean(l.approvalRef);

export class DirectoryService {
  // পোর্ট: entitlementChecker/installVerifier অসংযুক্ত থাকলে সৎ
  // pending/unavailable; ভুয়া owned/রেটিং কখনো নয়।
  constructor({ now = () => Date.now(), writesEnabled = true,
    entitlementChecker = null, installVerifier = null,
    maxReportsPerWindow = 10, reportWindowSec = 3600,
    maxAuditRows = 5000, maxHistoryRows = 100 } = {}) {
    this.now = now; this.writesEnabled = writesEnabled;
    this.entitlementChecker = entitlementChecker;
    this.installVerifier = installVerifier;
    this.maxReportsPerWindow = maxReportsPerWindow;
    this.reportWindowSec = reportWindowSec;
    this.maxAuditRows = maxAuditRows; this.maxHistoryRows = maxHistoryRows;
    this.listings = new Map();  // slug -> record (স্লাগ বিশ্বব্যাপী অনন্য)
    this.reports = new Map();   // reportRef -> record
    this.reviews = new Map();   // reviewRef -> record
    this.audit = []; this.auditDropped = 0;
    this.seq = 0;
  }
  #actor(actor, { required = true } = {}) {
    if (!actor || actor.role === "visitor" || actor.role == null) {
      if (required) fail("FORBIDDEN", 403);
      return { tenantId: null, actorId: null, role: "visitor", developerSlug: null };
    }
    if (!ID_RE.test(actor.tenantId ?? "") || !ID_RE.test(actor.actorId ?? "")
      || !DIRECTORY_ROLES.includes(actor.role)) fail("FORBIDDEN", 403);
    return { tenantId: actor.tenantId, actorId: actor.actorId, role: actor.role,
      developerSlug: cleanSlug(actor.developerSlug) };
  }
  #body(body) {
    if (!body || typeof body !== "object" || Array.isArray(body)) fail("VALIDATION");
    for (const f of FORBIDDEN_BODY) if (f in body) fail("FORBIDDEN_FIELD");
    return body;
  }
  #writable() { if (!this.writesEnabled) fail("MODULE_DISABLED", 503); }
  #audit(tenantId, actorId, action, targetSlug, outcome) {
    this.audit.push({ seq: ++this.seq, at: new Date(this.now()).toISOString(),
      tenantId, actorId, action, targetSlug, outcome });
    if (this.audit.length > this.maxAuditRows) {
      this.audit.splice(0, this.audit.length - this.maxAuditRows);
      this.auditDropped += 1;
    }
  }
  #history(listing, event, detail = {}) {
    listing.history.push({ seq: ++this.seq, at: new Date(this.now()).toISOString(),
      event, ...detail });
    if (listing.history.length > this.maxHistoryRows)
      listing.history.splice(0, listing.history.length - this.maxHistoryRows);
    listing.updatedSeq = this.seq;
  }

  // ---- তালিকা sync (অনুমোদিত সিদ্ধান্তের প্রতিফলন, হাতে ঢোকানো নয়) ----
  syncListing(actor, body = {}) {
    const a = this.#actor(actor); this.#body(body); this.#writable();
    if (a.role !== "directory_manager" && a.role !== "super_admin") fail("FORBIDDEN", 403);
    const slug = cleanSlug(body.slug);
    const titleBn = cleanText(body.titleBn, 120), titleEn = cleanText(body.titleEn, 120);
    const summaryBn = cleanText(body.summaryBn, 500), summaryEn = cleanText(body.summaryEn, 500);
    const categories = cleanTokens(body.categories ?? [], 5);
    const tags = cleanTokens(body.tags ?? [], 10);
    const devSlug = cleanSlug(body.developer?.slug);
    const devName = cleanText(body.developer?.displayName, 80);
    const ownerActorId = body.developer?.actorId == null ? null
      : (ID_RE.test(body.developer.actorId) ? body.developer.actorId : undefined);
    if (!slug || !titleBn || !titleEn || !summaryBn || !summaryEn
      || !categories || !tags || !devSlug || !devName || ownerActorId === undefined)
      fail("VALIDATION");
    if (!DIRECTORY_KINDS.includes(body.kind)) fail("VALIDATION");
    if (!["public", "private"].includes(body.visibility ?? "public")) fail("VALIDATION");
    if (!REVIEW_STATES.includes(body.reviewState)) fail("VALIDATION");
    if (!PUBLISH_STATES.includes(body.publishState)) fail("VALIDATION");
    const approvalRef = body.approvalRef == null ? null : cleanText(body.approvalRef, 128);
    if (body.approvalRef != null && !approvalRef) fail("VALIDATION");
    // অনুমোদন-বাঁধন: approved মানেই প্রমাণ; প্রমাণ ছাড়া প্রকাশ নয়।
    if (body.reviewState === "approved" && !approvalRef) fail("APPROVAL_REQUIRED", 409);
    if (body.reviewState !== "approved" && approvalRef) fail("VALIDATION");
    if (body.publishState === "published" && body.reviewState !== "approved")
      fail("APPROVAL_REQUIRED", 409);
    if (typeof body.version !== "string" || !VERSION_RE.test(body.version)) fail("VALIDATION");
    const compat = body.compatibility ?? {};
    for (const k of ["platformMin", "platformMax"])
      if (compat[k] != null && !VERSION_RE.test(compat[k])) fail("VALIDATION");
    const price = body.price ?? {};
    let cleanPrice;
    if (price.type === "free") {
      if (price.amountMinor != null && price.amountMinor !== 0) fail("VALIDATION");
      cleanPrice = { type: "free", amountMinor: 0, currency: null };
    } else if (price.type === "paid") {
      if (!Number.isSafeInteger(price.amountMinor) || price.amountMinor < 1
        || price.amountMinor > 100_000_000 || !/^[A-Z]{3}$/.test(price.currency ?? ""))
        fail("VALIDATION");
      cleanPrice = { type: "paid", amountMinor: price.amountMinor, currency: price.currency };
    } else fail("VALIDATION");
    const media = body.media ?? [];
    if (!Array.isArray(media) || media.length > 8
      || media.some((m) => typeof m !== "string" || m.length > 500
        || !m.startsWith("https://") || /[<>\s]/.test(m))) fail("VALIDATION");
    const idem = body.idempotencyKey == null ? null : cleanText(body.idempotencyKey, 128);
    if (body.idempotencyKey != null && !idem) fail("VALIDATION");

    const existing = this.listings.get(slug);
    if (existing && existing.tenantId !== a.tenantId) fail("SLUG_CONFLICT", 409);
    if (existing && idem && existing.lastIdempotencyKey === idem)
      return { slug, duplicate: true, public: isPublicListing(existing) };
    const record = existing ?? { slug, tenantId: a.tenantId, history: [],
      createdSeq: ++this.seq, updatedSeq: this.seq, withdrawReason: null };
    const before = existing ? { price: existing.price, version: existing.version,
      publishState: existing.publishState } : null;
    Object.assign(record, { kind: body.kind, titleBn, titleEn, summaryBn, summaryEn,
      categories, tags, visibility: body.visibility ?? "public",
      reviewState: body.reviewState, publishState: body.publishState,
      approvalRef, version: body.version,
      compatibility: { platformMin: compat.platformMin ?? null,
        platformMax: compat.platformMax ?? null },
      price: cleanPrice, media: [...media],
      developer: { slug: devSlug, displayName: devName }, ownerActorId,
      lastIdempotencyKey: idem ?? record.lastIdempotencyKey ?? null });
    if (record.publishState !== "withdrawn") record.withdrawReason = null;
    this.listings.set(slug, record);
    if (!existing) this.#history(record, "created", { version: record.version });
    else {
      if (before.version !== record.version)
        this.#history(record, "version", { from: before.version, to: record.version });
      if (JSON.stringify(before.price) !== JSON.stringify(record.price))
        this.#history(record, "price", { from: before.price, to: record.price });
      if (before.publishState !== record.publishState)
        this.#history(record, "state", { from: before.publishState, to: record.publishState });
      if (before.version === record.version
        && JSON.stringify(before.price) === JSON.stringify(record.price)
        && before.publishState === record.publishState)
        this.#history(record, "updated", { version: record.version });
    }
    this.#audit(a.tenantId, a.actorId, "listing.sync", slug, "ok");
    return { slug, duplicate: false, public: isPublicListing(record) };
  }
  withdrawListing(actor, slug, reason) {
    const a = this.#actor(actor);
    if (a.role !== "directory_manager" && a.role !== "super_admin") fail("FORBIDDEN", 403);
    const clean = cleanText(reason, 300);
    if (!clean) fail("VALIDATION");
    const l = this.listings.get(slug);
    if (!l || l.tenantId !== a.tenantId) fail("NOT_FOUND", 404);
    if (l.publishState === "withdrawn")
      return { slug, withdrawn: true, duplicate: true };
    // প্রত্যাহার kill-switch-এর বাইরেও চলবে: ক্ষতিকর তালিকা সরানো নিরাপত্তা-কাজ।
    l.publishState = "withdrawn"; l.withdrawReason = clean;
    this.#history(l, "withdrawn", {});
    this.#audit(a.tenantId, a.actorId, "listing.withdraw", slug, "ok");
    return { slug, withdrawn: true, duplicate: false };
  }

  // ---- অধিকার ও রেটিং (আসল port ছাড়া সৎ pending/খালি) ----
  async #entitlement(actor, listing) {
    if (listing.price.type === "free") return { state: "free" };
    if (!actor || actor.role === "visitor") return { state: "sign_in" };
    if (typeof this.entitlementChecker !== "function") return { state: "pending" };
    try {
      const r = await this.entitlementChecker(
        { tenantId: actor.tenantId, actorId: actor.actorId, slug: listing.slug });
      if (r && r.owned === true) return { state: "owned" };
      if (r && r.owned === false) return { state: "not_owned" };
      return { state: "pending" };
    } catch { return { state: "pending" }; }
  }
  #ratingSummary(slug) {
    if (typeof this.installVerifier !== "function")
      return { state: "unavailable", average: null, count: null, distribution: null };
    const rows = [...this.reviews.values()]
      .filter((r) => r.slug === slug && !r.hidden);
    if (!rows.length)
      return { state: "empty", average: null, count: 0,
        distribution: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 } };
    const distribution = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
    let sum = 0;
    for (const r of rows) { distribution[r.stars] += 1; sum += r.stars; }
    return { state: "rated", count: rows.length,
      average: Math.round((sum / rows.length) * 10) / 10, distribution };
  }
  async #publicView(actor, l, { detail = false } = {}) {
    const view = { slug: l.slug, url: `/directory/${l.slug}`, kind: l.kind,
      titleBn: l.titleBn, titleEn: l.titleEn,
      summaryBn: l.summaryBn, summaryEn: l.summaryEn,
      categories: [...l.categories], tags: [...l.tags],
      price: { ...l.price }, version: l.version,
      compatibility: { ...l.compatibility }, media: [...l.media],
      developer: { slug: l.developer.slug, displayName: l.developer.displayName,
        url: `/directory/developers/${l.developer.slug}` },
      rating: this.#ratingSummary(l.slug),
      entitlement: await this.#entitlement(actor, l) };
    if (detail) view.history = l.history
      .filter((h) => ["created", "version", "price"].includes(h.event))
      .map((h) => ({ event: h.event, at: h.at,
        ...(h.from !== undefined ? { from: h.from, to: h.to } : {}),
        ...(h.version ? { version: h.version } : {}) }));
    return view;
  }

  // ---- প্রকাশ্য পাঠ: বিভাগ/ট্যাগ/খোঁজ/ছাঁকনি/ক্রম আসল তথ্য থেকে ----
  #publicListings() {
    return [...this.listings.values()].filter(isPublicListing);
  }
  categories() {
    const counts = new Map(), tagCounts = new Map(), kindCounts = new Map();
    let free = 0, paid = 0;
    for (const l of this.#publicListings()) {
      for (const c of l.categories) counts.set(c, (counts.get(c) ?? 0) + 1);
      for (const t of l.tags) tagCounts.set(t, (tagCounts.get(t) ?? 0) + 1);
      kindCounts.set(l.kind, (kindCounts.get(l.kind) ?? 0) + 1);
      if (l.price.type === "free") free += 1; else paid += 1;
    }
    const sorted = (m) => [...m.entries()].map(([name, count]) => ({ name, count }))
      .sort((x, y) => y.count - x.count || x.name.localeCompare(y.name));
    return { categories: sorted(counts), tags: sorted(tagCounts),
      kinds: sorted(kindCounts), prices: { free, paid },
      total: this.#publicListings().length };
  }
  async listListings(actor, query = {}) {
    const a = this.#actor(actor, { required: false });
    const q = query.q == null || query.q === "" ? null : cleanText(String(query.q), 100);
    if (query.q && !q) fail("VALIDATION");
    for (const [key, allowed] of [["kind", DIRECTORY_KINDS], ["price", ["free", "paid"]]])
      if (query[key] != null && query[key] !== "" && !allowed.includes(query[key]))
        fail("VALIDATION");
    for (const key of ["category", "tag"])
      if (query[key] != null && query[key] !== ""
        && !TOKEN_RE.test(String(query[key]))) fail("VALIDATION");
    const sort = query.sort ?? "name";
    if (!SORTS.includes(sort)) fail("VALIDATION");
    const limit = query.limit == null ? 20 : Number(query.limit);
    const offset = query.offset == null ? 0 : Number(query.offset);
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 50
      || !Number.isSafeInteger(offset) || offset < 0) fail("VALIDATION");
    let rows = this.#publicListings();
    if (query.kind) rows = rows.filter((l) => l.kind === query.kind);
    if (query.category) rows = rows.filter((l) => l.categories.includes(query.category));
    if (query.tag) rows = rows.filter((l) => l.tags.includes(query.tag));
    if (query.price) rows = rows.filter((l) => l.price.type === query.price);
    if (q) {
      const needle = q.toLowerCase();
      rows = rows.filter((l) => [l.titleBn, l.titleEn, l.summaryBn, l.summaryEn,
        l.slug, l.developer.displayName, ...l.tags, ...l.categories]
        .some((s) => s.toLowerCase().includes(needle)));
    }
    const byName = (x, y) => x.titleEn.localeCompare(y.titleEn)
      || x.slug.localeCompare(y.slug);
    if (sort === "name") rows.sort(byName);
    else if (sort === "newest") rows.sort((x, y) => y.updatedSeq - x.updatedSeq || byName(x, y));
    else if (sort === "price_asc")
      rows.sort((x, y) => x.price.amountMinor - y.price.amountMinor || byName(x, y));
    else if (sort === "price_desc")
      rows.sort((x, y) => y.price.amountMinor - x.price.amountMinor || byName(x, y));
    else rows.sort((x, y) => {
      const rx = this.#ratingSummary(x.slug), ry = this.#ratingSummary(y.slug);
      const ax = rx.average ?? -1, ay = ry.average ?? -1;
      return ay - ax || (ry.count ?? 0) - (rx.count ?? 0) || byName(x, y);
    });
    const total = rows.length;
    const page = rows.slice(offset, offset + limit);
    const listings = [];
    for (const l of page) listings.push(await this.#publicView(a, l));
    return { listings, total, limit, offset, sort,
      facets: this.categories() };
  }
  async getListing(actor, slug) {
    const a = this.#actor(actor, { required: false });
    const l = this.listings.get(slug);
    if (!isPublicListing(l)) fail("NOT_FOUND", 404);
    return this.#publicView(a, l, { detail: true });
  }
  async developerProfile(actor, developerSlug) {
    const a = this.#actor(actor, { required: false });
    const rows = this.#publicListings()
      .filter((l) => l.developer.slug === developerSlug)
      .sort((x, y) => x.titleEn.localeCompare(y.titleEn));
    if (!rows.length) fail("NOT_FOUND", 404);
    const listings = [];
    for (const l of rows) listings.push(await this.#publicView(a, l));
    return { developer: { slug: developerSlug,
      displayName: rows[0].developer.displayName,
      url: `/directory/developers/${developerSlug}` },
      listings, total: rows.length };
  }

  // ---- ব্যক্তিগত দৃশ্য: নিজ ভাড়াটের বাইরে অস্তিত্বও ফাঁস নয় ----
  #privateView(a, l) {
    const staff = a.role === "directory_manager" || a.role === "super_admin";
    return { slug: l.slug, url: `/directory/${l.slug}`, kind: l.kind,
      titleBn: l.titleBn, titleEn: l.titleEn, visibility: l.visibility,
      reviewState: l.reviewState, publishState: l.publishState,
      public: isPublicListing(l), version: l.version, price: { ...l.price },
      categories: [...l.categories], tags: [...l.tags],
      developer: { ...l.developer, url: `/directory/developers/${l.developer.slug}` },
      withdrawReason: l.withdrawReason,
      ...(staff ? { approvalRef: l.approvalRef } : {}) };
  }
  #canPrivate(a, l) {
    if (!l || l.tenantId !== a.tenantId) return false;
    if (a.role === "directory_manager" || a.role === "super_admin") return true;
    return a.role === "developer"
      && (l.ownerActorId === a.actorId
        || (a.developerSlug && l.developer.slug === a.developerSlug));
  }
  listPrivate(actor) {
    const a = this.#actor(actor);
    if (!["developer", "directory_manager", "super_admin"].includes(a.role))
      fail("FORBIDDEN", 403);
    const rows = [...this.listings.values()].filter((l) => this.#canPrivate(a, l))
      .sort((x, y) => x.slug.localeCompare(y.slug));
    return { listings: rows.map((l) => this.#privateView(a, l)), total: rows.length };
  }
  getPrivate(actor, slug) {
    const a = this.#actor(actor);
    const l = this.listings.get(slug);
    if (!this.#canPrivate(a, l)) {
      this.#audit(a.tenantId, a.actorId, "listing.private_read", slug ?? null, "denied");
      fail("NOT_FOUND", 404);
    }
    return this.#privateView(a, l);
  }

  // ---- পর্যালোচনা: শুধু যাচাইকৃত বসানো ----
  async submitReview(actor, slug, body = {}) {
    const a = this.#actor(actor); this.#body(body); this.#writable();
    const l = this.listings.get(slug);
    if (!isPublicListing(l)) fail("NOT_FOUND", 404);
    if (!Number.isSafeInteger(body.stars) || body.stars < 1 || body.stars > 5)
      fail("VALIDATION");
    const text = body.text == null || body.text === "" ? null : cleanText(body.text, 1000);
    if (body.text && !text) fail("VALIDATION");
    if (typeof this.installVerifier !== "function") fail("INSTALL_UNBOUND", 503);
    let verified = false;
    try {
      const r = await this.installVerifier(
        { tenantId: a.tenantId, actorId: a.actorId, slug });
      if (!r || typeof r.verifiedInstall !== "boolean") fail("INSTALL_UNBOUND", 503);
      verified = r.verifiedInstall;
    } catch (e) {
      if (e?.code === "INSTALL_UNBOUND") throw e;
      fail("INSTALL_UNBOUND", 503);
    }
    if (!verified) fail("REVIEW_NOT_VERIFIED", 403);
    if (l.ownerActorId === a.actorId && l.tenantId === a.tenantId)
      fail("SELF_REVIEW", 403); // নিজের বস্তুতে নিজের তারকা নয়
    const existing = [...this.reviews.values()].find((r) => r.slug === slug
      && r.tenantId === a.tenantId && r.actorId === a.actorId);
    if (existing) {
      existing.stars = body.stars; existing.text = text;
      existing.updatedSeq = ++this.seq;
      this.#audit(a.tenantId, a.actorId, "review.update", slug, "ok");
      return { reviewRef: existing.ref, slug, stars: existing.stars, duplicate: true,
        rating: this.#ratingSummary(slug) };
    }
    const ref = "rev_" + randomBytes(9).toString("base64url");
    this.reviews.set(ref, { ref, slug, listingTenantId: l.tenantId,
      tenantId: a.tenantId, actorId: a.actorId, stars: body.stars, text,
      hidden: false, createdSeq: ++this.seq, updatedSeq: this.seq });
    this.#audit(a.tenantId, a.actorId, "review.create", slug, "ok");
    return { reviewRef: ref, slug, stars: body.stars, duplicate: false,
      rating: this.#ratingSummary(slug) };
  }
  listReviews(slug) {
    const l = this.listings.get(slug);
    if (!isPublicListing(l)) fail("NOT_FOUND", 404);
    if (typeof this.installVerifier !== "function")
      return { slug, rating: this.#ratingSummary(slug), reviews: [], total: null };
    const rows = [...this.reviews.values()]
      .filter((r) => r.slug === slug && !r.hidden)
      .sort((x, y) => y.updatedSeq - x.updatedSeq);
    return { slug, rating: this.#ratingSummary(slug), total: rows.length,
      reviews: rows.map((r) => ({ stars: r.stars, text: r.text,
        reviewer: { bn: "যাচাইকৃত বসানোকারী", en: "Verified installer" } })) };
  }
  hideReview(actor, slug, reviewRef, hidden = true) {
    const a = this.#actor(actor);
    if (a.role !== "directory_manager" && a.role !== "super_admin") fail("FORBIDDEN", 403);
    const r = this.reviews.get(reviewRef);
    if (!r || r.slug !== slug || r.listingTenantId !== a.tenantId) fail("NOT_FOUND", 404);
    r.hidden = hidden === true;
    this.#audit(a.tenantId, a.actorId, "review.hide", slug, r.hidden ? "hidden" : "shown");
    return { slug, hidden: r.hidden, rating: this.#ratingSummary(slug) };
  }

  // ---- তালিকা রিপোর্ট ----
  reportListing(actor, slug, body = {}) {
    const a = this.#actor(actor); this.#body(body); this.#writable();
    const l = this.listings.get(slug);
    if (!isPublicListing(l)) fail("NOT_FOUND", 404);
    if (!REPORT_REASONS.includes(body.reason)) fail("VALIDATION");
    const details = body.details == null || body.details === ""
      ? null : cleanText(body.details, 1000);
    if (body.details && !details) fail("VALIDATION");
    const open = [...this.reports.values()].find((r) => r.slug === slug
      && r.tenantId === a.tenantId && r.actorId === a.actorId
      && r.reason === body.reason && r.status === "open");
    if (open) return { reportRef: open.ref, slug, status: open.status, duplicate: true };
    const cutoff = this.now() - this.reportWindowSec * 1000;
    const recent = [...this.reports.values()].filter((r) => r.tenantId === a.tenantId
      && r.actorId === a.actorId && r.createdAtMs > cutoff).length;
    if (recent >= this.maxReportsPerWindow) fail("RATE_LIMITED", 429);
    const ref = "rep_" + randomBytes(9).toString("base64url");
    this.reports.set(ref, { ref, slug, listingTenantId: l.tenantId,
      tenantId: a.tenantId, actorId: a.actorId, reason: body.reason, details,
      status: "open", resolutionNote: null,
      createdAtMs: this.now(), createdSeq: ++this.seq });
    this.#audit(a.tenantId, a.actorId, "listing.report", slug, "ok");
    return { reportRef: ref, slug, status: "open", duplicate: false };
  }
  myReports(actor) {
    const a = this.#actor(actor);
    const rows = [...this.reports.values()]
      .filter((r) => r.tenantId === a.tenantId && r.actorId === a.actorId)
      .sort((x, y) => y.createdSeq - x.createdSeq);
    return { reports: rows.map((r) => ({ reportRef: r.ref, slug: r.slug,
      reason: r.reason, status: r.status })), total: rows.length };
  }
  listReports(actor) {
    const a = this.#actor(actor);
    if (a.role !== "directory_manager" && a.role !== "super_admin") fail("FORBIDDEN", 403);
    const rows = [...this.reports.values()]
      .filter((r) => r.listingTenantId === a.tenantId)
      .sort((x, y) => y.createdSeq - x.createdSeq);
    return { reports: rows.map((r) => ({ reportRef: r.ref, slug: r.slug,
      reason: r.reason, details: r.details, status: r.status,
      resolutionNote: r.resolutionNote })), total: rows.length };
  }
  resolveReport(actor, reportRef, body = {}) {
    const a = this.#actor(actor); this.#body(body);
    if (a.role !== "directory_manager" && a.role !== "super_admin") fail("FORBIDDEN", 403);
    if (!["reviewed", "actioned", "dismissed"].includes(body.status)) fail("VALIDATION");
    const note = body.note == null || body.note === "" ? null : cleanText(body.note, 500);
    if (body.note && !note) fail("VALIDATION");
    const r = this.reports.get(reportRef);
    if (!r || r.listingTenantId !== a.tenantId) fail("NOT_FOUND", 404);
    if (r.status !== "open") fail("INVALID_STATE", 409);
    r.status = body.status; r.resolutionNote = note;
    this.#audit(a.tenantId, a.actorId, "report.resolve", r.slug, body.status);
    return { reportRef: r.ref, slug: r.slug, status: r.status };
  }

  auditTrail(actor) {
    const a = this.#actor(actor);
    if (a.role !== "directory_manager" && a.role !== "super_admin") fail("FORBIDDEN", 403);
    const rows = this.audit.filter((r) => r.tenantId === a.tenantId);
    return { audit: rows, total: rows.length, dropped: this.auditDropped,
      auditChain: false };
  }
  stats(actor) {
    const a = this.#actor(actor);
    if (a.role !== "super_admin") fail("FORBIDDEN", 403);
    const mine = [...this.listings.values()].filter((l) => l.tenantId === a.tenantId);
    return { tenantId: a.tenantId, listings: mine.length,
      publicListings: mine.filter(isPublicListing).length,
      withdrawn: mine.filter((l) => l.publishState === "withdrawn").length,
      openReports: [...this.reports.values()]
        .filter((r) => r.listingTenantId === a.tenantId && r.status === "open").length,
      entitlementBound: typeof this.entitlementChecker === "function",
      installBound: typeof this.installVerifier === "function",
      customers: 0, revenue: 0, pilot: 0 };
  }
}
