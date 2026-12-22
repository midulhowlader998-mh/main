// ধাপ ৯০৬–৯১০ গ্যালারি মূল প্রবাহ। স্মৃতিভিত্তিক রেফারেন্স সেবা:
// উৎপাদনে Map-এর জায়গায় টেবিল বসবে, অবস্থা-যন্ত্র ও অনুমতির
// নিয়মই চুক্তি। অ্যালবাম খসড়া থেকে প্রকাশ্য/সীমিত হয় মালিকের
// সাজানো ক্রমেই; সামাজিক ফিড, অনুসরণ-সাজানো, ভাইরাল র‍্যাংকিং,
// মন্তব্য ও প্রতিক্রিয়া-সংখ্যা পরিধির বাইরে — সেই ক্ষেত্রই নেই।
// সৎ সীমা: ছবির বাইট এখানে আসে না। storagePort (সংরক্ষণ),
// scanPort (ভাইরাস/ধরন যাচাই + মেটাডেটা/অবস্থান মোছা) ও
// variantPort (ছোট/মাঝারি সংস্করণ) — কোনোটি অসংযুক্ত, অস্বীকার,
// ব্যর্থ বা অমিল হলে ছবি pending থাকে, দর্শক দেখে না, ভুয়া ছবি
// বা সরাসরি ফাইল-লিংক বানানো হয় না। সংস্করণ ব্যর্থ হলে মূল
// ছবি দেখা যায় (variant pending ঘোষিত)। অন্যের ছবি কৃতিত্ব/
// অধিকার ঘোষণা ছাড়া নয়; শিশুর ছবি শুধু কড়া শ্রেণিতে।
// অন্য ভাড়াটের অ্যালবাম/ছবি কখনো দেখা যায় না (NOT_FOUND)।
import { createHash } from "node:crypto";
import { fail } from "./errors.js";

// ভূমিকা শুধু ভাড়াটে-সদস্যপদ থেকে। কর্মী ভূমিকা (staff/
// super_admin/qa/verifier ইত্যাদি) staffGrant থাকলেও denied।
// খণ্ডের মালিক = অ্যালবামের মালিক (যেকোনো সদস্য হতে পারে),
// মডারেটর = editor/tenant_admin, অনুমতিপ্রাপ্ত দর্শক = grant,
// অতিথি দর্শক = grant-হীন সদস্য (শুধু প্রকাশ্য); অননুমোদিত
// (লগইন-ছাড়া) প্রকাশ্য পৃষ্ঠা যৌথ সার্ভারের কাজ, এখানে দাবি নয়।
export const GALLERY_ROLES = Object.freeze([
  "tenant_admin", "editor", "member",
]);
export const AUDIENCE_CLASSES = Object.freeze([
  "general", "teen", "child_directed",
]);
export const VISIBILITIES = Object.freeze([
  "draft", "restricted", "public",
]);
export const ITEM_STATES = Object.freeze([
  "pending_storage", "pending_scan", "quarantined",
  "ready", "withdrawn",
]);
export const RIGHTS_BASES = Object.freeze([
  "own_work", "licensed", "public_domain",
]);
export const VARIANT_KINDS = Object.freeze(["thumbnail", "medium"]);
export const IMAGE_MIME_TYPES = Object.freeze([
  "image/jpeg", "image/png", "image/webp", "image/avif",
]);

const FORBIDDEN_BODY = ["tenantId", "tenant_id", "actorId", "actor_id",
  "role", "staffGrant", "isAdmin", "superAdmin", "status", "state",
  "ownerId", "createdBy", "reviewedBy", "grantedBy", "albumId",
  "itemId", "fileId", "coverFileId", "storageRef", "scanRef",
  "variantRef", "mediaRef", "mediaUrl", "publicUrl", "signedUrl",
  "fileUrl", "hash", "auditChain", "writesEnabled", "killSwitch",
  "storagePortBound", "scanPortBound", "variantPortBound",
  "revision", "seq", "sortOrder", "publicVisible",
  // ভুয়া জনপ্রিয়তা, ফিড ও অন্যের ছবি টানার পথই নেই।
  "views", "viewCount", "likes", "likeCount", "reactions",
  "reactionCount", "comments", "commentCount", "followers",
  "following", "popularity", "score", "ranking", "feedPosition",
  "importedFrom", "copiedFrom", "sourceUrl", "originalAuthor",
  // মেটাডেটা/অবস্থান তথ্য কখনো গ্রহণ বা প্রকাশ নয়।
  "exif", "gps", "latitude", "longitude", "location", "takenAt",
  "publishedAt", "createdAt", "updatedAt"];
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const SLUG_RE = /^[a-z][a-z0-9-]{2,127}$/;
const DIGEST_RE = /^[a-f0-9]{64}$/;
const FILENAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const MARKUP_RE = /<[^>]*>|javascript:|on\w+\s*=|https?:\/\/|www\./i;
const SECRET_RE = /(password\s*[:=]|passwd\s*[:=]|api[_-]?key\s*[:=]|bearer\s+[A-Za-z0-9]|private[_-]?key|-----BEGIN|token\s*[:=])/i;
const CONTACT_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}|(?:\+?\d[\s-]?){10,}/;
const VIS_RANK = { draft: 0, restricted: 1, public: 2 };
const isText = (v, min, max) =>
  typeof v === "string" && v.trim().length >= min && v.length <= max
  && !/[\u0000-\u001f]/.test(v);
const digest = (v) => createHash("sha256")
  .update(JSON.stringify(v)).digest("hex");

export class GalleryService {
  // storagePort: async ({tenantId, albumSlug, itemId, mimeType,
  // byteSize, contentDigest}) => {stored:true, storageRef, itemId,
  // contentDigest} — বাইট সংরক্ষণ ও আসল হ্যাশ মেলানোর একমাত্র পথ।
  // scanPort: async ({tenantId, albumSlug, itemId, storageRef,
  // contentDigest}) => {clean:true, metadataStripped:true, scanRef,
  // itemId, contentDigest} — ভাইরাস/ধরন যাচাই ও EXIF/অবস্থান
  // মোছার একমাত্র পথ; clean:false হলে ছবি quarantined।
  // variantPort: async ({...storageRef}) => {itemId, variants:
  // [{kind, variantRef, width, height}]} — ছোট/মাঝারি সংস্করণ।
  constructor({ writesEnabled = true, killSwitch = null,
    storagePort = null, scanPort = null, variantPort = null,
    portTimeoutMs = 5000, maxAlbumsPerTenant = 1000,
    maxItemsPerAlbum = 500, maxGrantsPerAlbum = 500,
    maxByteSize = 25000000, maxAuditRows = 5000 } = {}) {
    this.writesEnabled = writesEnabled;
    this.killSwitch = killSwitch;
    this.storagePort = storagePort;
    this.scanPort = scanPort;
    this.variantPort = variantPort;
    this.portTimeoutMs = portTimeoutMs;
    this.maxAlbumsPerTenant = maxAlbumsPerTenant;
    this.maxItemsPerAlbum = maxItemsPerAlbum;
    this.maxGrantsPerAlbum = maxGrantsPerAlbum;
    this.maxByteSize = maxByteSize;
    this.maxAuditRows = maxAuditRows;
    this.albums = new Map(); // `${tenantId}\0${slug}` -> record
    this.audit = []; this.auditDropped = 0; this.seq = 0;
    this.itemSeq = 0;
  }
  #actor(actor) {
    if (!actor || !ID_RE.test(actor.tenantId ?? "")
      || !ID_RE.test(actor.actorId ?? "")
      || !GALLERY_ROLES.includes(actor.role)) fail("FORBIDDEN", 403);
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
      try { return this.killSwitch.isEnabled("gallery") === false; }
      catch { return true; }
    }
    return false;
  }
  #writable() { if (this.#frozen()) fail("MODULE_DISABLED", 503); }
  isFrozen() { return this.#frozen(); }
  storagePortBound() { return typeof this.storagePort === "function"; }
  scanPortBound() { return typeof this.scanPort === "function"; }
  variantPortBound() { return typeof this.variantPort === "function"; }
  #audit(actor, action, targetId, outcome = "ok") {
    // অডিটে শুধু কাজ ও লক্ষ্য-চাবি; বিবরণ/কৃতিত্বের মান নয়।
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
  #isModerator(actor) {
    return actor.role === "tenant_admin" || actor.role === "editor";
  }
  #album(actor, slug) {
    const rec = typeof slug === "string"
      ? this.albums.get(`${actor.tenantId}\0${slug}`) : undefined;
    if (!rec) fail("NOT_FOUND", 404);
    return rec;
  }
  #privileged(actor, rec) {
    return this.#isModerator(actor) || rec.ownerId === actor.actorId;
  }
  #canView(actor, rec) {
    if (this.#privileged(actor, rec)) return true;
    if (rec.status !== "active") return false;
    if (rec.visibility === "public") return true;
    if (rec.visibility === "restricted") {
      const grant = rec.grants.get(actor.actorId);
      return grant?.status === "active";
    }
    return false;
  }
  #visibleAlbum(actor, slug) {
    const rec = this.#album(actor, slug);
    if (!this.#canView(actor, rec)) fail("NOT_FOUND", 404);
    return rec;
  }
  #ownAlbum(actor, slug) {
    const rec = this.#album(actor, slug);
    if (rec.ownerId !== actor.actorId) fail("NOT_FOUND", 404);
    return rec;
  }
  #item(rec, itemId) {
    const item = typeof itemId === "string"
      ? rec.items.get(itemId) : undefined;
    if (!item) fail("NOT_FOUND", 404);
    return item;
  }
  #readyItems(rec) {
    return [...rec.items.values()]
      .filter((i) => i.status === "ready")
      .sort((a, b) => a.sortOrder - b.sortOrder);
  }
  // শিশু সুরক্ষা শ্রেণির বাঁধা শর্ত, সংজ্ঞাতেই।
  #albumDefinition(body, existing = null) {
    const audienceClass = body.audienceClass
      ?? existing?.audienceClass ?? "general";
    const intendedVisibility = body.intendedVisibility
      ?? existing?.intendedVisibility ?? "restricted";
    if (!AUDIENCE_CLASSES.includes(audienceClass)
      || !["restricted", "public"].includes(intendedVisibility))
      fail("VALIDATION");
    if (audienceClass === "child_directed"
      && intendedVisibility === "public") fail("CHILD_SAFETY", 422);
    let safeguardingNoteBn = existing?.safeguardingNoteBn ?? null;
    let safeguardingNoteEn = existing?.safeguardingNoteEn ?? null;
    if (body.safeguardingNoteBn !== undefined
      || body.safeguardingNoteEn !== undefined) {
      safeguardingNoteBn = this.#plain(body.safeguardingNoteBn, 10, 1000);
      safeguardingNoteEn = this.#plain(body.safeguardingNoteEn, 10, 1000);
    }
    if (audienceClass !== "general"
      && (!safeguardingNoteBn || !safeguardingNoteEn))
      fail("CHILD_SAFETY", 422);
    return { audienceClass, intendedVisibility,
      safeguardingNoteBn, safeguardingNoteEn };
  }
  #albumText(body, existing = null) {
    const titleBn = body.titleBn !== undefined
      ? this.#plain(body.titleBn, 3, 200, { contact: true })
      : existing?.titleBn;
    const titleEn = body.titleEn !== undefined
      ? this.#plain(body.titleEn, 3, 200, { contact: true })
      : existing?.titleEn;
    if (!titleBn || !titleEn) fail("VALIDATION");
    const descriptionBn = body.descriptionBn !== undefined
      ? (body.descriptionBn === null ? null
        : this.#plain(body.descriptionBn, 3, 2000, { contact: true }))
      : (existing?.descriptionBn ?? null);
    const descriptionEn = body.descriptionEn !== undefined
      ? (body.descriptionEn === null ? null
        : this.#plain(body.descriptionEn, 3, 2000, { contact: true }))
      : (existing?.descriptionEn ?? null);
    return { titleBn, titleEn, descriptionBn, descriptionEn };
  }
  #itemView(actor, rec, item) {
    const privileged = this.#privileged(actor, rec);
    const ready = item.status === "ready";
    return {
      itemId: item.itemId, albumSlug: rec.slug, seq: item.seq,
      status: item.status,
      processingStatus: item.processingStatus,
      sortOrder: item.sortOrder,
      fileName: item.fileName, mimeType: item.mimeType,
      byteSize: item.byteSize, width: item.width,
      height: item.height,
      captionBn: item.captionBn, captionEn: item.captionEn,
      altTextBn: item.altTextBn, altTextEn: item.altTextEn,
      // কৃতিত্ব ও লাইসেন্স সবসময় ছবির সঙ্গেই দেখা যায়।
      creditText: item.creditText, licenseNote: item.licenseNote,
      rightsBasis: item.rightsBasis,
      depictsChild: privileged ? item.depictsChild : null,
      // সরাসরি ফাইল-লিংক নেই; mediaRef শুধু ready ছবিতে,
      // অনুমতিপ্রাপ্ত দর্শকের উত্তরে। pending/quarantined/
      // withdrawn ছবির কোনো সূত্রই বাইরে যায় না।
      mediaRef: ready ? item.storageRef : null,
      mediaStatus: ready ? "ready" : "pending_unavailable",
      variants: ready
        ? item.variants.map((v) => ({ ...v })) : [],
      variantStatus: item.variantStatus,
      contentDigest: privileged ? item.contentDigest : null,
      revision: item.revision, auditChain: false,
    };
  }
  #albumView(actor, rec, { withItems = true } = {}) {
    const privileged = this.#privileged(actor, rec);
    const items = [...rec.items.values()]
      .filter((i) => privileged || i.status === "ready")
      .sort((a, b) => a.sortOrder - b.sortOrder);
    const byStatus = {};
    for (const s of ITEM_STATES) byStatus[s] = 0;
    for (const i of rec.items.values()) byStatus[i.status]++;
    return {
      slug: rec.slug, seq: rec.seq, status: rec.status,
      visibility: rec.visibility,
      intendedVisibility: rec.intendedVisibility,
      pendingVisibility: privileged ? rec.pendingVisibility : null,
      reviewState: rec.reviewState,
      audienceClass: rec.audienceClass,
      titleBn: rec.titleBn, titleEn: rec.titleEn,
      descriptionBn: rec.descriptionBn,
      descriptionEn: rec.descriptionEn,
      safeguardingNoteBn: rec.safeguardingNoteBn,
      safeguardingNoteEn: rec.safeguardingNoteEn,
      ownerId: privileged ? rec.ownerId : null,
      coverItemId: rec.coverItemId,
      publicVisible: rec.status === "active"
        && rec.visibility === "public",
      readyItemCount: byStatus.ready,
      itemCounts: privileged ? byStatus : null,
      activeGrantCount: privileged
        ? [...rec.grants.values()]
          .filter((g) => g.status === "active").length : null,
      items: withItems
        ? items.map((i) => this.#itemView(actor, rec, i)) : [],
      storagePortBound: this.storagePortBound(),
      scanPortBound: this.scanPortBound(),
      variantPortBound: this.variantPortBound(),
      revision: rec.revision, auditChain: false,
    };
  }

  // ---- অ্যালবাম: খসড়া, প্রকাশ, পর্যালোচনা, প্রত্যাহার ----
  createAlbum(actor, body = {}) {
    this.#actor(actor);
    this.#body(body, ["slug", "titleBn", "titleEn", "descriptionBn",
      "descriptionEn", "audienceClass", "intendedVisibility",
      "safeguardingNoteBn", "safeguardingNoteEn"]);
    this.#writable();
    if (!SLUG_RE.test(body.slug ?? "")) fail("VALIDATION");
    const text = this.#albumText(body);
    const def = this.#albumDefinition(body);
    const key = `${actor.tenantId}\0${body.slug}`;
    const existing = this.albums.get(key);
    if (existing) {
      const same = existing.ownerId === actor.actorId
        && digest({ ...text, ...def }) === digest({
          titleBn: existing.titleBn, titleEn: existing.titleEn,
          descriptionBn: existing.descriptionBn,
          descriptionEn: existing.descriptionEn,
          audienceClass: existing.audienceClass,
          intendedVisibility: existing.intendedVisibility,
          safeguardingNoteBn: existing.safeguardingNoteBn,
          safeguardingNoteEn: existing.safeguardingNoteEn });
      if (!same) fail("SLUG_EXISTS", 409);
      return { ...this.#albumView(actor, existing),
        alreadyExists: true };
    }
    const own = [...this.albums.values()]
      .filter((a) => a.tenantId === actor.tenantId).length;
    if (own >= this.maxAlbumsPerTenant) fail("LIMIT_REACHED", 409);
    const rec = { tenantId: actor.tenantId, slug: body.slug,
      seq: ++this.seq, ownerId: actor.actorId, ...text, ...def,
      status: "active", visibility: "draft",
      pendingVisibility: null, reviewState: "not_required",
      coverItemId: null, revision: 1,
      items: new Map(), grants: new Map() };
    this.albums.set(key, rec);
    this.#audit(actor, "gallery.album_created", rec.slug);
    return { ...this.#albumView(actor, rec), alreadyExists: false };
  }
  listAlbums(actor) {
    this.#actor(actor);
    const visible = [...this.albums.values()]
      .filter((a) => a.tenantId === actor.tenantId
        && this.#canView(actor, a))
      .sort((a, b) => b.seq - a.seq);
    return { albums: visible.map((a) =>
      this.#albumView(actor, a, { withItems: false })),
    total: visible.length,
    storagePortBound: this.storagePortBound(),
    scanPortBound: this.scanPortBound(),
    variantPortBound: this.variantPortBound(),
    auditChain: false };
  }
  getAlbum(actor, slug) {
    this.#actor(actor);
    return this.#albumView(actor, this.#visibleAlbum(actor, slug));
  }
  // খণ্ডের GET /api/public/gallery/{slug}: শুধু প্রকাশ্য অ্যালবাম,
  // শুধু ready ছবি, মালিকের ক্রমে। সীমিত/খসড়া অস্তিত্বহীন।
  publicAlbum(actor, slug) {
    this.#actor(actor);
    const rec = this.#album(actor, slug);
    if (rec.status !== "active" || rec.visibility !== "public"
      || rec.audienceClass === "child_directed")
      fail("NOT_FOUND", 404);
    return this.#albumView(actor, rec);
  }
  updateAlbum(actor, slug, body = {}) {
    this.#actor(actor);
    this.#body(body, ["titleBn", "titleEn", "descriptionBn",
      "descriptionEn", "intendedVisibility", "audienceClass",
      "safeguardingNoteBn", "safeguardingNoteEn", "coverItemId",
      "expectedRevision"]);
    this.#writable();
    const rec = this.#ownAlbum(actor, slug);
    if (rec.status !== "active") fail("INVALID_STATE", 409);
    if (body.expectedRevision !== undefined
      && body.expectedRevision !== rec.revision)
      fail("REVISION_CONFLICT", 409);
    // দর্শক-শ্রেণি বদলে শিশু সুরক্ষা এড়ানো যায় না।
    if (body.audienceClass !== undefined
      && body.audienceClass !== rec.audienceClass)
      fail("CHILD_SAFETY", 422);
    const text = this.#albumText(body, rec);
    const def = this.#albumDefinition(body, rec);
    let coverItemId = rec.coverItemId;
    if (body.coverItemId !== undefined) {
      if (body.coverItemId === null) coverItemId = null;
      else {
        const cover = this.#item(rec, body.coverItemId);
        if (cover.status !== "ready") fail("INVALID_STATE", 409);
        if (cover.depictsChild && rec.visibility === "public")
          fail("CHILD_SAFETY", 422);
        coverItemId = cover.itemId;
      }
    }
    Object.assign(rec, text, def, { coverItemId });
    rec.revision++;
    if (rec.visibility !== "draft") {
      // প্রকাশিত অ্যালবাম বদলালে আবার খসড়া: পুরোনো প্রকাশ/
      // পর্যালোচনা নতুন রূপের প্রমাণ নয়।
      rec.visibility = "draft"; rec.pendingVisibility = null;
      rec.reviewState = "not_required";
    }
    this.#audit(actor, "gallery.album_updated", rec.slug);
    return this.#albumView(actor, rec);
  }
  #assertPublishable(rec, target) {
    if (!["restricted", "public"].includes(target))
      fail("VALIDATION");
    if (rec.audienceClass === "child_directed"
      && target === "public") fail("CHILD_SAFETY", 422);
    const active = [...rec.items.values()]
      .filter((i) => i.status !== "withdrawn");
    if (active.some((i) => i.status === "quarantined"))
      fail("INVALID_STATE", 409);
    if (target === "public"
      && active.some((i) => i.depictsChild))
      fail("CHILD_SAFETY", 422);
    if (this.#readyItems(rec).length === 0)
      fail("EMPTY_ALBUM", 422);
  }
  // প্রকাশ মালিকের কাজ; কিশোর/শিশু শ্রেণিতে মডারেটরের
  // পর্যালোচনা ছাড়া দৃশ্যমানতা বদলায় না (in_review অবস্থা:
  // visibility আগেরটাই থাকে, pendingVisibility-তে লক্ষ্য)।
  publishAlbum(actor, slug, body = {}) {
    this.#actor(actor);
    this.#body(body, ["visibility", "expectedRevision"]);
    this.#writable();
    const rec = this.#album(actor, slug);
    if (rec.ownerId !== actor.actorId
      && actor.role !== "tenant_admin") fail("NOT_FOUND", 404);
    if (rec.status !== "active") fail("INVALID_STATE", 409);
    if (body.expectedRevision !== undefined
      && body.expectedRevision !== rec.revision)
      fail("REVISION_CONFLICT", 409);
    const target = body.visibility ?? rec.intendedVisibility;
    this.#assertPublishable(rec, target);
    if (rec.visibility === target
      && rec.reviewState !== "pending")
      return { ...this.#albumView(actor, rec),
        alreadyPublished: true };
    rec.intendedVisibility = target;
    rec.revision++;
    if (rec.audienceClass === "general"
      || VIS_RANK[target] < VIS_RANK[rec.visibility]) {
      rec.visibility = target; rec.pendingVisibility = null;
      rec.reviewState = rec.audienceClass === "general"
        ? "not_required" : "approved";
      this.#audit(actor, "gallery.album_published", rec.slug);
    } else {
      rec.pendingVisibility = target;
      rec.reviewState = "pending";
      this.#audit(actor, "gallery.album_review_requested", rec.slug,
        "pending");
    }
    return { ...this.#albumView(actor, rec),
      alreadyPublished: false };
  }
  approveAlbum(actor, slug, body = {}) {
    this.#role(actor, "tenant_admin", "editor");
    this.#body(body, ["expectedRevision"]);
    this.#writable();
    const rec = this.#album(actor, slug);
    if (rec.ownerId === actor.actorId) fail("SELF_REVIEW", 403);
    if (rec.status !== "active"
      || rec.reviewState !== "pending" || !rec.pendingVisibility)
      fail("INVALID_STATE", 409);
    if (body.expectedRevision !== undefined
      && body.expectedRevision !== rec.revision)
      fail("REVISION_CONFLICT", 409);
    this.#assertPublishable(rec, rec.pendingVisibility);
    rec.visibility = rec.pendingVisibility;
    rec.pendingVisibility = null; rec.reviewState = "approved";
    rec.revision++;
    this.#audit(actor, "gallery.album_approved", rec.slug);
    return this.#albumView(actor, rec);
  }
  // পরিবর্তন চাওয়া নিরাপত্তার পথ: বন্ধ অবস্থাতেও চলে।
  requestChanges(actor, slug, body = {}) {
    this.#role(actor, "tenant_admin", "editor");
    this.#body(body, ["reason"]);
    if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED");
    const rec = this.#album(actor, slug);
    if (rec.ownerId === actor.actorId) fail("SELF_REVIEW", 403);
    if (rec.reviewState !== "pending") fail("INVALID_STATE", 409);
    rec.pendingVisibility = null;
    rec.reviewState = "changes_requested"; rec.revision++;
    this.#audit(actor, "gallery.album_changes_requested", rec.slug);
    return this.#albumView(actor, rec);
  }
  // প্রত্যাহার বন্ধ অবস্থাতেও চলে; মোছার পদ্ধতিই নেই — ছবি ও
  // grant-এর ইতিহাস অনাথ হয় না, পুরোনো লিংক NOT_FOUND দেয়।
  withdrawAlbum(actor, slug, body = {}) {
    this.#actor(actor);
    this.#body(body, ["reason"]);
    if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED");
    const rec = this.#album(actor, slug);
    if (!this.#privileged(actor, rec)) fail("NOT_FOUND", 404);
    if (rec.status === "withdrawn")
      return { ...this.#albumView(actor, rec),
        alreadyWithdrawn: true };
    rec.status = "withdrawn"; rec.visibility = "draft";
    rec.pendingVisibility = null; rec.reviewState = "not_required";
    rec.revision++;
    this.#audit(actor, "gallery.album_withdrawn", rec.slug);
    return { ...this.#albumView(actor, rec),
      alreadyWithdrawn: false };
  }
  // কড়া করা বন্ধ অবস্থাতেও চলে; শিথিলের পথ এখানে নেই।
  tightenAlbum(actor, slug, body = {}) {
    this.#actor(actor);
    this.#body(body, ["visibility"]);
    const rec = this.#album(actor, slug);
    if (!this.#privileged(actor, rec)) fail("NOT_FOUND", 404);
    if (rec.status !== "active") fail("INVALID_STATE", 409);
    if (!VISIBILITIES.includes(body.visibility)) fail("VALIDATION");
    if (VIS_RANK[body.visibility] > VIS_RANK[rec.visibility])
      fail("LOOSENING_FORBIDDEN", 422);
    if (body.visibility === rec.visibility) {
      // একই দৃশ্যমানতায় কড়া করলেও pending শিথিল-অনুরোধ বাতিল:
      // পরে অনুমোদনে যেন শিথিল না হয়।
      if (rec.pendingVisibility
        && VIS_RANK[body.visibility]
          < VIS_RANK[rec.pendingVisibility]) {
        rec.pendingVisibility = null;
        rec.reviewState = "changes_requested"; rec.revision++;
        this.#audit(actor, "gallery.album_tightened", rec.slug);
        return { ...this.#albumView(actor, rec),
          alreadyTight: false };
      }
      return { ...this.#albumView(actor, rec), alreadyTight: true };
    }
    rec.visibility = body.visibility;
    rec.pendingVisibility = null;
    if (rec.reviewState === "pending")
      rec.reviewState = "changes_requested";
    rec.revision++;
    this.#audit(actor, "gallery.album_tightened", rec.slug);
    return { ...this.#albumView(actor, rec), alreadyTight: false };
  }

  // ---- ছবি: আপলোড-নথি, পোর্ট-শৃঙ্খল, বিবরণ, ক্রম ----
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
      return { ok: false, reason: "port_failed" };
    } finally { clearTimeout(timer); }
  }
  // storage → scan → variant শৃঙ্খল। যেকোনো ধাপ অসংযুক্ত/
  // অস্বীকার/ব্যর্থ/অমিল হলে ছবি pending থাকে; scan স্পষ্টভাবে
  // অপরিষ্কার বললে quarantined। variant ব্যর্থ হলেও ready ছবি
  // মূল রূপে দেখা যায়, variant pending ঘোষিত থাকে।
  async #processItem(actor, rec, item) {
    const base = { tenantId: rec.tenantId, albumSlug: rec.slug,
      itemId: item.itemId, contentDigest: item.contentDigest };
    const echoOk = (r) => r && (r.itemId === undefined
      || r.itemId === item.itemId)
      && r.contentDigest === item.contentDigest;
    if (item.status === "pending_storage") {
      if (!this.storagePortBound()) {
        item.processingStatus = "pending_port_unbound";
        return;
      }
      const verdict = await this.#callPort(this.storagePort,
        { ...base, mimeType: item.mimeType,
          byteSize: item.byteSize },
        (r) => {
          if (!r || r.stored !== true)
            return { ok: false, reason: "port_declined" };
          if (!echoOk(r) || typeof r.storageRef !== "string"
            || r.storageRef.trim().length < 3)
            return { ok: false, reason: "port_mismatch" };
          return { ok: true, ref: r.storageRef.slice(0, 255) };
        });
      if (!verdict.ok) {
        item.processingStatus = `pending_${verdict.reason}`;
        return;
      }
      item.storageRef = verdict.ref;
      item.status = "pending_scan";
      item.processingStatus = "pending_scan";
    }
    if (item.status === "pending_scan") {
      if (!this.scanPortBound()) {
        item.processingStatus = "pending_port_unbound";
        return;
      }
      const verdict = await this.#callPort(this.scanPort,
        { ...base, storageRef: item.storageRef },
        (r) => {
          if (r && r.clean === false)
            return { ok: false, reason: "scan_rejected" };
          if (!r || r.clean !== true)
            return { ok: false, reason: "port_declined" };
          if (r.metadataStripped !== true)
            return { ok: false, reason: "metadata_not_stripped" };
          if (!echoOk(r) || typeof r.scanRef !== "string"
            || r.scanRef.trim().length < 3)
            return { ok: false, reason: "port_mismatch" };
          return { ok: true, ref: r.scanRef.slice(0, 255) };
        });
      if (!verdict.ok) {
        if (verdict.reason === "scan_rejected") {
          item.status = "quarantined";
          item.processingStatus = "scan_rejected";
          item.storageRef = null; item.scanRef = null;
          item.variants = []; item.variantStatus = "not_started";
          this.#audit(actor, "gallery.item_quarantined",
            `${rec.slug}/${item.itemId}`, "rejected");
        } else {
          item.processingStatus = `pending_${verdict.reason}`;
        }
        return;
      }
      item.scanRef = verdict.ref;
      item.status = "ready";
      item.processingStatus = "ready";
      this.#audit(actor, "gallery.item_ready",
        `${rec.slug}/${item.itemId}`);
    }
    if (item.status === "ready"
      && item.variantStatus !== "ready") {
      if (!this.variantPortBound()) {
        item.variantStatus = "pending_port_unbound";
        return;
      }
      const verdict = await this.#callPort(this.variantPort,
        { ...base, storageRef: item.storageRef },
        (r) => {
          if (!r || !Array.isArray(r.variants))
            return { ok: false, reason: "port_declined" };
          if (r.itemId !== undefined && r.itemId !== item.itemId)
            return { ok: false, reason: "port_mismatch" };
          const kinds = r.variants.map((v) => v?.kind);
          if (new Set(kinds).size !== kinds.length
            || !VARIANT_KINDS.every((k) => kinds.includes(k))
            || r.variants.some((v) =>
              typeof v.variantRef !== "string"
              || v.variantRef.trim().length < 3
              || !Number.isInteger(v.width) || v.width < 1
              || !Number.isInteger(v.height) || v.height < 1))
            return { ok: false, reason: "port_mismatch" };
          return { ok: true, variants: r.variants
            .filter((v) => VARIANT_KINDS.includes(v.kind))
            .map((v) => ({ kind: v.kind,
              variantRef: v.variantRef.slice(0, 255),
              width: v.width, height: v.height })) };
        });
      if (!verdict.ok) {
        item.variantStatus = `pending_${verdict.reason}`;
        return;
      }
      item.variants = verdict.variants;
      item.variantStatus = "ready";
    }
  }
  #itemText(body, existing = null) {
    const pick = (field, min, max, contact = false) => {
      if (body[field] === undefined) return existing?.[field];
      // কৃতিত্ব/লাইসেন্স খালি বা অতি ছোট হলে অধিকার-ত্রুটিই সৎ নাম।
      if ((field === "creditText" || field === "licenseNote")
        && !isText(body[field], min, max))
        fail("RIGHTS_REQUIRED", 422);
      return this.#plain(body[field], min, max, { contact });
    };
    const out = {
      captionBn: pick("captionBn", 3, 1000, true),
      captionEn: pick("captionEn", 3, 1000, true),
      altTextBn: pick("altTextBn", 3, 500, true),
      altTextEn: pick("altTextEn", 3, 500, true),
      creditText: pick("creditText", 2, 300, true),
      licenseNote: pick("licenseNote", 3, 1000, true),
    };
    if (Object.values(out).some((v) => !v))
      fail("RIGHTS_REQUIRED", 422);
    return out;
  }
  async addItem(actor, slug, body = {}) {
    this.#actor(actor);
    this.#body(body, ["fileName", "mimeType", "byteSize", "width",
      "height", "contentDigest", "captionBn", "captionEn",
      "altTextBn", "altTextEn", "creditText", "licenseNote",
      "rightsBasis", "rightsAttested", "depictsChild",
      "guardianConsent"]);
    this.#writable();
    const rec = this.#ownAlbum(actor, slug);
    if (rec.status !== "active") fail("INVALID_STATE", 409);
    if (typeof body.fileName !== "string"
      || !FILENAME_RE.test(body.fileName)) fail("VALIDATION");
    if (!IMAGE_MIME_TYPES.includes(body.mimeType))
      fail("FILE_TYPE_NOT_ALLOWED", 422);
    if (!Number.isInteger(body.byteSize) || body.byteSize < 1)
      fail("VALIDATION");
    if (body.byteSize > this.maxByteSize)
      fail("FILE_TOO_LARGE", 422);
    if (!Number.isInteger(body.width) || body.width < 1
      || body.width > 20000 || !Number.isInteger(body.height)
      || body.height < 1 || body.height > 20000)
      fail("VALIDATION");
    // ঘোষিত digest: storage পোর্টকে একই digest ফেরত দিয়ে
    // মেলাতে হয়; বাইটের আসল হ্যাশ পোর্টের দায়িত্ব (ঘোষিত)।
    if (!DIGEST_RE.test(body.contentDigest ?? ""))
      fail("VALIDATION");
    const text = this.#itemText(body);
    if (!RIGHTS_BASES.includes(body.rightsBasis)
      || body.rightsAttested !== true)
      fail("RIGHTS_REQUIRED", 422);
    if (typeof body.depictsChild !== "boolean")
      fail("CHILD_SAFETY", 422);
    if (body.depictsChild) {
      if (rec.audienceClass === "general"
        || body.guardianConsent !== true)
        fail("CHILD_SAFETY", 422);
    }
    // একই ছবি বারবার আপলোডে জায়গা ভরে না: একই মালিকের একই
    // digest হলে মূল রেকর্ডই ফেরে; অন্য মালিকের হলে অধিকার-সংঘর্ষ।
    for (const album of this.albums.values()) {
      if (album.tenantId !== actor.tenantId) continue;
      for (const other of album.items.values()) {
        if (other.contentDigest !== body.contentDigest) continue;
        if (other.ownerId !== actor.actorId)
          fail("RIGHTS_CONFLICT", 409);
        return { ...this.#itemView(actor, album, other),
          alreadyExists: true };
      }
    }
    const activeCount = [...rec.items.values()]
      .filter((i) => i.status !== "withdrawn").length;
    if (activeCount >= this.maxItemsPerAlbum)
      fail("LIMIT_REACHED", 409);
    const item = { itemId: `i-${++this.itemSeq}`,
      seq: ++this.seq, ownerId: actor.actorId,
      fileName: body.fileName, mimeType: body.mimeType,
      byteSize: body.byteSize, width: body.width,
      height: body.height, contentDigest: body.contentDigest,
      ...text, rightsBasis: body.rightsBasis,
      depictsChild: body.depictsChild,
      guardianConsent: body.depictsChild
        ? true : (body.guardianConsent === true),
      status: "pending_storage",
      processingStatus: "pending_storage",
      storageRef: null, scanRef: null, variants: [],
      variantStatus: "not_started",
      sortOrder: Math.max(0, ...[...rec.items.values()]
        .map((i) => i.sortOrder)) + 1, revision: 1 };
    rec.items.set(item.itemId, item);
    if (rec.visibility !== "draft"
      && rec.audienceClass !== "general") {
      // কিশোর/শিশু অ্যালবামে নতুন ছবি মানেই আবার পর্যালোচনা।
      rec.visibility = "draft"; rec.pendingVisibility = null;
      rec.reviewState = "not_required"; rec.revision++;
    }
    await this.#processItem(actor, rec, item);
    this.#audit(actor, "gallery.item_added",
      `${rec.slug}/${item.itemId}`,
      item.status === "ready" ? "ok" : "pending");
    return { ...this.#itemView(actor, rec, item),
      alreadyExists: false };
  }
  getItem(actor, slug, itemId) {
    this.#actor(actor);
    const rec = this.#visibleAlbum(actor, slug);
    const item = this.#item(rec, itemId);
    if (!this.#privileged(actor, rec) && item.status !== "ready")
      fail("NOT_FOUND", 404);
    return this.#itemView(actor, rec, item);
  }
  updateItem(actor, slug, itemId, body = {}) {
    this.#actor(actor);
    this.#body(body, ["captionBn", "captionEn", "altTextBn",
      "altTextEn", "creditText", "licenseNote", "expectedRevision"]);
    this.#writable();
    const rec = this.#ownAlbum(actor, slug);
    const item = this.#item(rec, itemId);
    if (item.status === "withdrawn" || item.status === "quarantined")
      fail("INVALID_STATE", 409);
    if (body.expectedRevision !== undefined
      && body.expectedRevision !== item.revision)
      fail("REVISION_CONFLICT", 409);
    Object.assign(item, this.#itemText(body, item));
    item.revision++;
    if (rec.visibility !== "draft") {
      rec.visibility = "draft"; rec.pendingVisibility = null;
      rec.reviewState = "not_required"; rec.revision++;
    }
    this.#audit(actor, "gallery.item_updated",
      `${rec.slug}/${item.itemId}`);
    return this.#itemView(actor, rec, item);
  }
  // খণ্ডের DELETE এখানে প্রত্যাহার: ইতিহাস থাকে, পুরোনো লিংক
  // দর্শকের কাছে NOT_FOUND, সূত্র আর বাইরে যায় না। বন্ধ
  // অবস্থাতেও চলে।
  withdrawItem(actor, slug, itemId, body = {}) {
    this.#actor(actor);
    this.#body(body, ["reason"]);
    if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED");
    const rec = this.#album(actor, slug);
    if (!this.#privileged(actor, rec)) fail("NOT_FOUND", 404);
    const item = this.#item(rec, itemId);
    if (item.status === "withdrawn")
      return { ...this.#itemView(actor, rec, item),
        alreadyWithdrawn: true };
    item.status = "withdrawn";
    item.processingStatus = "withdrawn";
    item.revision++;
    if (rec.coverItemId === item.itemId) rec.coverItemId = null;
    if (rec.visibility !== "draft"
      && this.#readyItems(rec).length === 0) {
      rec.visibility = "draft"; rec.pendingVisibility = null;
      rec.reviewState = "not_required";
    }
    rec.revision++;
    this.#audit(actor, "gallery.item_withdrawn",
      `${rec.slug}/${item.itemId}`);
    return { ...this.#itemView(actor, rec, item),
      alreadyWithdrawn: false };
  }
  async retryItem(actor, slug, itemId, body = {}) {
    this.#actor(actor);
    this.#body(body, []);
    this.#writable();
    const rec = this.#album(actor, slug);
    if (!this.#privileged(actor, rec)) fail("NOT_FOUND", 404);
    const item = this.#item(rec, itemId);
    const retryable = item.status === "pending_storage"
      || item.status === "pending_scan"
      || (item.status === "ready" && item.variantStatus !== "ready");
    if (!retryable) fail("INVALID_STATE", 409);
    await this.#processItem(actor, rec, item);
    item.revision++;
    this.#audit(actor, "gallery.item_retried",
      `${rec.slug}/${item.itemId}`,
      item.status === "ready" ? "ok" : "pending");
    return this.#itemView(actor, rec, item);
  }
  reorderItems(actor, slug, body = {}) {
    this.#actor(actor);
    this.#body(body, ["orderedItemIds", "expectedRevision"]);
    this.#writable();
    const rec = this.#ownAlbum(actor, slug);
    if (rec.status !== "active") fail("INVALID_STATE", 409);
    if (body.expectedRevision !== undefined
      && body.expectedRevision !== rec.revision)
      fail("REVISION_CONFLICT", 409);
    const active = [...rec.items.values()]
      .filter((i) => i.status !== "withdrawn");
    const ids = body.orderedItemIds;
    if (!Array.isArray(ids) || ids.length !== active.length
      || new Set(ids).size !== ids.length
      || ids.some((id) => !rec.items.has(id)
        || rec.items.get(id).status === "withdrawn"))
      fail("VALIDATION");
    ids.forEach((id, index) => {
      rec.items.get(id).sortOrder = index + 1;
    });
    rec.revision++;
    this.#audit(actor, "gallery.items_reordered", rec.slug);
    return this.#albumView(actor, rec);
  }

  // ---- সীমিত অ্যালবামের অনুমতি (grant) ----
  #grantView(rec, grant) {
    return { albumSlug: rec.slug,
      granteeUserId: grant.granteeUserId,
      grantedBy: grant.grantedBy, status: grant.status,
      revision: grant.revision, auditChain: false };
  }
  #grantManager(actor, slug) {
    const rec = this.#album(actor, slug);
    if (rec.ownerId !== actor.actorId
      && actor.role !== "tenant_admin") fail("NOT_FOUND", 404);
    return rec;
  }
  grantAccess(actor, slug, body = {}) {
    this.#actor(actor);
    this.#body(body, ["granteeUserId"]);
    this.#writable();
    const rec = this.#grantManager(actor, slug);
    if (rec.status !== "active") fail("INVALID_STATE", 409);
    if (!ID_RE.test(body.granteeUserId ?? "")
      || body.granteeUserId === rec.ownerId) fail("VALIDATION");
    const existing = rec.grants.get(body.granteeUserId);
    if (existing?.status === "active")
      return { ...this.#grantView(rec, existing),
        alreadyGranted: true };
    const activeCount = [...rec.grants.values()]
      .filter((g) => g.status === "active").length;
    if (!existing && activeCount >= this.maxGrantsPerAlbum)
      fail("LIMIT_REACHED", 409);
    const grant = { granteeUserId: body.granteeUserId,
      grantedBy: actor.actorId, status: "active",
      revision: (existing?.revision ?? 0) + 1 };
    rec.grants.set(grant.granteeUserId, grant);
    this.#audit(actor, "gallery.access_granted", rec.slug);
    return { ...this.#grantView(rec, grant),
      alreadyGranted: false };
  }
  // অনুমতি বাতিল বন্ধ অবস্থাতেও চলে।
  revokeAccess(actor, slug, granteeUserId, body = {}) {
    this.#actor(actor);
    this.#body(body, ["reason"]);
    const rec = this.#grantManager(actor, slug);
    const grant = typeof granteeUserId === "string"
      ? rec.grants.get(granteeUserId) : undefined;
    if (!grant) fail("NOT_FOUND", 404);
    if (grant.status === "revoked")
      return { ...this.#grantView(rec, grant),
        alreadyRevoked: true };
    grant.status = "revoked"; grant.revision++;
    this.#audit(actor, "gallery.access_revoked", rec.slug);
    return { ...this.#grantView(rec, grant),
      alreadyRevoked: false };
  }
  listGrants(actor, slug) {
    this.#actor(actor);
    const rec = this.#grantManager(actor, slug);
    const grants = [...rec.grants.values()]
      .map((g) => this.#grantView(rec, g));
    return { albumSlug: rec.slug, grants, total: grants.length,
      auditChain: false };
  }

  async screenData(actor, slug = null) {
    this.#actor(actor);
    const list = this.listAlbums(actor);
    const album = slug ? this.getAlbum(actor, slug)
      : (list.albums[0]
        ? this.getAlbum(actor, list.albums[0].slug) : null);
    return { role: actor.role, actorId: actor.actorId,
      albums: list.albums, album,
      writesFrozen: this.#frozen(),
      storagePortBound: this.storagePortBound(),
      scanPortBound: this.scanPortBound(),
      variantPortBound: this.variantPortBound(),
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
    const own = [...this.albums.values()]
      .filter((a) => a.tenantId === actor.tenantId);
    const byVisibility = {};
    for (const v of VISIBILITIES) byVisibility[v] = 0;
    const byAudience = {};
    for (const c of AUDIENCE_CLASSES) byAudience[c] = 0;
    for (const a of own) {
      byVisibility[a.visibility]++;
      byAudience[a.audienceClass]++;
    }
    const items = own.flatMap((a) => [...a.items.values()]);
    const itemByStatus = {};
    for (const s of ITEM_STATES) itemByStatus[s] = 0;
    for (const i of items) itemByStatus[i.status]++;
    return { albums: own.length, byVisibility, byAudience,
      items: items.length, itemByStatus,
      readyItems: itemByStatus.ready,
      pendingItems: itemByStatus.pending_storage
        + itemByStatus.pending_scan,
      quarantinedItems: itemByStatus.quarantined,
      activeGrants: own.flatMap((a) => [...a.grants.values()])
        .filter((g) => g.status === "active").length,
      storagePortBound: this.storagePortBound(),
      scanPortBound: this.scanPortBound(),
      variantPortBound: this.variantPortBound(),
      writesFrozen: this.#frozen(), auditChain: false,
      customers: 0, revenue: 0, pilot: 0 };
  }
}
