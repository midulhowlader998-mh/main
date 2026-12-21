// Book catalog service (steps 296-300): digital book catalog with
// author/publisher data, chapter structure, sample limit, free/paid
// reading access and publication governance for institutions and
// independent publishers/authors alike. Distinct from the books core
// beside it, which has no rights declaration, separate reviewer,
// cover/publisher/child-suitability fields, edition snapshots, sample
// ratio, unique ISBN, idempotency or audit rollback — those gaps are
// this submodule. In-memory reference store; migrations/ mirrors it in
// PostgreSQL (not yet run live). Actor, tenant, role and child/age
// claims come from the host session argument only; caller payloads are
// never trusted for them. Paid access activates only when the injected
// entitlement port confirms it, and chapter files are delivered only
// through the injected file-delivery port — unbound ports mean honest
// pending_payment / FILE_DELIVERY_BLOCKED, never fake success.
import { randomUUID, createHash } from "node:crypto";
import { fail } from "./errors.js";

export const BOOK_STATUSES = Object.freeze(["draft", "in_review", "published", "archived"]);
export const CHILD_SUITABILITY = Object.freeze(["all_ages", "guardian_required", "adults_only"]);
export const BOOK_LANGUAGES = Object.freeze(["bn", "en", "other"]);
export const RIGHTS_BASES = Object.freeze(["own_work", "licensed", "public_domain"]);
const CREATORS = new Set(["publisher", "author", "institution_admin", "owner"]);
const ADMINS = new Set(["institution_admin", "owner"]);
const REVIEWERS = new Set(["book_reviewer", "institution_admin", "owner"]);
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,119}$/;
const RATE_LIMIT = 120;
const RATE_WINDOW_MS = 60_000;

const fingerprint = (obj) => createHash("sha256").update(JSON.stringify(obj)).digest("hex");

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
function reqPriceMinor(v) {
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 0) fail("VALIDATION");
  return v;
}
function reqCurrency(v) {
  if (typeof v !== "string" || !/^[A-Z]{3}$/.test(v)) fail("VALIDATION");
  return v;
}
function reqPosition(v) {
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 1 || v > 10000) fail("VALIDATION");
  return v;
}
function optBool(v, fallback) {
  if (v === undefined || v === null) return fallback;
  if (typeof v !== "boolean") fail("VALIDATION");
  return v;
}
function optMinAge(v, fallback) {
  if (v === undefined || v === null) return fallback;
  if (!Number.isSafeInteger(v) || v < 0 || v > 25) fail("VALIDATION");
  return v;
}
// ISBN-13: 13 digits, weighted checksum. Hyphens/spaces are stripped;
// anything else (incl. ISBN-10) is rejected, never silently accepted.
function optIsbn13(v) {
  if (v === undefined || v === null) return null;
  if (typeof v !== "string") fail("VALIDATION");
  const d = v.replace(/[-\s]/g, "");
  if (!/^\d{13}$/.test(d)) fail("VALIDATION");
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(d[i]) * (i % 2 === 0 ? 1 : 3);
  if ((10 - (sum % 10)) % 10 !== Number(d[12])) fail("VALIDATION");
  return d;
}

export class BookCatalogService {
  constructor({ auditSink = null, entitlements = null, fileDelivery = null,
    now = () => Date.now() } = {}) {
    this.auditSink = auditSink;
    this.entitlements = entitlements;
    this.fileDelivery = fileDelivery;
    this.now = now;
    this.state = {
      books: [], chapters: [], access: [],
      reviews: [], versions: [], audit: [], idempotency: [],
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
      // Child-safety claims: host session only, never the payload.
      isChild: actor.isChild === true,
      guardianConsent: actor.guardianConsent === true,
      ageYears: Number.isSafeInteger(actor.ageYears) && actor.ageYears >= 0 && actor.ageYears <= 120
        ? actor.ageYears : null,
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
  // Every mutation runs against a snapshot: any failure (validation,
  // audit sink, …) restores the whole prior state — no partial writes.
  mutate(a, fn) {
    this.checkRate(a);
    const snapshot = structuredClone(this.state);
    try {
      return fn();
    } catch (e) {
      this.state = snapshot;
      throw e;
    }
  }
  async mutateAsync(a, fn) {
    this.checkRate(a);
    const snapshot = structuredClone(this.state);
    try {
      return await fn();
    } catch (e) {
      this.state = snapshot;
      throw e;
    }
  }
  audit(a, bookId, action, detail = {}) {
    const row = {
      id: randomUUID(), tenantId: a.tenantId, bookId, actorId: a.userId,
      role: a.role, action, detail, at: new Date(this.now()).toISOString(),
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
      (r) => r.tenantId === a.tenantId && r.actorId === a.userId && r.operation === operation && r.key === k);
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
  checkVersion(book, expectedVersion) {
    if (expectedVersion === undefined || expectedVersion === null) return;
    if (!Number.isSafeInteger(expectedVersion) || expectedVersion !== book.version)
      fail("VERSION_CONFLICT");
  }
  touch(book) {
    book.version += 1;
    book.updatedAt = new Date(this.now()).toISOString();
  }

  // ---- lookups / visibility -------------------------------------------
  bookRow(a, bookId) {
    const id = reqId(bookId);
    const book = this.state.books.find((b) => b.tenantId === a.tenantId && b.id === id);
    if (!book) fail("NOT_FOUND");
    return book;
  }
  chaptersOf(book) {
    return this.state.chapters
      .filter((c) => c.tenantId === book.tenantId && c.bookId === book.id)
      .sort((x, y) => x.position - y.position);
  }
  accessOf(a, book, readerId = a.userId) {
    return this.state.access.find(
      (r) => r.tenantId === a.tenantId && r.bookId === book.id && r.readerId === readerId) ?? null;
  }
  isManager(a, book) {
    return book.ownerId === a.userId || ADMINS.has(a.role);
  }
  canSee(a, book) {
    if (a.isOps || this.isManager(a, book) || REVIEWERS.has(a.role)) return true;
    if (book.status === "published") return true;
    if (book.status === "archived") {
      const r = this.accessOf(a, book);
      return r !== null && r.status === "active";
    }
    return false;
  }
  visibleBook(a, bookId) {
    const book = this.bookRow(a, bookId);
    if (!this.canSee(a, book)) fail("NOT_FOUND");
    return book;
  }
  managerBook(a, bookId) {
    const book = this.bookRow(a, bookId);
    if (!this.canSee(a, book) && book.ownerId !== a.userId) fail("NOT_FOUND");
    if (a.isOps || !this.isManager(a, book)) fail("FORBIDDEN");
    return book;
  }
  // Child suitability from host-session claims only.
  suitableFor(a, book) {
    if (book.childSuitability === null) return true;
    if (a.ageYears !== null && a.ageYears < book.minAge) return false;
    if (a.isChild && book.childSuitability === "adults_only") return false;
    if (a.isChild && book.childSuitability === "guardian_required" && !a.guardianConsent)
      return false;
    if (!a.isChild && a.ageYears !== null && a.ageYears < 18 &&
        book.childSuitability === "adults_only") return false;
    return true;
  }
  // Full-content entitlement for one chapter. Ops never reads content;
  // a reviewer reads it only while the book is in review/published.
  chapterOpen(a, book, chapter) {
    if (a.isOps) return false;
    if (this.isManager(a, book)) return true;
    if (REVIEWERS.has(a.role) && book.status !== "draft" && book.status !== "archived")
      return true;
    if (book.status !== "published" && book.status !== "archived") return false;
    if (!this.suitableFor(a, book)) return false;
    const r = this.accessOf(a, book);
    if (r !== null && r.status === "active") return true;
    if (book.status !== "published") return false;
    if (book.priceMinor === 0) return true;
    return chapter.isSample === true;
  }

  bookView(a, book) {
    const chapters = this.chaptersOf(book).map((c) => {
      const open = this.chapterOpen(a, book, c);
      return {
        id: c.id, titleBn: c.titleBn, titleEn: c.titleEn, position: c.position,
        isSample: c.isSample,
        contentRef: open ? c.contentRef : null,
        locked: !open,
      };
    });
    const active = this.state.access.filter(
      (r) => r.tenantId === book.tenantId && r.bookId === book.id && r.status === "active");
    const mine = this.accessOf(a, book);
    const privileged = !a.isOps && (this.isManager(a, book) || REVIEWERS.has(a.role));
    return {
      id: book.id, slug: book.slug,
      titleBn: book.titleBn, titleEn: book.titleEn,
      authorName: book.authorName, publisherName: book.publisherName,
      descriptionBn: book.descriptionBn, descriptionEn: book.descriptionEn,
      language: book.language, category: book.category,
      coverRef: book.coverRef, isbn13: book.isbn13,
      priceMinor: book.priceMinor, currency: book.currency,
      free: book.priceMinor === 0,
      childSuitability: book.childSuitability, minAge: book.minAge,
      rightsBasis: book.rightsBasis,
      // The rights statement/licence ref are governance data, not
      // catalog data: only manager/reviewer ever see them.
      rightsStatement: privileged ? book.rightsStatement : null,
      licenceRef: privileged ? book.licenceRef : null,
      status: book.status, ownerId: book.ownerId,
      editionNo: book.editionNo, supersedesId: book.supersedesId,
      version: book.version,
      chapterCount: chapters.length,
      sampleChapterCount: chapters.filter((c) => c.isSample).length,
      // Derived from recorded active access only — never caller-supplied.
      readerCount: active.length,
      chapters,
      myAccess: mine ? this.accessView(book, mine) : null,
      createdAt: book.createdAt, updatedAt: book.updatedAt,
    };
  }
  accessView(book, r) {
    const total = r.totalChaptersSnapshot;
    const read = r.readChapterIds.length;
    return {
      id: r.id, bookId: r.bookId, readerId: r.readerId, status: r.status,
      priceMinorSnapshot: r.priceMinorSnapshot, currencySnapshot: r.currencySnapshot,
      editionNoSnapshot: r.editionNoSnapshot,
      readChapters: read, totalChapters: total,
      progressPercent: total === 0 ? 0 : Math.min(100, Math.round((read / total) * 100)),
      acquiredAt: r.acquiredAt,
    };
  }

  // ---- book lifecycle ---------------------------------------------------
  createBook(actor, input = {}) {
    const a = this.actor(actor);
    return this.mutate(a, () => {
      if (a.isOps || !CREATORS.has(a.role)) fail("FORBIDDEN");
      const payload = {
        slug: input.slug, titleBn: input.titleBn, titleEn: input.titleEn,
        authorName: input.authorName ?? null, priceMinor: input.priceMinor ?? 0,
        isbn13: input.isbn13 ?? null,
      };
      const { value, duplicate } = this.idempotent(a, "book.create", input.idempotencyKey, payload, () => {
        if (typeof input.slug !== "string" || !SLUG_RE.test(input.slug)) fail("VALIDATION");
        const slugClash = this.state.books.some(
          (b) => b.tenantId === a.tenantId && b.slug === input.slug && b.status !== "archived");
        if (slugClash) fail("DUPLICATE_SLUG");
        const isbn13 = optIsbn13(input.isbn13);
        if (isbn13 !== null && this.state.books.some(
          (b) => b.tenantId === a.tenantId && b.isbn13 === isbn13 && b.status !== "archived"))
          fail("DUPLICATE_ISBN");
        const at = new Date(this.now()).toISOString();
        const book = {
          id: randomUUID(), tenantId: a.tenantId, slug: input.slug,
          titleBn: reqString(input.titleBn, 200),
          titleEn: reqString(input.titleEn, 200),
          authorName: optString(input.authorName, 200),
          publisherName: optString(input.publisherName, 200),
          descriptionBn: optString(input.descriptionBn, 5000),
          descriptionEn: optString(input.descriptionEn, 5000),
          language: optEnum(input.language, BOOK_LANGUAGES, "bn"),
          category: optString(input.category, 120),
          coverRef: optString(input.coverRef, 500),
          isbn13,
          priceMinor: input.priceMinor === undefined ? 0 : reqPriceMinor(input.priceMinor),
          currency: input.currency === undefined ? "BDT" : reqCurrency(input.currency),
          childSuitability: optEnum(input.childSuitability, CHILD_SUITABILITY, null),
          minAge: optMinAge(input.minAge, 0),
          rightsBasis: optEnum(input.rightsBasis, RIGHTS_BASES, null),
          rightsStatement: optString(input.rightsStatement, 2000),
          licenceRef: optString(input.licenceRef, 500),
          status: "draft", withdrawnReason: null,
          ownerId: a.userId, editionNo: 1, supersedesId: null,
          version: 1, createdBy: a.userId, createdAt: at, updatedAt: at,
        };
        this.state.books.push(book);
        this.audit(a, book.id, "book.created", { slug: book.slug });
        return this.bookView(a, book);
      });
      return { ...value, duplicate };
    });
  }

  updateBook(actor, bookId, input = {}) {
    const a = this.actor(actor);
    return this.mutate(a, () => {
      const book = this.managerBook(a, bookId);
      this.checkVersion(book, input.expectedVersion);
      if (book.status !== "draft") fail("BOOK_LOCKED");
      if (input.titleBn !== undefined) book.titleBn = reqString(input.titleBn, 200);
      if (input.titleEn !== undefined) book.titleEn = reqString(input.titleEn, 200);
      if (input.authorName !== undefined) book.authorName = optString(input.authorName, 200);
      if (input.publisherName !== undefined) book.publisherName = optString(input.publisherName, 200);
      if (input.descriptionBn !== undefined) book.descriptionBn = optString(input.descriptionBn, 5000);
      if (input.descriptionEn !== undefined) book.descriptionEn = optString(input.descriptionEn, 5000);
      if (input.language !== undefined) book.language = reqEnum(input.language, BOOK_LANGUAGES);
      if (input.category !== undefined) book.category = optString(input.category, 120);
      if (input.coverRef !== undefined) book.coverRef = optString(input.coverRef, 500);
      if (input.isbn13 !== undefined) {
        const isbn13 = optIsbn13(input.isbn13);
        if (isbn13 !== null && this.state.books.some(
          (b) => b.id !== book.id && b.tenantId === a.tenantId &&
            b.isbn13 === isbn13 && b.status !== "archived"))
          fail("DUPLICATE_ISBN");
        book.isbn13 = isbn13;
      }
      if (input.childSuitability !== undefined)
        book.childSuitability = optEnum(input.childSuitability, CHILD_SUITABILITY, null);
      if (input.minAge !== undefined) book.minAge = optMinAge(input.minAge, book.minAge);
      if (input.rightsBasis !== undefined)
        book.rightsBasis = optEnum(input.rightsBasis, RIGHTS_BASES, null);
      if (input.rightsStatement !== undefined)
        book.rightsStatement = optString(input.rightsStatement, 2000);
      if (input.licenceRef !== undefined) book.licenceRef = optString(input.licenceRef, 500);
      this.touch(book);
      this.audit(a, book.id, "book.updated", { version: book.version });
      return this.bookView(a, book);
    });
  }

  // Price may change on a published book; reader snapshots and access
  // never move with it. Structural edits stay locked (new edition).
  setPrice(actor, bookId, input = {}) {
    const a = this.actor(actor);
    return this.mutate(a, () => {
      const book = this.managerBook(a, bookId);
      this.checkVersion(book, input.expectedVersion);
      if (book.status === "archived" || book.status === "in_review") fail("BOOK_LOCKED");
      const previous = { priceMinor: book.priceMinor, currency: book.currency };
      book.priceMinor = reqPriceMinor(input.priceMinor);
      if (input.currency !== undefined) book.currency = reqCurrency(input.currency);
      this.touch(book);
      this.audit(a, book.id, "book.price_changed", {
        previousPriceMinor: previous.priceMinor, priceMinor: book.priceMinor,
        currency: book.currency,
      });
      return this.bookView(a, book);
    });
  }

  addChapter(actor, bookId, input = {}) {
    const a = this.actor(actor);
    return this.mutate(a, () => {
      const book = this.managerBook(a, bookId);
      if (book.status !== "draft") fail("BOOK_LOCKED");
      const existing = this.chaptersOf(book);
      const position = input.position === undefined ? existing.length + 1 : reqPosition(input.position);
      if (existing.some((c) => c.position === position)) fail("DUPLICATE_POSITION");
      const chapter = {
        id: randomUUID(), tenantId: a.tenantId, bookId: book.id,
        titleBn: reqString(input.titleBn, 200), titleEn: reqString(input.titleEn, 200),
        position, isSample: optBool(input.isSample, false),
        contentRef: optString(input.contentRef, 500),
      };
      this.state.chapters.push(chapter);
      this.touch(book);
      this.audit(a, book.id, "book.chapter_added", { chapterId: chapter.id, position });
      return { ...chapter };
    });
  }

  // Reorder swaps with the chapter currently at the target position, so
  // positions stay unique and no chapter is silently renumbered away.
  reorderChapter(actor, bookId, chapterId, input = {}) {
    const a = this.actor(actor);
    return this.mutate(a, () => {
      const book = this.managerBook(a, bookId);
      if (book.status !== "draft") fail("BOOK_LOCKED");
      const chapter = this.chaptersOf(book).find((c) => c.id === reqId(chapterId));
      if (!chapter) fail("NOT_FOUND");
      const position = reqPosition(input.position);
      const occupant = this.chaptersOf(book).find(
        (c) => c.position === position && c.id !== chapter.id);
      if (occupant) occupant.position = chapter.position;
      chapter.position = position;
      this.touch(book);
      this.audit(a, book.id, "book.chapter_reordered", { chapterId: chapter.id, position });
      return this.bookView(a, book);
    });
  }

  removeChapter(actor, bookId, chapterId) {
    const a = this.actor(actor);
    return this.mutate(a, () => {
      const book = this.managerBook(a, bookId);
      if (book.status !== "draft") fail("BOOK_LOCKED");
      const chapter = this.chaptersOf(book).find((c) => c.id === reqId(chapterId));
      if (!chapter) fail("NOT_FOUND");
      this.state.chapters = this.state.chapters.filter((c) => c.id !== chapter.id);
      this.touch(book);
      this.audit(a, book.id, "book.chapter_removed", { chapterId: chapter.id });
      return this.bookView(a, book);
    });
  }

  // Publish gate, re-checked at submit AND at approve: cover, bn+en
  // description, author, publisher, rights declaration (licence ref
  // when licensed), child suitability, >=1 chapter, every chapter has
  // a contentRef, and the sample limit (contiguous from the start,
  // at most max(1, floor(20% of chapters)), never the whole paid book).
  publishGateGaps(book) {
    const gaps = [];
    if (!book.coverRef) gaps.push("coverRef");
    if (!book.descriptionBn) gaps.push("descriptionBn");
    if (!book.descriptionEn) gaps.push("descriptionEn");
    if (!book.authorName) gaps.push("authorName");
    if (!book.publisherName) gaps.push("publisherName");
    if (!book.rightsBasis) gaps.push("rightsBasis");
    if (!book.rightsStatement) gaps.push("rightsStatement");
    if (book.rightsBasis === "licensed" && !book.licenceRef) gaps.push("licenceRef");
    if (!book.childSuitability) gaps.push("childSuitability");
    const chapters = this.chaptersOf(book);
    if (chapters.length === 0) gaps.push("chapters");
    for (const c of chapters) if (!c.contentRef) gaps.push(`chapterContent:${c.id}`);
    const sample = chapters.filter((c) => c.isSample);
    const limit = Math.max(1, Math.floor(chapters.length * 0.2));
    if (sample.length > limit) gaps.push("sampleLimit");
    const firstNonSample = chapters.findIndex((c) => !c.isSample);
    if (firstNonSample !== -1 && chapters.slice(firstNonSample).some((c) => c.isSample))
      gaps.push("sampleContiguous");
    if (book.priceMinor > 0 && chapters.length > 0 && sample.length === chapters.length)
      gaps.push("sampleWholeBook");
    return gaps;
  }

  submitForReview(actor, bookId, input = {}) {
    const a = this.actor(actor);
    return this.mutate(a, () => {
      const book = this.managerBook(a, bookId);
      this.checkVersion(book, input.expectedVersion);
      if (book.status !== "draft") fail("INVALID_TRANSITION");
      const gaps = this.publishGateGaps(book);
      if (gaps.length) fail("PUBLISH_GATE_FAILED", { gaps });
      book.status = "in_review";
      this.touch(book);
      this.audit(a, book.id, "book.submitted", { editionNo: book.editionNo });
      return this.bookView(a, book);
    });
  }

  withdrawReview(actor, bookId) {
    const a = this.actor(actor);
    return this.mutate(a, () => {
      const book = this.managerBook(a, bookId);
      if (book.status !== "in_review") fail("INVALID_TRANSITION");
      book.status = "draft";
      this.touch(book);
      this.audit(a, book.id, "book.review_withdrawn", {});
      return this.bookView(a, book);
    });
  }

  reviewBook(actor, bookId, input = {}) {
    const a = this.actor(actor);
    return this.mutate(a, () => {
      const book = this.bookRow(a, bookId);
      if (a.isOps || !REVIEWERS.has(a.role)) fail("FORBIDDEN");
      if (book.ownerId === a.userId) fail("SELF_REVIEW_FORBIDDEN");
      this.checkVersion(book, input.expectedVersion);
      if (book.status !== "in_review") fail("INVALID_TRANSITION");
      const decision = reqEnum(input.decision, ["approve", "reject"]);
      const reason = optString(input.reason, 1000);
      if (decision === "reject" && !reason) fail("REASON_REQUIRED");
      if (decision === "approve") {
        const gaps = this.publishGateGaps(book);
        if (gaps.length) fail("PUBLISH_GATE_FAILED", { gaps });
      }
      const at = new Date(this.now()).toISOString();
      this.state.reviews.push({
        id: randomUUID(), tenantId: a.tenantId, bookId: book.id,
        reviewerId: a.userId, decision, reason, at,
      });
      if (decision === "approve") {
        book.status = "published";
        this.state.versions.push({
          id: randomUUID(), tenantId: a.tenantId, bookId: book.id,
          editionNo: book.editionNo, titleBn: book.titleBn, titleEn: book.titleEn,
          priceMinor: book.priceMinor, currency: book.currency,
          rightsBasis: book.rightsBasis,
          childSuitability: book.childSuitability,
          chapterCount: this.chaptersOf(book).length,
          publishedBy: a.userId, publishedAt: at,
        });
      } else {
        book.status = "draft";
      }
      this.touch(book);
      this.audit(a, book.id, decision === "approve" ? "book.published" : "book.rejected",
        { decision, hasReason: Boolean(reason) });
      return this.bookView(a, book);
    });
  }

  // Withdrawal (archive) needs a reason; active readers keep access
  // and progress, new access closes honestly with BOOK_WITHDRAWN.
  archiveBook(actor, bookId, input = {}) {
    const a = this.actor(actor);
    return this.mutate(a, () => {
      const book = this.managerBook(a, bookId);
      this.checkVersion(book, input.expectedVersion);
      if (book.status === "archived" || book.status === "in_review") fail("INVALID_TRANSITION");
      const reason = optString(input.reason, 1000);
      if (!reason) fail("REASON_REQUIRED");
      book.status = "archived";
      book.withdrawnReason = reason;
      this.touch(book);
      this.audit(a, book.id, "book.archived", { hasReason: true });
      return this.bookView(a, book);
    });
  }

  // A published book is never edited in place: a new edition is a
  // fresh draft (chapters copied) that goes through review again,
  // while the old edition and its readers stay untouched.
  createEdition(actor, bookId, input = {}) {
    const a = this.actor(actor);
    return this.mutate(a, () => {
      const source = this.managerBook(a, bookId);
      if (source.status !== "published" && source.status !== "archived") fail("INVALID_TRANSITION");
      if (typeof input.slug !== "string" || !SLUG_RE.test(input.slug)) fail("VALIDATION");
      const clash = this.state.books.some(
        (b) => b.tenantId === a.tenantId && b.slug === input.slug && b.status !== "archived");
      if (clash) fail("DUPLICATE_SLUG");
      const isbn13 = input.isbn13 === undefined ? null : optIsbn13(input.isbn13);
      if (isbn13 !== null && this.state.books.some(
        (b) => b.tenantId === a.tenantId && b.isbn13 === isbn13 && b.status !== "archived"))
        fail("DUPLICATE_ISBN");
      const at = new Date(this.now()).toISOString();
      const book = {
        ...structuredClone(source),
        id: randomUUID(), slug: input.slug, isbn13, status: "draft",
        withdrawnReason: null,
        editionNo: source.editionNo + 1, supersedesId: source.id,
        version: 1, createdBy: a.userId, createdAt: at, updatedAt: at,
      };
      this.state.books.push(book);
      for (const c of this.chaptersOf(source))
        this.state.chapters.push({ ...structuredClone(c), id: randomUUID(), bookId: book.id });
      this.audit(a, book.id, "book.edition_created",
        { supersedesId: source.id, editionNo: book.editionNo });
      return this.bookView(a, book);
    });
  }

  transferOwnership(actor, bookId, input = {}) {
    const a = this.actor(actor);
    return this.mutate(a, () => {
      const book = this.managerBook(a, bookId);
      const newOwnerId = reqId(input.newOwnerId);
      const reason = optString(input.reason, 1000);
      if (!reason) fail("REASON_REQUIRED");
      if (newOwnerId === book.ownerId) fail("VALIDATION");
      const previousOwnerId = book.ownerId;
      book.ownerId = newOwnerId;
      this.touch(book);
      this.audit(a, book.id, "book.ownership_transferred",
        { previousOwnerId, newOwnerId, hasReason: true });
      return this.bookView(a, book);
    });
  }

  // ---- reading access / progress ----------------------------------------
  async acquire(actor, bookId, input = {}) {
    const a = this.actor(actor);
    return this.mutateAsync(a, async () => {
      if (a.isOps) fail("FORBIDDEN");
      const book = this.bookRow(a, bookId);
      if (book.status === "archived") {
        const existing = this.accessOf(a, book);
        if (existing && existing.status === "active")
          return { ...this.accessView(book, existing), duplicate: true };
        fail("BOOK_WITHDRAWN");
      }
      if (book.status !== "published") fail("NOT_FOUND");
      if (book.ownerId === a.userId) fail("FORBIDDEN");
      if (!this.suitableFor(a, book)) fail("CHILD_NOT_SUITABLE");

      const payload = { bookId: book.id };
      const key = input.idempotencyKey;
      if (key !== undefined && key !== null) {
        const k = reqString(key, 200);
        const prior = this.state.idempotency.find(
          (r) => r.tenantId === a.tenantId && r.actorId === a.userId &&
            r.operation === "book.acquire" && r.key === k);
        if (prior) {
          if (prior.fingerprint !== fingerprint(payload)) fail("IDEMPOTENCY_CONFLICT");
          const existing = this.accessOf(a, book);
          return { ...this.accessView(book, existing), duplicate: true };
        }
      }

      let record = this.accessOf(a, book);
      // Paid access is real only when the entitlement port confirms;
      // no port, a false answer, or a port failure all stay honestly
      // pending_payment with content locked — never free paid access.
      let entitled = book.priceMinor === 0;
      if (!entitled && this.entitlements) {
        try {
          entitled = Boolean(await this.entitlements.hasAccess(a.tenantId, a.userId, book.id));
        } catch { entitled = false; }
      }
      if (record && record.status === "active")
        return { ...this.accessView(book, record), duplicate: true };
      if (record) {
        // Reactivate (revoked, only with fresh entitlement) or activate
        // (pending_payment) the same row; the original snapshot stays.
        record.status = entitled ? "active" : "pending_payment";
        this.audit(a, book.id, entitled ? "access.activated" : "access.pending_payment",
          { accessId: record.id });
      } else {
        record = {
          id: randomUUID(), tenantId: a.tenantId, bookId: book.id, readerId: a.userId,
          status: entitled ? "active" : "pending_payment",
          priceMinorSnapshot: book.priceMinor, currencySnapshot: book.currency,
          editionNoSnapshot: book.editionNo,
          totalChaptersSnapshot: this.chaptersOf(book).length,
          readChapterIds: [],
          acquiredAt: new Date(this.now()).toISOString(),
        };
        this.state.access.push(record);
        this.audit(a, book.id, entitled ? "access.created" : "access.pending_payment",
          { accessId: record.id, priceMinorSnapshot: record.priceMinorSnapshot });
      }
      const view = this.accessView(book, record);
      if (key !== undefined && key !== null) {
        this.state.idempotency.push({
          tenantId: a.tenantId, actorId: a.userId, operation: "book.acquire",
          key: reqString(key, 200), fingerprint: fingerprint(payload),
          result: structuredClone(view),
        });
      }
      return { ...view, duplicate: false };
    });
  }

  // Admin revoke (e.g. refund): content locks again immediately.
  revokeAccess(actor, bookId, input = {}) {
    const a = this.actor(actor);
    return this.mutate(a, () => {
      const book = this.bookRow(a, bookId);
      if (a.isOps || !ADMINS.has(a.role)) fail("FORBIDDEN");
      const readerId = reqId(input.readerId);
      const reason = optString(input.reason, 1000);
      if (!reason) fail("REASON_REQUIRED");
      const record = this.accessOf(a, book, readerId);
      if (!record || record.status === "revoked") fail("NO_ACCESS");
      record.status = "revoked";
      this.audit(a, book.id, "access.revoked", { accessId: record.id, hasReason: true });
      return this.accessView(book, record);
    });
  }

  markChapterRead(actor, bookId, chapterId) {
    const a = this.actor(actor);
    return this.mutate(a, () => {
      const book = this.bookRow(a, bookId);
      const record = this.accessOf(a, book);
      if (!record || record.status !== "active") fail("NO_ACCESS");
      const chapter = this.chaptersOf(book).find((c) => c.id === reqId(chapterId));
      if (!chapter) fail("NOT_FOUND");
      const duplicate = record.readChapterIds.includes(chapter.id);
      if (!duplicate) {
        record.readChapterIds.push(chapter.id);
        this.audit(a, book.id, "access.chapter_read",
          { accessId: record.id, chapterId: chapter.id });
      }
      return { ...this.accessView(book, record), duplicate };
    });
  }

  // File/PDF delivery goes through the injected port only, after the
  // same server-side chapter check as the catalog view. Unbound port
  // or a port failure is an honest FILE_DELIVERY_BLOCKED; this module
  // never invents a URL or hands out the raw contentRef as a link.
  async requestChapterFile(actor, bookId, chapterId) {
    const a = this.actor(actor);
    return this.mutateAsync(a, async () => {
      const book = this.visibleBook(a, bookId);
      const chapter = this.chaptersOf(book).find((c) => c.id === reqId(chapterId));
      if (!chapter) fail("NOT_FOUND");
      if (!this.chapterOpen(a, book, chapter)) {
        if (book.priceMinor > 0 && book.status === "published") fail("PAYMENT_REQUIRED");
        fail("FORBIDDEN");
      }
      if (!chapter.contentRef) fail("FILE_DELIVERY_BLOCKED");
      if (!this.fileDelivery || typeof this.fileDelivery.deliver !== "function")
        fail("FILE_DELIVERY_BLOCKED");
      let delivery;
      try {
        delivery = await this.fileDelivery.deliver({
          tenantId: a.tenantId, userId: a.userId,
          bookId: book.id, chapterId: chapter.id, contentRef: chapter.contentRef,
        });
      } catch { fail("FILE_DELIVERY_BLOCKED"); }
      if (!delivery || typeof delivery !== "object" ||
          (typeof delivery.url !== "string" && typeof delivery.deliveryRef !== "string"))
        fail("FILE_DELIVERY_BLOCKED");
      this.audit(a, book.id, "book.file_delivered", { chapterId: chapter.id });
      return {
        bookId: book.id, chapterId: chapter.id,
        url: typeof delivery.url === "string" ? delivery.url : null,
        deliveryRef: typeof delivery.deliveryRef === "string" ? delivery.deliveryRef : null,
        expiresAt: typeof delivery.expiresAt === "string" ? delivery.expiresAt : null,
      };
    });
  }

  // ---- reads --------------------------------------------------------------
  getBook(actor, bookId) {
    const a = this.actor(actor);
    return this.bookView(a, this.visibleBook(a, bookId));
  }
  listBooks(actor, query = {}) {
    const a = this.actor(actor);
    let rows = this.state.books.filter((b) => b.tenantId === a.tenantId && this.canSee(a, b));
    if (query.status !== undefined) {
      const status = reqEnum(query.status, BOOK_STATUSES);
      rows = rows.filter((b) => b.status === status);
    }
    if (query.language !== undefined) {
      const language = reqEnum(query.language, BOOK_LANGUAGES);
      rows = rows.filter((b) => b.language === language);
    }
    if (query.category !== undefined)
      rows = rows.filter((b) => b.category === query.category);
    if (query.mine === true || query.mine === "true")
      rows = rows.filter((b) => b.ownerId === a.userId);
    rows.sort((x, y) => x.createdAt.localeCompare(y.createdAt) || x.id.localeCompare(y.id));
    return rows.map((b) => this.bookView(a, b));
  }
  myBooks(actor) {
    const a = this.actor(actor);
    return this.state.access
      .filter((r) => r.tenantId === a.tenantId && r.readerId === a.userId)
      .map((r) => {
        const book = this.state.books.find((b) => b.id === r.bookId);
        return { ...this.accessView(book, r), bookTitleBn: book.titleBn,
          bookTitleEn: book.titleEn, bookStatus: book.status };
      });
  }
  listReviews(actor, bookId) {
    const a = this.actor(actor);
    const book = this.bookRow(a, bookId);
    if (!this.isManager(a, book) && !REVIEWERS.has(a.role) && !a.isOps) fail("FORBIDDEN");
    return this.state.reviews
      .filter((r) => r.tenantId === a.tenantId && r.bookId === book.id)
      .map((r) => ({ ...r }));
  }
  listVersions(actor, bookId) {
    const a = this.actor(actor);
    const book = this.visibleBook(a, bookId);
    return this.state.versions
      .filter((v) => v.tenantId === a.tenantId && v.bookId === book.id)
      .map((v) => ({ ...v }));
  }
  listAudit(actor, bookId) {
    const a = this.actor(actor);
    const book = this.bookRow(a, bookId);
    if (!this.isManager(a, book) && !a.isOps) fail("FORBIDDEN");
    return this.state.audit
      .filter((r) => r.tenantId === a.tenantId && r.bookId === book.id)
      .map((r) => structuredClone(r));
  }
  counts(actor) {
    const a = this.actor(actor);
    const books = this.state.books.filter((b) => b.tenantId === a.tenantId && this.canSee(a, b));
    const ids = new Set(books.map((b) => b.id));
    return {
      books: books.length,
      published: books.filter((b) => b.status === "published").length,
      inReview: books.filter((b) => b.status === "in_review").length,
      chapters: this.state.chapters.filter((c) => ids.has(c.bookId)).length,
      access: this.state.access.filter((r) => ids.has(r.bookId)).length,
      activeAccess: this.state.access.filter(
        (r) => ids.has(r.bookId) && r.status === "active").length,
      reviews: this.state.reviews.filter((r) => ids.has(r.bookId)).length,
      versions: this.state.versions.filter((v) => ids.has(v.bookId)).length,
      withRights: books.filter((b) => b.rightsBasis && b.rightsStatement).length,
    };
  }
}
