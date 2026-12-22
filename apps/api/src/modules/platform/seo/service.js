// ধাপ ৯৬৬–৯৭০ SEO মূল প্রবাহ। স্মৃতিভিত্তিক রেফারেন্স সেবা:
// উৎপাদনে Map-এর জায়গায় টেবিল বসবে, অবস্থা-যন্ত্র ও অনুমতির
// নিয়মই চুক্তি। প্রকাশিত পৃষ্ঠা যাতে খোঁজার ইঞ্জিনে সঠিক
// শিরোনাম, বিবরণ ও কাঠামো নিয়ে ধরা পড়ে: পৃষ্ঠার মেটা তথ্য
// (বাংলা+ইংরেজি), কাঠামোবদ্ধ তথ্যের যাচাই, সাইটম্যাপ তৈরি ও
// হালনাগাদ, ক্যানোনিকাল ঠিকানা ও ভাষা-সংস্করণ (hreflang)
// সংযোগ, ভাঙা লিংক ও অনুপস্থিত মেটা প্রতিবেদন, robots.txt।
// কালো-টুপি নিষেধ: লুকানো লেখা, শব্দ ভরানো, ভুয়া রিভিউ/রেটিং/
// দামের চিহ্ন বা ইঞ্জিন ঠকানোর কোনো ক্ষেত্র বা পথই নেই; ইঞ্জিনকে
// যা দেখানো হবে মানুষকেও তাই দেখতে হবে। সৎ সীমা: জমা/সূচি
// পোর্ট (submissionPort) অসংযুক্ত থাকলে সাইটম্যাপের অবস্থা
// not_submitted (pending) — সূচিভুক্ত, র‍্যাংকিং বা ট্রাফিকের
// কোনো দাবি কখনো করা হয় না, সেই ক্ষেত্রই নেই। গোপন/খসড়া/
// প্রত্যাহার করা পৃষ্ঠা সাইটম্যাপে আসে না, robots.txt-তেও তার
// ঠিকানা ফাঁস হয় না। অন্য ভাড়াটের পৃষ্ঠা কখনো দেখা যায় না
// (NOT_FOUND)। তারিখ/সময় কোথাও নেই; ক্রম seq দিয়ে।
import { createHash } from "node:crypto";
import { fail } from "./errors.js";

// ভূমিকা শুধু ভাড়াটে-সদস্যপদ থেকে। কর্মী ভূমিকা (staff/
// super_admin/qa/verifier ইত্যাদি) staffGrant থাকলেও denied।
// খণ্ডের সাইট মালিক tenant_admin, সম্পাদক editor, অতিথি
// দর্শক member ভূমিকায়; প্ল্যাটফর্ম প্রশাসক কর্মী বলে denied।
export const SEO_ROLES = Object.freeze([
  "tenant_admin", "editor", "member",
]);
export const VISIBILITIES = Object.freeze(["public", "private"]);
export const PAGE_STATES = Object.freeze(["active", "withdrawn"]);
export const SCHEMA_KINDS = Object.freeze([
  "WebPage", "Article", "BreadcrumbList", "FAQPage", "Organization",
]);
export const ALTERNATE_LOCALES = Object.freeze(["bn", "en", "x-default"]);
export const FINDING_KINDS = Object.freeze([
  "missing_title_bn", "missing_title_en",
  "missing_description_bn", "missing_description_en",
  "title_too_long", "description_too_long", "duplicate_title",
  "broken_internal_link", "canonical_broken", "canonical_elsewhere",
  "hreflang_one_way", "hreflang_missing_target",
  "missing_structured_data",
]);
export const SEVERITIES = Object.freeze(["error", "warning", "info"]);
export const SUBMISSION_STATES = Object.freeze([
  "not_submitted", "pending_port_declined", "pending_port_failed",
  "pending_port_mismatch", "submitted",
]);

const FORBIDDEN_BODY = ["tenantId", "tenant_id", "actorId", "actor_id",
  "role", "staffGrant", "isAdmin", "superAdmin", "status", "state",
  "indexed", "indexStatus", "indexingRef", "submissionRef",
  "submissionStatus", "submitted", "sitemapRef", "validationStatus",
  "validated", "auditChain", "writesEnabled", "killSwitch",
  "submissionPortBound", "revision", "seq", "createdBy", "editedBy",
  "onBehalfOf", "contentHash", "hash",
  // ভুয়া র‍্যাংকিং/ট্রাফিক ও কালো-টুপি কৌশলের পথই নেই।
  "ranking", "rank", "position", "traffic", "impressions", "clicks",
  "ctr", "keywordScore", "seoScore", "hiddenText", "hidden_text",
  "keywords", "metaKeywords", "cloaking", "doorway", "linkFarm",
  "backlinks", "aggregateRating", "rating", "ratingValue",
  "reviewCount", "reviews", "price", "offers",
  "publishedAt", "createdAt", "updatedAt", "lastmod", "lastChange"];
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const PAGE_REF_RE = /^[a-z][a-z0-9-]{1,127}$/;
const URL_PATH_RE = /^\/(?:[a-z0-9]+(?:[-_][a-z0-9]+)*\/?)*$/;
const MARKUP_RE = /<[^>]*>|javascript:|on\w+\s*=|https?:\/\/|www\./i;
const SECRET_RE = /(password\s*[:=]|passwd\s*[:=]|api[_-]?key\s*[:=]|bearer\s+[A-Za-z0-9]|private[_-]?key|-----BEGIN|token\s*[:=])/i;
const ORIGIN_RE = /^https:\/\/[a-z0-9]+(?:[.-][a-z0-9]+)+(?::\d{1,5})?$/;
// কাঠামোবদ্ধ তথ্যের ভেতরে যেকোনো গভীরতায় নিষিদ্ধ চাবি:
// ভুয়া রিভিউ/রেটিং/দাম ও লুকানো বিষয়বস্তুর চিহ্ন।
const FORBIDDEN_PAYLOAD_KEYS = new Set([
  "aggregaterating", "review", "reviews", "ratingvalue",
  "reviewcount", "ratingcount", "offers", "offer", "price",
  "pricecurrency", "lowprice", "highprice", "hidden", "cloaking",
  "hiddentext", "keywords",
]);
const isText = (v, min, max) =>
  typeof v === "string" && v.trim().length >= min && v.length <= max
  && !/[\u0000-\u001f]/.test(v);
const digest = (v) => createHash("sha256")
  .update(JSON.stringify(v)).digest("hex");
export const escapeXml = (v) => String(v ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;")
  .replaceAll(">", "&gt;").replaceAll('"', "&quot;")
  .replaceAll("'", "&apos;");

export class SeoService {
  // submissionPort: async ({tenantId, entryCount, contentHash}) =>
  // {submitted:true, submissionRef, contentHash} — আসল খোঁজ-
  // ইঞ্জিনে সাইটম্যাপ জমা দেওয়ার একমাত্র পথ। অসংযুক্ত থাকলে
  // অবস্থা not_submitted; জমা হলেও সূচিভুক্তির দাবি নয়।
  constructor({ writesEnabled = true, killSwitch = null,
    submissionPort = null, portTimeoutMs = 5000,
    maxPagesPerTenant = 5000, maxAuditRows = 5000 } = {}) {
    this.writesEnabled = writesEnabled;
    this.killSwitch = killSwitch;
    this.submissionPort = submissionPort;
    this.portTimeoutMs = portTimeoutMs;
    this.maxPagesPerTenant = maxPagesPerTenant;
    this.maxAuditRows = maxAuditRows;
    this.pages = new Map(); // `${tenantId}\0${pageRef}` -> record
    this.sitemaps = new Map(); // tenantId -> sitemap state
    this.settings = new Map(); // tenantId -> {siteOrigin, revision}
    this.audit = []; this.auditDropped = 0; this.seq = 0;
  }
  #actor(actor) {
    if (!actor || !ID_RE.test(actor.tenantId ?? "")
      || !ID_RE.test(actor.actorId ?? "")
      || !SEO_ROLES.includes(actor.role)) fail("FORBIDDEN", 403);
    return actor;
  }
  #role(actor, ...roles) {
    this.#actor(actor);
    if (!roles.includes(actor.role)) fail("FORBIDDEN", 403);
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
      try { return this.killSwitch.isEnabled("seo") === false; }
      catch { return true; }
    }
    return false;
  }
  #writable() { if (this.#frozen()) fail("MODULE_DISABLED", 503); }
  isFrozen() { return this.#frozen(); }
  submissionPortBound() {
    return typeof this.submissionPort === "function";
  }
  #audit(actor, action, targetId, outcome = "ok") {
    // অডিটে শুধু কাজ ও লক্ষ্য-চাবি; মেটা/পেলোডের মান নয়।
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
    if (SECRET_RE.test(value)) fail("SECRET_IN_CONTENT", 422);
    this.#assertNoStuffing(value);
    return value.trim();
  }
  // শব্দ ভরানো রোধ: একই শব্দ অস্বাভাবিকভাবে বারবার এলে প্রত্যাখ্যান।
  #assertNoStuffing(value) {
    const tokens = value.toLowerCase()
      .split(/[^\p{L}\p{N}]+/u).filter((t) => t.length >= 2);
    if (tokens.length < 8) return;
    const counts = new Map();
    for (const t of tokens) counts.set(t, (counts.get(t) ?? 0) + 1);
    for (const n of counts.values())
      if (n >= 6 && n / tokens.length > 0.3)
        fail("BLACK_HAT_FORBIDDEN", 422);
  }
  #isManager(actor) {
    return actor.role === "tenant_admin" || actor.role === "editor";
  }
  #page(actor, pageRef) {
    const rec = typeof pageRef === "string"
      ? this.pages.get(`${actor.tenantId}\0${pageRef}`) : undefined;
    if (!rec) fail("NOT_FOUND", 404);
    return rec;
  }
  #ownPages(tenantId) {
    return [...this.pages.values()]
      .filter((p) => p.tenantId === tenantId)
      .sort((a, b) => a.seq - b.seq);
  }
  #metaComplete(rec) {
    return Boolean(rec.titleBn && rec.titleEn
      && rec.descriptionBn && rec.descriptionEn);
  }
  // সাইটম্যাপে যাওয়ার যোগ্যতা: সক্রিয়, প্রকাশ্য, noindex নয়,
  // মেটা পূর্ণ এবং ক্যানোনিকাল নিজের দিকেই (অন্য পৃষ্ঠার দিকে
  // ক্যানোনিকাল হলে এই ঠিকানা সাইটম্যাপে নয়)।
  #eligible(rec) {
    return rec.status === "active" && rec.visibility === "public"
      && !rec.noindex && this.#metaComplete(rec)
      && rec.canonicalUrl === rec.urlPath;
  }
  #pageView(actor, rec) {
    const structured = [...rec.structured.values()]
      .map((s) => ({ schemaKind: s.schemaKind,
        validationStatus: s.validationStatus, revision: s.revision }));
    return {
      pageRef: rec.pageRef, urlPath: rec.urlPath,
      visibility: rec.visibility, status: rec.status,
      noindex: rec.noindex, seq: rec.seq,
      titleBn: rec.titleBn, titleEn: rec.titleEn,
      descriptionBn: rec.descriptionBn,
      descriptionEn: rec.descriptionEn,
      canonicalUrl: rec.canonicalUrl,
      alternates: structuredClone(rec.alternates),
      internalLinks: [...rec.internalLinks],
      metaComplete: this.#metaComplete(rec),
      sitemapEligible: this.#eligible(rec),
      structuredData: structured,
      revision: rec.revision, auditChain: false,
    };
  }
  #canSee(actor, rec) {
    if (this.#isManager(actor)) return true;
    // দর্শক শুধু সক্রিয় প্রকাশ্য পৃষ্ঠার মেটা; গোপন/প্রত্যাহার
    // করা পৃষ্ঠা তার কাছে অস্তিত্বহীন।
    return rec.status === "active" && rec.visibility === "public";
  }

  // ---- সাইটের মূল ঠিকানা (origin): robots/sitemap-এর পূর্ণ
  // ঠিকানার জন্য; না থাকলে সৎভাবে pending, ভুয়া ডোমেইন নয়।
  setSiteOrigin(actor, body = {}) {
    this.#role(actor, "tenant_admin");
    this.#body(body, ["siteOrigin", "expectedRevision"]);
    this.#writable();
    if (typeof body.siteOrigin !== "string"
      || !ORIGIN_RE.test(body.siteOrigin)) fail("VALIDATION");
    const existing = this.settings.get(actor.tenantId);
    if (body.expectedRevision !== undefined
      && body.expectedRevision !== (existing?.revision ?? 0))
      fail("REVISION_CONFLICT", 409);
    if (existing?.siteOrigin === body.siteOrigin)
      return { siteOrigin: existing.siteOrigin,
        revision: existing.revision, alreadyExists: true,
        auditChain: false };
    const rec = { siteOrigin: body.siteOrigin,
      revision: (existing?.revision ?? 0) + 1 };
    this.settings.set(actor.tenantId, rec);
    this.#audit(actor, "seo.site_origin_set", "settings");
    return { ...rec, alreadyExists: false, auditChain: false };
  }
  #siteOrigin(tenantId) {
    return this.settings.get(tenantId)?.siteOrigin ?? null;
  }

  // ---- মেটা তথ্য: তৈরি বা সম্পাদনা (PUT) ----
  #optionalMeta(value, max, existing) {
    if (value === undefined) return existing ?? null;
    if (value === null || (typeof value === "string"
      && value.trim() === "")) return null;
    return this.#plain(value, 3, max);
  }
  #alternates(value, existing) {
    if (value === undefined)
      return structuredClone(existing ?? []);
    if (!Array.isArray(value) || value.length > 3) fail("VALIDATION");
    const locales = new Set();
    return value.map((alt) => {
      if (!alt || typeof alt !== "object" || Array.isArray(alt)
        || Object.keys(alt).some((k) =>
          !["locale", "pageRef"].includes(k))
        || !ALTERNATE_LOCALES.includes(alt.locale)
        || !PAGE_REF_RE.test(alt.pageRef ?? "")
        || locales.has(alt.locale)) fail("VALIDATION");
      locales.add(alt.locale);
      return { locale: alt.locale, pageRef: alt.pageRef };
    });
  }
  #internalLinks(value, existing) {
    if (value === undefined) return [...(existing ?? [])];
    if (!Array.isArray(value) || value.length > 100
      || new Set(value).size !== value.length
      || value.some((r) => !PAGE_REF_RE.test(r ?? "")))
      fail("VALIDATION");
    return [...value];
  }
  upsertMeta(actor, pageRef, body = {}) {
    this.#role(actor, "tenant_admin", "editor");
    this.#body(body, ["urlPath", "visibility", "noindex",
      "titleBn", "titleEn", "descriptionBn", "descriptionEn",
      "canonicalUrl", "alternates", "internalLinks",
      "expectedRevision"]);
    this.#writable();
    if (!PAGE_REF_RE.test(pageRef ?? "")) fail("VALIDATION");
    const key = `${actor.tenantId}\0${pageRef}`;
    const existing = this.pages.get(key);
    if (existing?.status === "withdrawn") fail("INVALID_STATE", 409);
    if (body.expectedRevision !== undefined
      && body.expectedRevision !== (existing?.revision ?? 0))
      fail("REVISION_CONFLICT", 409);
    const urlPath = body.urlPath ?? existing?.urlPath;
    if (typeof urlPath !== "string" || urlPath.length > 512
      || !URL_PATH_RE.test(urlPath)) fail("VALIDATION");
    // একই ঠিকানায় ভিন্ন পৃষ্ঠা নয়।
    for (const other of this.#ownPages(actor.tenantId))
      if (other.pageRef !== pageRef && other.urlPath === urlPath)
        fail("URL_EXISTS", 409);
    const visibility = body.visibility
      ?? existing?.visibility ?? "private";
    if (!VISIBILITIES.includes(visibility)) fail("VALIDATION");
    const noindex = body.noindex ?? existing?.noindex ?? false;
    if (typeof noindex !== "boolean") fail("VALIDATION");
    const next = {
      urlPath, visibility, noindex,
      titleBn: this.#optionalMeta(body.titleBn, 120,
        existing?.titleBn),
      titleEn: this.#optionalMeta(body.titleEn, 120,
        existing?.titleEn),
      descriptionBn: this.#optionalMeta(body.descriptionBn, 500,
        existing?.descriptionBn),
      descriptionEn: this.#optionalMeta(body.descriptionEn, 500,
        existing?.descriptionEn),
      alternates: this.#alternates(body.alternates,
        existing?.alternates),
      internalLinks: this.#internalLinks(body.internalLinks,
        existing?.internalLinks),
    };
    // ক্যানোনিকাল: নিজের ঠিকানা (পূর্বনির্ধারিত) অথবা একই
    // সাইটের সক্রিয় প্রকাশ্য পৃষ্ঠার ঠিকানা; বাইরের বা ভুল
    // পৃষ্ঠার দিকে কখনো নয়।
    const canonicalUrl = body.canonicalUrl ?? existing?.canonicalUrl
      ?? urlPath;
    if (typeof canonicalUrl !== "string"
      || canonicalUrl.length > 512
      || !URL_PATH_RE.test(canonicalUrl))
      fail("CANONICAL_INVALID", 422);
    if (canonicalUrl !== urlPath) {
      const target = this.#ownPages(actor.tenantId).find((p) =>
        p.urlPath === canonicalUrl && p.pageRef !== pageRef);
      if (!target || target.status !== "active"
        || target.visibility !== "public")
        fail("CANONICAL_INVALID", 422);
    }
    next.canonicalUrl = canonicalUrl;
    if (existing) {
      const same = digest(next) === digest({
        urlPath: existing.urlPath, visibility: existing.visibility,
        noindex: existing.noindex, titleBn: existing.titleBn,
        titleEn: existing.titleEn,
        descriptionBn: existing.descriptionBn,
        descriptionEn: existing.descriptionEn,
        alternates: existing.alternates,
        internalLinks: existing.internalLinks,
        canonicalUrl: existing.canonicalUrl });
      if (same) return { ...this.#pageView(actor, existing),
        alreadyExists: true };
      Object.assign(existing, next);
      existing.revision++;
      this.#audit(actor, "seo.meta_updated", pageRef);
      return { ...this.#pageView(actor, existing),
        alreadyExists: false };
    }
    if (this.#ownPages(actor.tenantId).length
      >= this.maxPagesPerTenant) fail("LIMIT_REACHED", 409);
    const rec = { tenantId: actor.tenantId, pageRef, ...next,
      status: "active", seq: ++this.seq, revision: 1,
      structured: new Map() };
    this.pages.set(key, rec);
    this.#audit(actor, "seo.meta_created", pageRef);
    return { ...this.#pageView(actor, rec), alreadyExists: false };
  }
  getMeta(actor, pageRef) {
    this.#actor(actor);
    const rec = this.#page(actor, pageRef);
    if (!this.#canSee(actor, rec)) fail("NOT_FOUND", 404);
    return this.#pageView(actor, rec);
  }
  listPages(actor) {
    this.#actor(actor);
    const pages = this.#ownPages(actor.tenantId)
      .filter((p) => this.#canSee(actor, p))
      .map((p) => this.#pageView(actor, p));
    return { pages, total: pages.length,
      submissionPortBound: this.submissionPortBound(),
      writesFrozen: this.#frozen(), auditChain: false };
  }
  // প্রত্যাহার বন্ধ অবস্থাতেও চলে; মোছার পদ্ধতিই নেই — পৃষ্ঠা
  // সাইটম্যাপ থেকে সরে, ইতিহাস অনাথ হয় না।
  withdrawPage(actor, pageRef, body = {}) {
    this.#role(actor, "tenant_admin", "editor");
    this.#body(body, ["reason"]);
    if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED");
    const rec = this.#page(actor, pageRef);
    if (rec.status === "withdrawn")
      return { ...this.#pageView(actor, rec), alreadyWithdrawn: true };
    rec.status = "withdrawn"; rec.revision++;
    this.#audit(actor, "seo.page_withdrawn", pageRef);
    return { ...this.#pageView(actor, rec), alreadyWithdrawn: false };
  }
  // noindex কড়া করা বন্ধ অবস্থাতেও চলে; শিথিলের পথ নেই।
  setNoindex(actor, pageRef, body = {}) {
    this.#role(actor, "tenant_admin", "editor");
    this.#body(body, ["noindex"]);
    if (body.noindex !== true) fail("LOOSENING_FORBIDDEN", 422);
    const rec = this.#page(actor, pageRef);
    if (rec.status === "withdrawn") fail("INVALID_STATE", 409);
    if (rec.noindex)
      return { ...this.#pageView(actor, rec), alreadyTight: true };
    rec.noindex = true; rec.revision++;
    this.#audit(actor, "seo.page_noindex", pageRef);
    return { ...this.#pageView(actor, rec), alreadyTight: false };
  }

  // ---- কাঠামোবদ্ধ তথ্য: যাচাই পেরিয়েই বসে ----
  #validatePayload(schemaKind, payload) {
    if (!payload || typeof payload !== "object"
      || Array.isArray(payload)) fail("STRUCTURED_DATA_INVALID", 422);
    if (payload["@type"] !== undefined
      && payload["@type"] !== schemaKind)
      fail("STRUCTURED_DATA_INVALID", 422);
    if (!["name", "headline", "mainEntity", "itemListElement"]
      .some((k) => payload[k] !== undefined))
      fail("STRUCTURED_DATA_INVALID", 422);
    let keys = 0;
    const walk = (value, depth) => {
      if (depth > 5) fail("STRUCTURED_DATA_INVALID", 422);
      if (typeof value === "string") {
        if (value.length > 1000 || /[\u0000-\u001f]/.test(value)
          || MARKUP_RE.test(value))
          fail("STRUCTURED_DATA_INVALID", 422);
        if (SECRET_RE.test(value)) fail("SECRET_IN_CONTENT", 422);
        this.#assertNoStuffing(value);
        return;
      }
      if (typeof value === "number" || typeof value === "boolean"
        || value === null) return;
      if (Array.isArray(value)) {
        if (value.length > 50) fail("STRUCTURED_DATA_INVALID", 422);
        for (const item of value) walk(item, depth + 1);
        return;
      }
      if (typeof value === "object") {
        for (const [k, v] of Object.entries(value)) {
          keys++;
          if (keys > 100) fail("STRUCTURED_DATA_INVALID", 422);
          if (FORBIDDEN_PAYLOAD_KEYS.has(k.toLowerCase()))
            fail("STRUCTURED_DATA_INVALID", 422);
          walk(v, depth + 1);
        }
        return;
      }
      fail("STRUCTURED_DATA_INVALID", 422);
    };
    walk(payload, 0);
    return structuredClone(payload);
  }
  putStructuredData(actor, pageRef, body = {}) {
    this.#role(actor, "tenant_admin", "editor");
    this.#body(body, ["schemaKind", "payload", "expectedRevision"]);
    this.#writable();
    const rec = this.#page(actor, pageRef);
    if (rec.status === "withdrawn") fail("INVALID_STATE", 409);
    if (!SCHEMA_KINDS.includes(body.schemaKind)) fail("VALIDATION");
    const payload = this.#validatePayload(body.schemaKind,
      body.payload);
    const existing = rec.structured.get(body.schemaKind);
    if (body.expectedRevision !== undefined
      && body.expectedRevision !== (existing?.revision ?? 0))
      fail("REVISION_CONFLICT", 409);
    if (existing && digest(existing.payload) === digest(payload))
      return { pageRef, schemaKind: body.schemaKind,
        payload: structuredClone(existing.payload),
        validationStatus: existing.validationStatus,
        revision: existing.revision, alreadyExists: true,
        auditChain: false };
    const entry = { schemaKind: body.schemaKind, payload,
      validationStatus: "validated",
      revision: (existing?.revision ?? 0) + 1 };
    rec.structured.set(body.schemaKind, entry);
    this.#audit(actor, "seo.structured_data_set",
      `${pageRef}/${body.schemaKind}`);
    return { pageRef, schemaKind: entry.schemaKind,
      payload: structuredClone(payload),
      validationStatus: entry.validationStatus,
      revision: entry.revision, alreadyExists: false,
      auditChain: false };
  }
  getStructuredData(actor, pageRef) {
    this.#actor(actor);
    const rec = this.#page(actor, pageRef);
    if (!this.#canSee(actor, rec)) fail("NOT_FOUND", 404);
    const entries = [...rec.structured.values()].map((s) => ({
      schemaKind: s.schemaKind,
      payload: structuredClone(s.payload),
      validationStatus: s.validationStatus, revision: s.revision }));
    return { pageRef, entries, total: entries.length,
      auditChain: false };
  }

  // ---- সাইটম্যাপ: তৈরি, জমার সৎ অবস্থা, XML ----
  #eligibleEntries(tenantId) {
    return this.#ownPages(tenantId).filter((p) => this.#eligible(p))
      .sort((a, b) => a.urlPath.localeCompare(b.urlPath))
      .map((p) => ({ url: p.urlPath, pageRef: p.pageRef,
        // তারিখ নয়, সংশোধন-চিহ্ন।
        lastChangeLabel: `rev-${p.revision}` }));
  }
  #sitemapState(tenantId) {
    return this.sitemaps.get(tenantId) ?? {
      entries: [], contentHash: null,
      submissionStatus: "not_submitted", submissionRef: null,
      revision: 0 };
  }
  #sitemapView(actor) {
    const state = this.#sitemapState(actor.tenantId);
    const current = this.#eligibleEntries(actor.tenantId);
    const stale = digest(current) !== digest(state.entries);
    return {
      entries: structuredClone(state.entries),
      entryCount: state.entries.length,
      eligibleCount: current.length, stale,
      // জমা না হলে not_submitted; জমা হলেও সূচিভুক্তির দাবি নয়।
      submissionStatus: state.submissionStatus,
      submissionRef: state.submissionRef,
      submissionPortBound: this.submissionPortBound(),
      siteOrigin: this.#siteOrigin(actor.tenantId),
      revision: state.revision, auditChain: false,
    };
  }
  getSitemap(actor) {
    this.#actor(actor);
    return this.#sitemapView(actor);
  }
  async #callPort(port, payload, check) {
    let timer;
    try {
      const result = await Promise.race([
        Promise.resolve().then(() => port(payload)),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error("timeout")),
            this.portTimeoutMs);
        }),
      ]);
      return check(result);
    } catch {
      return { ok: false, reason: "port_failed", ref: null };
    } finally { clearTimeout(timer); }
  }
  async rebuildSitemap(actor, body = {}) {
    this.#role(actor, "tenant_admin", "editor");
    this.#body(body, []);
    this.#writable();
    const entries = this.#eligibleEntries(actor.tenantId);
    const contentHash = digest(entries);
    const previous = this.#sitemapState(actor.tenantId);
    if (previous.contentHash === contentHash
      && previous.submissionStatus === "submitted")
      return { ...this.#sitemapView(actor), alreadySubmitted: true };
    const verdict = !this.submissionPortBound()
      ? { ok: false, reason: "port_unbound", ref: null }
      : await this.#callPort(this.submissionPort,
        { tenantId: actor.tenantId, entryCount: entries.length,
          contentHash },
        (r) => {
          if (!r || r.submitted !== true)
            return { ok: false, reason: "port_declined", ref: null };
          if ((r.contentHash !== undefined
              && r.contentHash !== contentHash)
            || typeof r.submissionRef !== "string"
            || r.submissionRef.trim().length < 3)
            return { ok: false, reason: "port_mismatch", ref: null };
          return { ok: true, reason: "port_submitted",
            ref: r.submissionRef.slice(0, 255) };
        });
    const state = {
      entries, contentHash,
      submissionStatus: verdict.ok ? "submitted"
        : verdict.reason === "port_unbound" ? "not_submitted"
          : `pending_${verdict.reason}`,
      submissionRef: verdict.ok ? verdict.ref : null,
      revision: previous.revision + 1,
    };
    this.sitemaps.set(actor.tenantId, state);
    this.#audit(actor, verdict.ok
      ? "seo.sitemap_submitted" : "seo.sitemap_rebuilt",
    "sitemap", verdict.ok ? "ok" : "pending");
    return { ...this.#sitemapView(actor), alreadySubmitted: false };
  }
  sitemapXml(actor) {
    this.#actor(actor);
    const origin = this.#siteOrigin(actor.tenantId);
    const entries = this.#eligibleEntries(actor.tenantId);
    const byRef = new Map(this.#ownPages(actor.tenantId)
      .map((p) => [p.pageRef, p]));
    const urls = entries.map((entry) => {
      const page = byRef.get(entry.pageRef);
      const alternates = (page?.alternates ?? [])
        .map((alt) => {
          const target = byRef.get(alt.pageRef);
          if (!target || !this.#eligible(target)) return null;
          return `    <xhtml:link rel="alternate" hreflang="${alt.locale}" href="${escapeXml((origin ?? "") + target.urlPath)}"/>`;
        }).filter(Boolean);
      return ["  <url>",
        `    <loc>${escapeXml((origin ?? "") + entry.url)}</loc>`,
        ...alternates, "  </url>"].join("\n");
    });
    const body = ['<?xml version="1.0" encoding="UTF-8"?>',
      '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"'
      + ' xmlns:xhtml="http://www.w3.org/1999/xhtml">',
      ...urls, "</urlset>", ""].join("\n");
    const state = this.#sitemapState(actor.tenantId);
    return { contentType: "application/xml", body,
      entryCount: entries.length,
      submissionStatus: state.submissionStatus,
      // মূল ঠিকানা না থাকলে পূর্ণ ঠিকানা বানানো হয় না।
      originStatus: origin ? "configured" : "pending_domain",
      auditChain: false };
  }
  robotsTxt(actor) {
    this.#actor(actor);
    const origin = this.#siteOrigin(actor.tenantId);
    // গোপন পৃষ্ঠার ঠিকানা robots.txt-তে লেখা হয় না — সেটাই
    // ফাঁসের পথ হতো; গোপন পৃষ্ঠা সাইটম্যাপের বাইরে ও noindex।
    const lines = ["User-agent: *", "Allow: /", "Disallow: /api/"];
    if (origin) lines.push(`Sitemap: ${origin}/sitemap.xml`);
    return { contentType: "text/plain",
      body: `${lines.join("\n")}\n`,
      originStatus: origin ? "configured" : "pending_domain",
      auditChain: false };
  }

  // ---- SEO পরীক্ষা প্রতিবেদন: অনুপস্থিত মেটা, ভাঙা লিংক ইত্যাদি
  auditReport(actor) {
    this.#role(actor, "tenant_admin", "editor");
    const pages = this.#ownPages(actor.tenantId)
      .filter((p) => p.status === "active");
    const byRef = new Map(pages.map((p) => [p.pageRef, p]));
    const findings = [];
    const add = (pageRef, findingKind, severity) =>
      findings.push({ pageRef, findingKind, severity,
        status: "open" });
    const titleOwners = new Map();
    for (const p of pages) {
      if (p.visibility !== "public") continue;
      for (const [field, kind] of [
        ["titleBn", "missing_title_bn"],
        ["titleEn", "missing_title_en"],
        ["descriptionBn", "missing_description_bn"],
        ["descriptionEn", "missing_description_en"]])
        if (!p[field]) add(p.pageRef, kind, "error");
      if ((p.titleBn?.length ?? 0) > 60
        || (p.titleEn?.length ?? 0) > 60)
        add(p.pageRef, "title_too_long", "warning");
      if ((p.descriptionBn?.length ?? 0) > 160
        || (p.descriptionEn?.length ?? 0) > 160)
        add(p.pageRef, "description_too_long", "warning");
      for (const title of [p.titleBn, p.titleEn]) {
        if (!title) continue;
        const owners = titleOwners.get(title) ?? [];
        owners.push(p.pageRef); titleOwners.set(title, owners);
      }
      for (const link of p.internalLinks) {
        const target = byRef.get(link);
        if (!target || target.visibility !== "public")
          add(p.pageRef, "broken_internal_link", "error");
      }
      if (p.canonicalUrl !== p.urlPath) {
        const target = pages.find((t) =>
          t.urlPath === p.canonicalUrl);
        if (!target || target.visibility !== "public")
          add(p.pageRef, "canonical_broken", "error");
        else add(p.pageRef, "canonical_elsewhere", "info");
      }
      for (const alt of p.alternates) {
        const target = byRef.get(alt.pageRef);
        if (!target || target.visibility !== "public")
          add(p.pageRef, "hreflang_missing_target", "error");
        else if (alt.pageRef !== p.pageRef
          && !target.alternates.some((a) => a.pageRef === p.pageRef))
          add(p.pageRef, "hreflang_one_way", "warning");
      }
      if (p.structured.size === 0)
        add(p.pageRef, "missing_structured_data", "info");
    }
    const duplicateOwners = new Set();
    for (const owners of titleOwners.values())
      if (new Set(owners).size > 1)
        for (const pageRef of owners) duplicateOwners.add(pageRef);
    for (const pageRef of duplicateOwners)
      add(pageRef, "duplicate_title", "warning");
    const byKind = {};
    for (const k of FINDING_KINDS) byKind[k] = 0;
    for (const f of findings) byKind[f.findingKind]++;
    const missingMeta = [...new Set(findings
      .filter((f) => f.findingKind.startsWith("missing_")
        && f.findingKind !== "missing_structured_data")
      .map((f) => f.pageRef))];
    return { findings, total: findings.length, byKind,
      missingMetaPages: missingMeta,
      sitemapEntryCount: this.#eligibleEntries(actor.tenantId).length,
      submissionStatus:
        this.#sitemapState(actor.tenantId).submissionStatus,
      submissionPortBound: this.submissionPortBound(),
      auditChain: false };
  }

  screenData(actor) {
    this.#actor(actor);
    const list = this.listPages(actor);
    const manager = this.#isManager(actor);
    return { role: actor.role, pages: list.pages,
      sitemap: this.#sitemapView(actor),
      findings: manager ? this.auditReport(actor).findings : [],
      siteOrigin: this.#siteOrigin(actor.tenantId),
      writesFrozen: this.#frozen(),
      submissionPortBound: this.submissionPortBound(),
      auditChain: false };
  }
  auditTrail(actor) {
    this.#role(actor, "tenant_admin");
    const entries = structuredClone(this.audit)
      .filter((e) => e.tenantId === actor.tenantId);
    return { entries, total: entries.length,
      auditDropped: this.auditDropped, auditChain: false };
  }
  stats(actor) {
    this.#role(actor, "tenant_admin");
    const own = this.#ownPages(actor.tenantId);
    const byVisibility = { public: 0, private: 0 };
    const byStatus = { active: 0, withdrawn: 0 };
    for (const p of own) {
      byVisibility[p.visibility]++; byStatus[p.status]++;
    }
    const sitemap = this.#sitemapView(actor);
    return { pages: own.length, byVisibility, byStatus,
      metaComplete: own.filter((p) => this.#metaComplete(p)).length,
      sitemapEligible: own.filter((p) => this.#eligible(p)).length,
      sitemapEntries: sitemap.entryCount,
      submissionStatus: sitemap.submissionStatus,
      findings: this.auditReport(actor).total,
      submissionPortBound: this.submissionPortBound(),
      writesFrozen: this.#frozen(), auditChain: false,
      customers: 0, revenue: 0, pilot: 0 };
  }
}
