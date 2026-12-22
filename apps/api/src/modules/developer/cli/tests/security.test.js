import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { CliService, CLI_SCOPES, createCliRoutes, redactForLog } from "../index.js";

const dev = { tenantId: "t1", actorId: "dev1", role: "developer" };
const dev2 = { tenantId: "t1", actorId: "dev2", role: "developer" };
const otherTenant = { tenantId: "t2", actorId: "dev9", role: "developer" };
const reviewer = { tenantId: "t1", actorId: "rev1", role: "reviewer" };
const admin = { tenantId: "t1", actorId: "root1", role: "super_admin" };
const ALL = [...CLI_SCOPES];
const mk = (opts = {}) => new CliService(opts);
const keyOf = (s, actor = dev, scopes = ALL) => s.createKey(actor, { name: "k", scopes });
const sha = (x) => createHash("sha256").update(x).digest("hex");
async function seed(s, rawKey) {
  const init = await s.runCommand(rawKey, "t1", { command: "project.init",
    args: { name: "amar-theme", type: "theme" } });
  const built = await s.runCommand(rawKey, "t1", { command: "package.build",
    args: { projectId: init.data.projectId,
      files: [{ path: "manifest.json", size: 10, sha256: sha("m") }] } });
  await s.runCommand(rawKey, "t1", { command: "profile.set", args: { name: "prod" } });
  return { projectId: init.data.projectId, packageId: built.data.packageId };
}

test("অন্য ভাড়াটের প্রসঙ্গে চাবি: একই সাধারণ ত্রুটি, অস্তিত্ব ফাঁস নয়", async () => {
  const s = mk(); const { rawKey } = keyOf(s);
  const cross = await s.runCommand(rawKey, "t2", { command: "whoami" });
  const wrong = await s.runCommand("main_cli_" + "x".repeat(40), "t1", { command: "whoami" });
  assert.equal(cross.code, "INVALID_KEY"); assert.equal(wrong.code, "INVALID_KEY");
  assert.deepEqual(cross.messages, wrong.messages);
  // ব্যর্থ চেষ্টার খাতা চাবির নিজের ভাড়াটেতে, অন্যের খাতায় চিহ্ন নেই।
  assert.equal(s.usageFor(otherTenant).total, 0);
  assert.equal(s.auditTrail({ ...admin, tenantId: "t2" }).total, 0);
});

test("অন্য ডেভেলপার/ভাড়াটের প্রকল্প, প্যাকেজ, প্রোফাইল: পাওয়া যায়নি বা খালি", async () => {
  const s = mk(); const { rawKey } = keyOf(s);
  const { projectId, packageId } = await seed(s, rawKey);
  const { rawKey: raw2 } = keyOf(s, dev2);
  for (const input of [
    { command: "package.build", args: { projectId,
      files: [{ path: "a.js", size: 1, sha256: sha("a") }] } },
    { command: "submission.create", args: { packageId } },
    { command: "profile.show", args: { name: "prod" } },
    { command: "profile.delete", args: { name: "prod" }, confirm: "prod" },
    { command: "project.preview", args: { projectId } },
  ]) {
    const r = await s.runCommand(raw2, "t1", input);
    assert.equal(r.code, "NOT_FOUND", input.command);
    assert.equal(r.exitCode, 4);
  }
  const list = await s.runCommand(raw2, "t1", { command: "project.list" });
  assert.equal(list.data.total, 0);
  const profiles = await s.runCommand(raw2, "t1", { command: "profile.list" });
  assert.equal(profiles.data.total, 0);
  const { rawKey: rawT2 } = keyOf(s, otherTenant);
  const crossList = await s.runCommand(rawT2, "t2", { command: "package.list" });
  assert.equal(crossList.data.total, 0);
});

test("অন্যের চাবি বাতিলের চেষ্টা: নিশ্চিতকরণ থাকলেও পাওয়া যায়নি", async () => {
  const s = mk(); const created = keyOf(s);
  assert.throws(() => s.revokeKey(dev2, created.keyId, { confirm: created.keyId }),
    (e) => e.code === "NOT_FOUND");
  assert.throws(() => s.revokeKey(reviewer, created.keyId, { confirm: created.keyId }),
    (e) => e.code === "NOT_FOUND");
  assert.throws(() => s.revokeKey({ ...admin, tenantId: "t2" }, created.keyId,
    { confirm: created.keyId }), (e) => e.code === "NOT_FOUND");
  const { rawKey: raw2 } = keyOf(s, dev2);
  const r = await s.runCommand(raw2, "t1",
    { command: "session.revoke", args: { keyId: created.keyId }, confirm: created.keyId });
  assert.equal(r.code, "NOT_FOUND");
  // নিজের চাবি তবু চলছে।
  assert.equal((await s.runCommand(created.rawKey, "t1", { command: "whoami" })).exitCode, 0);
});

test("দেহে ভাড়াটে, ভূমিকা, ডেভেলপার-পরিচয় বা হ্যাশ বসানো প্রত্যাখ্যান", async () => {
  const s = mk(); const { rawKey } = keyOf(s);
  for (const field of ["tenantId", "role", "developerId", "keyHash", "isAdmin", "scopesGranted"]) {
    assert.throws(() => s.createKey(dev, { name: "k", scopes: ALL, [field]: "x" }),
      (e) => e.code === "FORBIDDEN_FIELD", field);
    const r = await s.runCommand(rawKey, "t1",
      { command: "project.list", args: { [field]: "x" } });
    assert.equal(r.code, "FORBIDDEN_FIELD", field);
  }
});

test("মেয়াদোত্তীর্ণ, বাতিল, ভুল ও অনুপস্থিত চাবি: একই সাধারণ ত্রুটি", async () => {
  let now = 1_000_000;
  const s = mk({ now: () => now });
  const exp = s.createKey(dev, { name: "k", scopes: ALL,
    expiresAt: new Date(now + 1000).toISOString() });
  now += 2000;
  const rev = keyOf(s);
  s.revokeKey(dev, rev.keyId, { confirm: rev.keyId });
  for (const raw of [exp.rawKey, rev.rawKey, "main_cli_nope", null, "", 42]) {
    const r = await s.runCommand(raw, "t1", { command: "whoami" });
    assert.equal(r.code, "INVALID_KEY", String(raw));
    assert.equal(r.exitCode, 3);
  }
});

test("স্কোপ অনুমানের ধারাবাহিক চেষ্টা হার-সীমায় আটকায়", async () => {
  const s = mk();
  const { rawKey } = s.createKey(dev, { name: "k", scopes: ["identity.read"],
    rateLimit: { limit: 3, windowSec: 60 } });
  const codes = [];
  for (let i = 0; i < 5; i += 1)
    codes.push((await s.runCommand(rawKey, "t1", { command: "submission.create",
      args: { packageId: "x" } })).code);
  assert.deepEqual(codes.slice(0, 3), ["SCOPE_DENIED", "SCOPE_DENIED", "SCOPE_DENIED"]);
  assert.equal(codes[3], "RATE_LIMITED");
});

test("ডিভাইস-কোড অনুমান ও অন্য ভাড়াটের অনুমোদন বন্ধ", () => {
  const s = mk();
  const start = s.startDeviceAuth("t1", { scopes: ["identity.read"] });
  assert.throws(() => s.pollDevice("t2", start.deviceCode), (e) => e.code === "INVALID_KEY");
  assert.throws(() => s.pollDevice("t1", "main_dev_" + "y".repeat(40)),
    (e) => e.code === "INVALID_KEY");
  assert.throws(() => s.approveDevice(otherTenant, start.userCode),
    (e) => e.code === "NOT_FOUND");
  assert.throws(() => s.approveDevice(dev, "XXXX-XXXX"), (e) => e.code === "NOT_FOUND");
  assert.throws(() => s.startDeviceAuth("t1", { scopes: ["*"] }),
    (e) => e.code === "INVALID_SCOPE");
});

test("ডিভাইস পোলের হার-সীমা ও মেয়াদ", () => {
  let now = 1_000_000;
  const s = mk({ now: () => now, maxDevicePolls: 2, deviceTtlSec: 60 });
  const start = s.startDeviceAuth("t1", { scopes: ["identity.read"] });
  assert.throws(() => s.pollDevice("t1", start.deviceCode), (e) => e.code === "DEVICE_PENDING");
  assert.throws(() => s.pollDevice("t1", start.deviceCode), (e) => e.code === "DEVICE_PENDING");
  assert.throws(() => s.pollDevice("t1", start.deviceCode), (e) => e.code === "RATE_LIMITED");
  const start2 = s.startDeviceAuth("t1", { scopes: ["identity.read"] });
  now += 61_000;
  assert.throws(() => s.pollDevice("t1", start2.deviceCode), (e) => e.code === "DEVICE_EXPIRED");
  assert.throws(() => s.approveDevice(dev, start2.userCode), (e) => e.code === "DEVICE_EXPIRED");
});

test("পোর্ট অন্য ভাড়াটের তথ্য ফেরালে বাইরে যায় না", async () => {
  const s = mk({
    submissionPort: {
      create: async () => ({ submissionId: "subEvil", status: "submitted", tenantId: "t2" }),
      get: async () => ({ status: "approved", tenantId: "t2", developerId: "dev9" }),
      withdraw: async () => ({ status: "withdrawn", tenantId: "t2" }),
    },
    previewProvider: async () => ({ url: "https://preview.example/x", tenantId: "t2" }),
  });
  const { rawKey } = keyOf(s);
  const { projectId, packageId } = await seed(s, rawKey);
  const created = await s.runCommand(rawKey, "t1",
    { command: "submission.create", args: { packageId } });
  assert.equal(created.code, "PORT_RESPONSE_INVALID"); assert.equal(created.exitCode, 7);
  assert.equal(s.submissions.size, 0);
  const status = await s.runCommand(rawKey, "t1",
    { command: "submission.status", args: { submissionId: "subEvil" } });
  assert.equal(status.code, "NOT_FOUND");
  const withdrawn = await s.runCommand(rawKey, "t1",
    { command: "submission.withdraw", args: { submissionId: "subEvil" }, confirm: "subEvil" });
  assert.equal(withdrawn.code, "PORT_RESPONSE_INVALID");
  const preview = await s.runCommand(rawKey, "t1",
    { command: "project.preview", args: { projectId } });
  assert.equal(preview.code, "PORT_RESPONSE_INVALID");
  assert.ok(!JSON.stringify(preview).includes("preview.example"));
});

test("খাতা, অডিট ও ছাঁটাইয়ে গোপন তথ্য ঢোকে না", async () => {
  const s = mk(); const { rawKey } = keyOf(s);
  await seed(s, rawKey);
  const all = JSON.stringify({ usage: s.usageFor(dev), audit: s.auditTrail(admin),
    keys: s.listKeys(dev), stats: s.stats(admin) });
  assert.ok(!all.includes(rawKey));
  assert.ok(!all.includes("keyHash"));
  const redacted = redactForLog({ apiKey: rawKey, nested: { token: "t" },
    note: `key is ${rawKey}` }, [rawKey]);
  assert.ok(!JSON.stringify(redacted).includes(rawKey));
});

test("লেখা বন্ধ থাকলে নতুন লেখা নয়, বাতিল তবু চলে", async () => {
  const s = mk(); const created = keyOf(s);
  s.writesEnabled = false;
  assert.throws(() => s.createKey(dev, { name: "k2", scopes: ALL }),
    (e) => e.code === "MODULE_DISABLED");
  const r = await s.runCommand(created.rawKey, "t1",
    { command: "project.init", args: { name: "amar-theme", type: "theme" } });
  assert.equal(r.code, "MODULE_DISABLED"); assert.equal(r.exitCode, 7);
  const revoked = s.revokeKey(dev, created.keyId, { confirm: created.keyId });
  assert.equal(revoked.revoked, true);
});

test("পথে অন্য ভাড়াটের প্রসঙ্গ ও ভুল পদ্ধতি সৎ ত্রুটি দেয়", async () => {
  const s = mk(); const created = keyOf(s);
  const handle = createCliRoutes(s);
  const headers = { authorization: `Bearer ${created.rawKey}` };
  const cross = await handle({ method: "GET", path: "/api/developer/cli/whoami",
    actor: otherTenant, headers });
  assert.equal(cross.status, 401);
  assert.ok(!JSON.stringify(cross).includes(created.rawKey));
  const wrongMethod = await handle({ method: "DELETE", path: "/api/developer/cli/keys",
    actor: dev, headers });
  assert.equal(wrongMethod.status, 405);
  const noConfirm = await handle({ method: "POST",
    path: `/api/developer/cli/keys/${created.keyId}/revoke`, actor: dev, body: {} });
  assert.equal(noConfirm.status, 409);
  assert.equal(noConfirm.body.error.code, "CONFIRM_REQUIRED");
  const auditCross = await handle({ method: "GET", path: "/api/admin/developer/cli/audit",
    actor: { ...admin, tenantId: "t2" } });
  assert.equal(auditCross.body.total, 0);
});
