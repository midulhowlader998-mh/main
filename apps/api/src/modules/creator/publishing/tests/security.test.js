// Security tests (step 415): tenant isolation, draft/in-review
// invisibility, file-reference and rights-statement non-leakage,
// reviewer power bounded to the tenant, scheduled/suspended/
// taken-down absence from public surfaces, bn/en error shape.
import { test } from "node:test";
import assert from "node:assert/strict";
import { PublishingService, createPublishingRoutes,
  screenForPublication, screenForReviewQueue } from "../index.js";

const creator = { tenantId: "t1", userId: "c1", role: "creator" };
const otherCreator = { tenantId: "t1", userId: "c2", role: "creator" };
const reviewer = { tenantId: "t1", userId: "rev1", role: "publication_reviewer" };
const buyer = { tenantId: "t1", userId: "b1", role: "buyer" };
const guest = { tenantId: "t1", userId: "g1", role: "guest" };
const ops = { tenantId: "t1", userId: "ops1", role: "ops", isOps: true };
// Same user ids, different tenant: power must not cross.
const xCreator = { tenantId: "t2", userId: "c1", role: "creator" };
const xReviewer = { tenantId: "t2", userId: "rev1", role: "publication_reviewer" };
const xOps = { tenantId: "t2", userId: "ops1", role: "ops", isOps: true };
const xGuest = { tenantId: "t2", userId: "g1", role: "guest" };

let n = 0;
function draft(svc, over = {}) {
  n += 1;
  return svc.createPublication(creator, {
    slug: `sec-${n}`, titleBn: `গোপন ${n}`, titleEn: `Secret ${n}`,
    descriptionBn: "বিবরণ", descriptionEn: "Description",
    kind: "ebook", category: "education", bodyText: "গোপন পাঠ",
    fileRef: `files/secret-${n}`,
    priceMinor: 30000, currency: "BDT", creatorShareBps: 7000,
    licenceTermsBn: "শর্ত", licenceTermsEn: "Terms",
    audience: "all_ages", rightsBasis: "own_work",
    rightsStatement: "গোপন অধিকার বিবৃতি", ...over,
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

test("tenant isolation: every cross-tenant path reads as absent", async () => {
  const svc = new PublishingService();
  const p = published(svc);
  for (const actor of [xGuest, xCreator, xReviewer, xOps]) {
    assert.equal(code(() => svc.getPublication(actor, p.id)), "NOT_FOUND");
    assert.equal(code(() => svc.getBySlug(actor, p.slug)), "NOT_FOUND");
  }
  assert.equal(svc.listPublications(xGuest).length, 0);
  assert.equal(svc.searchPublic(xGuest, "Secret").length, 0);
  assert.equal(code(() => svc.review(xReviewer, p.id,
    { decision: "approve" })), "NOT_FOUND");
  assert.equal(code(() => svc.takedown(xOps, p.id,
    { reasonCode: "fraud", reason: "x" })), "NOT_FOUND");
  assert.equal(code(() => svc.updatePublication(xCreator, p.id,
    { titleEn: "Hijack" })), "NOT_FOUND");
  assert.deepEqual(svc.publishDue(xOps), { published: 0, skipped: 0 });
  // Same slug is free in the other tenant, and stays separate.
  const q = svc.createPublication(xCreator, {
    slug: p.slug, titleBn: "অন্য", titleEn: "Other tenant",
  });
  assert.notEqual(q.id, p.id);
  assert.equal(svc.getBySlug(buyer, p.slug).titleEn, p.titleEn);
});

test("draft and in-review work is invisible to public and other creators", () => {
  const svc = new PublishingService();
  const p = draft(svc);
  for (const actor of [guest, buyer, otherCreator, reviewer])
    assert.equal(code(() => svc.getBySlug(actor, p.slug)), "NOT_FOUND");
  svc.submit(creator, p.id);
  for (const actor of [guest, buyer, otherCreator])
    assert.equal(code(() => svc.getBySlug(actor, p.slug)), "NOT_FOUND");
  assert.equal(svc.listPublications(guest).length, 0);
  assert.equal(svc.searchPublic(guest, "Secret").length, 0);
  // Reviewer sees it only through the queue relation.
  assert.equal(svc.getPublication(reviewer, p.id).status, "in_review");
  assert.equal(svc.listPublications(reviewer,
    { reviewQueue: true }).length, 1);
  assert.equal(code(() => svc.listPublications(buyer,
    { reviewQueue: true })), "FORBIDDEN");
});

test("file reference and rights statement leak through no view/screen/diff", async () => {
  const svc = new PublishingService({
    entitlements: { check: async () => true },
  });
  const p = published(svc);
  const views = [
    svc.getBySlug(guest, p.slug), svc.getPublication(creator, p.id),
    svc.getPublication(reviewer, p.id), svc.getPublication(ops, p.id),
    ...svc.listPublications(guest),
    ...svc.listVersions(creator, p.id),
    svc.versionDiff(creator, p.id, 1),
  ];
  const blob = JSON.stringify(views);
  assert.ok(!blob.includes("files/secret"), "fileRef leaked");
  assert.ok(!JSON.stringify(svc.getBySlug(guest, p.slug))
    .includes("গোপন অধিকার"), "rights statement leaked to public");
  assert.ok(!JSON.stringify(svc.getBySlug(guest, p.slug))
    .includes("গোপন পাঠ"), "paid body leaked to public");
  const html = screenForPublication(svc.getPublication(creator, p.id), "bn") +
    screenForReviewQueue([svc.getPublication(creator, p.id)], "en");
  assert.ok(!html.includes("files/secret"));
  assert.ok(!html.includes("গোপন অধিকার"));
});

test("scheduled, suspended, taken-down, withdrawn leave public surfaces", () => {
  const svc = new PublishingService();
  const p = draft(svc);
  svc.submit(creator, p.id,
    { scheduledAt: new Date(Date.now() + 3_600_000).toISOString() });
  svc.review(reviewer, p.id, { decision: "approve" });
  assert.equal(svc.searchPublic(guest, "Secret").length, 0);
  svc.cancelSchedule(creator, p.id);
  svc.publishNow(creator, p.id);
  assert.equal(svc.searchPublic(guest, "Secret").length, 1);
  svc.suspend(reviewer, p.id, { reason: "যাচাই" });
  assert.equal(svc.searchPublic(guest, "Secret").length, 0);
  assert.equal(svc.listPublications(guest).length, 0);
  svc.reinstate(reviewer, p.id);
  svc.review(reviewer, p.id, { decision: "approve" });
  svc.takedown(ops, p.id, { reasonCode: "safety", reason: "ঝুঁকি" });
  assert.equal(svc.searchPublic(guest, "Secret").length, 0);
  assert.equal(code(() => svc.getBySlug(guest, p.slug)), "NOT_FOUND");
});

test("payload cannot inject role, tenant, owner or status via routes", async () => {
  const svc = new PublishingService();
  const handle = createPublishingRoutes(svc);
  const created = await handle({ method: "POST", path: "/api/publications",
    actor: creator, body: {
      slug: "inject-1", titleBn: "ঢোকানো", titleEn: "Inject",
      descriptionBn: "বি", descriptionEn: "D", kind: "ebook",
      category: "education", bodyText: "পাঠ", priceMinor: 0,
      isFree: true, creatorShareBps: 9000, licenceTermsBn: "শ",
      licenceTermsEn: "T", audience: "all_ages",
      rightsBasis: "own_work", rightsStatement: "নিজের",
      role: "ops", isOps: true, tenantId: "t2", ownerId: "victim",
      status: "published", liveVersionNo: 99,
    } });
  assert.equal(created.body.data.status, "draft");
  assert.equal(created.body.data.liveVersionNo, null);
  const id = created.body.data.id;
  // Creator still cannot review their own work through the route.
  await handle({ method: "POST", path: `/api/publications/${id}/submit`,
    actor: creator, body: {} });
  const selfReview = await handle({ method: "POST",
    path: `/api/publications/${id}/review`, actor: creator,
    body: { decision: "approve", role: "publication_reviewer" } });
  assert.equal(selfReview.status, 403);
  assert.equal(selfReview.body.error.code, "SELF_REVIEW_FORBIDDEN");
  assert.ok(selfReview.body.error.message.bn);
  assert.ok(selfReview.body.error.message.en);
});

test("unauthenticated and role-less actors are refused", async () => {
  const svc = new PublishingService();
  const p = published(svc);
  assert.equal(code(() => svc.getBySlug(null, p.slug)), "UNAUTHENTICATED");
  assert.equal(code(() => svc.createPublication(buyer, {
    slug: "nope-1", titleBn: "না", titleEn: "No",
  })), "FORBIDDEN");
  const handle = createPublishingRoutes(svc);
  const res = await handle({ method: "GET",
    path: `/api/publications/${p.slug}`, actor: null });
  assert.equal(res.status, 401);
  assert.ok(res.body.error.message.bn && res.body.error.message.en);
});

test("history readers are owner/ops/reviewer only", () => {
  const svc = new PublishingService();
  const p = published(svc);
  for (const fn of [
    () => svc.listVersions(buyer, p.id),
    () => svc.listReviews(guest, p.id),
    () => svc.listAudit(reviewer, p.id),
    () => svc.listAppeals(reviewer, p.id),
    () => svc.completeness(guest, p.id),
  ]) assert.equal(code(fn), "NOT_FOUND");
});

test("screen escapes HTML in creator copy", () => {
  const svc = new PublishingService();
  const p = published(svc, { titleEn: "<script>alert(1)</script>" });
  const html = screenForPublication(svc.getBySlug(guest, p.slug), "en");
  assert.ok(!html.includes("<script>"));
  assert.ok(html.includes("&lt;script&gt;"));
});
