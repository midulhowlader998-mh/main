import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { CliService, COMMANDS, CLI_SCOPES, CLI_ROUTES, parseArgv, keyFromEnv,
  renderOutput, validateManifest, cliScreen, createCliRoutes,
  errorMessages, EXIT_CODES } from "../index.js";

const dev = { tenantId: "t1", actorId: "dev1", role: "developer" };
const dev2 = { tenantId: "t1", actorId: "dev2", role: "developer" };
const reviewer = { tenantId: "t1", actorId: "rev1", role: "reviewer" };
const admin = { tenantId: "t1", actorId: "root1", role: "super_admin" };
const ALL = [...CLI_SCOPES];
const mk = (opts = {}) => new CliService(opts);
const keyOf = (s, over = {}) => s.createKey(dev, { name: "আমার যন্ত্র", scopes: ALL, ...over });
const sha = (x) => createHash("sha256").update(x).digest("hex");
const files = [
  { path: "manifest.json", size: 120, sha256: sha("m") },
  { path: "বাংলা/থিম.css", size: 200, sha256: sha("c") },
  { path: "node_modules/x/index.js", size: 10, sha256: sha("n") },
  { path: ".git/config", size: 10, sha256: sha("g") },
];
async function projectAndPackage(s, rawKey) {
  const init = await s.runCommand(rawKey, "t1", { command: "project.init",
    args: { name: "amar-theme", type: "theme", titleBn: "আমার থিম", titleEn: "My Theme" } });
  assert.equal(init.exitCode, 0, JSON.stringify(init));
  const built = await s.runCommand(rawKey, "t1", { command: "package.build",
    args: { projectId: init.data.projectId, files } });
  assert.equal(built.exitCode, 0, JSON.stringify(built));
  return { project: init.data, pkg: built.data };
}

test("রেজিস্ট্রি: ১৮ আদেশ, ১০ স্কোপ, ৩ ধ্বংসাত্মক, সাহায্য দুই ভাষায়", async () => {
  assert.equal(COMMANDS.length, 18);
  assert.equal(CLI_SCOPES.length, 10);
  assert.equal(COMMANDS.filter((c) => c.destructive).length, 3);
  assert.equal(new Set(COMMANDS.map((c) => c.name)).size, 18);
  const s = mk();
  const bn = await s.runCommand(null, "t1", { command: "help" });
  const en = await s.runCommand(null, "t1", { command: "help", locale: "en" });
  assert.equal(bn.data.total, 18); assert.equal(en.data.total, 18);
  assert.ok(bn.data.commands[2].summaryBn && bn.data.commands[2].summaryEn);
  const one = await s.runCommand(null, "t1", { command: "help", args: { command: "whoami" } });
  assert.equal(one.data.total, 1);
  const bad = await s.runCommand(null, "t1", { command: "help", args: { command: "nope" } });
  assert.equal(bad.exitCode, 2); assert.equal(bad.code, "UNKNOWN_COMMAND");
  const unknown = await s.runCommand(null, "t1", { command: "fly.to.moon" });
  assert.equal(unknown.exitCode, 2);
  assert.ok(unknown.messages.bn && unknown.messages.en);
});

test("চাবি: কাঁচা শুধু একবার, সংরক্ষণে হ্যাশ, তালিকায় কাঁচা/হ্যাশ নেই", () => {
  const s = mk(); const created = keyOf(s);
  assert.ok(created.rawKey.startsWith("main_cli_"));
  assert.ok(!JSON.stringify([...s.keys.values()]).includes(created.rawKey));
  const listed = s.listKeys(dev);
  assert.equal(listed.total, 1);
  assert.ok(!JSON.stringify(listed).includes(created.rawKey));
  assert.ok(!("keyHash" in listed.keys[0]));
  const dup = keyOf(s, { idempotencyKey: "k1" });
  const dup2 = keyOf(s, { idempotencyKey: "k1" });
  assert.equal(dup.keyId, dup2.keyId); assert.equal(dup2.rawKey, null);
});

test("স্কোপ: ওয়াইল্ডকার্ড/অজানা/দ্বৈত প্রত্যাখ্যান, হুবহু মিল ছাড়া নয়", async () => {
  const s = mk();
  for (const scopes of [["*"], ["project.*"], ["admin.all"], [], ["project.read", "project.read"], "project.read"])
    assert.throws(() => s.createKey(dev, { name: "k", scopes }),
      (e) => e.code === "INVALID_SCOPE", JSON.stringify(scopes));
  const { rawKey } = s.createKey(dev, { name: "k", scopes: ["identity.read"] });
  const denied = await s.runCommand(rawKey, "t1", { command: "project.list" });
  assert.equal(denied.exitCode, 3); assert.equal(denied.code, "SCOPE_DENIED");
  const ok = await s.runCommand(rawKey, "t1", { command: "whoami" });
  assert.equal(ok.exitCode, 0); assert.equal(ok.data.developerId, "dev1");
});

test("ডিভাইস প্রবাহ: অনুমোদন ছাড়া চাবি নয়, একবারই বিনিময়", async () => {
  const s = mk();
  const start = s.startDeviceAuth("t1", { scopes: ["identity.read", "project.read"], deviceName: "ল্যাপটপ" });
  assert.ok(start.deviceCode.startsWith("main_dev_"));
  assert.ok(!JSON.stringify([...s.devices.values()]).includes(start.deviceCode));
  assert.ok(!JSON.stringify([...s.devices.values()]).includes(start.userCode));
  assert.throws(() => s.pollDevice("t1", start.deviceCode), (e) => e.code === "DEVICE_PENDING");
  assert.throws(() => s.approveDevice(reviewer, start.userCode), (e) => e.code === "FORBIDDEN");
  s.approveDevice(dev, start.userCode.toLowerCase());
  const got = s.pollDevice("t1", start.deviceCode);
  assert.ok(got.rawKey.startsWith("main_cli_"));
  assert.throws(() => s.pollDevice("t1", start.deviceCode), (e) => e.code === "INVALID_KEY");
  const who = await s.runCommand(got.rawKey, "t1", { command: "whoami" });
  assert.equal(who.exitCode, 0);
  const start2 = s.startDeviceAuth("t1", { scopes: ["identity.read"] });
  s.denyDevice(dev, start2.userCode);
  assert.throws(() => s.pollDevice("t1", start2.deviceCode), (e) => e.code === "DEVICE_DENIED");
});

test("মূল প্রবাহ: প্রকল্প, যাচাই, প্যাকেজ, জমা, অবস্থা, প্রত্যাহার আসল পোর্টে", async () => {
  let creates = 0;
  const port = {
    create: async (x) => { creates += 1; return { submissionId: "sub1", status: "submitted", tenantId: x.tenantId }; },
    get: async () => ({ status: "in_review", tenantId: "t1", developerId: "dev1" }),
    withdraw: async () => ({ status: "withdrawn", tenantId: "t1" }),
  };
  const s = mk({ submissionPort: port,
    previewProvider: async () => ({ url: "https://preview.example/p1", tenantId: "t1" }) });
  const { rawKey } = keyOf(s);
  const { project, pkg } = await projectAndPackage(s, rawKey);
  assert.equal(pkg.fileCount, 2);
  assert.deepEqual(pkg.excluded.sort(), [".git/config", "node_modules/x/index.js"]);
  const again = await s.runCommand(rawKey, "t1", { command: "package.build",
    args: { projectId: project.projectId, files } });
  assert.equal(again.data.duplicate, true);
  const preview = await s.runCommand(rawKey, "t1",
    { command: "project.preview", args: { projectId: project.projectId } });
  assert.equal(preview.exitCode, 0);
  const sub = await s.runCommand(rawKey, "t1", { command: "submission.create",
    args: { packageId: pkg.packageId, idempotencyKey: "s1" } });
  assert.equal(sub.exitCode, 0, JSON.stringify(sub));
  const dup = await s.runCommand(rawKey, "t1", { command: "submission.create",
    args: { packageId: pkg.packageId, idempotencyKey: "s1" } });
  assert.equal(dup.data.duplicate, true); assert.equal(creates, 1);
  const dupeVersion = await s.runCommand(rawKey, "t1", { command: "submission.create",
    args: { packageId: pkg.packageId, idempotencyKey: "s2" } });
  assert.equal(dupeVersion.code, "SUBMISSION_EXISTS"); assert.equal(dupeVersion.exitCode, 5);
  const status = await s.runCommand(rawKey, "t1",
    { command: "submission.status", args: { submissionId: "sub1" } });
  assert.equal(status.data.status, "in_review");
  const noConfirm = await s.runCommand(rawKey, "t1",
    { command: "submission.withdraw", args: { submissionId: "sub1" } });
  assert.equal(noConfirm.code, "CONFIRM_REQUIRED"); assert.equal(noConfirm.exitCode, 5);
  const dry = await s.runCommand(rawKey, "t1",
    { command: "submission.withdraw", args: { submissionId: "sub1" }, dryRun: true });
  assert.equal(dry.exitCode, 0); assert.equal(dry.data.dryRun, true);
  const still = await s.runCommand(rawKey, "t1",
    { command: "submission.status", args: { submissionId: "sub1" } });
  assert.equal(still.data.status, "in_review");
  const done = await s.runCommand(rawKey, "t1",
    { command: "submission.withdraw", args: { submissionId: "sub1" }, confirm: "sub1" });
  assert.equal(done.data.status, "withdrawn");
});

test("অসংযুক্ত পোর্টে সৎ ৫০৩ ও প্রস্থান-সংকেত ৭, ভুয়া সাফল্য নয়", async () => {
  const s = mk(); const { rawKey } = keyOf(s);
  const { project, pkg } = await projectAndPackage(s, rawKey);
  for (const input of [
    { command: "project.preview", args: { projectId: project.projectId } },
    { command: "submission.create", args: { packageId: pkg.packageId } },
    { command: "submission.status", args: { submissionId: "subX" } },
    { command: "submission.withdraw", args: { submissionId: "subX" }, confirm: "subX" },
  ]) {
    const r = await s.runCommand(rawKey, "t1", input);
    assert.equal(r.ok, false, input.command);
    assert.equal(r.code, "PORT_UNBOUND", input.command);
    assert.equal(r.exitCode, 7, input.command);
    assert.ok(r.messages.bn && r.messages.en);
  }
  assert.equal(s.submissions.size, 0);
  const dry = await s.runCommand(rawKey, "t1",
    { command: "submission.create", args: { packageId: pkg.packageId }, dryRun: true });
  assert.equal(dry.exitCode, 0); assert.equal(s.submissions.size, 0);
});

test("ঘোষণাপত্র যাচাই: ভুল হলে তালিকাসহ প্রস্থান ২", async () => {
  const s = mk(); const { rawKey } = keyOf(s);
  const bad = await s.runCommand(rawKey, "t1", { command: "project.validate",
    args: { manifest: { name: "Bad Name", version: "x", type: "site" } } });
  assert.equal(bad.exitCode, 2); assert.equal(bad.code, "INVALID_MANIFEST");
  assert.ok(bad.data.checks.some((c) => !c.ok));
  assert.ok(bad.data.checks.every((c) => c.message.bn && c.message.en));
  const good = validateManifest({ name: "amar-theme", version: "1.2.3",
    type: "theme", titleBn: "থিম", titleEn: "Theme" });
  assert.equal(good.ok, true);
});

test("প্যাকেজ: গোপন ফাইল, পথ-কারসাজি ও বড় আকার প্রত্যাখ্যান", async () => {
  const s = mk(); const { rawKey } = keyOf(s);
  const init = await s.runCommand(rawKey, "t1", { command: "project.init",
    args: { name: "amar-plugin", type: "plugin" } });
  const pid = init.data.projectId;
  const build = (fs) => s.runCommand(rawKey, "t1",
    { command: "package.build", args: { projectId: pid, files: fs } });
  for (const [fs, code] of [
    [[{ path: ".env", size: 1, sha256: sha("a") }], "SECRET_FILE_IN_PACKAGE"],
    [[{ path: "keys/id_rsa", size: 1, sha256: sha("a") }], "SECRET_FILE_IN_PACKAGE"],
    [[{ path: "cert.pem", size: 1, sha256: sha("a") }], "SECRET_FILE_IN_PACKAGE"],
    [[{ path: "../evil.js", size: 1, sha256: sha("a") }], "INVALID_PACKAGE"],
    [[{ path: "/abs.js", size: 1, sha256: sha("a") }], "INVALID_PACKAGE"],
    [[{ path: "a\\b.js", size: 1, sha256: sha("a") }], "INVALID_PACKAGE"],
    [[{ path: "a.js", size: 1, sha256: "zz" }], "INVALID_PACKAGE"],
    [[{ path: "a.js", size: 1, sha256: sha("a") },
      { path: "a.js", size: 1, sha256: sha("a") }], "INVALID_PACKAGE"],
    [[], "INVALID_PACKAGE"],
  ]) {
    const r = await build(fs);
    assert.equal(r.code, code, JSON.stringify(fs));
    assert.equal(r.exitCode, 2);
  }
  assert.equal(s.packages.size, 0);
});

test("প্রোফাইল: গোপন তথ্য নয়, পরিবেশ-চলকের নাম মাত্র, মুছতে নিশ্চিতকরণ", async () => {
  const s = mk(); const { rawKey } = keyOf(s);
  const set = await s.runCommand(rawKey, "t1", { command: "profile.set",
    args: { name: "prod", baseUrl: "https://api.example.com", locale: "bn",
      format: "json", apiKeyEnv: "MY_CLI_KEY", tenantSlug: "amar-tenant" } });
  assert.equal(set.exitCode, 0, JSON.stringify(set));
  for (const args of [
    { name: "x1", apiKey: "main_cli_secret" },
    { name: "x2", token: "abc" },
    { name: "x3", baseUrl: "http://api.example.com" },
    { name: "x4", baseUrl: "https://user:pass@api.example.com" },
  ]) {
    const r = await s.runCommand(rawKey, "t1", { command: "profile.set", args });
    assert.equal(r.ok, false, JSON.stringify(args));
    assert.equal(r.exitCode, 2);
  }
  const shown = await s.runCommand(rawKey, "t1",
    { command: "profile.show", args: { name: "prod" } });
  assert.equal(shown.data.profile.apiKeyEnv, "MY_CLI_KEY");
  assert.ok(!JSON.stringify(shown).includes(rawKey));
  const noConfirm = await s.runCommand(rawKey, "t1",
    { command: "profile.delete", args: { name: "prod" } });
  assert.equal(noConfirm.code, "CONFIRM_REQUIRED");
  const dry = await s.runCommand(rawKey, "t1",
    { command: "profile.delete", args: { name: "prod" }, dryRun: true });
  assert.equal(dry.exitCode, 0);
  const gone = await s.runCommand(rawKey, "t1",
    { command: "profile.delete", args: { name: "prod" }, confirm: "prod" });
  assert.equal(gone.data.deleted, true);
});

test("আদেশ-লাইন বিশ্লেষণ: পতাকা, দুই-শব্দ আকার, গোপন পতাকা প্রত্যাখ্যান", () => {
  const p = parseArgv(["submission", "create", "--set", "packageId=p1",
    "--dry-run", "--locale", "en", "--json"]);
  assert.equal(p.command, "submission.create");
  assert.equal(p.args.packageId, "p1"); assert.equal(p.dryRun, true);
  assert.equal(p.locale, "en"); assert.equal(p.format, "json");
  const q = parseArgv(["profile.set", "--set=name=prod", "--confirm", "prod"]);
  assert.equal(q.confirm, "prod"); assert.equal(q.args.name, "prod");
  for (const argv of [["whoami", "--api-key", "x"], ["whoami", "--token=x"],
    ["whoami", "--set", "apiKey=x"], ["whoami", "--bogus"], ["whoami", "--locale", "fr"]])
    assert.throws(() => parseArgv(argv), (e) => e.exitCode === 2, JSON.stringify(argv));
  assert.equal(keyFromEnv({ MAIN_CLI_API_KEY: "k" }), "k");
  assert.equal(keyFromEnv({}), null);
  assert.throws(() => keyFromEnv({}, "bad-name"), (e) => e.code === "VALIDATION");
});

test("আউটপুট আকার: text/json/table দুই ভাষায়, গোপন তথ্য ছাঁটা", async () => {
  const s = mk(); const { rawKey } = keyOf(s);
  const r = await s.runCommand(rawKey, "t1", { command: "project.list", locale: "en" });
  assert.ok(renderOutput(r, { locale: "en", format: "text" }).includes("Done"));
  assert.ok(renderOutput(r, { locale: "bn", format: "text" }).includes("সম্পন্ন"));
  const json = renderOutput(r, { format: "json" });
  assert.equal(JSON.parse(json).exitCode, 0);
  assert.ok(!json.includes(rawKey));
  const help = await s.runCommand(null, "t1", { command: "help" });
  assert.ok(renderOutput(help, { format: "table" }).includes("whoami"));
  const err = await s.runCommand("main_cli_wrong", "t1", { command: "whoami" });
  const errText = renderOutput(err, { locale: "bn", format: "text" });
  assert.ok(errText.includes("INVALID_KEY"));
  assert.ok(!errText.includes("main_cli_wrong"));
});

test("হার-সীমা: পেরোলে প্রস্থান ৬, জানালা সরলে আবার চলে", async () => {
  let now = 1_000_000;
  const s = mk({ now: () => now });
  const { rawKey } = s.createKey(dev, { name: "k", scopes: ["identity.read"],
    rateLimit: { limit: 2, windowSec: 60 } });
  assert.equal((await s.runCommand(rawKey, "t1", { command: "whoami" })).exitCode, 0);
  assert.equal((await s.runCommand(rawKey, "t1", { command: "whoami" })).exitCode, 0);
  const limited = await s.runCommand(rawKey, "t1", { command: "whoami" });
  assert.equal(limited.code, "RATE_LIMITED"); assert.equal(limited.exitCode, 6);
  now += 61_000;
  assert.equal((await s.runCommand(rawKey, "t1", { command: "whoami" })).exitCode, 0);
});

test("ভূমিকা: পর্যালোচক লিখতে পারেন না, সুপার-অ্যাডমিন অন্যের নামে চাবি নয়", () => {
  const s = mk(); keyOf(s);
  assert.throws(() => s.createKey(reviewer, { name: "k", scopes: ALL }),
    (e) => e.code === "FORBIDDEN");
  assert.throws(() => s.createKey(admin, { name: "k", scopes: ALL }),
    (e) => e.code === "FORBIDDEN");
  assert.throws(() => s.listKeys(reviewer), (e) => e.code === "FORBIDDEN");
  assert.equal(s.auditTrail(reviewer).total > 0, true);
  assert.throws(() => s.auditTrail(dev), (e) => e.code === "FORBIDDEN");
  const stats = s.stats(admin);
  assert.equal(stats.customers, 0); assert.equal(stats.revenue, 0); assert.equal(stats.pilot, 0);
  assert.equal(stats.submissionPortBound, false);
  assert.throws(() => s.stats(reviewer), (e) => e.code === "FORBIDDEN");
});

test("পর্দা: সৎ খালি, একটিমাত্র ভাষা-বদল, ভূমিকা অনুযায়ী বোতাম", () => {
  const empty = cliScreen({}, "bn");
  assert.equal(empty.layout, "mobile-first");
  assert.equal(empty.languageToggle.count, 1);
  assert.ok(empty.keys.emptyLabel && empty.projects.emptyLabel
    && empty.packages.emptyLabel && empty.profiles.emptyLabel);
  assert.equal(empty.commands.total, 18);
  assert.ok(empty.portNotice);
  const en = cliScreen({ role: "reviewer" }, "en");
  assert.equal(en.canCreateKey, false); assert.equal(en.canAudit, true);
  assert.equal(en.canSubmit, false);
  const xss = cliScreen({ keys: [{ keyId: "k1", name: "<script>", prefix: "p",
    scopes: [], revoked: false }] }, "bn");
  assert.ok(!xss.keys.cards[0].name.includes("<script>"));
});

test("পথ-কারখানা: ২২ পথ, মূল প্রবাহ ও ত্রুটি-আকার", async () => {
  assert.equal(CLI_ROUTES.length, 22);
  assert.equal(new Set(CLI_ROUTES).size, 22);
  const s = mk(); const handle = createCliRoutes(s);
  const cmds = await handle({ method: "GET", path: "/api/developer/cli/commands", actor: dev });
  assert.equal(cmds.status, 200); assert.equal(cmds.body.total, 18);
  const created = await handle({ method: "POST", path: "/api/developer/cli/keys",
    actor: dev, body: { name: "k", scopes: ALL } });
  assert.equal(created.status, 201);
  const headers = { authorization: `Bearer ${created.body.rawKey}` };
  const who = await handle({ method: "GET", path: "/api/developer/cli/whoami",
    actor: dev, headers });
  assert.equal(who.body.developerId, "dev1");
  const run = await handle({ method: "POST", path: "/api/developer/cli/run",
    actor: dev, headers, body: { command: "project.list" } });
  assert.equal(run.status, 200); assert.equal(run.body.exitCode, 0);
  const unbound = await handle({ method: "POST", path: "/api/developer/cli/submissions",
    actor: dev, headers, body: { packageId: "nope" } });
  assert.equal(unbound.status, 404);
  const screen = await handle({ method: "GET", path: "/api/developer/cli/screen", actor: dev });
  assert.equal(screen.body.screen.languageToggle.count, 1);
  const missing = await handle({ method: "GET", path: "/api/developer/cli/nope", actor: dev });
  assert.equal(missing.status, 405);
  assert.ok(missing.body.error.messages.bn && missing.body.error.messages.en);
  const outside = await handle({ method: "GET", path: "/api/other", actor: dev });
  assert.equal(outside.status, 404);
});

test("ব্যবহার-খাতা: সফল ও ব্যর্থ আদেশ দুটোই গোনা, গোপন তথ্য নেই", async () => {
  const s = mk(); const { rawKey } = keyOf(s);
  await s.runCommand(rawKey, "t1", { command: "whoami" });
  await s.runCommand(rawKey, "t1", { command: "submission.status",
    args: { submissionId: "subX" } });
  const usage = s.usageFor(dev);
  assert.equal(usage.total, 2);
  assert.ok(!JSON.stringify(usage).includes(rawKey));
  assert.ok(usage.runs.some((r) => r.exitCode === 7));
});

test("মাইগ্রেশন পাঠে যাচাই: কাঁচা চাবির কলাম নেই, RLS জোরপূর্বক", () => {
  const sql = readFileSync(new URL("../migrations/0001_cli.sql", import.meta.url), "utf8");
  const down = readFileSync(new URL("../migrations/0001_cli.down.sql", import.meta.url), "utf8");
  assert.ok(!/raw_key|device_code text|user_code text|api_key text/.test(sql));
  assert.equal((sql.match(/FORCE ROW LEVEL SECURITY/g) ?? []).length, 8);
  assert.equal((sql.match(/CREATE TABLE/g) ?? []).length, 8);
  assert.equal((down.match(/DROP TABLE IF EXISTS/g) ?? []).length, 8);
  assert.ok(sql.includes("NOT applied to any live database"));
});

test("সব ত্রুটি-কোডের বাংলা-ইংরেজি বার্তা ও প্রস্থান-সংকেত আছে", () => {
  for (const code of Object.keys(EXIT_CODES)) {
    const m = errorMessages(code);
    assert.ok(m.bn && m.en, code);
    assert.ok(EXIT_CODES[code] >= 1 && EXIT_CODES[code] <= 7, code);
  }
});
