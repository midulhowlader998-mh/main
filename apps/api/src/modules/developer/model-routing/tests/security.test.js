import { test } from "node:test";
import assert from "node:assert/strict";
import { ModelRoutingService, createModelRoutingRoutes } from "../index.js";

const admin = { tenantId: "t1", actorId: "root1", role: "super_admin", ageClass: "adult" };
const tenantAdmin = { tenantId: "t1", actorId: "ta1", role: "tenant_admin", ageClass: "adult" };
const member = { tenantId: "t1", actorId: "u1", role: "member", ageClass: "adult" };
const child = { tenantId: "t1", actorId: "kid1", role: "member", ageClass: "child" };
const teen = { tenantId: "t1", actorId: "teen1", role: "member", ageClass: "teen" };
const unknownAge = { tenantId: "t1", actorId: "u2", role: "member" };
const otherTenantAdmin = { tenantId: "t2", actorId: "root2", role: "super_admin", ageClass: "adult" };
const model = (over = {}) => ({ id: "cheap-bn", providerId: "prov-a",
  nameBn: "সস্তা", nameEn: "Cheap", capabilities: ["chat", "reasoning"],
  inputModalities: ["text"], outputModalities: ["text"],
  languages: ["bn", "en"], contextTokens: 8000, costTier: "economy",
  childSafe: true, ...over });
function seeded(opts = {}) {
  const s = new ModelRoutingService(opts);
  s.registerModel(admin, model());
  s.registerModel(admin, model({ id: "adult-only", childSafe: false,
    costTier: "premium" }));
  s.createRule(admin, { id: "chat-bn", taskType: "chat", language: "bn",
    priority: 10, modelChain: ["adult-only", "cheap-bn"] });
  return s;
}
const chatBn = { taskType: "chat", language: "bn" };

test("শিশু/কিশোর/অজানা বয়সে শুধু শিশু-নিরাপদ মডেল, দেহে শিথিল নয়", async () => {
  const s = seeded();
  for (const actor of [child, teen, unknownAge]) {
    const d = await s.route(actor, { ...chatBn, childSafeRequired: false });
    assert.equal(d.modelId, "cheap-bn", actor.actorId);
    assert.equal(d.childSafeRequired, true);
    assert.equal(d.skipped[0].reason, "not_child_safe");
  }
  const adult = await s.route(member, chatBn);
  assert.equal(adult.modelId, "adult-only");
});

test("শিশুর তালিকায় শিশু-অনিরাপদ মডেল নেই, সরাসরি চাইলেও পাওয়া যায়নি", () => {
  const s = seeded();
  assert.deepEqual(s.listModels(child).models.map((m) => m.id), ["cheap-bn"]);
  assert.throws(() => s.getModel(child, "adult-only"),
    (e) => e.code === "NOT_FOUND");
  assert.equal(s.listModels(member).total, 2);
});

test("ভূমিকা: সদস্য নিবন্ধন/নিয়ম/বদল পারে না, ভাড়াটে-অ্যাডমিন নিবন্ধন পারে না", () => {
  const s = seeded();
  assert.throws(() => s.registerModel(member, model({ id: "x1" })),
    (e) => e.code === "FORBIDDEN");
  assert.throws(() => s.createRule(tenantAdmin,
    { id: "r2", modelChain: ["cheap-bn"] }), (e) => e.code === "FORBIDDEN");
  assert.throws(() => s.createOverride(member, { id: "o1" }),
    (e) => e.code === "FORBIDDEN");
  assert.throws(() => s.registerModel(tenantAdmin, model({ id: "x2" })),
    (e) => e.code === "FORBIDDEN");
  assert.throws(() => s.auditTrail(tenantAdmin), (e) => e.code === "FORBIDDEN");
  assert.throws(() => s.stats(member), (e) => e.code === "FORBIDDEN");
});

test("লগইন ছাড়া/ভুল ভূমিকায় প্রত্যাখ্যান", async () => {
  const s = seeded();
  assert.throws(() => s.listModels(null), (e) => e.code === "FORBIDDEN");
  assert.throws(() => s.listModels({ tenantId: "t1", actorId: "u", role: "root" }),
    (e) => e.code === "FORBIDDEN");
  await assert.rejects(() => s.route({}, chatBn), (e) => e.code === "FORBIDDEN");
});

test("ভাড়াটে বিচ্ছিন্নতা: অন্য ভাড়াটের মডেল/নিয়ম/সিদ্ধান্ত/অডিট দেখা যায় না", async () => {
  const s = seeded();
  await s.route(member, chatBn);
  assert.equal(s.listModels(otherTenantAdmin).total, 0);
  assert.equal(s.listRules(otherTenantAdmin).total, 0);
  assert.equal(s.listDecisions(otherTenantAdmin).total, 0);
  assert.equal(s.auditTrail(otherTenantAdmin).total, 0);
  assert.throws(() => s.getModel(otherTenantAdmin, "cheap-bn"),
    (e) => e.code === "NOT_FOUND");
  await assert.rejects(() => s.route(
    { tenantId: "t2", actorId: "u9", role: "member", ageClass: "adult" }, chatBn),
    (e) => e.code === "NO_ROUTE");
});

test("দেহ থেকে ভাড়াটে/ভূমিকা/বয়স/মডেল-পছন্দ নেওয়া হয় না", async () => {
  const s = seeded();
  for (const body of [{ ...chatBn, tenantId: "t2" }, { ...chatBn, role: "super_admin" },
    { ...chatBn, ageClass: "adult" }, { ...chatBn, modelId: "adult-only" },
    { ...chatBn, health: "healthy" }])
    await assert.rejects(() => s.route(child, body),
      (e) => e.code === "FORBIDDEN_FIELD", JSON.stringify(body));
  assert.throws(() => s.createOverride(tenantAdmin,
    { id: "o1", childSafe: false }), (e) => e.code === "FORBIDDEN_FIELD");
});

test("রাউটিং বদলে খরচ বাড়ানো যায় না: সদস্যের ছাদ শুধু সংকীর্ণ করে", async () => {
  const s = seeded();
  s.createRule(admin, { id: "sum", taskType: "summarize",
    maxCostTier: "economy", modelChain: ["adult-only", "cheap-bn"] });
  const d = await s.route(member,
    { taskType: "summarize", language: "bn", maxCostTier: "premium" });
  assert.equal(d.modelId, "cheap-bn"); // নিয়মের ছাদই জেতে
});

test("নিষিদ্ধ মডেলে তথ্য নয়: বদলের নিষেধ শিশু-নিরাপদকেও আটকায়, সৎ ত্রুটি", async () => {
  const s = seeded();
  s.createOverride(tenantAdmin, { id: "o1", deniedModelIds: ["cheap-bn"] });
  await assert.rejects(() => s.route(child, chatBn),
    (e) => e.code === "NO_ELIGIBLE_MODEL");
});

test("লেখা বন্ধ থাকলে নতুন লেখা বন্ধ, কিন্তু বন্ধ করা ও রাউট চলে", async () => {
  const s2 = seeded();
  s2.writesEnabled = false;
  assert.throws(() => s2.registerModel(admin, model({ id: "x1" })),
    (e) => e.code === "MODULE_DISABLED");
  assert.throws(() => s2.createRule(admin, { id: "r9", modelChain: ["cheap-bn"] }),
    (e) => e.code === "MODULE_DISABLED");
  s2.setModelEnabled(admin, "adult-only", false);
  assert.equal((await s2.route(member, chatBn)).modelId, "cheap-bn");
  assert.throws(() => s2.setModelEnabled(admin, "adult-only", true),
    (e) => e.code === "MODULE_DISABLED");
});

test("অজানা মডেল নিয়মে/বদলে রাখা যায় না, দ্বৈত নিবন্ধন নয়", () => {
  const s = seeded();
  assert.throws(() => s.createRule(admin, { id: "r2", modelChain: ["ghost"] }),
    (e) => e.code === "UNKNOWN_MODEL");
  assert.throws(() => s.createOverride(tenantAdmin,
    { id: "o1", deniedModelIds: ["ghost"] }), (e) => e.code === "UNKNOWN_MODEL");
  assert.throws(() => s.registerModel(admin, model()),
    (e) => e.code === "MODEL_EXISTS");
});

test("সিদ্ধান্ত/অডিটে গোপন তথ্য নেই, পরিসংখ্যানে ০/০/০", async () => {
  const s = seeded();
  const d = await s.route(member, chatBn);
  const blob = JSON.stringify([d, s.auditTrail(admin), s.stats(admin)]);
  assert.ok(!/secret|password|api[-_]?key/i.test(blob));
  const st = s.stats(admin);
  assert.deepEqual([st.customers, st.revenue, st.pilot], [0, 0, 0]);
  assert.equal(st.healthPortBound, false);
});

test("পথে অন্য ভাড়াটে/অননুমোদিত ভূমিকা আটকে যায়", async () => {
  const s = seeded();
  const handle = createModelRoutingRoutes(s);
  let r = await handle({ method: "POST", actor: member,
    path: "/api/developer/model-routing/models", body: model({ id: "x1" }) });
  assert.equal(r.status, 403);
  r = await handle({ method: "GET", actor: otherTenantAdmin,
    path: "/api/developer/model-routing/models/cheap-bn" });
  assert.equal(r.status, 404);
  r = await handle({ method: "GET", actor: member,
    path: "/api/admin/developer/model-routing/audit" });
  assert.equal(r.status, 403);
  r = await handle({ method: "DELETE", actor: admin,
    path: "/api/developer/model-routing/models/cheap-bn" });
  assert.equal(r.status, 405);
});
