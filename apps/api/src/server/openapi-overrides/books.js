/**
 * books core-route OpenAPI schema overrides (11 operations).
 * Split out of the former single openapi-overrides.js in Wave 28
 * (auto-push per-file limit); provenance/honesty rules are in the
 * aggregator header, ../openapi-overrides.js. Merged there with
 * duplicate-key detection — a key naming a route that no longer
 * exists still fails generation loudly (SPEC_DRIFT).
 */
import {
  bool,
  dateTime,
  err,
  int,
  jsonBody,
  nullableDateTime,
  nullableStr,
  obj,
  ok,
  queryParam,
  str,
} from "./helpers.js";


const bookTocEntry = obj(["id", "title", "order", "chars", "preview", "locked"], {
  id: str(), title: str(), order: int({ minimum: 0 }),
  chars: int({ minimum: 0 }), preview: bool(), locked: bool(),
});
const bookMetaProps = {
  id: str(), title: str(), subtitle: nullableStr(), author: str(),
  description: str(), category: nullableStr(), language: nullableStr(),
  tags: { type: "array", items: str() },
  isbn13: nullableStr({ pattern: "^97[89][0-9]{10}$" }),
  priceMinor: int({ minimum: 0 }),
  currency: nullableStr({ pattern: "^[A-Z]{3}$" }),
  status: { type: "string", enum: ["draft", "published", "archived"] },
  visibility: { type: "string", enum: ["public", "tenant"] },
  tenantId: nullableStr(),
  previewChapters: int({ minimum: 0, maximum: 2000 }),
  chapterCount: int({ minimum: 0 }), totalChars: int({ minimum: 0 }),
  createdAt: dateTime(), updatedAt: dateTime(),
  access: obj(["canReadFull", "reason", "entitlementExpiresAt"], {
    canReadFull: bool(),
    reason: { type: "string", enum: ["owner", "free", "entitlement", "preview", "locked", "not_published", "tenant_mismatch"] },
    entitlementExpiresAt: nullableDateTime(),
  }),
};
const bookMeta = obj(Object.keys(bookMetaProps), bookMetaProps);
const bookDetail = obj(
  [...Object.keys(bookMetaProps), "toc"],
  {
    ...bookMetaProps,
    toc: {
      type: "array", items: bookTocEntry,
      description: "Table of contents only — chapter bodies are never in metadata, locked or not.",
    },
  },
);
const bookProgress = obj(
  ["userId", "bookId", "chapterId", "positionChars", "currentPercent",
   "furthestPercent", "completed", "completedAt", "readingSeconds",
   "startedAt", "lastReadAt"],
  {
    userId: str(), bookId: str(), chapterId: str(),
    positionChars: int({ minimum: 0 }),
    currentPercent: { type: "number", minimum: 0, maximum: 100 },
    furthestPercent: { type: "number", minimum: 0, maximum: 100 },
    completed: bool({ description: "True once furthestPercent reaches 98." }),
    completedAt: nullableDateTime(),
    readingSeconds: int({ minimum: 0 }),
    startedAt: dateTime(), lastReadAt: dateTime(),
  },
);
const bookBookmark = obj(
  ["id", "userId", "bookId", "chapterId", "positionChars", "note", "label", "createdAt"],
  {
    id: str(), userId: str(), bookId: str(), chapterId: str(),
    positionChars: int({ minimum: 0 }),
    note: nullableStr(), label: nullableStr(), createdAt: dateTime(),
    duplicate: {
      type: "boolean",
      description: "On create only: true when the same chapter+position bookmark already existed and was returned unchanged (still 201).",
    },
  },
);
const bookEntitlement = obj(
  ["id", "userId", "bookId", "source", "sourceRef", "expiresAt",
   "grantedAt", "grantedBy", "revokedAt", "revokeReason", "active"],
  {
    id: str(), userId: str(), bookId: str(),
    source: { type: "string", enum: ["purchase", "subscription", "admin_grant", "promo"] },
    sourceRef: nullableStr(), expiresAt: nullableDateTime(),
    grantedAt: dateTime(), grantedBy: str(),
    revokedAt: nullableDateTime(), revokeReason: nullableStr(),
    active: bool({ description: "Computed at read time: not revoked and not expired." }),
  },
);
const bookFields = {
  title: str({ minLength: 1, maxLength: 300, description: "Trimmed, non-empty, <= 300 chars." }),
  author: str({ minLength: 1, maxLength: 200, description: "Trimmed, non-empty, <= 200 chars." }),
  subtitle: {
    type: ["string", "null"],
    description: "Null clears it; otherwise a non-empty string, trimmed. No length cap in the service.",
  },
  description: str({
    maxLength: 10000,
    description: "Stored as sent (empty allowed, not trimmed), <= 10000 chars; absent defaults to \"\" on create, null is refused.",
  }),
  category: {
    type: ["string", "null"],
    description: "Null clears it; otherwise a non-empty string, trimmed. No length cap in the service.",
  },
  language: {
    type: ["string", "null"],
    description: "Null clears it; otherwise a non-empty string, trimmed. No length cap in the service.",
  },
  tags: {
    type: "array", items: str({ minLength: 1 }), maxItems: 30,
    description: "At most 30 non-empty strings; stored trimmed, lowercased and de-duplicated.",
  },
  isbn13: {
    type: ["string", "null"],
    description:
      "Null clears it; otherwise a checksum-valid ISBN-13 (hyphens/" +
      "spaces are stripped before storing), invalid checksum is 400 INVALID_BOOK.",
  },
  priceMinor: int({
    minimum: 0,
    description: "Integer minor units, 0 = free; absent defaults to 0 on create. A paid book requires currency.",
  }),
  currency: {
    type: ["string", "null"], pattern: "^[A-Z]{3}$",
    description: "Uppercase ISO code or null; required when priceMinor > 0 (a free book may still carry one).",
  },
  status: {
    type: "string", enum: ["draft", "published", "archived"],
    description: "Absent defaults to \"draft\" on create; a book may be created directly as published.",
  },
  visibility: {
    type: "string", enum: ["public", "tenant"],
    description:
      "Absent defaults to \"public\"; \"tenant\" binds the book to the " +
      "session-bound tenant and is 400 when there is none. The tenant " +
      "is forced from the session — a body tenantId is ignored.",
  },
  previewChapters: int({
    minimum: 0, maximum: 2000,
    description: "Leading chapters readable without entitlement; absent defaults to 1 on create.",
  }),
};
const bookChapterInput = {
  id: str({
    minLength: 1,
    description:
      "Optional client-chosen chapter id; a non-empty string is used " +
      "as sent (duplicate in the book is 409 CONFLICT), absent/empty/" +
      "non-string is ignored and an id is generated.",
  }),
  title: str({ minLength: 1, maxLength: 300, description: "Trimmed, non-empty, <= 300 chars." }),
  body: str({
    maxLength: 500000,
    description: "Chapter text stored as sent (empty string allowed), <= 500000 chars.",
  }),
  order: int({
    minimum: 0,
    description: "Reading-order key; absent appends after existing chapters, null is refused.",
  }),
};

export const BOOKS_OVERRIDES = Object.freeze({
  // ---- books core (Wave 25) ----------------------------------------------
  "GET /api/v1/books": {
    summary: "Public catalog: published public books, metadata only",
    parameters: [
      queryParam("q", { type: "string" },
        "Case-insensitive substring over title/author/description/tags (trimmed)."),
      queryParam("category", { type: "string" }, "Exact category match; absent means no filter."),
      queryParam("language", { type: "string" }, "Exact language match; absent means no filter."),
      queryParam("author", { type: "string" }, "Exact author match; absent means no filter."),
      queryParam("freeOnly", { type: "string", enum: ["true", "false"] },
        "Only the exact string \"true\" filters to free books; every other value means no filter."),
      queryParam("limit", { type: "string" },
        "Read with Number() and truncated; non-numeric falls back to 20, the result is clamped to 1-100 (limit=0 also means 20). Never an error."),
      queryParam("offset", { type: "string" },
        "Read with Number() and truncated; non-numeric falls back to 0, negatives clamp to 0. Never an error."),
      queryParam("sort", { type: "string", enum: ["newest", "title", "priceAsc", "priceDesc"] },
        "Absent defaults to newest; any other value is 400 INVALID_QUERY."),
    ],
    responses: {
      "200": ok("A page of book metadata (no toc, never chapter bodies) with the clamped limit/offset echoed.", obj(
        ["total", "limit", "offset", "books"], {
          total: int({ minimum: 0 }), limit: int({ minimum: 1, maximum: 100 }),
          offset: int({ minimum: 0 }),
          books: { type: "array", items: bookMeta },
        })),
      "400": err("400 INVALID_QUERY — sort outside newest|title|priceAsc|priceDesc."),
      "503": err("503 BOOKS_DISABLED — books kill switch is off."),
    },
  },

  "GET /api/v1/books/library": {
    summary: "The caller's shelf: entitled, saved and in-progress books",
    responses: {
      "200": ok("Union of entitled/saved/in-progress books with honest flags; book is null when it is no longer visible.", obj(["library"], {
        library: {
          type: "array",
          items: obj(["bookId", "book", "entitled", "saved", "progress", "bookmarkCount"], {
            bookId: str(),
            book: { anyOf: [bookMeta, { type: "null" }] },
            entitled: bool(), saved: bool(),
            progress: { anyOf: [bookProgress, { type: "null" }] },
            bookmarkCount: int({ minimum: 0 }),
          }),
        },
      })),
      "503": err("503 BOOKS_DISABLED — books kill switch is off."),
    },
  },

  "GET /api/v1/books/continue-reading": {
    summary: "The caller's in-progress books, most recently read first",
    parameters: [
      queryParam("includeCompleted", { type: "string", enum: ["true", "false"] },
        "Only the exact string \"true\" includes finished books; every other value excludes them."),
      queryParam("limit", { type: "string" },
        "Read with Number() and truncated; non-numeric falls back to 20, clamped to 1-100. Never an error."),
    ],
    responses: {
      "200": ok("Progress rows with book title/author and an availability flag.", obj(["items"], {
        items: {
          type: "array",
          items: obj(
            [...bookProgress.required, "bookTitle", "author", "available"],
            {
              ...bookProgress.properties,
              bookTitle: nullableStr(), author: nullableStr(),
              available: bool({ description: "False when the book is no longer visible to the caller." }),
            },
          ),
        },
      })),
      "503": err("503 BOOKS_DISABLED — books kill switch is off."),
    },
  },

  "GET /api/v1/books/bookmarks": {
    summary: "The caller's bookmarks, optionally for one book",
    parameters: [
      queryParam("bookId", { type: "string" },
        "Exact book filter; absent means bookmarks across all books."),
    ],
    responses: {
      "200": ok("The caller's bookmarks, oldest first (no duplicate flag on reads).", obj(["bookmarks"], {
        bookmarks: { type: "array", items: bookBookmark },
      })),
      "503": err("503 BOOKS_DISABLED — books kill switch is off."),
    },
  },

  "POST /api/v1/books/bookmarks": {
    summary: "Bookmark a position in a readable chapter",
    requestBody: jsonBody({
      type: "object",
      required: ["bookId", "chapterId"],
      properties: {
        bookId: str({ minLength: 1 }),
        chapterId: str({ minLength: 1 }),
        positionChars: int({
          minimum: 0,
          description: "Character offset within the chapter body; absent defaults to 0, null or beyond the body is 400 INVALID_BOOKMARK.",
        }),
        note: {
          type: ["string", "null"], maxLength: 1000,
          description: "Absent or null means none; a string (empty allowed) <= 1000 chars.",
        },
        label: {
          type: ["string", "null"], maxLength: 1000,
          description: "Absent or null means none; a string (empty allowed) <= 1000 chars.",
        },
      },
    }, "Only the named fields are read. Re-bookmarking the same " +
       "chapter+position returns the existing bookmark with " +
       "duplicate: true (still 201)."),
    responses: {
      "201": ok("The bookmark (duplicate flag says whether it already existed).", bookBookmark),
      "400": err("400 INVALID_BOOKMARK — positionChars outside the chapter, or note/label over 1000 chars."),
      "402": err("402 PAYMENT_REQUIRED — the chapter is locked for the caller."),
      "404": err("404 NOT_FOUND — unknown/invisible book or unknown chapter."),
      "422": err("422 LIMIT_EXCEEDED — 500 bookmarks already on this book."),
      "503": err("503 BOOKS_DISABLED — books kill switch is off."),
    },
  },

  "GET /api/v1/books/my-entitlements": {
    summary: "The caller's book entitlements",
    responses: {
      "200": ok("Every entitlement row for the caller, incl. revoked/expired, with the computed active flag.", obj(["entitlements"], {
        entitlements: { type: "array", items: bookEntitlement },
      })),
    },
  },

  "POST /api/v1/books": {
    summary: "Create a book owned by the caller, optionally with chapters",
    requestBody: jsonBody({
      type: "object",
      required: ["title", "author"],
      properties: {
        id: str({
          minLength: 1,
          description:
            "Optional client-chosen book id; a non-empty string is used " +
            "as sent (duplicate is 409 CONFLICT), absent/empty/non-string " +
            "is ignored and an id is generated.",
        }),
        ...bookFields,
        chapters: {
          type: "array", maxItems: 2000,
          items: {
            type: "object", required: ["title", "body"],
            properties: { ...bookChapterInput },
          },
          description:
            "Optional initial chapters (same rules as adding one); a " +
            "non-array chapters value is ignored, not an error.",
        },
      },
    }, "Only the named fields are read; owner/tenant/paid fields are " +
       "forced from the session or ignored, never taken from the body."),
    responses: {
      "201": ok("The created book with access flags and toc (no chapter bodies).", bookDetail),
      "400": err("400 INVALID_BOOK — a field/chapter bound violated, paid book without currency, or tenant visibility without a bound tenant."),
      "409": err("409 CONFLICT — the client-chosen book id or a chapter id already exists."),
      "503": err("503 BOOKS_DISABLED — books kill switch is off."),
    },
  },

  "GET /api/v1/books/:id": {
    summary: "Book detail with toc and the caller's access flags",
    responses: {
      "200": ok("Metadata + toc; chapter bodies are never included.", bookDetail),
      "404": err("404 NOT_FOUND — unknown book, a draft/archived book the caller does not own, or another tenant's tenant-visible book (indistinguishable)."),
      "503": err("503 BOOKS_DISABLED — books kill switch is off."),
    },
  },

  "PATCH /api/v1/books/:id": {
    summary: "Update a book (owner only)",
    requestBody: jsonBody({
      type: "object",
      properties: { ...bookFields },
    }, "Partial: only named fields change; id/ownerId/tenantId/" +
       "chapters are not picked by the handler and are silently " +
       "ignored. Price/status changes never revoke entitlements."),
    responses: {
      "200": ok("The updated book with access flags and toc.", bookDetail),
      "400": err("400 INVALID_BOOK — a sent field violates its bound, or the result is a paid book without currency / tenant visibility without a tenant."),
      "403": err("403 FORBIDDEN — only the book owner may do this."),
      "404": err("404 NOT_FOUND — unknown book id."),
      "503": err("503 BOOKS_DISABLED — books kill switch is off."),
    },
  },

  "POST /api/v1/books/:id/chapters": {
    summary: "Add a chapter to a book (owner only)",
    requestBody: jsonBody({
      type: "object",
      required: ["title", "body"],
      properties: { ...bookChapterInput },
    }, "Only the named fields are read; unknown fields are ignored."),
    responses: {
      "201": ok("The chapter summary (the body is not echoed back).", obj(
        ["id", "title", "order", "chars"], {
          id: str(), title: str(), order: int({ minimum: 0 }),
          chars: int({ minimum: 0 }),
        })),
      "400": err("400 INVALID_BOOK — title/body/order bound violated, or the book already has 2000 chapters."),
      "403": err("403 FORBIDDEN — only the book owner may do this."),
      "404": err("404 NOT_FOUND — unknown book id."),
      "409": err("409 CONFLICT — the client-chosen chapter id already exists in the book."),
      "503": err("503 BOOKS_DISABLED — books kill switch is off."),
    },
  },

  "GET /api/v1/books/:id/chapters/:chapterId": {
    summary: "Read one chapter (paid gate enforced)",
    responses: {
      "200": ok("The chapter body with reading-order neighbours; returned only for the owner, a free book, a preview chapter or a live entitlement.", obj(
        ["bookId", "chapterId", "title", "body", "index", "chapterCount",
         "accessReason", "previousChapterId", "nextChapterId"], {
          bookId: str(), chapterId: str(), title: str(), body: str(),
          index: int({ minimum: 0 }), chapterCount: int({ minimum: 1 }),
          accessReason: { type: "string", enum: ["owner", "free", "entitlement", "preview"] },
          previousChapterId: nullableStr(), nextChapterId: nullableStr(),
        })),
      "402": err("402 PAYMENT_REQUIRED — locked chapter; details carry bookId/priceMinor/currency/previewChapters."),
      "404": err("404 NOT_FOUND — unknown/invisible book or unknown chapter."),
      "503": err("503 BOOKS_DISABLED — books kill switch is off."),
    },
  },

});
