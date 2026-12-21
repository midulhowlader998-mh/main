// QA tests (steps 406-409): main flow, publish gate, slug rules,
// verification flow, port honesty, edge cases, screen/API agreement,
// bn/en. Success, failure and edge cases are counted separately by
// the test names so a failure cannot hide inside a total.
import { test } from "node:test";
import assert from "node:assert/strict";
import { CreatorProfileService, createCreatorProfileRoutes,
  screenForCreatorProfile, screenForCreatorProfileEdit } from "../index.js";

const creator = { tenantId: "t1", userId: "c1", role: "creator", ageYears: 30 };
const creator2 = { tenantId: "t1", userId: "c2", role: "creator", ageYears: 28 };
const buyer = { tenantId: "t1", userId: "b1", role: "buyer", ageYears: 25 };
const guest = { tenantId: "t1", userId: null, role: "guest" };
const ops = { tenantId: "t1", userId: "ops1", role: "ops", isOps: true };
const otherTenant = { tenantId: "t2", userId: "c1", role: "creator", ageYears: 30 };

let n = 0;
function profileInput(over = {}) {
  n += 1;
  return {
    slug: `creator-${n}`,
    displayNameBn: "রফিক হাসান", displayNameEn: "Rafiq Hasan",
    headlineBn: "গণিত শিক্ষক", headlineEn: "Mathematics teacher",
    bioBn: "দশ বছর ধরে গণিত পড়াই।", bioEn: "Teaching mathematics for years.",
    skills: [{ bn: "বীজগণিত", en: "Algebra" }],
    languages: ["bn", "en"],
    ...over,
  };
}
function published(svc, actor = creator, over = {}) {
  const p = svc.upsertOwnProfile(actor, profileInput(over));
  svc.publishOwn(actor);
  return p;
}
const code = (fn) => {
  try { fn(); } catch (e) { return e.code; }
  return null;
};
const codeAsync = async (fn) => {
  try { await fn(); } catch (e) { return e.code; }
  return null;
};

// ---- success path -----------------------------------------------------
test("success: create, publish, guest reads public profile bn+en", async () => {
  const svc = new CreatorProfileService();
  const p = published(svc);
  const view = await svc.getBySlug(guest, p.slug);
  assert.equal(view.displayNameBn, "রফিক হাসান");
  assert.equal(view.displayNameEn, "Rafiq Hasan");
  assert.deepEqual(view.skills, [{ bn: "বীজগণিত", en: "Algebra" }]);
  assert.deepEqual(view.verificationLevels, []);
});

test("success: no photo and no works is an honest empty state", async () => {
  const svc = new CreatorProfileService();
  const p = published(svc);
  const view = await svc.getBySlug(buyer, p.slug);
  assert.equal(view.avatarRef, null);
  assert.deepEqual(view.works, []);
  assert.equal(view.worksAvailable, false);
  assert.equal(view.reviewSummary, null);
  assert.equal(view.completedOrders, null);
});

test("success: slug change redirects old slug to the new one", async () => {
  const svc = new CreatorProfileService();
  const p = published(svc);
  svc.upsertOwnProfile(creator, { slug: "rafiq-math" });
  assert.deepEqual(await svc.getBySlug(guest, p.slug),
    { redirect: true, slug: "rafiq-math" });
  assert.equal((await svc.getBySlug(guest, "rafiq-math")).slug, "rafiq-math");
});

test("success: owner can reclaim own released slug", async () => {
  const svc = new CreatorProfileService();
  const p = published(svc);
  svc.upsertOwnProfile(creator, { slug: "rafiq-math" });
  const back = svc.upsertOwnProfile(creator, { slug: p.slug });
  assert.equal(back.slug, p.slug);
});

test("success: hide makes public profile unavailable, unhide restores", async () => {
  const svc = new CreatorProfileService();
  const p = published(svc);
  svc.hideOwn(creator);
  assert.equal(await codeAsync(() => svc.getBySlug(guest, p.slug)),
    "PROFILE_UNAVAILABLE");
  svc.unhideOwn(creator);
  assert.equal((await svc.getBySlug(guest, p.slug)).slug, p.slug);
});

test("success: receipt identity survives hiding (ops and owner)", async () => {
  const svc = new CreatorProfileService();
  const p = published(svc);
  svc.hideOwn(creator);
  assert.equal(svc.receiptIdentity(ops, p.id).displayNameEn, "Rafiq Hasan");
  assert.equal(svc.receiptIdentity(creator, p.id).slug, p.slug);
});

test("success: verification approved only via ops + port confirmation", async () => {
  const svc = new CreatorProfileService({
    verification: { confirmEvidence: async () =>
      ({ confirmed: true, reference: "port-ref-1" }) },
  });
  const p = published(svc);
  const v = svc.applyVerification(creator,
    { level: "identity", evidenceRef: "files/evidence-1" });
  const decided = await svc.decideVerification(ops, p.id, v.id,
    { decision: "approve" });
  assert.equal(decided.status, "approved");
  assert.deepEqual((await svc.getBySlug(guest, p.slug)).verificationLevels,
    ["identity"]);
});

test("success: rejected verification carries reason and reapply works", async () => {
  const svc = new CreatorProfileService({
    verification: { confirmEvidence: async () =>
      ({ confirmed: true, reference: "r" }) },
  });
  const p = published(svc);
  const v = svc.applyVerification(creator,
    { level: "qualification", evidenceRef: "files/cert-1" });
  const rejected = await svc.decideVerification(ops, p.id, v.id,
    { decision: "reject", reason: "ছবি অস্পষ্ট" });
  assert.equal(rejected.status, "rejected");
  assert.equal(rejected.decisionReason, "ছবি অস্পষ্ট");
  const again = svc.applyVerification(creator,
    { level: "qualification", evidenceRef: "files/cert-2" });
  assert.equal(again.status, "pending");
});

test("success: works, review summary and orders come from ports only", async () => {
  const svc = new CreatorProfileService({
    works: { listPublishedWorks: async () => [
      { slug: "algebra-course", kind: "course", audience: "all_ages",
        titleBn: "বীজগণিত কোর্স", titleEn: "Algebra course", secret: "x" },
    ] },
    reviews: { reviewSummary: async () => ({ count: 4, average: 4.5 }) },
    sales: { completedOrderCount: async () => 7 },
  });
  const p = published(svc);
  const view = await svc.getBySlug(guest, p.slug);
  assert.equal(view.works.length, 1);
  assert.equal(view.works[0].secret, undefined);
  assert.deepEqual(view.reviewSummary, { count: 4, average: 4.5 });
  assert.equal(view.completedOrders, 7);
});

test("success: same slug in another tenant is a different profile", async () => {
  const svc = new CreatorProfileService();
  const p = published(svc);
  const q = svc.upsertOwnProfile(otherTenant, profileInput({ slug: p.slug }));
  assert.equal(q.slug, p.slug);
  svc.publishOwn(otherTenant);
  assert.equal((await svc.getBySlug(
    { tenantId: "t2", userId: null, role: "guest" }, p.slug)).slug, p.slug);
});

test("success: idempotent upsert does not duplicate", () => {
  const svc = new CreatorProfileService();
  const input = profileInput({ idempotencyKey: "k1" });
  const first = svc.upsertOwnProfile(creator, input);
  const second = svc.upsertOwnProfile(creator, input);
  assert.equal(second.duplicate, true);
  assert.equal(second.id, first.id);
});

test("success: routes agree with service (PATCH, publish, GET, screen)", async () => {
  const svc = new CreatorProfileService();
  const handle = createCreatorProfileRoutes(svc);
  const input = profileInput();
  const patched = await handle({ method: "PATCH",
    path: "/api/me/creator-profile", actor: creator, body: input });
  assert.equal(patched.status, 200);
  const pub = await handle({ method: "POST",
    path: "/api/me/creator-profile/publish", actor: creator, body: {} });
  assert.equal(pub.body.data.status, "published");
  const got = await handle({ method: "GET",
    path: `/api/creators/${input.slug}`, actor: guest });
  assert.equal(got.status, 200);
  assert.equal(got.body.data.displayNameBn, "রফিক হাসান");
  const screen = await handle({ method: "GET",
    path: `/api/creators/${input.slug}/screen`, actor: guest,
    query: { locale: "en" } });
  assert.match(screen.body.html, /Rafiq Hasan/);
  assert.match(screen.body.html, /No published works yet/);
});

// ---- failure path -----------------------------------------------------
test("failure: publish gate needs bn+en fields and a skill", () => {
  const svc = new CreatorProfileService();
  svc.upsertOwnProfile(creator, profileInput({ bioEn: null, skills: [] }));
  assert.equal(code(() => svc.publishOwn(creator)), "PUBLISH_GATE_FAILED");
});

test("failure: another creator cannot take a live slug", () => {
  const svc = new CreatorProfileService();
  const p = published(svc);
  assert.equal(code(() => svc.upsertOwnProfile(creator2,
    profileInput({ slug: p.slug }))), "DUPLICATE_SLUG");
});

test("failure: released slug is quarantined for others", () => {
  const svc = new CreatorProfileService();
  const p = published(svc);
  svc.upsertOwnProfile(creator, { slug: "rafiq-math" });
  assert.equal(code(() => svc.upsertOwnProfile(creator2,
    profileInput({ slug: p.slug }))), "SLUG_QUARANTINED");
});

test("failure: reserved and malformed slugs are rejected", () => {
  const svc = new CreatorProfileService();
  assert.equal(code(() => svc.upsertOwnProfile(creator,
    profileInput({ slug: "official" }))), "SLUG_RESERVED");
  assert.equal(code(() => svc.upsertOwnProfile(creator,
    profileInput({ slug: "Bad Slug!" }))), "VALIDATION");
});

test("failure: draft profile is invisible to guest and buyer", async () => {
  const svc = new CreatorProfileService();
  const p = svc.upsertOwnProfile(creator, profileInput());
  assert.equal(await codeAsync(() => svc.getBySlug(guest, p.slug)),
    "NOT_FOUND");
  assert.equal(await codeAsync(() => svc.getBySlug(buyer, p.slug)),
    "NOT_FOUND");
});

test("failure: editing only ever touches the caller's own profile", async () => {
  const svc = new CreatorProfileService();
  const p = published(svc);
  svc.upsertOwnProfile(creator2, profileInput({
    displayNameEn: "Someone Else" }));
  assert.equal((await svc.getBySlug(guest, p.slug)).displayNameEn,
    "Rafiq Hasan");
});

test("failure: version conflict on stale edit", () => {
  const svc = new CreatorProfileService();
  const p = svc.upsertOwnProfile(creator, profileInput());
  svc.upsertOwnProfile(creator, { headlineEn: "New headline" });
  assert.equal(code(() => svc.upsertOwnProfile(creator,
    { headlineEn: "Stale", expectedVersion: p.version })),
    "VERSION_CONFLICT");
});

test("failure: duplicate pending verification application", () => {
  const svc = new CreatorProfileService();
  published(svc);
  svc.applyVerification(creator,
    { level: "identity", evidenceRef: "files/e1" });
  assert.equal(code(() => svc.applyVerification(creator,
    { level: "identity", evidenceRef: "files/e2" })),
    "DUPLICATE_APPLICATION");
});

test("failure: reject without reason, decide twice", async () => {
  const svc = new CreatorProfileService({
    verification: { confirmEvidence: async () =>
      ({ confirmed: true, reference: "r" }) },
  });
  const p = published(svc);
  const v = svc.applyVerification(creator,
    { level: "identity", evidenceRef: "files/e1" });
  assert.equal(await codeAsync(() => svc.decideVerification(ops, p.id, v.id,
    { decision: "reject" })), "REASON_REQUIRED");
  await svc.decideVerification(ops, p.id, v.id, { decision: "approve" });
  assert.equal(await codeAsync(() => svc.decideVerification(ops, p.id, v.id,
    { decision: "approve" })), "INVALID_TRANSITION");
});

test("failure: audit sink failure rolls the change back", () => {
  const svc = new CreatorProfileService({
    auditSink: () => { throw new Error("down"); },
  });
  assert.equal(code(() => svc.upsertOwnProfile(creator, profileInput())),
    "AUDIT_UNAVAILABLE");
  assert.equal(code(() => svc.getOwnProfile(creator)), "NOT_FOUND");
});

// ---- edge cases ---------------------------------------------------------
test("edge: two creators with the same name need different slugs", async () => {
  const svc = new CreatorProfileService();
  const p = published(svc);
  const q = published(svc, creator2);
  assert.notEqual(p.slug, q.slug);
  assert.equal((await svc.getBySlug(guest, q.slug)).displayNameEn,
    "Rafiq Hasan");
});

test("edge: skill limit is enforced without partial save", () => {
  const svc = new CreatorProfileService();
  const skills = Array.from({ length: 21 }, (_, i) =>
    ({ bn: `দক্ষতা ${i}`, en: `Skill ${i}` }));
  assert.equal(code(() => svc.upsertOwnProfile(creator,
    profileInput({ skills }))), "LIMIT_EXCEEDED");
  assert.equal(code(() => svc.getOwnProfile(creator)), "NOT_FOUND");
});

test("edge: inconsistent review port data is dropped, not repaired", async () => {
  const svc = new CreatorProfileService({
    reviews: { reviewSummary: async () => ({ count: 0, average: 5 }) },
    sales: { completedOrderCount: async () => -3 },
  });
  const p = published(svc);
  const view = await svc.getBySlug(guest, p.slug);
  assert.equal(view.reviewSummary, null);
  assert.equal(view.completedOrders, null);
});

test("edge: ops suspension hides publicly, reinstate goes to hidden", async () => {
  const svc = new CreatorProfileService();
  const p = published(svc);
  svc.suspendProfile(ops, p.id, { reason: "অভিযোগ যাচাই চলছে" });
  assert.equal(await codeAsync(() => svc.getBySlug(guest, p.slug)),
    "PROFILE_UNAVAILABLE");
  assert.equal(svc.reinstateProfile(ops, p.id).status, "hidden");
  assert.equal(await codeAsync(() => svc.getBySlug(guest, p.slug)),
    "PROFILE_UNAVAILABLE");
});

test("edge: screens render bn and en, edit screen marks visibility", () => {
  const svc = new CreatorProfileService();
  const p = published(svc);
  const view = svc.getOwnProfile(creator);
  assert.match(screenForCreatorProfile(view, "bn"), /রফিক হাসান/);
  assert.match(screenForCreatorProfile(view, "bn"), /এখনো কোনো রিভিউ নেই/);
  assert.match(screenForCreatorProfile(view, "en"), /Rafiq Hasan/);
  const edit = screenForCreatorProfileEdit(view, "bn");
  assert.match(edit, /প্রকাশ্য/);
  assert.match(edit, /কখনো প্রকাশ্য নয়/);
  assert.equal(p.status, "draft"); // upsert snapshot; publish is separate
});
