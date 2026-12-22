// ধাপ ৮৭৬–৮৮০ ছাঁচ ভান্ডার মূল প্রবাহ। স্মৃতিভিত্তিক রেফারেন্স সেবা:
// উৎপাদনে Map-এর জায়গায় টেবিল বসবে, অবস্থা-যন্ত্র ও অনুমতির
// নিয়মই চুক্তি। মূল নীতি: পর্যালোচনা ছাড়া ছাঁচ ভান্ডারে ওঠে না;
// অন্যের নকশা হুবহু বিক্রি এই মডিউলের বাইরে — নির্মাতার নিজস্ব
// কাজের ঘোষণা ও অনুমতিপত্রের তথ্য ছাড়া জমাই হয় না, প্রকাশে
// পর্যালোচকের মৌলিকত্ব/অনুমতিপত্র/সম্পদ-নিরাপত্তা যাচাই লাগে;
// ছাঁচে স্ক্রিপ্ট বা বাইরের লিংক নয়; বসানো ছাঁচ ভাড়াটের নিজের
// অনুলিপি — মূল বদলালে সাইট নিজে থেকে বদলায় না, হালনাগাদ
// জানানো হয় মাত্র; নমুনা বিষয়বস্তু নমুনা বলেই চিহ্নিত থাকে,
// আসল বলে চালানো হয় না; বসানোর গণনা আসল নথি থেকে গোনা,
// জনপ্রিয়তা/বিক্রির সংখ্যা বানানো হয় না। অধিকার (entitlement),
// সম্পদ-সংরক্ষণ, সম্পদ-যাচাই বা সাইটে-বসানো পোর্ট অসংযুক্ত হলে
// সৎ pending/503 — ভুয়া প্রকাশ বা ভুয়া বসানো কখনো নয়।
import { createHash } from "node:crypto";
import { fail } from "./errors.js";

// ভূমিকা ভাড়াটে-সদস্যপদ থেকে (member/tenant_admin/
// readonly_member); কর্মী ভূমিকা (ops_observer/super_admin) শুধু
// staffGrant === true বাঁধা থাকলেই কার্যকর, নইলে denied।
// কর্মীরা ছাঁচ বানান, বসান বা বিষয়বস্তু বসান না — পর্যালোচনা,
// স্থগিত/প্রত্যাহার, অডিট ও পরিসংখ্যানই তাঁদের কাজ।
export const LIBRARY_ROLES = Object.freeze([
  "member", "tenant_admin", "readonly_member",
  "ops_observer", "super_admin",
]);
export const STAFF_ROLES = Object.freeze(["ops_observer", "super_admin"]);
export const TEMPLATE_STATES = Object.freeze([
  "draft", "in_review", "published", "rejected", "suspended",
]);
export const VERSION_STATES = Object.freeze([
  "draft", "in_review", "published", "rejected", "superseded",
]);
export const INSTALLATION_STATES = Object.freeze([
  "pending_entitlement", "pending_storage", "pending_apply",
  "installed", "entitlement_denied", "revoked",
]);
export const BLOCK_TYPES = Object.freeze([
  "header", "hero", "text", "image", "gallery", "features",
  "pricing", "faq", "cta", "list", "contact_info", "footer",
]);
export const SITE_TYPES = Object.freeze([
  "school", "business", "portfolio", "ecommerce", "blog",
  "nonprofit", "restaurant", "clinic", "course", "event",
]);
export const PRICE_TIERS = Object.freeze(["free", "paid"]);
export const LICENCE_TYPES = Object.freeze([
  "own_original", "licensed", "public_domain",
]);
export const ASSET_KINDS = Object.freeze(["image", "icon"]);

const FORBIDDEN_BODY = ["tenantId", "tenant_id", "actorId", "actor_id",
  "role", "staffGrant", "isAdmin", "superAdmin", "status", "state",
  "creatorTenantId", "createdBy", "installedBy", "reviewedBy",
  "published", "installCount", "salesCount", "popularity", "rating",
  "reviewCount", "entitled", "entitlementGranted", "storageRef",
  "verified", "auditChain", "writesEnabled", "killSwitch",
  "entitlementBound", "storageBound", "assetVerifyBound",
  "applyBound", "onBehalfOf", "templateId", "installationId",
  "currentPublishedVersion", "structureHash", "sampleReplaced"];
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const KEY_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{2,127}$/;
const SLUG_RE = /^[a-z][a-z0-9-]{0,63}$/;
const SLOT_RE = /^[a-z][a-z0-9_]{0,63}$/;
const HASH_RE = /^[a-f0-9]{64}$/;
// ছাঁচের লেখা/নমুনায় স্ক্রিপ্ট, ঘটনা-হ্যান্ডলার, বাইরের লিংক/
// সম্পদ, ফর্ম, iframe, javascript:/data: ঠিকানা, CSS আমদানি নয়।
// শিরোনাম/দেহ সরল লেখা — ট্যাগই নয়।
const UNSAFE_TEXT_RE = new RegExp([
  "<[^>]*>", "|\\bon[a-z]+\\s*=", "|\\b(href|src|action|formaction)\\s*=",
  "|javascript\\s*:", "|vbscript\\s*:", "|data\\s*:\\s*text/html",
  "|https?\\s*:", "|//[A-Za-z0-9]", "|\\bwww\\.[A-Za-z0-9]",
  "|@import\\b", "|url\\s*\\(", "|expression\\s*\\(", "|<!--",
  "|<!DOCTYPE", "|<\\?",
].join(""), "i");
const SECRET_VALUE_RE =
  /(password\s*[:=]|passwd\s*[:=]|api[_-]?key\s*[:=]|bearer\s+[A-Za-z0-9]|private[_-]?key|-----BEGIN|token\s*[:=])/i;
const isText = (v, min, max) =>
  typeof v === "string" && v.trim().length >= min && v.length <= max
  && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(v);
const isSafeText = (v, min, max) =>
  isText(v, min, max) && !UNSAFE_TEXT_RE.test(v)
  && !SECRET_VALUE_RE.test(v);
const digest = (v) => createHash("sha256")
  .update(typeof v === "string" ? v : JSON.stringify(v)).digest("hex");
const clone = (v) => structuredClone(v);

// খণ্ড-কাঠামো যাচাই: অনুমোদিত খণ্ড-ধরন, অনন্য slot, নিরাপদ
// নমুনা লেখা, সম্পদ-সূত্র শুধু ঘোষিত সম্পদের দিকে।
export function validateTemplateBlocks(blocks, assetKeys, maxBlocks = 100) {
  if (!Array.isArray(blocks) || blocks.length === 0
    || blocks.length > maxBlocks) fail("VALIDATION");
  const seen = new Set();
  return blocks.map((b) => {
    if (!b || typeof b !== "object" || Array.isArray(b))
      fail("VALIDATION");
    for (const f of Object.keys(b))
      if (!["slotKey", "type", "sampleHeading", "sampleBody",
        "assetKey"].includes(f)) fail("FORBIDDEN_FIELD");
    if (!SLOT_RE.test(b.slotKey ?? "") || seen.has(b.slotKey))
      fail("VALIDATION");
    seen.add(b.slotKey);
    if (!BLOCK_TYPES.includes(b.type)) fail("VALIDATION");
    if (!isSafeText(b.sampleHeading, 1, 300)) fail("TEMPLATE_UNSAFE");
    if (b.sampleBody !== undefined
      && !isSafeText(b.sampleBody, 0, 5000)) fail("TEMPLATE_UNSAFE");
    const assetKey = b.assetKey ?? null;
    if (assetKey !== null && !assetKeys.has(assetKey))
      fail("VALIDATION");
    if (["image", "gallery"].includes(b.type) && assetKey === null)
      fail("VALIDATION");
    return { slotKey: b.slotKey, type: b.type,
      sampleHeading: b.sampleHeading.trim(),
      sampleBody: (b.sampleBody ?? "").trim(), assetKey };
  });
}
// সম্পদ যাচাই: প্রতিটির অনুমতিপত্রের ঘোষণা ও বিষয়বস্তু-হ্যাশ
// থাকতেই হবে; অনুমতিহীন ছবি জমাতেই প্রত্যাখ্যান।
export function validateTemplateAssets(assets, maxAssets = 50) {
  if (assets === undefined) return [];
  if (!Array.isArray(assets) || assets.length > maxAssets)
    fail("VALIDATION");
  const seen = new Set();
  return assets.map((a) => {
    if (!a || typeof a !== "object" || Array.isArray(a))
      fail("VALIDATION");
    for (const f of Object.keys(a))
      if (!["assetKey", "kind", "licence", "licenceNote",
        "altText", "contentHash"].includes(f))
        fail("FORBIDDEN_FIELD");
    if (!SLOT_RE.test(a.assetKey ?? "") || seen.has(a.assetKey))
      fail("VALIDATION");
    seen.add(a.assetKey);
    if (!ASSET_KINDS.includes(a.kind)) fail("VALIDATION");
    if (!LICENCE_TYPES.includes(a.licence)) fail("LICENCE_REQUIRED");
    if (a.licence === "licensed"
      && !isSafeText(a.licenceNote, 3, 1000)) fail("LICENCE_REQUIRED");
    if (a.licenceNote !== undefined
      && !isSafeText(a.licenceNote, 0, 1000)) fail("VALIDATION");
    if (a.kind === "image" && !isSafeText(a.altText, 1, 300))
      fail("VALIDATION");
    if (a.altText !== undefined && !isSafeText(a.altText, 0, 300))
      fail("VALIDATION");
    if (!HASH_RE.test(a.contentHash ?? "")) fail("VALIDATION");
    return { assetKey: a.assetKey, kind: a.kind,
      licence: a.licence, licenceNote: (a.licenceNote ?? "").trim(),
      altText: (a.altText ?? "").trim(),
      contentHash: a.contentHash, verificationState: "pending" };
  });
}

export class TemplateLibraryService {
  // পোর্ট চুক্তি (হোস্ট বাঁধবে; অসংযুক্ত = সৎ pending/503):
  // entitlementPort: async ({tenantId, templateId, version,
  //   priceTier}) => {entitled: true} — paid ছাঁচে অধিকার প্রমাণ।
  // storagePort: {get} — get({contentHash}) => {contentHash,
  //   sizeBytes}; হ্যাশ মিললেই সম্পদ আছে বলে ধরা হয়, লিংক নয়।
  // assetVerifyPort: async ({templateId, version, assets}) =>
  //   {results: [{assetKey, verified: true}]} — ফাইল যাচাই।
  // applyPort: async ({tenantId, siteId, installationId,
  //   snapshotHash}) => {applied: true, snapshotHash} — পৃষ্ঠা
  //   নির্মাতায় অনুলিপি বসানো; অসংযুক্ত হলে siteApplyState সৎ
  //   pending_unbound, সাইট বদলেছে বলে দাবি নয়।
  constructor({ writesEnabled = true, killSwitch = null,
    entitlementPort = null, storagePort = null,
    assetVerifyPort = null, applyPort = null,
    portTimeoutMs = 30000, maxTemplatesPerTenant = 200,
    maxVersionsPerTemplate = 50, maxInstallationsPerTenant = 1000,
    maxBlocks = 100, maxAssets = 50, maxAuditRows = 5000 } = {}) {
    this.writesEnabled = writesEnabled;
    this.killSwitch = killSwitch;
    this.entitlementPort = entitlementPort;
    this.storagePort = storagePort;
    this.assetVerifyPort = assetVerifyPort;
    this.applyPort = applyPort;
    this.portTimeoutMs = portTimeoutMs;
    this.maxTemplatesPerTenant = maxTemplatesPerTenant;
    this.maxVersionsPerTemplate = maxVersionsPerTemplate;
    this.maxInstallationsPerTenant = maxInstallationsPerTenant;
    this.maxBlocks = maxBlocks;
    this.maxAssets = maxAssets;
    this.maxAuditRows = maxAuditRows;
    this.templates = new Map();
    this.installations = new Map();
    this.byRequestKey = new Map();
    this.audit = []; this.auditDropped = 0; this.seq = 0;
    this.templateSeq = 0; this.installationSeq = 0;
  }
  entitlementBound() { return typeof this.entitlementPort === "function"; }
  storageBound() {
    return !!this.storagePort
      && typeof this.storagePort.get === "function";
  }
  assetVerifyBound() { return typeof this.assetVerifyPort === "function"; }
  applyBound() { return typeof this.applyPort === "function"; }
  #actor(actor) {
    if (!actor || !ID_RE.test(actor.tenantId ?? "")
      || !ID_RE.test(actor.actorId ?? "")
      || !LIBRARY_ROLES.includes(actor.role)) fail("FORBIDDEN", 403);
    return actor;
  }
  #isStaff(actor) {
    return STAFF_ROLES.includes(actor.role)
      && actor.staffGrant === true;
  }
  #staff(actor, ...roles) {
    this.#actor(actor);
    if (!this.#isStaff(actor) || !roles.includes(actor.role))
      fail("FORBIDDEN", 403);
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
      try {
        return this.killSwitch.isEnabled("template_library") === false;
      } catch { return true; }
    }
    return false;
  }
  #writable() { if (this.#frozen()) fail("MODULE_DISABLED", 503); }
  isFrozen() { return this.#frozen(); }
  #audit(actor, action, targetId, outcome = "ok") {
    // অডিটে খণ্ড-কাঠামো, নমুনা, নিজের বিষয়বস্তু, অনুমতিপত্রের
    // নোট বা সম্পদ-হ্যাশ থাকে না।
    this.audit.push({ seq: ++this.seq, tenantId: actor.tenantId,
      actorId: actor.actorId, role: actor.role, action, targetId,
      outcome });
    if (this.audit.length > this.maxAuditRows) {
      const removed = this.audit.length - this.maxAuditRows;
      this.audit.splice(0, removed); this.auditDropped += removed;
    }
  }
  async #callPort(fn, arg) {
    let timer;
    try {
      return await Promise.race([
        Promise.resolve().then(() => fn(arg)),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error("timeout")),
            this.portTimeoutMs);
        }),
      ]);
    } finally { clearTimeout(timer); }
  }

  // ---- ছাঁচ: নির্মাতার খসড়া, পর্যালোচনা, ভান্ডারে প্রকাশ ----
  // দৃশ্যমানতা: প্রকাশিত ছাঁচ সব ভাড়াটের ভান্ডারে (এটাই উদ্দেশ্য);
  // খসড়া/জমা/প্রত্যাখ্যাত/স্থগিত অন্য ভাড়াটের কাছে NOT_FOUND।
  // কর্মী (grant বাঁধা) শুধু জমা-দেওয়া সংস্করণ পর্যালোচনার জন্য
  // দেখেন — খসড়া কর্মীর কাছেও NOT_FOUND।
  #isCreatorSide(actor, rec) {
    return rec.createdBy === actor.actorId
      && rec.creatorTenantId === actor.tenantId
      || (rec.creatorTenantId === actor.tenantId
        && actor.role === "tenant_admin");
  }
  #templateVisible(actor, rec) {
    if (!rec) return false;
    if (this.#isCreatorSide(actor, rec)) return true;
    if (rec.status === "published") return true;
    if (this.#isStaff(actor)
      && ["in_review", "suspended"].includes(rec.status)) return true;
    return false;
  }
  #template(actor, templateId) {
    const rec = typeof templateId === "string"
      ? this.templates.get(templateId) : undefined;
    if (!this.#templateVisible(actor, rec)) fail("NOT_FOUND", 404);
    return rec;
  }
  #installCount(templateId) {
    // আসল নথি থেকে গোনা; বানানো জনপ্রিয়তা নয়।
    return [...this.installations.values()]
      .filter((i) => i.templateId === templateId
        && i.status === "installed").length;
  }
  #versionView(v) {
    return { version: v.version, state: v.state,
      blocks: clone(v.blocks),
      assets: v.assets.map((a) => ({ assetKey: a.assetKey,
        kind: a.kind, licence: a.licence, altText: a.altText,
        verificationState: a.verificationState })),
      structureHash: v.structureHash,
      review: v.review ? { decision: v.review.decision,
        reason: v.review.reason } : null,
      revision: v.revision };
  }
  #templateView(actor, rec, { withVersions = false } = {}) {
    const creatorSide = this.#isCreatorSide(actor, rec);
    const staff = this.#isStaff(actor);
    const view = {
      templateId: rec.templateId, name: rec.name,
      category: rec.category, siteTypes: [...rec.siteTypes],
      priceTier: rec.priceTier, licenceType: rec.licenceType,
      status: rec.status,
      currentPublishedVersion: rec.currentPublishedVersion,
      ownTemplate: creatorSide,
      installCount: this.#installCount(rec.templateId),
      revision: rec.revision, auditChain: false,
    };
    if (withVersions) {
      // সাধারণ দর্শক শুধু প্রকাশিত সংস্করণ দেখেন; নির্মাতা ও
      // পর্যালোচক কর্মী তাঁদের পরিধির সংস্করণ দেখেন।
      view.versions = [...rec.versions.values()]
        .filter((v) => creatorSide
          || (staff && ["in_review", "published", "superseded"]
            .includes(v.state))
          || v.version === rec.currentPublishedVersion)
        .sort((a, b) => a.version - b.version)
        .map((v) => this.#versionView(v));
    }
    return view;
  }
  #validateVersionPayload(body) {
    const assets = validateTemplateAssets(body.assets, this.maxAssets);
    const blocks = validateTemplateBlocks(body.blocks,
      new Set(assets.map((a) => a.assetKey)), this.maxBlocks);
    return { blocks, assets,
      structureHash: digest({ blocks,
        assets: assets.map((a) => a.contentHash) }) };
  }
  createTemplate(actor, body = {}) {
    this.#actor(actor);
    this.#body(body, ["name", "category", "siteTypes", "priceTier",
      "licenceType", "licenceNote", "originalWork", "blocks",
      "assets"]);
    this.#writable();
    if (STAFF_ROLES.includes(actor.role)
      || actor.role === "readonly_member") fail("FORBIDDEN", 403);
    if (!isSafeText(body.name, 1, 200)) fail("VALIDATION");
    if (!SLUG_RE.test(body.category ?? "")) fail("VALIDATION");
    if (!Array.isArray(body.siteTypes) || body.siteTypes.length === 0
      || body.siteTypes.some((s) => !SITE_TYPES.includes(s))
      || new Set(body.siteTypes).size !== body.siteTypes.length)
      fail("VALIDATION");
    if (!PRICE_TIERS.includes(body.priceTier)) fail("VALIDATION");
    if (!LICENCE_TYPES.includes(body.licenceType))
      fail("LICENCE_REQUIRED");
    if (body.licenceType === "licensed"
      && !isSafeText(body.licenceNote, 3, 1000))
      fail("LICENCE_REQUIRED");
    if (body.licenceNote !== undefined
      && !isSafeText(body.licenceNote, 0, 1000)) fail("VALIDATION");
    // অন্যের নকশা হুবহু বিক্রি বাইরে: নিজস্ব কাজের ঘোষণা ছাড়া
    // জমাই হয় না; ঘোষণা মিথ্যা হলে পর্যালোচনা/স্থগিতে ধরা পড়ে।
    if (body.originalWork !== true) fail("LICENCE_REQUIRED");
    const payload = this.#validateVersionPayload(body);
    const own = [...this.templates.values()]
      .filter((t) => t.creatorTenantId === actor.tenantId);
    if (own.length >= this.maxTemplatesPerTenant)
      fail("LIMIT_REACHED", 409);
    const rec = {
      templateId: `ltpl-${++this.templateSeq}`,
      creatorTenantId: actor.tenantId, createdBy: actor.actorId,
      name: body.name.trim(), category: body.category,
      siteTypes: [...body.siteTypes], priceTier: body.priceTier,
      licenceType: body.licenceType,
      licenceNote: (body.licenceNote ?? "").trim(),
      originalWork: true, status: "draft",
      currentPublishedVersion: null, versions: new Map(),
      revision: 1,
    };
    rec.versions.set(1, { version: 1, state: "draft",
      ...payload, review: null, revision: 1 });
    this.templates.set(rec.templateId, rec);
    this.#audit(actor, "template_library.template_created",
      rec.templateId);
    return this.#templateView(actor, rec, { withVersions: true });
  }
  addVersion(actor, templateId, body = {}) {
    this.#actor(actor);
    this.#body(body, ["blocks", "assets", "expectedRevision"]);
    this.#writable();
    const rec = this.#template(actor, templateId);
    if (!this.#isCreatorSide(actor, rec)) fail("NOT_FOUND", 404);
    if (STAFF_ROLES.includes(actor.role)
      || actor.role === "readonly_member") fail("FORBIDDEN", 403);
    if (body.expectedRevision !== undefined
      && body.expectedRevision !== rec.revision)
      fail("REVISION_CONFLICT", 409);
    if (rec.status === "suspended") fail("INVALID_STATE", 409);
    if (rec.versions.size >= this.maxVersionsPerTemplate)
      fail("LIMIT_REACHED", 409);
    const working = [...rec.versions.values()]
      .some((v) => ["draft", "in_review"].includes(v.state));
    if (working) fail("INVALID_STATE", 409);
    const payload = this.#validateVersionPayload(body);
    const version = Math.max(...rec.versions.keys()) + 1;
    rec.versions.set(version, { version, state: "draft",
      ...payload, review: null, revision: 1 });
    if (rec.status !== "published") rec.status = "draft";
    rec.revision++;
    this.#audit(actor, "template_library.version_added",
      rec.templateId);
    return this.#templateView(actor, rec, { withVersions: true });
  }
  #version(rec, version) {
    const v = Number.isInteger(version)
      ? rec.versions.get(version) : undefined;
    if (!v) fail("NOT_FOUND", 404);
    return v;
  }
  submitVersion(actor, templateId, version, body = {}) {
    this.#actor(actor);
    this.#body(body, ["expectedRevision"]);
    this.#writable();
    const rec = this.#template(actor, templateId);
    if (!this.#isCreatorSide(actor, rec)) fail("NOT_FOUND", 404);
    if (STAFF_ROLES.includes(actor.role)
      || actor.role === "readonly_member") fail("FORBIDDEN", 403);
    const v = this.#version(rec, version);
    if (body.expectedRevision !== undefined
      && body.expectedRevision !== v.revision)
      fail("REVISION_CONFLICT", 409);
    if (!["draft", "rejected"].includes(v.state))
      fail("INVALID_STATE", 409);
    if (rec.status === "suspended") fail("INVALID_STATE", 409);
    // জমার মুহূর্তে আবার যাচাই: ভাঙা সম্পদ/অনুমতিহীন অংশ
    // পর্যালোচনায় যাবে না।
    validateTemplateAssets(v.assets.map(({ verificationState, ...a }) => a),
      this.maxAssets);
    validateTemplateBlocks(v.blocks,
      new Set(v.assets.map((a) => a.assetKey)), this.maxBlocks);
    v.state = "in_review"; v.review = null; v.revision++;
    if (rec.status !== "published") rec.status = "in_review";
    rec.revision++;
    this.#audit(actor, "template_library.version_submitted",
      rec.templateId);
    return this.#templateView(actor, rec, { withVersions: true });
  }
  async reviewVersion(actor, templateId, version, body = {}) {
    this.#staff(actor, "ops_observer", "super_admin");
    this.#body(body, ["decision", "reason", "checks",
      "expectedRevision"]);
    const rec = this.#template(actor, templateId);
    const v = this.#version(rec, version);
    if (v.state !== "in_review") fail("INVALID_STATE", 409);
    if (body.expectedRevision !== undefined
      && body.expectedRevision !== v.revision)
      fail("REVISION_CONFLICT", 409);
    if (!["approve", "reject"].includes(body.decision))
      fail("VALIDATION");
    if (body.decision === "reject") {
      // প্রত্যাখ্যান নিরাপত্তার কাজ: কিল-সুইচেও চলবে।
      if (!isText(body.reason, 3, 1000)) fail("REASON_REQUIRED");
      v.state = "rejected";
      v.review = { decision: "reject", reason: body.reason.trim(),
        reviewedBy: actor.actorId };
      v.revision++;
      if (rec.currentPublishedVersion === null)
        rec.status = "rejected";
      rec.revision++;
      this.#audit(actor, "template_library.version_rejected",
        rec.templateId);
      return this.#templateView(actor, rec, { withVersions: true });
    }
    this.#writable();
    if (rec.status === "suspended") fail("INVALID_STATE", 409);
    const checks = body.checks;
    if (!checks || typeof checks !== "object"
      || Array.isArray(checks)
      || Object.keys(checks).some((k) => !["originalityChecked",
        "licenceChecked", "assetSafetyChecked"].includes(k))
      || checks.originalityChecked !== true
      || checks.licenceChecked !== true
      || checks.assetSafetyChecked !== true)
      fail("REVIEW_CHECKS_REQUIRED");
    if (body.reason !== undefined
      && !isText(body.reason, 0, 1000)) fail("VALIDATION");
    // প্রকাশের মুহূর্তে কাঠামো/সম্পদ আবার যাচাই।
    validateTemplateAssets(v.assets.map(({ verificationState, ...a }) => a),
      this.maxAssets);
    validateTemplateBlocks(v.blocks,
      new Set(v.assets.map((a) => a.assetKey)), this.maxBlocks);
    if (v.assets.length > 0) {
      if (!this.assetVerifyBound()) {
        // সৎ 503: ফাইল যাচাই অসংযুক্ত হলে যাচাইহীন ছাঁচ ওঠে না।
        this.#audit(actor,
          "template_library.publish_blocked_unbound",
          rec.templateId, "pending");
        fail("ASSET_VERIFICATION_UNBOUND", 503);
      }
      let result;
      try {
        result = await this.#callPort(this.assetVerifyPort, {
          templateId: rec.templateId, version: v.version,
          assets: v.assets.map((a) => ({ assetKey: a.assetKey,
            kind: a.kind, contentHash: a.contentHash })) });
      } catch { result = null; }
      const byKey = new Map((Array.isArray(result?.results)
        ? result.results : []).map((r) => [r?.assetKey, r]));
      const allVerified = v.assets.every(
        (a) => byKey.get(a.assetKey)?.verified === true);
      if (!allVerified) {
        this.#audit(actor, "template_library.publish_asset_invalid",
          rec.templateId, "failed");
        fail("ASSET_INVALID", 409);
      }
      for (const a of v.assets) a.verificationState = "verified";
    }
    for (const other of rec.versions.values())
      if (other.state === "published") {
        other.state = "superseded"; other.revision++;
      }
    v.state = "published";
    v.review = { decision: "approve",
      reason: (body.reason ?? "").trim(),
      reviewedBy: actor.actorId,
      checks: { originalityChecked: true, licenceChecked: true,
        assetSafetyChecked: true } };
    v.revision++;
    rec.currentPublishedVersion = v.version;
    rec.status = "published"; rec.revision++;
    this.#audit(actor, "template_library.version_published",
      rec.templateId);
    // বসানো অনুলিপি বদলায় না; updateAvailable দিয়ে জানানো হয়।
    return { ...this.#templateView(actor, rec,
      { withVersions: true }),
      installersNotified: [...this.installations.values()]
        .filter((i) => i.templateId === rec.templateId
          && i.status === "installed"
          && i.version < v.version).length };
  }
  suspendTemplate(actor, templateId, body = {}) {
    this.#staff(actor, "super_admin");
    this.#body(body, ["reason", "expectedRevision"]);
    const rec = this.#template(actor, templateId);
    if (!isText(body.reason, 3, 1000)) fail("REASON_REQUIRED");
    if (body.expectedRevision !== undefined
      && body.expectedRevision !== rec.revision)
      fail("REVISION_CONFLICT", 409);
    if (rec.status === "suspended")
      return { ...this.#templateView(actor, rec),
        alreadySuspended: true };
    if (rec.status !== "published") fail("INVALID_STATE", 409);
    // কিল-সুইচে নতুন কাজ বন্ধ, স্থগিত (প্রত্যাহার) বন্ধ নয়।
    // বসানো অনুলিপি ভাড়াটের নিজের; তা মুছে দেওয়া হয় না,
    // templateSuspended চিহ্নে জানানো হয়।
    rec.status = "suspended"; rec.revision++;
    this.#audit(actor, "template_library.template_suspended",
      rec.templateId);
    return { ...this.#templateView(actor, rec),
      alreadySuspended: false };
  }
  reinstateTemplate(actor, templateId, body = {}) {
    this.#staff(actor, "super_admin");
    this.#body(body, ["reason", "expectedRevision"]);
    this.#writable();
    const rec = this.#template(actor, templateId);
    if (!isText(body.reason, 3, 1000)) fail("REASON_REQUIRED");
    if (rec.status !== "suspended"
      || rec.currentPublishedVersion === null)
      fail("INVALID_STATE", 409);
    rec.status = "published"; rec.revision++;
    this.#audit(actor, "template_library.template_reinstated",
      rec.templateId);
    return this.#templateView(actor, rec);
  }
  listTemplates(actor) {
    this.#actor(actor);
    const list = [...this.templates.values()]
      .filter((t) => this.#templateVisible(actor, t))
      .sort((a, b) => a.templateId.localeCompare(b.templateId,
        undefined, { numeric: true }))
      .map((t) => this.#templateView(actor, t));
    return { templates: list, total: list.length,
      published: list.filter((t) => t.status === "published").length,
      auditChain: false };
  }
  getTemplate(actor, templateId) {
    this.#actor(actor);
    return this.#templateView(actor,
      this.#template(actor, templateId), { withVersions: true });
  }
  previewTemplate(actor, templateId) {
    this.#actor(actor);
    const rec = this.#template(actor, templateId);
    const creatorSide = this.#isCreatorSide(actor, rec);
    const staff = this.#isStaff(actor);
    const v = creatorSide || staff
      ? [...rec.versions.values()]
        .sort((a, b) => b.version - a.version)
        .find((x) => creatorSide
          || ["in_review", "published"].includes(x.state))
      : rec.versions.get(rec.currentPublishedVersion);
    if (!v) fail("NOT_FOUND", 404);
    return {
      templateId: rec.templateId, name: rec.name,
      category: rec.category, siteTypes: [...rec.siteTypes],
      priceTier: rec.priceTier, licenceType: rec.licenceType,
      status: rec.status, version: v.version,
      installCount: this.#installCount(rec.templateId),
      // নমুনা বিষয়বস্তু নমুনা বলেই চিহ্নিত; আসল নয়।
      blocks: v.blocks.map((b) => ({ slotKey: b.slotKey,
        type: b.type, assetKey: b.assetKey,
        sampleHeading: b.sampleHeading,
        sampleBody: b.sampleBody, isSample: true })),
      assets: v.assets.map((a) => ({ assetKey: a.assetKey,
        kind: a.kind, licence: a.licence, altText: a.altText })),
      entitlementBound: this.entitlementBound(),
      storageBound: this.storageBound(),
      auditChain: false,
    };
  }
  listReviewQueue(actor) {
    this.#staff(actor, "ops_observer", "super_admin");
    const queue = [];
    for (const rec of this.templates.values())
      for (const v of rec.versions.values())
        if (v.state === "in_review")
          queue.push({ templateId: rec.templateId, name: rec.name,
            category: rec.category, priceTier: rec.priceTier,
            licenceType: rec.licenceType, version: v.version,
            blockCount: v.blocks.length,
            assetCount: v.assets.length,
            structureHash: v.structureHash });
    queue.sort((a, b) => a.templateId.localeCompare(b.templateId,
      undefined, { numeric: true }));
    return { queue, total: queue.length, auditChain: false };
  }

  // ---- বসানো: ভাড়াটের নিজের অনুলিপি, মূল থেকে আলাদা ----
  #installationVisible(actor, rec) {
    if (!rec || rec.tenantId !== actor.tenantId) return false;
    if (actor.role === "tenant_admin") return true;
    if (rec.installedBy === actor.actorId) return true;
    if (this.#isStaff(actor)) return true;
    return false;
  }
  #installation(actor, installationId) {
    const rec = typeof installationId === "string"
      ? this.installations.get(
        `${actor.tenantId}\0${installationId}`) : undefined;
    if (!this.#installationVisible(actor, rec))
      fail("NOT_FOUND", 404);
    return rec;
  }
  #installationView(actor, rec) {
    const tpl = this.templates.get(rec.templateId);
    const sampleSlots = rec.snapshot
      ? rec.snapshot.blocks.map((b) => b.slotKey)
        .filter((s) => !(s in rec.ownContent))
      : [];
    return {
      installationId: rec.installationId,
      templateId: rec.templateId, templateName: rec.templateName,
      version: rec.version, siteId: rec.siteId,
      status: rec.status, pendingReason: rec.pendingReason,
      installedBy: rec.installedBy,
      // নমুনা এখনো বদলানো হয়নি এমন slot স্পষ্ট চিহ্নিত।
      sampleSlots, sampleRemaining: sampleSlots.length,
      ownContentSlots: Object.keys(rec.ownContent),
      blocks: rec.snapshot ? rec.snapshot.blocks.map((b) => ({
        slotKey: b.slotKey, type: b.type, assetKey: b.assetKey,
        heading: rec.ownContent[b.slotKey]?.heading
          ?? b.sampleHeading,
        body: rec.ownContent[b.slotKey]?.body ?? b.sampleBody,
        isSample: !(b.slotKey in rec.ownContent),
      })) : [],
      siteApplyState: rec.siteApplyState,
      updateAvailable: !!tpl && tpl.status === "published"
        && tpl.currentPublishedVersion !== null
        && tpl.currentPublishedVersion > rec.version
        && rec.status === "installed",
      latestPublishedVersion:
        tpl?.currentPublishedVersion ?? null,
      templateSuspended: tpl?.status === "suspended",
      entitlementBound: this.entitlementBound(),
      storageBound: this.storageBound(),
      applyBound: this.applyBound(),
      revision: rec.revision, auditChain: false,
    };
  }
  // বসানোর ধাপগুলো: অধিকার → সম্পদ → সাইটে বসানো। কোনো পোর্ট
  // অসংযুক্ত হলে সৎ pending; অর্ধেক বসা অবস্থা সফল নয়।
  async #finalizeInstall(actor, rec) {
    const tpl = this.templates.get(rec.templateId);
    const v = tpl.versions.get(rec.version);
    if (tpl.priceTier === "paid" && !rec.entitlementGranted) {
      if (!this.entitlementBound()) {
        rec.status = "pending_entitlement";
        rec.pendingReason = "entitlement_unbound";
        rec.revision++;
        this.#audit(actor, "template_library.install_pending",
          rec.installationId, "pending");
        return rec;
      }
      let result;
      try {
        result = await this.#callPort(this.entitlementPort, {
          tenantId: rec.tenantId, templateId: rec.templateId,
          version: rec.version, priceTier: tpl.priceTier });
      } catch { result = null; }
      if (result?.entitled !== true) {
        rec.status = "entitlement_denied";
        rec.pendingReason = null; rec.revision++;
        this.#audit(actor, "template_library.install_denied",
          rec.installationId, "failed");
        return rec;
      }
      rec.entitlementGranted = true;
    }
    if (v.assets.length > 0 && !rec.assetsVerified) {
      if (!this.storageBound()) {
        rec.status = "pending_storage";
        rec.pendingReason = "storage_unbound";
        rec.revision++;
        this.#audit(actor, "template_library.install_pending",
          rec.installationId, "pending");
        return rec;
      }
      for (const a of v.assets) {
        let got;
        try {
          got = await this.#callPort(
            (arg) => this.storagePort.get(arg),
            { contentHash: a.contentHash, assetKey: a.assetKey });
        } catch { got = null; }
        if (!got || got.contentHash !== a.contentHash
          || !Number.isInteger(got.sizeBytes) || got.sizeBytes < 0) {
          rec.status = "pending_storage";
          rec.pendingReason = "asset_missing";
          rec.revision++;
          this.#audit(actor, "template_library.install_pending",
            rec.installationId, "pending");
          return rec;
        }
      }
      rec.assetsVerified = true;
    }
    if (this.applyBound() && rec.siteApplyState !== "applied") {
      let result;
      try {
        result = await this.#callPort(this.applyPort, {
          tenantId: rec.tenantId, siteId: rec.siteId,
          installationId: rec.installationId,
          snapshotHash: rec.snapshotHash });
      } catch { result = null; }
      if (result?.applied !== true
        || result.snapshotHash !== rec.snapshotHash) {
        rec.status = "pending_apply";
        rec.pendingReason = "apply_unverified";
        rec.siteApplyState = "pending_unverified";
        rec.revision++;
        this.#audit(actor, "template_library.install_pending",
          rec.installationId, "pending");
        return rec;
      }
      rec.siteApplyState = "applied";
    } else if (!this.applyBound()) {
      // অনুলিপি তৈরি, কিন্তু সাইট বদলেছে বলে দাবি নয়।
      rec.siteApplyState = "pending_unbound";
    }
    rec.status = "installed"; rec.pendingReason = null;
    rec.revision++;
    this.#audit(actor, "template_library.installed",
      rec.installationId);
    return rec;
  }
  async installTemplate(actor, templateId, body = {}) {
    this.#actor(actor);
    this.#body(body, ["siteId", "clientRequestKey"]);
    this.#writable();
    if (STAFF_ROLES.includes(actor.role)
      || actor.role === "readonly_member") fail("FORBIDDEN", 403);
    // বসানো ভাড়াটে-অ্যাডমিনের কাজ।
    if (actor.role !== "tenant_admin") fail("FORBIDDEN", 403);
    if (!ID_RE.test(body.siteId ?? "")) fail("VALIDATION");
    if (!KEY_RE.test(body.clientRequestKey ?? "")) fail("VALIDATION");
    const rec = this.#template(actor, templateId);
    if (rec.status !== "published"
      || rec.currentPublishedVersion === null)
      fail("TEMPLATE_NOT_PUBLISHED", 409);
    const version = rec.currentPublishedVersion;
    const payloadHash = digest({ templateId: rec.templateId,
      version, siteId: body.siteId });
    const keyId = `${actor.tenantId}\0${actor.actorId}\0`
      + body.clientRequestKey;
    const priorId = this.byRequestKey.get(keyId);
    if (priorId) {
      const prior = this.installations.get(
        `${actor.tenantId}\0${priorId}`);
      if (prior.payloadHash !== payloadHash)
        fail("INSTALL_CONFLICT", 409);
      return { ...this.#installationView(actor, prior),
        alreadyRequested: true };
    }
    // একই সাইটে একই ছাঁচ আবার বসানো: দ্বৈত অনুলিপি নয়,
    // বিদ্যমানটাই ফেরে (হালনাগাদ আলাদা কাজ)।
    const existing = [...this.installations.values()].find(
      (i) => i.tenantId === actor.tenantId
        && i.templateId === rec.templateId
        && i.siteId === body.siteId
        && !["revoked", "entitlement_denied"].includes(i.status));
    if (existing)
      return { ...this.#installationView(actor, existing),
        alreadyInstalled: true };
    const own = [...this.installations.values()]
      .filter((i) => i.tenantId === actor.tenantId);
    if (own.length >= this.maxInstallationsPerTenant)
      fail("LIMIT_REACHED", 409);
    const v = rec.versions.get(version);
    const inst = {
      tenantId: actor.tenantId,
      installationId: `linst-${++this.installationSeq}`,
      templateId: rec.templateId, templateName: rec.name,
      version, siteId: body.siteId,
      // নিজের অনুলিপি: গভীর নকল; মূল বদলালে এটি বদলায় না।
      snapshot: clone({ blocks: v.blocks,
        assets: v.assets.map((a) => ({ assetKey: a.assetKey,
          kind: a.kind, licence: a.licence,
          contentHash: a.contentHash })) }),
      snapshotHash: v.structureHash,
      ownContent: {}, installedBy: actor.actorId,
      clientRequestKey: body.clientRequestKey, payloadHash,
      status: "pending_entitlement", pendingReason: null,
      entitlementGranted: rec.priceTier === "free",
      assetsVerified: v.assets.length === 0,
      siteApplyState: "pending_unbound", revision: 1,
    };
    this.installations.set(
      `${actor.tenantId}\0${inst.installationId}`, inst);
    this.byRequestKey.set(keyId, inst.installationId);
    await this.#finalizeInstall(actor, inst);
    return { ...this.#installationView(actor, inst),
      alreadyInstalled: false };
  }
  async processInstallation(actor, installationId, body = {}) {
    this.#actor(actor);
    this.#body(body, ["expectedRevision"]);
    this.#writable();
    const rec = this.#installation(actor, installationId);
    if (actor.role !== "tenant_admin") fail("FORBIDDEN", 403);
    if (body.expectedRevision !== undefined
      && body.expectedRevision !== rec.revision)
      fail("REVISION_CONFLICT", 409);
    if (rec.status === "installed")
      return { ...this.#installationView(actor, rec),
        alreadyInstalled: true };
    if (!["pending_entitlement", "pending_storage",
      "pending_apply", "entitlement_denied"].includes(rec.status))
      fail("INVALID_STATE", 409);
    const tpl = this.templates.get(rec.templateId);
    if (tpl.status !== "published")
      fail("TEMPLATE_NOT_PUBLISHED", 409);
    await this.#finalizeInstall(actor, rec);
    return { ...this.#installationView(actor, rec),
      alreadyInstalled: false };
  }
  listInstallations(actor) {
    this.#actor(actor);
    const list = [...this.installations.values()]
      .filter((i) => this.#installationVisible(actor, i))
      .sort((a, b) => a.installationId.localeCompare(
        b.installationId, undefined, { numeric: true }))
      .map((i) => this.#installationView(actor, i));
    return { installations: list, total: list.length,
      installed: list.filter((i) => i.status === "installed").length,
      pending: list.filter((i) => i.status.startsWith("pending"))
        .length,
      auditChain: false };
  }
  getInstallation(actor, installationId) {
    this.#actor(actor);
    return this.#installationView(actor,
      this.#installation(actor, installationId));
  }
  setOwnContent(actor, installationId, body = {}) {
    this.#actor(actor);
    this.#body(body, ["slotKey", "heading", "body",
      "expectedRevision"]);
    this.#writable();
    const rec = this.#installation(actor, installationId);
    if (actor.role !== "tenant_admin") fail("FORBIDDEN", 403);
    if (body.expectedRevision !== undefined
      && body.expectedRevision !== rec.revision)
      fail("REVISION_CONFLICT", 409);
    if (!["installed", "pending_apply"].includes(rec.status))
      fail("INVALID_STATE", 409);
    const slot = rec.snapshot.blocks
      .find((b) => b.slotKey === body.slotKey);
    if (!slot) fail("VALIDATION");
    if (!isSafeText(body.heading, 1, 300)) fail("TEMPLATE_UNSAFE");
    if (body.body !== undefined
      && !isSafeText(body.body, 0, 5000)) fail("TEMPLATE_UNSAFE");
    rec.ownContent[body.slotKey] = {
      heading: body.heading.trim(),
      body: (body.body ?? "").trim() };
    rec.revision++;
    this.#audit(actor, "template_library.own_content_set",
      rec.installationId);
    return this.#installationView(actor, rec);
  }
  async upgradeInstallation(actor, installationId, body = {}) {
    this.#actor(actor);
    this.#body(body, ["expectedRevision"]);
    this.#writable();
    const rec = this.#installation(actor, installationId);
    if (actor.role !== "tenant_admin") fail("FORBIDDEN", 403);
    if (body.expectedRevision !== undefined
      && body.expectedRevision !== rec.revision)
      fail("REVISION_CONFLICT", 409);
    if (rec.status !== "installed") fail("INVALID_STATE", 409);
    const tpl = this.templates.get(rec.templateId);
    if (tpl.status !== "published"
      || tpl.currentPublishedVersion === null
      || tpl.currentPublishedVersion <= rec.version)
      fail("NO_UPDATE", 409);
    const v = tpl.versions.get(tpl.currentPublishedVersion);
    // হালনাগাদে অধিকার/সম্পদ আবার প্রমাণ; অসংযুক্ত হলে পুরোনো
    // অনুলিপিই থাকে, অর্ধেক হালনাগাদ নয়।
    if (tpl.priceTier === "paid") {
      if (!this.entitlementBound())
        fail("ENTITLEMENT_UNBOUND", 503);
      let result;
      try {
        result = await this.#callPort(this.entitlementPort, {
          tenantId: rec.tenantId, templateId: rec.templateId,
          version: v.version, priceTier: tpl.priceTier });
      } catch { result = null; }
      if (result?.entitled !== true)
        fail("ENTITLEMENT_DENIED", 403);
    }
    if (v.assets.length > 0) {
      if (!this.storageBound()) fail("STORAGE_UNBOUND", 503);
      for (const a of v.assets) {
        let got;
        try {
          got = await this.#callPort(
            (arg) => this.storagePort.get(arg),
            { contentHash: a.contentHash, assetKey: a.assetKey });
        } catch { got = null; }
        if (!got || got.contentHash !== a.contentHash)
          fail("STORAGE_UNBOUND", 503);
      }
    }
    const previous = { snapshot: rec.snapshot,
      snapshotHash: rec.snapshotHash, version: rec.version,
      ownContent: rec.ownContent };
    const keptContent = {};
    for (const b of v.blocks)
      if (b.slotKey in rec.ownContent)
        keptContent[b.slotKey] = rec.ownContent[b.slotKey];
    rec.snapshot = clone({ blocks: v.blocks,
      assets: v.assets.map((a) => ({ assetKey: a.assetKey,
        kind: a.kind, licence: a.licence,
        contentHash: a.contentHash })) });
    rec.snapshotHash = v.structureHash;
    rec.version = v.version;
    rec.ownContent = keptContent;
    rec.assetsVerified = true;
    if (this.applyBound()) {
      let result;
      try {
        result = await this.#callPort(this.applyPort, {
          tenantId: rec.tenantId, siteId: rec.siteId,
          installationId: rec.installationId,
          snapshotHash: rec.snapshotHash });
      } catch { result = null; }
      if (result?.applied !== true
        || result.snapshotHash !== rec.snapshotHash) {
        Object.assign(rec, previous);
        this.#audit(actor, "template_library.upgrade_failed",
          rec.installationId, "failed");
        fail("APPLY_FAILED", 503);
      }
      rec.siteApplyState = "applied";
    } else {
      rec.siteApplyState = "pending_unbound";
    }
    rec.revision++;
    this.#audit(actor, "template_library.upgraded",
      rec.installationId);
    return this.#installationView(actor, rec);
  }
  revokeInstallation(actor, installationId, body = {}) {
    this.#actor(actor);
    this.#body(body, ["reason", "expectedRevision"]);
    if (STAFF_ROLES.includes(actor.role) && !this.#isStaff(actor))
      fail("FORBIDDEN", 403);
    const rec = this.#installation(actor, installationId);
    const ownRevoke = actor.role === "tenant_admin";
    const staffRevoke = actor.role === "super_admin"
      && this.#isStaff(actor);
    if (!ownRevoke && !staffRevoke) fail("FORBIDDEN", 403);
    if (staffRevoke && !ownRevoke
      && !isText(body.reason, 3, 1000)) fail("REASON_REQUIRED");
    if (body.expectedRevision !== undefined
      && body.expectedRevision !== rec.revision)
      fail("REVISION_CONFLICT", 409);
    if (rec.status === "revoked")
      return { ...this.#installationView(actor, rec),
        alreadyRevoked: true };
    // কিল-সুইচেও প্রত্যাহার চলবে; অনুলিপি ও নিজের বিষয়বস্তু
    // মুছে যায়, শুধু নথি থাকে।
    rec.status = "revoked"; rec.pendingReason = null;
    rec.snapshot = null; rec.ownContent = {};
    rec.siteApplyState = "revoked"; rec.revision++;
    this.#audit(actor, "template_library.installation_revoked",
      rec.installationId);
    return { ...this.#installationView(actor, rec),
      alreadyRevoked: false };
  }
  screenData(actor, installationId = null) {
    this.#actor(actor);
    const templates = this.listTemplates(actor).templates;
    const installations = this.listInstallations(actor).installations;
    const selected = installationId
      ? this.getInstallation(actor, installationId)
      : (installations[0] ?? null);
    return { role: actor.role, actorId: actor.actorId,
      isStaff: this.#isStaff(actor), templates, installations,
      selected,
      reviewQueue: this.#isStaff(actor)
        ? this.listReviewQueue(actor).queue : [],
      writesFrozen: this.#frozen(),
      entitlementBound: this.entitlementBound(),
      storageBound: this.storageBound(),
      assetVerifyBound: this.assetVerifyBound(),
      applyBound: this.applyBound(), auditChain: false };
  }
  auditTrail(actor) {
    this.#staff(actor, "super_admin");
    // অডিটে বিষয়বস্তু নেই; grant-বাঁধা super_admin পুরো খাতা
    // দেখেন (পর্যালোচনা ভাড়াটে-সীমানা পেরিয়ে হয় বলে)।
    return { entries: clone(this.audit), total: this.audit.length,
      auditDropped: this.auditDropped, auditChain: false };
  }
  stats(actor) {
    this.#staff(actor, "ops_observer", "super_admin");
    const byTemplateStatus = {};
    for (const s of TEMPLATE_STATES) byTemplateStatus[s] = 0;
    for (const t of this.templates.values())
      byTemplateStatus[t.status]++;
    const byInstallationStatus = {};
    for (const s of INSTALLATION_STATES)
      byInstallationStatus[s] = 0;
    for (const i of this.installations.values())
      byInstallationStatus[i.status]++;
    return {
      templates: this.templates.size, byTemplateStatus,
      installations: this.installations.size,
      byInstallationStatus,
      reviewQueue: [...this.templates.values()]
        .reduce((n, t) => n + [...t.versions.values()]
          .filter((v) => v.state === "in_review").length, 0),
      entitlementBound: this.entitlementBound(),
      storageBound: this.storageBound(),
      assetVerifyBound: this.assetVerifyBound(),
      applyBound: this.applyBound(),
      writesFrozen: this.#frozen(), auditChain: false,
      customers: 0, revenue: 0, pilot: 0 };
  }
}
