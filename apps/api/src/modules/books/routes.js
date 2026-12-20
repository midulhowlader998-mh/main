/**
 * HTTP route table for the books module (Wave 11 Dev5).
 *
 * Shape matches the server registry: [{ method, path, permission,
 * handler(ctx) -> { status, body } }]. The viewer/actor is built only
 * from the verified session (ctx.accountId + session-bound
 * ctx.tenantId); body fields naming a user/owner/tenant/role/paid
 * flag are never read — handlers allowlist what they forward, and a
 * book's tenantId is forced to the session-bound tenant (or null),
 * so nobody can publish into, or read as, another tenant by naming it.
 *
 * Permissions: the catalog list is public (the service only ever
 * shows published public books to an anonymous viewer; metadata/TOC
 * never contain chapter bodies). Detail/reading/personal shelf are
 * "authenticated" and the service's paid gate decides chapter access
 * (owner / free / preview / live entitlement). Entitlement grant and
 * revoke — the money-adjacent system actions — are dotted-gated
 * platform.billing.refund (platform_super_admin in today's catalog)
 * and reach the service as a system/admin actor only through that
 * gate; there is no self-grant path. Stats are platform.billing.read.
 * NOT exposed over HTTP: deleteUserData (privacy flow), kill-switch.
 */
import { randomUUID } from "node:crypto";
import { BooksError } from "./errors.js";

const STATUS_BY_CODE = {
  INVALID_BOOK: 400, INVALID_BOOKMARK: 400, INVALID_PROGRESS: 400,
  INVALID_QUERY: 400, VALIDATION_FAILED: 400,
  UNAUTHENTICATED: 401,
  PAYMENT_REQUIRED: 402,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  LIMIT_EXCEEDED: 422,
  BOOKS_DISABLED: 503,
};

const BN_BY_STATUS = {
  400: "তথ্য ঠিকভাবে দেওয়া হয়নি",
  401: "প্রথমে লগইন করতে হবে",
  402: "এই অধ্যায় পড়তে আগে কিনতে হবে বা অনুমতি থাকতে হবে",
  403: "এই কাজের অনুমতি আপনার নেই",
  404: "খুঁজে পাওয়া যায়নি",
  409: "একই তথ্য আগেই আছে বা অবস্থা বদলে গেছে",
  422: "বর্তমান অবস্থায় এই কাজ করা যাবে না",
  503: "এই সেবা সাময়িকভাবে বন্ধ আছে",
};

/** Translate a BooksError into the server error shape (status+code+bn). */
export function booksHttpError(err) {
  if (err instanceof BooksError) {
    const status = STATUS_BY_CODE[err.code] ?? 400;
    const out = new Error(err.message);
    out.status = status;
    out.code = err.code;
    out.messageBn = BN_BY_STATUS[status] ?? BN_BY_STATUS[400];
    if (err.details !== undefined) out.details = err.details;
    return out;
  }
  return err;
}

const pick = (obj, keys) => {
  const out = {};
  for (const k of keys) if (obj && obj[k] !== undefined) out[k] = obj[k];
  return out;
};

const BOOK_FIELDS = [
  "title", "author", "subtitle", "description", "category", "language",
  "tags", "isbn13", "priceMinor", "currency", "status", "visibility",
  "previewChapters",
];
const CHAPTER_FIELDS = ["title", "body", "order"];

const intOrUndefined = (v) => {
  if (v === undefined) return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? Math.trunc(n) : undefined;
};

export function createBooksRoutes(svc) {
  const wrap = (status, fn) => async (ctx) => {
    try {
      return { status, body: await fn(ctx) };
    } catch (err) {
      throw booksHttpError(err);
    }
  };
  // Session-only actor/viewer. tenantId is the session-bound tenant
  // (revalidated per request by the wiring layer), never a body value.
  const actor = (ctx) => ({ userId: ctx.accountId, tenantId: ctx.tenantId ?? null });
  const systemActor = (ctx) => ({
    userId: ctx.accountId, tenantId: null, role: "admin",
  });
  const chapterInput = (body) => ({
    id: typeof body?.id === "string" && body.id ? body.id : `ch_${randomUUID()}`,
    ...pick(body, CHAPTER_FIELDS),
  });

  return [
    // ---- public catalog (published public books, metadata only) ----
    { method: "GET", path: "/api/v1/books", permission: "public",
      handler: wrap(200, (ctx) => svc.listBooks({
        viewer: null,
        query: typeof ctx.query?.q === "string" ? ctx.query.q : "",
        category: ctx.query?.category,
        language: ctx.query?.language,
        author: ctx.query?.author,
        freeOnly: ctx.query?.freeOnly === "true",
        limit: intOrUndefined(ctx.query?.limit),
        offset: intOrUndefined(ctx.query?.offset),
        sort: ctx.query?.sort ?? "newest",
      })) },

    // ---- personal shelf (static segments before /:id) ----
    { method: "GET", path: "/api/v1/books/library", permission: "authenticated",
      handler: wrap(200, (ctx) => ({ library: svc.listLibrary(actor(ctx)) })) },
    { method: "GET", path: "/api/v1/books/continue-reading", permission: "authenticated",
      handler: wrap(200, (ctx) => ({ items: svc.continueReading(actor(ctx), {
        includeCompleted: ctx.query?.includeCompleted === "true",
        limit: intOrUndefined(ctx.query?.limit) ?? 20,
      }) })) },
    { method: "GET", path: "/api/v1/books/bookmarks", permission: "authenticated",
      handler: wrap(200, (ctx) => ({ bookmarks: svc.listBookmarks(actor(ctx), {
        bookId: typeof ctx.query?.bookId === "string" ? ctx.query.bookId : null }) })) },
    { method: "POST", path: "/api/v1/books/bookmarks", permission: "authenticated",
      handler: wrap(201, (ctx) => svc.addBookmark(
        pick(ctx.body, ["bookId", "chapterId", "positionChars", "note", "label"]),
        actor(ctx))) },
    { method: "DELETE", path: "/api/v1/books/bookmarks/:id", permission: "authenticated",
      handler: wrap(200, (ctx) => ({ removed: svc.removeBookmark(ctx.params.id, actor(ctx)) })) },
    { method: "GET", path: "/api/v1/books/my-entitlements", permission: "authenticated",
      handler: wrap(200, (ctx) => ({
        entitlements: svc.listEntitlements(ctx.accountId, actor(ctx)) })) },
    { method: "GET", path: "/api/v1/books/admin/stats", permission: "platform.billing.read",
      handler: wrap(200, () => svc.stats()) },

    // ---- entitlements: system actions behind a platform gate ----
    { method: "POST", path: "/api/v1/books/entitlements", permission: "platform.billing.refund",
      handler: wrap(201, (ctx) => svc.grantEntitlement(
        pick(ctx.body, ["userId", "bookId", "source", "sourceRef", "expiresAt"]),
        systemActor(ctx))) },
    { method: "DELETE", path: "/api/v1/books/entitlements/:id",
      permission: "platform.billing.refund",
      handler: wrap(200, (ctx) => svc.revokeEntitlement(ctx.params.id, systemActor(ctx), {
        reason: typeof ctx.body?.reason === "string" ? ctx.body.reason : null })) },

    // ---- catalog detail / authoring ----
    { method: "POST", path: "/api/v1/books", permission: "authenticated",
      handler: wrap(201, (ctx) => svc.createBook({
        ...pick(ctx.body, BOOK_FIELDS),
        id: typeof ctx.body?.id === "string" && ctx.body.id
          ? ctx.body.id : `book_${randomUUID()}`,
        // Forced: a book belongs to the session-bound tenant or none.
        tenantId: ctx.tenantId ?? null,
        chapters: Array.isArray(ctx.body?.chapters)
          ? ctx.body.chapters.map(chapterInput) : undefined,
      }, actor(ctx))) },
    { method: "GET", path: "/api/v1/books/:id", permission: "authenticated",
      handler: wrap(200, (ctx) => svc.getBook(ctx.params.id, actor(ctx))) },
    { method: "PATCH", path: "/api/v1/books/:id", permission: "authenticated",
      handler: wrap(200, (ctx) => svc.updateBook(
        ctx.params.id, pick(ctx.body, BOOK_FIELDS), actor(ctx))) },
    { method: "POST", path: "/api/v1/books/:id/archive", permission: "authenticated",
      handler: wrap(200, (ctx) => svc.archiveBook(ctx.params.id, actor(ctx))) },
    { method: "POST", path: "/api/v1/books/:id/chapters", permission: "authenticated",
      handler: wrap(201, (ctx) => svc.addChapter(
        ctx.params.id, chapterInput(ctx.body), actor(ctx))) },
    { method: "PATCH", path: "/api/v1/books/:id/chapters/:chapterId", permission: "authenticated",
      handler: wrap(200, (ctx) => svc.updateChapter(
        ctx.params.id, ctx.params.chapterId, pick(ctx.body, CHAPTER_FIELDS), actor(ctx))) },
    { method: "DELETE", path: "/api/v1/books/:id/chapters/:chapterId", permission: "authenticated",
      handler: wrap(200, async (ctx) => ({
        removed: await svc.removeChapter(ctx.params.id, ctx.params.chapterId, actor(ctx)) })) },
    { method: "GET", path: "/api/v1/books/:id/chapters/:chapterId", permission: "authenticated",
      handler: wrap(200, (ctx) => svc.readChapter(
        ctx.params.id, ctx.params.chapterId, actor(ctx))) },

    // ---- reading state ----
    { method: "POST", path: "/api/v1/books/:id/library", permission: "authenticated",
      handler: wrap(200, (ctx) => svc.saveToLibrary(ctx.params.id, actor(ctx))) },
    { method: "DELETE", path: "/api/v1/books/:id/library", permission: "authenticated",
      handler: wrap(200, async (ctx) => ({
        removed: await svc.removeFromLibrary(ctx.params.id, actor(ctx)) })) },
    { method: "GET", path: "/api/v1/books/:id/progress", permission: "authenticated",
      handler: wrap(200, (ctx) => ({ progress: svc.getProgress(ctx.params.id, actor(ctx)) })) },
    { method: "POST", path: "/api/v1/books/:id/progress", permission: "authenticated",
      handler: wrap(200, (ctx) => svc.updateProgress({
        bookId: ctx.params.id,
        ...pick(ctx.body, ["chapterId", "positionChars", "readingSecondsDelta"]),
      }, actor(ctx))) },
  ];
}
