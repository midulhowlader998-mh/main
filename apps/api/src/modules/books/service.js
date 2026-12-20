// Ebook library service: catalog, chapters, paid gate, reading progress,
// bookmarks and a personal library shelf. In-memory reference implementation.
//
// Paid gate (the hard rule): chapter bodies are returned ONLY for the owner,
// a free book, a preview chapter, or a live entitlement. Entitlements are
// granted/revoked only by a system/admin actor — the parent app must verify
// payment with a real gateway (webhook/server-side) BEFORE granting. This
// module processes no payment, holds no card data, and never trusts a
// client "paid" flag. Metadata/TOC never contain chapter bodies.
//
// Honest limits: single-process in-memory store (swap Maps for the tables in
// migrations/, keeping the same access predicate); chapter text is stored
// as-is — no DRM, no EPUB/PDF parsing, no file hosting, no offline sync.
// Progress percent is computed from character offsets, not page images.
// Parent app wires HTTP/auth and supplies viewer/actor; nothing here claims
// a live store or payment integration.

import { BooksError } from "./errors.js";
import { decideAccess, isValidIsbn13, ENTITLEMENT_SOURCES } from "./access.js";

export const BOOK_STATUSES = Object.freeze(["draft", "published", "archived"]);
export const BOOK_VISIBILITIES = Object.freeze(["public", "tenant"]);
const MAX_TITLE = 300, MAX_DESC = 10_000, MAX_BODY = 500_000, MAX_TAGS = 30;
const MAX_CHAPTERS = 2_000, MAX_BOOKMARKS_PER_BOOK = 500, MAX_LIMIT = 100;
const COMPLETE_AT = 98; // furthestPercent >= 98 counts as finished
const isStr = (v) => typeof v === "string" && v.trim().length > 0;
const bad = (m) => { throw new BooksError("INVALID_BOOK", m); };

function validateBookFields(input, { partial = false } = {}) {
  const out = {};
  const req = (k) => { if (!partial && input[k] === undefined) bad(`${k} is required`); };
  req("title"); req("author");
  if (input.title !== undefined) {
    if (!isStr(input.title) || input.title.length > MAX_TITLE) bad("title required, <= 300 chars");
    out.title = input.title.trim();
  }
  if (input.author !== undefined) {
    if (!isStr(input.author) || input.author.length > 200) bad("author required, <= 200 chars");
    out.author = input.author.trim();
  }
  for (const k of ["subtitle", "category", "language"]) {
    if (input[k] !== undefined) {
      if (input[k] !== null && !isStr(input[k])) bad(`${k} must be a non-empty string or null`);
      out[k] = input[k]?.trim() ?? null;
    }
  }
  if (input.description !== undefined) {
    if (typeof input.description !== "string" || input.description.length > MAX_DESC)
      bad("description must be a string <= 10000 chars");
    out.description = input.description;
  }
  if (input.tags !== undefined) {
    if (!Array.isArray(input.tags) || input.tags.length > MAX_TAGS ||
        input.tags.some((t) => !isStr(t))) bad("tags must be <= 30 non-empty strings");
    out.tags = [...new Set(input.tags.map((t) => t.trim().toLowerCase()))];
  }
  if (input.isbn13 !== undefined) {
    if (input.isbn13 !== null && !isValidIsbn13(input.isbn13)) bad("isbn13 checksum invalid");
    out.isbn13 = input.isbn13?.replace(/[-\s]/g, "") ?? null;
  }
  if (input.priceMinor !== undefined) {
    if (!Number.isInteger(input.priceMinor) || input.priceMinor < 0)
      bad("priceMinor must be a non-negative integer (minor units)");
    out.priceMinor = input.priceMinor;
  }
  if (input.currency !== undefined) {
    if (input.currency !== null && !/^[A-Z]{3}$/.test(input.currency))
      bad("currency must be an ISO 4217 code (e.g. BDT, USD) or null");
    out.currency = input.currency;
  }
  if (input.status !== undefined) {
    if (!BOOK_STATUSES.includes(input.status)) bad(`status must be one of ${BOOK_STATUSES.join(",")}`);
    out.status = input.status;
  }
  if (input.visibility !== undefined) {
    if (!BOOK_VISIBILITIES.includes(input.visibility))
      bad(`visibility must be one of ${BOOK_VISIBILITIES.join(",")}`);
    out.visibility = input.visibility;
  }
  if (input.previewChapters !== undefined) {
    if (!Number.isInteger(input.previewChapters) || input.previewChapters < 0 ||
        input.previewChapters > MAX_CHAPTERS) bad("previewChapters must be an integer >= 0");
    out.previewChapters = input.previewChapters;
  }
  return out;
}

function validateChapter(input) {
  if (!input || typeof input !== "object") bad("chapter must be an object");
  if (!isStr(input.id)) bad("chapter id is required");
  if (!isStr(input.title) || input.title.length > MAX_TITLE) bad("chapter title required, <= 300 chars");
  if (typeof input.body !== "string" || input.body.length > MAX_BODY)
    bad("chapter body must be a string <= 500000 chars");
  if (input.order !== undefined && (!Number.isInteger(input.order) || input.order < 0))
    bad("chapter order must be a non-negative integer");
  return { id: input.id, title: input.title.trim(), body: input.body,
    order: input.order ?? null };
}

export class BooksService {
  #books = new Map();        // id -> book (+ chapters Map)
  #entitlements = new Map(); // id -> entitlement
  #progress = new Map();     // `${userId}\0${bookId}` -> progress
  #bookmarks = new Map();    // id -> bookmark
  #saves = new Map();        // `${userId}\0${bookId}` -> {savedAt}
  #killed = false;
  #killedTenants = new Set();
  #seq = 0;
  #now;

  constructor({ enabled = true, now = () => Date.now() } = {}) {
    this.#killed = !enabled;
    this.#now = now;
  }
  #iso() { return new Date(this.#now()).toISOString(); }
  #key(userId, bookId) { return `${userId}\0${bookId}`; }

  // ---- kill switch -------------------------------------------------------
  // While killed, catalog/reading/writes fail honestly with BOOKS_DISABLED
  // (never a fake empty library). Takedown (archive), entitlement revoke
  // (refunds), bookmark removal and user-data deletion always work.
  setKillSwitch(killed, { tenantId = null } = {}) {
    if (tenantId === null) this.#killed = Boolean(killed);
    else if (killed) this.#killedTenants.add(tenantId);
    else this.#killedTenants.delete(tenantId);
    return this.isEnabled(tenantId);
  }
  isEnabled(tenantId = null) {
    return !this.#killed && (tenantId === null || !this.#killedTenants.has(tenantId));
  }
  #assertEnabled(tenantId = null) {
    if (!this.isEnabled(tenantId))
      throw new BooksError("BOOKS_DISABLED", "ebook library is disabled by kill switch");
  }

  // ---- actors ------------------------------------------------------------
  #requireUser(actor) {
    if (!isStr(actor?.userId)) throw new BooksError("UNAUTHENTICATED", "a signed-in user is required");
    return actor.userId;
  }
  #requireSystem(actor) {
    if (!["system", "admin"].includes(actor?.role))
      throw new BooksError("FORBIDDEN",
        "entitlements are granted/revoked only by system/admin after verified payment");
  }
  #bookOr404(id) {
    const book = this.#books.get(id);
    if (!book) throw new BooksError("NOT_FOUND", "book not found");
    return book;
  }
  #ownBook(id, actor) {
    const book = this.#bookOr404(id);
    if (book.ownerId !== this.#requireUser(actor))
      throw new BooksError("FORBIDDEN", "only the book owner may do this");
    return book;
  }
  #chapters(book) {
    return [...book.chapters.values()]
      .sort((a, b) => a.order - b.order || a.seq - b.seq);
  }
  #bestEntitlement(userId, bookId) {
    if (!userId) return null;
    let best = null;
    for (const e of this.#entitlements.values()) {
      if (e.userId !== userId || e.bookId !== bookId || e.revokedAt) continue;
      if (e.expiresAt !== null && Date.parse(e.expiresAt) <= this.#now()) continue;
      if (!best || (best.expiresAt !== null &&
          (e.expiresAt === null || e.expiresAt > best.expiresAt))) best = e;
    }
    return best;
  }
  #access(book, viewer, chapterIndex = null) {
    return decideAccess({ book, viewer, chapterIndex, now: this.#now(),
      entitlement: this.#bestEntitlement(viewer?.userId ?? null, book.id) });
  }
  // Visible-or-404: invisible books are indistinguishable from missing ones.
  #visibleBook(id, viewer) {
    const book = this.#bookOr404(id);
    this.#assertEnabled(book.tenantId);
    if (!this.#access(book, viewer).visible)
      throw new BooksError("NOT_FOUND", "book not found");
    return book;
  }

  // ---- catalog -----------------------------------------------------------
  createBook(input, actor) {
    const ownerId = this.#requireUser(actor);
    if (!input || typeof input !== "object") bad("book must be an object");
    if (!isStr(input.id)) bad("id is required");
    if (this.#books.has(input.id)) throw new BooksError("CONFLICT", "book id already exists");
    const tenantId = input.tenantId ?? actor.tenantId ?? null;
    if (tenantId !== null && !isStr(tenantId)) bad("tenantId must be a string or null");
    this.#assertEnabled(tenantId);
    const fields = validateBookFields(input);
    const book = {
      id: input.id, ownerId, tenantId,
      subtitle: null, description: "", category: null, language: null,
      tags: [], isbn13: null, priceMinor: 0, currency: null,
      status: "draft", visibility: "public", previewChapters: 1,
      ...fields, chapters: new Map(),
      createdAt: this.#iso(), updatedAt: this.#iso(),
    };
    if (book.priceMinor > 0 && !book.currency) bad("paid books require a currency");
    if (book.visibility === "tenant" && !book.tenantId) bad("tenant visibility requires tenantId");
    for (const ch of input.chapters ?? []) this.#insertChapter(book, ch);
    this.#books.set(book.id, book);
    return this.#publicBook(book, actor);
  }

  #insertChapter(book, input) {
    const ch = validateChapter(input);
    if (book.chapters.has(ch.id)) throw new BooksError("CONFLICT", `chapter id exists: ${ch.id}`);
    if (book.chapters.size >= MAX_CHAPTERS) bad("too many chapters");
    const stored = { ...ch, seq: this.#seq++,
      order: ch.order ?? book.chapters.size };
    book.chapters.set(ch.id, stored);
    return stored;
  }
  addChapter(bookId, input, actor) {
    const book = this.#ownBook(bookId, actor);
    this.#assertEnabled(book.tenantId);
    const ch = this.#insertChapter(book, input);
    book.updatedAt = this.#iso();
    return { id: ch.id, title: ch.title, order: ch.order, chars: ch.body.length };
  }
  updateChapter(bookId, chapterId, patch, actor) {
    const book = this.#ownBook(bookId, actor);
    this.#assertEnabled(book.tenantId);
    const ch = book.chapters.get(chapterId);
    if (!ch) throw new BooksError("NOT_FOUND", "chapter not found");
    const next = validateChapter({ id: chapterId, title: patch?.title ?? ch.title,
      body: patch?.body ?? ch.body, order: patch?.order ?? ch.order });
    Object.assign(ch, next);
    book.updatedAt = this.#iso();
    return { id: ch.id, title: ch.title, order: ch.order, chars: ch.body.length };
  }
  removeChapter(bookId, chapterId, actor) {
    const book = this.#ownBook(bookId, actor);
    this.#assertEnabled(book.tenantId);
    if (!book.chapters.delete(chapterId))
      throw new BooksError("NOT_FOUND", "chapter not found");
    book.updatedAt = this.#iso();
    return true;
  }

  updateBook(bookId, patch, actor) {
    const book = this.#ownBook(bookId, actor);
    this.#assertEnabled(book.tenantId);
    if (!patch || typeof patch !== "object") bad("patch must be an object");
    for (const k of ["id", "ownerId", "tenantId", "chapters"])
      if (k in patch) bad(`${k} cannot be changed here`);
    const fields = validateBookFields(patch, { partial: true });
    const next = { ...book, ...fields };
    if (next.priceMinor > 0 && !next.currency) bad("paid books require a currency");
    if (next.visibility === "tenant" && !next.tenantId) bad("tenant visibility requires tenantId");
    // Price/status changes never revoke existing entitlements.
    Object.assign(book, fields, { updatedAt: this.#iso() });
    return this.#publicBook(book, actor);
  }

  // Takedown always works, even while killed.
  archiveBook(bookId, actor) {
    const book = this.#ownBook(bookId, actor);
    book.status = "archived";
    book.updatedAt = this.#iso();
    return { id: book.id, status: book.status };
  }

  #publicBook(book, viewer) {
    const chapters = this.#chapters(book);
    const access = this.#access(book, viewer);
    return {
      id: book.id, title: book.title, subtitle: book.subtitle,
      author: book.author, description: book.description,
      category: book.category, language: book.language, tags: [...book.tags],
      isbn13: book.isbn13, priceMinor: book.priceMinor, currency: book.currency,
      status: book.status, visibility: book.visibility, tenantId: book.tenantId,
      previewChapters: book.previewChapters,
      chapterCount: chapters.length,
      totalChars: chapters.reduce((s, c) => s + c.body.length, 0),
      createdAt: book.createdAt, updatedAt: book.updatedAt,
      access: { canReadFull: access.canReadFull, reason: access.reason,
        entitlementExpiresAt: access.entitlementExpiresAt ?? null },
      // TOC only — bodies are never included in metadata, locked or not.
      toc: chapters.map((c, i) => ({ id: c.id, title: c.title, order: c.order,
        chars: c.body.length, preview: i < book.previewChapters,
        locked: !this.#access(book, viewer, i).canReadChapter })),
    };
  }

  getBook(bookId, viewer = null) {
    return this.#publicBook(this.#visibleBook(bookId, viewer), viewer);
  }

  listBooks({ viewer = null, query = "", category, language, author,
    freeOnly = false, limit = 20, offset = 0, sort = "newest" } = {}) {
    this.#assertEnabled(viewer?.tenantId ?? null);
    if (!["newest", "title", "priceAsc", "priceDesc"].includes(sort))
      throw new BooksError("INVALID_QUERY", "sort must be newest|title|priceAsc|priceDesc");
    const q = String(query).trim().toLowerCase();
    const rows = [...this.#books.values()]
      .filter((b) => this.#access(b, viewer).visible && this.isEnabled(b.tenantId))
      .filter((b) => !q || [b.title, b.author, b.description, ...b.tags]
        .join(" ").toLowerCase().includes(q))
      .filter((b) => category === undefined || b.category === category)
      .filter((b) => language === undefined || b.language === language)
      .filter((b) => author === undefined || b.author === author)
      .filter((b) => !freeOnly || b.priceMinor === 0);
    const byId = (a, b) => a.id.localeCompare(b.id);
    rows.sort((a, b) => sort === "title" ? a.title.localeCompare(b.title) || byId(a, b)
      : sort === "priceAsc" ? a.priceMinor - b.priceMinor || byId(a, b)
      : sort === "priceDesc" ? b.priceMinor - a.priceMinor || byId(a, b)
      : b.createdAt.localeCompare(a.createdAt) || byId(a, b));
    limit = Math.min(MAX_LIMIT, Math.max(1, Math.trunc(limit) || 20));
    offset = Math.max(0, Math.trunc(offset) || 0);
    return { total: rows.length, limit, offset,
      books: rows.slice(offset, offset + limit).map((b) => {
        const { toc, ...meta } = this.#publicBook(b, viewer);
        return meta;
      }) };
  }

  // ---- reading (paid gate) ----------------------------------------------
  readChapter(bookId, chapterId, viewer = null) {
    const book = this.#visibleBook(bookId, viewer);
    const chapters = this.#chapters(book);
    const index = chapters.findIndex((c) => c.id === chapterId);
    if (index === -1) throw new BooksError("NOT_FOUND", "chapter not found");
    const access = this.#access(book, viewer, index);
    if (!access.canReadChapter)
      throw new BooksError("PAYMENT_REQUIRED",
        "this chapter requires purchase or an active entitlement",
        { bookId, priceMinor: book.priceMinor, currency: book.currency,
          previewChapters: book.previewChapters });
    const ch = chapters[index];
    return { bookId, chapterId, title: ch.title, body: ch.body, index,
      chapterCount: chapters.length, accessReason: access.reason,
      previousChapterId: chapters[index - 1]?.id ?? null,
      nextChapterId: chapters[index + 1]?.id ?? null };
  }

  // ---- entitlements ------------------------------------------------------
  grantEntitlement(input, actor) {
    this.#requireSystem(actor);
    if (!input || typeof input !== "object") bad("entitlement must be an object");
    const { userId, bookId, source, sourceRef = null, expiresAt = null } = input;
    if (!isStr(userId)) bad("userId is required");
    if (!ENTITLEMENT_SOURCES.includes(source))
      bad(`source must be one of ${ENTITLEMENT_SOURCES.join(",")}`);
    if (source === "purchase" && !isStr(sourceRef))
      bad("purchase entitlements require sourceRef (verified payment/order id)");
    if (sourceRef !== null && !isStr(sourceRef)) bad("sourceRef must be a string or null");
    if (expiresAt !== null && !Number.isFinite(Date.parse(expiresAt)))
      bad("expiresAt must be a valid date or null");
    const book = this.#bookOr404(bookId);
    this.#assertEnabled(book.tenantId);
    // Idempotent by (source, sourceRef): a replayed payment webhook returns
    // the original row — and never resurrects a revoked (refunded) one.
    if (sourceRef !== null) {
      for (const e of this.#entitlements.values()) {
        if (e.source === source && e.sourceRef === sourceRef) {
          if (e.userId !== userId || e.bookId !== bookId)
            throw new BooksError("CONFLICT", "sourceRef already used for another grant");
          return { ...e, duplicate: true };
        }
      }
    }
    const e = { id: `ent_${++this.#seq}`, userId, bookId, source, sourceRef,
      expiresAt: expiresAt === null ? null : new Date(expiresAt).toISOString(),
      grantedAt: this.#iso(), grantedBy: actor.role,
      revokedAt: null, revokeReason: null };
    this.#entitlements.set(e.id, e);
    return { ...e, duplicate: false };
  }

  // Refunds/takedowns must work even while the kill switch is on.
  revokeEntitlement(entitlementId, actor, { reason = null } = {}) {
    this.#requireSystem(actor);
    const e = this.#entitlements.get(entitlementId);
    if (!e) throw new BooksError("NOT_FOUND", "entitlement not found");
    if (!e.revokedAt) { e.revokedAt = this.#iso(); e.revokeReason = reason; }
    return { ...e };
  }

  listEntitlements(userId, actor) {
    if (actor?.role !== "system" && actor?.role !== "admin" &&
        actor?.userId !== userId)
      throw new BooksError("FORBIDDEN", "can list only your own entitlements");
    return [...this.#entitlements.values()]
      .filter((e) => e.userId === userId)
      .sort((a, b) => a.grantedAt.localeCompare(b.grantedAt))
      .map((e) => ({ ...e, active: !e.revokedAt &&
        (e.expiresAt === null || Date.parse(e.expiresAt) > this.#now()) }));
  }

  // ---- progress ----------------------------------------------------------
  updateProgress(input, actor) {
    const userId = this.#requireUser(actor);
    const { bookId, chapterId, positionChars = 0, readingSecondsDelta = 0 } = input ?? {};
    const book = this.#visibleBook(bookId, actor);
    const chapters = this.#chapters(book);
    const index = chapters.findIndex((c) => c.id === chapterId);
    if (index === -1) throw new BooksError("NOT_FOUND", "chapter not found");
    if (!this.#access(book, actor, index).canReadChapter)
      throw new BooksError("PAYMENT_REQUIRED",
        "cannot record progress in a locked chapter",
        { bookId, priceMinor: book.priceMinor, currency: book.currency });
    if (!Number.isInteger(positionChars) || positionChars < 0 ||
        positionChars > chapters[index].body.length)
      throw new BooksError("INVALID_PROGRESS", "positionChars must be within the chapter");
    if (!Number.isInteger(readingSecondsDelta) || readingSecondsDelta < 0 ||
        readingSecondsDelta > 3600)
      throw new BooksError("INVALID_PROGRESS",
        "readingSecondsDelta must be an integer 0..3600 per update");
    // Percent is computed here from real offsets; any client-sent percent
    // is ignored so completion cannot be faked by the request body.
    const total = chapters.reduce((s, c) => s + c.body.length, 0);
    const before = chapters.slice(0, index).reduce((s, c) => s + c.body.length, 0);
    const percent = total === 0 ? 0
      : Math.min(100, ((before + positionChars) / total) * 100);
    const key = this.#key(userId, bookId);
    const prev = this.#progress.get(key);
    const furthest = Math.max(prev?.furthestPercent ?? 0, percent);
    const row = {
      userId, bookId, chapterId, positionChars,
      currentPercent: Number(percent.toFixed(2)),
      furthestPercent: Number(furthest.toFixed(2)),
      completed: furthest >= COMPLETE_AT,
      completedAt: prev?.completedAt ??
        (furthest >= COMPLETE_AT ? this.#iso() : null),
      readingSeconds: (prev?.readingSeconds ?? 0) + readingSecondsDelta,
      startedAt: prev?.startedAt ?? this.#iso(),
      lastReadAt: this.#iso(),
    };
    this.#progress.set(key, row);
    return { ...row };
  }

  getProgress(bookId, actor) {
    const userId = this.#requireUser(actor);
    this.#visibleBook(bookId, actor);
    const row = this.#progress.get(this.#key(userId, bookId));
    return row ? { ...row } : null; // honest null: not started, not 0% fake
  }

  continueReading(actor, { includeCompleted = false, limit = 20 } = {}) {
    const userId = this.#requireUser(actor);
    this.#assertEnabled(actor.tenantId ?? null);
    limit = Math.min(MAX_LIMIT, Math.max(1, Math.trunc(limit) || 20));
    return [...this.#progress.values()]
      .filter((p) => p.userId === userId && (includeCompleted || !p.completed))
      .sort((a, b) => b.lastReadAt.localeCompare(a.lastReadAt))
      .slice(0, limit)
      .map((p) => { const b = this.#books.get(p.bookId);
        return { ...p, bookTitle: b?.title ?? null, author: b?.author ?? null,
          available: Boolean(b && this.#access(b, actor).visible) }; });
  }

  // ---- bookmarks ---------------------------------------------------------
  addBookmark(input, actor) {
    const userId = this.#requireUser(actor);
    const { bookId, chapterId, positionChars = 0, note = null, label = null } = input ?? {};
    const book = this.#visibleBook(bookId, actor);
    const chapters = this.#chapters(book);
    const index = chapters.findIndex((c) => c.id === chapterId);
    if (index === -1) throw new BooksError("NOT_FOUND", "chapter not found");
    if (!this.#access(book, actor, index).canReadChapter)
      throw new BooksError("PAYMENT_REQUIRED", "cannot bookmark a locked chapter",
        { bookId, priceMinor: book.priceMinor, currency: book.currency });
    if (!Number.isInteger(positionChars) || positionChars < 0 ||
        positionChars > chapters[index].body.length)
      throw new BooksError("INVALID_BOOKMARK", "positionChars must be within the chapter");
    for (const k of ["note", "label"])
      if (input[k] != null && (typeof input[k] !== "string" || input[k].length > 1000))
        throw new BooksError("INVALID_BOOKMARK", `${k} must be a string <= 1000 chars`);
    const mine = [...this.#bookmarks.values()]
      .filter((b) => b.userId === userId && b.bookId === bookId);
    const dup = mine.find((b) => b.chapterId === chapterId &&
      b.positionChars === positionChars);
    if (dup) return { ...dup, duplicate: true };
    if (mine.length >= MAX_BOOKMARKS_PER_BOOK)
      throw new BooksError("LIMIT_EXCEEDED", "bookmark limit reached for this book");
    const bm = { id: `bm_${++this.#seq}`, userId, bookId, chapterId,
      positionChars, note, label, createdAt: this.#iso() };
    this.#bookmarks.set(bm.id, bm);
    return { ...bm, duplicate: false };
  }

  listBookmarks(actor, { bookId = null } = {}) {
    const userId = this.#requireUser(actor);
    this.#assertEnabled(actor.tenantId ?? null);
    return [...this.#bookmarks.values()]
      .filter((b) => b.userId === userId && (bookId === null || b.bookId === bookId))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .map((b) => ({ ...b }));
  }

  // Removal always works, even while killed.
  removeBookmark(bookmarkId, actor) {
    const userId = this.#requireUser(actor);
    const bm = this.#bookmarks.get(bookmarkId);
    if (!bm || bm.userId !== userId)
      throw new BooksError("NOT_FOUND", "bookmark not found");
    this.#bookmarks.delete(bookmarkId);
    return true;
  }

  // ---- personal library shelf -------------------------------------------
  saveToLibrary(bookId, actor) {
    const userId = this.#requireUser(actor);
    this.#visibleBook(bookId, actor);
    const key = this.#key(userId, bookId);
    if (!this.#saves.has(key)) this.#saves.set(key, { savedAt: this.#iso() });
    return { bookId, saved: true, savedAt: this.#saves.get(key).savedAt };
  }
  removeFromLibrary(bookId, actor) {
    const userId = this.#requireUser(actor);
    return this.#saves.delete(this.#key(userId, bookId));
  }

  // Union of entitled, saved and in-progress books, with honest flags.
  listLibrary(actor) {
    const userId = this.#requireUser(actor);
    this.#assertEnabled(actor.tenantId ?? null);
    const ids = new Set();
    for (const e of this.#entitlements.values())
      if (e.userId === userId && !e.revokedAt &&
          (e.expiresAt === null || Date.parse(e.expiresAt) > this.#now())) ids.add(e.bookId);
    for (const key of this.#saves.keys())
      if (key.startsWith(`${userId}\0`)) ids.add(key.slice(userId.length + 1));
    for (const p of this.#progress.values())
      if (p.userId === userId) ids.add(p.bookId);
    return [...ids].map((bookId) => {
      const book = this.#books.get(bookId);
      const progress = this.#progress.get(this.#key(userId, bookId)) ?? null;
      return {
        bookId,
        book: book && this.#access(book, actor).visible
          ? (() => { const { toc, ...m } = this.#publicBook(book, actor); return m; })()
          : null, // archived/removed: say so, keep the reader's own rows
        entitled: Boolean(this.#bestEntitlement(userId, bookId)),
        saved: this.#saves.has(this.#key(userId, bookId)),
        progress: progress ? { ...progress } : null,
        bookmarkCount: [...this.#bookmarks.values()]
          .filter((b) => b.userId === userId && b.bookId === bookId).length,
      };
    }).sort((a, b) => (b.progress?.lastReadAt ?? "").localeCompare(
      a.progress?.lastReadAt ?? "") || a.bookId.localeCompare(b.bookId));
  }

  // Privacy deletion always works, even while killed. Entitlements are
  // financial records and are retained for refund/audit (see README).
  deleteUserData(userId) {
    let progress = 0, bookmarks = 0, saves = 0;
    for (const [k, p] of this.#progress)
      if (p.userId === userId) { this.#progress.delete(k); progress++; }
    for (const [k, b] of this.#bookmarks)
      if (b.userId === userId) { this.#bookmarks.delete(k); bookmarks++; }
    for (const k of this.#saves.keys())
      if (k.startsWith(`${userId}\0`)) { this.#saves.delete(k); saves++; }
    return { progress, bookmarks, saves,
      entitlementsRetained: [...this.#entitlements.values()]
        .filter((e) => e.userId === userId).length };
  }

  // ---- persistence seam (postgres-store.js hydrate/write-through) ----
  // Whole-store snapshot in plain records; chapters keep their seq so
  // reading order (order, then insertion) survives a round-trip.
  snapshot() {
    return {
      books: [...this.#books.values()].map((b) => {
        const { chapters, ...fields } = b;
        return { ...structuredClone(fields),
          chapters: [...chapters.values()].map((c) => ({ ...c })) };
      }),
      entitlements: [...this.#entitlements.values()].map((e) => ({ ...e })),
      progress: [...this.#progress.values()].map((p) => ({ ...p })),
      bookmarks: [...this.#bookmarks.values()].map((b) => ({ ...b })),
      saves: [...this.#saves.entries()].map(([key, v]) => {
        const [userId, bookId] = key.split("\0");
        return { userId, bookId, savedAt: v.savedAt };
      }),
      killed: this.#killed,
      killedTenants: [...this.#killedTenants],
      seq: this.#seq,
    };
  }
  restoreSnapshot(snapshot) {
    this.#books = new Map(snapshot.books.map((b) => {
      const { chapters, ...fields } = b;
      return [b.id, { ...structuredClone(fields),
        chapters: new Map(chapters.map((c) => [c.id, { ...c }])) }];
    }));
    this.#entitlements = new Map(
      snapshot.entitlements.map((e) => [e.id, { ...e }]));
    this.#progress = new Map(snapshot.progress.map(
      (p) => [this.#key(p.userId, p.bookId), { ...p }]));
    this.#bookmarks = new Map(snapshot.bookmarks.map((b) => [b.id, { ...b }]));
    this.#saves = new Map(snapshot.saves.map(
      (s) => [this.#key(s.userId, s.bookId), { savedAt: s.savedAt }]));
    this.#killed = Boolean(snapshot.killed);
    this.#killedTenants = new Set(snapshot.killedTenants ?? []);
    // Never reuse an id/seq the snapshot already handed out.
    const maxChapterSeq = snapshot.books.reduce((m, b) =>
      b.chapters.reduce((n, c) => Math.max(n, c.seq ?? 0), m), 0);
    this.#seq = Math.max(snapshot.seq ?? 0, maxChapterSeq);
    return this;
  }

  stats() {
    return { books: this.#books.size,
      published: [...this.#books.values()].filter((b) => b.status === "published").length,
      entitlements: this.#entitlements.size, progressRows: this.#progress.size,
      bookmarks: this.#bookmarks.size, enabled: this.isEnabled(),
      killedTenants: [...this.#killedTenants] };
  }
}
