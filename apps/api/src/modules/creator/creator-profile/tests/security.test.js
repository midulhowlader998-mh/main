// Security tests (step 410): privacy of public payload, fake-count
// and self-badge rejection, XSS/contact injection, evidence access,
// tenant isolation, child safety, role escalation via payload.
import { test } from "node:test";
import assert from "node:assert/strict";
import { CreatorProfileService, createCreatorProfileRoutes,
  screenForCreatorProfile } from "../index.js";

const creator = { tenantId: "t1", userId: "c1", role: "creator", ageYears: 30 };
const creator2 = { tenantId: "t1", userId: "c2", role: "creator", ageYears: 28 };
const buyer = { tenantId: "t1", userId: "b1", role: "buyer", ageYears: 25 };
const guest = { tenantId: "t1", userId: null, role: "guest" };
const ops = { tenantId: "t1", userId: "ops1", role: "ops", isOps: true };
const child = { tenantId: "t1", userId: "kid1", role: "student",
  isChild: true, ageYears: 12 };
const childConsent = { ...child, guardianConsent: true };

let n = 100;
function profileInput(over = {}) {
  n += 1;
  return {
    slug: `secure-${n}`,
    displayNameBn: "রফিক হাসান", displayNameEn: "Rafiq Hasan",
    headlineBn: "গণিত শিক্ষক", headlineEn: "Mathematics teacher",
    bioBn: "গণিত পড়াই।", bioEn: "I teach mathematics.",
    skills: [{ bn: "বীজগণিত", en: "Algebra" }],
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

test("public payload never contains private or internal fields", async () => {
  const svc = new CreatorProfileService();
  const p = published(svc);
  const view = await svc.getBySlug(guest, p.slug);
  for (const field of ["email", "phone", "payout", "ownerId", "tenantId",
      "id", "status", "version", "evidenceRef", "income", "revenue",
      "followerCount", "rating", "salesCount"])
    assert.equal(view[field], undefined, field);
});

test("email, phone and payout fields are rejected, never stored", () => {
  const svc = new CreatorProfileService();
  for (const field of ["email", "phone", "payoutMethod", "bkash", "nid"])
    assert.equal(code(() => svc.upsertOwnProfile(creator,
      profileInput({ [field]: "x" }))), "PRIVATE_FIELD_FORBIDDEN", field);
});

test("fake followers, sales, ratings and self-badge are rejected", () => {
  const svc = new CreatorProfileService();
  for (const field of ["followerCount", "salesCount", "rating", "verified",
      "badge", "income", "bestSeller"])
    assert.equal(code(() => svc.upsertOwnProfile(creator,
      profileInput({ [field]: 9999 }))), "FAKE_FIELD_FORBIDDEN", field);
});

test("contact details inside bio or headline are rejected", () => {
  const svc = new CreatorProfileService();
  assert.equal(code(() => svc.upsertOwnProfile(creator,
    profileInput({ bioEn: "Mail me at rafiq@example.com" }))),
    "CONTACT_IN_TEXT");
  assert.equal(code(() => svc.upsertOwnProfile(creator,
    profileInput({ bioBn: "কল করুন 01712345678" }))), "CONTACT_IN_TEXT");
});

test("HTML in profile text is rejected and screen escapes values", () => {
  const svc = new CreatorProfileService();
  assert.equal(code(() => svc.upsertOwnProfile(creator,
    profileInput({ bioEn: "<script>alert(1)</script>" }))), "VALIDATION");
  const html = screenForCreatorProfile({
    displayNameBn: "<b>x</b>", displayNameEn: "<b>x</b>",
    headlineBn: "", headlineEn: "", bioBn: "", bioEn: "",
    skills: [], links: [], works: [], verificationLevels: [],
    reviewSummary: null, completedOrders: null, avatarRef: null,
  }, "en");
  assert.ok(!html.includes("<b>x</b>"));
  assert.match(html, /&lt;b&gt;/);
});

test("official/verified claim words in name or headline are rejected", () => {
  const svc = new CreatorProfileService();
  assert.equal(code(() => svc.upsertOwnProfile(creator,
    profileInput({ displayNameEn: "Official Rafiq" }))),
    "CLAIM_WORD_FORBIDDEN");
  assert.equal(code(() => svc.upsertOwnProfile(creator,
    profileInput({ headlineBn: "যাচাইকৃত শিক্ষক" }))),
    "CLAIM_WORD_FORBIDDEN");
});

test("avatar and evidence must be opaque refs, not URLs", () => {
  const svc = new CreatorProfileService();
  assert.equal(code(() => svc.upsertOwnProfile(creator,
    profileInput({ avatarRef: "https://evil.example/x.png" }))),
    "VALIDATION");
  published(svc);
  assert.equal(code(() => svc.applyVerification(creator,
    { level: "identity", evidenceRef: "https://evil.example/id.png" })),
    "VALIDATION");
});

test("links must be https without credentials", () => {
  const svc = new CreatorProfileService();
  assert.equal(code(() => svc.upsertOwnProfile(creator,
    profileInput({ links: [{ label: "Site", url: "http://example.com" }] }))),
    "VALIDATION");
  assert.equal(code(() => svc.upsertOwnProfile(creator,
    profileInput({ links: [{ label: "Site",
      url: "javascript:alert(1)" }] }))), "VALIDATION");
});

test("badge cannot be granted without the verification port (503)", async () => {
  const svc = new CreatorProfileService(); // no port bound
  const p = published(svc);
  const v = svc.applyVerification(creator,
    { level: "identity", evidenceRef: "files/e1" });
  assert.equal(await codeAsync(() => svc.decideVerification(ops, p.id, v.id,
    { decision: "approve" })), "VERIFICATION_UNAVAILABLE");
  assert.deepEqual((await svc.getBySlug(guest, p.slug)).verificationLevels,
    []);
});

test("port refusal blocks the badge", async () => {
  const svc = new CreatorProfileService({
    verification: { confirmEvidence: async () => ({ confirmed: false }) },
  });
  const p = published(svc);
  const v = svc.applyVerification(creator,
    { level: "identity", evidenceRef: "files/e1" });
  assert.equal(await codeAsync(() => svc.decideVerification(ops, p.id, v.id,
    { decision: "approve" })), "VERIFICATION_REJECTED_BY_PORT");
});

test("creator cannot decide own application, buyer cannot decide at all", async () => {
  const svc = new CreatorProfileService({
    verification: { confirmEvidence: async () =>
      ({ confirmed: true, reference: "r" }) },
  });
  const p = published(svc);
  const v = svc.applyVerification(creator,
    { level: "identity", evidenceRef: "files/e1" });
  const selfOps = { ...creator, role: "ops", isOps: true };
  assert.equal(await codeAsync(() => svc.decideVerification(selfOps, p.id,
    v.id, { decision: "approve" })), "SELF_DECISION_FORBIDDEN");
  assert.equal(await codeAsync(() => svc.decideVerification(buyer, p.id,
    v.id, { decision: "approve" })), "FORBIDDEN");
});

test("evidence ref is readable only by owner and ops", () => {
  const svc = new CreatorProfileService();
  published(svc);
  const v = svc.applyVerification(creator,
    { level: "identity", evidenceRef: "files/secret-evidence" });
  assert.equal(svc.getEvidenceRef(creator, v.id).evidenceRef,
    "files/secret-evidence");
  assert.equal(svc.getEvidenceRef(ops, v.id).evidenceRef,
    "files/secret-evidence");
  assert.equal(code(() => svc.getEvidenceRef(creator2, v.id)), "FORBIDDEN");
  assert.equal(code(() => svc.getEvidenceRef(buyer, v.id)), "FORBIDDEN");
});

test("tenant isolation: other tenant sees nothing, decides nothing", async () => {
  const svc = new CreatorProfileService({
    verification: { confirmEvidence: async () =>
      ({ confirmed: true, reference: "r" }) },
  });
  const p = published(svc);
  const v = svc.applyVerification(creator,
    { level: "identity", evidenceRef: "files/e1" });
  const foreignGuest = { tenantId: "t2", userId: null, role: "guest" };
  const foreignOps = { tenantId: "t2", userId: "ops9", role: "ops",
    isOps: true };
  assert.equal(await codeAsync(() => svc.getBySlug(foreignGuest, p.slug)),
    "NOT_FOUND");
  assert.equal(await codeAsync(() => svc.decideVerification(foreignOps,
    p.id, v.id, { decision: "approve" })), "NOT_FOUND");
  assert.equal(code(() => svc.suspendProfile(foreignOps, p.id,
    { reason: "x" })), "NOT_FOUND");
  assert.equal(code(() => svc.receiptIdentity(foreignOps, p.id)),
    "NOT_FOUND");
});

test("child account cannot create or publish a creator profile", () => {
  const svc = new CreatorProfileService();
  assert.equal(code(() => svc.upsertOwnProfile(child, profileInput())),
    "CHILD_NOT_ALLOWED");
  const teen = { tenantId: "t1", userId: "teen1", role: "creator",
    ageYears: 17 };
  assert.equal(code(() => svc.upsertOwnProfile(teen, profileInput())),
    "CHILD_NOT_ALLOWED");
});

test("child viewer gets no links and no adults-only works", async () => {
  const svc = new CreatorProfileService({
    works: { listPublishedWorks: async () => [
      { slug: "kids-math", kind: "course", audience: "all_ages",
        titleBn: "শিশু গণিত", titleEn: "Kids math" },
      { slug: "adult-course", kind: "course", audience: "adults_only",
        titleBn: "প্রাপ্তবয়স্ক", titleEn: "Adults" },
      { slug: "guardian-course", kind: "course",
        audience: "guardian_required",
        titleBn: "অভিভাবক", titleEn: "Guardian" },
    ] },
  });
  const p = published(svc, creator,
    { links: [{ label: "Site", url: "https://example.com" }] });
  const asChild = await svc.getBySlug(child, p.slug);
  assert.deepEqual(asChild.links, []);
  assert.deepEqual(asChild.works.map((w) => w.slug), ["kids-math"]);
  const withConsent = await svc.getBySlug(childConsent, p.slug);
  assert.deepEqual(withConsent.works.map((w) => w.slug),
    ["kids-math", "guardian-course"]);
  const asBuyer = await svc.getBySlug(buyer, p.slug);
  assert.equal(asBuyer.links.length, 1);
  assert.equal(asBuyer.works.length, 3);
});

test("payload cannot escalate role, tenant, status or owner", async () => {
  const svc = new CreatorProfileService();
  const handle = createCreatorProfileRoutes(svc);
  const input = profileInput();
  const res = await handle({ method: "PATCH",
    path: "/api/me/creator-profile", actor: creator,
    body: { ...input, role: "ops", isOps: true, tenantId: "t2",
      status: "published", ownerId: "someone-else" } });
  assert.equal(res.status, 200);
  assert.equal(res.body.data.status, "draft");
  // Still invisible publicly: payload status did not publish it.
  const got = await handle({ method: "GET",
    path: `/api/creators/${input.slug}`, actor: guest });
  assert.equal(got.status, 404);
});

test("route forwards fake/private fields so service rejects loudly", async () => {
  const svc = new CreatorProfileService();
  const handle = createCreatorProfileRoutes(svc);
  const res = await handle({ method: "PATCH",
    path: "/api/me/creator-profile", actor: creator,
    body: { ...profileInput(), followerCount: 100000, email: "a@b.com" } });
  assert.equal(res.status, 422);
  assert.ok(["FAKE_FIELD_FORBIDDEN", "PRIVATE_FIELD_FORBIDDEN"]
    .includes(res.body.error.code));
  assert.ok(res.body.error.message.bn);
  assert.ok(res.body.error.message.en);
});

test("revoked badge disappears from the public profile", async () => {
  const svc = new CreatorProfileService({
    verification: { confirmEvidence: async () =>
      ({ confirmed: true, reference: "r" }) },
  });
  const p = published(svc);
  const v = svc.applyVerification(creator,
    { level: "identity", evidenceRef: "files/e1" });
  await svc.decideVerification(ops, p.id, v.id, { decision: "approve" });
  svc.revokeVerification(ops, p.id, v.id, { reason: "প্রমাণ ভুয়া" });
  assert.deepEqual((await svc.getBySlug(guest, p.slug)).verificationLevels,
    []);
});

test("unauthenticated non-guest actions are refused", async () => {
  const svc = new CreatorProfileService();
  assert.equal(code(() => svc.upsertOwnProfile(null, profileInput())),
    "UNAUTHENTICATED");
  assert.equal(code(() => svc.getOwnProfile(guest)), "UNAUTHENTICATED");
  const handle = createCreatorProfileRoutes(svc);
  const res = await handle({ method: "DELETE",
    path: "/api/me/creator-profile", actor: creator });
  assert.equal(res.status, 405);
});
