// Product review service (steps 426-430): a review exists only on
// a purchase the host purchase/entitlement port verifies — seller,
// purchased version and refund state come from that port, never
// the payload, and an unbound port is an honest 503. One review
// per purchase, no self-review, aggregate computed from published
// rows only with average null when there are none (no sample or
// invented rating anywhere). Personal info / external links /
// duplicate text go to moderation instead of publishing; reports
// never hide a review by themselves, only a moderator decision
// does, and the moderator is never author, seller or reporter.
// Seller gets one active response, itself moderated for personal
// info. Buyer identity is hidden from public and seller views.
// Reputation effects leave through an outbox, never a direct score.
// In-memory reference store; migrations/ mirrors it in PostgreSQL
// (not yet run live). Actor, tenant and role come from the host
// session argument only.
import { randomUUID, createHash } from "node:crypto";
import { fail } from "./errors.js";

export const REVIEW_STATUSES = Object.freeze(
  ["published", "pending_moderation", "removed", "withdrawn"]);
export const RESPONSE_STATUSES = Object.freeze(
  ["published", "pending_moderation", "removed", "withdrawn"]);
export const REPORT_REASON_CODES = Object.freeze(
  ["spam", "abuse", "personal_info", "misleading", "irrelevant", "other"]);
export const REMOVAL_REASON_CODES = Object.freeze(
  [...REPORT_REASON_CODES, "policy"]);
export const CONTENT_FLAGS = Object.freeze(
  ["personal_info", "external_link", "duplicate_text"]);
const MODERATORS = new Set(["moderator", "review_moderator", "ops"]);
const SYSTEM = new Set(["ops", "system"]);
// Aggregate/identity claims a caller must never supply.
const FAKE_FIELDS = [
  "averageRating", "ratingCount", "reviewCount", "salesCount",
  "buyerCount", "helpfulCount", "verified", "verifiedPurchase",
  "isVerified", "sellerId", "buyerId", "tenantId", "status",
  "purchaseId", "purchaseRefunded", "refunded",
];
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const RATE_LIMIT = 120;
const RATE_WINDOW_MS = 60_000;
const EMAIL_RE = /[^\s@]+@[^\s@]+\.[^\s@]+/;
const LINK_RE = /(https?:\/\/|www\.)[^\s]+/i;

const fingerprint = (obj) =>
  createHash("sha256").update(JSON.stringify(obj)).digest("hex");
const normText = (s) => s.trim().replace(/\s+/g, " ").toLowerCase();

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
function reqRating(v) {
  if (!Number.isSafeInteger(v) || v < 1 || v > 5) fail("VALIDATION");
  return v;
}
// Review text is stored as plain text: markup is stripped, control
// characters removed; screens escape on render regardless.
function cleanBody(v, max = 5000) {
  if (typeof v !== "string") fail("VALIDATION");
  const t = v.replace(/<[^>]*>/g, " ")
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "")
    .trim().replace(/\s+/g, " ");
  if (!t || t.length > max) fail("VALIDATION");
  return t;
}
function contentFlags(body) {
  const flags = [];
  const digits = body.replace(/[^\d]/g, "");
  const phoneLike = /\+?\d[\d\s-]{7,}\d/.test(body) && digits.length >= 9;
  if (EMAIL_RE.test(body) || phoneLike) flags.push("personal_info");
  if (LINK_RE.test(body)) flags.push("external_link");
  return flags;
}
const round2 = (n) => Math.round(n * 100) / 100;

export class ReviewService {
  constructor({ auditSink = null, purchasePort = null,
    entitlements = null, reputationPort = null,
    now = () => Date.now(), maxEdits = 3, maxResponseEdits = 3 } = {}) {
    for (const [k, v] of Object.entries({ maxEdits, maxResponseEdits }))
      if (!Number.isSafeInteger(v) || v < 1) fail("VALIDATION", k);
    this.auditSink = auditSink;
    // Host binds one of: purchasePort.verify(...) or the
    // entitlement port's verifyPurchase(...). Neither bound means
    // no review can be created — honest 503, never a guess.
    this.purchasePort = purchasePort ??
      (entitlements?.verifyPurchase
        ? { verify: (q) => entitlements.verifyPurchase(q) } : null);
    this.reputationPort = reputationPort;
    this.now = now;
    this.maxEdits = maxEdits;
    this.maxResponseEdits = maxResponseEdits;
    this.seq = 0;
    this.state = {
      reviews: [], responses: [], reports: [], edits: [],
      helpfulVotes: [], audit: [], idempotency: [], reputationOutbox: [],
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
  // Every mutation runs against a snapshot: any failure restores
  // the whole prior state — no partial writes.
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
  audit(a, reviewId, action, detail = {}) {
    const row = {
      id: randomUUID(), tenantId: a.tenantId, reviewId,
      actorId: a.userId, role: a.role, action, detail,
      at: new Date(this.now()).toISOString(),
    };
    if (this.auditSink) {
      try { this.auditSink(structuredClone(row)); }
      catch { fail("AUDIT_UNAVAILABLE"); }
    }
    this.state.audit.push(row);
  }
  checkVersion(r, expectedVersion) {
    if (expectedVersion === undefined || expectedVersion === null) return;
    if (!Number.isSafeInteger(expectedVersion) || expectedVersion !== r.version)
      fail("VERSION_CONFLICT");
  }
  touch(r) {
    r.version += 1;
    r.updatedAt = new Date(this.now()).toISOString();
  }
  isModerator(a) { return MODERATORS.has(a.role) || a.isOps; }
  requireSignedIn(a) { if (a.role === "guest") fail("FORBIDDEN"); }

  // ---- lookup / views ---------------------------------------------------
  findRaw(a, id) {
    const r = this.state.reviews.find(
      (x) => x.tenantId === a.tenantId && x.id === id);
    if (!r) fail("NOT_FOUND"); // other tenant reads as absent
    return r;
  }
  responseOf(r) {
    return this.state.responses.find(
      (x) => x.tenantId === r.tenantId && x.reviewId === r.id &&
        (x.status === "published" || x.status === "pending_moderation")) ?? null;
  }
  helpfulCount(r) {
    return this.state.helpfulVotes.filter(
      (x) => x.tenantId === r.tenantId && x.reviewId === r.id).length;
  }
  relation(a, r) {
    if (r.buyerId === a.userId) return "author";
    if (this.isModerator(a)) return "moderator";
    if (r.sellerId === a.userId) return "seller";
    return "public";
  }
  // Visibility: public and seller see published reviews only;
  // author and moderator see every state. Anything else is
  // NOT_FOUND so pending/removed existence never leaks.
  visible(a, r) {
    const rel = this.relation(a, r);
    if (rel === "author" || rel === "moderator") return rel;
    return r.status === "published" ? rel : null;
  }
  responseView(a, r, rel) {
    const resp = this.responseOf(r);
    if (!resp) return null;
    const privileged = rel === "moderator" ||
      (rel === "seller" && resp.sellerId === a.userId);
    if (resp.status !== "published" && !privileged) return null;
    const out = {
      id: resp.id, body: resp.body, locale: resp.locale,
      status: resp.status, editCount: resp.editCount,
      version: resp.version,
    };
    if (privileged) out.flags = [...resp.flags];
    return out;
  }
  view(a, r) {
    const rel = this.visible(a, r);
    if (!rel) fail("NOT_FOUND");
    const out = {
      id: r.id, productId: r.productId, rating: r.rating,
      body: r.body, locale: r.locale, status: r.status,
      purchasedVersion: r.purchasedVersion,
      purchaseRefunded: r.purchaseRefunded,
      verifiedPurchase: true, // by construction: port-verified only
      editedAfterResponse: r.editedAfterResponse,
      editCount: r.editCount,
      helpfulCount: this.helpfulCount(r),
      response: this.responseView(a, r, rel),
      version: r.version,
      createdAt: r.createdAt, updatedAt: r.updatedAt,
    };
    if (rel === "author" || rel === "moderator") {
      out.buyerId = r.buyerId;
      out.purchaseId = r.purchaseId;
      out.flags = [...r.flags];
      out.removalReasonCode = r.removalReasonCode;
    }
    if (rel === "moderator") {
      out.sellerId = r.sellerId;
      out.reportCount = this.state.reports.filter(
        (x) => x.tenantId === r.tenantId && x.reviewId === r.id).length;
      out.pendingReportCount = this.state.reports.filter(
        (x) => x.tenantId === r.tenantId && x.reviewId === r.id &&
          x.status === "pending").length;
    }
    return out;
  }

  // ---- aggregate ---------------------------------------------------------
  aggregateRows(rows) {
    const distribution = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
    let sum = 0, refundedCount = 0;
    for (const r of rows) {
      distribution[r.rating] += 1;
      sum += r.rating;
      if (r.purchaseRefunded) refundedCount += 1;
    }
    return {
      count: rows.length,
      // Honest null when there is nothing to average — never 0,
      // never a sample or smoothed figure dressed as real.
      average: rows.length ? round2(sum / rows.length) : null,
      distribution, refundedCount,
    };
  }
  aggregate(actor, productId, filter = {}) {
    const a = this.actor(actor);
    const pid = reqId(productId);
    let rows = this.state.reviews.filter((x) =>
      x.tenantId === a.tenantId && x.productId === pid &&
      x.status === "published");
    const byVersionMap = new Map();
    for (const r of rows) {
      const key = r.purchasedVersion === null ? null : String(r.purchasedVersion);
      if (!byVersionMap.has(key)) byVersionMap.set(key, []);
      byVersionMap.get(key).push(r);
    }
    const byVersion = [...byVersionMap.entries()].map(([version, rs]) => ({
      version, ...this.aggregateRows(rs),
    }));
    if (filter.version !== undefined && filter.version !== null)
      rows = rows.filter((r) =>
        String(r.purchasedVersion) === String(filter.version));
    return { productId: pid, ...this.aggregateRows(rows), byVersion };
  }
  listProductReviews(actor, productId, filter = {}) {
    const a = this.actor(actor);
    const pid = reqId(productId);
    let rows = this.state.reviews.filter((x) =>
      x.tenantId === a.tenantId && x.productId === pid &&
      x.status === "published");
    if (filter.version !== undefined && filter.version !== null)
      rows = rows.filter((r) =>
        String(r.purchasedVersion) === String(filter.version));
    if (filter.rating !== undefined && filter.rating !== null) {
      const wanted = typeof filter.rating === "string" &&
        /^[1-5]$/.test(filter.rating) ? Number(filter.rating)
        : reqRating(filter.rating);
      rows = rows.filter((r) => r.rating === wanted);
    }
    rows = [...rows].sort((x, y) => y.seq - x.seq);
    return {
      aggregate: this.aggregate(actor, pid, filter),
      reviews: rows.map((r) => this.view(a, r)),
    };
  }
  getReview(actor, id) {
    const a = this.actor(actor);
    return this.view(a, this.findRaw(a, reqId(id)));
  }
  listMyReviews(actor) {
    const a = this.actor(actor);
    this.requireSignedIn(a);
    return this.state.reviews
      .filter((x) => x.tenantId === a.tenantId && x.buyerId === a.userId)
      .sort((x, y) => y.seq - x.seq)
      .map((r) => this.view(a, r));
  }

  // ---- reputation outbox ---------------------------------------------------
  emitReputation(r, type) {
    this.state.reputationOutbox.push({
      id: randomUUID(), tenantId: r.tenantId, type,
      reviewId: r.id, productId: r.productId, sellerId: r.sellerId,
      rating: r.rating, status: "pending", attempts: 0,
    });
  }
  async deliverReputationEvents(actor) {
    const a = this.actor(actor);
    if (!SYSTEM.has(a.role) && !a.isOps) fail("FORBIDDEN");
    const pending = this.state.reputationOutbox.filter(
      (x) => x.tenantId === a.tenantId && x.status === "pending");
    if (!this.reputationPort?.emit)
      return { portBound: false, delivered: 0, pending: pending.length };
    let delivered = 0;
    for (const ev of pending) {
      try {
        await this.reputationPort.emit(structuredClone(ev));
        ev.status = "delivered";
        delivered += 1;
      } catch {
        ev.attempts += 1; // stays pending; never claimed delivered
      }
    }
    return {
      portBound: true, delivered,
      pending: pending.length - delivered,
    };
  }
  listReputationOutbox(actor) {
    const a = this.actor(actor);
    if (!this.isModerator(a)) fail("FORBIDDEN");
    return structuredClone(this.state.reputationOutbox.filter(
      (x) => x.tenantId === a.tenantId));
  }

  // ---- create (verified purchase only) -------------------------------------
  async createReview(actor, input = {}) {
    const a = this.actor(actor);
    this.requireSignedIn(a);
    return this.mutateAsync(a, async () => {
      rejectFakeFields(input);
      const productId = reqId(input.productId);
      const purchaseRef = (() => {
        const t = reqString(input.purchaseRef, 200);
        if (/^[a-z][a-z0-9+.-]*:/i.test(t) || t.startsWith("//") ||
            t.includes("..") || t.includes("\\") || /\s/.test(t))
          fail("VALIDATION");
        return t;
      })();
      const rating = reqRating(input.rating);
      const body = cleanBody(input.body);
      const locale = reqEnum(input.locale ?? "bn", ["bn", "en"]);
      const payload = { productId, purchaseRef, rating, body, locale };
      let idemKey = null;
      if (input.idempotencyKey !== undefined && input.idempotencyKey !== null) {
        idemKey = reqString(input.idempotencyKey, 200);
        const prior = this.state.idempotency.find((x) =>
          x.tenantId === a.tenantId && x.actorId === a.userId &&
          x.operation === "create_review" && x.key === idemKey);
        if (prior) {
          if (prior.fingerprint !== fingerprint(payload))
            fail("IDEMPOTENCY_CONFLICT");
          const current = this.state.reviews.find((x) =>
            x.tenantId === a.tenantId && x.id === prior.result.id);
          return { ...(current ? this.view(a, current)
            : structuredClone(prior.result)), duplicate: true };
        }
      }
      if (!this.purchasePort?.verify)
        fail("PURCHASE_VERIFICATION_UNAVAILABLE");
      let proof;
      try {
        proof = await this.purchasePort.verify({
          tenantId: a.tenantId, buyerId: a.userId, productId, purchaseRef,
        });
      } catch { fail("PURCHASE_VERIFICATION_UNAVAILABLE"); }
      if (proof === null || proof === undefined || proof === false)
        fail("PURCHASE_NOT_VERIFIED");
      if (typeof proof !== "object") fail("PURCHASE_VERIFICATION_UNAVAILABLE");
      if (proof.status !== undefined && proof.status !== "completed" &&
          proof.verified !== true)
        fail("PURCHASE_NOT_VERIFIED");
      if (proof.status === undefined && proof.verified !== true)
        fail("PURCHASE_VERIFICATION_UNAVAILABLE"); // malformed port reply
      const purchaseId = (() => {
        try { return reqId(proof.purchaseId); }
        catch { fail("PURCHASE_VERIFICATION_UNAVAILABLE"); }
      })();
      const sellerId = (() => {
        try { return reqId(proof.sellerId); }
        catch { fail("PURCHASE_VERIFICATION_UNAVAILABLE"); }
      })();
      if (proof.productId !== undefined && proof.productId !== productId)
        fail("PURCHASE_NOT_VERIFIED");
      if (proof.buyerId !== undefined && proof.buyerId !== a.userId)
        fail("PURCHASE_NOT_VERIFIED");
      if (proof.tenantId !== undefined && proof.tenantId !== a.tenantId)
        fail("PURCHASE_NOT_VERIFIED");
      let purchasedVersion = proof.purchasedVersion ?? null;
      if (purchasedVersion !== null &&
          !(Number.isSafeInteger(purchasedVersion) && purchasedVersion >= 1) &&
          !(typeof purchasedVersion === "string" &&
            purchasedVersion.length <= 40 && purchasedVersion.trim()))
        fail("PURCHASE_VERIFICATION_UNAVAILABLE");
      if (typeof purchasedVersion === "string")
        purchasedVersion = purchasedVersion.trim();
      if (proof.refunded !== undefined &&
          typeof proof.refunded !== "boolean")
        fail("PURCHASE_VERIFICATION_UNAVAILABLE");
      if (sellerId === a.userId) fail("SELF_REVIEW_FORBIDDEN");
      if (proof.refunded === true) fail("PURCHASE_REFUNDED");
      const existing = this.state.reviews.find((x) =>
        x.tenantId === a.tenantId && x.purchaseId === purchaseId);
      if (existing) fail("DUPLICATE_REVIEW");
      const flags = contentFlags(body);
      const duplicateText = this.state.reviews.some((x) =>
        x.tenantId === a.tenantId && x.buyerId === a.userId &&
        x.status !== "withdrawn" && x.status !== "removed" &&
        normText(x.body) === normText(body));
      if (duplicateText) flags.push("duplicate_text");
      const at = new Date(this.now()).toISOString();
      const r = {
        id: randomUUID(), tenantId: a.tenantId, productId,
        purchaseId, buyerId: a.userId, sellerId, purchasedVersion,
        purchaseRefunded: false, rating, body, locale,
        status: flags.length ? "pending_moderation" : "published",
        flags, editCount: 0, editedAfterResponse: false,
        removalReasonCode: null, removalReason: null,
        version: 1, seq: ++this.seq, createdAt: at, updatedAt: at,
      };
      this.state.reviews.push(r);
      this.audit(a, r.id, "review_created",
        { productId, rating, status: r.status, flags: [...flags] });
      if (r.status === "published") this.emitReputation(r, "review_published");
      const result = this.view(a, r);
      if (idemKey)
        this.state.idempotency.push({
          tenantId: a.tenantId, actorId: a.userId,
          operation: "create_review", key: idemKey,
          fingerprint: fingerprint(payload),
          result: structuredClone(result),
        });
      return result;
    });
  }

  // ---- author edit / withdraw ----------------------------------------------
  editReview(actor, id, input = {}) {
    const a = this.actor(actor);
    this.requireSignedIn(a);
    return this.mutate(a, () => {
      rejectFakeFields(input);
      const r = this.findRaw(a, reqId(id));
      if (r.buyerId !== a.userId) fail("NOT_FOUND");
      if (r.status !== "published" && r.status !== "pending_moderation")
        fail("INVALID_TRANSITION");
      this.checkVersion(r, input.expectedVersion);
      if (r.editCount >= this.maxEdits) fail("EDIT_LIMIT");
      if (input.rating === undefined && input.body === undefined &&
          input.locale === undefined) fail("VALIDATION");
      const rating = input.rating === undefined ? r.rating : reqRating(input.rating);
      const body = input.body === undefined ? r.body : cleanBody(input.body);
      const locale = input.locale === undefined ? r.locale
        : reqEnum(input.locale, ["bn", "en"]);
      this.state.edits.push({
        id: randomUUID(), tenantId: a.tenantId, reviewId: r.id,
        target: "review", actorId: a.userId,
        before: { rating: r.rating, body: r.body, locale: r.locale },
        after: { rating, body, locale },
        at: new Date(this.now()).toISOString(),
      });
      const wasPublished = r.status === "published";
      const flags = contentFlags(body);
      const duplicateText = this.state.reviews.some((x) =>
        x.tenantId === a.tenantId && x.buyerId === a.userId &&
        x.id !== r.id && x.status !== "withdrawn" &&
        x.status !== "removed" && normText(x.body) === normText(body));
      if (duplicateText) flags.push("duplicate_text");
      r.rating = rating; r.body = body; r.locale = locale;
      r.flags = flags;
      r.status = flags.length ? "pending_moderation" : "published";
      r.editCount += 1;
      if (this.responseOf(r)) r.editedAfterResponse = true;
      this.touch(r);
      this.audit(a, r.id, "review_edited",
        { rating, status: r.status, flags: [...flags] });
      if (wasPublished && r.status === "published")
        this.emitReputation(r, "review_updated");
      if (!wasPublished && r.status === "published")
        this.emitReputation(r, "review_published");
      if (wasPublished && r.status !== "published")
        this.emitReputation(r, "review_unpublished");
      return this.view(a, r);
    });
  }
  withdrawReview(actor, id) {
    const a = this.actor(actor);
    this.requireSignedIn(a);
    return this.mutate(a, () => {
      const r = this.findRaw(a, reqId(id));
      if (r.buyerId !== a.userId) fail("NOT_FOUND");
      if (r.status !== "published" && r.status !== "pending_moderation")
        fail("INVALID_TRANSITION");
      const wasPublished = r.status === "published";
      r.status = "withdrawn";
      this.touch(r);
      this.audit(a, r.id, "review_withdrawn", {});
      if (wasPublished) this.emitReputation(r, "review_unpublished");
      return this.view(a, r);
    });
  }
  listEdits(actor, id) {
    const a = this.actor(actor);
    const r = this.findRaw(a, reqId(id));
    const rel = this.relation(a, r);
    if (rel === "public") fail("NOT_FOUND");
    // Response edit history can hold moderated personal info:
    // the author never sees it; the seller never sees review edits.
    return structuredClone(this.state.edits.filter((x) =>
      x.tenantId === a.tenantId && x.reviewId === r.id &&
      (rel === "moderator" ||
        (rel === "author" && x.target === "review") ||
        (rel === "seller" && x.target === "response"))));
  }

  // ---- seller response -------------------------------------------------------
  respond(actor, id, input = {}) {
    const a = this.actor(actor);
    this.requireSignedIn(a);
    return this.mutate(a, () => {
      rejectFakeFields(input);
      const r = this.findRaw(a, reqId(id));
      if (r.status !== "published" || r.sellerId !== a.userId)
        fail("NOT_FOUND");
      const removedBefore = this.state.responses.some((x) =>
        x.tenantId === a.tenantId && x.reviewId === r.id &&
        x.status === "removed");
      if (removedBefore) fail("INVALID_TRANSITION");
      if (this.responseOf(r)) fail("DUPLICATE_RESPONSE");
      const body = cleanBody(input.body, 3000);
      const locale = reqEnum(input.locale ?? "bn", ["bn", "en"]);
      const flags = contentFlags(body);
      const at = new Date(this.now()).toISOString();
      const resp = {
        id: randomUUID(), tenantId: a.tenantId, reviewId: r.id,
        sellerId: a.userId, body, locale,
        status: flags.length ? "pending_moderation" : "published",
        flags, editCount: 0, version: 1, createdAt: at, updatedAt: at,
      };
      this.state.responses.push(resp);
      this.audit(a, r.id, "response_created",
        { responseId: resp.id, status: resp.status, flags: [...flags] });
      return this.view(a, r);
    });
  }
  // Seller/system result when the review itself is not visible to
  // them (pending/removed): report the response/refund state
  // without leaking the review or rolling the mutation back.
  sellerResult(a, r) {
    if (this.visible(a, r)) return this.view(a, r);
    return { id: r.id, productId: r.productId, status: r.status,
      purchaseRefunded: r.purchaseRefunded,
      response: this.responseView(a, r, "seller") };
  }
  ownResponse(a, id) {
    const r = this.findRaw(a, reqId(id));
    const resp = this.responseOf(r);
    if (!resp || resp.sellerId !== a.userId) fail("NOT_FOUND");
    return { r, resp };
  }
  editResponse(actor, id, input = {}) {
    const a = this.actor(actor);
    this.requireSignedIn(a);
    return this.mutate(a, () => {
      rejectFakeFields(input);
      const { r, resp } = this.ownResponse(a, id);
      this.checkVersion(resp, input.expectedVersion);
      if (resp.editCount >= this.maxResponseEdits) fail("EDIT_LIMIT");
      if (input.body === undefined && input.locale === undefined)
        fail("VALIDATION");
      const body = input.body === undefined ? resp.body
        : cleanBody(input.body, 3000);
      const locale = input.locale === undefined ? resp.locale
        : reqEnum(input.locale, ["bn", "en"]);
      this.state.edits.push({
        id: randomUUID(), tenantId: a.tenantId, reviewId: r.id,
        target: "response", actorId: a.userId,
        before: { body: resp.body, locale: resp.locale },
        after: { body, locale },
        at: new Date(this.now()).toISOString(),
      });
      const flags = contentFlags(body);
      resp.body = body; resp.locale = locale; resp.flags = flags;
      resp.status = flags.length ? "pending_moderation" : "published";
      resp.editCount += 1;
      this.touch(resp);
      this.audit(a, r.id, "response_edited",
        { responseId: resp.id, status: resp.status, flags: [...flags] });
      return this.sellerResult(a, r);
    });
  }
  withdrawResponse(actor, id) {
    const a = this.actor(actor);
    this.requireSignedIn(a);
    return this.mutate(a, () => {
      const { r, resp } = this.ownResponse(a, id);
      resp.status = "withdrawn";
      this.touch(resp);
      this.audit(a, r.id, "response_withdrawn", { responseId: resp.id });
      return this.sellerResult(a, r);
    });
  }

  // ---- reports ----------------------------------------------------------------
  report(actor, id, input = {}) {
    const a = this.actor(actor);
    this.requireSignedIn(a);
    return this.mutate(a, () => {
      const r = this.findRaw(a, reqId(id));
      if (r.status !== "published") fail("NOT_FOUND");
      if (r.buyerId === a.userId) fail("CONFLICT_OF_INTEREST");
      const reasonCode = reqEnum(input.reasonCode, REPORT_REASON_CODES);
      const detail = optString(input.detail, 2000);
      const dup = this.state.reports.some((x) =>
        x.tenantId === a.tenantId && x.reviewId === r.id &&
        x.reporterId === a.userId);
      if (dup) fail("DUPLICATE_REPORT");
      const row = {
        id: randomUUID(), tenantId: a.tenantId, reviewId: r.id,
        reporterId: a.userId, reasonCode, detail,
        status: "pending", decidedBy: null, decisionReason: null,
        at: new Date(this.now()).toISOString(),
      };
      this.state.reports.push(row);
      // A report alone never changes the review's status, however
      // many arrive: only a moderator decision does.
      this.audit(a, r.id, "review_reported",
        { reportId: row.id, reasonCode });
      return {
        id: row.id, reviewId: r.id, reasonCode, status: row.status,
      };
    });
  }
  listReports(actor, id = null) {
    const a = this.actor(actor);
    if (!this.isModerator(a)) fail("FORBIDDEN");
    let rows = this.state.reports.filter((x) => x.tenantId === a.tenantId);
    if (id !== null) {
      const r = this.findRaw(a, reqId(id));
      rows = rows.filter((x) => x.reviewId === r.id);
    }
    return structuredClone(rows);
  }

  // ---- moderation ---------------------------------------------------------------
  requireModeratorNotInvolved(a, r, reporterId = null) {
    if (!this.isModerator(a)) fail("FORBIDDEN");
    if (r.buyerId === a.userId || r.sellerId === a.userId ||
        (reporterId && reporterId === a.userId))
      fail("CONFLICT_OF_INTEREST");
  }
  listModerationQueue(actor) {
    const a = this.actor(actor);
    if (!this.isModerator(a)) fail("FORBIDDEN");
    const reviews = this.state.reviews
      .filter((x) => x.tenantId === a.tenantId &&
        x.status === "pending_moderation")
      .sort((x, y) => x.seq - y.seq)
      .map((r) => this.view(a, r));
    const responses = this.state.responses
      .filter((x) => x.tenantId === a.tenantId &&
        x.status === "pending_moderation")
      .map((resp) => {
        const r = this.state.reviews.find(
          (x) => x.tenantId === a.tenantId && x.id === resp.reviewId);
        return {
          responseId: resp.id, reviewId: resp.reviewId,
          productId: r?.productId ?? null, body: resp.body,
          locale: resp.locale, flags: [...resp.flags],
        };
      });
    const reports = structuredClone(this.state.reports.filter(
      (x) => x.tenantId === a.tenantId && x.status === "pending"));
    return { reviews, responses, reports };
  }
  moderate(actor, id, input = {}) {
    const a = this.actor(actor);
    return this.mutate(a, () => {
      const r = this.findRaw(a, reqId(id));
      this.requireModeratorNotInvolved(a, r);
      const decision = reqEnum(input.decision, ["approve", "remove"]);
      if (decision === "approve") {
        if (r.status !== "pending_moderation") fail("INVALID_TRANSITION");
        r.status = "published";
        this.touch(r);
        this.audit(a, r.id, "review_approved", { flags: [...r.flags] });
        this.emitReputation(r, "review_published");
        return this.view(a, r);
      }
      if (r.status !== "published" && r.status !== "pending_moderation")
        fail("INVALID_TRANSITION");
      const reasonCode = reqEnum(input.reasonCode, REMOVAL_REASON_CODES);
      const reason = optString(input.reason, 2000);
      if (!reason) fail("REASON_REQUIRED");
      const wasPublished = r.status === "published";
      r.status = "removed";
      r.removalReasonCode = reasonCode;
      r.removalReason = reason;
      this.touch(r);
      this.audit(a, r.id, "review_removed", { reasonCode });
      if (wasPublished) this.emitReputation(r, "review_unpublished");
      return this.view(a, r);
    });
  }
  moderateResponse(actor, id, input = {}) {
    const a = this.actor(actor);
    return this.mutate(a, () => {
      const r = this.findRaw(a, reqId(id));
      this.requireModeratorNotInvolved(a, r);
      const resp = this.responseOf(r);
      if (!resp) fail("NOT_FOUND");
      const decision = reqEnum(input.decision, ["approve", "remove"]);
      if (decision === "approve") {
        if (resp.status !== "pending_moderation") fail("INVALID_TRANSITION");
        resp.status = "published";
        this.touch(resp);
        this.audit(a, r.id, "response_approved", { responseId: resp.id });
        return this.view(a, r);
      }
      const reasonCode = reqEnum(input.reasonCode, REMOVAL_REASON_CODES);
      const reason = optString(input.reason, 2000);
      if (!reason) fail("REASON_REQUIRED");
      resp.status = "removed";
      this.touch(resp);
      this.audit(a, r.id, "response_removed",
        { responseId: resp.id, reasonCode });
      return this.view(a, r);
    });
  }
  decideReport(actor, reportId, input = {}) {
    const a = this.actor(actor);
    return this.mutate(a, () => {
      const row = this.state.reports.find(
        (x) => x.tenantId === a.tenantId && x.id === reqId(reportId));
      if (!row) fail("NOT_FOUND");
      const r = this.findRaw(a, row.reviewId);
      this.requireModeratorNotInvolved(a, r, row.reporterId);
      if (row.status !== "pending") fail("INVALID_TRANSITION");
      const decision = reqEnum(input.decision, ["uphold", "dismiss"]);
      const reason = optString(input.reason, 2000);
      if (decision === "uphold" && !reason) fail("REASON_REQUIRED");
      row.decidedBy = a.userId;
      row.decisionReason = reason;
      if (decision === "dismiss") {
        row.status = "dismissed";
        this.audit(a, r.id, "report_dismissed", { reportId: row.id });
        return { report: structuredClone(row), review: this.view(a, r) };
      }
      row.status = "upheld";
      // Other pending reports on the same review are settled by
      // the same decision, recorded as such.
      for (const other of this.state.reports)
        if (other.tenantId === a.tenantId && other.reviewId === r.id &&
            other.status === "pending") {
          other.status = "upheld";
          other.decidedBy = a.userId;
          other.decisionReason = reason;
        }
      const wasPublished = r.status === "published";
      r.status = "removed";
      r.removalReasonCode = row.reasonCode;
      r.removalReason = reason;
      this.touch(r);
      this.audit(a, r.id, "report_upheld",
        { reportId: row.id, reasonCode: row.reasonCode });
      if (wasPublished) this.emitReputation(r, "review_unpublished");
      return { report: structuredClone(row), review: this.view(a, r) };
    });
  }

  // ---- helpful votes --------------------------------------------------------------
  setHelpful(actor, id, voted) {
    const a = this.actor(actor);
    this.requireSignedIn(a);
    return this.mutate(a, () => {
      const r = this.findRaw(a, reqId(id));
      if (r.status !== "published") fail("NOT_FOUND");
      if (r.buyerId === a.userId || r.sellerId === a.userId)
        fail("CONFLICT_OF_INTEREST");
      const idx = this.state.helpfulVotes.findIndex((x) =>
        x.tenantId === a.tenantId && x.reviewId === r.id &&
        x.userId === a.userId);
      let duplicate = false;
      if (voted && idx === -1)
        this.state.helpfulVotes.push({
          id: randomUUID(), tenantId: a.tenantId,
          reviewId: r.id, userId: a.userId,
        });
      else if (voted) duplicate = true;
      else if (!voted && idx !== -1)
        this.state.helpfulVotes.splice(idx, 1);
      else duplicate = true;
      this.audit(a, r.id, voted ? "helpful_voted" : "helpful_unvoted",
        { duplicate });
      return {
        reviewId: r.id, voted, duplicate,
        helpfulCount: this.helpfulCount(r),
      };
    });
  }
  voteHelpful(actor, id) { return this.setHelpful(actor, id, true); }
  unvoteHelpful(actor, id) { return this.setHelpful(actor, id, false); }

  // ---- refund marking / audit -------------------------------------------------------
  markPurchaseRefunded(actor, input = {}) {
    const a = this.actor(actor);
    if (!SYSTEM.has(a.role) && !a.isOps) fail("FORBIDDEN");
    return this.mutate(a, () => {
      const purchaseId = reqId(input.purchaseId);
      const r = this.state.reviews.find((x) =>
        x.tenantId === a.tenantId && x.purchaseId === purchaseId);
      if (!r) fail("NOT_FOUND");
      if (r.purchaseRefunded)
        return { ...this.sellerResult(a, r), duplicate: true };
      // The review stays and stays counted, marked as a refunded
      // purchase: refunding must not become a way to hide it.
      r.purchaseRefunded = true;
      this.touch(r);
      this.audit(a, r.id, "purchase_refunded_marked", {});
      return this.sellerResult(a, r);
    });
  }
  listAudit(actor, id = null) {
    const a = this.actor(actor);
    if (!this.isModerator(a)) fail("FORBIDDEN");
    let rows = this.state.audit.filter((x) => x.tenantId === a.tenantId);
    if (id !== null) {
      const r = this.findRaw(a, reqId(id));
      rows = rows.filter((x) => x.reviewId === r.id);
    }
    return structuredClone(rows);
  }
}
