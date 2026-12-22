// ধাপ ৯০১–৯০৫ কোম্পানি সাইট মূল প্রবাহ। স্মৃতিভিত্তিক রেফারেন্স সেবা:
// উৎপাদনে Map-এর জায়গায় টেবিল বসবে, অবস্থা-যন্ত্র ও অনুমতির নিয়মই
// চুক্তি। প্রতিষ্ঠানের পরিচিতি, সেবা, সম্মতিসহ দলের প্রকাশ্য কার্ড,
// আড়াল-করা যোগাযোগ-তথ্য ও প্রমাণসহ দাবি খসড়া→পর্যালোচনা→প্রকাশ
// পথে যায়; খসড়া ও প্রকাশিত রূপ আলাদা। সৎ সীমা: storage, domain
// বা publish পোর্ট অসংযুক্ত/অস্বীকার/ব্যর্থ/অমিল হলে প্রকাশ
// publish_pending থাকে — প্রকাশিত বা domain-যুক্ত বলে দাবি হয় না।
// প্রমাণ ছাড়া অর্জন/সনদ/গ্রাহক-সংখ্যা/প্রশংসাপত্র, সম্মতি ছাড়া
// সদস্য এবং ব্যক্তিগত ফোন/ইমেইল প্রকাশ্য রূপে ঢুকতেই পারে না।
// অন্য ভাড়াটের সাইট ব্যবস্থাপনার সব পথে NOT_FOUND; খসড়া
// অনুমানযোগ্য slug-এ জনসমক্ষে খোলে না।
import { createHash } from "node:crypto";
import { fail } from "./errors.js";

// ভূমিকা শুধু ভাড়াটে-সদস্যপদ থেকে (খণ্ডের site.admin/site.editor
// এখানে tenant_admin/editor)। কর্মী ভূমিকা staffGrant থাকলেও denied।
export const COMPANY_ROLES = Object.freeze([
  "tenant_admin", "editor", "viewer",
]);
export const SITE_STATES = Object.freeze([
  "draft", "in_review", "publish_pending", "published", "withdrawn",
]);
export const VISIBILITIES = Object.freeze(["public", "hidden"]);
export const CLAIM_KINDS = Object.freeze([
  "achievement", "certificate", "customer_count", "testimonial",
]);
export const CHANNEL_TYPES = Object.freeze([
  "email", "phone", "address", "messaging",
]);
export const RESERVED_SLUGS = Object.freeze([
  "admin", "api", "login", "logout", "register", "account",
  "settings", "dashboard", "preview", "draft", "publish",
  "screen", "audit", "stats", "public", "company", "company-site",
]);

const FORBIDDEN_BODY = ["tenantId", "tenant_id", "actorId", "actor_id",
  "role", "staffGrant", "isAdmin", "superAdmin", "status", "state",
  "reviewStatus", "published", "publicVisible", "publicationRef",
  "domainRef", "domain", "customDomain", "publishedRevision",
  "pendingRevision", "currentRevision", "contentHash", "hash",
  "createdBy", "publishedBy", "reviewedBy", "onBehalfOf",
  "auditChain", "writesEnabled", "killSwitch", "publishPortBound",
  "domainPortBound", "storagePortBound", "contactPortBound",
  "customerCount", "customers", "revenue", "pilot", "viewCount",
  "visitorCount", "phone", "privatePhone", "personalPhone",
  "personalEmail", "verified", "certified"];
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const SLUG_RE = /^[a-z][a-z0-9-]{2,63}$/;
const ITEM_ID_RE = /^[a-z][a-z0-9_-]{1,63}$/;
const REF_RE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{2,255}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const MARKUP_RE = /<[^>]*>|javascript:|data:text\/html|on\w+\s*=|https?:\/\/|www\./i;
const SECRET_RE = /(password\s*[:=]|passwd\s*[:=]|api[_-]?key\s*[:=]|bearer\s+[A-Za-z0-9]|private[_-]?key|-----BEGIN|token\s*[:=])/i;
const isText = (v, min, max) =>
  typeof v === "string" && v.trim().length >= min && v.length <= max
  && !/[\u0000-\u001f]/.test(v);
const digest = (v) => createHash("sha256")
  .update(JSON.stringify(v)).digest("hex");

export class CompanySiteService {
  // storagePort: async ({tenantId, fileId}) => {verified:true,
  // fileId, tenantId, sizeBytes} — লোগো/ছবি নিজের ভাড়াটের
  // ভান্ডারে আছে কিনা যাচাইয়ের একমাত্র পথ।
  // domainPort: async ({tenantId, slug, revision, contentHash}) =>
  // {domainBound:true, domainRef, slug, revision, contentHash} —
  // slug-এর domain-সংযোগ নিশ্চিত করার একমাত্র পথ।
  // publishPort: async ({tenantId, slug, revision, contentHash}) =>
  // {published:true, publicationRef, slug, revision, contentHash}।
  // contactPort: async ({tenantId, slug, messageId}) =>
  // {notified:true, notificationRef, messageId} — ইনবক্সে জমা
  // বার্তার বিজ্ঞপ্তি; অসংযুক্ত হলে বিজ্ঞপ্তি pending, বার্তা জমাই
  // থাকে, পৌঁছেছে বলে ভুয়া দাবি হয় না।
  constructor({ writesEnabled = true, killSwitch = null,
    publishPort = null, domainPort = null, storagePort = null,
    contactPort = null, portTimeoutMs = 5000,
    maxSitesPerTenant = 20, maxServicesPerSite = 100,
    maxTeamPerSite = 100, maxChannelsPerSite = 20,
    maxClaimsPerSite = 50, maxRevisionsPerSite = 200,
    maxMessagesPerSite = 1000, maxImageBytes = 5 * 1024 * 1024,
    maxAuditRows = 5000 } = {}) {
    this.writesEnabled = writesEnabled;
    this.killSwitch = killSwitch;
    this.publishPort = publishPort;
    this.domainPort = domainPort;
    this.storagePort = storagePort;
    this.contactPort = contactPort;
    this.portTimeoutMs = portTimeoutMs;
    this.maxSitesPerTenant = maxSitesPerTenant;
    this.maxServicesPerSite = maxServicesPerSite;
    this.maxTeamPerSite = maxTeamPerSite;
    this.maxChannelsPerSite = maxChannelsPerSite;
    this.maxClaimsPerSite = maxClaimsPerSite;
    this.maxRevisionsPerSite = maxRevisionsPerSite;
    this.maxMessagesPerSite = maxMessagesPerSite;
    this.maxImageBytes = maxImageBytes;
    this.maxAuditRows = maxAuditRows;
    this.sites = new Map(); // `${tenantId}\0${slug}` -> record
    this.audit = []; this.auditDropped = 0; this.seq = 0;
  }
  #actor(actor) {
    if (!actor || !ID_RE.test(actor.tenantId ?? "")
      || !ID_RE.test(actor.actorId ?? "")
      || !COMPANY_ROLES.includes(actor.role)) fail("FORBIDDEN", 403);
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
      try { return this.killSwitch.isEnabled("company_site") === false; }
      catch { return true; }
    }
    return false;
  }
  #writable() { if (this.#frozen()) fail("MODULE_DISABLED", 503); }
  isFrozen() { return this.#frozen(); }
  publishPortBound() { return typeof this.publishPort === "function"; }
  domainPortBound() { return typeof this.domainPort === "function"; }
  storagePortBound() { return typeof this.storagePort === "function"; }
  contactPortBound() { return typeof this.contactPort === "function"; }
  #audit(actor, action, targetId, outcome = "ok") {
    // অডিটে শুধু কাজ ও slug; পরিচিতি/বার্তা/যোগাযোগ-তথ্য নয়।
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
  #site(actor, slug) {
    // অন্য ভাড়াটের সাইট এই ভাড়াটের কাছে নেই বলেই উত্তর।
    const rec = typeof slug === "string"
      ? this.sites.get(`${actor.tenantId}\0${slug}`) : undefined;
    if (!rec) fail("NOT_FOUND", 404);
    return rec;
  }
  #managerSite(actor, slug) {
    const rec = this.#site(actor, slug);
    if (actor.role === "viewer") fail("NOT_FOUND", 404);
    return rec;
  }
  #expected(rec, body) {
    if (body.expectedRevision !== undefined
      && body.expectedRevision !== rec.revision)
      fail("REVISION_CONFLICT", 409);
  }
  #image(fileId, sizeBytes, required = false) {
    if (fileId === undefined || fileId === null) {
      if (required) fail("VALIDATION");
      return { fileId: null, sizeBytes: null };
    }
    if (typeof fileId !== "string" || !REF_RE.test(fileId)
      || MARKUP_RE.test(fileId)) fail("VALIDATION");
    if (!Number.isInteger(sizeBytes) || sizeBytes < 1)
      fail("VALIDATION");
    if (sizeBytes > this.maxImageBytes) fail("IMAGE_TOO_LARGE", 422);
    return { fileId, sizeBytes };
  }
  #profile(body, base = null) {
    const pick = (k) => body[k] !== undefined ? body[k] : base?.[k];
    const logo = body.logoFileId !== undefined
      || body.logoSizeBytes !== undefined
      ? this.#image(body.logoFileId, body.logoSizeBytes)
      : { fileId: base?.logoFileId ?? null,
          sizeBytes: base?.logoSizeBytes ?? null };
    const foundedYear = pick("foundedYear") ?? null;
    if (foundedYear !== null
      && (!Number.isInteger(foundedYear)
        || foundedYear < 1800 || foundedYear > 2100))
      fail("VALIDATION");
    return {
      displayNameBn: this.#plain(pick("displayNameBn"), 2, 200),
      displayNameEn: this.#plain(pick("displayNameEn"), 2, 200),
      taglineBn: this.#plain(pick("taglineBn"), 3, 300),
      taglineEn: this.#plain(pick("taglineEn"), 3, 300),
      aboutBn: this.#plain(pick("aboutBn"), 10, 5000),
      aboutEn: this.#plain(pick("aboutEn"), 10, 5000),
      foundedYear,
      logoFileId: logo.fileId, logoSizeBytes: logo.sizeBytes,
    };
  }
  #service(body) {
    if (!ITEM_ID_RE.test(body.serviceId ?? "")) fail("VALIDATION");
    const visibility = body.visibility ?? "public";
    if (!VISIBILITIES.includes(visibility)) fail("VALIDATION");
    const sortOrder = body.sortOrder ?? 0;
    if (!Number.isInteger(sortOrder) || sortOrder < 0
      || sortOrder > 10000) fail("VALIDATION");
    return { serviceId: body.serviceId, visibility, sortOrder,
      titleBn: this.#plain(body.titleBn, 2, 200),
      titleEn: this.#plain(body.titleEn, 2, 200),
      summaryBn: this.#plain(body.summaryBn, 3, 500),
      summaryEn: this.#plain(body.summaryEn, 3, 500),
      bodyBn: this.#plain(body.bodyBn, 10, 5000),
      bodyEn: this.#plain(body.bodyEn, 10, 5000) };
  }
  #teamMember(body) {
    if (!ITEM_ID_RE.test(body.memberId ?? "")) fail("VALIDATION");
    const visibility = body.visibility ?? "hidden";
    if (!VISIBILITIES.includes(visibility)) fail("VALIDATION");
    if (typeof body.consentFlag !== "boolean") fail("VALIDATION");
    if (visibility === "public" && body.consentFlag !== true)
      fail("CONSENT_REQUIRED", 422);
    const photo = this.#image(body.photoFileId, body.photoSizeBytes);
    return { memberId: body.memberId, visibility,
      consentFlag: body.consentFlag,
      personNameBn: this.#plain(body.personNameBn, 2, 200),
      personNameEn: this.#plain(body.personNameEn, 2, 200),
      roleTitleBn: this.#plain(body.roleTitleBn, 2, 200),
      roleTitleEn: this.#plain(body.roleTitleEn, 2, 200),
      bioBn: this.#plain(body.bioBn, 3, 2000),
      bioEn: this.#plain(body.bioEn, 3, 2000),
      photoFileId: photo.fileId, photoSizeBytes: photo.sizeBytes };
  }
  #channel(body) {
    if (!ITEM_ID_RE.test(body.channelId ?? "")) fail("VALIDATION");
    if (!CHANNEL_TYPES.includes(body.channelType)) fail("VALIDATION");
    if (typeof body.isPublic !== "boolean") fail("VALIDATION");
    const valueMasked = this.#plain(body.valueMasked, 3, 300);
    // শুধু আড়াল করা মান: তারকা/বুলেট ছাড়া ফোন-ইমেইল-আকারের
    // মান ব্যক্তিগত তথ্য বলে প্রত্যাখ্যান।
    if (!/[*•]/.test(valueMasked)) fail("PRIVATE_CONTACT", 422);
    return { channelId: body.channelId,
      channelType: body.channelType, isPublic: body.isPublic,
      labelBn: this.#plain(body.labelBn, 2, 200),
      labelEn: this.#plain(body.labelEn, 2, 200),
      valueMasked };
  }
  #claim(body) {
    if (!ITEM_ID_RE.test(body.claimId ?? "")) fail("VALIDATION");
    if (!CLAIM_KINDS.includes(body.kind)) fail("VALIDATION");
    const visibility = body.visibility ?? "hidden";
    if (!VISIBILITIES.includes(visibility)) fail("VALIDATION");
    let evidenceRef = body.evidenceRef ?? null;
    if (evidenceRef !== null
      && (typeof evidenceRef !== "string" || !REF_RE.test(evidenceRef)
        || MARKUP_RE.test(evidenceRef))) fail("VALIDATION");
    if (visibility === "public" && !evidenceRef)
      fail("CLAIM_EVIDENCE_REQUIRED", 422);
    return { claimId: body.claimId, kind: body.kind, visibility,
      evidenceRef,
      textBn: this.#plain(body.textBn, 3, 1000),
      textEn: this.#plain(body.textEn, 3, 1000) };
  }
  #draftOf(rec) {
    return structuredClone({ profile: rec.profile,
      services: rec.services, team: rec.team,
      channels: rec.channels, claims: rec.claims });
  }
  // সংরক্ষিত খসড়া আবার পুরো যাচাই (জমা/প্রকাশ/ফেরায়): সম্মতি,
  // প্রমাণ, আড়াল-করা যোগাযোগ ও সাধারণ-লেখা নিয়ম আবার ধরা পড়ে।
  #validateDraft(draft) {
    this.#profile(draft.profile);
    for (const s of draft.services) this.#service(s);
    for (const m of draft.team) this.#teamMember({
      ...m, photoFileId: m.photoFileId ?? undefined,
      photoSizeBytes: m.photoSizeBytes ?? undefined });
    for (const c of draft.channels) this.#channel(c);
    for (const c of draft.claims) this.#claim(c);
  }
  #publishable(rec) {
    this.#validateDraft(this.#draftOf(rec));
    if (!rec.profile.logoFileId) fail("LOGO_REQUIRED", 422);
    if (!rec.services.some((s) => s.visibility === "public"))
      fail("EMPTY_SERVICES", 422);
  }
  #publicSnapshot(rec) {
    return {
      slug: rec.slug, publishedRevision: rec.contentRevision,
      profile: structuredClone(rec.profile),
      services: structuredClone(rec.services
        .filter((s) => s.visibility === "public")
        .sort((a, b) => a.sortOrder - b.sortOrder
          || a.serviceId.localeCompare(b.serviceId))),
      team: structuredClone(rec.team.filter(
        (m) => m.visibility === "public" && m.consentFlag === true)),
      channels: structuredClone(rec.channels.filter(
        (c) => c.isPublic === true)),
      claims: structuredClone(rec.claims.filter(
        (c) => c.visibility === "public" && c.evidenceRef)),
    };
  }
  #commit(actor, rec, note) {
    if (rec.revisions.length >= this.maxRevisionsPerSite)
      fail("LIMIT_REACHED", 409);
    rec.revision++; rec.contentRevision++;
    rec.revisions.push({ revision: rec.contentRevision,
      editedBy: actor.actorId, note,
      snapshot: this.#draftOf(rec) });
    rec.lastEditedBy = actor.actorId;
    // খসড়া বদলালে আগের পর্যালোচনা/pending দাবি নতুন লেখার নয়।
    if (rec.reviewStatus === "in_review") {
      rec.reviewStatus = "none";
      if (rec.status === "in_review")
        rec.status = rec.publishedRevision !== null
          ? "published" : "draft";
    }
    if (rec.pendingRevision !== null
      && rec.pendingRevision !== rec.contentRevision) {
      rec.pendingRevision = null;
      rec.publicationStatus = rec.publishedRevision !== null
        ? "published" : "not_published";
      if (rec.status === "publish_pending") rec.status = "draft";
    }
  }
  #view(rec) {
    return {
      slug: rec.slug, siteId: rec.slug, status: rec.status,
      reviewStatus: rec.reviewStatus,
      profile: structuredClone(rec.profile),
      services: structuredClone(rec.services),
      team: structuredClone(rec.team),
      channels: structuredClone(rec.channels),
      claims: structuredClone(rec.claims),
      serviceCount: rec.services.length,
      publicServiceCount: rec.services.filter(
        (s) => s.visibility === "public").length,
      teamCount: rec.team.length,
      publicTeamCount: rec.team.filter(
        (m) => m.visibility === "public" && m.consentFlag).length,
      messageCount: rec.messages.length,
      unreadMessageCount: rec.messages.filter(
        (m) => m.readStatus === "unread").length,
      createdBy: rec.createdBy, lastEditedBy: rec.lastEditedBy,
      reviewedBy: rec.reviewedBy,
      revision: rec.revision, contentRevision: rec.contentRevision,
      publishedRevision: rec.publishedRevision,
      pendingRevision: rec.pendingRevision,
      publicationStatus: rec.publicationStatus,
      publicationRef: rec.publicationRef,
      domainRef: rec.domainRef,
      hasUnpublishedChanges: rec.publishedRevision !== null
        && rec.publishedRevision !== rec.contentRevision,
      revisions: rec.revisions.map((r) => ({
        revision: r.revision, editedBy: r.editedBy, note: r.note })),
      publishPortBound: this.publishPortBound(),
      domainPortBound: this.domainPortBound(),
      storagePortBound: this.storagePortBound(),
      contactPortBound: this.contactPortBound(),
      auditChain: false,
    };
  }
  #summary(rec) {
    const v = this.#view(rec);
    delete v.services; delete v.team; delete v.channels;
    delete v.claims; delete v.revisions;
    return v;
  }

  // ---- সাইট তৈরি: slug সব ভাড়াটে জুড়ে অনন্য (খণ্ডের দ্বন্দ্ব-বার্তা) ----
  createSite(actor, body = {}) {
    this.#role(actor, "tenant_admin");
    this.#body(body, ["slug", "displayNameBn", "displayNameEn",
      "taglineBn", "taglineEn", "aboutBn", "aboutEn", "foundedYear",
      "logoFileId", "logoSizeBytes"]);
    this.#writable();
    if (!SLUG_RE.test(body.slug ?? "")) fail("VALIDATION");
    if (RESERVED_SLUGS.includes(body.slug)) fail("SLUG_RESERVED", 422);
    const profile = this.#profile(body);
    const clash = [...this.sites.values()]
      .find((s) => s.slug === body.slug);
    if (clash) {
      const same = clash.tenantId === actor.tenantId
        && digest(profile) === digest(clash.profile);
      if (!same) fail("SLUG_EXISTS", 409);
      return { ...this.#view(clash), alreadyExists: true };
    }
    const own = [...this.sites.values()]
      .filter((s) => s.tenantId === actor.tenantId).length;
    if (own >= this.maxSitesPerTenant) fail("LIMIT_REACHED", 409);
    const rec = { tenantId: actor.tenantId, slug: body.slug, profile,
      services: [], team: [], channels: [], claims: [],
      messages: [], messageSeq: 0,
      status: "draft", reviewStatus: "none",
      createdBy: actor.actorId, lastEditedBy: actor.actorId,
      reviewedBy: null, revision: 1, contentRevision: 1,
      revisions: [], publishedRevision: null, pendingRevision: null,
      publicationStatus: "not_published", publicationRef: null,
      domainRef: null, publishedSnapshot: null };
    rec.revisions.push({ revision: 1, editedBy: actor.actorId,
      note: "created", snapshot: this.#draftOf(rec) });
    this.sites.set(`${actor.tenantId}\0${body.slug}`, rec);
    this.#audit(actor, "company_site.site_created", rec.slug);
    return { ...this.#view(rec), alreadyExists: false };
  }
  listSites(actor) {
    this.#actor(actor);
    const visible = [...this.sites.values()]
      .filter((s) => s.tenantId === actor.tenantId)
      .filter((s) => actor.role !== "viewer"
        || (s.publishedRevision !== null && s.status !== "withdrawn"))
      .sort((a, b) => a.slug.localeCompare(b.slug))
      .map((s) => this.#summary(s));
    return { sites: visible, total: visible.length,
      publishPortBound: this.publishPortBound(),
      domainPortBound: this.domainPortBound(),
      auditChain: false };
  }
  getSite(actor, slug) {
    this.#actor(actor);
    return this.#view(this.#managerSite(actor, slug));
  }
  updateSite(actor, slug, body = {}) {
    this.#role(actor, "tenant_admin", "editor");
    this.#body(body, ["displayNameBn", "displayNameEn", "taglineBn",
      "taglineEn", "aboutBn", "aboutEn", "foundedYear",
      "logoFileId", "logoSizeBytes", "expectedRevision"]);
    this.#writable();
    const rec = this.#site(actor, slug);
    if (rec.status === "withdrawn") fail("INVALID_STATE", 409);
    this.#expected(rec, body);
    const profile = this.#profile(body, rec.profile);
    if (digest(profile) === digest(rec.profile))
      return { ...this.#view(rec), alreadySaved: true };
    rec.profile = profile;
    this.#commit(actor, rec, "profile_updated");
    this.#audit(actor, "company_site.profile_updated", rec.slug);
    return { ...this.#view(rec), alreadySaved: false };
  }
  #upsert(actor, slug, body, allowed, kind, validate, limit) {
    this.#role(actor, "tenant_admin", "editor");
    this.#body(body, [...allowed, "expectedRevision"]);
    this.#writable();
    const rec = this.#site(actor, slug);
    if (rec.status === "withdrawn") fail("INVALID_STATE", 409);
    this.#expected(rec, body);
    const item = validate(body);
    const idKey = { services: "serviceId", team: "memberId",
      channels: "channelId", claims: "claimId" }[kind];
    const list = rec[kind];
    const idx = list.findIndex((i) => i[idKey] === item[idKey]);
    if (idx >= 0 && digest(list[idx]) === digest(item))
      return { ...this.#view(rec), alreadySaved: true };
    if (idx < 0 && list.length >= limit) fail("LIMIT_REACHED", 409);
    if (idx >= 0) list[idx] = item; else list.push(item);
    this.#commit(actor, rec, `${kind}_saved`);
    this.#audit(actor, `company_site.${kind}_saved`, rec.slug);
    return { ...this.#view(rec), alreadySaved: false };
  }
  saveService(actor, slug, body = {}) {
    return this.#upsert(actor, slug, body,
      ["serviceId", "titleBn", "titleEn", "summaryBn", "summaryEn",
        "bodyBn", "bodyEn", "sortOrder", "visibility"],
      "services", (b) => this.#service(b),
      this.maxServicesPerSite);
  }
  saveTeamMember(actor, slug, body = {}) {
    return this.#upsert(actor, slug, body,
      ["memberId", "personNameBn", "personNameEn", "roleTitleBn",
        "roleTitleEn", "bioBn", "bioEn", "photoFileId",
        "photoSizeBytes", "consentFlag", "visibility"],
      "team", (b) => this.#teamMember(b), this.maxTeamPerSite);
  }
  saveChannel(actor, slug, body = {}) {
    return this.#upsert(actor, slug, body,
      ["channelId", "channelType", "labelBn", "labelEn",
        "valueMasked", "isPublic"],
      "channels", (b) => this.#channel(b), this.maxChannelsPerSite);
  }
  saveClaim(actor, slug, body = {}) {
    return this.#upsert(actor, slug, body,
      ["claimId", "kind", "textBn", "textEn", "evidenceRef",
        "visibility"],
      "claims", (b) => this.#claim(b), this.maxClaimsPerSite);
  }
  // পূর্বদর্শন: খসড়া ও প্রকাশ্য-রূপ দুটোই, শুধু ব্যবস্থাপকের।
  preview(actor, slug, body = {}) {
    this.#role(actor, "tenant_admin", "editor");
    this.#body(body, ["viewport"]);
    const viewport = body.viewport ?? "mobile";
    if (!["mobile", "desktop"].includes(viewport)) fail("VALIDATION");
    const rec = this.#site(actor, slug);
    return { slug: rec.slug, viewport, status: rec.status,
      reviewStatus: rec.reviewStatus, revision: rec.revision,
      publishedRevision: rec.publishedRevision,
      draft: this.#draftOf(rec),
      publicPreview: this.#publicSnapshot(rec),
      auditChain: false };
  }
  submitSite(actor, slug, body = {}) {
    this.#role(actor, "tenant_admin", "editor");
    this.#body(body, ["expectedRevision"]);
    this.#writable();
    const rec = this.#site(actor, slug);
    if (rec.status === "withdrawn") fail("INVALID_STATE", 409);
    this.#publishable(rec);
    this.#expected(rec, body);
    if (rec.reviewStatus === "in_review")
      return { ...this.#view(rec), alreadySubmitted: true };
    rec.reviewStatus = "in_review";
    if (rec.publishedRevision === null) rec.status = "in_review";
    rec.revision++;
    this.#audit(actor, "company_site.site_submitted", rec.slug);
    return { ...this.#view(rec), alreadySubmitted: false };
  }
  // পরিবর্তন চাওয়া নিরাপত্তার পথ: বন্ধ অবস্থাতেও চলে।
  requestChanges(actor, slug, body = {}) {
    this.#role(actor, "tenant_admin");
    this.#body(body, ["reason"]);
    if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED");
    const rec = this.#site(actor, slug);
    if (rec.reviewStatus !== "in_review"
      && rec.pendingRevision === null) fail("INVALID_STATE", 409);
    rec.reviewStatus = "changes_requested";
    rec.reviewedBy = actor.actorId;
    rec.pendingRevision = null;
    rec.publicationStatus = rec.publishedRevision !== null
      ? "published" : "not_published";
    if (rec.status === "in_review" || rec.status === "publish_pending")
      rec.status = rec.publishedRevision !== null
        ? "published" : "draft";
    rec.revision++;
    this.#audit(actor, "company_site.changes_requested", rec.slug);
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
    const refs = new Map();
    refs.set(rec.profile.logoFileId, rec.profile.logoSizeBytes);
    for (const m of rec.team)
      if (m.visibility === "public" && m.photoFileId)
        refs.set(m.photoFileId, m.photoSizeBytes);
    if (!this.storagePortBound())
      return { ok: false, reason: "storage_unbound" };
    for (const [fileId, sizeBytes] of refs) {
      const result = await this.#callPort(this.storagePort,
        { tenantId: rec.tenantId, fileId });
      if (!result || result.verified !== true)
        return { ok: false, reason: "storage_declined" };
      if ((result.fileId !== undefined && result.fileId !== fileId)
        || (result.tenantId !== undefined
          && result.tenantId !== rec.tenantId)
        || (result.sizeBytes !== undefined
          && result.sizeBytes !== sizeBytes))
        return { ok: false, reason: "storage_mismatch" };
    }
    return { ok: true, reason: "storage_verified" };
  }
  // প্রকাশ শুধু tenant_admin-এর, পর্যালোচনার পর। storage, domain ও
  // publish — তিন পোর্টই মিলিয়ে নিশ্চিত না করলে publish_pending;
  // আগে প্রকাশিত থাকলে পুরোনো প্রকাশ্য রূপই জনসমক্ষে থাকে।
  async publishSite(actor, slug, body = {}) {
    this.#role(actor, "tenant_admin");
    this.#body(body, ["expectedRevision"]);
    this.#writable();
    const rec = this.#site(actor, slug);
    if (rec.status === "withdrawn") fail("INVALID_STATE", 409);
    if (rec.publishedRevision === rec.contentRevision
      && rec.pendingRevision === null)
      return { ...this.#view(rec), alreadyPublished: true };
    if (rec.reviewStatus !== "in_review"
      && rec.pendingRevision !== rec.contentRevision)
      fail("INVALID_STATE", 409);
    this.#publishable(rec);
    this.#expected(rec, body);
    const revision = rec.contentRevision;
    const startRevision = rec.revision;
    const snapshot = this.#publicSnapshot(rec);
    const contentHash = digest(snapshot);
    let verdict = await this.#storageVerdict(rec);
    let domainRef = null; let publicationRef = null;
    if (verdict.ok) {
      if (!this.domainPortBound()) {
        verdict = { ok: false, reason: "domain_unbound" };
      } else {
        const result = await this.#callPort(this.domainPort, {
          tenantId: rec.tenantId, slug: rec.slug, revision,
          contentHash });
        if (!result || result.domainBound !== true) {
          verdict = { ok: false, reason: "domain_declined" };
        } else if ((result.slug !== undefined
            && result.slug !== rec.slug)
          || (result.revision !== undefined
            && result.revision !== revision)
          || (result.contentHash !== undefined
            && result.contentHash !== contentHash)
          || typeof result.domainRef !== "string"
          || result.domainRef.trim().length < 3) {
          verdict = { ok: false, reason: "domain_mismatch" };
        } else {
          domainRef = result.domainRef.slice(0, 255);
        }
      }
    }
    if (verdict.ok) {
      if (!this.publishPortBound()) {
        verdict = { ok: false, reason: "port_unbound" };
      } else {
        const result = await this.#callPort(this.publishPort, {
          tenantId: rec.tenantId, slug: rec.slug, revision,
          contentHash });
        if (!result || result.published !== true) {
          verdict = { ok: false, reason: "port_declined" };
        } else if ((result.slug !== undefined
            && result.slug !== rec.slug)
          || (result.revision !== undefined
            && result.revision !== revision)
          || (result.contentHash !== undefined
            && result.contentHash !== contentHash)
          || typeof result.publicationRef !== "string"
          || result.publicationRef.trim().length < 3) {
          verdict = { ok: false, reason: "port_mismatch" };
        } else {
          publicationRef = result.publicationRef.slice(0, 255);
        }
      }
    }
    // পোর্ট চলাকালে খসড়া বদলে গেলে পুরোনো রূপ প্রকাশ নয়।
    if (rec.revision !== startRevision || rec.status === "withdrawn")
      verdict = { ok: false, reason: "revision_changed" };
    rec.reviewedBy = actor.actorId;
    rec.revision++;
    if (verdict.ok) {
      rec.publishedRevision = revision;
      rec.publishedSnapshot = snapshot;
      rec.pendingRevision = null;
      rec.status = "published";
      rec.reviewStatus = "none";
      rec.publicationStatus = "published";
      rec.publicationRef = publicationRef;
      rec.domainRef = domainRef;
    } else {
      rec.pendingRevision = revision;
      rec.publicationStatus = `pending_${verdict.reason}`;
      rec.status = rec.publishedRevision !== null
        ? "published" : "publish_pending";
      if (rec.publishedRevision === null) {
        rec.publicationRef = null; rec.domainRef = null;
      }
    }
    this.#audit(actor, verdict.ok
      ? "company_site.site_published"
      : "company_site.site_publish_pending",
    rec.slug, verdict.ok ? "ok" : "pending");
    return { ...this.#view(rec), alreadyPublished: false };
  }
  // আগের সংস্করণে ফেরা: নতুন সংস্করণ হিসেবে খসড়ায় বসে, ইতিহাস
  // মোছে না, প্রকাশ্য রূপ বদলায় না।
  rollback(actor, slug, body = {}) {
    this.#role(actor, "tenant_admin", "editor");
    this.#body(body, ["revision", "expectedRevision"]);
    this.#writable();
    const rec = this.#site(actor, slug);
    if (rec.status === "withdrawn") fail("INVALID_STATE", 409);
    if (!Number.isInteger(body.revision)) fail("VALIDATION");
    const target = rec.revisions.find(
      (r) => r.revision === body.revision);
    if (!target) fail("NOT_FOUND", 404);
    this.#expected(rec, body);
    try { this.#validateDraft(structuredClone(target.snapshot)); }
    catch { fail("BROKEN_REVISION", 422); }
    if (digest(target.snapshot) === digest(this.#draftOf(rec)))
      return { ...this.#view(rec), alreadyCurrent: true };
    const draft = structuredClone(target.snapshot);
    rec.profile = draft.profile; rec.services = draft.services;
    rec.team = draft.team; rec.channels = draft.channels;
    rec.claims = draft.claims;
    this.#commit(actor, rec, "rolled_back");
    this.#audit(actor, "company_site.site_rolled_back", rec.slug);
    return { ...this.#view(rec), alreadyCurrent: false,
      rolledBackFrom: body.revision };
  }
  // প্রত্যাহার বন্ধ অবস্থা/kill-switch-এও চলে; মোছার পদ্ধতি নেই।
  withdrawSite(actor, slug, body = {}) {
    this.#role(actor, "tenant_admin");
    this.#body(body, ["reason"]);
    if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED");
    const rec = this.#site(actor, slug);
    if (rec.status === "withdrawn")
      return { ...this.#view(rec), alreadyWithdrawn: true };
    rec.status = "withdrawn";
    rec.reviewStatus = "none";
    rec.pendingRevision = null;
    rec.publicationStatus = "withdrawn";
    rec.publicationRef = null;
    rec.domainRef = null;
    rec.revision++;
    this.#audit(actor, "company_site.site_withdrawn", rec.slug);
    return { ...this.#view(rec), alreadyWithdrawn: false };
  }
  // প্রকাশ্য রূপ: শুধু প্রকাশিত snapshot; খসড়া/pending/প্রত্যাহার
  // জনসমক্ষে অস্তিত্বহীন। ভাড়াটে-চিহ্ন উত্তরে যায় না।
  getPublicSite(slug) {
    const rec = typeof slug === "string"
      ? [...this.sites.values()].find((s) => s.slug === slug)
      : undefined;
    if (!rec || rec.publishedSnapshot === null
      || rec.status === "withdrawn") fail("NOT_FOUND", 404);
    return { ...structuredClone(rec.publishedSnapshot),
      publicVisible: true, auditChain: false };
  }
  // যোগাযোগ ফরম: শুধু প্রকাশিত সাইটে; বার্তা ইনবক্সে জমা হয়,
  // বিজ্ঞপ্তি পোর্ট নিশ্চিত না করলে notification pending থাকে।
  // sourceRef হোস্টের দেওয়া উৎস-চিহ্ন (দেহ থেকে নয়), স্প্যাম-সীমায়।
  async submitContact(slug, body = {}, sourceRef = null) {
    this.#body(body, ["senderName", "senderEmail", "subject",
      "message", "idempotencyKey", "honeypot"]);
    this.#writable();
    const rec = typeof slug === "string"
      ? [...this.sites.values()].find((s) => s.slug === slug)
      : undefined;
    if (!rec || rec.publishedSnapshot === null
      || rec.status === "withdrawn") fail("NOT_FOUND", 404);
    if (body.honeypot !== undefined && body.honeypot !== "")
      fail("SPAM_REJECTED", 422);
    const senderName = this.#plain(body.senderName, 2, 200);
    if (!isText(body.senderEmail, 3, 320)
      || !EMAIL_RE.test(body.senderEmail.trim()))
      fail("VALIDATION");
    const senderEmail = body.senderEmail.trim().toLowerCase();
    const subject = this.#plain(body.subject, 2, 300);
    const message = this.#plain(body.message, 3, 5000);
    if (!ID_RE.test(body.idempotencyKey ?? "")) fail("VALIDATION");
    const prior = rec.messages.find(
      (m) => m.idempotencyKey === body.idempotencyKey);
    if (prior) {
      if (prior.senderEmail !== senderEmail
        || prior.subject !== subject || prior.message !== message)
        fail("VALIDATION");
      return { messageId: prior.messageId, slug: rec.slug,
        messageStatus: prior.messageStatus,
        notificationStatus: prior.notificationStatus,
        alreadyStored: true, auditChain: false };
    }
    const sameSender = rec.messages.filter(
      (m) => m.senderEmail === senderEmail
        && m.message === message).length;
    if (sameSender >= 3) fail("SPAM_REJECTED", 422);
    if (sourceRef !== null && rec.messages.filter(
      (m) => m.sourceRef === sourceRef).length >= 20)
      fail("SPAM_REJECTED", 422);
    if (rec.messages.length >= this.maxMessagesPerSite)
      fail("LIMIT_REACHED", 409);
    const entry = {
      messageId: `msg-${++rec.messageSeq}`,
      idempotencyKey: body.idempotencyKey,
      senderName, senderEmail, subject, message,
      sourceRef: typeof sourceRef === "string"
        ? sourceRef.slice(0, 128) : null,
      messageStatus: "stored_in_inbox",
      notificationStatus: "pending_port_unbound",
      notificationRef: null, readStatus: "unread",
    };
    rec.messages.push(entry);
    if (this.contactPortBound()) {
      const result = await this.#callPort(this.contactPort, {
        tenantId: rec.tenantId, slug: rec.slug,
        messageId: entry.messageId });
      if (result && result.notified === true
        && (result.messageId === undefined
          || result.messageId === entry.messageId)
        && typeof result.notificationRef === "string"
        && result.notificationRef.trim().length >= 3) {
        entry.notificationStatus = "notified";
        entry.notificationRef = result.notificationRef.slice(0, 255);
      } else {
        entry.notificationStatus = result
          ? "pending_port_declined" : "pending_port_failed";
      }
    }
    this.#audit({ tenantId: rec.tenantId, actorId: "public-contact",
      role: "viewer" }, "company_site.contact_stored", rec.slug,
    entry.notificationStatus === "notified" ? "ok" : "pending");
    return { messageId: entry.messageId, slug: rec.slug,
      messageStatus: entry.messageStatus,
      notificationStatus: entry.notificationStatus,
      alreadyStored: false, auditChain: false };
  }
  listMessages(actor, slug) {
    this.#role(actor, "tenant_admin", "editor");
    const rec = this.#site(actor, slug);
    return { slug: rec.slug,
      messages: structuredClone(rec.messages.map((m) => ({
        messageId: m.messageId, senderName: m.senderName,
        senderEmail: m.senderEmail, subject: m.subject,
        message: m.message, messageStatus: m.messageStatus,
        notificationStatus: m.notificationStatus,
        readStatus: m.readStatus }))),
      total: rec.messages.length, auditChain: false };
  }
  markMessageRead(actor, slug, messageId) {
    this.#role(actor, "tenant_admin", "editor");
    const rec = this.#site(actor, slug);
    const entry = rec.messages.find((m) => m.messageId === messageId);
    if (!entry) fail("NOT_FOUND", 404);
    const alreadyRead = entry.readStatus === "read";
    entry.readStatus = "read";
    return { messageId: entry.messageId, readStatus: "read",
      alreadyRead, auditChain: false };
  }

  screenData(actor, slug = null) {
    this.#actor(actor);
    const list = this.listSites(actor);
    const first = slug ?? list.sites.find(
      (s) => actor.role !== "viewer")?.slug ?? null;
    const site = first && actor.role !== "viewer"
      ? this.getSite(actor, first) : null;
    return { role: actor.role, actorId: actor.actorId,
      sites: list.sites, site, writesFrozen: this.#frozen(),
      publishPortBound: this.publishPortBound(),
      domainPortBound: this.domainPortBound(),
      storagePortBound: this.storagePortBound(),
      contactPortBound: this.contactPortBound(),
      auditChain: false };
  }
  auditTrail(actor) {
    this.#role(actor, "tenant_admin");
    const own = this.audit.filter(
      (e) => e.tenantId === actor.tenantId);
    return { entries: structuredClone(own),
      total: own.length, auditDropped: this.auditDropped,
      auditChain: false };
  }
  stats(actor) {
    this.#role(actor, "tenant_admin");
    const own = [...this.sites.values()]
      .filter((s) => s.tenantId === actor.tenantId);
    const byStatus = {};
    for (const s of SITE_STATES) byStatus[s] = 0;
    for (const s of own) byStatus[s.status]++;
    return { sites: own.length, byStatus,
      revisions: own.reduce((n, s) => n + s.revisions.length, 0),
      published: own.filter((s) => s.publishedRevision !== null
        && s.status !== "withdrawn").length,
      publishPending: own.filter(
        (s) => s.pendingRevision !== null).length,
      messages: own.reduce((n, s) => n + s.messages.length, 0),
      publishPortBound: this.publishPortBound(),
      domainPortBound: this.domainPortBound(),
      storagePortBound: this.storagePortBound(),
      contactPortBound: this.contactPortBound(),
      writesFrozen: this.#frozen(), auditChain: false,
      customers: 0, revenue: 0, pilot: 0 };
  }
}
