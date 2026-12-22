// ধাপ ৮৬৬–৮৭০ পৃষ্ঠা নির্মাতা মূল প্রবাহ। স্মৃতিভিত্তিক রেফারেন্স সেবা:
// উৎপাদনে Map-এর জায়গায় টেবিল বসবে, অবস্থা-যন্ত্র ও অনুমতির নিয়মই
// চুক্তি। খণ্ড সাজিয়ে ডিজিটাল পৃষ্ঠা বানানো, খসড়া পূর্বদর্শন ও প্রকাশ;
// খসড়া ও প্রকাশিত সংস্করণ আলাদা — খসড়া বদলালে প্রকাশিত রূপ বদলায়
// না, আবার প্রকাশ না হওয়া পর্যন্ত দর্শক পুরোনো প্রকাশিত রূপই দেখে।
// যথেচ্ছ স্ক্রিপ্ট, HTML, বাইরের লিংক ও অন্যের সাইট হুবহু নকল এই
// পরিধির বাইরে এবং কোডেও বসানো যায় না; খণ্ডের লেখা সাধারণ লেখা
// মাত্র, ছবি শুধু নিজের ভাড়াটের অভ্যন্তরীণ সূত্রে। সৎ সীমা:
// প্রকাশ-পোর্ট (publishPort) বা ছবির storage পোর্ট (storagePort)
// অসংযুক্ত/অস্বীকার/ব্যর্থ/অমিল হলে প্রকাশ publish_pending থাকে —
// প্রকাশিত বলে দাবি হয় না, দর্শক-সংখ্যা বানিয়ে দেখানো হয় না।
// অন্য ভাড়াটের পৃষ্ঠা/খসড়া সব পথে NOT_FOUND; খসড়া অনুমানযোগ্য
// ঠিকানায় (slug) দর্শকের কাছে খোলে না।
import { createHash } from "node:crypto";
import { fail } from "./errors.js";

// ভূমিকা শুধু ভাড়াটে-সদস্যপদ থেকে (খণ্ড: ভাড়াটে-অ্যাডমিন, সম্পাদক,
// লেখক, দর্শক)। কর্মী ভূমিকা staffGrant থাকলেও denied।
export const PAGE_ROLES = Object.freeze([
  "tenant_admin", "editor", "author", "viewer",
]);
// খণ্ড-ধরন বদ্ধ তালিকা: স্ক্রিপ্ট/HTML/বাইরের-এমবেড খণ্ডই নেই।
export const BLOCK_TYPES = Object.freeze([
  "heading", "paragraph", "image", "list", "quote", "divider",
  "internal_link",
]);
export const AUDIENCE_CLASSES = Object.freeze([
  "general", "teen", "child_directed", "adult_only",
]);
export const ACCESS_CLASSES = Object.freeze([
  "public", "members", "entitled",
]);
export const PAGE_STATES = Object.freeze([
  "draft", "publish_pending", "published", "withdrawn",
]);
export const REVIEW_STATES = Object.freeze([
  "none", "in_review", "changes_requested",
]);
export const RESERVED_SLUGS = Object.freeze([
  "admin", "api", "login", "logout", "register", "account",
  "settings", "dashboard", "preview", "draft", "publish",
  "screen", "audit", "stats", "pages", "page-builder",
]);

const FORBIDDEN_BODY = ["tenantId", "tenant_id", "actorId", "actor_id",
  "role", "staffGrant", "isAdmin", "superAdmin", "status", "state",
  "reviewStatus", "published", "publicVisible", "publicationRef",
  "publishedVersion", "currentVersion", "pendingVersion", "entitled",
  "entitlementRef", "contentHash", "hash", "authorId", "createdBy",
  "publishedBy", "reviewedBy", "onBehalfOf", "auditChain",
  "writesEnabled", "killSwitch", "publishPortBound", "storagePortBound",
  "entitlementPortBound", "viewCount", "visitorCount", "revision"];
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const SLUG_RE = /^[a-z][a-z0-9-]{2,63}$/;
const BLOCK_ID_RE = /^[a-z][a-z0-9_-]{1,63}$/;
const REF_RE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{2,255}$/;
const MARKUP_RE = /<[^>]*>|javascript:|data:text\/html|on\w+\s*=|https?:\/\/|www\./i;
const SECRET_RE = /(password\s*[:=]|passwd\s*[:=]|api[_-]?key\s*[:=]|bearer\s+[A-Za-z0-9]|private[_-]?key|-----BEGIN|token\s*[:=])/i;
const ACCESS_RANK = { public: 0, members: 1, entitled: 2 };
// দর্শক-শ্রেণি শুধু কড়া হয়; শিশু-নির্দেশিত ও প্রাপ্তবয়স্ক পরস্পরে
// বদলায় না (দুটোই সর্বোচ্চ কড়া, ভিন্ন দিকে)।
const AUDIENCE_RANK = { general: 0, teen: 1, child_directed: 2,
  adult_only: 2 };
const isText = (v, min, max) =>
  typeof v === "string" && v.trim().length >= min && v.length <= max
  && !/[\u0000-\u001f]/.test(v);
const digest = (v) => createHash("sha256")
  .update(JSON.stringify(v)).digest("hex");

export class PageBuilderService {
  // publishPort: async ({tenantId, slug, version, contentHash}) =>
  // {published:true, publicationRef, slug, version, contentHash} —
  // আসল প্রকাশ-ব্যবস্থায় পৌঁছানোর একমাত্র পথ। অসংযুক্ত (null) হলে
  // সব প্রকাশ সৎভাবে publish_pending থাকে।
  // storagePort: async ({tenantId, mediaRef}) => {verified:true,
  // mediaRef, tenantId, sizeBytes} — ছবি নিজের ভাড়াটের ভান্ডারে
  // আছে কিনা যাচাইয়ের একমাত্র পথ। ছবি-খণ্ড থাকলে এটি ছাড়া
  // প্রকাশ হয় না (pending_storage_unbound)।
  // entitlementPort: async ({tenantId, actorId, slug, accessClass,
  // audienceClass}) => {entitled:true, entitlementRef, slug} —
  // entitled/প্রাপ্তবয়স্ক প্রকাশিত পৃষ্ঠা পড়ার একমাত্র পথ;
  // অসংযুক্ত হলে খণ্ড আটকে থাকে (pending), মেটাডেটা মাত্র।
  constructor({ writesEnabled = true, killSwitch = null,
    publishPort = null, storagePort = null, entitlementPort = null,
    portTimeoutMs = 5000, maxPagesPerTenant = 500,
    maxBlocksPerPage = 100, maxVersionsPerPage = 200,
    maxImageBytes = 5 * 1024 * 1024, maxAuditRows = 5000 } = {}) {
    this.writesEnabled = writesEnabled;
    this.killSwitch = killSwitch;
    this.publishPort = publishPort;
    this.storagePort = storagePort;
    this.entitlementPort = entitlementPort;
    this.portTimeoutMs = portTimeoutMs;
    this.maxPagesPerTenant = maxPagesPerTenant;
    this.maxBlocksPerPage = maxBlocksPerPage;
    this.maxVersionsPerPage = maxVersionsPerPage;
    this.maxImageBytes = maxImageBytes;
    this.maxAuditRows = maxAuditRows;
    this.pages = new Map(); // `${tenantId}\0${slug}` -> record
    this.audit = []; this.auditDropped = 0; this.seq = 0;
  }
  #actor(actor) {
    if (!actor || !ID_RE.test(actor.tenantId ?? "")
      || !ID_RE.test(actor.actorId ?? "")
      || !PAGE_ROLES.includes(actor.role)) fail("FORBIDDEN", 403);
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
      try { return this.killSwitch.isEnabled("page_builder") === false; }
      catch { return true; }
    }
    return false;
  }
  #writable() { if (this.#frozen()) fail("MODULE_DISABLED", 503); }
  isFrozen() { return this.#frozen(); }
  publishPortBound() { return typeof this.publishPort === "function"; }
  storagePortBound() { return typeof this.storagePort === "function"; }
  entitlementPortBound() {
    return typeof this.entitlementPort === "function";
  }
  #audit(actor, action, targetId, outcome = "ok") {
    // অডিটে শুধু কাজ ও পৃষ্ঠার ঠিকানা-নাম; খণ্ডের লেখা/শিরোনাম নয়।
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
    return value.trim();
  }
  #page(actor, slug) {
    // অন্য ভাড়াটের পৃষ্ঠা এই ভাড়াটের কাছে নেই বলেই উত্তর।
    const rec = typeof slug === "string"
      ? this.pages.get(`${actor.tenantId}\0${slug}`) : undefined;
    if (!rec) fail("NOT_FOUND", 404);
    return rec;
  }
  #isManager(actor) {
    return actor.role === "tenant_admin" || actor.role === "editor";
  }
  #canDraft(actor, rec) {
    return this.#isManager(actor) || rec.authorId === actor.actorId;
  }
  #draftPage(actor, slug) {
    const rec = this.#page(actor, slug);
    // অন্য লেখক/দর্শকের কাছে খসড়া অস্তিত্বহীন — slug অনুমান করলেও নয়।
    if (!this.#canDraft(actor, rec)) fail("NOT_FOUND", 404);
    return rec;
  }
  // শিশু সুরক্ষা শ্রেণির বাঁধা শর্ত: শিশু-নির্দেশিত কখনো public নয়,
  // ছবি-খণ্ড নয়; শিশু/কিশোরে সুরক্ষা-নোট (বাংলা+ইংরেজি) আবশ্যিক;
  // প্রাপ্তবয়স্ক শুধু entitled (entitlement পোর্টই যাচাই করে)।
  #safety(audienceClass, accessClass, noteBn, noteEn) {
    if (audienceClass === "child_directed" && accessClass === "public")
      fail("CHILD_SAFETY", 422);
    if (audienceClass === "adult_only" && accessClass !== "entitled")
      fail("CHILD_SAFETY", 422);
    if (audienceClass === "child_directed" || audienceClass === "teen") {
      if (!isText(noteBn, 10, 1000) || !isText(noteEn, 10, 1000))
        fail("CHILD_SAFETY", 422);
      return { safeguardingNoteBn: this.#plain(noteBn, 10, 1000),
        safeguardingNoteEn: this.#plain(noteEn, 10, 1000) };
    }
    if (noteBn !== undefined || noteEn !== undefined)
      return { safeguardingNoteBn: this.#plain(noteBn, 1, 1000),
        safeguardingNoteEn: this.#plain(noteEn, 1, 1000) };
    return { safeguardingNoteBn: null, safeguardingNoteEn: null };
  }
  #definition(body) {
    if (!AUDIENCE_CLASSES.includes(body.audienceClass))
      fail("VALIDATION");
    const accessClass = body.accessClass ?? "members";
    if (!ACCESS_CLASSES.includes(accessClass)) fail("VALIDATION");
    return {
      titleBn: this.#plain(body.titleBn, 3, 200),
      titleEn: this.#plain(body.titleEn, 3, 200),
      audienceClass: body.audienceClass, accessClass,
      ...this.#safety(body.audienceClass, accessClass,
        body.safeguardingNoteBn, body.safeguardingNoteEn),
    };
  }
  // খণ্ড যাচাই: বদ্ধ ধরন, সাধারণ লেখা, ছবি শুধু অভ্যন্তরীণ সূত্রে ও
  // আকার-সীমায়, লিংক শুধু নিজের ভাড়াটের অন্য পৃষ্ঠায়। যেকোনো
  // ব্যর্থতায় পুরো জমা প্রত্যাখ্যান — অর্ধেক খণ্ড লেখা হয় না।
  #blocks(actor, rec, value) {
    if (!Array.isArray(value) || value.length > this.maxBlocksPerPage)
      fail("VALIDATION");
    const seen = new Set();
    return value.map((b) => {
      if (!b || typeof b !== "object" || Array.isArray(b))
        fail("VALIDATION");
      if (!BLOCK_ID_RE.test(b.blockId ?? "") || seen.has(b.blockId))
        fail("VALIDATION");
      seen.add(b.blockId);
      if (!BLOCK_TYPES.includes(b.type)) fail("VALIDATION");
      const allowed = {
        heading: ["blockId", "type", "level", "textBn", "textEn"],
        paragraph: ["blockId", "type", "textBn", "textEn"],
        image: ["blockId", "type", "mediaRef", "altBn", "altEn",
          "captionBn", "captionEn", "sizeBytes"],
        list: ["blockId", "type", "itemsBn", "itemsEn"],
        quote: ["blockId", "type", "textBn", "textEn",
          "attributionBn", "attributionEn"],
        divider: ["blockId", "type"],
        internal_link: ["blockId", "type", "targetSlug",
          "labelBn", "labelEn"],
      }[b.type];
      for (const k of Object.keys(b))
        if (!allowed.includes(k)) fail("FORBIDDEN_FIELD");
      if (b.type === "heading") {
        if (![1, 2, 3].includes(b.level)) fail("VALIDATION");
        return { blockId: b.blockId, type: b.type, level: b.level,
          textBn: this.#plain(b.textBn, 1, 300),
          textEn: this.#plain(b.textEn, 1, 300) };
      }
      if (b.type === "paragraph")
        return { blockId: b.blockId, type: b.type,
          textBn: this.#plain(b.textBn, 1, 5000),
          textEn: this.#plain(b.textEn, 1, 5000) };
      if (b.type === "quote") {
        const out = { blockId: b.blockId, type: b.type,
          textBn: this.#plain(b.textBn, 1, 1000),
          textEn: this.#plain(b.textEn, 1, 1000),
          attributionBn: null, attributionEn: null };
        if (b.attributionBn != null || b.attributionEn != null) {
          out.attributionBn = this.#plain(b.attributionBn, 1, 200);
          out.attributionEn = this.#plain(b.attributionEn, 1, 200);
        }
        return out;
      }
      if (b.type === "divider")
        return { blockId: b.blockId, type: b.type };
      if (b.type === "list") {
        const items = (v) => {
          if (!Array.isArray(v) || v.length === 0 || v.length > 50)
            fail("VALIDATION");
          return v.map((i) => this.#plain(i, 1, 500));
        };
        const itemsBn = items(b.itemsBn);
        const itemsEn = items(b.itemsEn);
        if (itemsBn.length !== itemsEn.length) fail("VALIDATION");
        return { blockId: b.blockId, type: b.type, itemsBn, itemsEn };
      }
      if (b.type === "image") {
        // শিশু-নির্দেশিত পৃষ্ঠায় ছবি-খণ্ডই নয় (শিশুর ছবি/অবস্থান
        // ফাঁসের পথ বন্ধ); বাইরের ছবির লিংকও নয়, শুধু সূত্র।
        if (rec.audienceClass === "child_directed")
          fail("CHILD_SAFETY", 422);
        if (typeof b.mediaRef !== "string" || !REF_RE.test(b.mediaRef)
          || MARKUP_RE.test(b.mediaRef)) fail("VALIDATION");
        if (!Number.isInteger(b.sizeBytes) || b.sizeBytes < 1)
          fail("VALIDATION");
        if (b.sizeBytes > this.maxImageBytes)
          fail("IMAGE_TOO_LARGE", 422);
        const out = { blockId: b.blockId, type: b.type,
          mediaRef: b.mediaRef, sizeBytes: b.sizeBytes,
          altBn: this.#plain(b.altBn, 1, 300),
          altEn: this.#plain(b.altEn, 1, 300),
          captionBn: null, captionEn: null };
        if (b.captionBn != null || b.captionEn != null) {
          out.captionBn = this.#plain(b.captionBn, 1, 500);
          out.captionEn = this.#plain(b.captionEn, 1, 500);
        }
        return out;
      }
      // internal_link: বাইরের/ক্ষতিকর লিংক নয় — শুধু নিজের
      // ভাড়াটের অন্য, প্রত্যাহার-না-হওয়া পৃষ্ঠার ঠিকানা-নাম।
      if (!SLUG_RE.test(b.targetSlug ?? "")
        || b.targetSlug === rec.slug) fail("VALIDATION");
      const target = this.pages.get(
        `${actor.tenantId}\0${b.targetSlug}`);
      if (!target || target.status === "withdrawn")
        fail("VALIDATION");
      return { blockId: b.blockId, type: b.type,
        targetSlug: b.targetSlug,
        labelBn: this.#plain(b.labelBn, 1, 200),
        labelEn: this.#plain(b.labelEn, 1, 200) };
    });
  }
  #view(rec) {
    return {
      slug: rec.slug, pageId: rec.slug, status: rec.status,
      reviewStatus: rec.reviewStatus,
      titleBn: rec.titleBn, titleEn: rec.titleEn,
      audienceClass: rec.audienceClass, accessClass: rec.accessClass,
      safeguardingNoteBn: rec.safeguardingNoteBn,
      safeguardingNoteEn: rec.safeguardingNoteEn,
      authorId: rec.authorId, lastEditedBy: rec.lastEditedBy,
      reviewedBy: rec.reviewedBy,
      currentVersion: rec.currentVersion,
      publishedVersion: rec.publishedVersion,
      pendingVersion: rec.pendingVersion,
      publicationStatus: rec.publicationStatus,
      publicationRef: rec.publicationRef,
      hasUnpublishedChanges: rec.publishedVersion !== null
        && rec.publishedVersion !== rec.currentVersion,
      blocks: structuredClone(rec.blocks),
      blockCount: rec.blocks.length,
      versions: rec.versions.map((v) => ({ version: v.version,
        editedBy: v.editedBy, blockCount: v.blocks.length })),
      revision: rec.revision,
      publishPortBound: this.publishPortBound(),
      storagePortBound: this.storagePortBound(),
      entitlementPortBound: this.entitlementPortBound(),
      auditChain: false,
    };
  }
  #summary(rec) {
    const v = this.#view(rec);
    delete v.blocks;
    return v;
  }

  // ---- পৃষ্ঠা তৈরি: ঠিকানা-নাম নিজের ভাড়াটের ভিতরে অনন্য ----
  createPage(actor, body = {}) {
    this.#role(actor, "tenant_admin", "editor", "author");
    this.#body(body, ["slug", "titleBn", "titleEn", "audienceClass",
      "accessClass", "safeguardingNoteBn", "safeguardingNoteEn"]);
    this.#writable();
    if (!SLUG_RE.test(body.slug ?? "")) fail("VALIDATION");
    if (RESERVED_SLUGS.includes(body.slug)) fail("SLUG_RESERVED", 422);
    const def = this.#definition(body);
    const key = `${actor.tenantId}\0${body.slug}`;
    const existing = this.pages.get(key);
    if (existing) {
      const same = existing.authorId === actor.actorId
        && digest(def) === digest({
          titleBn: existing.titleBn, titleEn: existing.titleEn,
          audienceClass: existing.audienceClass,
          accessClass: existing.accessClass,
          safeguardingNoteBn: existing.safeguardingNoteBn,
          safeguardingNoteEn: existing.safeguardingNoteEn });
      if (!same) fail("SLUG_EXISTS", 409);
      return { ...this.#view(existing), alreadyExists: true };
    }
    const own = [...this.pages.values()]
      .filter((p) => p.tenantId === actor.tenantId).length;
    if (own >= this.maxPagesPerTenant) fail("LIMIT_REACHED", 409);
    const rec = { tenantId: actor.tenantId, slug: body.slug, ...def,
      status: "draft", reviewStatus: "none",
      authorId: actor.actorId, lastEditedBy: actor.actorId,
      reviewedBy: null, blocks: [], currentVersion: 1,
      versions: [{ version: 1, editedBy: actor.actorId, blocks: [] }],
      publishedVersion: null, publishedBlocks: null,
      pendingVersion: null, publicationStatus: "not_published",
      publicationRef: null, revision: 1 };
    this.pages.set(key, rec);
    this.#audit(actor, "page_builder.page_created", rec.slug);
    return { ...this.#view(rec), alreadyExists: false };
  }
  listPages(actor) {
    this.#actor(actor);
    const visible = [...this.pages.values()]
      .filter((p) => p.tenantId === actor.tenantId)
      .filter((p) => this.#canDraft(actor, p)
        || (p.publishedVersion !== null && p.status !== "withdrawn"))
      .sort((a, b) => a.slug.localeCompare(b.slug))
      .map((p) => this.#summary(p));
    return { pages: visible, total: visible.length,
      publishPortBound: this.publishPortBound(),
      storagePortBound: this.storagePortBound(),
      auditChain: false };
  }
  getPage(actor, slug) {
    this.#actor(actor);
    return this.#view(this.#draftPage(actor, slug));
  }
  // খণ্ড সাজানো/বদল: প্রতিটি বদলে নতুন সংস্করণ; প্রকাশিত রূপ
  // অক্ষত থাকে। হুবহু একই খণ্ডে নতুন সংস্করণ হয় না।
  saveBlocks(actor, slug, body = {}) {
    this.#role(actor, "tenant_admin", "editor", "author");
    this.#body(body, ["blocks", "expectedRevision"]);
    this.#writable();
    const rec = this.#draftPage(actor, slug);
    if (rec.status === "withdrawn") fail("INVALID_STATE", 409);
    if (body.expectedRevision !== undefined
      && body.expectedRevision !== rec.revision)
      fail("REVISION_CONFLICT", 409);
    const blocks = this.#blocks(actor, rec, body.blocks);
    if (digest(blocks) === digest(rec.blocks))
      return { ...this.#view(rec), alreadySaved: true };
    if (rec.versions.length >= this.maxVersionsPerPage)
      fail("LIMIT_REACHED", 409);
    rec.blocks = blocks;
    rec.currentVersion++;
    rec.versions.push({ version: rec.currentVersion,
      editedBy: actor.actorId, blocks: structuredClone(blocks) });
    rec.lastEditedBy = actor.actorId;
    // খসড়া বদলালে আগের পর্যালোচনা/pending দাবি নতুন লেখার নয়।
    if (rec.reviewStatus === "in_review")
      rec.reviewStatus = "none";
    if (rec.pendingVersion !== null
      && rec.pendingVersion !== rec.currentVersion) {
      rec.pendingVersion = null;
      rec.publicationStatus = rec.publishedVersion !== null
        ? "published" : "not_published";
      if (rec.status === "publish_pending") rec.status = "draft";
    }
    rec.revision++;
    this.#audit(actor, "page_builder.blocks_saved", rec.slug);
    return { ...this.#view(rec), alreadySaved: false };
  }
  // পূর্বদর্শন: খসড়ার নিরাপদ রূপ, শুধু ব্যবস্থাপক/নিজের লেখক।
  // মোবাইল/ডেস্কটপ দুই রূপই একই খণ্ড থেকে; দর্শক-সংখ্যা নেই।
  preview(actor, slug, body = {}) {
    this.#actor(actor);
    this.#body(body, ["viewport"]);
    const viewport = body.viewport ?? "mobile";
    if (!["mobile", "desktop"].includes(viewport)) fail("VALIDATION");
    const rec = this.#draftPage(actor, slug);
    return { slug: rec.slug, viewport, status: rec.status,
      reviewStatus: rec.reviewStatus,
      titleBn: rec.titleBn, titleEn: rec.titleEn,
      audienceClass: rec.audienceClass,
      currentVersion: rec.currentVersion,
      publishedVersion: rec.publishedVersion,
      blocks: structuredClone(rec.blocks),
      blockCount: rec.blocks.length, auditChain: false };
  }
  submitPage(actor, slug, body = {}) {
    this.#role(actor, "tenant_admin", "editor", "author");
    this.#body(body, ["expectedRevision"]);
    this.#writable();
    const rec = this.#draftPage(actor, slug);
    if (rec.status === "withdrawn") fail("INVALID_STATE", 409);
    if (rec.blocks.length === 0) fail("EMPTY_PAGE", 422);
    // জমার সময় আবার পূর্ণ যাচাই (শ্রেণি কড়া হয়ে থাকলে ধরা পড়ে)।
    this.#blocks(actor, rec, rec.blocks);
    if (body.expectedRevision !== undefined
      && body.expectedRevision !== rec.revision)
      fail("REVISION_CONFLICT", 409);
    if (rec.reviewStatus === "in_review")
      return { ...this.#view(rec), alreadySubmitted: true };
    rec.reviewStatus = "in_review"; rec.revision++;
    this.#audit(actor, "page_builder.page_submitted", rec.slug);
    return { ...this.#view(rec), alreadySubmitted: false };
  }
  // পরিবর্তন চাওয়া নিরাপত্তার পথ: বন্ধ অবস্থাতেও চলে।
  requestChanges(actor, slug, body = {}) {
    this.#role(actor, "tenant_admin", "editor");
    this.#body(body, ["reason"]);
    if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED");
    const rec = this.#page(actor, slug);
    if (rec.authorId === actor.actorId) fail("SELF_PUBLISH", 403);
    if (rec.reviewStatus !== "in_review"
      && rec.pendingVersion === null) fail("INVALID_STATE", 409);
    rec.reviewStatus = "changes_requested";
    rec.reviewedBy = actor.actorId;
    rec.pendingVersion = null;
    rec.publicationStatus = rec.publishedVersion !== null
      ? "published" : "not_published";
    if (rec.status === "publish_pending") rec.status = "draft";
    rec.revision++;
    this.#audit(actor, "page_builder.changes_requested", rec.slug);
    return this.#view(rec);
  }
  async #callPort(port, payload) {
    let timer;
    try {
      return await Promise.race([
        Promise.resolve().then(() => port(payload)),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error("timeout")),
            this.portTimeoutMs);
        }),
      ]);
    } catch { return null; } finally { clearTimeout(timer); }
  }
  async #storageVerdict(rec) {
    const refs = [...new Set(rec.blocks
      .filter((b) => b.type === "image").map((b) => b.mediaRef))];
    if (refs.length === 0) return { ok: true, reason: "no_images" };
    if (!this.storagePortBound())
      return { ok: false, reason: "storage_unbound" };
    for (const mediaRef of refs) {
      const declared = rec.blocks.find(
        (b) => b.type === "image" && b.mediaRef === mediaRef);
      const result = await this.#callPort(this.storagePort,
        { tenantId: rec.tenantId, mediaRef });
      if (!result || result.verified !== true)
        return { ok: false, reason: "storage_declined" };
      // অন্য ভাড়াটের ফাইল বা অমিল আকার: প্রকাশ নয়, pending।
      if ((result.mediaRef !== undefined
          && result.mediaRef !== mediaRef)
        || (result.tenantId !== undefined
          && result.tenantId !== rec.tenantId)
        || (result.sizeBytes !== undefined
          && result.sizeBytes !== declared.sizeBytes))
        return { ok: false, reason: "storage_mismatch" };
    }
    return { ok: true, reason: "storage_verified" };
  }
  // প্রকাশ লেখকের কাজ নয়: সম্পাদক/অ্যাডমিন, নিজের পৃষ্ঠা হলে নয়।
  // storage ও প্রকাশ — দুই পোর্টই নিশ্চিত না করলে publish_pending;
  // আগে প্রকাশিত থাকলে পুরোনো প্রকাশিত রূপই দর্শকের কাছে থাকে।
  async publishPage(actor, slug, body = {}) {
    this.#role(actor, "tenant_admin", "editor");
    this.#body(body, ["expectedRevision"]);
    this.#writable();
    const rec = this.#page(actor, slug);
    if (rec.authorId === actor.actorId) fail("SELF_PUBLISH", 403);
    if (rec.status === "withdrawn") fail("INVALID_STATE", 409);
    if (rec.publishedVersion === rec.currentVersion
      && rec.pendingVersion === null)
      return { ...this.#view(rec), alreadyPublished: true };
    if (rec.reviewStatus !== "in_review"
      && rec.pendingVersion !== rec.currentVersion)
      fail("INVALID_STATE", 409);
    if (rec.blocks.length === 0) fail("EMPTY_PAGE", 422);
    this.#blocks(actor, rec, rec.blocks);
    if (body.expectedRevision !== undefined
      && body.expectedRevision !== rec.revision)
      fail("REVISION_CONFLICT", 409);
    const contentHash = digest({ slug: rec.slug,
      version: rec.currentVersion, blocks: rec.blocks });
    let verdict = await this.#storageVerdict(rec);
    let publicationRef = null;
    if (verdict.ok) {
      if (!this.publishPortBound()) {
        verdict = { ok: false, reason: "port_unbound" };
      } else {
        const result = await this.#callPort(this.publishPort, {
          tenantId: rec.tenantId, slug: rec.slug,
          version: rec.currentVersion, contentHash });
        if (!result || result.published !== true) {
          verdict = { ok: false, reason: "port_declined" };
        } else if ((result.slug !== undefined
            && result.slug !== rec.slug)
          || (result.version !== undefined
            && result.version !== rec.currentVersion)
          || (result.contentHash !== undefined
            && result.contentHash !== contentHash)
          || typeof result.publicationRef !== "string"
          || result.publicationRef.trim().length < 3) {
          verdict = { ok: false, reason: "port_mismatch" };
        } else {
          verdict = { ok: true, reason: "port_published" };
          publicationRef = result.publicationRef.slice(0, 255);
        }
      }
    }
    rec.reviewedBy = actor.actorId;
    rec.revision++;
    if (verdict.ok) {
      rec.publishedVersion = rec.currentVersion;
      rec.publishedBlocks = structuredClone(rec.blocks);
      rec.pendingVersion = null;
      rec.status = "published";
      rec.reviewStatus = "none";
      rec.publicationStatus = "published";
      rec.publicationRef = publicationRef;
    } else {
      rec.pendingVersion = rec.currentVersion;
      rec.publicationStatus = `pending_${verdict.reason}`;
      rec.status = rec.publishedVersion !== null
        ? "published" : "publish_pending";
      if (rec.publishedVersion === null) rec.publicationRef = null;
    }
    this.#audit(actor, verdict.ok
      ? "page_builder.page_published"
      : "page_builder.page_publish_pending",
    rec.slug, verdict.ok ? "ok" : "pending");
    return { ...this.#view(rec), alreadyPublished: false };
  }
  // আগের সংস্করণে ফেরা: নতুন সংস্করণ হিসেবে খসড়ায় বসে, ইতিহাস
  // মোছে না, প্রকাশিত রূপ বদলায় না। ভাঙা/এখন-নিষিদ্ধ খণ্ড থাকলে
  // প্রত্যাখ্যান ও বর্তমান খসড়া অক্ষত।
  rollback(actor, slug, body = {}) {
    this.#role(actor, "tenant_admin", "editor", "author");
    this.#body(body, ["version", "expectedRevision"]);
    this.#writable();
    const rec = this.#draftPage(actor, slug);
    if (rec.status === "withdrawn") fail("INVALID_STATE", 409);
    if (!Number.isInteger(body.version)) fail("VALIDATION");
    const target = rec.versions.find((v) => v.version === body.version);
    if (!target) fail("NOT_FOUND", 404);
    if (body.expectedRevision !== undefined
      && body.expectedRevision !== rec.revision)
      fail("REVISION_CONFLICT", 409);
    let blocks;
    try { blocks = this.#blocks(actor, rec, target.blocks); }
    catch { fail("BROKEN_VERSION", 422); }
    if (digest(blocks) === digest(rec.blocks))
      return { ...this.#view(rec), alreadyCurrent: true };
    if (rec.versions.length >= this.maxVersionsPerPage)
      fail("LIMIT_REACHED", 409);
    rec.blocks = blocks;
    rec.currentVersion++;
    rec.versions.push({ version: rec.currentVersion,
      editedBy: actor.actorId, blocks: structuredClone(blocks) });
    rec.lastEditedBy = actor.actorId;
    if (rec.reviewStatus === "in_review") rec.reviewStatus = "none";
    rec.revision++;
    this.#audit(actor, "page_builder.page_rolled_back", rec.slug);
    return { ...this.#view(rec), alreadyCurrent: false,
      rolledBackFrom: body.version };
  }
  // কড়া করা বন্ধ অবস্থাতেও চলে; শিথিল করার পথই নেই।
  tightenPage(actor, slug, body = {}) {
    this.#role(actor, "tenant_admin", "editor");
    this.#body(body, ["audienceClass", "accessClass",
      "safeguardingNoteBn", "safeguardingNoteEn"]);
    const rec = this.#page(actor, slug);
    if (rec.status === "withdrawn") fail("INVALID_STATE", 409);
    const audienceClass = body.audienceClass ?? rec.audienceClass;
    const accessClass = body.accessClass ?? rec.accessClass;
    if (!AUDIENCE_CLASSES.includes(audienceClass)
      || !ACCESS_CLASSES.includes(accessClass)) fail("VALIDATION");
    if (AUDIENCE_RANK[audienceClass] < AUDIENCE_RANK[rec.audienceClass]
      || (AUDIENCE_RANK[audienceClass] === 2
        && rec.audienceClass !== audienceClass
        && AUDIENCE_RANK[rec.audienceClass] === 2))
      fail("LOOSENING_FORBIDDEN", 422);
    if (ACCESS_RANK[accessClass] < ACCESS_RANK[rec.accessClass])
      fail("LOOSENING_FORBIDDEN", 422);
    const notes = this.#safety(audienceClass, accessClass,
      body.safeguardingNoteBn ?? rec.safeguardingNoteBn ?? undefined,
      body.safeguardingNoteEn ?? rec.safeguardingNoteEn ?? undefined);
    if (audienceClass === rec.audienceClass
      && accessClass === rec.accessClass)
      return { ...this.#view(rec), alreadyTight: true };
    rec.audienceClass = audienceClass;
    rec.accessClass = accessClass;
    rec.safeguardingNoteBn = notes.safeguardingNoteBn;
    rec.safeguardingNoteEn = notes.safeguardingNoteEn;
    rec.revision++;
    this.#audit(actor, "page_builder.page_tightened", rec.slug);
    return { ...this.#view(rec), alreadyTight: false };
  }
  // প্রত্যাহার বন্ধ অবস্থা/kill-switch-এও চলে; মোছার পদ্ধতি নেই,
  // সংস্করণ ও প্রকাশের ইতিহাস ব্যবস্থাপকের কাছে অক্ষত থাকে।
  withdrawPage(actor, slug, body = {}) {
    this.#role(actor, "tenant_admin", "editor", "author");
    this.#body(body, ["reason"]);
    if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED");
    const rec = this.#draftPage(actor, slug);
    if (rec.status === "withdrawn")
      return { ...this.#view(rec), alreadyWithdrawn: true };
    rec.status = "withdrawn";
    rec.reviewStatus = "none";
    rec.pendingVersion = null;
    rec.publicationStatus = "withdrawn";
    rec.publicationRef = null;
    rec.revision++;
    this.#audit(actor, "page_builder.page_withdrawn", rec.slug);
    return { ...this.#view(rec), alreadyWithdrawn: false };
  }
  // প্রকাশিত রূপ পড়া (GET /pages/:slug): খসড়া/pending/প্রত্যাহার
  // দর্শকের কাছে অস্তিত্বহীন। entitled/প্রাপ্তবয়স্ক খণ্ড entitlement
  // পোর্ট ছাড়া আটকে থাকে; ব্যবস্থাপক/নিজের লেখক কাজের জন্য দেখেন।
  async getPublished(actor, slug) {
    this.#actor(actor);
    const rec = this.#page(actor, slug);
    if (rec.publishedVersion === null || rec.status === "withdrawn")
      fail("NOT_FOUND", 404);
    let canRead = true; let entitlementStatus = "not_required";
    let entitlementRef = null;
    if (this.#canDraft(actor, rec)) {
      entitlementStatus = "management_view";
    } else if (rec.accessClass === "entitled"
      || rec.audienceClass === "adult_only") {
      if (!this.entitlementPortBound()) {
        canRead = false; entitlementStatus = "pending_port_unbound";
      } else {
        const result = await this.#callPort(this.entitlementPort, {
          tenantId: rec.tenantId, actorId: actor.actorId,
          slug: rec.slug, accessClass: rec.accessClass,
          audienceClass: rec.audienceClass });
        if (!result || result.entitled !== true) {
          canRead = false;
          entitlementStatus = result ? "denied" : "pending_port_failed";
        } else if ((result.slug !== undefined
            && result.slug !== rec.slug)
          || typeof result.entitlementRef !== "string"
          || result.entitlementRef.trim().length < 3) {
          canRead = false; entitlementStatus = "pending_port_mismatch";
        } else {
          entitlementStatus = "entitled";
          entitlementRef = result.entitlementRef.slice(0, 255);
        }
      }
    }
    return { slug: rec.slug, titleBn: rec.titleBn,
      titleEn: rec.titleEn, audienceClass: rec.audienceClass,
      accessClass: rec.accessClass,
      safeguardingNoteBn: rec.safeguardingNoteBn,
      safeguardingNoteEn: rec.safeguardingNoteEn,
      publishedVersion: rec.publishedVersion,
      publicationStatus: rec.publicationStatus,
      publicVisible: rec.accessClass === "public",
      blocks: canRead ? structuredClone(rec.publishedBlocks) : null,
      blocksWithheld: !canRead, entitlementStatus, entitlementRef,
      entitlementPortBound: this.entitlementPortBound(),
      auditChain: false };
  }

  screenData(actor, slug = null) {
    this.#actor(actor);
    const list = this.listPages(actor);
    const firstDraft = list.pages.find((p) =>
      this.#canDraft(actor, this.#page(actor, p.slug)));
    const page = slug ? this.getPage(actor, slug)
      : (firstDraft ? this.getPage(actor, firstDraft.slug) : null);
    return { role: actor.role, actorId: actor.actorId,
      pages: list.pages, page, writesFrozen: this.#frozen(),
      publishPortBound: this.publishPortBound(),
      storagePortBound: this.storagePortBound(),
      entitlementPortBound: this.entitlementPortBound(),
      auditChain: false };
  }
  auditTrail(actor) {
    this.#role(actor, "tenant_admin");
    // Tenant admin sees only own tenant's audit rows;
    // other tenants' actor/target rows never leak.
    const own = this.audit.filter(
      (e) => e.tenantId === actor.tenantId);
    return { entries: structuredClone(own),
      total: own.length, auditDropped: this.auditDropped,
      auditChain: false };
  }
  stats(actor) {
    this.#role(actor, "tenant_admin");
    const own = [...this.pages.values()]
      .filter((p) => p.tenantId === actor.tenantId);
    const byStatus = {};
    for (const s of PAGE_STATES) byStatus[s] = 0;
    for (const p of own) byStatus[p.status]++;
    return { pages: own.length, byStatus,
      versions: own.reduce((n, p) => n + p.versions.length, 0),
      published: own.filter((p) => p.publishedVersion !== null
        && p.status !== "withdrawn").length,
      publishPending: own
        .filter((p) => p.pendingVersion !== null).length,
      publishPortBound: this.publishPortBound(),
      storagePortBound: this.storagePortBound(),
      entitlementPortBound: this.entitlementPortBound(),
      writesFrozen: this.#frozen(), auditChain: false,
      customers: 0, revenue: 0, pilot: 0 };
  }
}
