// Book-catalog Security (step 300): attacker-eye checks. Every test
// is an attack that must be blocked; the count is reported in
// docs/security/steps-0296-0300-security.md.
import { test } from "node:test";
import assert from "node:assert/strict";
import { BookCatalogService } from "../service.js";
import { createBookCatalogRoutes } from "../routes.js";

const publisher = { tenantId: "t1", userId: "pub-1", role: "publisher" };
const publisher2 = { tenantId: "t1", userId: "pub-2", role: "publisher" };
const admin = { tenantId: "t1", userId: "admin-1", role: "institution_admin" };
const reviewer = { tenantId: "t1", userId: "rev-1", role: "book_reviewer" };
const reader = { tenantId: "t1", userId: "reader-1", role: "reader", ageYears: 20 };
const otherTenant = { tenantId: "t2", userId: "pub-9", role: "publisher" };
const ops = { tenantId: "t1", userId: "ops-1", role: "ops", isOps: true };

const code = (fn) => { try { fn(); } catch (e) { return e.code; } return null; };
const acode = async (fn) => { try { await fn(); } catch (e) { return e.code; } return null; };

function draftBook(svc, over = {}) {
  return svc.createBook(publisher, {
    slug: "bangla-golpo", titleBn: "বাংলা গল্প", titleEn: "Bangla Stories",
    authorName: "লেখক", publisherName: "প্রকাশনী",
    descriptionBn: "বিবরণ", descriptionEn: "Description",
    coverRef: "files/cover-1", childSuitability: "all_ages",
    rightsBasis: "own_work", rightsStatement: "গোপন অধিকার বিবৃতি",
    priceMinor: 50000, ...over,
  });
}
function publishedBook(svc, over = {}) {
  const book = draftBook(svc, over);
  const chapters = [];
  for (let i = 1; i <= 5; i++)
    chapters.push(svc.addChapter(publisher, book.id, {
      titleBn: `অধ্যায় ${i}`, titleEn: `Chapter ${i}`,
      isSample: i === 1, contentRef: `files/secret-ch-${i}` }));
  svc.submitForReview(publisher, book.id);
  svc.reviewBook(reviewer, book.id, { decision: "approve" });
  return { book: svc.getBook(publisher, book.id), chapters };
}

test("300-1: other publisher cannot edit/submit/archive someone else's book", () => {
  const svc = new BookCatalogService();
  const book = draftBook(svc);
  assert.equal(code(() => svc.getBook(publisher2, book.id)), "NOT_FOUND");
  // Draft is invisible to another publisher, so mutations are
  // NOT_FOUND (existence itself is not leaked), never success.
  assert.equal(code(() => svc.updateBook(publisher2, book.id, { titleEn: "Hijack" })), "NOT_FOUND");
  assert.equal(code(() => svc.addChapter(publisher2, book.id,
    { titleBn: "x", titleEn: "x", contentRef: "files/x" })), "NOT_FOUND");
  assert.equal(code(() => svc.submitForReview(publisher2, book.id)), "NOT_FOUND");
  assert.equal(code(() => svc.archiveBook(publisher2, book.id, { reason: "x" })), "NOT_FOUND");
  assert.equal(code(() => svc.transferOwnership(publisher2, book.id,
    { newOwnerId: "pub-2", reason: "x" })), "NOT_FOUND");
});

test("300-2: reader/reviewer roles cannot create or publish books", () => {
  const svc = new BookCatalogService();
  assert.equal(code(() => svc.createBook(reader,
    { slug: "x", titleBn: "x", titleEn: "x" })), "FORBIDDEN");
  assert.equal(code(() => svc.createBook(reviewer,
    { slug: "x", titleBn: "x", titleEn: "x" })), "FORBIDDEN");
  const book = draftBook(svc);
  for (let i = 1; i <= 5; i++)
    svc.addChapter(publisher, book.id, { titleBn: `অ${i}`, titleEn: `C${i}`,
      isSample: i === 1, contentRef: `files/c-${i}` });
  svc.submitForReview(publisher, book.id);
  assert.equal(code(() => svc.reviewBook(reader, book.id, { decision: "approve" })), "FORBIDDEN");
  assert.equal(code(() => svc.reviewBook(publisher, book.id, { decision: "approve" })), "FORBIDDEN");
});

test("300-3: cross-tenant read/edit/acquire/audit all NOT_FOUND, lists leak nothing", async () => {
  const svc = new BookCatalogService();
  const { book } = publishedBook(svc);
  assert.equal(code(() => svc.getBook(otherTenant, book.id)), "NOT_FOUND");
  assert.equal(code(() => svc.updateBook(otherTenant, book.id, { titleEn: "x" })), "NOT_FOUND");
  assert.equal(await acode(() => svc.acquire(otherTenant, book.id, {})), "NOT_FOUND");
  assert.equal(code(() => svc.listAudit(otherTenant, book.id)), "NOT_FOUND");
  assert.equal(svc.listBooks(otherTenant, {}).length, 0);
  assert.equal(svc.counts(otherTenant).books, 0);
});

test("300-4: draft/in_review book invisible to readers (existence not leaked)", async () => {
  const svc = new BookCatalogService();
  const book = draftBook(svc);
  assert.equal(code(() => svc.getBook(reader, book.id)), "NOT_FOUND");
  assert.equal(await acode(() => svc.acquire(reader, book.id, {})), "NOT_FOUND");
  for (let i = 1; i <= 5; i++)
    svc.addChapter(publisher, book.id, { titleBn: `অ${i}`, titleEn: `C${i}`,
      isSample: i === 1, contentRef: `files/c-${i}` });
  svc.submitForReview(publisher, book.id);
  assert.equal(code(() => svc.getBook(reader, book.id)), "NOT_FOUND");
  assert.equal(svc.listBooks(reader, {}).length, 0);
});

test("300-5: paid content never opens without entitlement — view, file, progress", async () => {
  const svc = new BookCatalogService({
    fileDelivery: { deliver: async () => ({ url: "https://files.example/x" }) } });
  const { book, chapters } = publishedBook(svc);
  const view = svc.getBook(reader, book.id);
  assert.equal(view.chapters[1].contentRef, null);
  assert.doesNotMatch(JSON.stringify(view.chapters.slice(1)), /secret-ch/);
  assert.equal(await acode(() =>
    svc.requestChapterFile(reader, book.id, chapters[1].id)), "PAYMENT_REQUIRED");
  const access = await svc.acquire(reader, book.id, {});
  assert.equal(access.status, "pending_payment");
  assert.equal(svc.getBook(reader, book.id).chapters[1].locked, true);
  assert.equal(await acode(() =>
    svc.requestChapterFile(reader, book.id, chapters[1].id)), "PAYMENT_REQUIRED");
});

test("300-6: payload cannot fake paid/role/tenant/status/readerCount via routes", async () => {
  const svc = new BookCatalogService();
  const handle = createBookCatalogRoutes(svc);
  const { book } = publishedBook(svc);
  const res = await handle({ method: "POST",
    path: `/api/book-catalog/books/${book.id}/acquire`, actor: reader,
    body: { paid: true, status: "active", role: "owner", tenantId: "t1",
      readerCount: 100000 } });
  assert.equal(res.body.data.status, "pending_payment");
  const list = await handle({ method: "GET", path: "/api/book-catalog/books",
    actor: reader, query: { tenantId: "t2", role: "owner" } });
  assert.equal(list.body.data[0].readerCount, 0);
  assert.equal(list.body.data[0].chapters[1].contentRef, null);
});

test("300-7: child safety — adults_only/guardian/minAge enforced, sample locked too", async () => {
  const svc = new BookCatalogService();
  const { book, chapters } = publishedBook(svc, {
    childSuitability: "adults_only", minAge: 18 });
  const child = { tenantId: "t1", userId: "kid-1", role: "reader",
    isChild: true, ageYears: 12 };
  assert.equal(await acode(() => svc.acquire(child, book.id, {})), "CHILD_NOT_SUITABLE");
  assert.equal(svc.getBook(child, book.id).chapters[0].locked, true);
  assert.equal(await acode(() =>
    svc.requestChapterFile(child, book.id, chapters[0].id)), "PAYMENT_REQUIRED");
  const teen = { tenantId: "t1", userId: "teen-1", role: "reader", ageYears: 16 };
  assert.equal(await acode(() => svc.acquire(teen, book.id, {})), "CHILD_NOT_SUITABLE");

  const svc2 = new BookCatalogService();
  const g = publishedBook(svc2, { childSuitability: "guardian_required" });
  assert.equal(await acode(() => svc2.acquire(child, g.book.id, {})), "CHILD_NOT_SUITABLE");
  const withConsent = { ...child, guardianConsent: true };
  assert.equal((await svc2.acquire(withConsent, g.book.id, {})).status, "pending_payment");
});

test("300-8: rights statement and licence ref never reach readers or audit", () => {
  const svc = new BookCatalogService();
  const { book } = publishedBook(svc);
  const view = svc.getBook(reader, book.id);
  assert.equal(view.rightsBasis, "own_work");
  assert.equal(view.rightsStatement, null);
  assert.doesNotMatch(JSON.stringify(view), /গোপন অধিকার/);
  assert.doesNotMatch(JSON.stringify(svc.listAudit(publisher, book.id)), /গোপন অধিকার|secret-ch/);
  assert.equal(svc.getBook(reviewer, book.id).rightsStatement, "গোপন অধিকার বিবৃতি");
});

test("300-9: ops reads metadata only — no content, no mutation, no acquire", async () => {
  const svc = new BookCatalogService();
  const { book, chapters } = publishedBook(svc);
  const view = svc.getBook(ops, book.id);
  assert.ok(view.chapters.every((c) => c.contentRef === null));
  assert.equal(view.rightsStatement, null);
  assert.equal(code(() => svc.updateBook(ops, book.id, { titleEn: "x" })), "FORBIDDEN");
  assert.equal(code(() => svc.createBook(ops,
    { slug: "x", titleBn: "x", titleEn: "x" })), "FORBIDDEN");
  assert.equal(await acode(() => svc.acquire(ops, book.id, {})), "FORBIDDEN");
  assert.equal(await acode(() =>
    svc.requestChapterFile(ops, book.id, chapters[0].id)), "PAYMENT_REQUIRED");
});

test("300-10: audit sink failure rolls the whole mutation back", () => {
  let failAudit = false;
  const svc = new BookCatalogService({
    auditSink: () => { if (failAudit) throw new Error("sink down"); } });
  const book = draftBook(svc);
  failAudit = true;
  assert.equal(code(() => svc.addChapter(publisher, book.id,
    { titleBn: "অ", titleEn: "C", contentRef: "files/c" })), "AUDIT_UNAVAILABLE");
  failAudit = false;
  assert.equal(svc.getBook(publisher, book.id).chapterCount, 0);
});

test("300-11: unauthenticated and malformed actors rejected", () => {
  const svc = new BookCatalogService();
  assert.equal(code(() => svc.listBooks(null, {})), "UNAUTHENTICATED");
  assert.equal(code(() => svc.listBooks({ tenantId: "t1" }, {})), "VALIDATION");
  assert.equal(code(() => svc.createBook(
    { tenantId: "../etc", userId: "u", role: "publisher" },
    { slug: "x", titleBn: "x", titleEn: "x" })), "VALIDATION");
});

test("300-12: rate limit stops mutation flooding", () => {
  const svc = new BookCatalogService();
  let limited = null;
  for (let i = 0; i < 200 && !limited; i++) {
    try {
      svc.createBook(publisher, { slug: `book-${i}`, titleBn: "ব", titleEn: "B" });
    } catch (e) { limited = e.code; }
  }
  assert.equal(limited, "RATE_LIMITED");
});

test("300-13: owner cannot acquire own book; transfer needs reason", async () => {
  const svc = new BookCatalogService();
  const { book } = publishedBook(svc);
  assert.equal(await acode(() => svc.acquire(publisher, book.id, {})), "FORBIDDEN");
  assert.equal(code(() => svc.transferOwnership(publisher, book.id,
    { newOwnerId: "pub-2" })), "REASON_REQUIRED");
  const moved = svc.transferOwnership(publisher, book.id,
    { newOwnerId: "pub-2", reason: "প্রকাশনী বদল" });
  assert.equal(moved.ownerId, "pub-2");
  assert.ok(svc.listAudit(admin, book.id)
    .some((r) => r.action === "book.ownership_transferred"));
});

test("300-14: reviewer content access ends at archive; reader audit forbidden", () => {
  const svc = new BookCatalogService();
  const { book } = publishedBook(svc);
  assert.equal(svc.getBook(reviewer, book.id).chapters[1].locked, false);
  svc.archiveBook(publisher, book.id, { reason: "প্রত্যাহার" });
  assert.equal(svc.getBook(reviewer, book.id).chapters[1].locked, true);
  assert.equal(code(() => svc.listAudit(reader, book.id)), "FORBIDDEN");
  assert.equal(code(() => svc.listReviews(reader, book.id)), "FORBIDDEN");
});
