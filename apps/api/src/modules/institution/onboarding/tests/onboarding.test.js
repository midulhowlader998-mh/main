import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { InstitutionOnboardingService } from "../service.js";
import { createOnboardingRoutes } from "../routes.js";
import { ONBOARDING_TYPES } from "../catalog.js";

const owner = (id = "owner-1") => ({ accountId: id, role: "member" });
const ops = { accountId: "ops-1", role: "platform_admin" };
let seq = 0;
const profile = (type = "school", extra = {}) => ({
  type, name: `${type} Institution`, nameBn: "প্রতিষ্ঠান",
  address: { country: "Bangladesh", district: "Barishal" },
  locale: "bn", ...extra });
const structureData = (type) => ({
  academicYear: 2027,
  ...(type === "university" ? { selectedUnitCodes: ["cse"] } : {}),
  ...(type === "polytechnic" ? { selectedUnitCodes: ["computer"] } : {}),
  ...(type === "custom" ? { customClasses: [
    { code: "level-1", nameEn: "Level 1", sections: ["A", "B"] }] } : {}),
});
async function fullFlow(svc, type = "school", who = owner(),
    extraProfile = {}) {
  const n = ++seq;
  const d = svc.create(who, { idempotencyKey: `key-${type}-${n}-xxxx`,
    profile: profile(type, extraProfile) });
  await svc.completeStep(who, d.id, "subdomain",
    { subdomain: `${type.replaceAll("_", "-")}-${n}` });
  await svc.completeStep(who, d.id, "structure", structureData(type));
  await svc.completeStep(who, d.id, "admin", {});
  await svc.completeStep(who, d.id, "website",
    { themeId: "classic-green", childSafetyAcknowledged: true });
  return svc.complete(who, d.id);
}
const codeOf = async (fn) => {
  try { await fn(); } catch (e) { return e; }
  assert.fail("expected throw");
};

test("all 10 institution types onboard with own structure, 8 draft pages, not public", async () => {
  const svc = new InstitutionOnboardingService();
  assert.equal(ONBOARDING_TYPES.length, 10);
  for (const type of ONBOARDING_TYPES) {
    const done = await fullFlow(svc, type, owner(`owner-${type}`));
    assert.equal(done.status, "completed", type);
    assert.equal(done.progress.percent, 100, type);
    assert.ok(done.structure.counts.classes >= 1, type);
    assert.ok(done.structure.counts.sections >= 1, type);
    assert.equal(done.website.pages.length, 8, type);
    assert.ok(done.website.pages.every(
      (p) => p.status === "draft" && p.hasContent === false), type);
    assert.equal(done.isPublic, false, type);
    assert.equal((await codeOf(
      () => svc.publicView(done.subdomain))).code, "NOT_FOUND", type);
  }
  // Type structures really differ (no one template imposed).
  const mine = svc.listMine(owner("owner-school"));
  assert.equal(mine[0].structure.counts.classes, 5);
});

test("resume after leaving midway; out-of-order step names the missing step", async () => {
  const svc = new InstitutionOnboardingService();
  const d = svc.create(owner(), { idempotencyKey: "resume-key-1",
    profile: profile() });
  await svc.completeStep(owner(), d.id, "subdomain",
    { subdomain: "resume-school" });
  const resumed = svc.get(owner(), d.id);
  assert.equal(resumed.progress.percent, 40);
  assert.equal(resumed.progress.nextStep, "structure");
  assert.deepEqual(resumed.progress.completedSteps,
    ["profile", "subdomain"]);
  const e = await codeOf(() => svc.completeStep(owner(), d.id,
    "website", {}));
  assert.equal(e.code, "STEP_OUT_OF_ORDER");
  assert.deepEqual(e.details.missing, ["structure", "admin"]);
});

test("second subdomain claim conflicts; same name institutions both allowed with warning", async () => {
  const svc = new InstitutionOnboardingService();
  const a = await fullFlow(svc, "school", owner("a-owner"));
  const b = svc.create(owner("b-owner"),
    { idempotencyKey: "b-key-00001", profile: profile("school") });
  assert.ok(b.warnings.includes("same_name_type_district"));
  const e = await codeOf(() => svc.completeStep(owner("b-owner"),
    b.id, "subdomain", { subdomain: a.subdomain }));
  assert.equal(e.code, "SUBDOMAIN_TAKEN");
  const ok = await svc.completeStep(owner("b-owner"), b.id,
    "subdomain", { subdomain: "second-school" });
  assert.equal(ok.subdomain, "second-school");
});

test("wrong type corrected before structure; after structure it invalidates structure+website", async () => {
  const svc = new InstitutionOnboardingService();
  const d = svc.create(owner(), { idempotencyKey: "type-key-001",
    profile: profile("school") });
  const fixed = await svc.completeStep(owner(), d.id, "profile",
    profile("college"));
  assert.equal(fixed.profile.type, "college");
  await svc.completeStep(owner(), d.id, "subdomain",
    { subdomain: "type-fix-college" });
  const built = await svc.completeStep(owner(), d.id, "structure",
    structureData("college"));
  assert.equal(built.structure.counts.classes, 2);
  const changed = await svc.completeStep(owner(), d.id, "profile",
    profile("madrasa"));
  assert.equal(changed.steps.structure.status, "pending");
  assert.equal(changed.structure, null);
  assert.equal(changed.progress.nextStep, "structure");
  const rebuilt = await svc.completeStep(owner(), d.id, "structure",
    structureData("madrasa"));
  assert.ok(rebuilt.structure.counts.classes > 2);
});

test("designated admin grants nothing until they accept", async () => {
  const svc = new InstitutionOnboardingService();
  const d = svc.create(owner(), { idempotencyKey: "admin-key-01",
    profile: profile() });
  await svc.completeStep(owner(), d.id, "subdomain",
    { subdomain: "riverside-head-school" });
  await svc.completeStep(owner(), d.id, "structure",
    structureData("school"));
  const designated = await svc.completeStep(owner(), d.id, "admin",
    { adminAccountId: "head-1" });
  assert.equal(designated.steps.admin.status, "pending_acceptance");
  assert.equal(designated.progress.nextStep, "admin");
  const e = await codeOf(() => svc.completeStep(
    { accountId: "head-1", role: "member" }, d.id, "website", {}));
  assert.equal(e.code, "FORBIDDEN");
  const accepted = svc.acceptAdmin(
    { accountId: "head-1", role: "member" }, d.id);
  assert.equal(accepted.steps.admin.status, "done");
  const edited = await svc.completeStep(
    { accountId: "head-1", role: "member" }, d.id, "website",
    { childSafetyAcknowledged: true });
  assert.equal(edited.website.pages.length, 8);
});

test("admin/owner change halfway: transfer needs acceptance, old owner loses access", async () => {
  const svc = new InstitutionOnboardingService();
  const d = svc.create(owner(), { idempotencyKey: "xfer-key-001",
    profile: profile() });
  await svc.completeStep(owner(), d.id, "subdomain",
    { subdomain: "xfer-school" });
  svc.requestTransfer(owner(), d.id,
    { toAccountId: "new-owner", reason: "head teacher changed" });
  assert.equal(svc.get(owner(), d.id).ownerAccountId, "owner-1");
  const moved = svc.acceptTransfer(
    { accountId: "new-owner", role: "member" }, d.id);
  assert.equal(moved.ownerAccountId, "new-owner");
  assert.equal((await codeOf(() => svc.get(owner(), d.id))).code,
    "NOT_FOUND");
  const next = await svc.completeStep(
    { accountId: "new-owner", role: "member" }, d.id, "structure",
    structureData("school"));
  assert.equal(next.steps.structure.status, "done");
});

test("subdomain change: pre-completion releases, post-completion ops-approved and old name held", async () => {
  const svc = new InstitutionOnboardingService();
  const d = svc.create(owner(), { idempotencyKey: "sub-key-0001",
    profile: profile() });
  await svc.completeStep(owner(), d.id, "subdomain",
    { subdomain: "old-name-school" });
  await svc.completeStep(owner(), d.id, "subdomain",
    { subdomain: "new-name-school" });
  const other = svc.create(owner("other-1"),
    { idempotencyKey: "other-key-01", profile: profile("college") });
  const claimed = await svc.completeStep(owner("other-1"), other.id,
    "subdomain", { subdomain: "old-name-school" });
  assert.equal(claimed.subdomain, "old-name-school");

  const done = await fullFlow(svc, "college", owner("c-owner"));
  await svc.requestSubdomainChange(owner("c-owner"), done.id,
    { newSubdomain: "renamed-college", reason: "institution renamed" });
  svc.approvePublication(ops, done.id, { reason: "documents checked" });
  const renamed = svc.approveSubdomainChange(ops, done.id,
    { reason: "rename verified" });
  assert.equal(renamed.subdomain, "renamed-college");
  assert.equal(svc.publicView("renamed-college").subdomain,
    "renamed-college");
  assert.equal((await codeOf(
    () => svc.publicView(done.subdomain))).code, "NOT_FOUND");
  const squatter = svc.create(owner("squat-1"),
    { idempotencyKey: "squat-key-01", profile: profile("coaching") });
  const e = await codeOf(() => svc.completeStep(owner("squat-1"),
    squatter.id, "subdomain", { subdomain: done.subdomain }));
  assert.equal(e.code, "SUBDOMAIN_TAKEN");
});

test("structure failure mid-build: honest error, no partial counts, retry succeeds", async () => {
  let failCommit = true;
  const svc = new InstitutionOnboardingService({
    structurePort: {
      preview: () => ({ counts: { classes: 5 } }),
      commit: () => {
        if (failCommit) throw new Error("db password=hunter2 exploded");
        return { counts: { classes: 5, sections: 13, subjects: 9,
          classSubjects: 40, terms: 3 },
          classCodes: ["class-6"], termCodes: ["term-1"] };
      },
      resetStructure: () => {},
    } });
  const d = svc.create(owner(), { idempotencyKey: "fail-key-001",
    profile: profile() });
  await svc.completeStep(owner(), d.id, "subdomain",
    { subdomain: "fail-school" });
  const e = await codeOf(() => svc.completeStep(owner(), d.id,
    "structure", structureData("school")));
  assert.equal(e.code, "STRUCTURE_FAILED");
  assert.ok(!JSON.stringify(e).includes("hunter2"));
  const after = svc.get(owner(), d.id);
  assert.equal(after.steps.structure.status, "pending");
  assert.equal(after.structure, null);
  failCommit = false;
  const retried = await svc.completeStep(owner(), d.id, "structure",
    structureData("school"));
  assert.equal(retried.structure.counts.classes, 5);
});

test("double submit, idempotent create, version conflict", async () => {
  const svc = new InstitutionOnboardingService();
  const d = svc.create(owner(), { idempotencyKey: "dup-key-0001",
    profile: profile() });
  const replay = svc.create(owner(), { idempotencyKey: "dup-key-0001",
    profile: profile() });
  assert.equal(replay.id, d.id);
  assert.equal(replay.duplicate, true);
  assert.equal((await codeOf(() => svc.create(owner(),
    { idempotencyKey: "dup-key-0001", profile: profile("college") })))
    .code, "IDEMPOTENCY_CONFLICT");
  await svc.completeStep(owner(), d.id, "subdomain",
    { subdomain: "dup-school" });
  const once = await svc.completeStep(owner(), d.id, "structure",
    structureData("school"));
  const twice = await svc.completeStep(owner(), d.id, "structure",
    structureData("school"));
  assert.deepEqual(twice.structure.counts, once.structure.counts);
  assert.equal(twice.version, once.version);
  const e = await codeOf(() => svc.completeStep(owner(), d.id,
    "admin", {}, 999));
  assert.equal(e.code, "VERSION_CONFLICT");
});

test("incomplete cannot complete or publish; missing steps named", async () => {
  const svc = new InstitutionOnboardingService();
  const d = svc.create(owner(), { idempotencyKey: "inc-key-0001",
    profile: profile() });
  const e = await codeOf(() => svc.complete(owner(), d.id));
  assert.equal(e.code, "INCOMPLETE");
  assert.deepEqual(e.details.missing,
    ["subdomain", "structure", "admin", "website"]);
  assert.equal((await codeOf(() => svc.approvePublication(ops, d.id,
    { reason: "looks fine" }))).code, "NOT_COMPLETED");
});

test("EIIN stays unverified claim; published view hides it until port proves it", async () => {
  const svc = new InstitutionOnboardingService();
  const done = await fullFlow(svc, "school", owner("eiin-owner"),
    { eiin: "123456" });
  assert.equal(done.profile.eiinStatus, "unverified");
  assert.equal((await codeOf(
    () => svc.verifyEiin(owner("eiin-owner"), done.id))).code,
    "VERIFICATION_UNAVAILABLE");
  svc.approvePublication(ops, done.id, { reason: "reviewed" });
  const pub = svc.publicView(done.subdomain);
  assert.equal(pub.verificationStatus, "unverified");
  assert.equal(pub.eiin, null);
  // Same EIIN now claimed by a published institution: blocked.
  const e = await codeOf(() => svc.create(owner("late-1"),
    { idempotencyKey: "late-key-001",
      profile: profile("school", { eiin: "123456" }) }));
  assert.equal(e.code, "EIIN_ALREADY_CLAIMED");

  const svc2 = new InstitutionOnboardingService({
    verificationPort: { verifyEiin: async () =>
      ({ verified: true, evidenceRef: "doc-check-1" }) } });
  const done2 = await fullFlow(svc2, "college", owner("v-owner"),
    { eiin: "654321" });
  const verified = await svc2.verifyEiin(owner("v-owner"), done2.id);
  assert.equal(verified.profile.eiinStatus, "verified");
  svc2.approvePublication(ops, done2.id, { reason: "reviewed" });
  assert.equal(svc2.publicView(done2.subdomain).eiin, "654321");
});

test("child-safety acknowledgement gates publication for minor types only", async () => {
  const svc = new InstitutionOnboardingService();
  const d = svc.create(owner(), { idempotencyKey: "child-key-01",
    profile: profile("kindergarten") });
  await svc.completeStep(owner(), d.id, "subdomain",
    { subdomain: "kids-garden" });
  await svc.completeStep(owner(), d.id, "structure",
    structureData("kindergarten"));
  await svc.completeStep(owner(), d.id, "admin", {});
  await svc.completeStep(owner(), d.id, "website", {});
  svc.complete(owner(), d.id);
  assert.equal((await codeOf(() => svc.approvePublication(ops, d.id,
    { reason: "reviewed" }))).code, "CHILD_SAFETY_REQUIRED");
});

test("invalid type, custom without classes, unknown department rejected honestly", async () => {
  const svc = new InstitutionOnboardingService();
  assert.equal((await codeOf(() => svc.create(owner(),
    { idempotencyKey: "bad-key-0001",
      profile: profile("shop") }))).code, "INVALID_TYPE");
  const custom = svc.create(owner(), { idempotencyKey: "cust-key-001",
    profile: profile("custom") });
  await svc.completeStep(owner(), custom.id, "subdomain",
    { subdomain: "custom-place" });
  assert.equal((await codeOf(() => svc.completeStep(owner(), custom.id,
    "structure", { academicYear: 2027 }))).code, "VALIDATION");
  const uni = svc.create(owner("u-owner"),
    { idempotencyKey: "uni-key-0001", profile: profile("university") });
  await svc.completeStep(owner("u-owner"), uni.id, "subdomain",
    { subdomain: "some-university" });
  assert.equal((await codeOf(() => svc.completeStep(owner("u-owner"),
    uni.id, "structure",
    { academicYear: 2027, selectedUnitCodes: ["nope"] }))).code,
    "VALIDATION");
});

test("routes + screen: bn/en wizard, 44px, not-published warning, 404/405", async () => {
  const svc = new InstitutionOnboardingService();
  const handle = createOnboardingRoutes(svc);
  const empty = await handle({ method: "GET",
    path: "/api/institutions/onboarding/mine", actor: owner() });
  assert.equal(empty.body.screen.state, "empty");
  const created = await handle({ method: "POST",
    path: "/api/institutions/onboarding", actor: owner(),
    body: { idempotencyKey: "route-key-01", profile: profile(),
      role: "platform_admin", status: "completed", isPublic: true },
    query: { locale: "en" } });
  assert.equal(created.status, 201);
  assert.equal(created.body.onboarding.status, "in_progress");
  assert.equal(created.body.onboarding.isPublic, false);
  assert.equal(created.body.screen.minTouchTargetPx, 44);
  assert.ok(created.body.screen.publicationWarning
    .includes("Not published"));
  assert.equal(created.body.screen.steps.length, 5);
  assert.ok(created.body.screen.steps[0].labels.bn.length > 0);
  const id = created.body.onboarding.id;
  const step = await handle({ method: "PUT",
    path: `/api/institutions/onboarding/${id}/steps/subdomain`,
    actor: owner(), body: { data: { subdomain: "route-school" } } });
  assert.equal(step.status, 200);
  assert.equal(step.body.screen.progress.nextStep, "structure");
  assert.equal((await handle({ method: "GET",
    path: "/api/institutions/public/route-school" })).status, 404);
  assert.equal((await handle({ method: "GET",
    path: "/api/nope", actor: owner() })).status, 404);
  assert.equal((await handle({ method: "DELETE",
    path: "/api/institutions/onboarding", actor: owner() })).status,
    405);
});

test("audit hash chain verifies and tampering is detected", async () => {
  const svc = new InstitutionOnboardingService();
  const done = await fullFlow(svc, "coaching", owner("audit-owner"));
  const log = svc.auditLog(owner("audit-owner"), done.id);
  assert.ok(log.length >= 6);
  assert.equal(svc.verifyAuditChain(), true);
  svc.audit[0].action = "tampered";
  assert.equal(svc.verifyAuditChain(), false);
});

test("migration pins tables, publication check, verified-EIIN uniqueness, RLS; down drops five", () => {
  const sql = readFileSync(new URL(
    "../migrations/0001_institution_onboarding.sql", import.meta.url),
    "utf8");
  for (const t of ["institution_onboarding_drafts",
    "institution_onboarding_steps", "institution_subdomain_claims",
    "institution_admin_assignments", "institution_onboarding_audit"])
    assert.ok(sql.includes(`CREATE TABLE ${t}`), t);
  assert.ok(sql.includes(
    "publication_status <> 'published' OR status = 'completed'"));
  assert.ok(sql.includes("WHERE eiin_status = 'verified'"));
  assert.equal((sql.match(/FORCE ROW LEVEL SECURITY/g) ?? []).length, 5);
  const down = readFileSync(new URL(
    "../migrations/0001_institution_onboarding.down.sql",
    import.meta.url), "utf8");
  assert.equal((down.match(/DROP TABLE IF EXISTS/g) ?? []).length, 5);
});
