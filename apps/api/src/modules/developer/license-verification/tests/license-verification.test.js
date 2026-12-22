import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { LicenseVerificationService,
  licenseVerificationScreen, createLicenseVerificationRoutes,
  LICENSE_VERIFICATION_ROUTES, DECLARATION_TYPES, SUBJECT_KINDS,
  RIGHTS_USES, LICENSE_ROLES, DECLARATION_STATES, EVIDENCE_KINDS,
  errorMessages } from "../index.js";

const dev = { tenantId: "t1", actorId: "dev1", role: "developer" };
const dev2 = { tenantId: "t1", actorId: "dev2", role: "developer" };
const other = { tenantId: "t2", actorId: "dev9", role: "developer" };
const reviewer = { tenantId: "platform", actorId: "rev1",
  role: "reviewer" };
const admin = { tenantId: "t1", actorId: "root1",
  role: "super_admin" };
const fp = (c) => c.repeat(64);
const NOW = 1_800_000_000_000;
const licensedBody = (over = {}) => ({
  declarationId: "theme-license", declarationType: "licensed",
  subjectKind: "theme", subjectId: "aurora-theme",
  subjectVersion: "1.0.0", scope: ["publish", "sell"],
  evidence: [{ kind: "license_document",
    ref: "vault:ev-license-1", sha256: fp("a") }],
  attestation: true, licensorName: "Aurora Studio",
  licenseName: "Extended License", ...over });
const originalBody = (over = {}) => ({
  declarationId: "plugin-original", declarationType: "original",
  subjectKind: "plugin", subjectId: "seo-helper",
  subjectVersion: "2.1.0", scope: ["publish"],
  evidence: [{ kind: "attestation", ref: "vault:ev-att-1",
    sha256: fp("b") },
    { kind: "source_history", ref: "vault:ev-hist-1",
      sha256: fp("c") }],
  attestation: true, creatorName: "Dev One", ...over });
const publicBody = (over = {}) => ({
  declarationId: "content-public",
  declarationType: "public_domain", subjectKind: "content",
  subjectId: "old-poems", subjectVersion: "1.0.0",
  scope: ["publish", "redistribute"],
  evidence: [{ kind: "source_record", ref: "vault:ev-src-1",
    sha256: fp("d") }],
  attestation: true, sourceName: "Public archive", ...over });
const verifiedPort = { verify: async () =>
  ({ verdict: "verified", proofHash: fp("e") }) };
const throwsCode = (fn, code) =>
  assert.throws(fn, (e) => e.code === code);
const rejectsCode = async (fn, code) =>
  assert.rejects(fn, (e) => e.code === code);
const gateBody = (over = {}) => ({ subjectKind: "theme",
  subjectId: "aurora-theme", subjectVersion: "1.0.0",
  use: "publish", ...over });

test("গণনা: ধরন ৩, বিষয় ৪, ব্যবহার ৪, ভূমিকা ৩, অবস্থা ৭, প্রমাণ ৭, পথ ১৪", () => {
  assert.equal(DECLARATION_TYPES.length, 3);
  assert.equal(SUBJECT_KINDS.length, 4);
  assert.equal(RIGHTS_USES.length, 4);
  assert.equal(LICENSE_ROLES.length, 3);
  assert.equal(DECLARATION_STATES.length, 7);
  assert.equal(EVIDENCE_KINDS.length, 7);
  assert.equal(LICENSE_VERIFICATION_ROUTES.length, 14);
  assert.equal(new Set(LICENSE_VERIFICATION_ROUTES).size, 14);
});

test("তিন ধরনের ঘোষণা অপেক্ষমাণ অবস্থায় তৈরি হয়, যাচাইকৃত নয়", () => {
  const s = new LicenseVerificationService({ now: () => NOW });
  for (const body of [licensedBody(), originalBody(),
    publicBody()]) {
    const d = s.createDeclaration(dev, body);
    assert.equal(d.state, "pending_verification");
    assert.equal(d.verified, false);
    assert.equal(d.verificationPortBound, false);
  }
  assert.equal(s.listDeclarations(dev).total, 3);
  const st = s.status(dev, "theme-license");
  assert.equal(st.verified, false);
  assert.equal(st.blockedReason, "pending_verification");
});

test("প্রমাণ ছাড়া বা ভুল ধরনের প্রমাণে ঘোষণা হয় না", () => {
  const s = new LicenseVerificationService({ now: () => NOW });
  throwsCode(() => s.createDeclaration(dev,
    licensedBody({ evidence: [] })), "EVIDENCE_REQUIRED");
  throwsCode(() => s.createDeclaration(dev, licensedBody({
    evidence: [{ kind: "attestation", ref: "vault:x-1",
      sha256: fp("a") }] })), "EVIDENCE_REQUIRED");
  throwsCode(() => s.createDeclaration(dev, originalBody({
    evidence: [{ kind: "source_history", ref: "vault:x-2",
      sha256: fp("a") }] })), "EVIDENCE_REQUIRED");
  throwsCode(() => s.createDeclaration(dev, publicBody({
    evidence: [{ kind: "rights_statement", ref: "vault:x-3",
      sha256: fp("a") }] })), "EVIDENCE_REQUIRED");
  throwsCode(() => s.createDeclaration(dev,
    licensedBody({ attestation: false })),
  "ATTESTATION_REQUIRED");
  throwsCode(() => s.createDeclaration(dev,
    licensedBody({ licensorName: undefined })),
  "INVALID_DECLARATION");
  assert.equal(s.listDeclarations(dev).total, 0);
});

test("অস্পষ্ট পরিধি, সার্বজনীন পরিধি ও ভুল বিষয় বাতিল", () => {
  const s = new LicenseVerificationService({ now: () => NOW });
  for (const scope of [[], ["*"], ["all"], ["publish", "publish"],
    ["publish", "fly"]])
    throwsCode(() => s.createDeclaration(dev,
      licensedBody({ scope })), "INVALID_DECLARATION");
  throwsCode(() => s.createDeclaration(dev,
    licensedBody({ subjectVersion: "1.0" })),
  "INVALID_DECLARATION");
  throwsCode(() => s.createDeclaration(dev,
    licensedBody({ declarationType: "borrowed" })),
  "INVALID_DECLARATION");
});

test("পোর্ট অসংযুক্তে যাচাই সৎ ৫০৩, অবস্থা অপেক্ষমাণই, দরজা বন্ধ", async () => {
  const s = new LicenseVerificationService({ now: () => NOW });
  s.createDeclaration(dev, licensedBody());
  await rejectsCode(() => s.verifyDeclaration(dev, "theme-license"),
    "VERIFICATION_PORT_UNBOUND");
  const d = s.getDeclaration(dev, "theme-license");
  assert.equal(d.state, "pending_verification");
  assert.equal(d.verified, false);
  assert.equal(d.verificationAttempts, 1);
  assert.equal(d.lastVerificationError,
    "VERIFICATION_PORT_UNBOUND");
  const gate = s.publishGate(dev, gateBody());
  assert.equal(gate.allowed, false);
  assert.equal(gate.reason, "pending_verification");
});

test("পোর্টের প্রমাণ-ছাপসহ সিদ্ধান্তেই যাচাইকৃত, দরজা পরিধি মানে", async () => {
  const s = new LicenseVerificationService({ now: () => NOW,
    verificationPort: verifiedPort });
  s.createDeclaration(dev, licensedBody());
  const d = await s.verifyDeclaration(dev, "theme-license");
  assert.equal(d.state, "verified"); assert.equal(d.verified, true);
  assert.equal(s.publishGate(dev, gateBody()).allowed, true);
  assert.equal(s.publishGate(dev,
    gateBody({ use: "sell" })).allowed, true);
  const modify = s.publishGate(dev, gateBody({ use: "modify" }));
  assert.equal(modify.allowed, false);
  assert.equal(modify.reason, "scope_not_covered");
  const otherVersion = s.publishGate(dev,
    gateBody({ subjectVersion: "2.0.0" }));
  assert.equal(otherVersion.allowed, false);
  assert.equal(otherVersion.reason, "no_declaration");
});

test("পোর্ট বাতিল করলে বাতিল অবস্থা, কারণের কোডসহ, দরজা বন্ধ", async () => {
  const s = new LicenseVerificationService({ now: () => NOW,
    verificationPort: { verify: async () =>
      ({ verdict: "rejected", proofHash: fp("f"),
        reasonCode: "fraud_suspected" }) } });
  s.createDeclaration(dev, licensedBody());
  const d = await s.verifyDeclaration(dev, "theme-license");
  assert.equal(d.state, "rejected");
  assert.equal(d.reasonCode, "fraud_suspected");
  assert.equal(s.publishGate(dev, gateBody()).allowed, false);
});

test("মেয়াদ পেরোলে যাচাইকৃত ঘোষণা মেয়াদোত্তীর্ণ, দরজা বন্ধ; নবায়নে আবার অপেক্ষমাণ", async () => {
  let now = NOW;
  const s = new LicenseVerificationService({ now: () => now,
    verificationPort: verifiedPort });
  s.createDeclaration(dev, licensedBody(
    { expiresAtMs: NOW + 1000 }));
  await s.verifyDeclaration(dev, "theme-license");
  assert.equal(s.publishGate(dev, gateBody()).allowed, true);
  now = NOW + 1000;
  const gate = s.publishGate(dev, gateBody());
  assert.equal(gate.allowed, false);
  assert.equal(gate.reason, "expired");
  assert.equal(s.getDeclaration(dev, "theme-license").state,
    "expired");
  const renewed = s.amendDeclaration(dev, "theme-license", {
    attestation: true, expiresAtMs: NOW + 5000,
    evidence: [{ kind: "license_document",
      ref: "vault:ev-license-2", sha256: fp("1") }] });
  assert.equal(renewed.state, "pending_verification");
  assert.equal(renewed.verified, false);
  await s.verifyDeclaration(dev, "theme-license");
  assert.equal(s.publishGate(dev, gateBody()).allowed, true);
});

test("অতীতের মেয়াদে ঘোষণা বা সংশোধন হয় না", () => {
  const s = new LicenseVerificationService({ now: () => NOW });
  throwsCode(() => s.createDeclaration(dev,
    licensedBody({ expiresAtMs: NOW - 1 })), "EXPIRED");
  s.createDeclaration(dev, licensedBody());
  throwsCode(() => s.amendDeclaration(dev, "theme-license",
    { attestation: true, expiresAtMs: NOW }), "EXPIRED");
  assert.equal(s.getDeclaration(dev, "theme-license").state,
    "pending_verification");
});

test("বাতিল হলে দরজা বন্ধ, বসানো কপির পর্যালোচনা চিহ্নিত, আবার যাচাই নয়", async () => {
  const s = new LicenseVerificationService({ now: () => NOW,
    verificationPort: verifiedPort });
  s.createDeclaration(dev, licensedBody());
  await s.verifyDeclaration(dev, "theme-license");
  const revoked = s.revokeDeclaration(reviewer, "theme-license",
    { reasonCode: "rights_holder_request",
      targetTenantId: "t1" });
  assert.equal(revoked.state, "revoked");
  assert.equal(revoked.existingInstallsAction, "review_required");
  assert.equal(revoked.evidence[0].ref, undefined);
  const gate = s.publishGate(dev, gateBody());
  assert.equal(gate.allowed, false);
  assert.equal(gate.reason, "revoked");
  await rejectsCode(() => s.verifyDeclaration(dev, "theme-license"),
    "INVALID_STATE");
  throwsCode(() => s.amendDeclaration(dev, "theme-license",
    { attestation: true }), "INVALID_STATE");
});

test("নিজে তুলে নেওয়া যায়; তুলে নেওয়ার পর দরজা বন্ধ", async () => {
  const s = new LicenseVerificationService({ now: () => NOW,
    verificationPort: verifiedPort });
  s.createDeclaration(dev, licensedBody());
  await s.verifyDeclaration(dev, "theme-license");
  assert.equal(s.withdrawDeclaration(dev, "theme-license").state,
    "withdrawn");
  assert.equal(s.withdrawDeclaration(dev, "theme-license").state,
    "withdrawn");
  assert.equal(s.publishGate(dev, gateBody()).reason, "withdrawn");
});

test("সংশোধনে আগের যাচাই থাকে না; ব্যর্থ সংশোধনে আংশিক বদল নয়", async () => {
  const s = new LicenseVerificationService({ now: () => NOW,
    verificationPort: verifiedPort });
  s.createDeclaration(dev, licensedBody());
  await s.verifyDeclaration(dev, "theme-license");
  throwsCode(() => s.amendDeclaration(dev, "theme-license", {
    attestation: true, scope: ["publish", "sell", "modify"],
    evidence: [] }), "EVIDENCE_REQUIRED");
  const after = s.getDeclaration(dev, "theme-license");
  assert.equal(after.state, "verified");
  assert.deepEqual(after.scope, ["publish", "sell"]);
  const amended = s.amendDeclaration(dev, "theme-license", {
    attestation: true, scope: ["publish"] });
  assert.equal(amended.state, "pending_verification");
  assert.equal(s.publishGate(dev, gateBody()).allowed, false);
});

test("একই বিষয়ে অন্যের দাবিতে বিরোধ-আটক; মীমাংসায় দুই পথ", async () => {
  const s = new LicenseVerificationService({ now: () => NOW,
    verificationPort: verifiedPort });
  s.createDeclaration(dev, licensedBody());
  await s.verifyDeclaration(dev, "theme-license");
  const rival = s.createDeclaration(other, licensedBody({
    declarationId: "rival-claim", licensorName: "Other Studio" }));
  assert.equal(rival.state, "conflict_hold");
  assert.equal(JSON.stringify(rival).includes("dev1"), false);
  await rejectsCode(
    () => s.verifyDeclaration(other, "rival-claim"),
    "CONFLICT_HOLD");
  assert.equal(s.publishGate(other, gateBody()).allowed, false);
  const conflicts = s.listConflicts(reviewer);
  assert.equal(conflicts.total, 1);
  assert.equal(JSON.stringify(conflicts)
    .includes("vault:ev-license-1"), false);
  const dismissed = s.resolveConflict(reviewer, "rival-claim", {
    targetTenantId: "t2", decision: "dismiss_new",
    reasonCode: "conflict_dismissed" });
  assert.equal(dismissed.state, "rejected");
  assert.equal(s.publishGate(dev, gateBody()).allowed, true);
});

test("বিরোধে নতুন দাবি টিকলে আগেরটি বাতিল, নতুনটি অপেক্ষমাণ", async () => {
  const s = new LicenseVerificationService({ now: () => NOW,
    verificationPort: verifiedPort });
  s.createDeclaration(dev, licensedBody());
  await s.verifyDeclaration(dev, "theme-license");
  s.createDeclaration(other, licensedBody(
    { declarationId: "rival-claim" }));
  const upheld = s.resolveConflict(reviewer, "rival-claim", {
    targetTenantId: "t2", decision: "uphold_new",
    reasonCode: "rights_holder_request" });
  assert.equal(upheld.state, "pending_verification");
  assert.equal(s.getDeclaration(dev, "theme-license").state,
    "revoked");
  assert.equal(s.publishGate(dev, gateBody()).allowed, false);
  await s.verifyDeclaration(other, "rival-claim");
  assert.equal(s.publishGate(other, gateBody()).allowed, true);
});

test("দ্বৈত জমা একই ফল, ভিন্ন ঘোষণায় সংঘর্ষ; পুনরাবৃত্তি-চাবি মানে", () => {
  const s = new LicenseVerificationService({ now: () => NOW });
  s.createDeclaration(dev, licensedBody(
    { idempotencyKey: "k1" }));
  assert.equal(s.createDeclaration(dev, licensedBody(
    { idempotencyKey: "k1" })).duplicate, true);
  assert.equal(s.createDeclaration(dev,
    licensedBody()).duplicate, true);
  throwsCode(() => s.createDeclaration(dev, licensedBody(
    { idempotencyKey: "k1", scope: ["publish"] })),
  "IDEMPOTENCY_CONFLICT");
  throwsCode(() => s.createDeclaration(dev, licensedBody(
    { scope: ["publish"] })), "INVALID_STATE");
  assert.equal(s.listDeclarations(dev).total, 1);
});

test("ঘোষণা না থাকলে দরজা বন্ধ, অন্যের যাচাইকৃত ঘোষণা দিয়েও নয়", async () => {
  const s = new LicenseVerificationService({ now: () => NOW,
    verificationPort: verifiedPort });
  assert.equal(s.publishGate(dev, gateBody()).reason,
    "no_declaration");
  s.createDeclaration(dev, licensedBody());
  await s.verifyDeclaration(dev, "theme-license");
  assert.equal(s.publishGate(dev2, gateBody()).allowed, false);
  assert.equal(s.publishGate(other, gateBody()).allowed, false);
});

test("লেখা বন্ধ ও কিল-সুইচে তৈরি/যাচাই আটকায়, প্রত্যাহার-বাতিল-দরজা চলে", async () => {
  for (const opts of [{ writesEnabled: false },
    { killSwitch: { isEnabled: () => false } }]) {
    const s = new LicenseVerificationService({ now: () => NOW,
      verificationPort: verifiedPort, ...opts });
    throwsCode(() => s.createDeclaration(dev, licensedBody()),
      "MODULE_DISABLED");
  }
  const s = new LicenseVerificationService({ now: () => NOW,
    verificationPort: verifiedPort });
  s.createDeclaration(dev, licensedBody());
  await s.verifyDeclaration(dev, "theme-license");
  s.writesEnabled = false;
  const gate = s.publishGate(dev, gateBody());
  assert.equal(gate.allowed, false);
  assert.equal(gate.reason, "module_disabled");
  assert.equal(s.withdrawDeclaration(dev, "theme-license").state,
    "withdrawn");
});

test("পর্দা: সৎ খালি অবস্থা, এক ভাষা-বদল, মোবাইল, প্রমাণ-রেফারেন্স নেই", () => {
  const empty = licenseVerificationScreen({}, "bn");
  assert.equal(empty.languageToggle.count, 1);
  assert.equal(empty.layout, "mobile-first");
  assert.ok(empty.emptyLabel.includes("কোনো লাইসেন্স ঘোষণা নেই"));
  assert.ok(empty.portUnboundLabel.includes("অপেক্ষমাণ"));
  const s = new LicenseVerificationService({ now: () => NOW });
  const d = s.createDeclaration(dev, licensedBody());
  const bn = licenseVerificationScreen(
    { declarations: [d] }, "bn");
  assert.equal(bn.cards[0].verified, false);
  assert.equal(bn.cards[0].publishBlocked, true);
  assert.equal(bn.cards[0].canVerify, false);
  assert.equal(JSON.stringify(bn)
    .includes("vault:ev-license-1"), false);
  const en = licenseVerificationScreen(
    { declarations: [d], verificationPortBound: true }, "en");
  assert.ok(en.cards[0].stateLabel.includes("pending"));
  assert.equal(en.cards[0].canVerify, true);
  assert.equal(en.portUnboundLabel, null);
});

test("পথ-কারখানা HTTP আকারে পুরো প্রবাহ; ভুল পদ্ধতিতে ৪০৫, অজানায় ৪০৪", async () => {
  const s = new LicenseVerificationService({ now: () => NOW });
  const handle = createLicenseVerificationRoutes(s);
  const created = await handle({ method: "POST",
    path: "/api/developer/license-verification/declarations",
    actor: dev, body: licensedBody() });
  assert.equal(created.status, 201);
  const verify = await handle({ method: "POST",
    path: "/api/developer/license-verification/declarations/theme-license/verify",
    actor: dev, body: {} });
  assert.equal(verify.status, 503);
  assert.equal(verify.body.error.code,
    "VERIFICATION_PORT_UNBOUND");
  assert.ok(verify.body.error.messages.bn.includes("অপেক্ষমাণ"));
  assert.ok(verify.body.error.messages.en.includes("pending"));
  const status = await handle({ method: "GET",
    path: "/api/developer/license-verification/declarations/theme-license/status",
    actor: dev });
  assert.equal(status.body.verified, false);
  const gate = await handle({ method: "POST",
    path: "/api/developer/license-verification/publish-gate",
    actor: dev, body: gateBody() });
  assert.equal(gate.body.allowed, false);
  const screen = await handle({ method: "GET",
    path: "/api/developer/license-verification/screen",
    actor: dev, query: { locale: "en" } });
  assert.equal(screen.body.screen.cards.length, 1);
  assert.equal((await handle({ method: "DELETE",
    path: "/api/developer/license-verification/declarations",
    actor: dev })).status, 405);
  assert.equal((await handle({ method: "GET",
    path: "/api/developer/license-verification/declarations/%E0%A4%A",
    actor: dev })).status, 404);
  assert.equal((await handle({ method: "GET",
    path: "/api/unknown", actor: dev })).status, 404);
});

test("মাইগ্রেশন পাঠে যাচাই: ৪ টেবিলে বাধ্যতামূলক সারি-নিরাপত্তা ও down, প্রমাণের বিষয়বস্তুর কলাম নেই", () => {
  const up = readFileSync(new URL(
    "../migrations/0001_license_verification.sql",
    import.meta.url), "utf8");
  const down = readFileSync(new URL(
    "../migrations/0001_license_verification.down.sql",
    import.meta.url), "utf8");
  for (const t of ["license_verification_declarations",
    "license_verification_evidence",
    "license_verification_checks",
    "license_verification_audit"]) {
    assert.ok(up.includes(`CREATE TABLE ${t}`), t);
    assert.ok(up.includes(
      `ALTER TABLE ${t}`), t);
    assert.ok(down.includes(`DROP TABLE IF EXISTS ${t}`), t);
  }
  assert.equal(up.match(/FORCE ROW LEVEL SECURITY/g).length, 4);
  assert.ok(up.includes("state <> 'verified'"));
  assert.ok(up.includes("verification_proof_hash IS NOT NULL"));
  assert.equal(/evidence_content|document_content|content text/
    .test(up), false);
  assert.ok(up.includes("NOT applied to any live"));
});

test("পরিসংখ্যানে গ্রাহক ০, আয় ০, পাইলট ০; পোর্টের অবস্থা সৎ", () => {
  const s = new LicenseVerificationService({ now: () => NOW });
  s.createDeclaration(dev, licensedBody());
  const stats = s.stats(admin);
  assert.equal(stats.customers, 0);
  assert.equal(stats.revenue, 0);
  assert.equal(stats.pilot, 0);
  assert.equal(stats.verified, 0);
  assert.equal(stats.verificationPortBound, false);
  assert.equal(stats.auditChain, false);
  assert.ok(errorMessages("VERIFICATION_PORT_UNBOUND").bn
    .includes("যাচাইকৃত বলে ধরা হয়নি"));
});

test("নিজের একই বিষয়ে দ্বিতীয় সক্রিয় ঘোষণা নয়; সংশোধনে যাচাই-চেষ্টা নতুন করে", async () => {
  const s = new LicenseVerificationService({ now: () => NOW });
  s.createDeclaration(dev, licensedBody());
  throwsCode(() => s.createDeclaration(dev, licensedBody(
    { declarationId: "second-claim" })), "INVALID_STATE");
  for (let i = 0; i < 20; i++)
    await rejectsCode(
      () => s.verifyDeclaration(dev, "theme-license"),
      "VERIFICATION_PORT_UNBOUND");
  await rejectsCode(
    () => s.verifyDeclaration(dev, "theme-license"),
    "RATE_LIMITED");
  s.amendDeclaration(dev, "theme-license", { attestation: true,
    evidence: [{ kind: "license_document",
      ref: "vault:ev-license-9", sha256: fp("9") }] });
  await rejectsCode(
    () => s.verifyDeclaration(dev, "theme-license"),
    "VERIFICATION_PORT_UNBOUND");
  throwsCode(() => s.createDeclaration(dev, licensedBody({
    declarationId: "url-ref", subjectId: "other-theme",
    evidence: [{ kind: "license_document",
      ref: "https://example.com/license.pdf",
      sha256: fp("a") }] })), "INVALID_DECLARATION");
});
