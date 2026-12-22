import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DocumentReconciliationService } from "../service.js";
import { createDocumentReconciliationRoutes } from "../routes.js";
import { ERROR_TEXT } from "../errors.js";

const keeper = { tenantId: "t1", actorId: "keeper-1",
  role: "doc_keeper", staffGrant: true };
const owner = { tenantId: "t1", actorId: "owner-1",
  role: "tenant_admin" };
const qa = { tenantId: "t1", actorId: "qa-1", role: "qa",
  staffGrant: true };
const admin = { tenantId: "t1", actorId: "admin-1",
  role: "super_admin", staffGrant: true };
const docBody = { docKey: "api-guide", titleBn: "এপিআই নির্দেশিকা",
  titleEn: "API guide", moduleRef: "platform/orders",
  sourceRef: "docs/api-guide.md", docVersion: "v3" };
const claimBody = { claimKey: "one", kind: "api_route",
  statementBn: "নথি বলছে পথটি আছে", statementEn: "Doc says route exists",
  expectedRef: "POST:/api/orders", sourceLocation: "section-2" };
const truth = async ({ claimId, expectedRef }) => ({
  found: true, actualRef: expectedRef, claimId, expectedRef,
  verificationRef: `inv-${claimId}` });

test("staff grant বাঁধা না থাকলে কর্মী ভূমিকা denied", async () => {
  const svc = new DocumentReconciliationService({ truthPort: truth });
  const unboundKeeper = { ...keeper, staffGrant: false };
  assert.throws(() => svc.registerDoc(unboundKeeper, docBody),
    (e) => e.code === "FORBIDDEN");
  svc.registerDoc(keeper, docBody);
  svc.addClaim(keeper, "api-guide", claimBody);
  const unboundQa = { tenantId: "t1", actorId: "qa-x", role: "qa" };
  await assert.rejects(
    () => svc.verifyClaim(unboundQa, "api-guide", "cl-1"),
    (e) => e.code === "FORBIDDEN");
  assert.throws(() => svc.reconcileDoc(
    { ...admin, staffGrant: undefined }, "api-guide"),
    (e) => e.code === "FORBIDDEN");
  assert.throws(() => svc.auditTrail(qa),
    (e) => e.code === "FORBIDDEN");
  const member = { tenantId: "t1", actorId: "m1", role: "member" };
  assert.throws(() => svc.addClaim(member, "api-guide",
    { ...claimBody, claimKey: "two" }),
    (e) => e.code === "FORBIDDEN");
});

test("অন্য ভাড়াটের নথি, দাবি ও অমিল NOT_FOUND", async () => {
  const svc = new DocumentReconciliationService({ truthPort: truth });
  svc.registerDoc(keeper, docBody);
  svc.addClaim(keeper, "api-guide", claimBody);
  const other = { tenantId: "t2", actorId: "qa-9", role: "qa",
    staffGrant: true };
  assert.throws(() => svc.getDoc(other, "api-guide"),
    (e) => e.code === "NOT_FOUND" && e.status === 404);
  await assert.rejects(
    () => svc.verifyClaim(other, "api-guide", "cl-1"),
    (e) => e.code === "NOT_FOUND");
  assert.equal(svc.listDocs(other).total, 0);
  const handle = createDocumentReconciliationRoutes(svc);
  const r = await handle({ method: "GET",
    path: "/api/platform/document-reconciliation/docs/api-guide",
    actor: other });
  assert.equal(r.status, 404);
  assert.ok(r.body.error.messages.bn.length > 0);
  assert.ok(r.body.error.messages.en.length > 0);
});

test("দেহ থেকে ভূমিকা, মিল বা যাচাইয়ের ফল বসানো যায় না", async () => {
  const svc = new DocumentReconciliationService({ truthPort: truth });
  for (const extra of [{ role: "super_admin" }, { staffGrant: true },
    { matched: true }, { reconciled: true },
    { actualRef: "POST:/api/orders" }, { verificationRef: "x" },
    { tenantId: "t2" }, { auditChain: true }])
    assert.throws(() => svc.registerDoc(keeper,
      { ...docBody, ...extra }),
      (e) => e.code === "FORBIDDEN_FIELD");
  svc.registerDoc(keeper, docBody);
  assert.throws(() => svc.addClaim(keeper, "api-guide",
    { ...claimBody, status: "matched" }),
    (e) => e.code === "FORBIDDEN_FIELD");
});

test("পোর্টের অসঙ্গত বা ভুয়া উত্তর unknown, মিল নয়", async () => {
  for (const port of [
    async () => ({ found: true, actualRef: "POST:/api/orders" }),
    async () => ({ found: true, actualRef: "POST:/api/orders",
      claimId: "cl-999", verificationRef: "inv-x" }),
    async () => { throw new Error("down"); },
    async () => ({ found: "yes", verificationRef: "inv-x" }),
  ]) {
    const svc = new DocumentReconciliationService(
      { truthPort: port });
    svc.registerDoc(keeper, docBody);
    svc.addClaim(keeper, "api-guide", claimBody);
    const r = await svc.verifyClaim(qa, "api-guide", "cl-1");
    assert.equal(r.claim.status, "unknown");
    assert.equal(r.doc.reconciled, false);
  }
});

test("kill-switch-এ নতুন কাজ বন্ধ, আটকানো-প্রত্যাহার-ফেরত চলে", async () => {
  let enabled = true;
  const svc = new DocumentReconciliationService({
    truthPort: truth,
    killSwitch: { isEnabled: () => enabled } });
  svc.registerDoc(keeper, docBody);
  svc.addClaim(keeper, "api-guide", claimBody);
  await svc.verifyAll(qa, "api-guide");
  const qa2 = { tenantId: "t1", actorId: "qa-2", role: "qa",
    staffGrant: true };
  svc.reconcileDoc(qa2, "api-guide");
  enabled = false;
  assert.throws(() => svc.registerDoc(keeper,
    { ...docBody, docKey: "other-doc" }),
    (e) => e.code === "MODULE_DISABLED" && e.status === 503);
  assert.throws(() => svc.addClaim(keeper, "api-guide",
    { ...claimBody, claimKey: "two" }),
    (e) => e.code === "MODULE_DISABLED");
  await assert.rejects(() => svc.verifyAll(qa, "api-guide"),
    (e) => e.code === "MODULE_DISABLED");
  const revoked = svc.revokeReconciliation(qa, "api-guide",
    { reason: "সন্দেহে মিলন ফেরত" });
  assert.equal(revoked.status, "blocked");
  const withdrawn = svc.withdrawDoc(admin, "api-guide",
    { reason: "প্রত্যাহার" });
  assert.equal(withdrawn.status, "withdrawn");
  assert.equal(withdrawn.claims.length, 1);
});

test("সংশোধনে সত্য-উৎস ও কারণ বাধ্যতামূলক; গোপন মান সংশোধনে ঢোকে না", async () => {
  const svc = new DocumentReconciliationService({
    truthPort: async ({ claimId, expectedRef }) => ({
      found: false, claimId, expectedRef,
      verificationRef: `inv-${claimId}` }) });
  svc.registerDoc(keeper, docBody);
  svc.addClaim(keeper, "api-guide", claimBody);
  await svc.verifyClaim(qa, "api-guide", "cl-1");
  assert.throws(() => svc.correctMismatch(owner, "api-guide", "mm-1", {
    correctionBn: "ঠিক করা হলো মোটামুটি",
    correctionEn: "Fixed somehow" }),
    (e) => e.code === "TRUTH_SOURCE_REQUIRED");
  assert.throws(() => svc.correctMismatch(owner, "api-guide", "mm-1", {
    truthSource: "code",
    correctionBn: "token: abcdefghij লিখে ঠিক করা",
    correctionEn: "Fixed with a token value",
    correctedExpectedRef: "POST:/api/orders-v2" }),
    (e) => e.code === "SECRET_IN_DOC");
  assert.throws(() => svc.blockDoc(qa, "api-guide", {}),
    (e) => e.code === "REASON_REQUIRED");
});

test("সব ত্রুটির বাংলা ও ইংরেজি বার্তা আছে; পরিসংখ্যানে গ্রাহক-আয়-পাইলট ০", () => {
  for (const [code, text] of Object.entries(ERROR_TEXT)) {
    assert.ok(text.bn.length > 0, code);
    assert.ok(text.en.length > 0, code);
  }
  const svc = new DocumentReconciliationService();
  const stats = svc.stats(admin);
  assert.equal(stats.customers, 0);
  assert.equal(stats.revenue, 0);
  assert.equal(stats.pilot, 0);
  assert.equal(stats.auditChain, false);
  assert.equal(stats.truthPortBound, false);
});

test("মাইগ্রেশনে RLS ENABLE+FORCE, তারিখ-সময় কলাম নেই, down আছে", () => {
  const sql = readFileSync(new URL(
    "../migrations/0001_document_reconciliation.sql",
    import.meta.url), "utf8");
  const down = readFileSync(new URL(
    "../migrations/0001_document_reconciliation.down.sql",
    import.meta.url), "utf8");
  const tables = ["docs", "claims", "mismatches", "reviews", "audit"];
  for (const t of tables) {
    assert.ok(sql.includes(
      `ALTER TABLE document_reconciliation_${t} ENABLE ROW LEVEL SECURITY`));
    assert.ok(sql.includes(
      `ALTER TABLE document_reconciliation_${t} FORCE ROW LEVEL SECURITY`));
    assert.ok(down.includes(
      `DROP TABLE IF EXISTS document_reconciliation_${t}`));
  }
  assert.ok(!/\b(timestamp|timestamptz|date|time)\b/i.test(
    sql.replace(/--.*$/gm, "")));
  assert.ok(sql.includes("verified_by <> collected_by"));
  assert.ok(sql.includes("reverified_by <> corrected_by"));
});
