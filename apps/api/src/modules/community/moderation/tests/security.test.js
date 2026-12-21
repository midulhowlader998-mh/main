import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createModerationService } from "../service.js";
import { createModerationRoutes } from "../routes.js";
import { moderationDecisionScreen, moderationQueueScreen } from "../screen.js";

const T = "tenant-a";
const mod = { tenantId: T, actorId: "mod-1", isModerator: true, ageBand: "adult" };
const platformMod = { tenantId: T, actorId: "pmod-1", isPlatformModerator: true, ageBand: "adult" };
const ops = { tenantId: T, actorId: "ops-1", isOps: true, ageBand: "adult" };
const author = { tenantId: T, actorId: "author", ageBand: "adult" };
const reporter = { tenantId: T, actorId: "reporter-secret", ageBand: "adult" };
const code = async (p) => { try { await (typeof p === "function" ? p() : p); return null; } catch (e) { return e.code; } };

function setup(options = {}) {
  const contents = new Map(Object.entries(options.contents ?? {
    "pub-1": { authorId: "author", state: "visible", snapshotHash: "hash-1",
      contextLabel: "<script>alert(1)</script>" },
  }));
  const effects = [];
  const s = createModerationService({
    contentPort: { lookup: async ({ tenantId, contentId }) =>
      tenantId === T ? (contents.get(contentId) ?? null) : null },
    effectPort: { apply: async (e) => { effects.push(e); return true; } },
    limits: options.limits,
  });
  return { s, effects };
}
async function reported(s, over = {}) {
  return s.fileReport({ ...reporter, contentType: "publication", contentId: "pub-1",
    reason: "harassment", detail: "বারবার আক্রমণাত্মক মন্তব্য করা হয়েছে।", ...over });
}

test("অন্য tenant-এর কাছে মামলা, সারি ও ঘটনাপঞ্জি ফাঁস নয়", async () => {
  const { s } = setup();
  const r = await reported(s);
  const otherMod = { tenantId: "tenant-b", actorId: "mod-9", isModerator: true, ageBand: "adult" };
  assert.equal(s.listQueue(otherMod).total, 0);
  assert.equal(s.listAudit(otherMod).length, 0);
  assert.equal(await code(async () => s.getCase({ ...otherMod, caseId: r.caseId })), "NOT_FOUND");
  assert.equal(await code(s.claimCase({ ...otherMod, caseId: r.caseId })), "NOT_FOUND");
  assert.equal(await code(s.fileReport({ tenantId: "tenant-b", actorId: "x", ageBand: "adult",
    contentType: "publication", contentId: "pub-1", reason: "spam" })), "NOT_FOUND");
});

test("অভিযোগকারীর পরিচয় অভিযুক্ত ও মডারেটরের কাছে ফাঁস নয়; ops কারণসহ দেখেন", async () => {
  const { s } = setup();
  const r = await reported(s);
  await s.claimCase({ ...mod, caseId: r.caseId });
  await s.decideCase({ ...mod, caseId: r.caseId, outcome: "warn",
    clause: "harassment.targeted", reason: "হয়রানির ধারা ভাঙা হয়েছে।" });
  const accused = s.getCase({ ...author, caseId: r.caseId });
  assert.ok(!JSON.stringify(accused).includes("reporter-secret"));
  assert.ok(!JSON.stringify(accused).includes("আক্রমণাত্মক"));
  const modView = s.getCase({ ...mod, caseId: r.caseId });
  assert.ok(!JSON.stringify(modView).includes("reporter-secret"));
  assert.ok(modView.reports[0].reporterRef.startsWith("reporter-"));
  assert.ok(!JSON.stringify(s.listAudit(mod)).includes("reporter-secret"));
  const reportId = modView.reports[0].reportId;
  assert.equal(await code(s.revealReporter({ ...mod, reportId, reason: "জানতে চাই।" })), "FORBIDDEN");
  assert.equal(await code(s.revealReporter({ ...ops, reportId, reason: "" })), "REASON_REQUIRED");
  const revealed = await s.revealReporter({ ...ops, reportId, reason: "আইনি যাচাইয়ের জন্য প্রয়োজন।" });
  assert.equal(revealed.reporterId, "reporter-secret");
  assert.ok(s.listAudit(ops).some((a) => a.action === "reporter_revealed" && a.actorId === "ops-1"));
});

test("route-এ session জেতে, body-র ছদ্ম tenant ও ভূমিকা নয়", async () => {
  const { s } = setup();
  const handle = createModerationRoutes(s);
  const res = await handle({ method: "POST", path: "/api/reports",
    context: { tenantId: T, actorId: "reporter-secret", ageBand: "adult" },
    body: { tenantId: "tenant-b", actorId: "author", isModerator: true,
      contentType: "publication", contentId: "pub-1", reason: "spam" } });
  assert.equal(res.status, 201);
  const queueRes = await handle({ method: "GET", path: "/api/moderation/queue",
    context: { tenantId: T, actorId: "reporter-secret", ageBand: "adult" },
    body: { isModerator: true } });
  assert.equal(queueRes.body.error.code, "FORBIDDEN");
});

test("ভুয়া ক্ষেত্র পাঠালে বাতিল: লেখক, অগ্রাধিকার, অবস্থা, সংস্করণ", async () => {
  const { s } = setup();
  for (const field of ["authorId", "priorityScore", "status", "policyVersion", "reportCount", "reputation"]) {
    assert.equal(await code(s.fileReport({ ...reporter, contentType: "publication",
      contentId: "pub-1", reason: "spam", [field]: "x" })), "FORBIDDEN_FIELD", field);
  }
  assert.equal(s.listQueue(mod).total, 0);
});

test("ব্যক্তিগত যোগাযোগের তথ্য বিবরণ, কারণ ও আপিলে আটকায়", async () => {
  const { s } = setup();
  assert.equal(await code(reported(s, { detail: "যোগাযোগ করুন test@example.com ঠিকানায়" })), "PERSONAL_INFO");
  const r = await reported(s);
  await s.claimCase({ ...mod, caseId: r.caseId });
  assert.equal(await code(s.decideCase({ ...mod, caseId: r.caseId, outcome: "warn",
    clause: "harassment.targeted", reason: "ফোন 01712345678 নম্বরে জানানো হয়েছে" })), "PERSONAL_INFO");
  await s.decideCase({ ...mod, caseId: r.caseId, outcome: "warn",
    clause: "harassment.targeted", reason: "হয়রানির ধারা ভাঙা হয়েছে।" });
  assert.equal(await code(s.appealCase({ ...author, caseId: r.caseId,
    grounds: "আমার ইমেইল a@b.com এ লিখুন" })), "PERSONAL_INFO");
});

test("অতিথি, অপ্রাপ্তবয়স্ক মডারেটর ও সাধারণ সদস্যের মডারেশন নয়", async () => {
  const { s } = setup();
  assert.equal(await code(s.fileReport({ tenantId: T, actorId: null, ageBand: "unknown",
    contentType: "publication", contentId: "pub-1", reason: "spam" })), "AUTH_REQUIRED");
  const r = await reported(s);
  const minorMod = { tenantId: T, actorId: "mod-minor", isModerator: true, ageBand: "minor" };
  assert.equal(await code(async () => s.listQueue(minorMod)), "AGE_RESTRICTED");
  assert.equal(await code(s.claimCase({ ...minorMod, caseId: r.caseId })), "AGE_RESTRICTED");
  assert.equal(await code(async () => s.listQueue(reporter)), "FORBIDDEN");
  assert.equal(await code(async () => s.getCase({ tenantId: T, actorId: "outsider", ageBand: "adult",
    caseId: r.caseId })), "NOT_FOUND");
});

test("নিজের বিষয়বস্তুতে নিজে অভিযোগ নয়", async () => {
  const { s } = setup();
  assert.equal(await code(s.fileReport({ ...author, contentType: "profile",
    contentId: "pub-1", reason: "spam" })), "SELF_ACTION");
});

test("প্রমাণে শুধু hash, তাও প্ল্যাটফর্ম মডারেটর ও ops-এর; লেখার অনুলিপি নেই", async () => {
  const { s } = setup();
  const r = await reported(s);
  assert.equal(s.getCase({ ...mod, caseId: r.caseId }).evidence.snapshotHash, null);
  assert.equal(s.getCase({ ...platformMod, caseId: r.caseId }).evidence.snapshotHash, "hash-1");
  assert.equal(s.getCase({ ...ops, caseId: r.caseId }).evidence.snapshotHash, "hash-1");
  assert.ok(!("body" in s.getCase({ ...platformMod, caseId: r.caseId })));
});

test("অভিযোগের ঊর্ধ্বসীমা সৎভাবে বাতিল করে", async () => {
  const contents = { "pub-1": { authorId: "author", state: "visible" },
    "pub-2": { authorId: "author", state: "visible" } };
  const { s } = setup({ contents, limits: { reportsPerActor: 1 } });
  await reported(s);
  assert.equal(await code(s.fileReport({ ...reporter, contentType: "publication",
    contentId: "pub-2", reason: "spam" })), "RATE_LIMITED");
});

test("kill-switch-এ স্বয়ংক্রিয় চিহ্ন বন্ধ, নিরাপত্তা প্রবাহ খোলা", async () => {
  const { s } = setup();
  s.setEnabled(false);
  const system = { tenantId: T, actorId: "system-1", isSystem: true, ageBand: "unknown" };
  assert.equal(await code(s.submitAutomatedFlag({ ...system, contentType: "forum",
    contentId: "pub-1", reason: "spam" })), "MODULE_DISABLED");
  const child = await s.submitAutomatedFlag({ ...system, contentType: "chat",
    contentId: "pub-1", reason: "child_safety" });
  assert.equal(child.provisionalHidden, true);
  const r = await s.fileReport({ tenantId: T, actorId: "member-2", ageBand: "adult",
    contentType: "chat", contentId: "pub-1", reason: "spam" });
  assert.equal(r.caseId, child.caseId);
});

test("ক্ষতিকর কোড পর্দায় escaped, সারিতে অভিযোগকারীর পরিচয় নেই", async () => {
  const { s } = setup();
  const r = await reported(s, { detail: "<img src=x onerror=alert(1)>" });
  const queueScreen = moderationQueueScreen(s.listQueue(mod), "bn");
  assert.ok(!queueScreen.cards[0].title.includes("<script>"));
  assert.ok(queueScreen.cards[0].title.includes("&lt;script&gt;"));
  const decisionScreen = moderationDecisionScreen(s.getCase({ ...mod, caseId: r.caseId }), "bn");
  assert.ok(!decisionScreen.reports[0].detailHtml.includes("<img"));
  assert.ok(!JSON.stringify(queueScreen).includes("reporter-secret"));
});

test("ops সরানোতে নিরপেক্ষতা বাঁধা, সাধারণ মডারেটর সরাতে পারেন না", async () => {
  const { s } = setup();
  const r = await reported(s);
  await s.claimCase({ ...mod, caseId: r.caseId });
  assert.equal(await code(s.reassignCase({ ...mod, caseId: r.caseId,
    toModeratorId: "mod-2", reason: "সরাতে চাই।" })), "FORBIDDEN");
  assert.equal(await code(s.reassignCase({ ...ops, caseId: r.caseId,
    toModeratorId: "author", reason: "সরাতে চাই।" })), "CONFLICT_OF_INTEREST");
  const moved = await s.reassignCase({ ...ops, caseId: r.caseId,
    toModeratorId: "mod-2", reason: "প্রথম মডারেটর অনুপলব্ধ।" });
  assert.equal(moved.claimedBy, "mod-2");
});

test("idempotent জমায় একটাই অভিযোগ", async () => {
  const { s } = setup();
  const a = await reported(s, { idempotencyKey: "key-1" });
  const b = await reported(s, { idempotencyKey: "key-1" });
  assert.equal(b.reportId, a.reportId); assert.equal(b.duplicate, true);
  assert.equal(s.listQueue(mod).cases[0].reportCount, 1);
});

test("migration-এ tenant, FORCE RLS, মোছার ফলাফল ও ভুয়া কলাম নেই", () => {
  const sql = readFileSync(new URL("../migrations/0001_moderation.sql", import.meta.url), "utf8");
  for (const table of ["moderation_cases", "moderation_reports", "moderation_actions",
    "moderation_appeals", "moderation_events", "moderation_idempotency"]) {
    assert.ok(sql.includes(`CREATE TABLE ${table}`), table);
    assert.ok(sql.includes(`ALTER TABLE ${table} FORCE ROW LEVEL SECURITY`), table);
    assert.ok(sql.includes(`CREATE POLICY tenant_isolation ON ${table}`), table);
  }
  assert.ok(!/'delete'|'remove'|'erase'/.test(sql));
  assert.ok(!/view_count|like_count|reputation_points|activity_score/.test(sql));
  assert.ok(sql.includes("snapshot_hash"));
  assert.ok(!/content_body|body_copy/.test(sql));
});
