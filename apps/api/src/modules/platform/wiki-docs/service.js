// ধাপ ৯৩৬–৯৪০ উইকি ডকস মূল প্রবাহ। স্মৃতিভিত্তিক রেফারেন্স সেবা:
// উৎপাদনে Map-এর জায়গায় টেবিল বসবে, অবস্থা-যন্ত্র ও অনুমতির
// নিয়মই চুক্তি। দল বা সম্প্রদায়ের জ্ঞান পৃষ্ঠা আকারে: স্পেস,
// শ্রেণিবদ্ধ পৃষ্ঠা, যোগ-মাত্র সংস্করণ ইতিহাস (কে বদলালো জানা
// যায়, ভুল হলে আগের সংস্করণে ফেরা নতুন সংস্করণ হিসেবে),
// ভেতরের সংযোগ ও ভাঙা সংযোগের সৎ প্রতিবেদন, খোঁজা, সম্পাদনার
// অনুমতি স্তর এবং আলোচনা নয় — সংশোধন প্রস্তাবের পথ। অন্যের
// লেখা কৃতিত্ব ছাড়া নিজের বলে চালানো যায় না; অবদানকারী শুধু
// আসল সংস্করণ থেকে গোনা হয়, ভুয়া অবদানকারীর ক্ষেত্রই নেই।
// সৎ সীমা: প্রকাশ-পোর্ট (publishPort) অসংযুক্ত থাকলে পৃষ্ঠা
// publish_pending — জনসমক্ষে প্রকাশিত বলে দাবি নয়, তবে
// অনুমতিপ্রাপ্ত সদস্যের ভেতরের পড়া চলতে পারে। গোপন স্পেসের
// অস্তিত্ব অনুমতিহীনের কাছে ফাঁস হয় না (NOT_FOUND); অন্য
// ভাড়াটের স্পেস/পৃষ্ঠা/প্রস্তাব সব পথে NOT_FOUND।
import { createHash } from "node:crypto";
import { fail } from "./errors.js";

// ভূমিকা শুধু ভাড়াটে-সদস্যপদ থেকে: tenant_admin খণ্ডের স্পেস
// মালিক, editor খণ্ডের wiki.editor, member পাঠক ও প্রস্তাবক
// (wiki.viewer)। কর্মী ভূমিকা staffGrant থাকলেও denied।
export const WIKI_ROLES = Object.freeze([
  "tenant_admin", "editor", "member",
]);
export const SPACE_VISIBILITIES = Object.freeze([
  "private", "members", "public",
]);
export const EDIT_POLICIES = Object.freeze(["editors", "members"]);
export const SPACE_STATES = Object.freeze(["active", "withdrawn"]);
export const PAGE_STATES = Object.freeze([
  "active", "publish_pending", "published", "withdrawn",
]);
export const PROPOSAL_STATES = Object.freeze([
  "pending", "approved", "rejected", "withdrawn",
]);

const FORBIDDEN_BODY = ["tenantId", "tenant_id", "actorId", "actor_id",
  "role", "staffGrant", "isAdmin", "superAdmin", "status", "state",
  "published", "publicVisible", "publicationRef", "contentHash",
  "hash", "authorId", "proposerId", "reviewedBy", "approvedBy",
  "createdBy", "editedBy", "onBehalfOf", "auditChain",
  "writesEnabled", "killSwitch", "publishPortBound", "revision",
  "revisionNo", "currentRevisionId", "seq", "pageId", "spaceId",
  "proposalId", "redirectedFrom",
  // ভুয়া অবদানকারী, আলোচনা ও অন্যের লেখা টানার পথই নেই।
  "contributors", "contributorCount", "contributorIds", "views",
  "viewCount", "likes", "likeCount", "popularity", "score",
  "ranking", "comments", "discussion", "importedFrom",
  "copiedFrom", "sourceUrl", "originalAuthor", "history",
  "deleteHistory", "rewriteHistory", "publishedAt", "createdAt",
  "updatedAt"];
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const SLUG_RE = /^[a-z][a-z0-9-]{2,127}$/;
const MARKUP_RE = /<[^>]*>|javascript:|on\w+\s*=|https?:\/\/|www\./i;
const SECRET_RE = /(password\s*[:=]|passwd\s*[:=]|api[_-]?key\s*[:=]|bearer\s+[A-Za-z0-9]|private[_-]?key|-----BEGIN|token\s*[:=])/i;
const VIS_RANK = { private: 0, members: 1, public: 2 };
const isText = (v, min, max) =>
  typeof v === "string" && v.trim().length >= min && v.length <= max
  && !/[\u0000-\u001f]/.test(v);
const digest = (v) => createHash("sha256")
  .update(JSON.stringify(v)).digest("hex");

export class WikiDocsService {
  // publishPort: async ({tenantId, spaceSlug, pageSlug,
  // contentHash}) => {published:true, publicationRef, pageSlug,
  // contentHash} — জনসমক্ষে প্রকাশের একমাত্র পথ। অসংযুক্ত
  // থাকলে পৃষ্ঠা publish_pending, প্রকাশিত বলে দাবি নয়।
  constructor({ writesEnabled = true, killSwitch = null,
    publishPort = null, portTimeoutMs = 5000,
    maxSpacesPerTenant = 500, maxPagesPerSpace = 5000,
    maxProposalsPerPage = 5000, maxAuditRows = 5000 } = {}) {
    this.writesEnabled = writesEnabled;
    this.killSwitch = killSwitch;
    this.publishPort = publishPort;
    this.portTimeoutMs = portTimeoutMs;
    this.maxSpacesPerTenant = maxSpacesPerTenant;
    this.maxPagesPerSpace = maxPagesPerSpace;
    this.maxProposalsPerPage = maxProposalsPerPage;
    this.maxAuditRows = maxAuditRows;
    this.spaces = new Map(); // `${tenantId}\0${slug}` -> record
    this.pages = new Map(); // `${tenantId}\0${spaceSlug}\0${pageId}`
    this.redirects = new Map(); // tenant\0space\0oldSlug -> pageId
    this.audit = []; this.auditDropped = 0; this.seq = 0;
    this.pageSeq = 0; this.proposalSeq = 0;
  }
  #actor(actor) {
    if (!actor || !ID_RE.test(actor.tenantId ?? "")
      || !ID_RE.test(actor.actorId ?? "")
      || !WIKI_ROLES.includes(actor.role)) fail("FORBIDDEN", 403);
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
      try { return this.killSwitch.isEnabled("wiki-docs") === false; }
      catch { return true; }
    }
    return false;
  }
  #writable() { if (this.#frozen()) fail("MODULE_DISABLED", 503); }
  isFrozen() { return this.#frozen(); }
  publishPortBound() { return typeof this.publishPort === "function"; }
  #audit(actor, action, targetId, outcome = "ok") {
    // অডিটে শুধু কাজ ও লক্ষ্য-চাবি; পৃষ্ঠার লেখার মান নয়।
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
  #isManager(actor) {
    return actor.role === "tenant_admin" || actor.role === "editor";
  }
  #spaceKey(actor, slug) { return `${actor.tenantId}\0${slug}`; }
  #canReadSpace(actor, space) {
    if (space.status === "withdrawn")
      return actor.role === "tenant_admin";
    if (space.visibility === "private") return this.#isManager(actor);
    return true;
  }
  #space(actor, slug) {
    const rec = typeof slug === "string"
      ? this.spaces.get(this.#spaceKey(actor, slug)) : undefined;
    // গোপন/প্রত্যাহার করা স্পেস অনুমতিহীনের কাছে অস্তিত্বহীন।
    if (!rec || !this.#canReadSpace(actor, rec))
      fail("NOT_FOUND", 404);
    return rec;
  }
  #spacePages(actor, space) {
    return [...this.pages.values()].filter((p) =>
      p.tenantId === actor.tenantId && p.spaceSlug === space.slug);
  }
  #resolvePage(actor, space, pageSlug) {
    if (typeof pageSlug !== "string") return null;
    const pages = this.#spacePages(actor, space);
    const direct = pages.find((p) => p.slug === pageSlug);
    if (direct) return { page: direct, redirectedFrom: null };
    const targetId = this.redirects.get(
      `${actor.tenantId}\0${space.slug}\0${pageSlug}`);
    const target = targetId
      ? pages.find((p) => p.pageId === targetId) : undefined;
    return target ? { page: target, redirectedFrom: pageSlug } : null;
  }
  #page(actor, spaceSlug, pageSlug) {
    const space = this.#space(actor, spaceSlug);
    const found = this.#resolvePage(actor, space, pageSlug);
    if (!found) fail("NOT_FOUND", 404);
    const { page, redirectedFrom } = found;
    // প্রত্যাহার করা পৃষ্ঠা পাঠকের কাছে অস্তিত্বহীন; ব্যবস্থাপক
    // ও স্রষ্টা ইতিহাসসহ দেখতে পারে, মোছা হয় না।
    if (page.status === "withdrawn" && !this.#isManager(actor)
      && page.createdBy !== actor.actorId) fail("NOT_FOUND", 404);
    return { space, page, redirectedFrom };
  }
  #canEditDirect(actor, space) {
    return this.#isManager(actor)
      || (space.editPolicy === "members" && actor.role === "member");
  }
  #linkSlugs(value) {
    if (value === undefined) return [];
    if (!Array.isArray(value) || value.length > 50
      || new Set(value).size !== value.length
      || value.some((s) => !SLUG_RE.test(s ?? ""))) fail("VALIDATION");
    return [...value];
  }
  #content(body, existing = null) {
    // অন্যের লেখা নকল নয়: প্রতিটি জমা/সম্পাদনা/প্রস্তাবে
    // মৌলিকত্বের ঘোষণা আবশ্যিক; টেনে আনার ক্ষেত্র দেহেই নিষিদ্ধ।
    if (body.originalWork !== true) fail("ORIGINALITY_REQUIRED", 422);
    const titleBn = body.titleBn !== undefined
      ? this.#plain(body.titleBn, 3, 200) : existing?.titleBn;
    const titleEn = body.titleEn !== undefined
      ? this.#plain(body.titleEn, 3, 200) : existing?.titleEn;
    const bodyBn = body.bodyBn !== undefined
      ? this.#plain(body.bodyBn, 10, 100000) : existing?.bodyBn;
    const bodyEn = body.bodyEn !== undefined
      ? this.#plain(body.bodyEn, 10, 100000) : existing?.bodyEn;
    if (!titleBn || !titleEn || !bodyBn || !bodyEn) fail("VALIDATION");
    return { titleBn, titleEn, bodyBn, bodyEn, originalWork: true };
  }
  #assertOriginal(actor, selfPageId, content) {
    // হুবহু একই মূল লেখা (যেকোনো ভাষায়) অন্য পৃষ্ঠায় নয়।
    for (const other of this.pages.values()) {
      if (other.tenantId !== actor.tenantId
        || other.pageId === selfPageId) continue;
      if (other.bodyBn === content.bodyBn
        || other.bodyEn === content.bodyEn)
        fail("ORIGINALITY_CONFLICT", 409);
    }
  }
  #contentHash(page) {
    return digest({ spaceSlug: page.spaceSlug, slug: page.slug,
      titleBn: page.titleBn, titleEn: page.titleEn,
      bodyBn: page.bodyBn, bodyEn: page.bodyEn,
      revisionNo: page.currentRevisionNo });
  }
  #checkParent(actor, space, page, parentSlug) {
    if (parentSlug === null || parentSlug === undefined) return null;
    if (!SLUG_RE.test(parentSlug)) fail("VALIDATION");
    const found = this.#resolvePage(actor, space, parentSlug);
    if (!found || found.page.status === "withdrawn")
      fail("NOT_FOUND", 404);
    // চক্র নয়: নিজে বা নিজের বংশধর মা-পৃষ্ঠা হতে পারে না।
    let cursor = found.page; let depth = 0;
    while (cursor) {
      if (page && cursor.pageId === page.pageId) fail("VALIDATION");
      if (++depth > 20) fail("VALIDATION");
      cursor = cursor.parentSlug
        ? this.#resolvePage(actor, space, cursor.parentSlug)?.page
        : null;
    }
    return found.page.slug;
  }
  #depth(actor, space, page) {
    let depth = 0; let cursor = page;
    while (cursor?.parentSlug && depth <= 20) {
      cursor = this.#resolvePage(actor, space,
        cursor.parentSlug)?.page;
      if (cursor) depth++;
    }
    return depth;
  }
  #linksView(actor, space, page) {
    return page.linkSlugs.map((toSlug) => {
      const found = this.#resolvePage(actor, space, toSlug);
      const ok = found && found.page.status !== "withdrawn";
      return { toSlug,
        resolvedSlug: ok ? found.page.slug : null,
        broken: !ok,
        reason: ok ? null
          : (found ? "withdrawn" : "missing") };
    });
  }
  #contributors(page) {
    // অবদানকারী শুধু আসল সংস্করণের লেখক থেকে, ক্রম ধরে।
    const seen = [];
    for (const r of page.revisions)
      if (!seen.includes(r.authorId)) seen.push(r.authorId);
    return seen;
  }
  #spaceView(actor, space) {
    const pages = this.#spacePages(actor, space)
      .filter((p) => p.status !== "withdrawn"
        || this.#isManager(actor));
    return { slug: space.slug, status: space.status, seq: space.seq,
      titleBn: space.titleBn, titleEn: space.titleEn,
      descriptionBn: space.descriptionBn,
      descriptionEn: space.descriptionEn,
      visibility: space.visibility, editPolicy: space.editPolicy,
      ownerId: space.ownerId, pageCount: pages.length,
      publishPortBound: this.publishPortBound(),
      revision: space.revision, auditChain: false };
  }
  #pageView(actor, space, page, redirectedFrom = null) {
    const contributors = this.#contributors(page);
    return { spaceSlug: space.slug, slug: page.slug,
      redirectedFrom, status: page.status, seq: page.seq,
      parentSlug: page.parentSlug,
      depth: this.#depth(actor, space, page),
      titleBn: page.titleBn, titleEn: page.titleEn,
      bodyBn: page.bodyBn, bodyEn: page.bodyEn,
      originalWork: true, createdBy: page.createdBy,
      currentRevisionNo: page.currentRevisionNo,
      revisionCount: page.revisions.length,
      // ভুয়া অবদানকারী নয়: তালিকা ও গণনা আসল ইতিহাস থেকে।
      contributors, contributorCount: contributors.length,
      links: this.#linksView(actor, space, page),
      publicationStatus: page.publicationStatus,
      publicationRef: page.publicationRef,
      publishPortBound: this.publishPortBound(),
      publicVisible: page.status === "published"
        && space.visibility === "public",
      pendingProposalCount: [...page.proposals.values()]
        .filter((p) => p.status === "pending").length,
      auditChain: false };
  }
  #revisionView(r) {
    return { revisionNo: r.revisionNo, authorId: r.authorId,
      approvedBy: r.approvedBy, source: r.source,
      sourceRevisionNo: r.sourceRevisionNo,
      proposalId: r.proposalId, changeNote: r.changeNote,
      titleBn: r.titleBn, titleEn: r.titleEn,
      bodyBn: r.bodyBn, bodyEn: r.bodyEn };
  }
  #proposalView(actor, space, page, proposal) {
    return { proposalId: proposal.proposalId, seq: proposal.seq,
      spaceSlug: space.slug, pageSlug: page.slug,
      status: proposal.status, proposerId: proposal.proposerId,
      baseRevisionNo: proposal.baseRevisionNo,
      titleBn: proposal.titleBn, titleEn: proposal.titleEn,
      bodyBn: proposal.bodyBn, bodyEn: proposal.bodyEn,
      changeNote: proposal.changeNote,
      reviewedBy: proposal.reviewedBy,
      resultRevisionNo: proposal.resultRevisionNo,
      revision: proposal.revision, auditChain: false };
  }
  #appendRevision(page, fields) {
    const revisionNo = page.currentRevisionNo + 1;
    const revision = { revisionNo, approvedBy: null,
      sourceRevisionNo: null, proposalId: null, ...fields };
    page.revisions.push(revision);
    page.currentRevisionNo = revisionNo;
    page.titleBn = fields.titleBn; page.titleEn = fields.titleEn;
    page.bodyBn = fields.bodyBn; page.bodyEn = fields.bodyEn;
    // নতুন লেখা পুরোনো প্রকাশের প্রমাণ নয়।
    if (page.status === "published"
      || page.status === "publish_pending") {
      page.status = "active";
      page.publicationStatus = "not_published";
      page.publicationRef = null;
    }
    return revision;
  }

  // ---- স্পেস: মালিক তৈরি করে, দৃশ্যমানতা ঠিক করে ----
  createSpace(actor, body = {}) {
    this.#role(actor, "tenant_admin");
    this.#body(body, ["slug", "titleBn", "titleEn", "descriptionBn",
      "descriptionEn", "visibility", "editPolicy"]);
    this.#writable();
    if (!SLUG_RE.test(body.slug ?? "")) fail("VALIDATION");
    const visibility = body.visibility ?? "members";
    const editPolicy = body.editPolicy ?? "editors";
    if (!SPACE_VISIBILITIES.includes(visibility)
      || !EDIT_POLICIES.includes(editPolicy)) fail("VALIDATION");
    const def = {
      titleBn: this.#plain(body.titleBn, 3, 200),
      titleEn: this.#plain(body.titleEn, 3, 200),
      descriptionBn: body.descriptionBn === undefined
        || body.descriptionBn === null ? null
        : this.#plain(body.descriptionBn, 3, 1000),
      descriptionEn: body.descriptionEn === undefined
        || body.descriptionEn === null ? null
        : this.#plain(body.descriptionEn, 3, 1000),
      visibility, editPolicy };
    const key = this.#spaceKey(actor, body.slug);
    const existing = this.spaces.get(key);
    if (existing) {
      const same = existing.ownerId === actor.actorId
        && digest(def) === digest({
          titleBn: existing.titleBn, titleEn: existing.titleEn,
          descriptionBn: existing.descriptionBn,
          descriptionEn: existing.descriptionEn,
          visibility: existing.visibility,
          editPolicy: existing.editPolicy });
      if (!same) fail("SLUG_EXISTS", 409);
      return { ...this.#spaceView(actor, existing),
        alreadyExists: true };
    }
    const own = [...this.spaces.values()]
      .filter((s) => s.tenantId === actor.tenantId).length;
    if (own >= this.maxSpacesPerTenant) fail("LIMIT_REACHED", 409);
    const rec = { tenantId: actor.tenantId, slug: body.slug,
      seq: ++this.seq, ownerId: actor.actorId, ...def,
      status: "active", revision: 1 };
    this.spaces.set(key, rec);
    this.#audit(actor, "wiki_docs.space_created", rec.slug);
    return { ...this.#spaceView(actor, rec), alreadyExists: false };
  }
  listSpaces(actor) {
    this.#actor(actor);
    const spaces = [...this.spaces.values()]
      .filter((s) => s.tenantId === actor.tenantId
        && this.#canReadSpace(actor, s)
        && s.status !== "withdrawn")
      .sort((a, b) => a.seq - b.seq)
      .map((s) => this.#spaceView(actor, s));
    return { spaces, total: spaces.length,
      publishPortBound: this.publishPortBound(),
      writesFrozen: this.#frozen(), auditChain: false };
  }
  getSpace(actor, slug) {
    this.#actor(actor);
    return this.#spaceView(actor, this.#space(actor, slug));
  }
  updateSpace(actor, slug, body = {}) {
    this.#role(actor, "tenant_admin");
    this.#body(body, ["titleBn", "titleEn", "descriptionBn",
      "descriptionEn", "expectedRevision"]);
    this.#writable();
    const space = this.#space(actor, slug);
    if (space.status === "withdrawn") fail("INVALID_STATE", 409);
    if (body.expectedRevision !== undefined
      && body.expectedRevision !== space.revision)
      fail("REVISION_CONFLICT", 409);
    for (const f of ["titleBn", "titleEn"])
      if (body[f] !== undefined)
        space[f] = this.#plain(body[f], 3, 200);
    for (const f of ["descriptionBn", "descriptionEn"])
      if (body[f] !== undefined)
        space[f] = body[f] === null ? null
          : this.#plain(body[f], 3, 1000);
    space.revision++;
    this.#audit(actor, "wiki_docs.space_updated", space.slug);
    return this.#spaceView(actor, space);
  }
  // কড়া করা বন্ধ অবস্থাতেও চলে; শিথিলের পথ নেই।
  tightenSpace(actor, slug, body = {}) {
    this.#role(actor, "tenant_admin");
    this.#body(body, ["visibility", "editPolicy"]);
    const space = this.#space(actor, slug);
    if (space.status === "withdrawn") fail("INVALID_STATE", 409);
    let changed = false;
    if (body.visibility !== undefined) {
      if (!SPACE_VISIBILITIES.includes(body.visibility))
        fail("VALIDATION");
      if (VIS_RANK[body.visibility] > VIS_RANK[space.visibility])
        fail("LOOSENING_FORBIDDEN", 422);
      if (VIS_RANK[body.visibility] < VIS_RANK[space.visibility]) {
        space.visibility = body.visibility; changed = true;
        // দৃশ্যমানতা কমালে জনসমক্ষে প্রকাশ আর সত্য নয়।
        for (const p of this.#spacePages(actor, space))
          if (p.status === "published"
            || p.status === "publish_pending") {
            p.status = "active";
            p.publicationStatus = "not_published";
            p.publicationRef = null;
          }
      }
    }
    if (body.editPolicy !== undefined) {
      if (!EDIT_POLICIES.includes(body.editPolicy))
        fail("VALIDATION");
      if (space.editPolicy === "editors"
        && body.editPolicy === "members")
        fail("LOOSENING_FORBIDDEN", 422);
      if (space.editPolicy === "members"
        && body.editPolicy === "editors") {
        space.editPolicy = "editors"; changed = true;
      }
    }
    if (!changed)
      return { ...this.#spaceView(actor, space), alreadyTight: true };
    space.revision++;
    this.#audit(actor, "wiki_docs.space_tightened", space.slug);
    return { ...this.#spaceView(actor, space), alreadyTight: false };
  }
  // প্রত্যাহার বন্ধ অবস্থাতেও চলে; মোছার পদ্ধতিই নেই।
  withdrawSpace(actor, slug, body = {}) {
    this.#role(actor, "tenant_admin");
    this.#body(body, ["reason"]);
    if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED");
    const space = this.#space(actor, slug);
    if (space.status === "withdrawn")
      return { ...this.#spaceView(actor, space),
        alreadyWithdrawn: true };
    space.status = "withdrawn"; space.revision++;
    this.#audit(actor, "wiki_docs.space_withdrawn", space.slug);
    return { ...this.#spaceView(actor, space),
      alreadyWithdrawn: false };
  }

  // ---- পৃষ্ঠা: তৈরি, সম্পাদনা, সংস্করণ, ফেরানো ----
  createPage(actor, spaceSlug, body = {}) {
    this.#actor(actor);
    this.#body(body, ["slug", "parentSlug", "titleBn", "titleEn",
      "bodyBn", "bodyEn", "linkSlugs", "changeNote",
      "originalWork"]);
    this.#writable();
    const space = this.#space(actor, spaceSlug);
    if (space.status === "withdrawn") fail("INVALID_STATE", 409);
    if (!this.#canEditDirect(actor, space)) fail("FORBIDDEN", 403);
    if (!SLUG_RE.test(body.slug ?? "")) fail("VALIDATION");
    const content = this.#content(body);
    const linkSlugs = this.#linkSlugs(body.linkSlugs)
      .filter((s) => s !== body.slug);
    const parentSlug = this.#checkParent(actor, space, null,
      body.parentSlug ?? null);
    const changeNote = body.changeNote === undefined
      ? "পৃষ্ঠা তৈরি" : this.#plain(body.changeNote, 3, 500);
    const pages = this.#spacePages(actor, space);
    const existing = pages.find((p) => p.slug === body.slug);
    if (existing) {
      const same = existing.createdBy === actor.actorId
        && existing.currentRevisionNo === 1
        && digest({ ...content, parentSlug, linkSlugs })
          === digest({ titleBn: existing.titleBn,
            titleEn: existing.titleEn, bodyBn: existing.bodyBn,
            bodyEn: existing.bodyEn, originalWork: true,
            parentSlug: existing.parentSlug,
            linkSlugs: existing.linkSlugs });
      if (!same) fail("SLUG_EXISTS", 409);
      return { ...this.#pageView(actor, space, existing),
        alreadyExists: true };
    }
    if (this.redirects.has(
      `${actor.tenantId}\0${space.slug}\0${body.slug}`))
      fail("SLUG_EXISTS", 409);
    this.#assertOriginal(actor, null, content);
    if (pages.length >= this.maxPagesPerSpace)
      fail("LIMIT_REACHED", 409);
    const page = { pageId: `p-${++this.pageSeq}`,
      tenantId: actor.tenantId, spaceSlug: space.slug,
      slug: body.slug, seq: ++this.seq, parentSlug, linkSlugs,
      createdBy: actor.actorId, status: "active",
      publicationStatus: "not_published", publicationRef: null,
      currentRevisionNo: 0, revisions: [], proposals: new Map(),
      ...content };
    this.pages.set(
      `${actor.tenantId}\0${space.slug}\0${page.pageId}`, page);
    this.#appendRevision(page, { authorId: actor.actorId,
      source: "create", changeNote, ...content });
    this.#audit(actor, "wiki_docs.page_created",
      `${space.slug}/${page.slug}`);
    return { ...this.#pageView(actor, space, page),
      alreadyExists: false };
  }
  listPages(actor, spaceSlug) {
    this.#actor(actor);
    const space = this.#space(actor, spaceSlug);
    const pages = this.#spacePages(actor, space)
      .filter((p) => p.status !== "withdrawn"
        || this.#isManager(actor))
      .sort((a, b) => a.seq - b.seq)
      .map((p) => this.#pageView(actor, space, p));
    return { spaceSlug: space.slug, pages, total: pages.length,
      auditChain: false };
  }
  getPage(actor, spaceSlug, pageSlug) {
    this.#actor(actor);
    const { space, page, redirectedFrom } =
      this.#page(actor, spaceSlug, pageSlug);
    return this.#pageView(actor, space, page, redirectedFrom);
  }
  updatePage(actor, spaceSlug, pageSlug, body = {}) {
    this.#actor(actor);
    this.#body(body, ["parentSlug", "titleBn", "titleEn", "bodyBn",
      "bodyEn", "linkSlugs", "changeNote", "originalWork",
      "expectedRevisionNo"]);
    this.#writable();
    const { space, page } = this.#page(actor, spaceSlug, pageSlug);
    if (!this.#canEditDirect(actor, space)) fail("FORBIDDEN", 403);
    if (page.status === "withdrawn") fail("INVALID_STATE", 409);
    // একই সঙ্গে দুই সম্পাদক: পুরোনো সংস্করণ ধরে লিখলে সংঘর্ষ।
    if (body.expectedRevisionNo !== page.currentRevisionNo)
      fail("REVISION_CONFLICT", 409);
    if (!isText(body.changeNote, 3, 500)) fail("REASON_REQUIRED");
    const content = this.#content(body, page);
    this.#assertOriginal(actor, page.pageId, content);
    if (body.parentSlug !== undefined)
      page.parentSlug = this.#checkParent(actor, space, page,
        body.parentSlug);
    if (body.linkSlugs !== undefined)
      page.linkSlugs = this.#linkSlugs(body.linkSlugs)
        .filter((s) => s !== page.slug);
    this.#appendRevision(page, { authorId: actor.actorId,
      source: "edit",
      changeNote: this.#plain(body.changeNote, 3, 500),
      ...content });
    this.#audit(actor, "wiki_docs.page_edited",
      `${space.slug}/${page.slug}`);
    return this.#pageView(actor, space, page);
  }
  // নাম বদলালে পুরোনো ঠিকানা নতুন জায়গায় যায় (redirect);
  // ইতিহাসে নাম-বদলও সংস্করণ হিসেবে থাকে।
  renamePage(actor, spaceSlug, pageSlug, body = {}) {
    this.#role(actor, "tenant_admin", "editor");
    this.#body(body, ["newSlug", "reason", "expectedRevisionNo"]);
    this.#writable();
    const { space, page } = this.#page(actor, spaceSlug, pageSlug);
    if (page.status === "withdrawn") fail("INVALID_STATE", 409);
    if (!SLUG_RE.test(body.newSlug ?? "")) fail("VALIDATION");
    if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED");
    if (body.expectedRevisionNo !== undefined
      && body.expectedRevisionNo !== page.currentRevisionNo)
      fail("REVISION_CONFLICT", 409);
    if (body.newSlug === page.slug)
      return { ...this.#pageView(actor, space, page),
        alreadyRenamed: true };
    const clash = this.#spacePages(actor, space)
      .find((p) => p.slug === body.newSlug && p !== page);
    const redirectTarget = this.redirects.get(
      `${actor.tenantId}\0${space.slug}\0${body.newSlug}`);
    if (clash || (redirectTarget && redirectTarget !== page.pageId))
      fail("SLUG_EXISTS", 409);
    const oldSlug = page.slug;
    page.slug = body.newSlug;
    this.redirects.set(
      `${actor.tenantId}\0${space.slug}\0${oldSlug}`, page.pageId);
    this.redirects.delete(
      `${actor.tenantId}\0${space.slug}\0${body.newSlug}`);
    // সন্তান পৃষ্ঠার মা-ঠিকানা নতুন নামে হালনাগাদ।
    for (const child of this.#spacePages(actor, space))
      if (child.parentSlug === oldSlug)
        child.parentSlug = body.newSlug;
    this.#appendRevision(page, { authorId: actor.actorId,
      source: "rename",
      changeNote: this.#plain(body.reason, 3, 500),
      titleBn: page.titleBn, titleEn: page.titleEn,
      bodyBn: page.bodyBn, bodyEn: page.bodyEn,
      originalWork: true });
    this.#audit(actor, "wiki_docs.page_renamed",
      `${space.slug}/${oldSlug}->${page.slug}`);
    return { ...this.#pageView(actor, space, page),
      alreadyRenamed: false };
  }
  listRevisions(actor, spaceSlug, pageSlug) {
    this.#actor(actor);
    const { space, page } = this.#page(actor, spaceSlug, pageSlug);
    return { spaceSlug: space.slug, pageSlug: page.slug,
      currentRevisionNo: page.currentRevisionNo,
      contributors: this.#contributors(page),
      revisions: page.revisions.map((r) => this.#revisionView(r)),
      total: page.revisions.length, auditChain: false };
  }
  // ক্ষতিকর বদল হলে আগের সংস্করণে ফেরা — ইতিহাস বদলে নয়,
  // নতুন সংস্করণ হিসেবে; বন্ধ অবস্থাতেও এই নিরাপত্তা-পথ চলে।
  revertPage(actor, spaceSlug, pageSlug, body = {}) {
    this.#role(actor, "tenant_admin", "editor");
    this.#body(body, ["targetRevisionNo", "reason"]);
    if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED");
    const { space, page } = this.#page(actor, spaceSlug, pageSlug);
    if (page.status === "withdrawn") fail("INVALID_STATE", 409);
    const target = page.revisions.find(
      (r) => r.revisionNo === body.targetRevisionNo);
    if (!target) fail("NOT_FOUND", 404);
    if (target.revisionNo === page.currentRevisionNo)
      return { ...this.#pageView(actor, space, page),
        alreadyCurrent: true };
    this.#appendRevision(page, { authorId: actor.actorId,
      source: "revert", sourceRevisionNo: target.revisionNo,
      changeNote: this.#plain(body.reason, 3, 500),
      titleBn: target.titleBn, titleEn: target.titleEn,
      bodyBn: target.bodyBn, bodyEn: target.bodyEn,
      originalWork: true });
    this.#audit(actor, "wiki_docs.page_reverted",
      `${space.slug}/${page.slug}`);
    return { ...this.#pageView(actor, space, page),
      alreadyCurrent: false };
  }
  withdrawPage(actor, spaceSlug, pageSlug, body = {}) {
    this.#actor(actor);
    this.#body(body, ["reason"]);
    if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED");
    const { space, page } = this.#page(actor, spaceSlug, pageSlug);
    if (!this.#isManager(actor)
      && page.createdBy !== actor.actorId) fail("NOT_FOUND", 404);
    if (page.status === "withdrawn")
      return { ...this.#pageView(actor, space, page),
        alreadyWithdrawn: true };
    page.status = "withdrawn";
    page.publicationStatus = "withdrawn";
    page.publicationRef = null;
    this.#audit(actor, "wiki_docs.page_withdrawn",
      `${space.slug}/${page.slug}`);
    return { ...this.#pageView(actor, space, page),
      alreadyWithdrawn: false };
  }
  // প্রকাশ লেখকের কাজ নয়; পোর্ট নিশ্চিত না করলে pending।
  async publishPage(actor, spaceSlug, pageSlug, body = {}) {
    this.#role(actor, "tenant_admin", "editor");
    this.#body(body, ["expectedRevisionNo"]);
    this.#writable();
    const { space, page } = this.#page(actor, spaceSlug, pageSlug);
    if (space.visibility !== "public") fail("INVALID_STATE", 409);
    if (page.status === "withdrawn") fail("INVALID_STATE", 409);
    if (!page.bodyBn.trim() || !page.bodyEn.trim())
      fail("EMPTY_PAGE", 422);
    const latest = page.revisions[page.revisions.length - 1];
    if (latest.authorId === actor.actorId)
      fail("SELF_PUBLISH", 403);
    if (page.status === "published")
      return { ...this.#pageView(actor, space, page),
        alreadyPublished: true };
    if (body.expectedRevisionNo !== undefined
      && body.expectedRevisionNo !== page.currentRevisionNo)
      fail("REVISION_CONFLICT", 409);
    const contentHash = this.#contentHash(page);
    let verdict = { ok: false, reason: "port_unbound", ref: null };
    if (this.publishPortBound()) {
      let timer;
      try {
        const result = await Promise.race([
          Promise.resolve().then(() => this.publishPort({
            tenantId: page.tenantId, spaceSlug: space.slug,
            pageSlug: page.slug, contentHash })),
          new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error("timeout")),
              this.portTimeoutMs);
          }),
        ]);
        if (!result || result.published !== true)
          verdict = { ok: false, reason: "port_declined", ref: null };
        else if ((result.pageSlug !== undefined
            && result.pageSlug !== page.slug)
          || (result.contentHash !== undefined
            && result.contentHash !== contentHash)
          || typeof result.publicationRef !== "string"
          || result.publicationRef.trim().length < 3)
          verdict = { ok: false, reason: "port_mismatch", ref: null };
        else verdict = { ok: true, reason: "port_published",
          ref: result.publicationRef.slice(0, 255) };
      } catch {
        verdict = { ok: false, reason: "port_failed", ref: null };
      } finally { clearTimeout(timer); }
    }
    if (verdict.ok) {
      page.status = "published";
      page.publicationStatus = "published";
      page.publicationRef = verdict.ref;
    } else {
      page.status = "publish_pending";
      page.publicationStatus = `pending_${verdict.reason}`;
      page.publicationRef = null;
    }
    this.#audit(actor, verdict.ok
      ? "wiki_docs.page_published" : "wiki_docs.page_publish_pending",
    `${space.slug}/${page.slug}`, verdict.ok ? "ok" : "pending");
    return { ...this.#pageView(actor, space, page),
      alreadyPublished: false };
  }

  // ---- সংশোধন প্রস্তাব: আলোচনা নয়, অনুমোদনে নতুন সংস্করণ ----
  createProposal(actor, spaceSlug, pageSlug, body = {}) {
    this.#actor(actor);
    this.#body(body, ["titleBn", "titleEn", "bodyBn", "bodyEn",
      "changeNote", "originalWork"]);
    this.#writable();
    const { space, page } = this.#page(actor, spaceSlug, pageSlug);
    if (page.status === "withdrawn") fail("INVALID_STATE", 409);
    if (!isText(body.changeNote, 3, 500)) fail("REASON_REQUIRED");
    const content = this.#content(body, page);
    this.#assertOriginal(actor, page.pageId, content);
    const changeNote = this.#plain(body.changeNote, 3, 500);
    for (const existing of page.proposals.values())
      if (existing.proposerId === actor.actorId
        && existing.status === "pending"
        && digest({ ...content, changeNote }) === digest({
          titleBn: existing.titleBn, titleEn: existing.titleEn,
          bodyBn: existing.bodyBn, bodyEn: existing.bodyEn,
          originalWork: true, changeNote: existing.changeNote }))
        return { ...this.#proposalView(actor, space, page, existing),
          alreadyExists: true };
    if (page.proposals.size >= this.maxProposalsPerPage)
      fail("LIMIT_REACHED", 409);
    const proposal = { proposalId: `pr-${++this.proposalSeq}`,
      seq: ++this.seq, proposerId: actor.actorId,
      baseRevisionNo: page.currentRevisionNo, ...content,
      changeNote, status: "pending", reviewedBy: null,
      resultRevisionNo: null, revision: 1 };
    page.proposals.set(proposal.proposalId, proposal);
    this.#audit(actor, "wiki_docs.proposal_created",
      `${space.slug}/${page.slug}/${proposal.proposalId}`);
    return { ...this.#proposalView(actor, space, page, proposal),
      alreadyExists: false };
  }
  listProposals(actor, spaceSlug, pageSlug) {
    this.#actor(actor);
    const { space, page } = this.#page(actor, spaceSlug, pageSlug);
    // প্রস্তাবের লেখা অনুমোদনের আগে সবার জন্য নয়।
    const visible = [...page.proposals.values()]
      .filter((p) => this.#isManager(actor)
        || p.proposerId === actor.actorId)
      .sort((a, b) => a.seq - b.seq)
      .map((p) => this.#proposalView(actor, space, page, p));
    return { spaceSlug: space.slug, pageSlug: page.slug,
      proposals: visible, total: visible.length,
      auditChain: false };
  }
  #proposal(actor, spaceSlug, pageSlug, proposalId) {
    const { space, page } = this.#page(actor, spaceSlug, pageSlug);
    const proposal = typeof proposalId === "string"
      ? page.proposals.get(proposalId) : undefined;
    if (!proposal || (!this.#isManager(actor)
      && proposal.proposerId !== actor.actorId))
      fail("NOT_FOUND", 404);
    return { space, page, proposal };
  }
  approveProposal(actor, spaceSlug, pageSlug, proposalId, body = {}) {
    this.#role(actor, "tenant_admin", "editor");
    this.#body(body, []);
    this.#writable();
    const { space, page, proposal } =
      this.#proposal(actor, spaceSlug, pageSlug, proposalId);
    if (proposal.proposerId === actor.actorId)
      fail("SELF_REVIEW", 403);
    if (proposal.status === "approved")
      return { ...this.#proposalView(actor, space, page, proposal),
        alreadyApproved: true };
    if (proposal.status !== "pending" || page.status === "withdrawn")
      fail("INVALID_STATE", 409);
    // প্রস্তাবের ভিত্তি-সংস্করণ পেরিয়ে গেলে পুরোনো প্রস্তাব
    // নতুন লেখার ওপর চাপানো যায় না।
    if (proposal.baseRevisionNo !== page.currentRevisionNo)
      fail("REVISION_CONFLICT", 409);
    this.#assertOriginal(actor, page.pageId, proposal);
    const revision = this.#appendRevision(page, {
      authorId: proposal.proposerId, approvedBy: actor.actorId,
      source: "proposal", proposalId: proposal.proposalId,
      changeNote: proposal.changeNote,
      titleBn: proposal.titleBn, titleEn: proposal.titleEn,
      bodyBn: proposal.bodyBn, bodyEn: proposal.bodyEn,
      originalWork: true });
    proposal.status = "approved";
    proposal.reviewedBy = actor.actorId;
    proposal.resultRevisionNo = revision.revisionNo;
    proposal.revision++;
    this.#audit(actor, "wiki_docs.proposal_approved",
      `${space.slug}/${page.slug}/${proposal.proposalId}`);
    return { ...this.#proposalView(actor, space, page, proposal),
      alreadyApproved: false };
  }
  // প্রত্যাখ্যান/প্রত্যাহার বন্ধ অবস্থাতেও চলে।
  rejectProposal(actor, spaceSlug, pageSlug, proposalId, body = {}) {
    this.#role(actor, "tenant_admin", "editor");
    this.#body(body, ["reason"]);
    if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED");
    const { space, page, proposal } =
      this.#proposal(actor, spaceSlug, pageSlug, proposalId);
    if (proposal.proposerId === actor.actorId)
      fail("SELF_REVIEW", 403);
    if (proposal.status === "rejected")
      return { ...this.#proposalView(actor, space, page, proposal),
        alreadyClosed: true };
    if (proposal.status !== "pending") fail("INVALID_STATE", 409);
    proposal.status = "rejected";
    proposal.reviewedBy = actor.actorId; proposal.revision++;
    this.#audit(actor, "wiki_docs.proposal_rejected",
      `${space.slug}/${page.slug}/${proposal.proposalId}`);
    return { ...this.#proposalView(actor, space, page, proposal),
      alreadyClosed: false };
  }
  withdrawProposal(actor, spaceSlug, pageSlug, proposalId, body = {}) {
    this.#actor(actor);
    this.#body(body, ["reason"]);
    if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED");
    const { space, page, proposal } =
      this.#proposal(actor, spaceSlug, pageSlug, proposalId);
    if (!this.#isManager(actor)
      && proposal.proposerId !== actor.actorId)
      fail("NOT_FOUND", 404);
    if (proposal.status === "withdrawn")
      return { ...this.#proposalView(actor, space, page, proposal),
        alreadyClosed: true };
    if (proposal.status !== "pending") fail("INVALID_STATE", 409);
    proposal.status = "withdrawn"; proposal.revision++;
    this.#audit(actor, "wiki_docs.proposal_withdrawn",
      `${space.slug}/${page.slug}/${proposal.proposalId}`);
    return { ...this.#proposalView(actor, space, page, proposal),
      alreadyClosed: false };
  }

  // ---- খোঁজা ও ভাঙা সংযোগ ----
  search(actor, query) {
    this.#actor(actor);
    if (!isText(query, 2, 200)) fail("VALIDATION");
    if (MARKUP_RE.test(query) || SECRET_RE.test(query))
      fail("VALIDATION");
    const needle = query.trim().toLowerCase();
    const results = [];
    // খোঁজা শুধু অনুমতিপ্রাপ্ত স্পেসের জীবন্ত পৃষ্ঠায়; মোছা/
    // প্রত্যাহার করা বা গোপন পৃষ্ঠা ফলে আসে না। জনপ্রিয়তার
    // সাজানো নেই — কালানুক্রমিক (seq)।
    for (const space of this.spaces.values()) {
      if (space.tenantId !== actor.tenantId
        || space.status === "withdrawn"
        || !this.#canReadSpace(actor, space)) continue;
      for (const page of this.#spacePages(actor, space)) {
        if (page.status === "withdrawn") continue;
        const haystack = [page.titleBn, page.titleEn,
          page.bodyBn, page.bodyEn].join("\n").toLowerCase();
        if (haystack.includes(needle))
          results.push(this.#pageView(actor, space, page));
      }
    }
    results.sort((a, b) => a.seq - b.seq);
    return { query: query.trim(), results: results.slice(0, 100),
      total: results.length, auditChain: false };
  }
  brokenLinks(actor, spaceSlug) {
    this.#actor(actor);
    const space = this.#space(actor, spaceSlug);
    const broken = [];
    for (const page of this.#spacePages(actor, space)) {
      if (page.status === "withdrawn") continue;
      for (const link of this.#linksView(actor, space, page))
        if (link.broken)
          broken.push({ fromSlug: page.slug, toSlug: link.toSlug,
            reason: link.reason });
    }
    return { spaceSlug: space.slug, broken, total: broken.length,
      auditChain: false };
  }

  async screenData(actor, spaceSlug = null, pageSlug = null) {
    this.#actor(actor);
    const spaces = this.listSpaces(actor).spaces;
    const spaceRec = spaceSlug
      ? this.#space(actor, spaceSlug)
      : (spaces[0]
        ? this.spaces.get(this.#spaceKey(actor, spaces[0].slug))
        : null);
    let pages = []; let page = null; let revisions = [];
    let proposals = []; let broken = [];
    if (spaceRec) {
      pages = this.listPages(actor, spaceRec.slug).pages;
      broken = this.brokenLinks(actor, spaceRec.slug).broken;
      const target = pageSlug ?? pages[0]?.slug ?? null;
      if (target) {
        page = this.getPage(actor, spaceRec.slug, target);
        revisions = this.listRevisions(actor, spaceRec.slug,
          target).revisions;
        proposals = this.listProposals(actor, spaceRec.slug,
          target).proposals;
      }
    }
    return { role: actor.role, actorId: actor.actorId, spaces,
      space: spaceRec ? this.#spaceView(actor, spaceRec) : null,
      pages, page, revisions, proposals, brokenLinks: broken,
      writesFrozen: this.#frozen(),
      publishPortBound: this.publishPortBound(),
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
    const spaces = [...this.spaces.values()]
      .filter((s) => s.tenantId === actor.tenantId);
    const pages = [...this.pages.values()]
      .filter((p) => p.tenantId === actor.tenantId);
    const byStatus = {};
    for (const s of PAGE_STATES) byStatus[s] = 0;
    for (const p of pages) byStatus[p.status]++;
    const proposals = pages.flatMap((p) =>
      [...p.proposals.values()]);
    const proposalByStatus = {};
    for (const s of PROPOSAL_STATES) proposalByStatus[s] = 0;
    for (const p of proposals) proposalByStatus[p.status]++;
    let brokenLinkCount = 0;
    for (const space of spaces) {
      if (space.status === "withdrawn") continue;
      for (const page of pages.filter(
        (p) => p.spaceSlug === space.slug
          && p.status !== "withdrawn"))
        brokenLinkCount += this.#linksView(actor, space, page)
          .filter((l) => l.broken).length;
    }
    return { spaces: spaces.length, pages: pages.length, byStatus,
      revisions: pages.reduce(
        (n, p) => n + p.revisions.length, 0),
      proposals: proposals.length, proposalByStatus,
      brokenLinks: brokenLinkCount,
      publishPending: byStatus.publish_pending,
      published: byStatus.published,
      publishPortBound: this.publishPortBound(),
      writesFrozen: this.#frozen(), auditChain: false,
      customers: 0, revenue: 0, pilot: 0 };
  }
}
