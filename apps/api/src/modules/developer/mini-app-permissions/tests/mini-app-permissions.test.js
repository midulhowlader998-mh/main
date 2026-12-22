import { test } from "node:test";
import assert from "node:assert/strict";
import { createMiniAppPermissionService, CAPABILITIES } from "../service.js";
import { createMiniAppPermissionRoutes, MINI_APP_PERMISSION_ROUTES } from "../routes.js";
import { miniAppConsentScreen, CAPABILITY_LABELS } from "../screen.js";
import { ERROR_TEXT } from "../errors.js";

const dev = { actorId: "dev1", role: "mini_app_developer", tenantId: null };
const reviewer = { actorId: "rev1", role: "reviewer", tenantId: null };
const owner = { actorId: "own1", role: "user", tenantId: "t1" };
const owner2 = { actorId: "own2", role: "user", tenantId: "t1" };
const otherTenant = { actorId: "own1", role: "user", tenantId: "t2" };
const security = { actorId: "sec1", role: "security_operator", tenantId: null };
const declaration = {
  slug: "study-timer", version: "1.0.0", titleBn: "পড়ার টাইমার", titleEn: "Study timer",
  declaredCapabilities: [
    { capability: "ui.render", purposeBn: "টাইমার দেখাতে", purposeEn: "Show the timer" },
    { capability: "storage.kv", purposeBn: "নিজের সেটিং রাখতে", purposeEn: "Keep its own settings" },
    { capability: "notify.send", purposeBn: "সময় হলে জানাতে", purposeEn: "Notify when time is up" },
    { capability: "profile.read.basic", purposeBn: "নাম দেখাতে", purposeEn: "Show your name" },
  ],
};
function setup(extra = {}) {
  const calls = [];
  const svc = createMiniAppPermissionService({
    handlers: {
      "timer.show": async (ctx, input) => {
        calls.push(ctx);
        const seen = ctx.host["storage.kv"]?.get("count") ?? 0;
        ctx.host["storage.kv"]?.set("count", seen + 1);
        return { name: input.name ?? "বিশ্ব", seen, hostKeys: Object.keys(ctx.host) };
      },
      ...(extra.handlers ?? {}),
    },
    hostApi: extra.hostApi ?? {},
    limits: extra.limits,
  });
  return { svc, calls };
}
function approved(svc) {
  svc.declareMiniApp(dev, declaration);
  svc.reviewMiniApp(reviewer, "study-timer", { decision: "approve" });
}

test("মূল প্রবাহ: ঘোষণা → পর্যালোচনা → বসানো (ডিফল্ট অনুমতি শূন্য) → সম্মতি → ডাক, খাতাসহ", async () => {
  const { svc } = setup();
  const app = svc.declareMiniApp(dev, declaration);
  assert.equal(app.state, "pending_review");
  assert.throws(() => svc.install(owner, "study-timer", {}), (e) => e.code === "NOT_REVIEWED");
  svc.reviewMiniApp(reviewer, "study-timer", { decision: "approve" });
  const inst = svc.install(owner, "study-timer", {});
  assert.deepEqual(inst.grantedCapabilities, []); // সব-একসঙ্গে ডিফল্ট নয়
  await assert.rejects(
    svc.call(owner, inst.id, { capability: "ui.render", handler: "timer.show", input: {} }),
    (e) => e.code === "CAPABILITY_NOT_GRANTED");
  svc.consent(owner, inst.id, { grantedCapabilities: ["ui.render", "storage.kv"] });
  const r1 = await svc.call(owner, inst.id, { capability: "ui.render", handler: "timer.show", input: { name: "মিদুল" } });
  assert.equal(r1.output.seen, 0);
  const r2 = await svc.call(owner, inst.id, { capability: "storage.kv", handler: "timer.show", input: {} });
  assert.equal(r2.output.seen, 1); // নিজের KV-তে আগের মান
  const ledger = svc.consentLedger(owner, inst.id);
  assert.equal(ledger.events.filter((e) => e.type === "grant").length, 2);
  assert.equal(svc.callLedger(owner, inst.id).calls.filter((c) => c.outcome === "succeeded").length, 2);
});

test("আংশিক সম্মতি: অনুমোদনহীন ক্ষমতা প্রসঙ্গে অনুপস্থিত, শুধু অস্বীকার নয়", async () => {
  const { svc, calls } = setup({ hostApi: { "profile.read.basic": async () => ({ name: "মিদুল" }) } });
  approved(svc);
  const inst = svc.install(owner, "study-timer", { grantedCapabilities: ["ui.render", "storage.kv"] });
  const r = await svc.call(owner, inst.id, { capability: "ui.render", handler: "timer.show", input: {} });
  assert.deepEqual(r.output.hostKeys.sort(), ["storage.kv"]); // ui.render হোস্টে যুক্ত নয় বলে অনুপস্থিত
  assert.equal(calls[0].host["profile.read.basic"], undefined);
  assert.equal(calls[0].host["notify.send"], undefined);
  assert.equal(calls[0].host["db.direct"], undefined);
  assert.equal(calls[0].host["network.raw"], undefined);
  await assert.rejects(
    svc.call(owner, inst.id, { capability: "notify.send", handler: "timer.show", input: {} }),
    (e) => e.code === "CAPABILITY_NOT_GRANTED");
});

test("ঘোষণাহীন ক্ষমতা অনুমতি দেওয়া যায় না; উপসেটই কেবল", () => {
  const { svc } = setup(); approved(svc);
  const inst = svc.install(owner, "study-timer", {});
  assert.throws(() => svc.consent(owner, inst.id, { grantedCapabilities: ["content.read"] }),
    (e) => e.code === "CAPABILITY_NOT_DECLARED");
  assert.throws(() => svc.consent(owner, inst.id, { grantedCapabilities: ["db.read"] }),
    (e) => e.code === "CAPABILITY_NEVER");
});

test("উচ্চ ঝুঁকিতে বাড়তি নিশ্চিতকরণ ছাড়া সম্মতি নয়", async () => {
  const { svc } = setup(); approved(svc);
  const inst = svc.install(owner, "study-timer", {});
  assert.throws(() => svc.consent(owner, inst.id, { grantedCapabilities: ["notify.send"] }),
    (e) => e.code === "HIGH_RISK_CONFIRMATION_REQUIRED");
  const ok = svc.consent(owner, inst.id, { grantedCapabilities: ["notify.send"], confirmHighRisk: true });
  assert.deepEqual(ok.grantedCapabilities, ["notify.send"]);
  // ইতিমধ্যে দেওয়া উচ্চ ঝুঁকি রেখে অন্য সম্মতিতে আবার নিশ্চিতকরণ লাগে না
  const again = svc.consent(owner, inst.id, { grantedCapabilities: ["notify.send", "ui.render"] });
  assert.equal(again.grantedCapabilities.length, 2);
});

test("প্রত্যাহারের পরের ডাকই বন্ধ; প্রতিটি প্রত্যাহার খাতায়", async () => {
  const { svc } = setup(); approved(svc);
  const inst = svc.install(owner, "study-timer", { grantedCapabilities: ["ui.render", "storage.kv"] });
  await svc.call(owner, inst.id, { capability: "ui.render", handler: "timer.show", input: {} });
  const r = svc.revokeGrant(owner, inst.id, "ui.render");
  assert.equal(r.changed, true);
  await assert.rejects(
    svc.call(owner, inst.id, { capability: "ui.render", handler: "timer.show", input: {} }),
    (e) => e.code === "CAPABILITY_NOT_GRANTED");
  const events = svc.consentLedger(owner, inst.id).events;
  assert.ok(events.some((e) => e.type === "revoke" && e.capability === "ui.render" && e.changed === true));
  // সম্মতি কমিয়ে দিলেও প্রত্যাহার খাতায় যায়
  svc.consent(owner, inst.id, { grantedCapabilities: [] });
  assert.ok(svc.consentLedger(owner, inst.id).events
    .some((e) => e.type === "revoke" && e.capability === "storage.kv"));
});

test("ডাক-সীমা শেষ হলে অনুমতি মেয়াদোত্তীর্ণ, সৎ ত্রুটি", async () => {
  const { svc } = setup(); approved(svc);
  const inst = svc.install(owner, "study-timer", {
    grantedCapabilities: ["ui.render"], maxCalls: { "ui.render": 2 },
  });
  await svc.call(owner, inst.id, { capability: "ui.render", handler: "timer.show", input: {} });
  await svc.call(owner, inst.id, { capability: "ui.render", handler: "timer.show", input: {} });
  await assert.rejects(
    svc.call(owner, inst.id, { capability: "ui.render", handler: "timer.show", input: {} }),
    (e) => e.code === "GRANT_EXPIRED");
});

test("সংস্করণে ক্ষমতা বাড়লে আবার পর্যালোচনা ও আবার সম্মতি; ততক্ষণ সব ডাক বন্ধ", async () => {
  const { svc } = setup(); approved(svc);
  const inst = svc.install(owner, "study-timer", { grantedCapabilities: ["ui.render", "storage.kv"] });
  const v2 = {
    ...declaration, version: "2.0.0",
    declaredCapabilities: [...declaration.declaredCapabilities,
      { capability: "content.read", purposeBn: "পাঠ পড়তে", purposeEn: "Read lessons" }],
  };
  const submitted = svc.declareMiniApp(dev, v2);
  assert.deepEqual(submitted.expandedCapabilities, ["content.read"]);
  // পর্যালোচনার আগে পুরোনো সংস্করণেই চলে, নতুন ক্ষমতা মেলে না
  await svc.call(owner, inst.id, { capability: "ui.render", handler: "timer.show", input: {} });
  assert.throws(() => svc.consent(owner, inst.id, { grantedCapabilities: ["content.read"] }),
    (e) => e.code === "CAPABILITY_NOT_DECLARED");
  svc.reviewMiniApp(reviewer, "study-timer", { decision: "approve" });
  const view = svc.getPermissions(owner, inst.id);
  assert.equal(view.installation.state, "needs_reconsent");
  assert.deepEqual(view.installation.pendingExpandedCapabilities, ["content.read"]);
  await assert.rejects(
    svc.call(owner, inst.id, { capability: "ui.render", handler: "timer.show", input: {} }),
    (e) => e.code === "RECONSENT_REQUIRED");
  // উপসেটে আবার সম্মতি দিলেই চালু; নতুন ক্ষমতা না দিলে মেলে না
  svc.consent(owner, inst.id, { grantedCapabilities: ["ui.render", "storage.kv"] });
  await svc.call(owner, inst.id, { capability: "ui.render", handler: "timer.show", input: {} });
  await assert.rejects(
    svc.call(owner, inst.id, { capability: "content.read", handler: "timer.show", input: {} }),
    (e) => e.code === "CAPABILITY_NOT_GRANTED");
  assert.ok(svc.consentLedger(owner, inst.id).events.some((e) => e.type === "reconsent"));
});

test("সংস্করণে ক্ষমতা না বাড়লে আবার সম্মতি লাগে না; বাদ পড়া অনুমতি সরে যায়", async () => {
  const { svc } = setup(); approved(svc);
  const inst = svc.install(owner, "study-timer", { grantedCapabilities: ["ui.render", "profile.read.basic"] });
  svc.declareMiniApp(dev, {
    ...declaration, version: "1.1.0",
    declaredCapabilities: declaration.declaredCapabilities.filter((d) => d.capability !== "profile.read.basic"),
  });
  svc.reviewMiniApp(reviewer, "study-timer", { decision: "approve" });
  const view = svc.getPermissions(owner, inst.id);
  assert.equal(view.installation.state, "enabled");
  assert.deepEqual(view.installation.grantedCapabilities, ["ui.render"]);
  await svc.call(owner, inst.id, { capability: "ui.render", handler: "timer.show", input: {} });
});

test("KV নামস্থান বিচ্ছিন্ন: অন্য বসানো ও অন্য ভাড়াটে চাবি পড়তে পারে না", () => {
  const { svc } = setup(); approved(svc);
  const a = svc.install(owner, "study-timer", { grantedCapabilities: ["storage.kv"] });
  const b = svc.install(owner2, "study-timer", { grantedCapabilities: ["storage.kv"] });
  const c = svc.install(otherTenant, "study-timer", { grantedCapabilities: ["storage.kv"] });
  svc.kvSet(owner, a.id, "note", { text: "গোপন" });
  assert.equal(svc.kvGet(owner, a.id, "note").value.text, "গোপন");
  assert.equal(svc.kvGet(owner2, b.id, "note").value, null);
  assert.equal(svc.kvGet(otherTenant, c.id, "note").value, null);
  // অন্যের বসানোতে সরাসরি হাত দিলে NOT_FOUND
  assert.throws(() => svc.kvGet(owner2, a.id, "note"), (e) => e.code === "NOT_FOUND");
  assert.throws(() => svc.kvGet(otherTenant, a.id, "note"), (e) => e.code === "NOT_FOUND");
  // storage.kv অনুমতি না থাকলে নিজের KV-ও নয়
  const d = svc.install({ actorId: "own3", role: "user", tenantId: "t1" }, "study-timer", {});
  assert.throws(() => svc.kvGet({ actorId: "own3", role: "user", tenantId: "t1" }, d.id, "note"),
    (e) => e.code === "CAPABILITY_NOT_GRANTED");
});

test("হ্যান্ডলার যুক্ত না থাকলে সৎ HANDLER_UNBOUND, ভুয়া সাফল্য নয়", async () => {
  const { svc } = setup(); approved(svc);
  const inst = svc.install(owner, "study-timer", { grantedCapabilities: ["ui.render"] });
  await assert.rejects(
    svc.call(owner, inst.id, { capability: "ui.render", handler: "missing.handler", input: {} }),
    (e) => e.code === "HANDLER_UNBOUND" && e.status === 503);
  assert.ok(svc.callLedger(owner, inst.id).calls.some((c) => c.code === "HANDLER_UNBOUND"));
});

test("সম্মতি পর্দা: সহজ ব্যাখ্যা, উদ্দেশ্য, ঝুঁকি, প্রত্যাহার বোতাম, একটি ভাষা-নিয়ন্ত্রণ", () => {
  const { svc } = setup(); approved(svc);
  const inst = svc.install(owner, "study-timer", { grantedCapabilities: ["ui.render"] });
  const result = svc.getPermissions(owner, inst.id);
  const bn = miniAppConsentScreen(result, "bn");
  assert.equal(bn.languageToggle.count, 1);
  assert.equal(bn.layout, "mobile_first_cards");
  assert.equal(bn.total, 4);
  assert.equal(bn.grantedTotal, 1);
  const ui = bn.cards.find((c) => c.capability === "ui.render");
  assert.equal(ui.label, CAPABILITY_LABELS["ui.render"].bn);
  assert.equal(ui.purpose, "টাইমার দেখাতে");
  assert.equal(ui.granted, true);
  assert.equal(ui.revokeLabel, "ফিরিয়ে নিন");
  const notify = bn.cards.find((c) => c.capability === "notify.send");
  assert.equal(notify.risk, "high");
  assert.equal(notify.needsExtraConfirmation, true);
  assert.equal(notify.revokeLabel, null);
  const en = miniAppConsentScreen(result, "en");
  assert.equal(en.cards.find((c) => c.capability === "ui.render").label, CAPABILITY_LABELS["ui.render"].en);
  assert.equal(en.cards.find((c) => c.capability === "ui.render").purpose, "Show the timer");
  assert.ok(bn.neverNote.includes("শিশুর তথ্য"));
  for (const cap of Object.keys(CAPABILITIES)) {
    assert.ok(CAPABILITY_LABELS[cap]?.bn && CAPABILITY_LABELS[cap]?.en, cap);
  }
});

test("রুট: চাঙ্কের তিন প্রান্তবিন্দুসহ পুরো প্রবাহ, ত্রুটিতে বাংলা-ইংরেজি বার্তা", async () => {
  const { svc } = setup();
  const handle = createMiniAppPermissionRoutes(svc);
  assert.ok(MINI_APP_PERMISSION_ROUTES.includes("GET /mini-apps/:id/permissions"));
  assert.ok(MINI_APP_PERMISSION_ROUTES.includes("POST /mini-apps/:id/consent"));
  assert.ok(MINI_APP_PERMISSION_ROUTES.includes("DELETE /mini-apps/:id/grants/:scope"));
  let r = await handle({ method: "POST", path: "/developer/mini-apps", actor: dev, body: declaration });
  assert.equal(r.status, 201);
  r = await handle({ method: "POST", path: "/developer/mini-apps/study-timer/review", actor: reviewer, body: { decision: "approve" } });
  assert.equal(r.status, 200);
  r = await handle({ method: "GET", path: "/mini-apps/study-timer/permissions", actor: owner });
  assert.equal(r.body.total, 4);
  r = await handle({ method: "POST", path: "/mini-apps/study-timer/install", actor: owner, body: {} });
  assert.equal(r.status, 201);
  const id = r.body.id;
  r = await handle({ method: "POST", path: `/mini-apps/${id}/consent`, actor: owner, body: { grantedCapabilities: ["ui.render", "storage.kv"] } });
  assert.equal(r.status, 200);
  r = await handle({ method: "GET", path: `/mini-apps/${id}/permissions/screen`, actor: owner, query: { locale: "en" } });
  assert.equal(r.body.screen.grantedTotal, 2);
  r = await handle({ method: "DELETE", path: `/mini-apps/${id}/grants/ui.render`, actor: owner });
  assert.equal(r.body.changed, true);
  r = await handle({ method: "POST", path: `/mini-apps/installations/${id}/call`, actor: owner, body: { capability: "ui.render", handler: "timer.show", input: {} } });
  assert.equal(r.status, 403);
  assert.equal(r.body.error.code, "CAPABILITY_NOT_GRANTED");
  assert.ok(r.body.error.messages.bn && r.body.error.messages.en);
  r = await handle({ method: "GET", path: "/nope", actor: owner });
  assert.equal(r.status, 404);
});

test("সব ত্রুটি-কোডের বাংলা ও ইংরেজি বার্তা আছে", () => {
  for (const [code, text] of Object.entries(ERROR_TEXT)) {
    assert.ok(text.bn.length > 3 && text.en.length > 3, code);
  }
});

test("পরিসংখ্যান সৎ: গ্রাহক ০, আয় ০, পাইলট ০", () => {
  const { svc } = setup(); approved(svc);
  svc.install(owner, "study-timer", { grantedCapabilities: ["ui.render"] });
  const s = svc.stats(security);
  assert.equal(s.customers, 0); assert.equal(s.revenue, 0); assert.equal(s.pilot, 0);
  assert.equal(s.installations, 1);
  assert.equal(s.consentEvents, 1);
});
