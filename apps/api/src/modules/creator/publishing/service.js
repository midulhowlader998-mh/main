// Creator publishing service (steps 411-415): draft -> review ->
// approved/scheduled -> published, with a rights declaration and a
// non-owner reviewer as hard gates, an immutable version snapshot
// per submission, honest scheduled state (nothing goes live without
// an explicit publish-due transition), takedown with appeal, and
// file delivery only through host ports (unbound port = honest 503,
// never an invented link). Distinct from the creator core beside it,
// which has no bn/en fields, rights declaration, version snapshots,
// completeness checklist, fee-split binding or appeal record — those
// gaps are this submodule. In-memory reference store; migrations/
// mirrors it in PostgreSQL (not yet run live). Actor, tenant and role
// come from the host session argument only, never the payload. No
// fake sales/rating/discount exists here: such fields are rejected.
import { randomUUID, createHash } from "node:crypto";
import { fail } from "./errors.js";

export const PUBLICATION_STATUSES = Object.freeze([
  "draft", "in_review", "changes_requested", "approved", "scheduled",
  "published", "suspended", "taken_down", "withdrawn",
]);
export const PUBLICATION_KINDS = Object.freeze(
  ["course", "ebook", "template", "digital_product", "service"]);
export const RIGHTS_BASES = Object.freeze(["own_work", "licensed", "public_domain"]);
export const AUDIENCES = Object.freeze(["all_ages", "guardian_required", "adults_only"]);
export const REVIEW_REASON_CODES = Object.freeze(
  ["quality", "rights", "policy", "incomplete", "misleading", "other"]);
export const TAKEDOWN_REASON_CODES = Object.freeze(
  ["rights_violation", "illegal_content", "policy_violation", "fraud", "safety", "other"]);
// Takedown for these codes revokes even existing buyers' access;
// every other suspension/withdrawal/takedown keeps existing access
// and blocks only new access. The rule is stated, never improvised.
const REVOKING_TAKEDOWNS = new Set(["rights_violation", "illegal_content"]);
const CREATORS = new Set(["creator", "seller", "institution_admin", "owner"]);
const REVIEWERS = new Set(["publication_reviewer", "institution_admin", "owner"]);
const FAKE_FIELDS = [
  "compareAtMinor", "compareAt", "discountPercent", "discount",
  "salesCount", "buyerCount", "soldCount", "rating", "ratingCount",
  "reviewCount", "bestSeller", "viewCount",
];
const EDITABLE = [
  "titleBn", "titleEn", "descriptionBn", "descriptionEn", "kind",
  "category", "bodyText", "fileRef", "priceMinor", "currency", "isFree",
  "creatorShareBps", "licenceTermsBn", "licenceTermsEn", "rightsBasis",
  "rightsStatement", "licenceRef", "audience",
];
const SNAPSHOT_FIELDS = ["slug", ...EDITABLE];
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,119}$/;
const RATE_LIMIT = 120;
const RATE_WINDOW_MS = 60_000;
const TYPO_MAX_EDIT_DISTANCE = 20;

const fingerprint = (obj) => createHash("sha256").update(JSON.stringify(obj)).digest("hex");
const normTitle = (s) => s.trim().replace(/\s+/g, " ").toLowerCase();

function rejectFakeFields(input) {
  if (!input || typeof input !== "object") return;
  for (const f of FAKE_FIELDS)
    if (input[f] !== undefined) fail("VALIDATION");
}
function reqString(v, max) {
  if (typeof v !== "string") fail("VALIDATION");
  const t = v.trim().replace(/\s+/g, " ");
  if (!t || t.length > max) fail("VALIDATION");
  return t;
}
function optString(v, max) {
  if (v === undefined || v === null) return null;
  return reqString(v, max);
}
function reqId(v) {
  if (typeof v !== "string" || !ID_RE.test(v)) fail("VALIDATION");
  return v;
}
function reqEnum(v, allowed) {
  if (typeof v !== "string" || !allowed.includes(v)) fail("VALIDATION");
  return v;
}
function optEnum(v, allowed, fallback) {
  if (v === undefined || v === null) return fallback;
  return reqEnum(v, allowed);
}
// Opaque host reference (files module id). URLs are rejected: a raw
// link must never become the stored file address.
function optOpaqueRef(v) {
  if (v === undefined || v === null) return null;
  const t = reqString(v, 500);
  if (/^[a-z][a-z0-9+.-]*:/i.test(t) || t.startsWith("//") ||
      t.includes("..") || t.includes("\\") || /\s/.test(t)) fail("VALIDATION");
  return t;
}
function reqPrice(v, isFree) {
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 0) fail("VALIDATION");
  if (v === 0 && isFree !== true) fail("VALIDATION"); // free must be declared
  if (v > 0 && isFree === true) fail("VALIDATION");
  return v;
}
function optBool(v, fallback) {
  if (v === undefined || v === null) return fallback;
  if (typeof v !== "boolean") fail("VALIDATION");
  return v;
}
// Bounded edit distance for the minor typo-correction path: returns
// Infinity as soon as the bound is provably exceeded.
function editDistance(a, b, bound) {
  if (Math.abs(a.length - b.length) > bound) return Infinity;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1,
        prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      rowMin = Math.min(rowMin, cur[j]);
    }
    if (rowMin > bound) return Infinity;
    prev = cur;
  }
  return prev[b.length];
}

export class PublishingService {
  constructor({ auditSink = null, entitlements = null, fileDelivery = null,
    now = () => Date.now(), maxPublicationsPerOwner = 1000,
    maxAppealsPerPublication = 3 } = {}) {
    for (const [k, v] of Object.entries({ maxPublicationsPerOwner, maxAppealsPerPublication }))
      if (!Number.isSafeInteger(v) || v < 1) fail("VALIDATION", k);
    this.auditSink = auditSink;
    this.entitlements = entitlements;
    this.fileDelivery = fileDelivery;
    this.now = now;
    this.maxPublicationsPerOwner = maxPublicationsPerOwner;
    this.maxAppealsPerPublication = maxAppealsPerPublication;
    this.state = {
      publications: [], versions: [], reviews: [], appeals: [],
      audit: [], idempotency: [],
    };
    this.rate = new Map();
  }

  // ---- actor / guards -------------------------------------------------
  actor(actor) {
    if (!actor || typeof actor !== "object") fail("UNAUTHENTICATED");
    return {
      tenantId: reqId(actor.tenantId),
      userId: reqId(actor.userId),
      role: reqString(actor.role, 40),
      isOps: actor.isOps === true,
    };
  }
  checkRate(a) {
    const key = `${a.tenantId}:${a.userId}`;
    const t = this.now();
    const hits = (this.rate.get(key) ?? []).filter((x) => t - x < RATE_WINDOW_MS);
    if (hits.length >= RATE_LIMIT) fail("RATE_LIMITED");
    hits.push(t);
    this.rate.set(key, hits);
  }
  // Every mutation runs against a snapshot: any failure restores the
  // whole prior state — no partial writes, no half-published work.
  mutate(a, fn) {
    this.checkRate(a);
    const snapshot = structuredClone(this.state);
    try { return fn(); }
    catch (e) { this.state = snapshot; throw e; }
  }
  async mutateAsync(a, fn) {
    this.checkRate(a);
    const snapshot = structuredClone(this.state);
    try { return await fn(); }
    catch (e) { this.state = snapshot; throw e; }
  }
  audit(a, publicationId, action, detail = {}) {
    const row = {
      id: randomUUID(), tenantId: a.tenantId, publicationId,
      actorId: a.userId, role: a.role, action, detail,
      at: new Date(this.now()).toISOString(),
    };
    if (this.auditSink) {
      try { this.auditSink(structuredClone(row)); }
      catch { fail("AUDIT_UNAVAILABLE"); }
    }
    this.state.audit.push(row);
  }
  idempotent(a, operation, key, payload, fn) {
    if (key === undefined || key === null) return { value: fn(), duplicate: false };
    const k = reqString(key, 200);
    const fp = fingerprint(payload);
    const prior = this.state.idempotency.find(
      (r) => r.tenantId === a.tenantId && r.actorId === a.userId &&
             r.operation === operation && r.key === k);
    if (prior) {
      if (prior.fingerprint !== fp) fail("IDEMPOTENCY_CONFLICT");
      return { value: structuredClone(prior.result), duplicate: true };
    }
    const value = fn();
    this.state.idempotency.push({
      tenantId: a.tenantId, actorId: a.userId, operation, key: k,
      fingerprint: fp, result: structuredClone(value),
    });
    return { value, duplicate: false };
  }
  checkVersion(p, expectedVersion) {
    if (expectedVersion === undefined || expectedVersion === null) return;
    if (!Number.isSafeInteger(expectedVersion) || expectedVersion !== p.version)
      fail("VERSION_CONFLICT");
  }
  touch(p) {
    p.version += 1;
    p.updatedAt = new Date(this.now()).toISOString();
  }

  // ---- lookup / views ---------------------------------------------------
  findRaw(a, id) {
    const p = this.state.publications.find(
      (x) => x.tenantId === a.tenantId && x.id === id);
    if (!p) fail("NOT_FOUND"); // other tenant reads as absent
    return p;
  }
  isReviewer(a) { return REVIEWERS.has(a.role) || a.isOps; }
  // Relation decides the view; anything not visible is NOT_FOUND so
  // existence of drafts/unpublished work never leaks.
  relation(a, p) {
    if (p.ownerId === a.userId) return "owner";
    if (a.isOps) return "ops";
    if (REVIEWERS.has(a.role) && p.status !== "draft") return "reviewer";
    if (p.status === "published") return "public";
    return null;
  }
  versionRow(p, versionNo) {
    return this.state.versions.find(
      (v) => v.tenantId === p.tenantId && v.publicationId === p.id &&
             v.versionNo === versionNo) ?? null;
  }
  view(a, p) {
    const rel = this.relation(a, p);
    if (!rel) fail("NOT_FOUND");
    // Public/buyer view renders the live snapshot, never the working
    // copy being revised behind it.
    const live = p.liveVersionNo ? this.versionRow(p, p.liveVersionNo) : null;
    const src = rel === "public" && live ? live.snapshot : p;
    const out = {
      id: p.id, slug: p.slug, status: p.status,
      titleBn: src.titleBn, titleEn: src.titleEn,
      descriptionBn: src.descriptionBn, descriptionEn: src.descriptionEn,
      kind: src.kind, category: src.category,
      priceMinor: src.priceMinor, currency: src.currency, isFree: src.isFree,
      licenceTermsBn: src.licenceTermsBn, licenceTermsEn: src.licenceTermsEn,
      audience: src.audience,
      hasFile: Boolean(src.fileRef), hasBody: Boolean(src.bodyText),
      liveVersionNo: p.liveVersionNo,
      version: p.version,
    };
    if (rel !== "public") {
      out.pendingVersionNo = p.pendingVersionNo;
      out.scheduledVersionNo = p.scheduledVersionNo;
      out.scheduledAt = p.scheduledAt;
      out.assignedReviewerId = p.assignedReviewerId;
      out.creatorShareBps = src.creatorShareBps;
      out.platformShareBps = src.creatorShareBps === null
        ? null : 10000 - src.creatorShareBps;
      out.rightsBasis = src.rightsBasis;
    }
    if (rel === "owner" || rel === "reviewer" || rel === "ops") {
      // Rights statement is review material, not public copy. The
      // opaque file reference is in no view at all.
      out.rightsStatement = src.rightsStatement;
      out.licenceRef = src.licenceRef;
    }
    if (rel === "owner" || rel === "ops") {
      out.bodyText = p.bodyText;
      out.takedownReasonCode = p.takedownReasonCode;
      out.suspendReason = p.suspendReason;
    }
    return out;
  }
  requireOwner(a, p) {
    if (p.ownerId !== a.userId) fail("NOT_FOUND");
  }
  requireReviewerNotOwner(a, p) {
    // Self-review is named first: the owner already knows the work
    // is theirs, so the specific refusal leaks nothing.
    if (p.ownerId === a.userId) fail("SELF_REVIEW_FORBIDDEN");
    if (!this.isReviewer(a)) fail("FORBIDDEN");
  }

  // ---- completeness gate ------------------------------------------------
  missingFields(p) {
    const missing = [];
    const need = (cond, code) => { if (!cond) missing.push(code); };
    need(Boolean(p.titleBn), "titleBn");
    need(Boolean(p.titleEn), "titleEn");
    need(Boolean(p.descriptionBn), "descriptionBn");
    need(Boolean(p.descriptionEn), "descriptionEn");
    need(Boolean(p.kind), "kind");
    need(Boolean(p.category), "category");
    need(Boolean(p.bodyText || p.fileRef), "content");
    need(p.priceMinor !== null, "price");
    need(p.creatorShareBps !== null, "creatorShareBps");
    need(Boolean(p.licenceTermsBn), "licenceTermsBn");
    need(Boolean(p.licenceTermsEn), "licenceTermsEn");
    need(Boolean(p.audience), "audience");
    need(Boolean(p.rightsBasis), "rightsBasis");
    need(Boolean(p.rightsStatement), "rightsStatement");
    need(p.rightsBasis !== "licensed" || Boolean(p.licenceRef), "licenceRef");
    return missing;
  }
  completeness(actor, id) {
    const a = this.actor(actor);
    const p = this.findRaw(a, id);
    if (!this.relation(a, p) || this.relation(a, p) === "public") fail("NOT_FOUND");
    const missing = this.missingFields(p);
    return { complete: missing.length === 0, missing };
  }
  gate(p) {
    const missing = this.missingFields(p);
    if (missing.length) fail("PUBLISH_GATE_FAILED", { missing });
  }

  // ---- field parsing ------------------------------------------------------
  parseFields(input, base = {}) {
    rejectFakeFields(input);
    const out = { ...base };
    const str = (f, max) => {
      if (input[f] !== undefined) out[f] = optString(input[f], max);
    };
    str("titleBn", 200); str("titleEn", 200);
    str("descriptionBn", 5000); str("descriptionEn", 5000);
    str("category", 120);
    str("licenceTermsBn", 2000); str("licenceTermsEn", 2000);
    str("rightsStatement", 2000); str("licenceRef", 500);
    if (input.bodyText !== undefined)
      out.bodyText = input.bodyText === null ? null
        : (typeof input.bodyText === "string" && input.bodyText.trim() &&
           input.bodyText.length <= 200000 ? input.bodyText : fail("VALIDATION"));
    if (input.fileRef !== undefined) out.fileRef = optOpaqueRef(input.fileRef);
    if (input.kind !== undefined) out.kind = optEnum(input.kind, PUBLICATION_KINDS, null);
    if (input.rightsBasis !== undefined)
      out.rightsBasis = optEnum(input.rightsBasis, RIGHTS_BASES, null);
    if (input.audience !== undefined)
      out.audience = optEnum(input.audience, AUDIENCES, null);
    if (input.isFree !== undefined) out.isFree = optBool(input.isFree, false);
    if (input.priceMinor !== undefined || input.isFree !== undefined) {
      const price = input.priceMinor !== undefined ? input.priceMinor : base.priceMinor;
      const free = input.isFree !== undefined ? out.isFree : base.isFree;
      if (price !== undefined && price !== null) out.priceMinor = reqPrice(price, free);
      else if (free === true) out.priceMinor = 0;
    }
    if (input.currency !== undefined) {
      if (typeof input.currency !== "string" || !/^[A-Z]{3}$/.test(input.currency))
        fail("VALIDATION");
      out.currency = input.currency;
    }
    if (input.creatorShareBps !== undefined) {
      const v = input.creatorShareBps;
      if (v !== null && (!Number.isSafeInteger(v) || v < 0 || v > 10000))
        fail("VALIDATION");
      out.creatorShareBps = v;
    }
    return out;
  }
  checkDuplicates(a, p, fields, excludeId = null) {
    const others = this.state.publications.filter(
      (x) => x.tenantId === a.tenantId && x.id !== excludeId);
    if (p && others.some((x) => x.slug === p.slug)) fail("DUPLICATE_SLUG");
    if (fields.titleBn || fields.titleEn) {
      const mine = others.filter((x) => x.ownerId === a.userId &&
        x.status !== "withdrawn");
      for (const f of ["titleBn", "titleEn"])
        if (fields[f] && mine.some((x) => x[f] &&
            normTitle(x[f]) === normTitle(fields[f])))
          fail("DUPLICATE_TITLE");
    }
    if (fields.fileRef && others.some((x) => x.fileRef === fields.fileRef &&
        x.status !== "withdrawn"))
      fail("DUPLICATE_FILE");
  }

  // ---- create / update ----------------------------------------------------
  createPublication(actor, input = {}) {
    const a = this.actor(actor);
    if (!CREATORS.has(a.role)) fail("FORBIDDEN");
    return this.mutate(a, () => {
      const { value, duplicate } = this.idempotent(
        a, "create", input.idempotencyKey, input, () => {
          if (typeof input.slug !== "string" || !SLUG_RE.test(input.slug))
            fail("VALIDATION");
          const fields = this.parseFields(input, {
            titleBn: null, titleEn: null, descriptionBn: null,
            descriptionEn: null, kind: null, category: null,
            bodyText: null, fileRef: null, priceMinor: null,
            currency: "BDT", isFree: false, creatorShareBps: null,
            licenceTermsBn: null, licenceTermsEn: null,
            rightsBasis: null, rightsStatement: null, licenceRef: null,
            audience: null,
          });
          if (!fields.titleBn || !fields.titleEn) fail("VALIDATION");
          const mine = this.state.publications.filter(
            (x) => x.tenantId === a.tenantId && x.ownerId === a.userId &&
                   x.status !== "withdrawn");
          if (mine.length >= this.maxPublicationsPerOwner) fail("LIMIT_EXCEEDED");
          const p = {
            id: randomUUID(), tenantId: a.tenantId, ownerId: a.userId,
            slug: input.slug, status: "draft", ...fields,
            liveVersionNo: null, pendingVersionNo: null,
            approvedVersionNo: null, scheduledVersionNo: null,
            scheduledAt: null, assignedReviewerId: null,
            takedownReasonCode: null, takedownBy: null,
            suspendReason: null, version: 1,
            createdAt: new Date(this.now()).toISOString(),
            updatedAt: new Date(this.now()).toISOString(),
          };
          this.checkDuplicates(a, p, fields);
          this.state.publications.push(p);
          this.audit(a, p.id, "created", { slug: p.slug });
          return this.view(a, p);
        });
      return { ...value, duplicate };
    });
  }
  updatePublication(actor, id, input = {}) {
    const a = this.actor(actor);
    return this.mutate(a, () => {
      const p = this.findRaw(a, id);
      this.requireOwner(a, p);
      this.checkVersion(p, input.expectedVersion);
      // The working copy is editable in draft/changes_requested, and
      // as a revision behind a live version. It is locked while a
      // version is under review or scheduled, and in every stopped
      // state — a submitted snapshot can never move under a reviewer.
      const editable = ["draft", "changes_requested", "published"].includes(p.status) &&
        p.pendingVersionNo === null && p.scheduledVersionNo === null;
      if (!editable) fail("PUBLICATION_LOCKED");
      const fields = this.parseFields(input, p);
      this.checkDuplicates(a, null, fields, p.id);
      for (const f of EDITABLE) p[f] = fields[f];
      this.touch(p);
      this.audit(a, p.id, "updated", {});
      return this.view(a, p);
    });
  }
  getPublication(actor, id) {
    const a = this.actor(actor);
    return this.view(a, this.findRaw(a, id));
  }
  getBySlug(actor, slug) {
    const a = this.actor(actor);
    const p = this.state.publications.find(
      (x) => x.tenantId === a.tenantId && x.slug === slug);
    if (!p) fail("NOT_FOUND");
    return this.view(a, p);
  }
  listPublications(actor, filter = {}) {
    const a = this.actor(actor);
    let rows = this.state.publications.filter((x) => x.tenantId === a.tenantId);
    if (filter.mine === true || filter.mine === "true") {
      if (!CREATORS.has(a.role)) fail("FORBIDDEN");
      rows = rows.filter((x) => x.ownerId === a.userId);
    } else if (filter.status === "in_review" || filter.reviewQueue === true) {
      if (!this.isReviewer(a)) fail("FORBIDDEN");
      rows = rows.filter((x) => x.pendingVersionNo !== null &&
        x.ownerId !== a.userId);
    } else {
      // Default listing is the public catalogue: published only, so
      // an empty catalogue honestly shows empty.
      rows = rows.filter((x) => x.status === "published");
    }
    if (filter.kind) rows = rows.filter((x) => x.kind === filter.kind);
    if (filter.category) rows = rows.filter((x) => x.category === filter.category);
    return rows
      .filter((x) => this.relation(a, x))
      .map((x) => this.view(a, x));
  }
  searchPublic(actor, query) {
    const a = this.actor(actor);
    const q = typeof query === "string" ? query.trim().toLowerCase() : "";
    if (!q) return [];
    return this.state.publications
      .filter((x) => x.tenantId === a.tenantId && x.status === "published" &&
        x.liveVersionNo !== null)
      .filter((x) => {
        const live = this.versionRow(x, x.liveVersionNo)?.snapshot;
        if (!live) return false;
        return [live.titleBn, live.titleEn, live.descriptionBn,
          live.descriptionEn, live.category]
          .some((s) => s && s.toLowerCase().includes(q));
      })
      .map((x) => this.view(a, x));
  }

  // ---- submit / review / publish -----------------------------------------
  snapshotVersion(a, p, kind, source = p) {
    const versionNo = this.state.versions.filter(
      (v) => v.tenantId === p.tenantId && v.publicationId === p.id).length + 1;
    const snapshot = {};
    for (const f of SNAPSHOT_FIELDS) snapshot[f] = source[f];
    const row = {
      id: randomUUID(), tenantId: p.tenantId, publicationId: p.id,
      versionNo, kind, snapshot, wasLive: false,
      submittedBy: a.userId,
      hash: fingerprint(snapshot),
      at: new Date(this.now()).toISOString(),
    };
    this.state.versions.push(row);
    return row;
  }
  submit(actor, id, input = {}) {
    const a = this.actor(actor);
    return this.mutate(a, () => {
      const { value, duplicate } = this.idempotent(
        a, `submit:${id}`, input.idempotencyKey, input, () => {
          const p = this.findRaw(a, id);
          this.requireOwner(a, p);
          this.checkVersion(p, input.expectedVersion);
          const submittable = ["draft", "changes_requested", "published"]
            .includes(p.status) && p.pendingVersionNo === null &&
            p.scheduledVersionNo === null;
          if (!submittable) fail("INVALID_TRANSITION");
          this.gate(p); // completeness + rights declaration, listed
          let scheduledAt = null;
          if (input.scheduledAt !== undefined && input.scheduledAt !== null) {
            const t = Date.parse(input.scheduledAt);
            if (!Number.isFinite(t)) fail("VALIDATION");
            scheduledAt = new Date(t).toISOString();
          }
          const row = this.snapshotVersion(a, p, "submission");
          p.pendingVersionNo = row.versionNo;
          p.scheduledAt = scheduledAt;
          p.assignedReviewerId = null;
          // A revision under review never unpublishes the live
          // version; a first submission moves to in_review.
          if (p.status !== "published") p.status = "in_review";
          this.touch(p);
          this.audit(a, p.id, "submitted",
            { versionNo: row.versionNo, scheduled: Boolean(scheduledAt) });
          return this.view(a, p);
        });
      return { ...value, duplicate };
    });
  }
  claimReview(actor, id) {
    const a = this.actor(actor);
    return this.mutate(a, () => {
      const p = this.findRaw(a, id);
      this.requireReviewerNotOwner(a, p);
      if (p.pendingVersionNo === null) fail("INVALID_TRANSITION");
      if (p.assignedReviewerId && p.assignedReviewerId !== a.userId)
        fail("FORBIDDEN");
      p.assignedReviewerId = a.userId;
      this.touch(p);
      this.audit(a, p.id, "review_claimed", {});
      return this.view(a, p);
    });
  }
  review(actor, id, input = {}) {
    const a = this.actor(actor);
    return this.mutate(a, () => {
      const p = this.findRaw(a, id);
      this.requireReviewerNotOwner(a, p);
      this.checkVersion(p, input.expectedVersion);
      if (p.pendingVersionNo === null) fail("INVALID_TRANSITION");
      if (p.assignedReviewerId && p.assignedReviewerId !== a.userId)
        fail("FORBIDDEN");
      const decision = reqEnum(input.decision, ["approve", "request_changes"]);
      let reasonCode = null;
      let reason = null;
      if (decision === "request_changes") {
        reasonCode = reqEnum(input.reasonCode, REVIEW_REASON_CODES);
        reason = optString(input.reason, 2000);
        if (!reason) fail("REASON_REQUIRED");
      }
      const versionNo = p.pendingVersionNo;
      const row = this.versionRow(p, versionNo);
      this.state.reviews.push({
        id: randomUUID(), tenantId: p.tenantId, publicationId: p.id,
        versionNo, reviewerId: a.userId, decision, reasonCode, reason,
        at: new Date(this.now()).toISOString(),
      });
      p.pendingVersionNo = null;
      p.assignedReviewerId = null;
      if (decision === "request_changes") {
        p.scheduledAt = null;
        if (p.status !== "published") p.status = "changes_requested";
        this.touch(p);
        this.audit(a, p.id, "changes_requested", { versionNo, reasonCode });
        return this.view(a, p);
      }
      // Approve: the gate is re-checked against the submitted
      // snapshot, so approval can never bless an incomplete version.
      const probe = { ...row.snapshot };
      const missing = this.missingFields(probe);
      if (missing.length) fail("PUBLISH_GATE_FAILED", { missing });
      p.approvedVersionNo = versionNo;
      const due = p.scheduledAt && Date.parse(p.scheduledAt) > this.now();
      if (due) {
        // Honest scheduled state: approved, not live, absent from
        // the public catalogue and search until publish-due runs.
        p.scheduledVersionNo = versionNo;
        if (p.status !== "published") p.status = "scheduled";
        this.touch(p);
        this.audit(a, p.id, "approved_scheduled", { versionNo });
        return this.view(a, p);
      }
      p.scheduledAt = null;
      p.liveVersionNo = versionNo;
      row.wasLive = true;
      p.status = "published";
      this.touch(p);
      this.audit(a, p.id, "approved_published", { versionNo });
      return this.view(a, p);
    });
  }
  publishNow(actor, id) {
    const a = this.actor(actor);
    return this.mutate(a, () => {
      const p = this.findRaw(a, id);
      this.requireOwner(a, p);
      // Only an already-approved version can be published by the
      // owner; there is no direct-publish path around review.
      if (p.status !== "approved" || p.approvedVersionNo === null)
        fail("INVALID_TRANSITION");
      p.liveVersionNo = p.approvedVersionNo;
      this.versionRow(p, p.liveVersionNo).wasLive = true;
      p.scheduledAt = null;
      p.status = "published";
      this.touch(p);
      this.audit(a, p.id, "published", { versionNo: p.liveVersionNo });
      return this.view(a, p);
    });
  }
  cancelSchedule(actor, id) {
    const a = this.actor(actor);
    return this.mutate(a, () => {
      const p = this.findRaw(a, id);
      this.requireOwner(a, p);
      if (p.scheduledVersionNo === null) fail("INVALID_TRANSITION");
      p.scheduledVersionNo = null;
      p.scheduledAt = null;
      if (p.status === "scheduled") p.status = "approved";
      this.touch(p);
      this.audit(a, p.id, "schedule_cancelled", {});
      return this.view(a, p);
    });
  }
  // Host-driven transition: scheduled work goes live only when this
  // runs and reports what it did. No silent timer claims a publish.
  publishDue(actor) {
    const a = this.actor(actor);
    if (!a.isOps) fail("FORBIDDEN");
    return this.mutate(a, () => {
      let published = 0;
      let skipped = 0;
      for (const p of this.state.publications) {
        if (p.tenantId !== a.tenantId || p.scheduledVersionNo === null)
          continue;
        if (!p.scheduledAt || Date.parse(p.scheduledAt) > this.now()) {
          skipped += 1;
          continue;
        }
        if (["suspended", "taken_down", "withdrawn"].includes(p.status)) {
          skipped += 1;
          continue;
        }
        p.liveVersionNo = p.scheduledVersionNo;
        this.versionRow(p, p.liveVersionNo).wasLive = true;
        p.scheduledVersionNo = null;
        p.scheduledAt = null;
        p.status = "published";
        this.touch(p);
        this.audit(a, p.id, "scheduled_published",
          { versionNo: p.liveVersionNo });
        published += 1;
      }
      return { published, skipped };
    });
  }
  // Minor typo correction on the live version, inside a stated
  // limit; anything larger is a revision and goes through review.
  correctTypo(actor, id, input = {}) {
    const a = this.actor(actor);
    return this.mutate(a, () => {
      const p = this.findRaw(a, id);
      this.requireOwner(a, p);
      if (p.status !== "published" || p.pendingVersionNo !== null ||
          p.scheduledVersionNo !== null)
        fail("INVALID_TRANSITION");
      const allowed = ["titleBn", "titleEn", "descriptionBn", "descriptionEn"];
      for (const k of Object.keys(input))
        if (!allowed.includes(k) && k !== "expectedVersion")
          fail("VALIDATION");
      this.checkVersion(p, input.expectedVersion);
      const live = this.versionRow(p, p.liveVersionNo).snapshot;
      let total = 0;
      const next = {};
      for (const f of allowed) {
        if (input[f] === undefined) continue;
        next[f] = reqString(input[f], f.startsWith("title") ? 200 : 5000);
        total += editDistance(live[f] ?? "", next[f], TYPO_MAX_EDIT_DISTANCE);
        if (total > TYPO_MAX_EDIT_DISTANCE) fail("VALIDATION");
      }
      if (!Object.keys(next).length || total === 0) fail("VALIDATION");
      for (const [f, v] of Object.entries(next)) p[f] = v;
      // Snapshot the live version plus the correction only: an
      // unreviewed working-copy revision must not ride along.
      const row = this.snapshotVersion(a, p, "minor_correction",
        { ...live, ...next });
      row.wasLive = true;
      p.liveVersionNo = row.versionNo;
      p.approvedVersionNo = row.versionNo;
      this.touch(p);
      this.audit(a, p.id, "typo_corrected", { versionNo: row.versionNo });
      return this.view(a, p);
    });
  }

  // ---- suspend / withdraw / takedown / appeal ----------------------------
  suspend(actor, id, input = {}) {
    const a = this.actor(actor);
    return this.mutate(a, () => {
      const p = this.findRaw(a, id);
      this.requireReviewerNotOwner(a, p);
      if (!["published", "scheduled", "approved"].includes(p.status))
        fail("INVALID_TRANSITION");
      const reason = optString(input.reason, 2000);
      if (!reason) fail("REASON_REQUIRED");
      p.status = "suspended";
      p.suspendReason = reason;
      p.pendingVersionNo = null;
      p.scheduledVersionNo = null;
      p.scheduledAt = null;
      this.touch(p);
      this.audit(a, p.id, "suspended", {});
      return this.view(a, p);
    });
  }
  reinstate(actor, id) {
    const a = this.actor(actor);
    return this.mutate(a, () => {
      const p = this.findRaw(a, id);
      this.requireReviewerNotOwner(a, p);
      if (p.status !== "suspended") fail("INVALID_TRANSITION");
      // Reinstatement goes back through review, never straight live.
      const source = p.liveVersionNo
        ? this.versionRow(p, p.liveVersionNo).snapshot : p;
      const row = this.snapshotVersion(
        { ...a, userId: p.ownerId }, p, "submission", source);
      p.pendingVersionNo = row.versionNo;
      p.status = "in_review";
      p.suspendReason = null;
      this.touch(p);
      this.audit(a, p.id, "reinstated_to_review", { versionNo: row.versionNo });
      return this.view(a, p);
    });
  }
  withdraw(actor, id, input = {}) {
    const a = this.actor(actor);
    return this.mutate(a, () => {
      const p = this.findRaw(a, id);
      this.requireOwner(a, p);
      if (p.status === "withdrawn" || p.status === "taken_down")
        fail("INVALID_TRANSITION");
      p.status = "withdrawn";
      p.pendingVersionNo = null;
      p.scheduledVersionNo = null;
      p.scheduledAt = null;
      this.touch(p);
      // History is kept: versions, reviews and audit stay readable
      // by owner/ops; only public visibility ends.
      this.audit(a, p.id, "withdrawn",
        { reason: optString(input.reason, 2000) });
      return this.view(a, p);
    });
  }
  takedown(actor, id, input = {}) {
    const a = this.actor(actor);
    return this.mutate(a, () => {
      const p = this.findRaw(a, id);
      if (!a.isOps) fail("FORBIDDEN");
      if (p.ownerId === a.userId) fail("SELF_REVIEW_FORBIDDEN");
      if (!["published", "scheduled", "approved", "suspended"]
          .includes(p.status))
        fail("INVALID_TRANSITION");
      const reasonCode = reqEnum(input.reasonCode, TAKEDOWN_REASON_CODES);
      const reason = optString(input.reason, 2000);
      if (!reason) fail("REASON_REQUIRED");
      p.status = "taken_down";
      p.takedownReasonCode = reasonCode;
      p.takedownBy = a.userId;
      p.pendingVersionNo = null;
      p.scheduledVersionNo = null;
      p.scheduledAt = null;
      this.touch(p);
      this.audit(a, p.id, "taken_down", { reasonCode });
      return this.view(a, p);
    });
  }
  appeal(actor, id, input = {}) {
    const a = this.actor(actor);
    return this.mutate(a, () => {
      const p = this.findRaw(a, id);
      this.requireOwner(a, p);
      if (!["taken_down", "suspended"].includes(p.status))
        fail("INVALID_TRANSITION");
      const statement = optString(input.statement, 5000);
      if (!statement) fail("REASON_REQUIRED");
      const mine = this.state.appeals.filter(
        (x) => x.tenantId === p.tenantId && x.publicationId === p.id);
      if (mine.some((x) => x.status === "pending")) fail("APPEAL_PENDING");
      if (mine.length >= this.maxAppealsPerPublication) fail("LIMIT_EXCEEDED");
      const row = {
        id: randomUUID(), tenantId: p.tenantId, publicationId: p.id,
        statement, status: "pending", decidedBy: null,
        decisionReason: null, at: new Date(this.now()).toISOString(),
      };
      this.state.appeals.push(row);
      this.audit(a, p.id, "appeal_filed", { appealId: row.id });
      return { id: row.id, status: row.status, publicationId: p.id };
    });
  }
  decideAppeal(actor, id, input = {}) {
    const a = this.actor(actor);
    return this.mutate(a, () => {
      const p = this.findRaw(a, id);
      if (!a.isOps) fail("FORBIDDEN");
      if (p.ownerId === a.userId) fail("SELF_REVIEW_FORBIDDEN");
      // The person who took it down does not judge the appeal.
      if (p.takedownBy && p.takedownBy === a.userId) fail("FORBIDDEN");
      const row = this.state.appeals.find(
        (x) => x.tenantId === p.tenantId && x.publicationId === p.id &&
               x.status === "pending");
      if (!row) fail("INVALID_TRANSITION");
      const decision = reqEnum(input.decision, ["uphold", "reject"]);
      const reason = optString(input.reason, 2000);
      if (!reason) fail("REASON_REQUIRED");
      row.status = decision === "uphold" ? "upheld" : "rejected";
      row.decidedBy = a.userId;
      row.decisionReason = reason;
      if (decision === "uphold") {
        // Restored to approved, never straight back live: the owner
        // publishes explicitly, and the takedown stays in history.
        p.status = "approved";
        p.takedownReasonCode = null;
        p.takedownBy = null;
        p.suspendReason = null;
      }
      this.touch(p);
      this.audit(a, p.id, "appeal_decided",
        { appealId: row.id, decision });
      return this.view(a, p);
    });
  }

  // ---- buyer access / file delivery ---------------------------------------
  // Existing-buyer terms are read from the version they bought:
  // price and fee split bound to that snapshot never move under them.
  async checkBuyerAccess(actor, id, input = {}) {
    const a = this.actor(actor);
    const p = this.findRaw(a, id);
    const purchased = input.purchasedVersionNo ?? null;
    let terms = null;
    if (purchased !== null) {
      if (!Number.isSafeInteger(purchased)) fail("VALIDATION");
      const row = this.versionRow(p, purchased);
      if (!row || !row.wasLive) fail("NOT_FOUND");
      // A claimed purchase is never taken on the caller's word: the
      // host entitlement port must confirm it, or access is a 503.
      if (!this.entitlements?.check) fail("ENTITLEMENT_UNAVAILABLE");
      const confirmed = await this.entitlements.check({
        tenantId: a.tenantId, userId: a.userId, publicationId: p.id,
        purchasedVersionNo: purchased,
      });
      if (!confirmed) fail("NO_ACCESS");
      terms = {
        versionNo: row.versionNo,
        priceMinor: row.snapshot.priceMinor,
        currency: row.snapshot.currency,
        creatorShareBps: row.snapshot.creatorShareBps,
        platformShareBps: 10000 - row.snapshot.creatorShareBps,
      };
    }
    if (p.status === "taken_down" &&
        REVOKING_TAKEDOWNS.has(p.takedownReasonCode))
      fail("ACCESS_REVOKED");
    if (p.status !== "published") {
      // Suspended/withdrawn/other takedown: existing buyers keep
      // access, new access is closed.
      if (purchased !== null) return { access: "existing_buyer", terms };
      fail("NOT_AVAILABLE");
    }
    const live = this.versionRow(p, p.liveVersionNo).snapshot;
    if (live.isFree) return { access: "free", terms };
    if (purchased !== null) return { access: "existing_buyer", terms };
    if (!this.entitlements?.check) fail("ENTITLEMENT_UNAVAILABLE");
    const ok = await this.entitlements.check({
      tenantId: a.tenantId, userId: a.userId, publicationId: p.id,
    });
    if (!ok) fail("NO_ACCESS");
    return { access: "entitled", terms };
  }
  async requestFileDelivery(actor, id, input = {}) {
    const a = this.actor(actor);
    return this.mutateAsync(a, async () => {
      const p = this.findRaw(a, id);
      const rel = this.relation(a, p);
      if (!rel) fail("NOT_FOUND");
      const live = p.liveVersionNo
        ? this.versionRow(p, p.liveVersionNo).snapshot : null;
      const pending = p.pendingVersionNo
        ? this.versionRow(p, p.pendingVersionNo).snapshot : null;
      const src = rel === "owner" || rel === "ops" ? p
        : rel === "reviewer" && pending ? pending : live;
      if (!src) fail("NOT_AVAILABLE");
      if (rel !== "owner" && rel !== "ops" && !(rel === "reviewer" && pending))
        await this.checkBuyerAccess(actor, id, input);
      if (src.bodyText && !src.fileRef)
        return { delivery: "body", bodyText: src.bodyText };
      if (!src.fileRef) fail("NOT_AVAILABLE");
      // The file itself moves only through the host file port. An
      // unbound port is an honest 503 — no invented link, ever.
      if (!this.fileDelivery?.issue) fail("FILE_DELIVERY_BLOCKED");
      const issued = await this.fileDelivery.issue({
        tenantId: a.tenantId, userId: a.userId,
        publicationId: p.id, fileRef: src.fileRef,
      });
      const token = typeof issued?.token === "string" && issued.token
        ? issued.token : null;
      if (!token) fail("FILE_DELIVERY_BLOCKED");
      this.audit(a, p.id, "file_delivery_issued", {});
      return { delivery: "file", token };
    });
  }

  // ---- history -------------------------------------------------------------
  requireHistoryReader(a, p) {
    const rel = this.relation(a, p);
    if (!rel || rel === "public") fail("NOT_FOUND");
  }
  listVersions(actor, id) {
    const a = this.actor(actor);
    const p = this.findRaw(a, id);
    this.requireHistoryReader(a, p);
    return this.state.versions
      .filter((v) => v.tenantId === p.tenantId && v.publicationId === p.id)
      .map((v) => ({
        versionNo: v.versionNo, kind: v.kind, hash: v.hash,
        wasLive: v.wasLive, submittedBy: v.submittedBy,
        titleBn: v.snapshot.titleBn, titleEn: v.snapshot.titleEn,
        priceMinor: v.snapshot.priceMinor, currency: v.snapshot.currency,
        creatorShareBps: v.snapshot.creatorShareBps,
        platformShareBps: v.snapshot.creatorShareBps === null
          ? null : 10000 - v.snapshot.creatorShareBps,
        rightsBasis: v.snapshot.rightsBasis,
      }));
  }
  versionDiff(actor, id, versionNo) {
    const a = this.actor(actor);
    const p = this.findRaw(a, id);
    this.requireHistoryReader(a, p);
    if (!Number.isSafeInteger(versionNo)) fail("VALIDATION");
    const row = this.versionRow(p, versionNo);
    if (!row) fail("NOT_FOUND");
    const prev = this.versionRow(p, versionNo - 1);
    const changedFields = SNAPSHOT_FIELDS.filter((f) =>
      !prev || prev.snapshot[f] !== row.snapshot[f]);
    // Field names only: file references and rights statements never
    // ride along in a diff payload.
    return { versionNo, against: prev ? prev.versionNo : null, changedFields };
  }
  listReviews(actor, id) {
    const a = this.actor(actor);
    const p = this.findRaw(a, id);
    this.requireHistoryReader(a, p);
    return structuredClone(this.state.reviews.filter(
      (r) => r.tenantId === p.tenantId && r.publicationId === p.id));
  }
  listAppeals(actor, id) {
    const a = this.actor(actor);
    const p = this.findRaw(a, id);
    const rel = this.relation(a, p);
    if (rel !== "owner" && rel !== "ops") fail("NOT_FOUND");
    return structuredClone(this.state.appeals.filter(
      (r) => r.tenantId === p.tenantId && r.publicationId === p.id));
  }
  listAudit(actor, id) {
    const a = this.actor(actor);
    const p = this.findRaw(a, id);
    const rel = this.relation(a, p);
    if (rel !== "owner" && rel !== "ops") fail("NOT_FOUND");
    return structuredClone(this.state.audit.filter(
      (r) => r.tenantId === p.tenantId && r.publicationId === p.id));
  }
}
