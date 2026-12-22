import { test } from "node:test";
import assert from "node:assert/strict";
import { MiniAppStructureService } from "../service.js";
import { createMiniAppStructureRoutes } from "../routes.js";

const dev = { tenantId: "t-dev", actorId: "dev-1", role: "mini_app_developer" };
const dev2 = { tenantId: "t-dev2", actorId: "dev-2", role: "mini_app_developer" };
const user = { tenantId: "t-school", actorId: "user-1", role: "tenant_user" };
const reviewer = { tenantId: "t-ops", actorId: "rev-1", role: "reviewer" };
const admin = { tenantId: "t-ops", actorId: "root-1", role: "super_admin" };

const manifest = (over = {}) => ({
  slug: "notice-board", nameBn: "নোটিশ বোর্ড", nameEn: "Notice Board",
  version: "1.0.0", visibility: "public",
  originalWorkAttestation: true,
  sourceDeclaration: "নিজের হাতে নতুন করে পৃষ্ঠা ও উপাদান সাজিয়ে তৈরি করা হয়েছে।",
  license: "proprietary", entryPageId: "home",
  pages: [{ id: "home", componentIds: ["title", "open-btn"] }],
  components: [
    { id: "title", type: "heading", labelBn: "নোটিশ" },
    { id: "open-btn", type: "button", labelBn: "খুলুন", actionId: "reload" },
  ],
  actions: [{ id: "reload", type: "refresh_binding", bindingId: "saved" }],
  dataBindings: [{ id: "saved", source: "app_storage", mode: "read" }],
  ...over,
});
const code = (fn) => { try { fn(); } catch (e) { return e.code; } return null; };
const acode = async (fn) => { try { await fn(); } catch (e) { return e.code; } return null; };

test("কোড-ক্ষেত্র সব স্তরে প্রত্যাখ্যাত: code/script/eval/নেস্টেড/ফাংশন", () => {
  const s = new MiniAppStructureService();
  for (const field of ["code", "script", "eval", "command", "html", "css", "url", "fetch"]) {
    const m = manifest(); m[field] = "x";
    assert.equal(code(() => s.createDraft(dev, m)), "CODE_NOT_ALLOWED", field);
  }
  const nested = manifest();
  nested.components[0].script = "alert(1)";
  assert.equal(code(() => s.createDraft(dev, nested)), "CODE_NOT_ALLOWED");
  const fn = manifest(); fn.actions[0].handler = () => 1;
  // অজানা চাবি হিসেবেও, ফাংশন মান হিসেবেও — কোনোভাবেই ঢোকে না।
  assert.ok(["CODE_NOT_ALLOWED", "INVALID_MANIFEST"].includes(
    code(() => s.createDraft(dev, fn))));
  assert.equal(s.list(dev).total, 0);
});

test("বিপজ্জনক লেখা প্রত্যাখ্যাত: script ট্যাগ, javascript:, on*=, eval(", () => {
  const s = new MiniAppStructureService();
  for (const label of ["<script>alert(1)</script>", "javascript:alert(1)",
    "x onerror=alert(1)", "eval(payload)"]) {
    const m = manifest();
    m.components[0].labelBn = label;
    assert.equal(code(() => s.createDraft(dev, m)), "CODE_NOT_ALLOWED", label);
  }
});

test("প্রোটোটাইপ দূষণ: __proto__/constructor চাবি প্রত্যাখ্যাত, বস্তু অক্ষত", () => {
  const s = new MiniAppStructureService();
  const m = JSON.parse(JSON.stringify(manifest()));
  m.components[0] = JSON.parse('{"id":"title","type":"heading","__proto__":{"polluted":true}}');
  assert.equal(code(() => s.createDraft(dev, m)), "CODE_NOT_ALLOWED");
  assert.equal({}.polluted, undefined);
});

test("পরিচয় জাল: বডিতে tenantId/role/status/copyHold প্রত্যাখ্যাত", async () => {
  const s = new MiniAppStructureService();
  for (const field of ["tenantId", "actorId", "role", "status", "copyHold", "running"]) {
    const m = manifest(); m[field] = "x";
    assert.equal(code(() => s.createDraft(dev, m)), "FORBIDDEN_FIELD", field);
  }
  const handle = createMiniAppStructureRoutes(s);
  const res = await handle({ method: "POST", path: "/api/developer/mini-apps",
    actor: user, body: manifest() });
  assert.equal(res.status, 403);
});

test("ভাড়াটে বিচ্ছিন্নতা: অন্যের খসড়া/ব্যক্তিগত অ্যাপ NOT_FOUND, তালিকায় নেই", async () => {
  const s = new MiniAppStructureService({
    runtimePort: { launch: async () => ({ sessionId: "sess-1" }) },
  });
  const m = manifest({ visibility: "private" });
  s.createDraft(dev, m);
  assert.equal(code(() => s.get(user, m.slug)), "NOT_FOUND");
  assert.equal(code(() => s.get(dev2, m.slug)), "NOT_FOUND");
  assert.equal(code(() => s.updateDraft(dev2, m.slug, m.version, manifest())), "NOT_FOUND");
  assert.equal(code(() => s.submit(dev2, m.slug, m.version)), "NOT_FOUND");
  assert.equal(code(() => s.yank(dev2, m.slug, m.version, { reason: "x y z" })), "NOT_FOUND");
  assert.equal(s.list(user).total, 0);
  s.submit(dev, m.slug, m.version);
  s.review(reviewer, m.slug, m.version, { decision: "approved" });
  s.publish(dev, m.slug, m.version);
  assert.equal(await acode(() => s.launch(user, m.slug)), "NOT_FOUND");
  assert.equal(s.list(user).total, 0);
});

test("স্লাগ দখল: অন্য ডেভেলপার একই স্লাগে খসড়া/সংস্করণ পায় না", () => {
  const s = new MiniAppStructureService();
  s.createDraft(dev, manifest());
  assert.equal(code(() => s.createDraft(dev2, manifest())), "DUPLICATE_SLUG");
  assert.equal(code(() => s.createVersionDraft(dev2, "notice-board",
    manifest({ version: "2.0.0" }))), "NOT_FOUND");
});

test("ভূমিকা: ব্যবহারকারী জমা/পর্যালোচনা পারে না, লগইন ছাড়া ডাক বন্ধ", () => {
  const s = new MiniAppStructureService();
  assert.equal(code(() => s.createDraft(user, manifest())), "FORBIDDEN");
  assert.equal(code(() => s.createDraft(null, manifest())), "FORBIDDEN");
  assert.equal(code(() => s.list({ tenantId: "t", actorId: "a", role: "unknown" })), "FORBIDDEN");
  s.createDraft(dev, manifest());
  s.submit(dev, "notice-board", "1.0.0");
  assert.equal(code(() => s.review(user, "notice-board", "1.0.0",
    { decision: "approved" })), "FORBIDDEN");
  assert.equal(code(() => s.auditTrail(user)), "FORBIDDEN");
  assert.equal(code(() => s.setWrites(reviewer, { enabled: false })), "FORBIDDEN");
});

test("বড় ম্যানিফেস্ট ও সীমা: বাইট-সীমা, পৃষ্ঠা/উপাদানের সংখ্যা-সীমা", () => {
  const s = new MiniAppStructureService();
  const big = manifest({ sourceDeclaration: "ক".repeat(40000) });
  assert.equal(code(() => s.createDraft(dev, big)), "PAYLOAD_TOO_LARGE");
  const many = manifest();
  many.components = Array.from({ length: 61 }, (_, i) =>
    ({ id: `c${i}`, type: "text" }));
  many.pages = [{ id: "home", componentIds: ["c0"] }];
  assert.equal(code(() => s.createDraft(dev, many)), "INVALID_MANIFEST");
});

test("চালুর অনুরোধে জাল অধিবেশন/অবস্থা ঢোকে না; পোর্টের উত্তর যাচাই হয়", async () => {
  const s = new MiniAppStructureService({
    runtimePort: { launch: async () => ({ sessionId: 42 }) },
  });
  const m = manifest();
  s.createDraft(dev, m);
  s.submit(dev, m.slug, m.version);
  s.review(reviewer, m.slug, m.version, { decision: "approved" });
  s.publish(dev, m.slug, m.version);
  assert.equal(await acode(() => s.launch(user, m.slug, { sessionId: "fake" })),
    "FORBIDDEN_FIELD");
  assert.equal(await acode(() => s.launch(user, m.slug, { running: true })),
    "FORBIDDEN_FIELD");
  assert.equal(await acode(() => s.launch(user, m.slug)), "RUNTIME_FAILED");
});

test("অডিটে প্রতিটি ধাপের রেকর্ড থাকে, গোপন তথ্য থাকে না", async () => {
  const s = new MiniAppStructureService();
  const m = manifest();
  s.createDraft(dev, m);
  s.submit(dev, m.slug, m.version);
  s.review(reviewer, m.slug, m.version, { decision: "approved" });
  s.publish(dev, m.slug, m.version);
  await acode(() => s.launch(user, m.slug));
  const trail = s.auditTrail(admin);
  assert.deepEqual(trail.events.map((e) => e.action), [
    "mini_app.draft_created", "mini_app.submitted", "mini_app.approved",
    "mini_app.published", "mini_app.launch_unbound",
  ]);
  assert.ok(!JSON.stringify(trail).includes("sourceDeclaration"));
});
