// ধাপ ৬১১–৬১৫ মিনি-অ্যাপ বাজার সেবা-স্তর। একটিমাত্র নিয়ম-জায়গা:
// পর্দা ও পথ সবাই এই চুক্তি মানে। বিদ্যমান developer মডিউল ছোঁয়া হয়নি।
//
// সততার ভিত্তি:
// - বাজারে শুধু public + approved + published + অনুমোদন-প্রমাণ থাকা
//   মিনি-অ্যাপ; private/draft/rejected/yanked/withdrawn কখনো নয়, আর
//   সরাসরি ঠিকানাতেও একই NOT_FOUND (অস্তিত্ব ফাঁস নয়)।
// - শিশু-নিরাপত্তা: প্রতিটি তালিকার বয়স-শ্রেণি (everyone/teen/adult);
//   দর্শকের বয়স-শ্রেণি হোস্ট অধিবেশন থেকে। অজানা বয়স প্রাপ্তবয়স্ক
//   প্রমাণ নয় — অজানা ও শিশু শুধু everyone তালিকা দেখেন/ইনস্টল করেন,
//   বয়স-অনুপযুক্ত তালিকায় একই NOT_FOUND। everyone তালিকা সংবেদনশীল
//   অনুমতি চাইতেই পারে না; teen তালিকা payments.request পারে না।
// - তালিকা হাতে ঢোকানো যায় না: sync শুধু বাজার-পরিচালক/সুপার-অ্যাডমিনের,
//   অনুমোদিত সিদ্ধান্তের প্রমাণসহ; ডেভেলপার নিজে তালিকাভুক্ত হন না।
// - মূল্য free/paid আসল তথ্য থেকে; paid অধিকার entitlement port
//   অসংযুক্ত থাকলে "pending" — ভুয়া owned কখনো নয়, ইনস্টলও নয়।
// - ইনস্টলের আগে অনুমতির সারাংশ ও স্পষ্ট সম্মতি বাধ্যতামূলক; সম্মতি
//   দেওয়া অনুমতির সেট চাওয়া সেটের সঙ্গে হুবহু মিলতে হবে। install
//   port অসংযুক্ত থাকলে সৎ ৫০৩ INSTALL_UNBOUND — ভুয়া "ইনস্টল হয়েছে"
//   কখনো নয়, কোনো ইনস্টল-রেকর্ডও তৈরি হয় না।
// - রেটিং/পর্যালোচনা শুধু যাচাইকৃত ইনস্টল থেকে; যাচাই port অসংযুক্ত
//   থাকলে রেটিং unavailable ও সংখ্যা null। ডাউনলোড/ইনস্টলের সংখ্যা
//   দেখানোই হয় না (উৎস নেই, ভুয়া সংখ্যা নয়)।
// - ঠিকানা শুধু স্লাগ দিয়ে; কাঁচা পরিচয়-সংখ্যা URL-এ নেই।
import { randomBytes } from "node:crypto";
import { fail } from "./errors.js";

export const MARKET_ROLES = Object.freeze(
  ["visitor", "member", "developer", "market_manager", "super_admin"]);
export const REVIEW_STATES = Object.freeze(["draft", "approved", "rejected"]);
export const PUBLISH_STATES = Object.freeze(
  ["unpublished", "published", "yanked", "withdrawn"]);
export const AGE_RATINGS = Object.freeze(["everyone", "teen", "adult"]);
export const AGE_BANDS = Object.freeze(["child", "teen", "adult", "unknown"]);
export const REPORT_REASONS = Object.freeze(
  ["spam", "malware", "copyright", "misleading", "broken", "child_safety", "other"]);
export const SORTS = Object.freeze(["name", "newest", "price_asc", "price_desc", "rating"]);
// অনুমতির তালিকা: ঝুঁকির স্তরসহ। সংবেদনশীল অনুমতি সম্মতি-পর্দায়
// আলাদা সতর্কতায় দেখায়; everyone তালিকায় এগুলো নিষিদ্ধ।
export const MINI_APP_PERMISSIONS = Object.freeze({
  "profile.read": { risk: "safe", bn: "আপনার নাম ও ছবি পড়া", en: "Read your name and photo" },
  "notifications.send": { risk: "safe", bn: "বিজ্ঞপ্তি পাঠানো", en: "Send notifications" },
  "storage.private": { risk: "safe", bn: "নিজের আলাদা জায়গায় তথ্য রাখা", en: "Store data in its own private space" },
  "network.external": { risk: "moderate", bn: "বাইরের সার্ভারে যোগাযোগ", en: "Contact external servers" },
  "identity.verify": { risk: "moderate", bn: "পরিচয় যাচাইয়ের ফল জানা", en: "See identity verification result" },
  "location.read": { risk: "sensitive", bn: "আপনার অবস্থান জানা", en: "Know your location" },
  "camera.capture": { risk: "sensitive", bn: "ক্যামেরা ব্যবহার", en: "Use the camera" },
  "microphone.capture": { risk: "sensitive", bn: "মাইক্রোফোন ব্যবহার", en: "Use the microphone" },
  "contacts.read": { risk: "sensitive", bn: "পরিচিতদের তালিকা পড়া", en: "Read your contacts" },
  "files.read": { risk: "sensitive", bn: "আপনার ফাইল পড়া", en: "Read your files" },
  "payments.request": { risk: "sensitive", bn: "টাকা দেওয়ার অনুরোধ করা", en: "Request payments" },
});
const RESERVED_SLUGS = new Set(["categories", "developers", "private", "admin", "api",
  "mini-app-market", "reports", "reviews", "my-reports", "my-installs", "stats", "audit"]);
const FORBIDDEN_BODY = ["tenantId", "tenant_id", "actorId", "actor_id", "role",
  "ageBand", "age_band", "rating", "ratings", "reviewCount", "downloads",
  "downloadCount", "installs", "installCount", "owned", "entitlement",
  "verifiedInstall", "installed", "isAdmin", "superAdmin"];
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
const cleanPermissions = (v, ageRating) => {
  if (!Array.isArray(v) || v.length > 11) return null;
  const out = [];
  for (const p of v) {
    if (typeof p !== "string" || !MINI_APP_PERMISSIONS[p] || out.includes(p)) return null;
    out.push(p);
  }
  // শিশু-নিরাপত্তার কঠিন সীমা: everyone তালিকায় শুধু নিরাপদ অনুমতি;
  // teen তালিকায় টাকার অনুরোধ নয়।
  if (ageRating === "everyone"
    && out.some((p) => MINI_APP_PERMISSIONS[p].risk !== "safe")) return null;
  if (ageRating === "teen" && out.includes("payments.request")) return null;
  return out;
};
export const isPublicListing = (l) => Boolean(l)
  && l.visibility === "public" && l.reviewState === "approved"
  && l.publishState === "published" && Boolean(l.approvalRef);
// অজানা বয়স = সবচেয়ে সীমাবদ্ধ; শিশুও তাই। কেউ নিজের বয়স-শ্রেণির
// উপরের তালিকা দেখেন না।
export const ageAllows = (ageBand, ageRating) => {
  if (ageRating === "everyone") return true;
  if (ageRating === "teen") return ageBand === "teen" || ageBand === "adult";
  return ageBand === "adult";
};

export class MiniAppMarketService {
  // পোর্ট: entitlementChecker (কেনার অধিকার), installPort (আসল ইনস্টল),
  // installVerifier (পর্যালোচনার জন্য যাচাইকৃত ইনস্টল)। অসংযুক্ত থাকলে
  // সৎ pending / ৫০৩ / unavailable; ভুয়া owned/ইনস্টল/রেটিং কখনো নয়।
  constructor({ now = () => Date.now(), writesEnabled = true,
    entitlementChecker = null, installPort = null, installVerifier = null,
    maxReportsPerWindow = 10, reportWindowSec = 3600,
    maxAuditRows = 5000, maxHistoryRows = 100 } = {}) {
    this.now = now; this.writesEnabled = writesEnabled;
    this.entitlementChecker = entitlementChecker;
    this.installPort = installPort;
    this.installVerifier = installVerifier;
    this.maxReportsPerWindow = maxReportsPerWindow;
    this.reportWindowSec = reportWindowSec;
    this.maxAuditRows = maxAuditRows; this.maxHistoryRows = maxHistoryRows;
    this.listings = new Map();  // slug -> record (স্লাগ বিশ্বব্যাপী অনন্য)
    this.reports = new Map();   // reportRef -> record
    this.reviews = new Map();   // reviewRef -> record
    this.installs = new Map();  // installRef -> record (শুধু আসল সফল ইনস্টল)
    this.audit = []; this.auditDropped = 0;
    this.seq = 0;
  }
  #actor(actor, { required = true } = {}) {
    const ageBand = AGE_BANDS.includes(actor?.ageBand) ? actor.ageBand : "unknown";
    if (!actor || actor.role === "visitor" || actor.role == null) {
      if (required) fail("FORBIDDEN", 403);
      return { tenantId: null, actorId: null, role: "visitor",
        developerSlug: null, ageBand };
    }
    if (!ID_RE.test(actor.tenantId ?? "") || !ID_RE.test(actor.actorId ?? "")
      || !MARKET_ROLES.includes(actor.role)) fail("FORBIDDEN", 403);
    return { tenantId: actor.tenantId, actorId: actor.actorId, role: actor.role,
      developerSlug: cleanSlug(actor.developerSlug), ageBand };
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
  // প্রকাশ্য + বয়স-উপযুক্ত তালিকা; নইলে একই NOT_FOUND।
  #visibleListing(a, slug) {
    const l = this.listings.get(slug);
    if (!isPublicListing(l) || !ageAllows(a.ageBand, l.ageRating))
      fail("NOT_FOUND", 404);
    return l;
  }

  // ---- তালিকা sync (অনুমোদিত সিদ্ধান্তের প্রতিফলন, হাতে ঢোকানো নয়) ----
  syncListing(actor, body = {}) {
    const a = this.#actor(actor); this.#body(body); this.#writable();
    if (a.role !== "market_manager" && a.role !== "super_admin") fail("FORBIDDEN", 403);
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
    if (!["public", "private"].includes(body.visibility ?? "public")) fail("VALIDATION");
    if (!REVIEW_STATES.includes(body.reviewState)) fail("VALIDATION");
    if (!PUBLISH_STATES.includes(body.publishState)) fail("VALIDATION");
    if (!AGE_RATINGS.includes(body.ageRating)) fail("VALIDATION");
    const permissions = cleanPermissions(body.permissions ?? [], body.ageRating);
    if (!permissions) fail("VALIDATION");
    const approvalRef = body.approvalRef == null ? null : cleanText(body.approvalRef, 128);
    if (body.approvalRef != null && !approvalRef) fail("VALIDATION");
    if (body.reviewState === "approved" && !approvalRef) fail("APPROVAL_REQUIRED", 409);
    if (body.reviewState !== "approved" && approvalRef) fail("VALIDATION");
    if (body.publishState === "published" && body.reviewState !== "approved")
      fail("APPROVAL_REQUIRED", 409);
    if (typeof body.version !== "string" || !VERSION_RE.test(body.version)) fail("VALIDATION");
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
      publishState: existing.publishState, permissions: existing.permissions,
      ageRating: existing.ageRating } : null;
    Object.assign(record, { titleBn, titleEn, summaryBn, summaryEn,
      categories, tags, permissions, ageRating: body.ageRating,
      visibility: body.visibility ?? "public",
      reviewState: body.reviewState, publishState: body.publishState,
      approvalRef, version: body.version, price: cleanPrice, media: [...media],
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
      if (JSON.stringify(before.permissions) !== JSON.stringify(record.permissions))
        this.#history(record, "permissions",
          { from: before.permissions, to: record.permissions });
      if (before.ageRating !== record.ageRating)
        this.#history(record, "age_rating",
          { from: before.ageRating, to: record.ageRating });
      if (before.publishState !== record.publishState)
        this.#history(record, "state", { from: before.publishState, to: record.publishState });
      if (before.version === record.version
        && JSON.stringify(before.price) === JSON.stringify(record.price)
        && JSON.stringify(before.permissions) === JSON.stringify(record.permissions)
        && before.ageRating === record.ageRating
        && before.publishState === record.publishState)
        this.#history(record, "updated", { version: record.version });
    }
    this.#audit(a.tenantId, a.actorId, "listing.sync", slug, "ok");
    return { slug, duplicate: false, public: isPublicListing(record) };
  }
  withdrawListing(actor, slug, reason) {
    const a = this.#actor(actor);
    if (a.role !== "market_manager" && a.role !== "super_admin") fail("FORBIDDEN", 403);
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

  // ---- অধিকার, রেটিং, ইনস্টল-অবস্থা (আসল port ছাড়া সৎ অবস্থা) ----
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
  #myInstall(a, slug) {
    if (!a || a.role === "visitor") return null;
    return [...this.installs.values()].find((i) => i.slug === slug
      && i.tenantId === a.tenantId && i.actorId === a.actorId) ?? null;
  }
  #permissionSummary(l) {
    return l.permissions.map((code) => ({ code,
      risk: MINI_APP_PERMISSIONS[code].risk,
      sensitive: MINI_APP_PERMISSIONS[code].risk === "sensitive",
      labelBn: MINI_APP_PERMISSIONS[code].bn,
      labelEn: MINI_APP_PERMISSIONS[code].en }));
  }
  async #publicView(actor, l, { detail = false } = {}) {
    const entitlement = await this.#entitlement(actor, l);
    const mine = this.#myInstall(actor, l.slug);
    const view = { slug: l.slug, url: `/mini-app-market/${l.slug}`,
      titleBn: l.titleBn, titleEn: l.titleEn,
      summaryBn: l.summaryBn, summaryEn: l.summaryEn,
      categories: [...l.categories], tags: [...l.tags],
      ageRating: l.ageRating,
      permissions: this.#permissionSummary(l),
      price: { ...l.price }, version: l.version, media: [...l.media],
      developer: { slug: l.developer.slug, displayName: l.developer.displayName,
        url: `/mini-app-market/developers/${l.developer.slug}` },
      rating: this.#ratingSummary(l.slug), entitlement,
      // ইনস্টল-অবস্থা সৎ: আসল রেকর্ড থাকলেই installed; port অসংযুক্ত
      // থাকলে unavailable; অধিকার pending/not_owned হলে তাই।
      installState: mine ? "installed"
        : actor.role === "visitor" ? "sign_in"
        : entitlement.state === "pending" ? "entitlement_pending"
        : entitlement.state === "not_owned" ? "not_owned"
        : typeof this.installPort !== "function" ? "unavailable" : "ready" };
    if (detail) view.history = l.history
      .filter((h) => ["created", "version", "price", "permissions", "age_rating"]
        .includes(h.event))
      .map((h) => ({ event: h.event, at: h.at,
        ...(h.from !== undefined ? { from: h.from, to: h.to } : {}),
        ...(h.version ? { version: h.version } : {}) }));
    return view;
  }

  // ---- প্রকাশ্য পাঠ: বিভাগ/ট্যাগ/খোঁজ/ছাঁকনি/ক্রম আসল, বয়স-ছাঁকা তথ্য থেকে ----
  #visibleListings(a) {
    return [...this.listings.values()]
      .filter((l) => isPublicListing(l) && ageAllows(a.ageBand, l.ageRating));
  }
  categories(actor) {
    const a = this.#actor(actor, { required: false });
    const counts = new Map(), tagCounts = new Map(), ageCounts = new Map();
    let free = 0, paid = 0;
    for (const l of this.#visibleListings(a)) {
      for (const c of l.categories) counts.set(c, (counts.get(c) ?? 0) + 1);
      for (const t of l.tags) tagCounts.set(t, (tagCounts.get(t) ?? 0) + 1);
      ageCounts.set(l.ageRating, (ageCounts.get(l.ageRating) ?? 0) + 1);
      if (l.price.type === "free") free += 1; else paid += 1;
    }
    const sorted = (m) => [...m.entries()].map(([name, count]) => ({ name, count }))
      .sort((x, y) => y.count - x.count || x.name.localeCompare(y.name));
    return { categories: sorted(counts), tags: sorted(tagCounts),
      ageRatings: sorted(ageCounts), prices: { free, paid },
      total: this.#visibleListings(a).length };
  }
  async listListings(actor, query = {}) {
    const a = this.#actor(actor, { required: false });
    const q = query.q == null || query.q === "" ? null : cleanText(String(query.q), 100);
    if (query.q && !q) fail("VALIDATION");
    for (const [key, allowed] of [["price", ["free", "paid"]],
      ["ageRating", AGE_RATINGS]])
      if (query[key] != null && query[key] !== "" && !allowed.includes(query[key]))
        fail("VALIDATION");
    for (const key of ["category", "tag"])
      if (query[key] != null && query[key] !== ""
        && !TOKEN_RE.test(String(query[key]))) fail("VALIDATION");
    if (query.permission != null && query.permission !== ""
      && !MINI_APP_PERMISSIONS[query.permission]) fail("VALIDATION");
    const sort = query.sort ?? "name";
    if (!SORTS.includes(sort)) fail("VALIDATION");
    const limit = query.limit == null ? 20 : Number(query.limit);
    const offset = query.offset == null ? 0 : Number(query.offset);
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 50
      || !Number.isSafeInteger(offset) || offset < 0) fail("VALIDATION");
    let rows = this.#visibleListings(a);
    if (query.category) rows = rows.filter((l) => l.categories.includes(query.category));
    if (query.tag) rows = rows.filter((l) => l.tags.includes(query.tag));
    if (query.price) rows = rows.filter((l) => l.price.type === query.price);
    if (query.ageRating) rows = rows.filter((l) => l.ageRating === query.ageRating);
    if (query.permission)
      rows = rows.filter((l) => l.permissions.includes(query.permission));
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
    return { listings, total, limit, offset, sort, facets: this.categories(a) };
  }
  async getListing(actor, slug) {
    const a = this.#actor(actor, { required: false });
    return this.#publicView(a, this.#visibleListing(a, slug), { detail: true });
  }
  async developerProfile(actor, developerSlug) {
    const a = this.#actor(actor, { required: false });
    const rows = this.#visibleListings(a)
      .filter((l) => l.developer.slug === developerSlug)
      .sort((x, y) => x.titleEn.localeCompare(y.titleEn));
    if (!rows.length) fail("NOT_FOUND", 404);
    const listings = [];
    for (const l of rows) listings.push(await this.#publicView(a, l));
    return { developer: { slug: developerSlug,
      displayName: rows[0].developer.displayName,
      url: `/mini-app-market/developers/${developerSlug}` },
      listings, total: rows.length };
  }

  // ---- ব্যক্তিগত দৃশ্য: নিজ ভাড়াটের বাইরে অস্তিত্বও ফাঁস নয় ----
  #privateView(a, l) {
    const staff = a.role === "market_manager" || a.role === "super_admin";
    return { slug: l.slug, url: `/mini-app-market/${l.slug}`,
      titleBn: l.titleBn, titleEn: l.titleEn, visibility: l.visibility,
      reviewState: l.reviewState, publishState: l.publishState,
      public: isPublicListing(l), version: l.version, price: { ...l.price },
      ageRating: l.ageRating, permissions: [...l.permissions],
      categories: [...l.categories], tags: [...l.tags],
      developer: { ...l.developer,
        url: `/mini-app-market/developers/${l.developer.slug}` },
      withdrawReason: l.withdrawReason,
      ...(staff ? { approvalRef: l.approvalRef } : {}) };
  }
  #canPrivate(a, l) {
    if (!l || l.tenantId !== a.tenantId) return false;
    if (a.role === "market_manager" || a.role === "super_admin") return true;
    return a.role === "developer"
      && (l.ownerActorId === a.actorId
        || (a.developerSlug && l.developer.slug === a.developerSlug));
  }
  listPrivate(actor) {
    const a = this.#actor(actor);
    if (!["developer", "market_manager", "super_admin"].includes(a.role))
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

  // ---- ইনস্টল: অনুমতির সারাংশ → স্পষ্ট সম্মতি → অধিকার → আসল port ----
  async consentSummary(actor, slug) {
    const a = this.#actor(actor);
    const l = this.#visibleListing(a, slug);
    const view = await this.#publicView(a, l);
    return { slug: l.slug, url: view.url, titleBn: l.titleBn, titleEn: l.titleEn,
      ageRating: l.ageRating, price: { ...l.price },
      entitlement: view.entitlement, installState: view.installState,
      permissions: this.#permissionSummary(l),
      sensitivePermissions: l.permissions
        .filter((p) => MINI_APP_PERMISSIONS[p].risk === "sensitive"),
      consentRequired: true };
  }
  async install(actor, slug, body = {}) {
    const a = this.#actor(actor); this.#body(body); this.#writable();
    const l = this.#visibleListing(a, slug);
    const existing = this.#myInstall(a, slug);
    if (existing)
      return { slug, installed: true, duplicate: true, installRef: existing.ref };
    if (body.consent !== true) fail("CONSENT_REQUIRED", 409);
    const ack = body.acknowledgedPermissions;
    if (!Array.isArray(ack) || ack.length !== l.permissions.length
      || ack.some((p) => !l.permissions.includes(p))
      || new Set(ack).size !== ack.length)
      fail("PERMISSION_MISMATCH", 409);
    const entitlement = await this.#entitlement(a, l);
    if (entitlement.state === "pending") fail("ENTITLEMENT_PENDING", 409);
    if (entitlement.state === "not_owned") fail("NOT_OWNED", 403);
    if (typeof this.installPort !== "function") {
      this.#audit(a.tenantId, a.actorId, "listing.install", slug, "unbound");
      fail("INSTALL_UNBOUND", 503);
    }
    let result;
    try {
      result = await this.installPort({ tenantId: a.tenantId, actorId: a.actorId,
        slug, version: l.version, permissions: [...l.permissions] });
    } catch { fail("INSTALL_UNBOUND", 503); }
    if (!result || result.installed !== true) fail("INSTALL_UNBOUND", 503);
    const ref = "ins_" + randomBytes(9).toString("base64url");
    this.installs.set(ref, { ref, slug, listingTenantId: l.tenantId,
      tenantId: a.tenantId, actorId: a.actorId, version: l.version,
      permissions: [...l.permissions], createdSeq: ++this.seq });
    this.#audit(a.tenantId, a.actorId, "listing.install", slug, "ok");
    return { slug, installed: true, duplicate: false, installRef: ref };
  }
  myInstalls(actor) {
    const a = this.#actor(actor);
    const rows = [...this.installs.values()]
      .filter((i) => i.tenantId === a.tenantId && i.actorId === a.actorId)
      .sort((x, y) => y.createdSeq - x.createdSeq);
    return { installs: rows.map((i) => ({ installRef: i.ref, slug: i.slug,
      url: `/mini-app-market/${i.slug}`, version: i.version,
      permissions: [...i.permissions] })), total: rows.length };
  }

  // ---- পর্যালোচনা: শুধু যাচাইকৃত ইনস্টল ----
  async submitReview(actor, slug, body = {}) {
    const a = this.#actor(actor); this.#body(body); this.#writable();
    const l = this.#visibleListing(a, slug);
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
      fail("SELF_REVIEW", 403);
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
  listReviews(actor, slug) {
    const a = this.#actor(actor, { required: false });
    this.#visibleListing(a, slug);
    if (typeof this.installVerifier !== "function")
      return { slug, rating: this.#ratingSummary(slug), reviews: [], total: null };
    const rows = [...this.reviews.values()]
      .filter((r) => r.slug === slug && !r.hidden)
      .sort((x, y) => y.updatedSeq - x.updatedSeq);
    return { slug, rating: this.#ratingSummary(slug), total: rows.length,
      reviews: rows.map((r) => ({ stars: r.stars, text: r.text,
        reviewer: { bn: "যাচাইকৃত ইনস্টলকারী", en: "Verified installer" } })) };
  }
  hideReview(actor, slug, reviewRef, hidden = true) {
    const a = this.#actor(actor);
    if (a.role !== "market_manager" && a.role !== "super_admin") fail("FORBIDDEN", 403);
    const r = this.reviews.get(reviewRef);
    if (!r || r.slug !== slug || r.listingTenantId !== a.tenantId) fail("NOT_FOUND", 404);
    r.hidden = hidden === true;
    this.#audit(a.tenantId, a.actorId, "review.hide", slug, r.hidden ? "hidden" : "shown");
    return { slug, hidden: r.hidden, rating: this.#ratingSummary(slug) };
  }

  // ---- তালিকা রিপোর্ট ----
  reportListing(actor, slug, body = {}) {
    const a = this.#actor(actor); this.#body(body); this.#writable();
    const l = this.#visibleListing(a, slug);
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
    if (a.role !== "market_manager" && a.role !== "super_admin") fail("FORBIDDEN", 403);
    const rows = [...this.reports.values()]
      .filter((r) => r.listingTenantId === a.tenantId)
      .sort((x, y) => y.createdSeq - x.createdSeq);
    return { reports: rows.map((r) => ({ reportRef: r.ref, slug: r.slug,
      reason: r.reason, details: r.details, status: r.status,
      resolutionNote: r.resolutionNote })), total: rows.length };
  }
  resolveReport(actor, reportRef, body = {}) {
    const a = this.#actor(actor); this.#body(body);
    if (a.role !== "market_manager" && a.role !== "super_admin") fail("FORBIDDEN", 403);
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
    if (a.role !== "market_manager" && a.role !== "super_admin") fail("FORBIDDEN", 403);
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
      installBound: typeof this.installPort === "function",
      installVerifyBound: typeof this.installVerifier === "function",
      customers: 0, revenue: 0, pilot: 0 };
  }
}
