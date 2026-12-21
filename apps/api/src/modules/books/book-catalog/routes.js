// Book-catalog API surface (step 298). Pure handler factory; shared
// wiring/OpenAPI are the Coordinator's — not claimed live until wired.
// Actor, tenant, role and child/age claims come from the host session
// argument, never body/query: any role/tenantId/status/readerCount/
// rating/paid in the payload is dropped by the field whitelists
// before the service sees it.
import { errorBody, BookCatalogError } from "./errors.js";
import { screenForBook, screenForBooks } from "./screen.js";

export const BOOK_CATALOG_ROUTES = Object.freeze([
  "POST /api/book-catalog/books",
  "GET /api/book-catalog/books",
  "GET /api/book-catalog/books/{id}",
  "PATCH /api/book-catalog/books/{id}",
  "POST /api/book-catalog/books/{id}/chapters",
  "POST /api/book-catalog/books/{id}/chapters/{chapterId}/reorder",
  "DELETE /api/book-catalog/books/{id}/chapters/{chapterId}",
  "POST /api/book-catalog/books/{id}/chapters/{chapterId}/read",
  "POST /api/book-catalog/books/{id}/chapters/{chapterId}/file",
  "POST /api/book-catalog/books/{id}/submit",
  "POST /api/book-catalog/books/{id}/withdraw",
  "POST /api/book-catalog/books/{id}/review",
  "POST /api/book-catalog/books/{id}/price",
  "POST /api/book-catalog/books/{id}/archive",
  "POST /api/book-catalog/books/{id}/edition",
  "POST /api/book-catalog/books/{id}/transfer",
  "POST /api/book-catalog/books/{id}/acquire",
  "POST /api/book-catalog/books/{id}/access/revoke",
  "GET /api/book-catalog/books/{id}/reviews",
  "GET /api/book-catalog/books/{id}/versions",
  "GET /api/book-catalog/books/{id}/audit",
  "GET /api/book-catalog/books/{id}/screen",
  "GET /api/book-catalog/my-books",
]);

const ID = "([A-Za-z0-9][A-Za-z0-9._-]{0,127})";
const BOOK_PATH = new RegExp(`^/api/book-catalog/books/${ID}$`);
const ACTION_PATH = new RegExp(
  `^/api/book-catalog/books/${ID}/(chapters|submit|withdraw|review|price|archive|edition|transfer|acquire|reviews|versions|audit|screen)$`);
const CHAPTER_PATH = new RegExp(`^/api/book-catalog/books/${ID}/chapters/${ID}$`);
const CHAPTER_ACTION_PATH = new RegExp(
  `^/api/book-catalog/books/${ID}/chapters/${ID}/(reorder|read|file)$`);
const REVOKE_PATH = new RegExp(`^/api/book-catalog/books/${ID}/access/revoke$`);

const pick = (body, fields) => Object.fromEntries(
  fields.filter((f) => body?.[f] !== undefined).map((f) => [f, body[f]]));

const BOOK_FIELDS = ["slug", "titleBn", "titleEn", "authorName", "publisherName",
  "descriptionBn", "descriptionEn", "language", "category", "coverRef", "isbn13",
  "priceMinor", "currency", "childSuitability", "minAge",
  "rightsBasis", "rightsStatement", "licenceRef", "idempotencyKey"];
const UPDATE_FIELDS = ["titleBn", "titleEn", "authorName", "publisherName",
  "descriptionBn", "descriptionEn", "language", "category", "coverRef", "isbn13",
  "childSuitability", "minAge", "rightsBasis", "rightsStatement", "licenceRef",
  "expectedVersion"];

export function createBookCatalogRoutes(service) {
  return async function handle({ method, path, actor, query = {}, body = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const bookMatch = clean.match(BOOK_PATH);
    const actionMatch = clean.match(ACTION_PATH);
    const chapterMatch = clean.match(CHAPTER_PATH);
    const chapterActionMatch = clean.match(CHAPTER_ACTION_PATH);
    const revokeMatch = clean.match(REVOKE_PATH);
    const known = clean === "/api/book-catalog/books" ||
      clean === "/api/book-catalog/my-books" ||
      Boolean(bookMatch || actionMatch || chapterMatch || chapterActionMatch || revokeMatch);
    try {
      if (method === "POST" && clean === "/api/book-catalog/books") {
        const data = service.createBook(actor, pick(body, BOOK_FIELDS));
        return { status: data.duplicate ? 200 : 201, body: { data } };
      }
      if (method === "GET" && clean === "/api/book-catalog/books") {
        const data = service.listBooks(actor, pick(query, ["status", "language", "category", "mine"]));
        if (query.format === "screen")
          return { status: 200, body: { html: screenForBooks(data, locale) } };
        return { status: 200, body: { data } };
      }
      if (method === "GET" && clean === "/api/book-catalog/my-books")
        return { status: 200, body: { data: service.myBooks(actor) } };
      if (bookMatch && method === "GET")
        return { status: 200, body: { data: service.getBook(actor, bookMatch[1]) } };
      if (bookMatch && method === "PATCH")
        return { status: 200, body: { data: service.updateBook(actor, bookMatch[1], pick(body, UPDATE_FIELDS)) } };
      if (chapterMatch && method === "DELETE")
        return { status: 200, body: { data: service.removeChapter(actor, chapterMatch[1], chapterMatch[2]) } };
      if (chapterActionMatch && method === "POST") {
        const [, id, chapterId, action] = chapterActionMatch;
        if (action === "reorder")
          return { status: 200, body: { data: service.reorderChapter(actor, id, chapterId, pick(body, ["position"])) } };
        if (action === "read")
          return { status: 200, body: { data: service.markChapterRead(actor, id, chapterId) } };
        if (action === "file")
          return { status: 200, body: { data: await service.requestChapterFile(actor, id, chapterId) } };
      }
      if (revokeMatch && method === "POST")
        return { status: 200, body: { data: service.revokeAccess(actor, revokeMatch[1], pick(body, ["readerId", "reason"])) } };
      if (actionMatch) {
        const [, id, action] = actionMatch;
        if (method === "POST" && action === "chapters")
          return { status: 201, body: { data: service.addChapter(actor, id, pick(body, ["titleBn", "titleEn", "position", "isSample", "contentRef"])) } };
        if (method === "POST" && action === "submit")
          return { status: 200, body: { data: service.submitForReview(actor, id, pick(body, ["expectedVersion"])) } };
        if (method === "POST" && action === "withdraw")
          return { status: 200, body: { data: service.withdrawReview(actor, id) } };
        if (method === "POST" && action === "review")
          return { status: 200, body: { data: service.reviewBook(actor, id, pick(body, ["decision", "reason", "expectedVersion"])) } };
        if (method === "POST" && action === "price")
          return { status: 200, body: { data: service.setPrice(actor, id, pick(body, ["priceMinor", "currency", "expectedVersion"])) } };
        if (method === "POST" && action === "archive")
          return { status: 200, body: { data: service.archiveBook(actor, id, pick(body, ["reason", "expectedVersion"])) } };
        if (method === "POST" && action === "edition")
          return { status: 201, body: { data: service.createEdition(actor, id, pick(body, ["slug", "isbn13"])) } };
        if (method === "POST" && action === "transfer")
          return { status: 200, body: { data: service.transferOwnership(actor, id, pick(body, ["newOwnerId", "reason"])) } };
        if (method === "POST" && action === "acquire") {
          const data = await service.acquire(actor, id, pick(body, ["idempotencyKey"]));
          return { status: data.duplicate ? 200 : 201, body: { data } };
        }
        if (method === "GET" && action === "reviews")
          return { status: 200, body: { data: service.listReviews(actor, id) } };
        if (method === "GET" && action === "versions")
          return { status: 200, body: { data: service.listVersions(actor, id) } };
        if (method === "GET" && action === "audit")
          return { status: 200, body: { data: service.listAudit(actor, id) } };
        if (method === "GET" && action === "screen")
          return { status: 200, body: { html: screenForBook(service.getBook(actor, id), locale) } };
      }
      if (known) return { status: 405, body: errorBody("METHOD_NOT_ALLOWED") };
      return { status: 404, body: errorBody("NOT_FOUND") };
    } catch (e) {
      if (e instanceof BookCatalogError)
        return { status: e.status, body: errorBody(e.code, e.extra) };
      throw e;
    }
  };
}
