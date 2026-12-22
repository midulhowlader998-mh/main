import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { WebhookDeliveryService, WEBHOOK_EVENTS, RETRY_POLICY,
  verifyDeliverySignature, webhookScreen, createWebhookRoutes,
  WEBHOOK_ROUTES, errorMessages } from "../index.js";

const dev = { tenantId: "t1", actorId: "dev1", role: "developer" };
const admin = { tenantId: "t1", actorId: "root1", role: "super_admin" };
const system = { tenantId: "t1", actorId: "platform", role: "system" };
const clock = (start = 1_700_000_000_000) => {
  let t = start;
  return { now: () => t, advance: (ms) => { t += ms; } };
};
const reg = (s, over = {}) => s.registerEndpoint(dev,
  { name: "আমার হুক", url: "https://hooks.example.com/in",
    events: ["order.paid"], ...over });

test("নিবন্ধন: গোপন শুধু একবার, সংরক্ষণে হ্যাশ, তালিকায় গোপন/হ্যাশ নেই", async () => {
  const s = new WebhookDeliveryService();
  const created = await reg(s);
  assert.ok(created.signingSecret.startsWith("whsec_"));
  assert.equal(created.secretShownOnce, true);
  const stored = JSON.stringify([...s.endpoints.values()]);
  assert.ok(!stored.includes(created.signingSecret));
  const listed = s.listEndpoints(dev);
  assert.equal(listed.total, 1);
  assert.ok(!JSON.stringify(listed).includes(created.signingSecret));
  assert.ok(!("secretHash" in listed.endpoints[0]));
  assert.ok(!("signingSecret" in listed.endpoints[0]));
  assert.equal(s.getEndpoint(dev, created.endpointId).secretPrefix,
    created.secretPrefix);
});

test("দ্বৈত জমা: একই ঠিকানা, গোপন দ্বিতীয়বার নয়; একই url+ঘটনা 409", async () => {
  const s = new WebhookDeliveryService();
  const first = await reg(s, { idempotencyKey: "k1" });
  const again = await reg(s, { idempotencyKey: "k1" });
  assert.equal(again.endpointId, first.endpointId);
  assert.equal(again.signingSecret, null);
  assert.equal(again.duplicate, true);
  await assert.rejects(() => reg(s), (e) => e.code === "DUPLICATE_ENDPOINT");
});

test("ঘটনা: ওয়াইল্ডকার্ড/অজানা/পরীক্ষামূলক সাবস্ক্রিপশন প্রত্যাখ্যান, হুবহু মিলেই পাঠানো", async () => {
  const s = new WebhookDeliveryService();
  for (const events of [["*"], ["order.*"], ["order.shipped"], ["webhook.test"],
    [], ["order.paid", "order.paid"], "order.paid"])
    await assert.rejects(() => reg(s, { events }),
      (e) => e.code === "INVALID_EVENT", JSON.stringify(events));
  const a = await reg(s);
  await reg(s, { url: "https://other.example.com/in", events: ["order.created"] });
  const out = s.emitEvent(system,
    { type: "order.paid", eventId: "evt-1", data: { orderId: "o1", amount: 500 } });
  assert.equal(out.deliveriesCreated, 1);
  assert.equal(s.listDeliveries(dev, a.endpointId).total, 1);
  assert.throws(() => s.emitEvent(system, { type: "order.shipped", data: {} }),
    (e) => e.code === "INVALID_EVENT");
});

test("পরীক্ষামূলক ঘটনা: আসল পরিবহনে পৌঁছায়, স্বাক্ষর মেলে, খাতায় delivered", async () => {
  const c = clock();
  const calls = [];
  const s = new WebhookDeliveryService({ now: c.now,
    transport: async (req) => { calls.push(req); return { statusCode: 204 }; } });
  const created = await reg(s);
  const out = await s.sendTestEvent(dev, created.endpointId);
  assert.equal(out.state, "delivered");
  assert.equal(out.sent, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://hooks.example.com/in");
  assert.equal(calls[0].headers["x-webhook-event"], "webhook.test");
  const verdict = verifyDeliverySignature(created.signingSecret, calls[0].body,
    calls[0].headers["x-webhook-signature"],
    { nowSec: Math.floor(c.now() / 1000) });
  assert.deepEqual(verdict, { ok: true });
  const payload = JSON.parse(calls[0].body);
  assert.equal(payload.test, true);
  assert.equal(payload.type, "webhook.test");
  const history = s.listDeliveries(dev, created.endpointId);
  assert.equal(history.deliveries[0].state, "delivered");
  assert.equal(history.deliveries[0].attempts[0].outcome, "delivered");
  assert.equal(history.deliveries[0].attempts[0].statusCode, 204);
  assert.ok(!JSON.stringify(history).includes("webhook test")); // পেলোডের মান ইতিহাসে নয়
});

test("পরিবহন অসংযুক্ত: অপেক্ষমাণই থাকে, ভুয়া delivered নয়, চেষ্টা গোনা হয় না", async () => {
  const s = new WebhookDeliveryService();
  const created = await reg(s);
  const out = await s.sendTestEvent(dev, created.endpointId);
  assert.equal(out.state, "pending");
  assert.equal(out.sent, false);
  assert.equal(out.code, "TRANSPORT_UNBOUND");
  assert.equal(out.attemptCount, 0);
  const history = s.listDeliveries(dev, created.endpointId);
  assert.equal(history.deliveries[0].attempts[0].outcome, "not_sent_transport_unbound");
  const emitted = s.emitEvent(system, { type: "order.paid", data: { orderId: "o2" } });
  const counts = await s.processDueDeliveries(system);
  assert.equal(counts.delivered, 0);
  assert.equal(counts.notSent, 2);
  assert.equal(s.stats(admin).pendingDeliveries, 2);
  assert.equal(s.stats(admin).transportBound, false);
  assert.ok(emitted.deliveryIds.length === 1);
});

test("পুনঃচেষ্টা: ব্যবধান নীতি খাতায়, সময় না হলে নয়, ৬ চেষ্টায় ব্যর্থ", async () => {
  const c = clock();
  let calls = 0;
  const s = new WebhookDeliveryService({ now: c.now,
    transport: async () => { calls += 1; return { statusCode: 500 }; } });
  const created = await reg(s);
  const { deliveryIds } = s.emitEvent(system,
    { type: "order.paid", eventId: "evt-r", data: { orderId: "o3" } });
  const id = deliveryIds[0];
  let out = await s.attemptDelivery(system, id);
  assert.equal(out.state, "pending");
  assert.equal(out.attemptCount, 1);
  assert.equal(Date.parse(out.nextAttemptAt) - c.now(), 60_000);
  out = await s.attemptDelivery(system, id); // সময় হয়নি
  assert.equal(out.code, "NOT_DUE");
  assert.equal(calls, 1);
  for (const wait of [60, 300, 900, 3600, 21600]) {
    c.advance(wait * 1000);
    out = await s.attemptDelivery(system, id);
  }
  assert.equal(calls, RETRY_POLICY.maxAttempts);
  assert.equal(out.state, "failed");
  assert.equal(out.attemptCount, 6);
  const history = s.listDeliveries(dev, created.endpointId).deliveries[0];
  assert.deepEqual(history.retryBackoffSec, [60, 300, 900, 3600, 21600]);
  assert.equal(history.attempts.filter((x) => x.outcome === "failed").length, 6);
  assert.equal(history.lastErrorCode, "HTTP_500");
  assert.equal(s.getEndpoint(dev, created.endpointId).consecutiveFailures, 1);
});

test("পরপর ব্যর্থতায় ঠিকানা নিজে বন্ধ; চালু করলে গণনা শূন্য", async () => {
  const c = clock();
  const s = new WebhookDeliveryService({ now: c.now, disableAfterFailures: 2,
    transport: async () => ({ statusCode: 503 }) });
  const created = await reg(s);
  for (const n of [1, 2]) {
    const { deliveryIds } = s.emitEvent(system,
      { type: "order.paid", eventId: `evt-f${n}`, data: {} });
    for (let i = 0; i < 6; i += 1) {
      await s.attemptDelivery(system, deliveryIds[0], { force: true });
    }
  }
  const ep = s.getEndpoint(dev, created.endpointId);
  assert.equal(ep.state, "disabled");
  assert.equal(ep.disabledReason, "auto_failures");
  const skipped = s.emitEvent(system, { type: "order.paid", data: {} });
  assert.equal(skipped.deliveriesCreated, 0);
  assert.equal(skipped.skippedDisabled, 1);
  const enabled = s.enableEndpoint(dev, created.endpointId);
  assert.equal(enabled.state, "active");
  assert.equal(enabled.consecutiveFailures, 0);
});

test("410 পেলে সঙ্গে সঙ্গে বন্ধ; 302 ব্যর্থ, delivered নয়", async () => {
  let status = 302;
  const s = new WebhookDeliveryService({
    transport: async () => ({ statusCode: status }) });
  const created = await reg(s);
  let out = await s.sendTestEvent(dev, created.endpointId);
  assert.equal(out.state, "pending");
  assert.equal(out.code, "HTTP_302");
  status = 410;
  out = await s.sendTestEvent(dev, created.endpointId);
  assert.equal(out.state, "failed");
  const ep = s.getEndpoint(dev, created.endpointId);
  assert.equal(ep.state, "disabled");
  assert.equal(ep.disabledReason, "gone_410");
  await assert.rejects(() => s.sendTestEvent(dev, created.endpointId),
    (e) => e.code === "ENDPOINT_DISABLED");
});

test("একই ঘটনা দুবার ছাড়লে দ্বৈত পাঠানো হয় না", async () => {
  const s = new WebhookDeliveryService();
  await reg(s);
  const first = s.emitEvent(system,
    { type: "order.paid", eventId: "evt-dup", data: { orderId: "o4" } });
  const second = s.emitEvent(system,
    { type: "order.paid", eventId: "evt-dup", data: { orderId: "o4" } });
  assert.equal(second.duplicate, true);
  assert.deepEqual(second.deliveryIds, first.deliveryIds);
  assert.equal(s.stats(admin).pendingDeliveries, 1);
});

test("পেলোড কম-তথ্য: গোপন/ব্যক্তিগত ক্ষেত্র ও অতিবড় তথ্য প্রত্যাখ্যান", async () => {
  const s = new WebhookDeliveryService();
  await reg(s);
  for (const data of [{ email: "a@b.c" }, { nested: { phone: "01" } },
    { apiKey: "x" }, { items: [{ card: "1" }] }, { note: "whsec_abcdefghijklmnop" }])
    assert.throws(() => s.emitEvent(system, { type: "order.paid", data }),
      (e) => e.code === "FORBIDDEN_PAYLOAD_FIELD", JSON.stringify(data));
  assert.throws(() => s.emitEvent(system,
    { type: "order.paid", data: { blob: "x".repeat(500) , list:
      Array.from({ length: 50 }, () => "y".repeat(400)) } }),
    (e) => e.code === "PAYLOAD_TOO_LARGE" || e.code === "VALIDATION");
  const ok = s.emitEvent(system,
    { type: "order.paid", data: { orderId: "o5", amount: 10, currency: "BDT" } });
  assert.equal(ok.deliveriesCreated, 1);
});

test("গোপন ঘূর্ণন: নতুন একবার, পুরোনো স্বাক্ষর আর মেলে না", async () => {
  const c = clock();
  const calls = [];
  const s = new WebhookDeliveryService({ now: c.now,
    transport: async (req) => { calls.push(req); return { statusCode: 200 }; } });
  const created = await reg(s);
  const rotated = s.rotateSecret(dev, created.endpointId);
  assert.notEqual(rotated.signingSecret, created.signingSecret);
  await s.sendTestEvent(dev, created.endpointId);
  const header = calls[0].headers["x-webhook-signature"];
  const nowSec = Math.floor(c.now() / 1000);
  assert.equal(verifyDeliverySignature(rotated.signingSecret,
    calls[0].body, header, { nowSec }).ok, true);
  assert.equal(verifyDeliverySignature(created.signingSecret,
    calls[0].body, header, { nowSec }).ok, false);
  assert.ok(!JSON.stringify(s.listEndpoints(dev)).includes(rotated.signingSecret));
});

test("পর্দা: সৎ খালি, একটিমাত্র ভাষা-বদল, বাংলা-ইংরেজি, লেখা ছাঁটা", async () => {
  const empty = webhookScreen({}, "bn");
  assert.equal(empty.layout, "mobile-first");
  assert.equal(empty.languageToggle.count, 1);
  assert.ok(empty.endpoints.emptyLabel);
  assert.ok(empty.deliveries.emptyLabel);
  const s = new WebhookDeliveryService();
  const created = await reg(s);
  const bn = webhookScreen(
    { endpoints: s.listEndpoints(dev).endpoints, role: "developer" }, "bn");
  const en = webhookScreen(
    { endpoints: s.listEndpoints(dev).endpoints, role: "developer" }, "en");
  assert.equal(bn.headline, "ডেভেলপার ওয়েবহুক");
  assert.equal(en.headline, "Developer webhooks");
  // নামে < > নিবন্ধনেই প্রত্যাখ্যান; পর্দা তবু ছাঁটে (দ্বৈত পাহারা)।
  const dirty = webhookScreen({ endpoints: [{ endpointId: "x",
    name: "হুক <script>", url: "https://a.example.com/", events: [],
    secretPrefix: "whsec_x", state: "active", consecutiveFailures: 0 }],
    role: "developer" }, "bn");
  assert.ok(!dirty.endpoints.cards[0].name.includes("<script>"));
  assert.equal(bn.endpoints.cards[0].canTest, true);
  assert.ok(created.endpointId);
});

test("পথ: নিবন্ধন → পরীক্ষা (অপেক্ষমাণ সৎ) → ইতিহাস → পর্দা; ত্রুটি দুই ভাষায়", async () => {
  const s = new WebhookDeliveryService();
  const handle = createWebhookRoutes(s);
  const created = await handle({ method: "POST", path: "/api/developer/webhooks",
    actor: dev, body: { name: "হুক", url: "https://hooks.example.com/in",
      events: ["order.paid"] } });
  assert.equal(created.status, 201);
  const id = created.body.endpointId;
  const tested = await handle({ method: "POST",
    path: `/api/developer/webhooks/${id}/test`, actor: dev });
  assert.equal(tested.status, 200);
  assert.equal(tested.body.state, "pending");
  assert.equal(tested.body.code, "TRANSPORT_UNBOUND");
  const history = await handle({ method: "GET",
    path: `/api/developer/webhooks/${id}/deliveries`, actor: dev });
  assert.equal(history.body.total, 1);
  const screen = await handle({ method: "GET",
    path: "/api/developer/webhooks/screen", actor: dev, query: { locale: "en" } });
  assert.equal(screen.body.screen.languageToggle.count, 1);
  assert.equal(screen.body.screen.deliveries.cards[0].state, "pending");
  const bad = await handle({ method: "POST", path: "/api/developer/webhooks",
    actor: dev, body: { name: "x", url: "http://hooks.example.com/in",
      events: ["order.paid"] } });
  assert.equal(bad.body.error.code, "INSECURE_URL");
  assert.ok(bad.body.error.messages.bn && bad.body.error.messages.en);
  const missing = await handle({ method: "GET", path: "/nope", actor: dev });
  assert.equal(missing.status, 404);
  const wrong = await handle({ method: "DELETE",
    path: "/api/developer/webhooks", actor: dev });
  assert.equal(wrong.status, 405);
});

test("সীমা: ঠিকানা ও পরীক্ষামূলক হারের সীমা", async () => {
  const s = new WebhookDeliveryService({
    maxActiveEndpointsPerDeveloper: 1, maxTestPerHour: 1,
    transport: async () => ({ statusCode: 200 }) });
  const created = await reg(s);
  await assert.rejects(
    () => reg(s, { url: "https://two.example.com/in" }),
    (e) => e.code === "ENDPOINT_LIMIT");
  await s.sendTestEvent(dev, created.endpointId);
  await assert.rejects(() => s.sendTestEvent(dev, created.endpointId),
    (e) => e.code === "RATE_LIMITED");
});

test("কর্মী-পথ: সময়-হওয়া পাঠানো গোনা ফল দেয়", async () => {
  const s = new WebhookDeliveryService({
    transport: async () => ({ statusCode: 200 }) });
  await reg(s);
  s.emitEvent(system, { type: "order.paid", data: {} });
  s.emitEvent(system, { type: "order.created", data: {} }); // সাবস্ক্রাইব নয়
  const counts = await s.processDueDeliveries(system);
  assert.deepEqual(counts, { considered: 1, delivered: 1, failed: 0,
    stillPending: 0, notSent: 0 });
});

test("মাইগ্রেশন পাঠে: কাঁচা গোপনের কলাম নেই, RLS জোরপূর্বক, down আছে", () => {
  const sql = readFileSync(new URL(
    "../migrations/0001_webhook_delivery.sql", import.meta.url), "utf8");
  const down = readFileSync(new URL(
    "../migrations/0001_webhook_delivery.down.sql", import.meta.url), "utf8");
  assert.ok(!/raw_secret|signing_secret\s+text/.test(sql));
  assert.ok(sql.includes("secret_hash"));
  assert.ok(sql.includes("sealed_secret"));
  assert.equal((sql.match(/FORCE ROW LEVEL SECURITY/g) ?? []).length, 5);
  assert.equal((sql.match(/CREATE POLICY/g) ?? []).length, 5);
  assert.equal((down.match(/DROP TABLE IF EXISTS/g) ?? []).length, 5);
  assert.ok(sql.includes("developer_webhook_deliveries"));
});

test("গণনা বাঁধা: পথ ১২, ঘটনা ১০, পরিসংখ্যানে ০/০/০, ত্রুটি দুই ভাষায়", async () => {
  assert.equal(WEBHOOK_ROUTES.length, 12);
  assert.equal(WEBHOOK_EVENTS.length, 10);
  const s = new WebhookDeliveryService();
  const stats = s.stats(admin);
  assert.equal(stats.customers, 0);
  assert.equal(stats.revenue, 0);
  assert.equal(stats.pilot, 0);
  for (const code of ["SSRF_BLOCKED", "TRANSPORT_UNBOUND", "INVALID_EVENT"]) {
    const m = errorMessages(code);
    assert.ok(m.bn.length > 0 && m.en.length > 0 && m.bn !== m.en);
  }
});
