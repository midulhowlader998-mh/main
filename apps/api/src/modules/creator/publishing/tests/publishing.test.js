// QA tests (steps 411-414): main flow, rights/review gate,
// scheduled honest state, takedown/appeal, edge cases, screen/API
// agreement, bn/en.
import { test } from "node:test";
import assert from "node:assert/strict";
import { PublishingService, createPublishingRoutes,
  screenForPublication, screenForPublications } from "../index.js";

const creator = { tenantId: "t1", userId: "c1", role: "creator" };
const creator2 = { tenantId: "t1", userId: "c2", role: "creator" };
const reviewer = { tenantId: "t1", userId: "rev1", role: "publication_reviewer" };
const reviewer2 = { tenantId: "t1", userId: "rev2", role: "publication_reviewer" };
const buyer = { tenantId: "t1", userId: "b1", role: "buyer" };
const guest = { tenantId: "t1", userId: "g1", role: "guest" };
const ops = { tenantId: "t1", userId: "ops1", role: "ops", isOps: true };
const ops2 = { tenantId: "t1", userId: "ops2", role: "ops", isOps: true };

let n = 0;
function draft(svc, over = {}) {
  n += 1;
  return svc.createPublication(creator, {
    slug: `pub-${n}`, titleBn: `প্রকাশনা ${n}`, titleEn: `Publication ${n}`,
    descriptionBn: "বিবরণ", descriptionEn: "Description",
    kind: "ebook", category: "education", bodyText: "মূল পাঠ",
    priceMinor: 30000, currency: "BDT", creatorShareBps: 7000,
    licenceTermsBn: "ব্যক্তিগত ব্যবহার", licenceTermsEn: "Personal use",
    audience: "all_ages", rightsBasis: "own_work",
    rightsStatement: "নিজের তৈরি", ...over,
  });
}
function published(svc, over = {}) {
  const p = draft(svc, over);
  svc.submit(creator, p.id);
  return svc.review(reviewer, p.id, { decision: "approve" });
}
const code = (fn) => {
  try { fn(); } catch (e) { return e.code; }
  throw new Error("expected throw");
};
const acode = async (fn) => {
  try { await fn(); } catch (e) { return e.code; }
  throw new Error("expected throw");
};

test("main flow: draft -> submit -> non-owner approve -> published", () => {
  const svc = new PublishingService();
  const p = published(svc);
  assert.equal(p.status, "published");
  assert.equal(p.liveVersionNo, 1);
  const seen = svc.getBySlug(buyer, p.slug);
  assert.equal(seen.priceMinor, 30000);
  assert.equal(seen.rightsStatement, undefined);
  assert.equal(seen.fileRef, undefined);
  assert.equal(seen.creatorShareBps, undefined);
  assert.equal(seen.salesCount, undefined);
  assert.equal(svc.listVersions(creator, p.id).length, 1);
  assert.equal(svc.listReviews(creator, p.id)[0].decision, "approve");
  assert.equal(svc.searchPublic(guest, "Publication").length, 1);
});

test("gate: incomplete submit lists every missing field", () => {
  const svc = new PublishingService();
  const p = svc.createPublication(creator, {
    slug: "bare", titleBn: "খালি", titleEn: "Bare",
  });
  const c = svc.completeness(creator, p.id);
  assert.equal(c.complete, false);
  for (const f of ["descriptionBn", "kind", "content", "price",
    "creatorShareBps", "rightsBasis", "rightsStatement", "audience"])
    assert.ok(c.missing.includes(f), f);
  let extra;
  try { svc.submit(creator, p.id); } catch (e) { extra = e.extra; }
  assert.ok(extra.missing.length >= 8);
  assert.equal(svc.getPublication(creator, p.id).status, "draft");
});

test("rights declaration: licensed without licenceRef cannot submit", () => {
  const svc = new PublishingService();
  const p = draft(svc, { rightsBasis: "licensed" });
  assert.deepEqual(svc.completeness(creator, p.id).missing, ["licenceRef"]);
  assert.equal(code(() => svc.submit(creator, p.id)), "PUBLISH_GATE_FAILED");
  svc.updatePublication(creator, p.id, { licenceRef: "licence/doc-1" });
  svc.submit(creator, p.id);
  const seen = svc.getPublication(reviewer, p.id);
  assert.equal(seen.rightsBasis, "licensed");
  assert.equal(seen.rightsStatement, "নিজের তৈরি");
});

test("non-owner review gate: self-review forbidden even for admin role", () => {
  const svc = new PublishingService();
  const adminCreator = { tenantId: "t1", userId: "c1", role: "owner" };
  const p = draft(svc);
  svc.submit(creator, p.id);
  assert.equal(code(() => svc.review(adminCreator, p.id,
    { decision: "approve" })), "SELF_REVIEW_FORBIDDEN");
  assert.equal(code(() => svc.review(buyer, p.id,
    { decision: "approve" })), "FORBIDDEN");
  assert.equal(code(() => svc.claimReview(creator, p.id)),
    "SELF_REVIEW_FORBIDDEN");
  // No direct publish around review.
  assert.equal(code(() => svc.publishNow(creator, p.id)), "INVALID_TRANSITION");
});

test("changes requested needs reason code + reason; resubmit is a new version", () => {
  const svc = new PublishingService();
  const p = draft(svc);
  svc.submit(creator, p.id);
  assert.equal(code(() => svc.review(reviewer, p.id,
    { decision: "request_changes", reasonCode: "quality" })),
    "REASON_REQUIRED");
  const back = svc.review(reviewer, p.id, {
    decision: "request_changes", reasonCode: "quality", reason: "আরো স্পষ্ট করুন",
  });
  assert.equal(back.status, "changes_requested");
  svc.updatePublication(creator, p.id, { descriptionEn: "Clearer description" });
  svc.submit(creator, p.id);
  const done = svc.review(reviewer, p.id, { decision: "approve" });
  assert.equal(done.status, "published");
  assert.equal(done.liveVersionNo, 2);
  const diff = svc.versionDiff(creator, p.id, 2);
  assert.deepEqual(diff.changedFields, ["descriptionEn"]);
});

test("reviewer claim: only the claimant decides", () => {
  const svc = new PublishingService();
  const p = draft(svc);
  svc.submit(creator, p.id);
  svc.claimReview(reviewer, p.id);
  assert.equal(code(() => svc.review(reviewer2, p.id,
    { decision: "approve" })), "FORBIDDEN");
  assert.equal(svc.review(reviewer, p.id, { decision: "approve" }).status,
    "published");
  // Review queue excludes own work and decided work.
  assert.equal(svc.listPublications(reviewer, { reviewQueue: true }).length, 0);
});

test("submitted snapshot is immutable under the reviewer", () => {
  const svc = new PublishingService();
  const p = draft(svc);
  svc.submit(creator, p.id);
  assert.equal(code(() => svc.updatePublication(creator, p.id,
    { priceMinor: 1 })), "PUBLICATION_LOCKED");
  svc.review(reviewer, p.id, { decision: "approve" });
  assert.equal(svc.getBySlug(buyer, p.slug).priceMinor, 30000);
});

test("scheduled publish is honest: approved, not live, not searchable", () => {
  let now = 1_000_000;
  const svc = new PublishingService({ now: () => now });
  const p = draft(svc);
  svc.submit(creator, p.id,
    { scheduledAt: new Date(now + 60_000).toISOString() });
  const approved = svc.review(reviewer, p.id, { decision: "approve" });
  assert.equal(approved.status, "scheduled");
  assert.equal(approved.liveVersionNo, null);
  assert.equal(code(() => svc.getBySlug(buyer, p.slug)), "NOT_FOUND");
  assert.equal(svc.listPublications(guest).length, 0);
  assert.equal(svc.searchPublic(guest, "Publication").length, 0);
  // Not due yet: publish-due reports the skip, publishes nothing.
  assert.deepEqual(svc.publishDue(ops), { published: 0, skipped: 1 });
  assert.equal(svc.getPublication(creator, p.id).status, "scheduled");
  now += 61_000;
  assert.deepEqual(svc.publishDue(ops), { published: 1, skipped: 0 });
  assert.equal(svc.getBySlug(buyer, p.slug).status, "published");
  assert.equal(code(() => svc.publishDue(creator)), "FORBIDDEN");
});

test("cancel schedule returns to approved; owner then publishes", () => {
  const svc = new PublishingService();
  const p = draft(svc);
  svc.submit(creator, p.id,
    { scheduledAt: new Date(Date.now() + 3_600_000).toISOString() });
  svc.review(reviewer, p.id, { decision: "approve" });
  const cancelled = svc.cancelSchedule(creator, p.id);
  assert.equal(cancelled.status, "approved");
  assert.equal(code(() => svc.getBySlug(buyer, p.slug)), "NOT_FOUND");
  assert.equal(svc.publishNow(creator, p.id).status, "published");
});

test("revision behind live version: old stays public until approved", () => {
  const svc = new PublishingService();
  const p = published(svc);
  svc.updatePublication(creator, p.id, { priceMinor: 45000 });
  svc.submit(creator, p.id);
  const during = svc.getBySlug(buyer, p.slug);
  assert.equal(during.status, "published");
  assert.equal(during.priceMinor, 30000); // live snapshot, not working copy
  svc.review(reviewer, p.id, { decision: "approve" });
  assert.equal(svc.getBySlug(buyer, p.slug).priceMinor, 45000);
  assert.equal(svc.listVersions(creator, p.id).length, 2);
});

test("typo correction inside limit; larger change needs review", () => {
  const svc = new PublishingService();
  const p = published(svc);
  const fixed = svc.correctTypo(creator, p.id,
    { descriptionEn: "Description." });
  assert.equal(fixed.liveVersionNo, 2);
  assert.equal(svc.listVersions(creator, p.id)[1].kind, "minor_correction");
  assert.equal(code(() => svc.correctTypo(creator, p.id, {
    descriptionEn: "A completely different and much longer description text",
  })), "VALIDATION");
  assert.equal(code(() => svc.correctTypo(creator, p.id,
    { priceMinor: 1 })), "VALIDATION");
});

test("typo correction cannot smuggle an unreviewed working-copy revision", () => {
  const svc = new PublishingService();
  const p = published(svc);
  svc.updatePublication(creator, p.id, { priceMinor: 99900 });
  svc.correctTypo(creator, p.id, { descriptionEn: "Description!" });
  assert.equal(svc.getBySlug(buyer, p.slug).priceMinor, 30000);
});

test("takedown removes public/search; appeal restores to approved only", () => {
  const svc = new PublishingService();
  const p = published(svc);
  assert.equal(code(() => svc.takedown(reviewer, p.id,
    { reasonCode: "policy_violation", reason: "x" })), "FORBIDDEN");
  const down = svc.takedown(ops, p.id,
    { reasonCode: "policy_violation", reason: "নীতিভঙ্গ" });
  assert.equal(down.status, "taken_down");
  assert.equal(code(() => svc.getBySlug(buyer, p.slug)), "NOT_FOUND");
  assert.equal(svc.searchPublic(guest, "Publication").length, 0);
  assert.equal(code(() => svc.withdraw(creator, p.id)), "INVALID_TRANSITION");
  const appeal = svc.appeal(creator, p.id, { statement: "ভুল হয়েছে" });
  assert.equal(appeal.status, "pending");
  assert.equal(code(() => svc.appeal(creator, p.id,
    { statement: "আবার" })), "APPEAL_PENDING");
  // The takedown actor does not judge the appeal.
  assert.equal(code(() => svc.decideAppeal(ops, p.id,
    { decision: "uphold", reason: "ঠিক" })), "FORBIDDEN");
  const restored = svc.decideAppeal(ops2, p.id,
    { decision: "uphold", reason: "আপিল সঠিক" });
  assert.equal(restored.status, "approved");
  assert.equal(code(() => svc.getBySlug(buyer, p.slug)), "NOT_FOUND");
  assert.equal(svc.publishNow(creator, p.id).status, "published");
  assert.equal(svc.listAppeals(creator, p.id)[0].status, "upheld");
});

test("appeal rejected keeps takedown; history stays readable", () => {
  const svc = new PublishingService();
  const p = published(svc);
  svc.takedown(ops, p.id, { reasonCode: "fraud", reason: "প্রতারণা" });
  svc.appeal(creator, p.id, { statement: "না" });
  const after = svc.decideAppeal(ops2, p.id,
    { decision: "reject", reason: "প্রমাণ আছে" });
  assert.equal(after.status, "taken_down");
  assert.ok(svc.listAudit(creator, p.id).length >= 4);
  assert.equal(svc.listVersions(creator, p.id).length, 1);
});

test("suspend keeps existing buyers, blocks new; reinstate re-reviews", async () => {
  const svc = new PublishingService({
    entitlements: { check: async () => true },
  });
  const p = published(svc);
  svc.suspend(reviewer, p.id, { reason: "যাচাই চলছে" });
  assert.equal(code(() => svc.getBySlug(buyer, p.slug)), "NOT_FOUND");
  assert.equal(await acode(() => svc.checkBuyerAccess(buyer, p.id)),
    "NOT_AVAILABLE");
  const existing = await svc.checkBuyerAccess(buyer, p.id,
    { purchasedVersionNo: 1 });
  assert.equal(existing.access, "existing_buyer");
  assert.equal(existing.terms.priceMinor, 30000);
  assert.equal(existing.terms.creatorShareBps, 7000);
  assert.equal(existing.terms.platformShareBps, 3000);
  const back = svc.reinstate(reviewer, p.id);
  assert.equal(back.status, "in_review");
  assert.equal(svc.review(reviewer, p.id, { decision: "approve" }).status,
    "published");
});

test("rights takedown revokes existing buyers too", async () => {
  const svc = new PublishingService({
    entitlements: { check: async () => true },
  });
  const p = published(svc);
  svc.takedown(ops, p.id, { reasonCode: "rights_violation", reason: "অন্যের কাজ" });
  assert.equal(await acode(() => svc.checkBuyerAccess(buyer, p.id,
    { purchasedVersionNo: 1 })), "ACCESS_REVOKED");
});

test("claimed purchase is verified by the entitlement port, never trusted", async () => {
  const unbound = new PublishingService();
  const p1 = published(unbound);
  assert.equal(await acode(() => unbound.checkBuyerAccess(buyer, p1.id,
    { purchasedVersionNo: 1 })), "ENTITLEMENT_UNAVAILABLE");
  const denying = new PublishingService({
    entitlements: { check: async () => false },
  });
  const p2 = published(denying);
  assert.equal(await acode(() => denying.checkBuyerAccess(buyer, p2.id,
    { purchasedVersionNo: 1 })), "NO_ACCESS");
  assert.equal(await acode(() => denying.checkBuyerAccess(buyer, p2.id)),
    "NO_ACCESS");
});

test("file port unbound is an honest 503; bound port returns token only", async () => {
  const svc = new PublishingService({
    entitlements: { check: async () => true },
  });
  const p = published(svc, { bodyText: null, fileRef: "files/book-1" });
  let err;
  try { await svc.requestFileDelivery(buyer, p.id); } catch (e) { err = e; }
  assert.equal(err.code, "FILE_DELIVERY_BLOCKED");
  assert.equal(err.status, 503);
  const bound = new PublishingService({
    entitlements: { check: async () => true },
    fileDelivery: { issue: async () => ({ token: "tok-1", url: "https://x/y" }) },
  });
  const p2 = published(bound, { bodyText: null, fileRef: "files/book-2" });
  const issued = await bound.requestFileDelivery(buyer, p2.id);
  assert.deepEqual(issued, { delivery: "file", token: "tok-1" });
});

test("free body delivery; paid body needs entitlement", async () => {
  const svc = new PublishingService();
  const free = published(svc, { priceMinor: 0, isFree: true });
  const got = await svc.requestFileDelivery(guest, free.id);
  assert.equal(got.bodyText, "মূল পাঠ");
  const paid = published(svc);
  assert.equal(await acode(() => svc.requestFileDelivery(buyer, paid.id)),
    "ENTITLEMENT_UNAVAILABLE");
});

test("withdraw ends public visibility, keeps history, slug not recycled", () => {
  const svc = new PublishingService();
  const p = published(svc);
  svc.withdraw(creator, p.id, { reason: "বন্ধ" });
  assert.equal(code(() => svc.getBySlug(buyer, p.slug)), "NOT_FOUND");
  assert.equal(svc.listVersions(creator, p.id).length, 1);
  assert.equal(code(() => draft(svc, { slug: p.slug })), "DUPLICATE_SLUG");
});

test("duplicates: slug, own title, file ref; idempotent create/submit", () => {
  const svc = new PublishingService();
  const p = draft(svc, { bodyText: null, fileRef: "files/a" });
  assert.equal(code(() => draft(svc, { slug: p.slug })), "DUPLICATE_SLUG");
  assert.equal(code(() => draft(svc, { titleEn: p.titleEn })),
    "DUPLICATE_TITLE");
  const other = svc.createPublication(creator2, {
    slug: "other-1", titleBn: "অন্য", titleEn: "Other",
  });
  assert.equal(code(() => svc.updatePublication(creator2, other.id,
    { fileRef: "files/a" })), "DUPLICATE_FILE");
  const a = svc.createPublication(creator, {
    slug: "idem-1", titleBn: "এক", titleEn: "One", idempotencyKey: "k1",
  });
  const b = svc.createPublication(creator, {
    slug: "idem-1", titleBn: "এক", titleEn: "One", idempotencyKey: "k1",
  });
  assert.equal(b.id, a.id);
  assert.equal(b.duplicate, true);
  assert.equal(code(() => svc.createPublication(creator, {
    slug: "idem-2", titleBn: "দুই", titleEn: "Two", idempotencyKey: "k1",
  })), "IDEMPOTENCY_CONFLICT");
});

test("fake fields and bad money are rejected, never stored", () => {
  const svc = new PublishingService();
  assert.equal(code(() => draft(svc, { salesCount: 10 })), "VALIDATION");
  assert.equal(code(() => draft(svc, { rating: 5 })), "VALIDATION");
  assert.equal(code(() => draft(svc, { priceMinor: -1 })), "VALIDATION");
  assert.equal(code(() => draft(svc, { priceMinor: 10.5 })), "VALIDATION");
  assert.equal(code(() => draft(svc, { priceMinor: 0 })), "VALIDATION");
  assert.equal(code(() => draft(svc, { creatorShareBps: 10001 })),
    "VALIDATION");
  assert.equal(code(() => draft(svc,
    { fileRef: "https://evil.example/x" })), "VALIDATION");
});

test("routes + screens bn/en agree with API state", async () => {
  const svc = new PublishingService();
  const handle = createPublishingRoutes(svc);
  const created = await handle({ method: "POST", path: "/api/publications",
    actor: creator, body: {
      slug: "route-1", titleBn: "পথ", titleEn: "Route",
      descriptionBn: "বিবরণ", descriptionEn: "Description",
      kind: "course", category: "education", bodyText: "পাঠ",
      priceMinor: 0, isFree: true, creatorShareBps: 8000,
      licenceTermsBn: "শর্ত", licenceTermsEn: "Terms",
      audience: "all_ages", rightsBasis: "own_work",
      rightsStatement: "নিজের", role: "ops", tenantId: "evil",
      status: "published",
    } });
  assert.equal(created.status, 201);
  assert.equal(created.body.data.status, "draft"); // payload status dropped
  const id = created.body.data.id;
  await handle({ method: "POST", path: `/api/publications/${id}/submit`,
    actor: creator, body: {} });
  const reviewed = await handle({ method: "POST",
    path: `/api/publications/${id}/review`, actor: reviewer,
    body: { decision: "approve" } });
  assert.equal(reviewed.body.data.status, "published");
  const pub = await handle({ method: "GET", path: "/api/publications/route-1",
    actor: guest });
  assert.equal(pub.status, 200);
  const bn = screenForPublication(pub.body.data, "bn");
  const en = screenForPublication(pub.body.data, "en");
  assert.ok(bn.includes("প্রকাশিত") && bn.includes("বিনামূল্যে"));
  assert.ok(en.includes("Published") && en.includes("Free"));
  assert.ok(screenForPublications([], "bn").includes("এখনো কোনো প্রকাশনা নেই"));
  assert.ok(screenForPublications([], "en").includes("No publications yet"));
  const missing = await handle({ method: "GET",
    path: "/api/publications/nope", actor: guest });
  assert.equal(missing.status, 404);
  assert.ok(missing.body.error.message.bn && missing.body.error.message.en);
  const wrong = await handle({ method: "DELETE", path: "/api/publications",
    actor: creator });
  assert.equal(wrong.status, 405);
});

test("audit sink failure rolls the whole mutation back", () => {
  const svc = new PublishingService({
    auditSink: () => { throw new Error("down"); },
  });
  assert.equal(code(() => draft(svc)), "AUDIT_UNAVAILABLE");
  assert.equal(svc.listPublications(creator, { mine: true }).length, 0);
});
