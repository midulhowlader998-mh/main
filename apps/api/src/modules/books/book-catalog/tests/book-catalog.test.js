// Book-catalog QA (steps 296-299): main flow, screen/API, edges.
import { test } from "node:test";
import assert from "node:assert/strict";
import { BookCatalogService } from "../service.js";
import { createBookCatalogRoutes } from "../routes.js";

const publisher = { tenantId: "t1", userId: "pub-1", role: "publisher" };
const publisher2 = { tenantId: "t1", userId: "pub-2", role: "publisher" };
const admin = { tenantId: "t1", userId: "admin-1", role: "institution_admin" };
const reviewer = { tenantId: "t1", userId: "rev-1", role: "book_reviewer" };
const reader = { tenantId: "t1", userId: "reader-1", role: "reader", ageYears: 20 };
const reader2 = { tenantId: "t1", userId: "reader-2", role: "reader", ageYears: 22 };

const code = (fn) => { try { fn(); } catch (e) { return e.code; } return null; };
const acode = async (fn) => { try { await fn(); } catch (e) { return e.code; } return null; };

function draftBook(svc, over = {}) {
  return svc.createBook(publisher, {
    slug: "bangla-golpo", titleBn: "বাংলা গল্প", titleEn: "Bangla Stories",
    authorName: "লেখক এক", publisherName: "প্রকাশনী এক",
    descriptionBn: "গল্পের বই", descriptionEn: "A book of stories",
    language: "bn", category: "fiction", coverRef: "files/cover-1",
    childSuitability: "all_ages", rightsBasis: "own_work",
    rightsStatement: "নিজের লেখা", priceMinor: 0, ...over,
  });
}
function addChapters(svc, bookId, actor = publisher, n = 5) {
  const chapters = [];
  for (let i = 1; i <= n; i++)
    chapters.push(svc.addChapter(actor, bookId, {
      titleBn: `অধ্যায় ${i}`, titleEn: `Chapter ${i}`,
      isSample: i === 1, contentRef: `files/ch-${i}` }));
  return chapters;
}
function publishedBook(svc, over = {}) {
  const book = draftBook(svc, over);
  const chapters = addChapters(svc, book.id);
  svc.submitForReview(publisher, book.id);
  svc.reviewBook(reviewer, book.id, { decision: "approve" });
  return { book: svc.getBook(publisher, book.id), chapters };
}

test("297: draft -> chapters -> review -> published -> acquire -> progress, counted", async () => {
  const svc = new BookCatalogService();
  const { book, chapters } = publishedBook(svc);
  assert.equal(book.status, "published");
  assert.equal(book.chapterCount, 5);
  assert.equal(book.sampleChapterCount, 1);
  assert.equal(book.readerCount, 0);
  const access = await svc.acquire(reader, book.id, { idempotencyKey: "a1" });
  assert.equal(access.status, "active");
  assert.equal(access.totalChapters, 5);
  const progress = svc.markChapterRead(reader, book.id, chapters[0].id);
  assert.equal(progress.progressPercent, 20);
  assert.equal(svc.markChapterRead(reader, book.id, chapters[0].id).duplicate, true);
  assert.equal(svc.getBook(publisher, book.id).readerCount, 1);
  const counts = svc.counts(publisher);
  assert.deepEqual([counts.books, counts.published, counts.chapters,
    counts.activeAccess, counts.reviews, counts.versions, counts.withRights],
    [1, 1, 5, 1, 1, 1, 1]);
});

test("297: paid book without entitlement port stays pending_payment, content locked", async () => {
  const svc = new BookCatalogService();
  const { book } = publishedBook(svc, { priceMinor: 50000 });
  const before = svc.getBook(reader, book.id);
  assert.equal(before.chapters[0].contentRef, "files/ch-1"); // sample open
  assert.equal(before.chapters[1].contentRef, null);
  assert.equal(before.chapters[1].locked, true);
  const access = await svc.acquire(reader, book.id, {});
  assert.equal(access.status, "pending_payment");
  assert.equal(access.priceMinorSnapshot, 50000);
  const after = svc.getBook(reader, book.id);
  assert.equal(after.chapters[1].locked, true);
  assert.equal(after.readerCount, 0);
  assert.equal(code(() => svc.markChapterRead(reader, book.id, after.chapters[1].id)), "NO_ACCESS");
});

test("297: entitlement port confirming activates paid access; price snapshot frozen", async () => {
  const svc = new BookCatalogService({
    entitlements: { hasAccess: async () => true } });
  const { book, chapters } = publishedBook(svc, { priceMinor: 50000 });
  const access = await svc.acquire(reader, book.id, {});
  assert.equal(access.status, "active");
  svc.setPrice(publisher, book.id, { priceMinor: 90000 });
  const view = svc.getBook(reader, book.id);
  assert.equal(view.priceMinor, 90000);
  assert.equal(view.myAccess.priceMinorSnapshot, 50000);
  assert.equal(view.chapters[4].locked, false);
  assert.equal(svc.markChapterRead(reader, book.id, chapters[4].id).readChapters, 1);
});

test("297: entitlement port throwing stays pending, never fake paid", async () => {
  const svc = new BookCatalogService({
    entitlements: { hasAccess: async () => { throw new Error("down"); } } });
  const { book } = publishedBook(svc, { priceMinor: 100 });
  assert.equal((await svc.acquire(reader, book.id, {})).status, "pending_payment");
});

test("296: publish gate blocks chapter-less, cover-less, rights-less, licence-less books", () => {
  const svc = new BookCatalogService();
  const bare = svc.createBook(publisher, {
    slug: "bare", titleBn: "খালি", titleEn: "Bare" });
  assert.equal(code(() => svc.submitForReview(publisher, bare.id)), "PUBLISH_GATE_FAILED");
  const noCover = draftBook(svc, { slug: "no-cover", coverRef: null });
  addChapters(svc, noCover.id);
  assert.equal(code(() => svc.submitForReview(publisher, noCover.id)), "PUBLISH_GATE_FAILED");
  const licensed = draftBook(svc, {
    slug: "licensed", rightsBasis: "licensed", licenceRef: null });
  addChapters(svc, licensed.id);
  let gaps;
  try { svc.submitForReview(publisher, licensed.id); } catch (e) { gaps = e.extra.gaps; }
  assert.deepEqual(gaps, ["licenceRef"]);
  svc.updateBook(publisher, licensed.id, { licenceRef: "files/licence-1" });
  assert.equal(svc.submitForReview(publisher, licensed.id).status, "in_review");
});

test("299: sample limit — too many, non-contiguous, whole paid book all blocked", () => {
  const svc = new BookCatalogService();
  const many = draftBook(svc, { slug: "many-sample" });
  for (let i = 1; i <= 5; i++)
    svc.addChapter(publisher, many.id, { titleBn: `অ${i}`, titleEn: `C${i}`,
      isSample: i <= 2, contentRef: `files/m-${i}` });
  assert.equal(code(() => svc.submitForReview(publisher, many.id)), "PUBLISH_GATE_FAILED");
  const gap = draftBook(svc, { slug: "gap-sample" });
  for (let i = 1; i <= 10; i++)
    svc.addChapter(publisher, gap.id, { titleBn: `অ${i}`, titleEn: `C${i}`,
      isSample: i === 2, contentRef: `files/g-${i}` });
  assert.equal(code(() => svc.submitForReview(publisher, gap.id)), "PUBLISH_GATE_FAILED");
  const whole = draftBook(svc, { slug: "whole-sample", priceMinor: 100 });
  svc.addChapter(publisher, whole.id, { titleBn: "অ১", titleEn: "C1",
    isSample: true, contentRef: "files/w-1" });
  assert.equal(code(() => svc.submitForReview(publisher, whole.id)), "PUBLISH_GATE_FAILED");
});

test("296: self-review forbidden; rejection needs reason and returns to draft", () => {
  const svc = new BookCatalogService();
  const book = draftBook(svc);
  addChapters(svc, book.id);
  svc.submitForReview(publisher, book.id);
  const ownerReviewer = { tenantId: "t1", userId: "pub-1", role: "book_reviewer" };
  assert.equal(code(() => svc.reviewBook(ownerReviewer, book.id, { decision: "approve" })),
    "SELF_REVIEW_FORBIDDEN");
  assert.equal(code(() => svc.reviewBook(reviewer, book.id, { decision: "reject" })),
    "REASON_REQUIRED");
  assert.equal(svc.reviewBook(reviewer, book.id,
    { decision: "reject", reason: "অধিকার অস্পষ্ট" }).status, "draft");
  assert.equal(svc.listReviews(publisher, book.id).length, 1);
});

test("299: duplicate slug and ISBN blocked; bad ISBN checksum rejected", () => {
  const svc = new BookCatalogService();
  draftBook(svc, { isbn13: "978-0-306-40615-7" });
  assert.equal(code(() => draftBook(svc, {})), "DUPLICATE_SLUG");
  assert.equal(code(() => draftBook(svc, { slug: "other", isbn13: "9780306406157" })),
    "DUPLICATE_ISBN");
  assert.equal(code(() => draftBook(svc, { slug: "bad", isbn13: "9780306406158" })),
    "VALIDATION");
  assert.equal(svc.listBooks(publisher, {})[0].isbn13, "9780306406157");
});

test("299: chapter order — duplicate position blocked, reorder swaps", () => {
  const svc = new BookCatalogService();
  const book = draftBook(svc);
  const chapters = addChapters(svc, book.id, publisher, 3);
  assert.equal(code(() => svc.addChapter(publisher, book.id,
    { titleBn: "x", titleEn: "x", position: 2, contentRef: "files/x" })),
    "DUPLICATE_POSITION");
  const view = svc.reorderChapter(publisher, book.id, chapters[2].id, { position: 1 });
  assert.deepEqual(view.chapters.map((c) => c.titleEn),
    ["Chapter 3", "Chapter 2", "Chapter 1"]);
});

test("297: published book frozen; edition goes through review again, old readers keep access", async () => {
  const svc = new BookCatalogService();
  const { book } = publishedBook(svc);
  await svc.acquire(reader, book.id, {});
  assert.equal(code(() => svc.updateBook(publisher, book.id, { titleEn: "New" })), "BOOK_LOCKED");
  assert.equal(code(() => svc.addChapter(publisher, book.id,
    { titleBn: "x", titleEn: "x", contentRef: "files/x" })), "BOOK_LOCKED");
  const edition = svc.createEdition(publisher, book.id, { slug: "bangla-golpo-2" });
  assert.equal(edition.status, "draft");
  assert.equal(edition.editionNo, 2);
  assert.equal(edition.supersedesId, book.id);
  assert.equal(edition.chapterCount, 5);
  assert.equal(svc.getBook(reader, book.id).myAccess.status, "active");
  assert.equal(code(() => svc.getBook(reader, edition.id)), "NOT_FOUND");
});

test("299: withdrawal needs reason, keeps active readers, closes new access", async () => {
  const svc = new BookCatalogService();
  const { book, chapters } = publishedBook(svc);
  await svc.acquire(reader, book.id, {});
  svc.markChapterRead(reader, book.id, chapters[0].id);
  assert.equal(code(() => svc.archiveBook(publisher, book.id, {})), "REASON_REQUIRED");
  svc.archiveBook(publisher, book.id, { reason: "অধিকার বিরোধ" });
  const view = svc.getBook(reader, book.id);
  assert.equal(view.myAccess.status, "active");
  assert.equal(view.myAccess.progressPercent, 20);
  assert.equal(svc.markChapterRead(reader, book.id, chapters[1].id).progressPercent, 40);
  assert.equal(await acode(() => svc.acquire(reader2, book.id, {})), "BOOK_WITHDRAWN");
  assert.equal(code(() => svc.getBook(reader2, book.id)), "NOT_FOUND");
});

test("297: admin revoke locks content again; re-acquire paid needs entitlement", async () => {
  let entitled = true;
  const svc = new BookCatalogService({
    entitlements: { hasAccess: async () => entitled } });
  const { book } = publishedBook(svc, { priceMinor: 100 });
  await svc.acquire(reader, book.id, {});
  assert.equal(code(() => svc.revokeAccess(publisher, book.id,
    { readerId: "reader-1", reason: "refund" })), "FORBIDDEN");
  svc.revokeAccess(admin, book.id, { readerId: "reader-1", reason: "refund" });
  assert.equal(svc.getBook(reader, book.id).chapters[1].locked, true);
  entitled = false;
  assert.equal((await svc.acquire(reader, book.id, {})).status, "pending_payment");
});

test("299: idempotent create/acquire, conflict on different payload, version conflict", async () => {
  const svc = new BookCatalogService();
  const first = draftBook(svc, { idempotencyKey: "k1" });
  const again = draftBook(svc, { idempotencyKey: "k1" });
  assert.equal(again.id, first.id);
  assert.equal(again.duplicate, true);
  assert.equal(code(() => draftBook(svc, { idempotencyKey: "k1", titleEn: "Other" })),
    "IDEMPOTENCY_CONFLICT");
  addChapters(svc, first.id);
  svc.submitForReview(publisher, first.id);
  svc.reviewBook(reviewer, first.id, { decision: "approve" });
  const a1 = await svc.acquire(reader, first.id, { idempotencyKey: "ak" });
  const a2 = await svc.acquire(reader, first.id, { idempotencyKey: "ak" });
  assert.equal(a2.id, a1.id);
  assert.equal(a2.duplicate, true);
  const current = svc.getBook(publisher, first.id);
  assert.equal(code(() => svc.setPrice(publisher, first.id,
    { priceMinor: 5, expectedVersion: current.version + 9 })), "VERSION_CONFLICT");
});

test("298: routes whitelist drops role/status/readerCount/paid; screen bn/en honest", async () => {
  const svc = new BookCatalogService();
  const handle = createBookCatalogRoutes(svc);
  const created = await handle({ method: "POST", path: "/api/book-catalog/books",
    actor: publisher, body: {
      slug: "route-book", titleBn: "রুট <বই>", titleEn: "Route Book",
      authorName: "A", publisherName: "P", descriptionBn: "ব", descriptionEn: "D",
      coverRef: "files/c", childSuitability: "all_ages", rightsBasis: "own_work",
      rightsStatement: "mine", priceMinor: 100,
      role: "owner", tenantId: "evil", status: "published",
      readerCount: 9999, rating: 5, paid: true } });
  assert.equal(created.status, 201);
  assert.equal(created.body.data.status, "draft");
  assert.equal(created.body.data.readerCount, 0);
  const id = created.body.data.id;
  for (let i = 1; i <= 5; i++)
    await handle({ method: "POST", path: `/api/book-catalog/books/${id}/chapters`,
      actor: publisher, body: { titleBn: `অ${i}`, titleEn: `C${i}`,
        isSample: i === 1, contentRef: `files/r-${i}` } });
  await handle({ method: "POST", path: `/api/book-catalog/books/${id}/submit`,
    actor: publisher, body: {} });
  await handle({ method: "POST", path: `/api/book-catalog/books/${id}/review`,
    actor: reviewer, body: { decision: "approve" } });
  const acquired = await handle({ method: "POST",
    path: `/api/book-catalog/books/${id}/acquire`, actor: reader,
    body: { paid: true, status: "active" } });
  assert.equal(acquired.body.data.status, "pending_payment");
  const screen = await handle({ method: "GET",
    path: `/api/book-catalog/books/${id}/screen`, actor: reader, query: {} });
  assert.match(screen.body.html, /রুট &lt;বই&gt;/);
  assert.match(screen.body.html, /মূল্য পরিশোধ বাকি/);
  assert.doesNotMatch(screen.body.html, /files\/r-/);
  const screenEn = await handle({ method: "GET",
    path: `/api/book-catalog/books/${id}/screen`, actor: reader,
    query: { locale: "en" } });
  assert.match(screenEn.body.html, /Route Book/);
  assert.match(screenEn.body.html, /Payment pending/);
  const empty = await handle({ method: "GET", path: "/api/book-catalog/books",
    actor: { tenantId: "t-empty", userId: "u1", role: "reader" },
    query: { format: "screen" } });
  assert.match(empty.body.html, /এখনো কোনো বই নেই/);
  assert.equal((await handle({ method: "DELETE",
    path: `/api/book-catalog/books/${id}`, actor: publisher })).status, 405);
  assert.equal((await handle({ method: "GET", path: "/api/book-catalog/nope",
    actor: publisher })).status, 404);
});

test("297: file delivery — unbound port honest blocked, bound port delivers, locked never", async () => {
  const svc = new BookCatalogService();
  const { book, chapters } = publishedBook(svc, { priceMinor: 100 });
  // Sample chapter is open, but no delivery port is bound.
  assert.equal(await acode(() =>
    svc.requestChapterFile(reader, book.id, chapters[0].id)), "FILE_DELIVERY_BLOCKED");
  // Locked chapter: payment first, port never consulted.
  assert.equal(await acode(() =>
    svc.requestChapterFile(reader, book.id, chapters[1].id)), "PAYMENT_REQUIRED");

  const bound = new BookCatalogService({
    entitlements: { hasAccess: async () => true },
    fileDelivery: { deliver: async ({ contentRef }) =>
      ({ url: `https://files.example/${contentRef}`, expiresAt: "soon" }) } });
  const b2 = publishedBook(bound, { priceMinor: 100 });
  await bound.acquire(reader, b2.book.id, {});
  const delivered = await bound.requestChapterFile(reader, b2.book.id, b2.chapters[1].id);
  assert.equal(delivered.url, "https://files.example/files/ch-2");
  const audit = bound.listAudit(publisher, b2.book.id);
  assert.ok(audit.some((r) => r.action === "book.file_delivered"));
  assert.doesNotMatch(JSON.stringify(audit), /files\.example/);

  const broken = new BookCatalogService({
    fileDelivery: { deliver: async () => { throw new Error("storage down"); } } });
  const b3 = publishedBook(broken);
  assert.equal(await acode(() =>
    broken.requestChapterFile(reader, b3.book.id, b3.chapters[0].id)),
    "FILE_DELIVERY_BLOCKED");
});

test("299: validation edges — float price, bad slug, long title, bad language", () => {
  const svc = new BookCatalogService();
  assert.equal(code(() => draftBook(svc, { priceMinor: 10.5 })), "VALIDATION");
  assert.equal(code(() => draftBook(svc, { priceMinor: -1 })), "VALIDATION");
  assert.equal(code(() => draftBook(svc, { slug: "Bad Slug" })), "VALIDATION");
  assert.equal(code(() => draftBook(svc, { titleEn: "x".repeat(201) })), "VALIDATION");
  assert.equal(code(() => draftBook(svc, { language: "fr" })), "VALIDATION");
  assert.equal(code(() => draftBook(svc, { currency: "taka" })), "VALIDATION");
  assert.equal(svc.counts(publisher).books, 0);
});
