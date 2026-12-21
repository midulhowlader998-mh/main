// Security attacks (step 210): direct service/API calls, screen
// bypassed. Other's institution claim, reserved subdomain, admin
// self-escalation, tenant-boundary settings change, fake
// institution trust — each must be blocked.
import { test } from "node:test";
import assert from "node:assert/strict";
import { InstitutionOnboardingService } from "../service.js";
import { createOnboardingRoutes } from "../routes.js";
import { screenForWizard } from "../screen.js";

const owner = (id = "owner-1") => ({ accountId: id, role: "member" });
const ops = { accountId: "ops-1", role: "platform_admin" };
const profile = (extra = {}) => ({
  type: "school", name: "Riverside School", nameBn: "রিভারসাইড স্কুল",
  address: { country: "Bangladesh", district: "Barishal" }, ...extra });
const codeOf = async (fn) => {
  try { await fn(); } catch (e) { return e; }
  assert.fail("expected throw");
};
async function draft(svc, who = owner(), key = "sec-key-0001") {
  return svc.create(who, { idempotencyKey: key, profile: profile() });
}

test("other account cannot read, edit, complete or list the draft (NOT_FOUND)", async () => {
  const svc = new InstitutionOnboardingService();
  const d = await draft(svc);
  const stranger = owner("stranger");
  assert.equal((await codeOf(() => svc.get(stranger, d.id))).code,
    "NOT_FOUND");
  assert.equal((await codeOf(() => svc.completeStep(stranger, d.id,
    "subdomain", { subdomain: "stolen-school" }))).code, "NOT_FOUND");
  assert.equal((await codeOf(
    () => svc.complete(stranger, d.id))).code, "NOT_FOUND");
  assert.deepEqual(svc.listMine(stranger), []);
  assert.equal((await codeOf(
    () => svc.auditLog(stranger, d.id))).code, "NOT_FOUND");
});

test("body role/owner/status/verified/isPublic spoofing is ignored", async () => {
  const svc = new InstitutionOnboardingService();
  const handle = createOnboardingRoutes(svc);
  const res = await handle({ method: "POST",
    path: "/api/institutions/onboarding", actor: owner(),
    body: { idempotencyKey: "spoof-key-01",
      ownerAccountId: "victim", role: "platform_admin",
      status: "completed", publicationStatus: "published",
      isPublic: true,
      profile: profile({ eiin: "111111", eiinStatus: "verified" }) } });
  assert.equal(res.body.onboarding.ownerAccountId, "owner-1");
  assert.equal(res.body.onboarding.status, "in_progress");
  assert.equal(res.body.onboarding.isPublic, false);
  assert.equal(res.body.onboarding.profile.eiinStatus, "unverified");
  const pub = await handle({ method: "GET",
    path: "/api/institutions/public/anything" });
  assert.equal(pub.status, 404);
});

test("reserved, token, leet and look-alike subdomains blocked", async () => {
  const svc = new InstitutionOnboardingService();
  const d = await draft(svc);
  for (const bad of ["admin", "student", "student-school",
    "official-school", "0fficial", "off-icial", "api", "gov",
    "my-ops-panel"]) {
    const e = await codeOf(() => svc.completeStep(owner(), d.id,
      "subdomain", { subdomain: bad }));
    assert.equal(e.code, "SUBDOMAIN_RESERVED", bad);
  }
  for (const bad of ["ab", "-school", "school-", "sch--ool",
    "স্কুল", "school.example", "a".repeat(41)]) {
    const e = await codeOf(() => svc.completeStep(owner(), d.id,
      "subdomain", { subdomain: bad }));
    assert.equal(e.code, "VALIDATION", bad);
  }
  const ok = await svc.completeStep(owner(), d.id, "subdomain",
    { subdomain: "Riverside-School" });
  assert.equal(ok.subdomain, "riverside-school");
});

test("ops cannot create or edit a draft; self-approval forbidden", async () => {
  const svc = new InstitutionOnboardingService();
  assert.equal((await codeOf(() => svc.create(ops,
    { idempotencyKey: "ops-key-0001", profile: profile() }))).code,
    "FORBIDDEN");
  const d = await draft(svc);
  assert.equal(svc.get(ops, d.id).id, d.id); // ops read allowed
  assert.equal((await codeOf(() => svc.completeStep(ops, d.id,
    "subdomain", { subdomain: "ops-school" }))).code, "FORBIDDEN");
  // Same account wearing an ops hat still cannot approve itself.
  const selfOps = { accountId: "owner-1", role: "platform_admin" };
  assert.equal((await codeOf(() => svc.approvePublication(selfOps,
    d.id, { reason: "trust me" }))).code, "SELF_APPROVAL_FORBIDDEN");
  assert.equal((await codeOf(() => svc.approvePublication(owner("x"),
    d.id, { reason: "trust me" }))).code, "FORBIDDEN");
});

test("admin self-escalation: designation/acceptance only by the named account", async () => {
  const svc = new InstitutionOnboardingService();
  const d = await draft(svc);
  await svc.completeStep(owner(), d.id, "subdomain",
    { subdomain: "esc-school" });
  await svc.completeStep(owner(), d.id, "structure",
    { academicYear: 2027 });
  await svc.completeStep(owner(), d.id, "admin",
    { adminAccountId: "head-1" });
  // A third party cannot accept head-1's designation.
  assert.equal((await codeOf(() => svc.acceptAdmin(owner("attacker"),
    d.id))).code, "NOT_FOUND");
  // Pending admin cannot edit or approve anything yet.
  assert.equal((await codeOf(() => svc.completeStep(owner("head-1"),
    d.id, "website", {}))).code, "FORBIDDEN");
  // Transfer acceptance likewise only by the named account.
  svc.requestTransfer(owner(), d.id,
    { toAccountId: "successor", reason: "handover" });
  assert.equal((await codeOf(() => svc.acceptTransfer(
    owner("attacker"), d.id))).code, "NOT_FOUND");
  assert.equal(svc.get(owner(), d.id).ownerAccountId, "owner-1");
});

test("subdomain port taken/failure: no claim recorded, honest codes", async () => {
  let mode = "taken";
  const svc = new InstitutionOnboardingService({
    subdomainPort: { checkAvailable: async () => {
      if (mode === "throw") throw new Error("dns secret token=abc");
      return mode === "free";
    } } });
  const d = await draft(svc);
  assert.equal((await codeOf(() => svc.completeStep(owner(), d.id,
    "subdomain", { subdomain: "port-school" }))).code,
    "SUBDOMAIN_TAKEN");
  mode = "throw";
  const e = await codeOf(() => svc.completeStep(owner(), d.id,
    "subdomain", { subdomain: "port-school" }));
  assert.equal(e.code, "SUBDOMAIN_UNAVAILABLE");
  assert.ok(!JSON.stringify(e).includes("token=abc"));
  assert.equal(svc.get(owner(), d.id).subdomain, null);
  mode = "free";
  const ok = await svc.completeStep(owner(), d.id, "subdomain",
    { subdomain: "port-school" });
  assert.equal(ok.subdomain, "port-school");
});

test("verification port failure leaks nothing and claims nothing", async () => {
  const svc = new InstitutionOnboardingService({
    verificationPort: { verifyEiin: async () => {
      throw new Error("gov api key=xyz failed");
    } } });
  const d = svc.create(owner(), { idempotencyKey: "ver-key-0001",
    profile: profile({ eiin: "222222" }) });
  const e = await codeOf(() => svc.verifyEiin(owner(), d.id));
  assert.equal(e.code, "VERIFICATION_UNAVAILABLE");
  assert.ok(!JSON.stringify(e).includes("key=xyz"));
  assert.equal(svc.get(owner(), d.id).profile.eiinStatus,
    "unverified");
});

test("fake institution cannot gain trust: publish needs completion + ops + child-safety", async () => {
  const svc = new InstitutionOnboardingService();
  const d = svc.create(owner(), { idempotencyKey: "fake-key-001",
    profile: profile({ eiin: "999999" }) });
  await svc.completeStep(owner(), d.id, "subdomain",
    { subdomain: "fake-official-school".replace("official-", "") });
  // Not completed: ops approval still refuses.
  assert.equal((await codeOf(() => svc.approvePublication(ops, d.id,
    { reason: "seems real" }))).code, "NOT_COMPLETED");
  assert.equal((await codeOf(
    () => svc.publicView("fake-school"))).code, "NOT_FOUND");
});

test("create rate limit; script in name rejected; screen escapes", async () => {
  const svc = new InstitutionOnboardingService();
  for (let i = 0; i < 5; i++)
    svc.create(owner(), { idempotencyKey: `rate-key-000${i}` });
  assert.equal((await codeOf(() => svc.create(owner(),
    { idempotencyKey: "rate-key-9999" }))).code, "RATE_LIMITED");
  assert.equal((await codeOf(() => svc.create(owner("other"),
    { idempotencyKey: "xss-key-0001",
      profile: profile({ name: "<script>alert(1)</script>" }) }))).code,
    "VALIDATION");
  const screen = screenForWizard({ id: "x", status: "in_progress",
    publicationStatus: "unpublished", isPublic: false,
    profile: { name: "<b>X</b>", nameBn: null, type: "school",
      typeLabels: { bn: "বিদ্যালয়", en: "School" } },
    subdomain: null, pendingAdminAccountId: null, warnings: [],
    progress: { nextStep: "profile", percent: 0 },
    steps: Object.fromEntries(["profile", "subdomain", "structure",
      "admin", "website"].map((s) => [s, { status: "pending" }])),
    structure: null, website: null }, "bn");
  assert.equal(screen.institutionNameEscaped, "&lt;b&gt;X&lt;/b&gt;");
});

test("audit log: owner/ops only, full EIIN never in audit detail", async () => {
  const svc = new InstitutionOnboardingService();
  const d = svc.create(owner(), { idempotencyKey: "aud-key-0001",
    profile: profile({ eiin: "333333" }) });
  const log = svc.auditLog(owner(), d.id);
  assert.ok(!JSON.stringify(log).includes("333333"));
  assert.equal(svc.auditLog(ops, d.id).length, log.length);
  assert.equal(svc.verifyAuditChain(), true);
});
