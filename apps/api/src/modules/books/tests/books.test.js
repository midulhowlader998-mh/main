import { test } from "node:test";
import assert from "node:assert/strict";
import { BooksService, BooksError, decideAccess, isValidIsbn13 } from "../index.js";

let clock = Date.parse("2026-12-20T00:00:00Z");
const svc = (opts = {}) => new BooksService({ now: () => clock, ...opts });
const owner = { userId: "author1" };
const reader = { userId: "reader1" };
const system = { role: "system" };
const code = (fn) => { try { fn(); } catch (e) {
  assert.ok(e instanceof BooksError, String(e)); return e.code; }
  assert.fail("expected throw"); };

const paidBook = (s, over = {}) => s.createBook({
  id: "b1", title: "বাংলা ব্যাকরণ", author: "A. Rahman", language: "bn",
  category: "grammar", tags: ["Bangla", "grammar"], priceMinor: 50000,
  currency: "BDT", status: "published", previewChapters: 1,
  chapters: [
    { id: "c1", title: "ভূমিকা", body: "x".repeat(100) },
    { id: "c2", title: "সন্ধি", body: "y".repeat(100) },
    { id: "c3", title: "সমাস", body: "z".repeat(100) },
  ], ...over }, owner);

test("catalog: metadata/TOC never leak chapter bodies; filters + search", () => {
  const s = svc(); paidBook(s);
  s.createBook({ id: "free1", title: "Free Poems", author: "B", status: "published",
    chapters: [{ id: "p1", title: "One", body: "poem" }] }, owner);
  const got = s.getBook("b1", reader);
  assert.equal(got.toc.length, 3);
  assert.equal(JSON.stringify(got).includes("xxxx"), false);
  assert.deepEqual(got.toc.map((t) => t.locked), [false, true, true]);
  assert.equal(got.access.reason, "locked");
  assert.equal(s.listBooks({ query: "ব্যাকরণ" }).total, 1);
  assert.equal(s.listBooks({ freeOnly: true }).total, 1);
  assert.equal(s.listBooks({ language: "bn" }).total, 1);
  assert.equal(s.listBooks({ sort: "priceAsc" }).books[0].id, "free1");
});

test("paid gate: preview free, locked chapter = PAYMENT_REQUIRED with price", () => {
  const s = svc(); paidBook(s);
  assert.equal(s.readChapter("b1", "c1", null).accessReason, "preview");
  let err; try { s.readChapter("b1", "c2", reader); } catch (e) { err = e; }
  assert.equal(err.code, "PAYMENT_REQUIRED");
  assert.deepEqual(err.details, { bookId: "b1", priceMinor: 50000,
    currency: "BDT", previewChapters: 1 });
  // A client claiming paid changes nothing — the flag is never read.
  assert.equal(code(() => s.readChapter("b1", "c2",
    { userId: "reader1", paid: true, role: "admin" })), "PAYMENT_REQUIRED");
  assert.equal(s.readChapter("b1", "c2", owner).accessReason, "owner");
});

test("entitlement: only system/admin grants; purchase needs sourceRef; idempotent", () => {
  const s = svc(); paidBook(s);
  assert.equal(code(() => s.grantEntitlement(
    { userId: "reader1", bookId: "b1", source: "purchase", sourceRef: "pay_1" },
    reader)), "FORBIDDEN");
  assert.equal(code(() => s.grantEntitlement(
    { userId: "reader1", bookId: "b1", source: "purchase" }, system)), "INVALID_BOOK");
  const e1 = s.grantEntitlement({ userId: "reader1", bookId: "b1",
    source: "purchase", sourceRef: "pay_1" }, system);
  const e2 = s.grantEntitlement({ userId: "reader1", bookId: "b1",
    source: "purchase", sourceRef: "pay_1" }, system); // webhook replay
  assert.equal(e2.id, e1.id); assert.equal(e2.duplicate, true);
  assert.equal(code(() => s.grantEntitlement({ userId: "other", bookId: "b1",
    source: "purchase", sourceRef: "pay_1" }, system)), "CONFLICT");
  assert.equal(s.readChapter("b1", "c3", reader).accessReason, "entitlement");
  assert.equal(s.getBook("b1", reader).access.canReadFull, true);
});

test("revoke (refund) re-locks; replayed grant does not resurrect it", () => {
  const s = svc(); paidBook(s);
  const e = s.grantEntitlement({ userId: "reader1", bookId: "b1",
    source: "purchase", sourceRef: "pay_9" }, system);
  s.revokeEntitlement(e.id, system, { reason: "refund" });
  assert.equal(code(() => s.readChapter("b1", "c2", reader)), "PAYMENT_REQUIRED");
  const replay = s.grantEntitlement({ userId: "reader1", bookId: "b1",
    source: "purchase", sourceRef: "pay_9" }, system);
  assert.equal(replay.duplicate, true); assert.ok(replay.revokedAt);
  assert.equal(code(() => s.readChapter("b1", "c2", reader)), "PAYMENT_REQUIRED");
  assert.equal(s.listEntitlements("reader1", reader)[0].active, false);
  assert.equal(code(() => s.listEntitlements("reader1", { userId: "spy" })), "FORBIDDEN");
});

test("expiring entitlement (subscription) locks again after expiry", () => {
  const s = svc(); paidBook(s);
  s.grantEntitlement({ userId: "reader1", bookId: "b1", source: "subscription",
    sourceRef: "sub_1", expiresAt: "2026-12-21T00:00:00Z" }, system);
  assert.equal(s.readChapter("b1", "c2", reader).accessReason, "entitlement");
  clock = Date.parse("2026-12-22T00:00:00Z");
  try { assert.equal(code(() => s.readChapter("b1", "c2", reader)), "PAYMENT_REQUIRED"); }
  finally { clock = Date.parse("2026-12-20T00:00:00Z"); }
});

test("free book readable by anonymous; draft/archived/tenant hidden as NOT_FOUND", () => {
  const s = svc();
  s.createBook({ id: "f", title: "Free", author: "B", status: "published",
    chapters: [{ id: "c", title: "C", body: "hi" }] }, owner);
  assert.equal(s.readChapter("f", "c", null).accessReason, "free");
  paidBook(s, { id: "d", status: "draft" });
  assert.equal(code(() => s.getBook("d", reader)), "NOT_FOUND");
  assert.equal(s.getBook("d", owner).status, "draft");
  paidBook(s, { id: "t", visibility: "tenant", tenantId: "school1" });
  assert.equal(code(() => s.getBook("t", { userId: "r", tenantId: "school2" })), "NOT_FOUND");
  assert.equal(s.getBook("t", { userId: "r", tenantId: "school1" }).id, "t");
  assert.equal(s.listBooks({ viewer: reader }).books.some((b) => b.id === "d"), false);
});

test("validation: paid needs currency, ISBN-13 checksum, owner-only edits", () => {
  const s = svc();
  assert.equal(code(() => paidBook(s, { currency: null })), "INVALID_BOOK");
  assert.equal(isValidIsbn13("978-0-13-468599-1"), true);
  assert.equal(isValidIsbn13("978-0-13-468599-2"), false);
  assert.equal(code(() => paidBook(s, { isbn13: "9780134685992" })), "INVALID_BOOK");
  paidBook(s, { isbn13: "978-0-13-468599-1" });
  assert.equal(s.getBook("b1", reader).isbn13, "9780134685991");
  assert.equal(code(() => s.updateBook("b1", { priceMinor: 1 }, reader)), "FORBIDDEN");
  assert.equal(code(() => s.updateBook("b1", { ownerId: "x" }, owner)), "INVALID_BOOK");
  assert.equal(code(() => s.addChapter("b1", { id: "c9", title: "X", body: "b" },
    reader)), "FORBIDDEN");
  // Price rise does not revoke an existing buyer.
  s.grantEntitlement({ userId: "reader1", bookId: "b1", source: "purchase",
    sourceRef: "p1" }, system);
  s.updateBook("b1", { priceMinor: 90000 }, owner);
  assert.equal(s.readChapter("b1", "c2", reader).accessReason, "entitlement");
});

test("progress: computed from offsets, furthest monotonic, completion, locked rejected", () => {
  const s = svc(); paidBook(s);
  assert.equal(s.getProgress("b1", reader), null); // not started: honest null
  assert.equal(code(() => s.updateProgress(
    { bookId: "b1", chapterId: "c2", positionChars: 0 }, reader)), "PAYMENT_REQUIRED");
  let p = s.updateProgress({ bookId: "b1", chapterId: "c1", positionChars: 100,
    percent: 100 }, reader); // client percent ignored
  assert.equal(p.currentPercent, 33.33); assert.equal(p.completed, false);
  s.grantEntitlement({ userId: "reader1", bookId: "b1", source: "purchase",
    sourceRef: "p1" }, system);
  p = s.updateProgress({ bookId: "b1", chapterId: "c3", positionChars: 100,
    readingSecondsDelta: 600 }, reader);
  assert.equal(p.currentPercent, 100); assert.equal(p.completed, true);
  assert.ok(p.completedAt); assert.equal(p.readingSeconds, 600);
  p = s.updateProgress({ bookId: "b1", chapterId: "c1", positionChars: 0 }, reader);
  assert.equal(p.currentPercent, 0);
  assert.equal(p.furthestPercent, 100); // re-reading never un-finishes
  assert.equal(p.completed, true);
  assert.equal(code(() => s.updateProgress({ bookId: "b1", chapterId: "c1",
    positionChars: 101 }, reader)), "INVALID_PROGRESS");
  assert.equal(code(() => s.updateProgress({ bookId: "b1", chapterId: "c1",
    readingSecondsDelta: 99999 }, reader)), "INVALID_PROGRESS");
  assert.equal(s.continueReading(reader).length, 0); // completed excluded
  assert.equal(s.continueReading(reader, { includeCompleted: true }).length, 1);
});

test("bookmarks: access-checked, deduped, owner-only removal", () => {
  const s = svc(); paidBook(s);
  assert.equal(code(() => s.addBookmark(
    { bookId: "b1", chapterId: "c2", positionChars: 5 }, reader)), "PAYMENT_REQUIRED");
  const b1 = s.addBookmark({ bookId: "b1", chapterId: "c1", positionChars: 10,
    note: "important" }, reader);
  const dup = s.addBookmark({ bookId: "b1", chapterId: "c1", positionChars: 10 }, reader);
  assert.equal(dup.id, b1.id); assert.equal(dup.duplicate, true);
  assert.equal(s.listBookmarks(reader, { bookId: "b1" }).length, 1);
  assert.equal(code(() => s.removeBookmark(b1.id, { userId: "spy" })), "NOT_FOUND");
  assert.equal(s.removeBookmark(b1.id, reader), true);
  assert.equal(s.listBookmarks(reader).length, 0);
});

test("library shelf: entitled + saved + in-progress union with honest flags", () => {
  const s = svc(); paidBook(s);
  s.createBook({ id: "f", title: "Free", author: "B", status: "published",
    chapters: [{ id: "c", title: "C", body: "hi" }] }, owner);
  s.saveToLibrary("f", reader);
  s.grantEntitlement({ userId: "reader1", bookId: "b1", source: "promo",
    sourceRef: "promo1" }, { role: "admin" });
  s.updateProgress({ bookId: "b1", chapterId: "c2", positionChars: 50 }, reader);
  const lib = s.listLibrary(reader);
  assert.equal(lib.length, 2);
  const paid = lib.find((x) => x.bookId === "b1");
  assert.equal(paid.entitled, true); assert.equal(paid.saved, false);
  assert.equal(paid.progress.currentPercent, 50);
  assert.equal(lib.find((x) => x.bookId === "f").saved, true);
  s.archiveBook("f", owner);
  assert.equal(s.listLibrary(reader).find((x) => x.bookId === "f").book, null);
});

test("kill switch: global + per-tenant; takedown/refund/deletion still work", () => {
  const s = svc(); paidBook(s);
  const e = s.grantEntitlement({ userId: "reader1", bookId: "b1",
    source: "purchase", sourceRef: "p1" }, system);
  s.updateProgress({ bookId: "b1", chapterId: "c1", positionChars: 10 }, reader);
  const bm = s.addBookmark({ bookId: "b1", chapterId: "c1", positionChars: 1 }, reader);
  s.setKillSwitch(true);
  assert.equal(s.isEnabled(), false);
  assert.equal(code(() => s.listBooks({})), "BOOKS_DISABLED"); // not fake-empty
  assert.equal(code(() => s.readChapter("b1", "c1", reader)), "BOOKS_DISABLED");
  assert.equal(code(() => s.grantEntitlement({ userId: "x", bookId: "b1",
    source: "promo" }, system)), "BOOKS_DISABLED");
  assert.ok(s.revokeEntitlement(e.id, system, { reason: "refund" }).revokedAt);
  assert.equal(s.removeBookmark(bm.id, reader), true);
  assert.deepEqual(s.deleteUserData("reader1"),
    { progress: 1, bookmarks: 0, saves: 0, entitlementsRetained: 1 });
  assert.equal(s.archiveBook("b1", owner).status, "archived");
  s.setKillSwitch(false);
  assert.equal(s.isEnabled(), true);

  const s2 = svc();
  paidBook(s2, { id: "tb", visibility: "tenant", tenantId: "school1" });
  s2.setKillSwitch(true, { tenantId: "school1" });
  assert.equal(code(() => s2.getBook("tb", { userId: "r", tenantId: "school1" })),
    "BOOKS_DISABLED");
  assert.equal(s2.isEnabled("school2"), true);
});

test("decideAccess pure gate: unknown/draft states fail closed", () => {
  const book = { ownerId: "o", status: "published", visibility: "public",
    tenantId: null, priceMinor: 100, previewChapters: 1 };
  assert.equal(decideAccess({ book, chapterIndex: 0 }).reason, "preview");
  assert.equal(decideAccess({ book, chapterIndex: 5 }).canReadChapter, false);
  assert.equal(decideAccess({ book: { ...book, status: "archived" },
    viewer: { userId: "x" } }).visible, false);
  assert.equal(decideAccess({ book, viewer: { userId: "x" },
    entitlement: { revokedAt: "2026-01-01", expiresAt: null } }).canReadFull, false);
});
