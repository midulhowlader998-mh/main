import { test } from "node:test";
import assert from "node:assert/strict";
import { createPluginSandboxService } from "../service.js";
import { createPluginSandboxRoutes, PLUGIN_SANDBOX_ROUTES } from "../routes.js";
import { pluginSandboxScreen } from "../screen.js";
import { ERROR_TEXT } from "../errors.js";

const dev = { actorId: "dev1", role: "plugin_developer", tenantId: null };
const reviewer = { actorId: "rev1", role: "reviewer", tenantId: null };
const owner = { actorId: "own1", role: "site_owner", tenantId: "t1" };
const owner2 = { actorId: "own2", role: "site_owner", tenantId: "t2" };
const security = { actorId: "sec1", role: "security_operator", tenantId: null };
const manifest = {
  slug: "hello-block", version: "1.0.0", titleBn: "হ্যালো ব্লক", titleEn: "Hello block",
  declaredCapabilities: ["ui.block.render", "storage.kv"],
  hooks: [{ hook: "page.render", handler: "hello.render", requires: ["ui.block.render", "storage.kv"] }],
};
function setup(limits) {
  const calls = [];
  const svc = createPluginSandboxService({
    limits,
    handlers: {
      "hello.render": async (ctx, input) => {
        calls.push(ctx);
        const seen = ctx.host["storage.kv"]?.get("count") ?? 0;
        ctx.host["storage.kv"]?.set("count", seen + 1);
        return { html: `<p>${input.name ?? "বিশ্ব"}</p>`, seen, hostKeys: Object.keys(ctx.host) };
      },
    },
  });
  return { svc, calls };
}
function approved(svc) {
  svc.submitPlugin(dev, manifest);
  svc.reviewPlugin(reviewer, "hello-block", { decision: "approve" });
}

test("মূল প্রবাহ: জমা → পর্যালোচনা → চালু → আহ্বান, খাতায় ভুক্তিসহ", async () => {
  const { svc } = setup();
  const p = svc.submitPlugin(dev, manifest);
  assert.equal(p.state, "pending_review");
  assert.throws(() => svc.enableOnSite(owner, "site1", "hello-block", {}), (e) => e.code === "NOT_REVIEWED");
  svc.reviewPlugin(reviewer, "hello-block", { decision: "approve" });
  const inst = svc.enableOnSite(owner, "site1", "hello-block", { grantedCapabilities: ["ui.block.render", "storage.kv"] });
  assert.equal(inst.state, "enabled");
  const r1 = await svc.invoke(owner, inst.id, { hook: "page.render", input: { name: "মিদুল" } });
  assert.equal(r1.output.seen, 0);
  const r2 = await svc.invoke(owner, inst.id, { hook: "page.render", input: {} });
  assert.equal(r2.output.seen, 1); // নিজের KV-তে আগের মান
  const ledger = svc.invocationLedger(owner, inst.id);
  assert.equal(ledger.total, 2);
  assert.ok(ledger.invocations.every((i) => i.outcome === "succeeded"));
});

test("ঘোষণাহীন বা অনুমতিহীন ক্ষমতায় আহ্বান বন্ধ; হোস্টে শুধু অনুমোদিত ক্ষমতাই থাকে", async () => {
  const { svc, calls } = setup();
  approved(svc);
  const inst = svc.enableOnSite(owner, "site1", "hello-block", { grantedCapabilities: ["ui.block.render"] });
  await assert.rejects(svc.invoke(owner, inst.id, { hook: "page.render", input: {} }),
    (e) => e.code === "CAPABILITY_NOT_GRANTED");
  svc.setGrants(owner, inst.id, { grantedCapabilities: ["ui.block.render", "storage.kv"] });
  const r = await svc.invoke(owner, inst.id, { hook: "page.render", input: {} });
  assert.deepEqual(r.output.hostKeys.sort(), ["storage.kv", "ui.block.render"].filter((c) => c === "storage.kv"));
  // ui.block.render হোস্টে যুক্ত নয় বলে অনুপস্থিত — ভুয়া সাফল্য নয়
  assert.equal(calls[0].host["db.direct"], undefined);
  assert.equal(calls[0].host["network.raw"], undefined);
  assert.throws(() => svc.setGrants(owner, inst.id, { grantedCapabilities: ["notify.send"] }),
    (e) => e.code === "CAPABILITY_NOT_DECLARED");
});

test("অনুমতি প্রত্যাহারের পরের আহ্বানই বন্ধ হয়", async () => {
  const { svc } = setup(); approved(svc);
  const inst = svc.enableOnSite(owner, "site1", "hello-block", {});
  await svc.invoke(owner, inst.id, { hook: "page.render", input: {} });
  svc.setGrants(owner, inst.id, { grantedCapabilities: [] });
  await assert.rejects(svc.invoke(owner, inst.id, { hook: "page.render", input: {} }),
    (e) => e.code === "CAPABILITY_NOT_GRANTED");
});

test("দ্বৈত চালু একই ইনস্টলেশন ফেরত দেয়; দ্বৈত আহ্বান একবারই চলে", async () => {
  const { svc, calls } = setup(); approved(svc);
  const a = svc.enableOnSite(owner, "site1", "hello-block", {});
  const b = svc.enableOnSite(owner, "site1", "hello-block", {});
  assert.equal(a.id, b.id);
  const r1 = await svc.invoke(owner, a.id, { hook: "page.render", input: {}, idempotencyKey: "k1" });
  const r2 = await svc.invoke(owner, a.id, { hook: "page.render", input: {}, idempotencyKey: "k1" });
  assert.deepEqual(r1, r2);
  assert.equal(calls.length, 1);
});

test("ব্যর্থ প্লাগইন: সার্কিট খুলে নিজে বন্ধ হয়, মূল তালিকা অক্ষত থাকে", async () => {
  const svc = createPluginSandboxService({
    limits: { failureThreshold: 2 },
    handlers: { "hello.render": async () => { throw new Error("ভিতরের গোপন বিবরণ"); } },
  });
  approved(svc);
  const inst = svc.enableOnSite(owner, "site1", "hello-block", {});
  await assert.rejects(svc.invoke(owner, inst.id, { hook: "page.render", input: {} }),
    (e) => e.code === "HANDLER_FAILED" && !e.message.includes("গোপন"));
  await assert.rejects(svc.invoke(owner, inst.id, { hook: "page.render", input: {} }),
    (e) => e.code === "HANDLER_FAILED");
  await assert.rejects(svc.invoke(owner, inst.id, { hook: "page.render", input: {} }),
    (e) => e.code === "CIRCUIT_OPEN");
  assert.equal(svc.listSitePlugins(owner, "site1").installations[0].state, "circuit_open");
  svc.resetCircuit(owner, inst.id);
  assert.equal(svc.listSitePlugins(owner, "site1").installations[0].state, "enabled");
});

test("সীমা: বড় ইনপুট, বড় উত্তর, কোটা ও চলমান-সীমা", async () => {
  const { svc } = setup({ maxPayloadBytes: 64, quotaPerInstallation: 1 });
  approved(svc);
  const inst = svc.enableOnSite(owner, "site1", "hello-block", {});
  await assert.rejects(svc.invoke(owner, inst.id, { hook: "page.render", input: { name: "x".repeat(200) } }),
    (e) => e.code === "PAYLOAD_TOO_LARGE");
  await svc.invoke(owner, inst.id, { hook: "page.render", input: {} });
  await assert.rejects(svc.invoke(owner, inst.id, { hook: "page.render", input: {} }),
    (e) => e.code === "QUOTA_EXCEEDED");
  const big = createPluginSandboxService({
    limits: { maxOutputBytes: 32 },
    handlers: { "hello.render": async () => ({ blob: "y".repeat(200) }) },
  });
  approved(big);
  const inst2 = big.enableOnSite(owner, "site1", "hello-block", {});
  await assert.rejects(big.invoke(owner, inst2.id, { hook: "page.render", input: {} }),
    (e) => e.code === "OUTPUT_TOO_LARGE");
});

test("চলার বাজেট পেরোলে থামে এবং ব্যর্থতা গণনায় ওঠে", async () => {
  const svc = createPluginSandboxService({
    limits: { runBudgetMs: 20, failureThreshold: 5 },
    handlers: { "hello.render": () => new Promise((r) => setTimeout(() => r({ ok: true }), 200)) },
  });
  approved(svc);
  const inst = svc.enableOnSite(owner, "site1", "hello-block", {});
  await assert.rejects(svc.invoke(owner, inst.id, { hook: "page.render", input: {} }),
    (e) => e.code === "INVOCATION_TIMEOUT");
  assert.equal(svc.invocationLedger(owner, inst.id).invocations[0].code, "INVOCATION_TIMEOUT");
});

test("হ্যান্ডলার যুক্ত না থাকলে সৎ ত্রুটি, ভুয়া সাফল্য নয়", async () => {
  const svc = createPluginSandboxService({ handlers: {} });
  approved(svc);
  const inst = svc.enableOnSite(owner, "site1", "hello-block", {});
  await assert.rejects(svc.invoke(owner, inst.id, { hook: "page.render", input: {} }),
    (e) => e.code === "HANDLER_UNBOUND");
});

test("নতুন সংস্করণে ক্ষমতা বাড়লে আবার পর্যালোচনা ও মালিকের নতুন অনুমতি লাগে", async () => {
  const { svc } = setup(); approved(svc);
  const inst = svc.enableOnSite(owner, "site1", "hello-block", {});
  const v2 = svc.submitPlugin(dev, {
    ...manifest, version: "2.0.0",
    declaredCapabilities: ["ui.block.render", "storage.kv", "notify.send"],
    hooks: [...manifest.hooks, { hook: "order.done", handler: "hello.render", requires: ["notify.send"] }],
  });
  assert.deepEqual(v2.expandedCapabilities, ["notify.send"]);
  // পর্যালোচনার আগে নতুন হুক চলবে না
  await assert.rejects(svc.invoke(owner, inst.id, { hook: "order.done", input: {} }),
    (e) => e.code === "VALIDATION");
  svc.reviewPlugin(reviewer, "hello-block", { decision: "approve" });
  // অনুমোদনের পরও মালিক অনুমতি না দিলে চলবে না
  await assert.rejects(svc.invoke(owner, inst.id, { hook: "order.done", input: {} }),
    (e) => e.code === "CAPABILITY_NOT_GRANTED");
  svc.setGrants(owner, inst.id, { grantedCapabilities: ["ui.block.render", "storage.kv", "notify.send"] });
  const r = await svc.invoke(owner, inst.id, { hook: "order.done", input: {} });
  assert.ok(r.output);
});

test("কিল সুইচ: ইনস্টলেশন, প্লাগইন ও মডিউল — বন্ধের পর আহ্বান বন্ধ, বন্ধ করা সবসময় চলে", async () => {
  const { svc } = setup(); approved(svc);
  const inst = svc.enableOnSite(owner, "site1", "hello-block", {});
  svc.disableInstallation(owner, inst.id, {});
  await assert.rejects(svc.invoke(owner, inst.id, { hook: "page.render", input: {} }),
    (e) => e.code === "INSTALLATION_DISABLED");
  svc.enableOnSite(owner, "site1", "hello-block", {});
  svc.setPluginDisabled(security, "hello-block", { disabled: true, reason: "ঝুঁকি" });
  await assert.rejects(svc.invoke(owner, inst.id, { hook: "page.render", input: {} }),
    (e) => e.code === "PLUGIN_DISABLED");
  svc.setPluginDisabled(security, "hello-block", { disabled: false });
  svc.setModuleWrites(security, { enabled: false, reason: "রক্ষণাবেক্ষণ" });
  await assert.rejects(svc.invoke(owner, inst.id, { hook: "page.render", input: {} }),
    (e) => e.code === "MODULE_DISABLED");
  assert.equal(svc.disableInstallation(owner, inst.id, {}).state, "disabled"); // বন্ধ করা তবু চলে
  assert.throws(() => svc.submitPlugin(dev, { ...manifest, slug: "another-one" }),
    (e) => e.code === "MODULE_DISABLED");
});

test("ভাড়াটে বিচ্ছিন্নতা: অন্য ভাড়াটের ইনস্টলেশন পাওয়া যায় না, KV মেশে না", async () => {
  const { svc } = setup(); approved(svc);
  const a = svc.enableOnSite(owner, "site1", "hello-block", {});
  const b = svc.enableOnSite(owner2, "site9", "hello-block", {});
  await svc.invoke(owner, a.id, { hook: "page.render", input: {} });
  const rb = await svc.invoke(owner2, b.id, { hook: "page.render", input: {} });
  assert.equal(rb.output.seen, 0); // অন্য ভাড়াটের KV দেখা যায় না
  await assert.rejects(svc.invoke(owner2, a.id, { hook: "page.render", input: {} }),
    (e) => e.code === "NOT_FOUND");
  assert.throws(() => svc.disableInstallation(owner2, a.id, {}), (e) => e.code === "NOT_FOUND");
  assert.equal(svc.listSitePlugins(owner2, "site1").total, 0);
});

test("পর্দা: বাংলা/ইংরেজি, একটি ভাষা-নিয়ন্ত্রণ, সৎ খালি ও বন্ধ অবস্থা", () => {
  const empty = pluginSandboxScreen({ total: 0, installations: [] }, "bn");
  assert.equal(empty.state, "empty");
  assert.equal(empty.languageToggle.count, 1);
  assert.ok(empty.sandboxNote.includes("ডেটাবেস"));
  const card = pluginSandboxScreen({ total: 1, installations: [{
    id: "inst_1", pluginSlug: "hello-block", version: "1.0.0", state: "circuit_open",
    grantedCapabilities: ["storage.kv"], invocationCount: 3, failureCount: 3,
  }] }, "en");
  assert.equal(card.cards[0].stateLabel, "Auto-disabled after repeated failures");
  assert.equal(card.cards[0].capabilities[0].labelEn, "Can store data in its own isolated space");
  assert.equal(card.cards[0].canDisable, true);
});

test("রুট: চাঙ্কের প্রান্তবিন্দু দিয়ে পুরো প্রবাহ ও দ্বিভাষিক ত্রুটি", async () => {
  const { svc } = setup();
  const handle = createPluginSandboxRoutes(svc);
  assert.ok(PLUGIN_SANDBOX_ROUTES.includes("POST /developer/plugins"));
  assert.ok(PLUGIN_SANDBOX_ROUTES.includes("POST /sites/:id/plugins/:pluginId/enable"));
  assert.ok(PLUGIN_SANDBOX_ROUTES.includes("GET /sites/:id/plugins"));
  let r = await handle({ method: "POST", path: "/developer/plugins", actor: dev, body: manifest });
  assert.equal(r.status, 201);
  r = await handle({ method: "POST", path: "/developer/plugins/hello-block/review", actor: reviewer, body: { decision: "approve" } });
  assert.equal(r.body.state, "approved");
  r = await handle({ method: "POST", path: "/sites/site1/plugins/hello-block/enable", actor: owner, body: {} });
  assert.equal(r.status, 201);
  const id = r.body.id;
  r = await handle({ method: "POST", path: `/plugin-sandbox/installations/${id}/invoke`, actor: owner, body: { hook: "page.render", input: {} } });
  assert.equal(r.status, 200);
  r = await handle({ method: "GET", path: "/sites/site1/plugins/screen", actor: owner, query: { locale: "en" } });
  assert.equal(r.body.screen.locale, "en");
  r = await handle({ method: "POST", path: `/plugin-sandbox/installations/${id}/invoke`, actor: owner2, body: { hook: "page.render", input: {} } });
  assert.equal(r.status, 404);
  assert.ok(r.body.error.messages.bn && r.body.error.messages.en);
});

test("সব ত্রুটি-বার্তা বাংলা ও ইংরেজিতে আছে; পরিসংখ্যানে গ্রাহক/আয়/পাইলট শূন্য", () => {
  for (const [code, text] of Object.entries(ERROR_TEXT)) {
    assert.ok(text.bn.length > 0, code);
    assert.ok(text.en.length > 0, code);
  }
  const { svc } = setup();
  const s = svc.stats(security);
  assert.deepEqual([s.customers, s.revenue, s.pilot], [0, 0, 0]);
});
