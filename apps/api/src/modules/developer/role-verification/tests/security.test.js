import { test } from "node:test";
import assert from "node:assert/strict";
import { RoleVerificationService, createRoleVerificationRoutes }
  from "../index.js";

const member = { tenantId: "t1", actorId: "u1", role: "member" };
const admin = { tenantId: "t1", actorId: "root1", role: "super_admin" };
const bound = (opts = {}) => new RoleVerificationService(
  { authorityVerifier: async () => ({ authorized: true }), ...opts });
const reqBody = { grantRole: "reviewer", scope: "theme",
  validityDays: 90, justification: "অভিজ্ঞতা আছে" };

test("দেহ থেকে ভাড়াটে/ভূমিকা/অবস্থা/সিদ্ধান্তদাতা/মেয়াদ পাঠানো নিষিদ্ধ", async () => {
  const s = bound();
  for (const f of ["tenantId", "actorId", "role", "status", "granted",
    "approvedBy", "decidedBy", "revokedBy", "expiresAt", "approvedAt",
    "authorityBound", "authorityVerified", "evidenceVerified",
    "isAdmin", "superAdmin", "counts", "grantId"]) {
    assert.throws(() => s.requestGrant(member, { ...reqBody, [f]: "x" }),
      (e) => e.code === "FORBIDDEN_FIELD", f);
  }
  const g = s.requestGrant(member, reqBody);
  await assert.rejects(() => s.approveGrant(admin, g.grantId,
    { status: "active" }), (e) => e.code === "FORBIDDEN_FIELD");
  assert.equal(s.grantDetail(admin, g.grantId).status, "pending");
});

test("বিপজ্জনক চাবি (__proto__/constructor) প্রত্যাখ্যান", () => {
  const s = bound();
  const body = JSON.parse('{"grantRole":"reviewer","scope":"theme",'
    + '"validityDays":90,"justification":"x","__proto__":{"a":1}}');
  assert.throws(() => s.requestGrant(member, body),
    (e) => e.code === "FORBIDDEN_FIELD");
  assert.equal({}.a, undefined);
});

test("অচেনা ভূমিকা ও ভাঙা অভিনেতা নিষিদ্ধ", () => {
  const s = bound();
  for (const actor of [null, {}, { tenantId: "t1", actorId: "x",
    role: "reviewer" }, { tenantId: "../t", actorId: "x", role: "member" }])
    assert.throws(() => s.listGrants(actor), (e) => e.code === "FORBIDDEN");
});

test("ভূমিকার দাবি একা যথেষ্ট নয়: পোর্ট ছাড়া সুপার অ্যাডমিনও পারে না", async () => {
  const s = new RoleVerificationService();
  const g = s.requestGrant(member, reqBody);
  await assert.rejects(() => s.approveGrant(admin, g.grantId),
    (e) => e.code === "GRANT_AUTHORITY_UNBOUND" && e.status === 503);
  const handle = createRoleVerificationRoutes(s);
  const res = await handle({ method: "POST",
    path: `/api/developer/role-verification/grants/${g.grantId}/approve`,
    actor: admin, body: {} });
  assert.equal(res.status, 503);
  assert.equal(res.body.error.code, "GRANT_AUTHORITY_UNBOUND");
  assert.ok(res.body.error.messages.bn);
});

test("নিজে নিজেকে কর্মী বানানোর কোনো পথ নেই", async () => {
  const s = bound();
  const g = s.requestGrant(member, reqBody);
  const selfAdmin = { tenantId: "t1", actorId: "u1", role: "super_admin" };
  await assert.rejects(() => s.approveGrant(selfAdmin, g.grantId),
    (e) => e.code === "FOUR_EYES");
  assert.equal(s.verify({ tenantId: "t1", subjectId: "u1",
    grantRole: "reviewer", scope: "theme" }).granted, false);
});

test("মেয়াদ শেষের পর পুরনো অনুমতি পুনরুজ্জীবিত হয় না", async () => {
  let t = 1_000_000;
  const s = bound({ now: () => t });
  const g = s.requestGrant(member, { ...reqBody, validityDays: 1 });
  await s.approveGrant(admin, g.grantId);
  t += 2 * 86400000;
  await assert.rejects(() => s.approveGrant(admin, g.grantId),
    (e) => e.code === "GRANT_NOT_PENDING");
  await assert.rejects(() => s.revokeGrant(admin, g.grantId,
    { reason: "x" }), (e) => e.code === "GRANT_NOT_ACTIVE");
  assert.equal(s.verify({ tenantId: "t1", subjectId: "u1",
    grantRole: "reviewer", scope: "theme" }).reason, "expired");
});

test("যুক্তি ও কারণে গোপন আকার ছাঁটা থাকে; কাঁচা গোপন ফেরে না", async () => {
  const s = bound();
  const g = s.requestGrant(member, { ...reqBody,
    justification: "token: 'supersecretvalue123' অভিজ্ঞতা" });
  assert.ok(!g.justification.includes("supersecretvalue123"));
  const r = await s.rejectGrant(admin, g.grantId,
    { reason: "password: 'anothersecret99'" });
  assert.ok(!r.decisionReason.includes("anothersecret99"));
});

test("সদস্য অন্যের যাচাই দেখতে পারে না; পরিসংখ্যান শুধু সুপার অ্যাডমিনের", () => {
  const s = bound();
  assert.throws(() => s.verifyFor(member,
    { subjectId: "u2", grantRole: "reviewer" }),
    (e) => e.code === "FORBIDDEN");
  assert.equal(s.verifyFor(member, { grantRole: "reviewer" }).granted,
    false);
  assert.throws(() => s.stats(member), (e) => e.code === "FORBIDDEN");
});

test("অন্য ভাড়াটের আবেদন অস্তিত্বহীন বলে ফেরে", async () => {
  const s = bound();
  const g = s.requestGrant(member, reqBody);
  const otherAdmin = { tenantId: "t2", actorId: "root9",
    role: "super_admin" };
  assert.throws(() => s.grantDetail(otherAdmin, g.grantId),
    (e) => e.code === "NOT_FOUND");
  await assert.rejects(() => s.approveGrant(otherAdmin, g.grantId),
    (e) => e.code === "NOT_FOUND");
});

test("পর্দায় যুক্তি escape হয়; HTML ঢোকানো যায় না", async () => {
  const s = bound();
  s.requestGrant(member, { ...reqBody,
    justification: "<script>alert(1)</script>" });
  const handle = createRoleVerificationRoutes(s);
  const res = await handle({ method: "GET",
    path: "/api/developer/role-verification/screen", actor: member });
  const card = res.body.screen.grants.cards[0];
  assert.ok(!card.justification.includes("<script>"));
  assert.match(card.justification, /&lt;script&gt;/);
});
