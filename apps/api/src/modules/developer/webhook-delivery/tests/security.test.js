import { test } from "node:test";
import assert from "node:assert/strict";
import { WebhookDeliveryService, validateEndpointUrl, isPublicIp,
  verifyDeliverySignature, webhookScreen } from "../index.js";

const dev = { tenantId: "t1", actorId: "dev1", role: "developer" };
const dev2 = { tenantId: "t1", actorId: "dev2", role: "developer" };
const otherTenant = { tenantId: "t2", actorId: "dev9", role: "developer" };
const admin = { tenantId: "t1", actorId: "root1", role: "super_admin" };
const system = { tenantId: "t1", actorId: "platform", role: "system" };
const reg = (s, over = {}, actor = dev) => s.registerEndpoint(actor,
  { name: "হুক", url: "https://hooks.example.com/in",
    events: ["order.paid"], ...over });

test("SSRF: অভ্যন্তরীণ/মেটাডেটা/ছদ্ম ঠিকানা সব প্রত্যাখ্যান", async () => {
  const s = new WebhookDeliveryService();
  const blocked = [
    "https://localhost/in", "https://sub.localhost/in",
    "https://127.0.0.1/in", "https://10.0.0.5/in", "https://172.16.0.1/in",
    "https://172.31.255.1/in", "https://192.168.1.1/in",
    "https://169.254.169.254/latest/meta-data", "https://metadata.google.internal/in",
    "https://[::1]/in", "https://[fe80::1]/in", "https://[fd00::1]/in",
    "https://[::ffff:127.0.0.1]/in", "https://[::ffff:10.0.0.1]/in",
    "https://0x7f.0.0.1/in", "https://2130706433/in", "https://0177.0.0.1/in",
    "https://intranet/in", "https://hooks.local/in", "https://hooks.internal/in",
    "https://100.64.0.1/in", "https://0.0.0.0/in", "https://224.0.0.1/in",
    "https://hooks.example.com:8443/in",
  ];
  for (const url of blocked)
    await assert.rejects(() => reg(s, { url }),
      (e) => e.code === "SSRF_BLOCKED", url);
  await assert.rejects(() => reg(s, { url: "http://hooks.example.com/in" }),
    (e) => e.code === "INSECURE_URL");
  await assert.rejects(
    () => reg(s, { url: "https://user:pass@hooks.example.com/in" }),
    (e) => e.code === "INVALID_URL");
  await assert.rejects(() => reg(s, { url: "https://hooks.example.com/in#x" }),
    (e) => e.code === "INVALID_URL");
  assert.equal(s.listEndpoints(dev).total, 0);
});

test("SSRF: প্রকাশ্য ঠিকানা চলে, IP শ্রেণিবিভাগ ঠিক", () => {
  assert.equal(validateEndpointUrl("https://hooks.example.com/in"),
    "https://hooks.example.com/in");
  assert.equal(validateEndpointUrl("https://93.184.216.34/in"),
    "https://93.184.216.34/in");
  assert.ok(validateEndpointUrl("https://[2606:4700:4700::1111]/in"));
  assert.equal(isPublicIp("8.8.8.8"), true);
  assert.equal(isPublicIp("172.32.0.1"), true);
  assert.equal(isPublicIp("172.15.0.1"), true);
  assert.equal(isPublicIp("::ffff:8.8.8.8"), true);
  assert.equal(isPublicIp("2001:db8::1"), false);
  assert.equal(isPublicIp("not-an-ip"), false);
});

test("DNS: অভ্যন্তরীণে সমাধান হলে নিবন্ধন বন্ধ; সমাধান ব্যর্থ হলে সৎ ত্রুটি", async () => {
  const priv = new WebhookDeliveryService({
    dnsResolver: async () => ["93.184.216.34", "10.0.0.9"] });
  await assert.rejects(() => reg(priv), (e) => e.code === "SSRF_BLOCKED");
  const broken = new WebhookDeliveryService({
    dnsResolver: async () => { throw new Error("dns down"); } });
  await assert.rejects(() => reg(broken),
    (e) => e.code === "ENDPOINT_UNRESOLVABLE");
  const empty = new WebhookDeliveryService({ dnsResolver: async () => [] });
  await assert.rejects(() => reg(empty),
    (e) => e.code === "ENDPOINT_UNRESOLVABLE");
});

test("DNS rebinding: পাঠানোর সময় অভ্যন্তরীণ হলে পাঠানো হয় না, ঠিকানা বন্ধ", async () => {
  let answers = ["93.184.216.34"];
  let transportCalls = 0;
  const s = new WebhookDeliveryService({
    dnsResolver: async () => answers,
    transport: async () => { transportCalls += 1; return { statusCode: 200 }; } });
  const created = await reg(s);
  answers = ["169.254.169.254"];
  const out = await s.sendTestEvent(dev, created.endpointId);
  assert.equal(transportCalls, 0);
  assert.equal(out.state, "failed");
  assert.equal(out.code, "SSRF_BLOCKED");
  const ep = s.getEndpoint(dev, created.endpointId);
  assert.equal(ep.state, "disabled");
  assert.equal(ep.disabledReason, "ssrf_blocked");
  const history = s.listDeliveries(dev, created.endpointId).deliveries[0];
  assert.equal(history.attempts[0].outcome, "ssrf_blocked");
});

test("ভাড়াটে বিচ্ছিন্নতা: অন্য ভাড়াটে/ডেভেলপার কিছুই পান না, অস্তিত্ব ফাঁস নয়", async () => {
  const s = new WebhookDeliveryService({
    transport: async () => ({ statusCode: 200 }) });
  const created = await reg(s);
  await s.sendTestEvent(dev, created.endpointId);
  for (const actor of [otherTenant, dev2]) {
    assert.equal(s.listEndpoints(actor).total, 0);
    assert.throws(() => s.getEndpoint(actor, created.endpointId),
      (e) => e.code === "NOT_FOUND");
    assert.throws(() => s.listDeliveries(actor, created.endpointId),
      (e) => e.code === "NOT_FOUND");
    assert.throws(() => s.disableEndpoint(actor, created.endpointId),
      (e) => e.code === "NOT_FOUND");
    assert.throws(() => s.rotateSecret(actor, created.endpointId),
      (e) => e.code === "NOT_FOUND");
    await assert.rejects(() => s.sendTestEvent(actor, created.endpointId),
      (e) => e.code === "NOT_FOUND");
  }
  // অন্য ভাড়াটের ঘটনা এই ভাড়াটের ঠিকানায় যায় না।
  const out = s.emitEvent({ tenantId: "t2", actorId: "platform", role: "system" },
    { type: "order.paid", data: {} });
  assert.equal(out.deliveriesCreated, 0);
  assert.equal(s.auditTrail(admin).audit.every((r) => r.tenantId === "t1"), true);
});

test("ভূমিকা: সুপার-অ্যাডমিন দেখেন/বন্ধ করেন, অন্যের নামে তৈরি/ঘূর্ণন/পরীক্ষা নয়", async () => {
  const s = new WebhookDeliveryService();
  const created = await reg(s);
  assert.equal(s.listEndpoints(admin).total, 1);
  await assert.rejects(() => reg(s, { url: "https://x.example.com/in" }, admin),
    (e) => e.code === "FORBIDDEN");
  assert.throws(() => s.rotateSecret(admin, created.endpointId),
    (e) => e.code === "FORBIDDEN");
  await assert.rejects(() => s.sendTestEvent(admin, created.endpointId),
    (e) => e.code === "FORBIDDEN");
  assert.equal(s.disableEndpoint(admin, created.endpointId).state, "disabled");
  // ডেভেলপার ঘটনা ছাড়তে পারেন না; system ঠিকানা বানাতে পারেন না।
  assert.throws(() => s.emitEvent(dev, { type: "order.paid", data: {} }),
    (e) => e.code === "FORBIDDEN");
  await assert.rejects(() => reg(s, { url: "https://y.example.com/in" }, system),
    (e) => e.code === "FORBIDDEN");
  assert.throws(() => s.stats(dev), (e) => e.code === "FORBIDDEN");
  assert.throws(() => s.auditTrail(dev), (e) => e.code === "FORBIDDEN");
});

test("দেহে ভাড়াটে/ভূমিকা/গোপন/অবস্থা বসানো প্রত্যাখ্যান", async () => {
  const s = new WebhookDeliveryService();
  for (const field of ["tenantId", "role", "secret", "secretHash", "state",
    "developerId", "consecutiveFailures"])
    await assert.rejects(() => reg(s, { [field]: "x" }),
      (e) => e.code === "FORBIDDEN_FIELD", field);
  assert.throws(() => s.emitEvent(system,
    { type: "order.paid", tenantId: "t2", data: {} }),
    (e) => e.code === "FORBIDDEN_FIELD");
});

test("গোপন কোথাও ফাঁস নয়: তালিকা, ইতিহাস, অডিট, পর্দা, পরিসংখ্যান, রেকর্ড", async () => {
  const s = new WebhookDeliveryService({
    transport: async () => ({ statusCode: 200 }) });
  const created = await reg(s);
  await s.sendTestEvent(dev, created.endpointId);
  const surfaces = [
    JSON.stringify(s.listEndpoints(dev)),
    JSON.stringify(s.listDeliveries(dev, created.endpointId)),
    JSON.stringify(s.auditTrail(admin)),
    JSON.stringify(s.stats(admin)),
    JSON.stringify(webhookScreen(
      { endpoints: s.listEndpoints(dev).endpoints,
        deliveries: s.listDeliveries(dev, created.endpointId).deliveries })),
    JSON.stringify([...s.endpoints.values()]),
    JSON.stringify([...s.deliveries.values()].map(
      ({ body, ...rest }) => rest)),
  ];
  for (const text of surfaces)
    assert.ok(!text.includes(created.signingSecret));
});

test("sealer পোর্ট: সিল-করা আকার সংরক্ষিত, কাঁচা নয়; স্বাক্ষর তবু মেলে", async () => {
  const calls = [];
  const sealer = {
    seal: (v) => "sealed:" + Buffer.from(v).toString("base64"),
    unseal: (v) => Buffer.from(v.slice(7), "base64").toString(),
  };
  const s = new WebhookDeliveryService({ secretSealer: sealer,
    transport: async (req) => { calls.push(req); return { statusCode: 200 }; } });
  const created = await reg(s);
  const record = [...s.endpoints.values()][0];
  assert.ok(record.sealedSecret.startsWith("sealed:"));
  assert.ok(!JSON.stringify(record).includes(created.signingSecret));
  const out = await s.sendTestEvent(dev, created.endpointId);
  assert.equal(out.state, "delivered");
  assert.equal(verifyDeliverySignature(created.signingSecret, calls[0].body,
    calls[0].headers["x-webhook-signature"]).ok, true);
});

test("পুনঃপ্রচার: পুরোনো সময়-চিহ্ন, বদলানো দেহ ও ভুল গোপন প্রত্যাখ্যান", async () => {
  const calls = [];
  const s = new WebhookDeliveryService({
    transport: async (req) => { calls.push(req); return { statusCode: 200 }; } });
  const created = await reg(s);
  await s.sendTestEvent(dev, created.endpointId);
  const header = calls[0].headers["x-webhook-signature"];
  const t = Number(/t=(\d+)/.exec(header)[1]);
  assert.equal(verifyDeliverySignature(created.signingSecret,
    calls[0].body, header, { nowSec: t }).ok, true);
  assert.deepEqual(verifyDeliverySignature(created.signingSecret,
    calls[0].body, header, { nowSec: t + 301 }), { ok: false, reason: "stale" });
  assert.equal(verifyDeliverySignature(created.signingSecret,
    calls[0].body + " ", header, { nowSec: t }).ok, false);
  assert.equal(verifyDeliverySignature("whsec_" + "A".repeat(43),
    calls[0].body, header, { nowSec: t }).ok, false);
  assert.equal(verifyDeliverySignature(created.signingSecret,
    calls[0].body, "garbage", { nowSec: t }).ok, false);
});

test("পরিবহনের ভুল-বার্তা খাতায় নয়; অবোধ্য উত্তর ব্যর্থ, delivered নয়", async () => {
  let mode = "throw";
  const s = new WebhookDeliveryService({ transport: async () => {
    if (mode === "throw") throw new Error("connect to 10.0.0.1 secret-leak");
    return { statusCode: "ok" };
  } });
  const created = await reg(s);
  let out = await s.sendTestEvent(dev, created.endpointId);
  assert.equal(out.state, "pending");
  assert.equal(out.code, "NETWORK_ERROR");
  mode = "malformed";
  out = await s.sendTestEvent(dev, created.endpointId);
  assert.equal(out.code, "MALFORMED_RESPONSE");
  const history = JSON.stringify(s.listDeliveries(dev, created.endpointId));
  assert.ok(!history.includes("secret-leak"));
  assert.ok(!history.includes("10.0.0.1"));
});

test("লেখা বন্ধ থাকলে নতুন কাজ বন্ধ, ঠিকানা বন্ধ করা তবু চলে", async () => {
  const s = new WebhookDeliveryService({ writesEnabled: false });
  await assert.rejects(() => reg(s), (e) => e.code === "MODULE_DISABLED");
  const live = new WebhookDeliveryService();
  const created = await reg(live);
  live.writesEnabled = false;
  assert.throws(() => live.emitEvent(system, { type: "order.paid", data: {} }),
    (e) => e.code === "MODULE_DISABLED");
  await assert.rejects(() => live.sendTestEvent(dev, created.endpointId),
    (e) => e.code === "MODULE_DISABLED");
  assert.equal(live.disableEndpoint(dev, created.endpointId).state, "disabled");
});
