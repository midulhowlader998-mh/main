import { test } from "node:test";
import assert from "node:assert/strict";
import { createPluginSandboxService, NEVER_CAPABILITIES } from "../service.js";

const dev = { actorId: "dev1", role: "plugin_developer", tenantId: null };
const reviewer = { actorId: "rev1", role: "reviewer", tenantId: null };
const owner = { actorId: "own1", role: "site_owner", tenantId: "t1" };
const manifest = {
  slug: "hello-block", version: "1.0.0", titleBn: "হ্যালো",
  declaredCapabilities: ["ui.block.render"],
  hooks: [{ hook: "page.render", handler: "hello.render", requires: ["ui.block.render"] }],
};
function setup() {
  const svc = createPluginSandboxService({
    handlers: { "hello.render": async (ctx) => ({ keys: Object.keys(ctx), hostKeys: Object.keys(ctx.host) }) },
  });
  svc.submitPlugin(dev, manifest);
  svc.reviewPlugin(reviewer, "hello-block", { decision: "approve" });
  return svc;
}

test("কোড জমা দেওয়ার সব পথ বন্ধ: code/script/eval/ফাংশন/নেস্টেড", () => {
  const svc = createPluginSandboxService({});
  for (const bad of [
    { ...manifest, code: "process.exit()" },
    { ...manifest, script: "x" },
    { ...manifest, hooks: [{ hook: "page.render", handler: "hello.render", requires: [], eval: "1" }] },
    { ...manifest, config: { nested: { command: "rm" } } },
  ]) assert.throws(() => svc.submitPlugin(dev, bad), (e) => e.code === "CODE_NOT_ALLOWED");
});

test("কখনো-নয় ক্ষমতা প্রতিটিই প্রত্যাখ্যাত; অজানা ক্ষমতাও নয়", () => {
  const svc = createPluginSandboxService({});
  for (const cap of NEVER_CAPABILITIES)
    assert.throws(() => svc.submitPlugin(dev, { ...manifest, declaredCapabilities: [cap] }),
      (e) => e.code === "CAPABILITY_NEVER", cap);
  assert.throws(() => svc.submitPlugin(dev, { ...manifest, declaredCapabilities: ["whatever.read"] }),
    (e) => e.code === "CAPABILITY_UNKNOWN");
  assert.throws(() => svc.submitPlugin(dev, { ...manifest, declaredCapabilities: ["*"] }),
    (e) => e.code === "CAPABILITY_UNKNOWN");
});

test("ভূমিকা সীমানা: ডেভেলপার নিজের পর্যালোচনা নয়, মালিক পর্যালোচনা নয়, পর্যালোচক চালু নয়", () => {
  const svc = createPluginSandboxService({});
  svc.submitPlugin(dev, manifest);
  assert.throws(() => svc.reviewPlugin({ actorId: "dev1", role: "reviewer" }, "hello-block", { decision: "approve" }),
    (e) => e.code === "FORBIDDEN");
  assert.throws(() => svc.reviewPlugin(owner, "hello-block", { decision: "approve" }), (e) => e.code === "FORBIDDEN");
  svc.reviewPlugin(reviewer, "hello-block", { decision: "approve" });
  assert.throws(() => svc.enableOnSite(reviewer, "site1", "hello-block", {}), (e) => e.code === "FORBIDDEN");
  assert.throws(() => svc.submitPlugin(owner, { ...manifest, slug: "other-plugin" }), (e) => e.code === "FORBIDDEN");
  assert.throws(() => svc.stats(owner), (e) => e.code === "FORBIDDEN");
  assert.throws(() => svc.setPluginDisabled(owner, "hello-block", { disabled: true, reason: "x" }),
    (e) => e.code === "FORBIDDEN");
});

test("বডিতে পরিচয়/ভাড়াটে/অবস্থা বসিয়ে ক্ষমতা বাড়ানো যায় না", async () => {
  const svc = setup();
  const inst = svc.enableOnSite(owner, "site1", "hello-block", {});
  for (const bad of [{ tenantId: "t2" }, { role: "super_admin" }, { actorId: "x" }, { state: "approved" }])
    await assert.rejects(svc.invoke(owner, inst.id, { hook: "page.render", input: {}, ...bad }),
      (e) => e.code === "FORBIDDEN_FIELD");
  assert.throws(() => svc.enableOnSite(owner, "site2", "hello-block", { tenantId: "t2" }),
    (e) => e.code === "FORBIDDEN_FIELD");
});

test("প্রোটোটাইপ দূষণের চাবি ইনপুট ও ম্যানিফেস্টে প্রত্যাখ্যাত", async () => {
  const svc = setup();
  const inst = svc.enableOnSite(owner, "site1", "hello-block", {});
  const evil = JSON.parse('{"__proto__":{"polluted":true}}');
  await assert.rejects(svc.invoke(owner, inst.id, { hook: "page.render", input: evil }),
    (e) => e.code === "FORBIDDEN_FIELD");
  assert.equal({}.polluted, undefined);
});

test("আহ্বানের প্রসঙ্গে ডেটাবেস/নেটওয়ার্ক/পরিবেশের কোনো চাবি নেই", async () => {
  const svc = setup();
  const inst = svc.enableOnSite(owner, "site1", "hello-block", {});
  const r = await svc.invoke(owner, inst.id, { hook: "page.render", input: {} });
  for (const k of ["db", "database", "fetch", "network", "fs", "env", "process", "secrets"])
    assert.ok(!r.output.keys.includes(k) && !r.output.hostKeys.includes(k), k);
});

test("অন্য ডেভেলপারের স্লাগ দখল বা সংস্করণ বদল করা যায় না", () => {
  const svc = setup();
  const other = { actorId: "dev2", role: "plugin_developer", tenantId: null };
  assert.throws(() => svc.submitPlugin(other, { ...manifest, version: "9.9.9" }),
    (e) => e.code === "DUPLICATE");
  assert.equal(svc.listPlugins(other).total, 0); // অন্যের প্লাগইন তালিকায়ও নয়
});

test("মালিকের তালিকায় শুধু অনুমোদিত প্লাগইন; প্রত্যাখ্যাত চালু হয় না", () => {
  const svc = createPluginSandboxService({});
  svc.submitPlugin(dev, manifest);
  assert.equal(svc.listPlugins(owner).total, 0);
  svc.reviewPlugin(reviewer, "hello-block", { decision: "reject", note: "অসম্পূর্ণ" });
  assert.throws(() => svc.enableOnSite(owner, "site1", "hello-block", {}), (e) => e.code === "NOT_REVIEWED");
});

test("একসঙ্গে আহ্বানের সীমা অতিক্রমে সৎ প্রত্যাখ্যান", async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const svc = createPluginSandboxService({
    limits: { maxConcurrent: 1 },
    handlers: { "hello.render": async () => { await gate; return { ok: true }; } },
  });
  svc.submitPlugin(dev, manifest);
  svc.reviewPlugin(reviewer, "hello-block", { decision: "approve" });
  const inst = svc.enableOnSite(owner, "site1", "hello-block", {});
  const first = svc.invoke(owner, inst.id, { hook: "page.render", input: {} });
  await assert.rejects(svc.invoke(owner, inst.id, { hook: "page.render", input: {} }),
    (e) => e.code === "CONCURRENCY_LIMIT");
  release();
  assert.deepEqual((await first).output, { ok: true });
});
