import { test } from "node:test";
import assert from "node:assert/strict";
import { LicenseVerificationService,
  createLicenseVerificationRoutes } from "../index.js";

const dev = { tenantId: "t1", actorId: "dev1", role: "developer" };
const dev2 = { tenantId: "t1", actorId: "dev2", role: "developer" };
const other = { tenantId: "t2", actorId: "dev9", role: "developer" };
const reviewer = { tenantId: "platform", actorId: "rev1",
  role: "reviewer" };
const admin = { tenantId: "t1", actorId: "root1",
  role: "super_admin" };
const admin2 = { tenantId: "t2", actorId: "root9",
  role: "super_admin" };
const fp = (c) => c.repeat(64);
const NOW = 1_800_000_000_000;
const body = (over = {}) => ({
  declarationId: "theme-license", declarationType: "licensed",
  subjectKind: "theme", subjectId: "aurora-theme",
  subjectVersion: "1.0.0", scope: ["publish", "sell"],
  evidence: [{ kind: "license_document",
    ref: "vault:ev-secret-ref-1", sha256: fp("a") }],
  attestation: true, licensorName: "Aurora Studio",
  licenseName: "Extended License", ...over });
const verifiedPort = { verify: async () =>
  ({ verdict: "verified", proofHash: fp("e") }) };
const throwsCode = (fn, code) =>
  assert.throws(fn, (e) => e.code === code);
const rejectsCode = async (fn, code) =>
  assert.rejects(fn, (e) => e.code === code);
function setup(opts = {}) {
  const s = new LicenseVerificationService({ now: () => NOW,
    verificationPort: verifiedPort, ...opts });
  s.createDeclaration(dev, body());
  return s;
}

test("অন্য ভাড়াটে ও অন্য মালিকের সব পথ NOT_FOUND, তালিকা খালি", async () => {
  const s = setup();
  await s.verifyDeclaration(dev, "theme-license");
  for (const actor of [other, dev2, admin2]) {
    throwsCode(() => s.getDeclaration(actor, "theme-license"),
      "NOT_FOUND");
    throwsCode(() => s.status(actor, "theme-license"),
      "NOT_FOUND");
    throwsCode(() => s.amendDeclaration(actor, "theme-license",
      { attestation: true }), "NOT_FOUND");
    throwsCode(() => s.withdrawDeclaration(actor, "theme-license"),
      "NOT_FOUND");
    assert.equal(s.listDeclarations(actor).total, 0);
  }
  await rejectsCode(
    () => s.verifyDeclaration(other, "theme-license"), "NOT_FOUND");
  // একই ভাড়াটের সুপার-অ্যাডমিন দেখতে পারেন, অন্য ভাড়াটের নয়।
  assert.equal(s.getDeclaration(admin, "theme-license").state,
    "verified");
  throwsCode(() => s.stats(admin2) && s.getDeclaration(admin2,
    "theme-license"), "NOT_FOUND");
});

test("দেহে ক্ষেত্র ঢোকানো: অবস্থা, যাচাইয়ের দাবি, প্রমাণের বিষয়বস্তু সব বাতিল", () => {
  const s = new LicenseVerificationService({ now: () => NOW });
  const injected = [
    { tenantId: "t9" }, { actorId: "x" }, { role: "super_admin" },
    { ownerId: "x" }, { state: "verified" }, { verified: true },
    { proofHash: fp("e") }, { allowed: true },
    { publishAllowed: true }, { evidenceContent: "full text" },
    { content: "full text" }, { document: "full text" },
    { secret: "x" }, { auditChain: true }, { unknownField: 1 },
  ];
  for (const extra of injected)
    throwsCode(() => s.createDeclaration(dev, body(extra)),
      "FORBIDDEN_FIELD");
  // প্রমাণের ভিতরেও বিষয়বস্তুর ক্ষেত্র ঢোকে না।
  throwsCode(() => s.createDeclaration(dev, body({
    evidence: [{ kind: "license_document",
      ref: "vault:ev-1", sha256: fp("a"),
      content: "the whole license text" }] })),
  "FORBIDDEN_FIELD");
  assert.equal(s.listDeclarations(dev).total, 0);
});

test("ভূমিকার সীমা: পর্যালোচক সাধারণ পথে পড়তে বা লিখতে পারেন না, নিজের ঘোষণা বাতিলও নয়", async () => {
  const s = setup();
  throwsCode(() => s.createDeclaration(reviewer, body(
    { declarationId: "rev-own" })), "FORBIDDEN");
  throwsCode(() => s.getDeclaration(reviewer, "theme-license"),
    "FORBIDDEN");
  throwsCode(() => s.listDeclarations(reviewer), "FORBIDDEN");
  throwsCode(() => s.publishGate(reviewer,
    { subjectKind: "theme", subjectId: "aurora-theme",
      subjectVersion: "1.0.0", use: "publish" }), "FORBIDDEN");
  throwsCode(() => s.listConflicts(dev), "FORBIDDEN");
  throwsCode(() => s.stats(dev), "FORBIDDEN");
  throwsCode(() => s.auditTrail(dev), "FORBIDDEN");
  // পর্যালোচক নিজের মালিকানার ঘোষণা বাতিল করতে পারেন না।
  const own = { tenantId: "t1", actorId: "dev1",
    role: "reviewer" };
  throwsCode(() => s.revokeDeclaration(own, "theme-license",
    { reasonCode: "fraud_suspected", targetTenantId: "t1" }),
  "FORBIDDEN");
  throwsCode(() => s.createDeclaration(
    { tenantId: "t1", actorId: "x", role: "member" }, body()),
  "FORBIDDEN");
  throwsCode(() => s.createDeclaration(null, body()), "FORBIDDEN");
});

test("জাল প্রমাণ: গোপন-আকারের রেফারেন্স, ভুল ছাপ, পথ-আকারের রেফারেন্স বাতিল", () => {
  const s = new LicenseVerificationService({ now: () => NOW });
  const badRefs = ["sk-" + "x".repeat(24), "ghp_" + "x".repeat(24),
    "../etc/passwd", "has space in it", "a", "vault:ev 1"];
  for (const ref of badRefs)
    throwsCode(() => s.createDeclaration(dev, body({
      evidence: [{ kind: "license_document", ref,
        sha256: fp("a") }] })), "INVALID_DECLARATION");
  throwsCode(() => s.createDeclaration(dev, body({
    evidence: [{ kind: "license_document", ref: "vault:ev-1",
      sha256: "not-a-hash" }] })), "INVALID_DECLARATION");
  throwsCode(() => s.createDeclaration(dev, body({
    licensorName: "<script>alert(1)</script>" })),
  "INVALID_DECLARATION");
});

test("পোর্ট ছাড়া ভুয়া সাফল্য নেই; পোর্টের মিথ্যা বা অবোধ্য উত্তরেও অবস্থা বদলায় না", async () => {
  const noPort = new LicenseVerificationService(
    { now: () => NOW });
  noPort.createDeclaration(dev, body());
  await rejectsCode(
    () => noPort.verifyDeclaration(dev, "theme-license"),
    "VERIFICATION_PORT_UNBOUND");
  assert.equal(noPort.getDeclaration(dev, "theme-license").verified,
    false);
  const badPorts = [
    { verify: async () => true },
    { verify: async () => ({ verdict: "verified" }) },
    { verify: async () => ({ verdict: "verified",
        proofHash: "nope" }) },
    { verify: async () => ({ verdict: "rejected",
        proofHash: fp("e") }) },
    { verify: async () => { throw new Error("down"); } },
  ];
  for (const verificationPort of badPorts) {
    const s = new LicenseVerificationService({ now: () => NOW,
      verificationPort });
    s.createDeclaration(dev, body());
    await rejectsCode(
      () => s.verifyDeclaration(dev, "theme-license"),
      "VERIFICATION_FAILED");
    const d = s.getDeclaration(dev, "theme-license");
    assert.equal(d.state, "pending_verification");
    assert.equal(d.verified, false);
  }
});

test("যাচাই এড়ানো যায় না: দরজা, সংশোধন বা বাতিল-তোলা দিয়ে verified হয় না", async () => {
  const s = new LicenseVerificationService({ now: () => NOW });
  s.createDeclaration(dev, body());
  assert.equal(s.publishGate(dev, { subjectKind: "theme",
    subjectId: "aurora-theme", subjectVersion: "1.0.0",
    use: "publish" }).allowed, false);
  s.amendDeclaration(dev, "theme-license",
    { attestation: true, scope: ["publish", "sell", "modify",
      "redistribute"] });
  assert.equal(s.getDeclaration(dev, "theme-license").verified,
    false);
  // বাতিল ঘোষণা কোনো পথে ফিরে আসে না।
  s.revokeDeclaration(dev, "theme-license",
    { reasonCode: "owner_request" });
  throwsCode(() => s.withdrawDeclaration(dev, "theme-license"),
    "INVALID_STATE");
  await rejectsCode(
    () => s.verifyDeclaration(dev, "theme-license"),
    "INVALID_STATE");
});

test("প্রমাণের রেফারেন্স ও ছাপ অডিট, পর্যালোচক ও পর্দায় ফাঁস হয় না", async () => {
  const s = setup();
  await s.verifyDeclaration(dev, "theme-license");
  s.publishGate(dev, { subjectKind: "theme",
    subjectId: "aurora-theme", subjectVersion: "1.0.0",
    use: "publish" });
  const audit = s.auditTrail(reviewer);
  const auditText = JSON.stringify(audit);
  assert.equal(auditText.includes("vault:ev-secret-ref-1"), false);
  assert.equal(auditText.includes(fp("a")), false);
  assert.equal(auditText.includes("Aurora Studio"), false);
  assert.equal(audit.auditChain, false);
  // সুপার-অ্যাডমিনের অডিট নিজের ভাড়াটেতেই সীমাবদ্ধ।
  assert.ok(s.auditTrail(admin).entries
    .every((e) => e.tenantId === "t1"));
  const revoked = s.revokeDeclaration(reviewer, "theme-license",
    { reasonCode: "fraud_suspected", targetTenantId: "t1" });
  assert.equal(JSON.stringify(revoked)
    .includes("vault:ev-secret-ref-1"), false);
  assert.equal(JSON.stringify(revoked).includes(fp("a")), false);
});

test("অন্যের লাইসেন্স ব্যবহার: অন্যের ঘোষণা-পরিচয় নেওয়া বা দরজায় কাজে লাগানো যায় না", async () => {
  const s = setup();
  await s.verifyDeclaration(dev, "theme-license");
  // অন্য ভাড়াটে একই বিষয়ে দাবি করলে বিরোধ-আটক, অনুমতি নয়।
  const rival = s.createDeclaration(other, body(
    { declarationId: "stolen-claim" }));
  assert.equal(rival.state, "conflict_hold");
  assert.equal(s.publishGate(other, { subjectKind: "theme",
    subjectId: "aurora-theme", subjectVersion: "1.0.0",
    use: "sell" }).allowed, false);
  // একই ভাড়াটের অন্য মালিক একই পরিচয়ে ঘোষণা বসাতে পারেন না।
  throwsCode(() => s.createDeclaration(dev2, body()),
    "NOT_FOUND");
});

test("বন্ধ অবস্থায় নিরাপত্তার পথ: বাতিল চলে, দরজা বন্ধ, নতুন ঘোষণা নয়", async () => {
  const s = setup();
  await s.verifyDeclaration(dev, "theme-license");
  s.writesEnabled = false;
  throwsCode(() => s.createDeclaration(dev, body(
    { declarationId: "new-one", subjectId: "other-theme" })),
  "MODULE_DISABLED");
  await rejectsCode(
    () => s.verifyDeclaration(dev, "theme-license"),
    "MODULE_DISABLED");
  assert.equal(s.publishGate(dev, { subjectKind: "theme",
    subjectId: "aurora-theme", subjectVersion: "1.0.0",
    use: "publish" }).allowed, false);
  assert.equal(s.revokeDeclaration(reviewer, "theme-license",
    { reasonCode: "rights_holder_request",
      targetTenantId: "t1" }).state, "revoked");
});

test("পথ-স্তরে ভূমিকা-দাবি ও প্রমাণের বিষয়বস্তু বাতিল, ত্রুটিতে ফাঁস নেই", async () => {
  const s = setup();
  const handle = createLicenseVerificationRoutes(s);
  const injected = await handle({ method: "POST",
    path: "/api/developer/license-verification/declarations",
    actor: dev, body: body({ declarationId: "x-1",
      role: "super_admin", verified: true }) });
  assert.equal(injected.status, 400);
  assert.equal(injected.body.error.code, "FORBIDDEN_FIELD");
  const cross = await handle({ method: "GET",
    path: "/api/developer/license-verification/declarations/theme-license",
    actor: other });
  assert.equal(cross.status, 404);
  assert.equal(JSON.stringify(cross.body)
    .includes("vault:ev-secret-ref-1"), false);
  const auditAsDev = await handle({ method: "GET",
    path: "/api/admin/developer/license-verification/audit",
    actor: dev });
  assert.equal(auditAsDev.status, 403);
});

test("যাচাই-চেষ্টার সীমা: বারবার চেষ্টায় হার-সীমা, অবস্থা অপেক্ষমাণই", async () => {
  const s = new LicenseVerificationService({ now: () => NOW });
  s.createDeclaration(dev, body());
  for (let i = 0; i < 20; i++)
    await rejectsCode(
      () => s.verifyDeclaration(dev, "theme-license"),
      "VERIFICATION_PORT_UNBOUND");
  await rejectsCode(
    () => s.verifyDeclaration(dev, "theme-license"),
    "RATE_LIMITED");
  assert.equal(s.getDeclaration(dev, "theme-license").state,
    "pending_verification");
});
