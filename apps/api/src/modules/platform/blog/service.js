// ধাপ ৮৮১–৮৮৫ ব্লগ মূল প্রবাহ। স্মৃতিভিত্তিক রেফারেন্স সেবা:
// উৎপাদনে Map-এর জায়গায় টেবিল বসবে, অবস্থা-যন্ত্র ও অনুমতির
// নিয়মই চুক্তি। নিজের সাইটের লেখা: খসড়া পাঠক দেখে না, প্রকাশ
// লেখকের থেকে আলাদা অনুমতিতে, মন্তব্য প্রকাশের আগে মডারেশন,
// সংশোধনের ইতিহাস থাকে, ঠিকানা-নাম (slug) স্থায়ী, তালিকা
// কালানুক্রমিক (seq)। সামাজিক ফিড, অনুসরণ-দেয়াল ও অন্যের লেখা
// টেনে আনা পরিধির বাইরে; পাঠক-সংখ্যা/লাইক/জনপ্রিয়তা বানানো হয়
// না — সেই ক্ষেত্রই নেই। সৎ সীমা: প্রকাশ-পোর্ট (publishPort)
// অসংযুক্ত থাকলে লেখা publish_pending, মডারেশন-পোর্ট
// (moderationPort) অসংযুক্ত থাকলে অনুমোদিত মন্তব্যও
// moderation_pending — কোনোটাই প্রকাশিত/দৃশ্যমান বলে দাবি নয়।
// সাবস্ক্রিপশনের বিজ্ঞপ্তি পাঠানো যুক্ত নয় (pending ঘোষিত)।
// অন্য ভাড়াটের লেখা/খসড়া/মন্তব্য কখনো দেখা যায় না (NOT_FOUND)।
import { createHash } from "node:crypto";
import { fail } from "./errors.js";

// ভূমিকা শুধু ভাড়াটে-সদস্যপদ থেকে। কর্মী ভূমিকা (staff/
// super_admin/qa/verifier ইত্যাদি) staffGrant থাকলেও denied।
// খণ্ডের পাঠক ও মন্তব্যকারী এখানে member ভূমিকায়।
export const BLOG_ROLES = Object.freeze([
  "tenant_admin", "editor", "author", "member",
]);
export const AUDIENCE_CLASSES = Object.freeze([
  "general", "teen", "child_directed", "adult_only",
]);
export const ACCESS_CLASSES = Object.freeze([
  "public", "members", "entitled",
]);
export const PUBLISH_RULES = Object.freeze([
  "review_required", "editor_direct",
]);
export const POST_STATES = Object.freeze([
  "draft", "in_review", "changes_requested",
  "publish_pending", "published", "withdrawn",
]);
export const COMMENT_STATES = Object.freeze([
  "pending_moderation", "moderation_pending", "approved",
  "rejected", "spam", "withdrawn",
]);

const FORBIDDEN_BODY = ["tenantId", "tenant_id", "actorId", "actor_id",
  "role", "staffGrant", "isAdmin", "superAdmin", "status", "state",
  "published", "publicVisible", "publicationRef", "moderationRef",
  "entitled", "entitlementRef", "contentHash", "hash", "authorId",
  "commenterId", "createdBy", "reviewedBy", "publishedBy",
  "moderatedBy", "onBehalfOf", "auditChain", "writesEnabled",
  "killSwitch", "publishPortBound", "moderationPortBound",
  "entitlementPortBound", "revision", "seq", "commentId",
  // ভুয়া জনপ্রিয়তা ও অন্যের লেখা টানার পথই নেই।
  "views", "viewCount", "readerCount", "readers", "likes", "likeCount",
  "followers", "following", "popularity", "score", "ranking",
  "importedFrom", "copiedFrom", "sourceUrl", "originalAuthor",
  "publishedAt", "createdAt", "updatedAt"];
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const SLUG_RE = /^[a-z][a-z0-9-]{2,127}$/;
const KEY_RE = /^[a-z][a-z0-9-]{2,63}$/;
const REF_RE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{2,255}$/;
const MARKUP_RE = /<[^>]*>|javascript:|on\w+\s*=|https?:\/\/|www\./i;
const SECRET_RE = /(password\s*[:=]|passwd\s*[:=]|api[_-]?key\s*[:=]|bearer\s+[A-Za-z0-9]|private[_-]?key|-----BEGIN|token\s*[:=])/i;
const CONTACT_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}|(?:\+?\d[\s-]?){10,}/;
const ACCESS_RANK = { public: 0, members: 1, entitled: 2 };
const isText = (v, min, max) =>
  typeof v === "string" && v.trim().length >= min && v.length <= max
  && !/[\u0000-\u001f]/.test(v);
const digest = (v) => createHash("sha256")
  .update(JSON.stringify(v)).digest("hex");

export class BlogService {
  // publishPort: async ({tenantId, slug, contentHash}) =>
  // {published:true, publicationRef, slug, contentHash} — আসল
  // প্রকাশ/খোঁজ-সূচি ব্যবস্থায় পৌঁছানোর একমাত্র পথ।
  // moderationPort: async ({tenantId, slug, commentId,
  // contentHash}) => {approved:true, moderationRef, commentId,
  // contentHash} — স্প্যাম/অপব্যবহার যাচাইয়ের একমাত্র পথ; মানুষের
  // অনুমোদনের পরেও এটি নিশ্চিত না করলে মন্তব্য দৃশ্যমান নয়।
  // entitlementPort: সীমাবদ্ধ/প্রাপ্তবয়স্ক লেখা পড়ার একমাত্র পথ।
  constructor({ writesEnabled = true, killSwitch = null,
    publishPort = null, moderationPort = null,
    entitlementPort = null, portTimeoutMs = 5000,
    maxPostsPerTenant = 5000, maxCommentsPerPost = 5000,
    maxAuditRows = 5000 } = {}) {
    this.writesEnabled = writesEnabled;
    this.killSwitch = killSwitch;
    this.publishPort = publishPort;
    this.moderationPort = moderationPort;
    this.entitlementPort = entitlementPort;
    this.portTimeoutMs = portTimeoutMs;
    this.maxPostsPerTenant = maxPostsPerTenant;
    this.maxCommentsPerPost = maxCommentsPerPost;
    this.maxAuditRows = maxAuditRows;
    this.posts = new Map(); // `${tenantId}\0${slug}` -> record
    this.authors = new Map(); // `${tenantId}\0${actorId}` -> profile
    this.subscriptions = new Map(); // `${tenantId}\0${actorId}`
    this.audit = []; this.auditDropped = 0; this.seq = 0;
    this.commentSeq = 0;
  }
  #actor(actor) {
    if (!actor || !ID_RE.test(actor.tenantId ?? "")
      || !ID_RE.test(actor.actorId ?? "")
      || !BLOG_ROLES.includes(actor.role)) fail("FORBIDDEN", 403);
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
      try { return this.killSwitch.isEnabled("blog") === false; }
      catch { return true; }
    }
    return false;
  }
  #writable() { if (this.#frozen()) fail("MODULE_DISABLED", 503); }
  isFrozen() { return this.#frozen(); }
  publishPortBound() { return typeof this.publishPort === "function"; }
  moderationPortBound() {
    return typeof this.moderationPort === "function";
  }
  entitlementPortBound() {
    return typeof this.entitlementPort === "function";
  }
  #audit(actor, action, targetId, outcome = "ok") {
    // অডিটে শুধু কাজ ও লক্ষ্য-চাবি; লেখা/মন্তব্যের মান নয়।
    this.audit.push({ seq: ++this.seq, tenantId: actor.tenantId,
      actorId: actor.actorId, role: actor.role, action, targetId,
      outcome });
    if (this.audit.length > this.maxAuditRows) {
      const removed = this.audit.length - this.maxAuditRows;
      this.audit.splice(0, removed); this.auditDropped += removed;
    }
  }
  #plain(value, min, max, { contact = false } = {}) {
    if (!isText(value, min, max)) fail("VALIDATION");
    if (MARKUP_RE.test(value)) fail("PLAIN_TEXT_ONLY", 422);
    if (SECRET_RE.test(value)) fail("SECRET_IN_CONTENT", 422);
    if (contact && CONTACT_RE.test(value))
      fail("CONTACT_NOT_ALLOWED", 422);
    return value.trim();
  }
  #isManager(actor) {
    return actor.role === "tenant_admin" || actor.role === "editor";
  }
  #post(actor, slug) {
    const rec = typeof slug === "string"
      ? this.posts.get(`${actor.tenantId}\0${slug}`) : undefined;
    if (!rec) fail("NOT_FOUND", 404);
    return rec;
  }
  #canSeePost(actor, rec) {
    if (this.#isManager(actor)) return true;
    if (rec.authorId === actor.actorId) return true;
    // পাঠক/অন্য লেখক শুধু প্রকাশিত লেখা; খসড়া অস্তিত্বহীন।
    return rec.status === "published";
  }
  #keys(value) {
    if (value === undefined) return [];
    if (!Array.isArray(value) || value.length > 10
      || new Set(value).size !== value.length
      || value.some((k) => !KEY_RE.test(k ?? ""))) fail("VALIDATION");
    return [...value];
  }
  // শিশু সুরক্ষা শ্রেণির বাঁধা শর্ত, সংজ্ঞাতেই।
  #postDefinition(body, existing = null) {
    const audienceClass = body.audienceClass
      ?? existing?.audienceClass ?? "general";
    const accessClass = body.accessClass
      ?? existing?.accessClass ?? "public";
    const publishRule = body.publishRule
      ?? existing?.publishRule ?? "review_required";
    if (!AUDIENCE_CLASSES.includes(audienceClass)
      || !ACCESS_CLASSES.includes(accessClass)
      || !PUBLISH_RULES.includes(publishRule)) fail("VALIDATION");
    if (audienceClass === "child_directed"
      && accessClass === "public") fail("CHILD_SAFETY", 422);
    if (audienceClass !== "general"
      && publishRule !== "review_required") fail("CHILD_SAFETY", 422);
    if (audienceClass === "adult_only"
      && accessClass !== "entitled") fail("CHILD_SAFETY", 422);
    let safeguardingNoteBn = existing?.safeguardingNoteBn ?? null;
    let safeguardingNoteEn = existing?.safeguardingNoteEn ?? null;
    if (body.safeguardingNoteBn !== undefined
      || body.safeguardingNoteEn !== undefined) {
      safeguardingNoteBn = this.#plain(body.safeguardingNoteBn, 10, 1000);
      safeguardingNoteEn = this.#plain(body.safeguardingNoteEn, 10, 1000);
    }
    if ((audienceClass === "child_directed" || audienceClass === "teen")
      && (!safeguardingNoteBn || !safeguardingNoteEn))
      fail("CHILD_SAFETY", 422);
    // শিশু-নির্দেশিত লেখায় মন্তব্যই নয়, ছবি-সূত্রও নয়।
    let commentsEnabled = body.commentsEnabled
      ?? existing?.commentsEnabled ?? true;
    if (typeof commentsEnabled !== "boolean") fail("VALIDATION");
    if (audienceClass === "child_directed") commentsEnabled = false;
    let coverRef = body.coverRef !== undefined
      ? body.coverRef : (existing?.coverRef ?? null);
    if (coverRef !== null) {
      if (typeof coverRef !== "string" || !REF_RE.test(coverRef)
        || MARKUP_RE.test(coverRef)) fail("VALIDATION");
      if (audienceClass === "child_directed")
        fail("CHILD_SAFETY", 422);
    }
    return { audienceClass, accessClass, publishRule,
      safeguardingNoteBn, safeguardingNoteEn, commentsEnabled,
      coverRef };
  }
  #postContent(body, existing = null) {
    // অন্যের লেখা নকল নয়: প্রতিটি জমা/সম্পাদনায় মৌলিকত্বের
    // ঘোষণা আবশ্যিক; টেনে আনার ক্ষেত্র দেহেই নিষিদ্ধ।
    if (body.originalWork !== true) fail("ORIGINALITY_REQUIRED", 422);
    const titleBn = body.titleBn !== undefined
      ? this.#plain(body.titleBn, 3, 200) : existing?.titleBn;
    const titleEn = body.titleEn !== undefined
      ? this.#plain(body.titleEn, 3, 200) : existing?.titleEn;
    const bodyBn = body.bodyBn !== undefined
      ? this.#plain(body.bodyBn, 10, 50000) : existing?.bodyBn;
    const bodyEn = body.bodyEn !== undefined
      ? this.#plain(body.bodyEn, 10, 50000) : existing?.bodyEn;
    if (!titleBn || !titleEn || !bodyBn || !bodyEn) fail("VALIDATION");
    const excerptBn = body.excerptBn !== undefined
      ? (body.excerptBn === null ? null
        : this.#plain(body.excerptBn, 3, 500))
      : (existing?.excerptBn ?? null);
    const excerptEn = body.excerptEn !== undefined
      ? (body.excerptEn === null ? null
        : this.#plain(body.excerptEn, 3, 500))
      : (existing?.excerptEn ?? null);
    // শ্রেণি-ট্যাগ ট্যাক্সোনমির চাবি মাত্র; ট্যাক্সোনমি ব্যবস্থা
    // এখানে যুক্ত নয় বলে চাবির অস্তিত্ব দাবি করা হয় না।
    const categoryKeys = body.categoryKeys !== undefined
      ? this.#keys(body.categoryKeys)
      : [...(existing?.categoryKeys ?? [])];
    const tagKeys = body.tagKeys !== undefined
      ? this.#keys(body.tagKeys) : [...(existing?.tagKeys ?? [])];
    return { titleBn, titleEn, bodyBn, bodyEn, excerptBn, excerptEn,
      categoryKeys, tagKeys, originalWork: true };
  }
  #contentHash(rec) {
    return digest({ slug: rec.slug, titleBn: rec.titleBn,
      titleEn: rec.titleEn, bodyBn: rec.bodyBn, bodyEn: rec.bodyEn });
  }
  #assertOriginal(actor, slug, content) {
    const hash = digest({ slug, titleBn: content.titleBn,
      titleEn: content.titleEn, bodyBn: content.bodyBn,
      bodyEn: content.bodyEn });
    // হুবহু একই মূল লেখা অন্য ঠিকানা-নামে/অন্য লেখকের নামে নয়।
    const bodyHash = digest({ bodyBn: content.bodyBn,
      bodyEn: content.bodyEn });
    for (const other of this.posts.values()) {
      if (other.tenantId !== actor.tenantId || other.slug === slug)
        continue;
      if (digest({ bodyBn: other.bodyBn, bodyEn: other.bodyEn })
        === bodyHash) fail("ORIGINALITY_CONFLICT", 409);
    }
    return hash;
  }
  async #entitlement(actor, rec) {
    if (this.#isManager(actor) || rec.authorId === actor.actorId)
      return { status: "management_view", canRead: true, ref: null };
    if (rec.accessClass !== "entitled"
      && rec.audienceClass !== "adult_only")
      return { status: "not_required", canRead: true, ref: null };
    if (!this.entitlementPortBound())
      return { status: "pending_port_unbound", canRead: false,
        ref: null };
    let timer;
    try {
      const result = await Promise.race([
        Promise.resolve().then(() => this.entitlementPort({
          tenantId: rec.tenantId, actorId: actor.actorId,
          slug: rec.slug, accessClass: rec.accessClass,
          audienceClass: rec.audienceClass })),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error("timeout")),
            this.portTimeoutMs);
        }),
      ]);
      if (!result || result.entitled !== true)
        return { status: "denied", canRead: false, ref: null };
      if ((result.slug !== undefined && result.slug !== rec.slug)
        || typeof result.entitlementRef !== "string"
        || result.entitlementRef.trim().length < 3)
        return { status: "pending_port_mismatch", canRead: false,
          ref: null };
      return { status: "entitled", canRead: true,
        ref: result.entitlementRef.slice(0, 255) };
    } catch {
      return { status: "pending_port_failed", canRead: false,
        ref: null };
    } finally { clearTimeout(timer); }
  }
  async #postView(actor, rec) {
    const ent = await this.#entitlement(actor, rec);
    const comments = [...rec.comments.values()];
    const byStatus = {};
    for (const s of COMMENT_STATES) byStatus[s] = 0;
    for (const c of comments) byStatus[c.status]++;
    const profile = this.authors.get(
      `${rec.tenantId}\0${rec.authorId}`);
    return {
      slug: rec.slug, status: rec.status, seq: rec.seq,
      titleBn: rec.titleBn, titleEn: rec.titleEn,
      excerptBn: rec.excerptBn, excerptEn: rec.excerptEn,
      // সীমাবদ্ধ লেখার মূল অংশ অধিকার যাচাই ছাড়া আটকানো।
      bodyBn: ent.canRead ? rec.bodyBn : null,
      bodyEn: ent.canRead ? rec.bodyEn : null,
      bodyWithheld: !ent.canRead,
      entitlementStatus: ent.status, entitlementRef: ent.ref,
      entitlementPortBound: this.entitlementPortBound(),
      authorId: rec.authorId,
      authorDisplayNameBn: profile?.status === "active"
        ? profile.displayNameBn : null,
      authorDisplayNameEn: profile?.status === "active"
        ? profile.displayNameEn : null,
      reviewedBy: rec.reviewedBy,
      categoryKeys: [...rec.categoryKeys],
      tagKeys: [...rec.tagKeys], coverRef: rec.coverRef,
      audienceClass: rec.audienceClass,
      accessClass: rec.accessClass, publishRule: rec.publishRule,
      safeguardingNoteBn: rec.safeguardingNoteBn,
      safeguardingNoteEn: rec.safeguardingNoteEn,
      commentsEnabled: rec.commentsEnabled,
      originalWork: true,
      publicationStatus: rec.publicationStatus,
      publicationRef: rec.publicationRef,
      publishPortBound: this.publishPortBound(),
      moderationPortBound: this.moderationPortBound(),
      publicVisible: rec.status === "published"
        && rec.accessClass === "public",
      commentCounts: byStatus,
      approvedCommentCount: byStatus.approved,
      revision: rec.revision,
      revisions: rec.revisions.map((r) => ({
        revision: r.revision, editedBy: r.editedBy })),
      auditChain: false,
    };
  }

  // ---- লেখক-প্রোফাইল: যোগাযোগ প্রকাশ্য নয় ----
  #authorView(rec) {
    return { authorId: rec.authorId, status: rec.status,
      displayNameBn: rec.displayNameBn,
      displayNameEn: rec.displayNameEn,
      bioBn: rec.bioBn, bioEn: rec.bioEn,
      revision: rec.revision, auditChain: false };
  }
  createAuthorProfile(actor, body = {}) {
    this.#role(actor, "tenant_admin", "editor", "author");
    this.#body(body, ["displayNameBn", "displayNameEn", "bioBn",
      "bioEn"]);
    this.#writable();
    const key = `${actor.tenantId}\0${actor.actorId}`;
    const existing = this.authors.get(key);
    const profile = {
      displayNameBn: this.#plain(body.displayNameBn, 2, 100,
        { contact: true }),
      displayNameEn: this.#plain(body.displayNameEn, 2, 100,
        { contact: true }),
      bioBn: body.bioBn === undefined || body.bioBn === null ? null
        : this.#plain(body.bioBn, 3, 1000, { contact: true }),
      bioEn: body.bioEn === undefined || body.bioEn === null ? null
        : this.#plain(body.bioEn, 3, 1000, { contact: true }),
    };
    if (existing && existing.status === "active") {
      const same = digest(profile) === digest({
        displayNameBn: existing.displayNameBn,
        displayNameEn: existing.displayNameEn,
        bioBn: existing.bioBn, bioEn: existing.bioEn });
      if (!same) fail("INVALID_STATE", 409);
      return { ...this.#authorView(existing), alreadyExists: true };
    }
    const rec = { tenantId: actor.tenantId, authorId: actor.actorId,
      ...profile, status: "active",
      revision: (existing?.revision ?? 0) + 1 };
    this.authors.set(key, rec);
    this.#audit(actor, "blog.author_profile_created", rec.authorId);
    return { ...this.#authorView(rec), alreadyExists: false };
  }
  getAuthorProfile(actor, authorId) {
    this.#actor(actor);
    const rec = typeof authorId === "string"
      ? this.authors.get(`${actor.tenantId}\0${authorId}`) : undefined;
    if (!rec || (rec.status !== "active"
      && !this.#isManager(actor)
      && rec.authorId !== actor.actorId)) fail("NOT_FOUND", 404);
    return this.#authorView(rec);
  }
  updateAuthorProfile(actor, authorId, body = {}) {
    this.#role(actor, "tenant_admin", "editor", "author");
    this.#body(body, ["displayNameBn", "displayNameEn", "bioBn",
      "bioEn", "expectedRevision"]);
    this.#writable();
    if (authorId !== actor.actorId && actor.role !== "tenant_admin")
      fail("NOT_FOUND", 404);
    const rec = this.authors.get(`${actor.tenantId}\0${authorId}`);
    if (!rec || rec.status !== "active") fail("NOT_FOUND", 404);
    if (body.expectedRevision !== undefined
      && body.expectedRevision !== rec.revision)
      fail("REVISION_CONFLICT", 409);
    for (const f of ["displayNameBn", "displayNameEn"])
      if (body[f] !== undefined)
        rec[f] = this.#plain(body[f], 2, 100, { contact: true });
    for (const f of ["bioBn", "bioEn"])
      if (body[f] !== undefined)
        rec[f] = body[f] === null ? null
          : this.#plain(body[f], 3, 1000, { contact: true });
    rec.revision++;
    this.#audit(actor, "blog.author_profile_updated", rec.authorId);
    return this.#authorView(rec);
  }
  // প্রোফাইল প্রত্যাহার বন্ধ অবস্থাতেও চলে; লেখা অনাথ হয় না।
  withdrawAuthorProfile(actor, authorId, body = {}) {
    this.#role(actor, "tenant_admin", "editor", "author");
    this.#body(body, ["reason"]);
    if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED");
    if (authorId !== actor.actorId && actor.role !== "tenant_admin")
      fail("NOT_FOUND", 404);
    const rec = this.authors.get(`${actor.tenantId}\0${authorId}`);
    if (!rec) fail("NOT_FOUND", 404);
    if (rec.status === "withdrawn")
      return { ...this.#authorView(rec), alreadyWithdrawn: true };
    rec.status = "withdrawn"; rec.revision++;
    this.#audit(actor, "blog.author_profile_withdrawn", rec.authorId);
    return { ...this.#authorView(rec), alreadyWithdrawn: false };
  }

  // ---- লেখা: খসড়া, পর্যালোচনা, প্রকাশ, প্রত্যাহার ----
  async createPost(actor, body = {}) {
    this.#role(actor, "tenant_admin", "editor", "author");
    this.#body(body, ["slug", "titleBn", "titleEn", "bodyBn", "bodyEn",
      "excerptBn", "excerptEn", "categoryKeys", "tagKeys", "coverRef",
      "audienceClass", "accessClass", "publishRule",
      "safeguardingNoteBn", "safeguardingNoteEn", "commentsEnabled",
      "originalWork"]);
    this.#writable();
    if (!SLUG_RE.test(body.slug ?? "")) fail("VALIDATION");
    const profile = this.authors.get(
      `${actor.tenantId}\0${actor.actorId}`);
    if (!profile || profile.status !== "active")
      fail("AUTHOR_PROFILE_REQUIRED", 422);
    const content = this.#postContent(body);
    const def = this.#postDefinition(body);
    const key = `${actor.tenantId}\0${body.slug}`;
    const existing = this.posts.get(key);
    if (existing) {
      const same = existing.authorId === actor.actorId
        && digest({ ...content, ...def }) === digest({
          titleBn: existing.titleBn, titleEn: existing.titleEn,
          bodyBn: existing.bodyBn, bodyEn: existing.bodyEn,
          excerptBn: existing.excerptBn,
          excerptEn: existing.excerptEn,
          categoryKeys: existing.categoryKeys,
          tagKeys: existing.tagKeys, originalWork: true,
          audienceClass: existing.audienceClass,
          accessClass: existing.accessClass,
          publishRule: existing.publishRule,
          safeguardingNoteBn: existing.safeguardingNoteBn,
          safeguardingNoteEn: existing.safeguardingNoteEn,
          commentsEnabled: existing.commentsEnabled,
          coverRef: existing.coverRef });
      if (!same) fail("SLUG_EXISTS", 409);
      return { ...(await this.#postView(actor, existing)),
        alreadyExists: true };
    }
    this.#assertOriginal(actor, body.slug, content);
    const own = [...this.posts.values()]
      .filter((p) => p.tenantId === actor.tenantId).length;
    if (own >= this.maxPostsPerTenant) fail("LIMIT_REACHED", 409);
    const rec = { tenantId: actor.tenantId, slug: body.slug,
      seq: ++this.seq, authorId: actor.actorId, ...content, ...def,
      status: "draft", reviewedBy: null,
      publicationStatus: "not_published", publicationRef: null,
      revision: 1, comments: new Map(),
      revisions: [{ revision: 1, editedBy: actor.actorId,
        titleBn: content.titleBn, bodyBn: content.bodyBn }] };
    this.posts.set(key, rec);
    this.#audit(actor, "blog.post_created", rec.slug);
    return { ...(await this.#postView(actor, rec)),
      alreadyExists: false };
  }
  async listPosts(actor) {
    this.#actor(actor);
    // কালানুক্রমিক তালিকা (নতুন আগে, seq অনুযায়ী); জনপ্রিয়তার
    // সাজানো নেই, পাঠক/লাইক সংখ্যাও নেই।
    const visible = [...this.posts.values()]
      .filter((p) => p.tenantId === actor.tenantId
        && this.#canSeePost(actor, p))
      .sort((a, b) => b.seq - a.seq);
    const posts = [];
    for (const p of visible) posts.push(await this.#postView(actor, p));
    return { posts, total: posts.length,
      publishPortBound: this.publishPortBound(),
      moderationPortBound: this.moderationPortBound(),
      auditChain: false };
  }
  async getPost(actor, slug) {
    this.#actor(actor);
    const rec = this.#post(actor, slug);
    if (!this.#canSeePost(actor, rec)) fail("NOT_FOUND", 404);
    return this.#postView(actor, rec);
  }
  async updatePost(actor, slug, body = {}) {
    this.#role(actor, "tenant_admin", "editor", "author");
    this.#body(body, ["titleBn", "titleEn", "bodyBn", "bodyEn",
      "excerptBn", "excerptEn", "categoryKeys", "tagKeys", "coverRef",
      "audienceClass", "accessClass", "publishRule",
      "safeguardingNoteBn", "safeguardingNoteEn", "commentsEnabled",
      "originalWork", "expectedRevision"]);
    this.#writable();
    const rec = this.#post(actor, slug);
    if (!this.#isManager(actor) && rec.authorId !== actor.actorId)
      fail("NOT_FOUND", 404);
    if (rec.status === "withdrawn"
      || rec.status === "publish_pending") fail("INVALID_STATE", 409);
    if (body.expectedRevision !== undefined
      && body.expectedRevision !== rec.revision)
      fail("REVISION_CONFLICT", 409);
    // ঠিকানা-নাম বদলানোর ক্ষেত্রই নেই (স্থায়ী); প্রবেশ/পর্যালোচনা
    // শিথিল নয়, দর্শক-শ্রেণি বদলে সুরক্ষা এড়ানো নয়।
    if (body.audienceClass !== undefined
      && body.audienceClass !== rec.audienceClass)
      fail("CHILD_SAFETY", 422);
    if (body.accessClass !== undefined
      && ACCESS_RANK[body.accessClass] < ACCESS_RANK[rec.accessClass])
      fail("LOOSENING_FORBIDDEN", 422);
    if (body.publishRule !== undefined
      && rec.publishRule === "review_required"
      && body.publishRule === "editor_direct")
      fail("LOOSENING_FORBIDDEN", 422);
    if (body.commentsEnabled === true && !rec.commentsEnabled)
      fail("LOOSENING_FORBIDDEN", 422);
    const content = this.#postContent(body, rec);
    const def = this.#postDefinition(body, rec);
    this.#assertOriginal(actor, rec.slug, content);
    Object.assign(rec, content, def);
    rec.revision++;
    rec.revisions.push({ revision: rec.revision,
      editedBy: actor.actorId, titleBn: rec.titleBn,
      bodyBn: rec.bodyBn });
    if (rec.status === "published" || rec.status === "in_review") {
      // বদলালে আবার খসড়া: পুরোনো প্রকাশ নতুন লেখার প্রমাণ নয়।
      rec.status = "draft"; rec.reviewedBy = null;
      rec.publicationStatus = "not_published";
      rec.publicationRef = null;
    }
    this.#audit(actor, "blog.post_updated", rec.slug);
    return this.#postView(actor, rec);
  }
  async submitPost(actor, slug, body = {}) {
    this.#role(actor, "tenant_admin", "editor", "author");
    this.#body(body, []);
    this.#writable();
    const rec = this.#post(actor, slug);
    if (!this.#isManager(actor) && rec.authorId !== actor.actorId)
      fail("NOT_FOUND", 404);
    if (rec.status !== "draft" && rec.status !== "changes_requested")
      fail("INVALID_STATE", 409);
    rec.status = "in_review"; rec.revision++;
    this.#audit(actor, "blog.post_submitted", rec.slug);
    return this.#postView(actor, rec);
  }
  // পরিবর্তন চাওয়া নিরাপত্তার পথ: বন্ধ অবস্থাতেও চলে।
  async requestChanges(actor, slug, body = {}) {
    this.#role(actor, "tenant_admin", "editor");
    this.#body(body, ["reason"]);
    if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED");
    const rec = this.#post(actor, slug);
    if (rec.authorId === actor.actorId) fail("SELF_PUBLISH", 403);
    if (rec.status !== "in_review"
      && rec.status !== "publish_pending") fail("INVALID_STATE", 409);
    rec.status = "changes_requested"; rec.reviewedBy = actor.actorId;
    rec.publicationStatus = "not_published";
    rec.publicationRef = null; rec.revision++;
    this.#audit(actor, "blog.post_changes_requested", rec.slug);
    return this.#postView(actor, rec);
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
  // প্রকাশ লেখকের কাজ নয়; পোর্ট নিশ্চিত না করলে publish_pending।
  async publishPost(actor, slug, body = {}) {
    this.#role(actor, "tenant_admin", "editor");
    this.#body(body, ["expectedRevision"]);
    this.#writable();
    const rec = this.#post(actor, slug);
    if (rec.authorId === actor.actorId) fail("SELF_PUBLISH", 403);
    const directOk = rec.publishRule === "editor_direct"
      && rec.status === "draft";
    if (rec.status !== "in_review"
      && rec.status !== "publish_pending" && !directOk) {
      if (rec.status === "published")
        return { ...(await this.#postView(actor, rec)),
          alreadyPublished: true };
      fail("INVALID_STATE", 409);
    }
    if (body.expectedRevision !== undefined
      && body.expectedRevision !== rec.revision)
      fail("REVISION_CONFLICT", 409);
    const contentHash = this.#contentHash(rec);
    const verdict = !this.publishPortBound()
      ? { ok: false, reason: "port_unbound", ref: null }
      : await this.#callPort(this.publishPort,
        { tenantId: rec.tenantId, slug: rec.slug, contentHash },
        (r) => {
          if (!r || r.published !== true)
            return { ok: false, reason: "port_declined", ref: null };
          if ((r.slug !== undefined && r.slug !== rec.slug)
            || (r.contentHash !== undefined
              && r.contentHash !== contentHash)
            || typeof r.publicationRef !== "string"
            || r.publicationRef.trim().length < 3)
            return { ok: false, reason: "port_mismatch", ref: null };
          return { ok: true, reason: "port_published",
            ref: r.publicationRef.slice(0, 255) };
        });
    rec.reviewedBy = actor.actorId; rec.revision++;
    if (verdict.ok) {
      rec.status = "published";
      rec.publicationStatus = "published";
      rec.publicationRef = verdict.ref;
    } else {
      rec.status = "publish_pending";
      rec.publicationStatus = `pending_${verdict.reason}`;
      rec.publicationRef = null;
    }
    this.#audit(actor, verdict.ok
      ? "blog.post_published" : "blog.post_publish_pending",
    rec.slug, verdict.ok ? "ok" : "pending");
    return { ...(await this.#postView(actor, rec)),
      alreadyPublished: false };
  }
  // প্রত্যাহার বন্ধ অবস্থাতেও চলে; মোছার পদ্ধতিই নেই — প্রকাশিত
  // লেখা মুছে ইতিহাস/মন্তব্য অনাথ করা হয় না।
  async withdrawPost(actor, slug, body = {}) {
    this.#role(actor, "tenant_admin", "editor", "author");
    this.#body(body, ["reason"]);
    if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED");
    const rec = this.#post(actor, slug);
    if (!this.#isManager(actor) && rec.authorId !== actor.actorId)
      fail("NOT_FOUND", 404);
    if (rec.status === "withdrawn")
      return { ...(await this.#postView(actor, rec)),
        alreadyWithdrawn: true };
    rec.status = "withdrawn"; rec.publicationStatus = "withdrawn";
    rec.publicationRef = null; rec.revision++;
    this.#audit(actor, "blog.post_withdrawn", rec.slug);
    return { ...(await this.#postView(actor, rec)),
      alreadyWithdrawn: false };
  }
  // কড়া করা বন্ধ অবস্থাতেও চলে; শিথিলের পথ নেই।
  async tightenPost(actor, slug, body = {}) {
    this.#role(actor, "tenant_admin", "editor");
    this.#body(body, ["accessClass", "requireReview",
      "disableComments"]);
    const rec = this.#post(actor, slug);
    if (rec.status === "withdrawn") fail("INVALID_STATE", 409);
    let changed = false;
    if (body.accessClass !== undefined) {
      if (!ACCESS_CLASSES.includes(body.accessClass))
        fail("VALIDATION");
      if (ACCESS_RANK[body.accessClass] < ACCESS_RANK[rec.accessClass])
        fail("LOOSENING_FORBIDDEN", 422);
      if (rec.audienceClass === "child_directed"
        && body.accessClass === "public") fail("CHILD_SAFETY", 422);
      if (ACCESS_RANK[body.accessClass] > ACCESS_RANK[rec.accessClass]) {
        rec.accessClass = body.accessClass; changed = true;
      }
    }
    if (body.requireReview !== undefined) {
      if (body.requireReview !== true)
        fail("LOOSENING_FORBIDDEN", 422);
      if (rec.publishRule !== "review_required") {
        rec.publishRule = "review_required"; changed = true;
      }
    }
    if (body.disableComments !== undefined) {
      if (body.disableComments !== true)
        fail("LOOSENING_FORBIDDEN", 422);
      if (rec.commentsEnabled) {
        rec.commentsEnabled = false; changed = true;
      }
    }
    if (!changed)
      return { ...(await this.#postView(actor, rec)),
        alreadyTight: true };
    rec.revision++;
    this.#audit(actor, "blog.post_tightened", rec.slug);
    return { ...(await this.#postView(actor, rec)),
      alreadyTight: false };
  }

  // ---- মন্তব্য: আগে মডারেশন, তারপর দৃশ্যমান ----
  #commentView(actor, rec, comment) {
    const privileged = this.#isManager(actor)
      || comment.commenterId === actor.actorId;
    return {
      commentId: comment.commentId, slug: rec.slug,
      status: comment.status, seq: comment.seq,
      // মন্তব্যকারীর পরিচয়/যোগাযোগ প্রকাশ্য নয়।
      commenterId: privileged ? comment.commenterId : null,
      body: privileged || comment.status === "approved"
        ? comment.body : null,
      moderatedBy: privileged ? comment.moderatedBy : null,
      moderationStatus: comment.moderationStatus,
      moderationRef: privileged ? comment.moderationRef : null,
      moderationPortBound: this.moderationPortBound(),
      visible: comment.status === "approved"
        && rec.status === "published",
      revision: comment.revision, auditChain: false,
    };
  }
  #comment(rec, commentId) {
    const comment = typeof commentId === "string"
      ? rec.comments.get(commentId) : undefined;
    if (!comment) fail("NOT_FOUND", 404);
    return comment;
  }
  async createComment(actor, slug, body = {}) {
    this.#actor(actor);
    this.#body(body, ["body"]);
    this.#writable();
    const rec = this.#post(actor, slug);
    if (!this.#canSeePost(actor, rec)) fail("NOT_FOUND", 404);
    if (rec.status !== "published") fail("INVALID_STATE", 409);
    if (rec.audienceClass === "child_directed")
      fail("CHILD_SAFETY", 422);
    if (!rec.commentsEnabled) fail("COMMENTS_DISABLED", 409);
    const text = this.#plain(body.body, 1, 2000, { contact: true });
    // হুবহু দ্বৈত জমায় একই মন্তব্য ফেরে, দ্বৈত ফল নয়।
    for (const existing of rec.comments.values())
      if (existing.commenterId === actor.actorId
        && existing.body === text
        && existing.status !== "withdrawn"
        && existing.status !== "rejected"
        && existing.status !== "spam")
        return { ...this.#commentView(actor, rec, existing),
          alreadyExists: true };
    if (rec.comments.size >= this.maxCommentsPerPost)
      fail("LIMIT_REACHED", 409);
    const comment = { commentId: `c-${++this.commentSeq}`,
      seq: ++this.seq, commenterId: actor.actorId, body: text,
      status: "pending_moderation", moderatedBy: null,
      moderationStatus: "awaiting_moderation", moderationRef: null,
      revision: 1 };
    rec.comments.set(comment.commentId, comment);
    this.#audit(actor, "blog.comment_created",
      `${rec.slug}/${comment.commentId}`);
    return { ...this.#commentView(actor, rec, comment),
      alreadyExists: false };
  }
  async listComments(actor, slug) {
    this.#actor(actor);
    const rec = this.#post(actor, slug);
    if (!this.#canSeePost(actor, rec)) fail("NOT_FOUND", 404);
    const visible = [...rec.comments.values()]
      .filter((c) => this.#isManager(actor)
        || c.commenterId === actor.actorId
        || (c.status === "approved" && rec.status === "published"))
      .sort((a, b) => a.seq - b.seq);
    return { slug: rec.slug,
      comments: visible.map((c) => this.#commentView(actor, rec, c)),
      total: visible.length,
      moderationPortBound: this.moderationPortBound(),
      auditChain: false };
  }
  // মানুষের অনুমোদন + মডারেশন-পোর্ট নিশ্চিতকরণ, দুটোই লাগে।
  async approveComment(actor, slug, commentId, body = {}) {
    this.#role(actor, "tenant_admin", "editor");
    this.#body(body, []);
    this.#writable();
    const rec = this.#post(actor, slug);
    const comment = this.#comment(rec, commentId);
    if (comment.commenterId === actor.actorId)
      fail("SELF_MODERATION", 403);
    if (comment.status === "approved")
      return { ...this.#commentView(actor, rec, comment),
        alreadyApproved: true };
    if (comment.status !== "pending_moderation"
      && comment.status !== "moderation_pending")
      fail("INVALID_STATE", 409);
    const contentHash = digest({ slug: rec.slug,
      commentId: comment.commentId, body: comment.body });
    const verdict = !this.moderationPortBound()
      ? { ok: false, reason: "port_unbound", ref: null }
      : await this.#callPort(this.moderationPort,
        { tenantId: rec.tenantId, slug: rec.slug,
          commentId: comment.commentId, contentHash },
        (r) => {
          if (!r || r.approved !== true)
            return { ok: false, reason: "port_declined", ref: null };
          if ((r.commentId !== undefined
              && r.commentId !== comment.commentId)
            || (r.contentHash !== undefined
              && r.contentHash !== contentHash)
            || typeof r.moderationRef !== "string"
            || r.moderationRef.trim().length < 3)
            return { ok: false, reason: "port_mismatch", ref: null };
          return { ok: true, reason: "port_approved",
            ref: r.moderationRef.slice(0, 255) };
        });
    comment.moderatedBy = actor.actorId; comment.revision++;
    if (verdict.ok) {
      comment.status = "approved";
      comment.moderationStatus = "approved";
      comment.moderationRef = verdict.ref;
    } else {
      comment.status = "moderation_pending";
      comment.moderationStatus = `pending_${verdict.reason}`;
      comment.moderationRef = null;
    }
    this.#audit(actor, verdict.ok
      ? "blog.comment_approved" : "blog.comment_moderation_pending",
    `${rec.slug}/${comment.commentId}`,
    verdict.ok ? "ok" : "pending");
    return { ...this.#commentView(actor, rec, comment),
      alreadyApproved: false };
  }
  // প্রত্যাখ্যান/স্প্যাম/প্রত্যাহার বন্ধ অবস্থাতেও চলে।
  async #closeComment(actor, slug, commentId, body, target) {
    this.#body(body, ["reason"]);
    if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED");
    const rec = this.#post(actor, slug);
    const comment = this.#comment(rec, commentId);
    if (target === "withdrawn" && !this.#isManager(actor)
      && comment.commenterId !== actor.actorId)
      fail("NOT_FOUND", 404);
    if (comment.status === target)
      return { ...this.#commentView(actor, rec, comment),
        alreadyClosed: true };
    if (comment.status === "withdrawn"
      || comment.status === "rejected"
      || comment.status === "spam") fail("INVALID_STATE", 409);
    comment.status = target;
    comment.moderationStatus = target;
    comment.moderationRef = null;
    if (this.#isManager(actor)) comment.moderatedBy = actor.actorId;
    comment.revision++;
    this.#audit(actor, `blog.comment_${target}`,
      `${rec.slug}/${comment.commentId}`);
    return { ...this.#commentView(actor, rec, comment),
      alreadyClosed: false };
  }
  async rejectComment(actor, slug, commentId, body = {}) {
    this.#role(actor, "tenant_admin", "editor");
    return this.#closeComment(actor, slug, commentId, body, "rejected");
  }
  async spamComment(actor, slug, commentId, body = {}) {
    this.#role(actor, "tenant_admin", "editor");
    return this.#closeComment(actor, slug, commentId, body, "spam");
  }
  async withdrawComment(actor, slug, commentId, body = {}) {
    this.#actor(actor);
    return this.#closeComment(actor, slug, commentId, body,
      "withdrawn");
  }

  // ---- সাবস্ক্রিপশন: নথি থাকে, বিজ্ঞপ্তি pending ঘোষিত ----
  #subscriptionView(rec) {
    return { status: rec.status,
      // বিজ্ঞপ্তি পাঠানোর ব্যবস্থা যুক্ত নয়; পাঠানো বলে দাবি নয়।
      deliveryStatus: "pending_unwired",
      revision: rec.revision, auditChain: false };
  }
  subscribe(actor, body = {}) {
    this.#actor(actor);
    this.#body(body, []);
    this.#writable();
    const key = `${actor.tenantId}\0${actor.actorId}`;
    const existing = this.subscriptions.get(key);
    if (existing && existing.status === "active")
      return { ...this.#subscriptionView(existing),
        alreadySubscribed: true };
    const rec = { tenantId: actor.tenantId, actorId: actor.actorId,
      status: "active", revision: (existing?.revision ?? 0) + 1 };
    this.subscriptions.set(key, rec);
    this.#audit(actor, "blog.subscribed", actor.actorId);
    return { ...this.#subscriptionView(rec), alreadySubscribed: false };
  }
  unsubscribe(actor, body = {}) {
    this.#actor(actor);
    this.#body(body, []);
    const key = `${actor.tenantId}\0${actor.actorId}`;
    const rec = this.subscriptions.get(key);
    if (!rec || rec.status === "unsubscribed")
      return { status: "unsubscribed",
        deliveryStatus: "pending_unwired", revision: rec?.revision ?? 0,
        alreadyUnsubscribed: true, auditChain: false };
    rec.status = "unsubscribed"; rec.revision++;
    this.#audit(actor, "blog.unsubscribed", actor.actorId);
    return { ...this.#subscriptionView(rec),
      alreadyUnsubscribed: false };
  }
  getSubscription(actor) {
    this.#actor(actor);
    const rec = this.subscriptions.get(
      `${actor.tenantId}\0${actor.actorId}`);
    if (!rec) return { status: "none",
      deliveryStatus: "pending_unwired", revision: 0,
      auditChain: false };
    return this.#subscriptionView(rec);
  }

  async screenData(actor, slug = null) {
    this.#actor(actor);
    const list = await this.listPosts(actor);
    const post = slug ? await this.getPost(actor, slug)
      : (list.posts[0] ?? null);
    let comments = [];
    if (post) {
      const rec = this.#post(actor, post.slug);
      comments = [...rec.comments.values()]
        .filter((c) => this.#isManager(actor)
          || c.commenterId === actor.actorId
          || (c.status === "approved" && rec.status === "published"))
        .sort((a, b) => a.seq - b.seq)
        .map((c) => this.#commentView(actor, rec, c));
    }
    return { role: actor.role, actorId: actor.actorId,
      posts: list.posts, post, comments,
      subscription: this.getSubscription(actor),
      writesFrozen: this.#frozen(),
      publishPortBound: this.publishPortBound(),
      moderationPortBound: this.moderationPortBound(),
      entitlementPortBound: this.entitlementPortBound(),
      auditChain: false };
  }
  auditTrail(actor) {
    this.#role(actor, "tenant_admin");
    return { entries: structuredClone(this.audit)
      .filter((e) => e.tenantId === actor.tenantId),
    total: this.audit.filter((e) => e.tenantId === actor.tenantId)
      .length,
    auditDropped: this.auditDropped, auditChain: false };
  }
  stats(actor) {
    this.#role(actor, "tenant_admin");
    const own = [...this.posts.values()]
      .filter((p) => p.tenantId === actor.tenantId);
    const byStatus = {};
    for (const s of POST_STATES) byStatus[s] = 0;
    for (const p of own) byStatus[p.status]++;
    const comments = own.flatMap((p) => [...p.comments.values()]);
    const commentByStatus = {};
    for (const s of COMMENT_STATES) commentByStatus[s] = 0;
    for (const c of comments) commentByStatus[c.status]++;
    return { posts: own.length, byStatus,
      comments: comments.length, commentByStatus,
      authors: [...this.authors.values()].filter((a) =>
        a.tenantId === actor.tenantId && a.status === "active").length,
      subscriptions: [...this.subscriptions.values()].filter((s) =>
        s.tenantId === actor.tenantId && s.status === "active").length,
      publishPending: byStatus.publish_pending,
      published: byStatus.published,
      moderationPending: commentByStatus.moderation_pending,
      publishPortBound: this.publishPortBound(),
      moderationPortBound: this.moderationPortBound(),
      entitlementPortBound: this.entitlementPortBound(),
      writesFrozen: this.#frozen(), auditChain: false,
      customers: 0, revenue: 0, pilot: 0 };
  }
}
