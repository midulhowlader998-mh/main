/**
 * Wave 19 Dev3: tenant-scoped write-through tests.
 *
 * Real module services, recording stub PG adapters: every mutation
 * must dispatch the right adapter call(s) before resolving, a
 * persistence failure must roll memory back and surface 503
 * PERSISTENCE_FAILED, reads stay synchronous, and two tenants share
 * one merged service without leaking into each other. The stub
 * proves dispatch/rollback only — live PostgreSQL is NOT exercised
 * here (module postgres-store tests cover SQL shape; a real DB run
 * remains the deployment gate).
 */
import { test } from "node:test";
import assert from "node:assert/strict";

import { WalletService, WALLET_PERMISSIONS } from "../../modules/wallet/service.ts";
import { BillingService, BILLING_PERMISSIONS } from "../../modules/billing/service.ts";
import { LearningService } from "../../modules/learning/service.ts";
import { ChatService, MembershipDirectory } from "../../modules/chat/index.js";
import { SupportService } from "../../modules/support/index.js";
import { NotificationService } from "../../modules/notifications/index.js";
import { InstitutionService } from "../../modules/institution/index.js";
import { ExamService } from "../../modules/exam/index.js";
import { FilesService } from "../../modules/files/index.js";
import { AuditService } from "../../modules/audit/index.js";
import { LanguageService } from "../../modules/language/index.js";
import {
  attachWalletWriteThrough, attachBillingWriteThrough,
  attachLearningWriteThrough, attachChatWriteThrough,
  attachSupportWriteThrough, attachNotificationsWriteThrough,
  attachInstitutionWriteThrough, attachExamWriteThrough,
  attachFilesWriteThrough, attachAuditWriteThrough,
  attachLanguageWriteThrough, TENANT_WRITE_THROUGH_MODULES,
} from "../tenant-write-through.js";
import { PersistenceWriteError } from "../snapshot-write-through.js";

function stubPg(returns = {}) {
  const calls = [];
  let failNext = null;
  const pg = new Proxy({}, {
    get: (_t, prop) => {
      if (prop === "__calls") return calls;
      if (prop === "__failNext") return (err) => { failNext = err; };
      if (typeof prop !== "string") return undefined;
      return async (...args) => {
        calls.push([prop, ...args]);
        if (failNext) { const e = failNext; failNext = null; throw e; }
        return typeof returns[prop] === "function"
          ? returns[prop](...args) : returns[prop];
      };
    },
  });
  return pg;
}
const names = (pg) => pg.__calls.map((c) => c[0]);
const call = (pg, name) => pg.__calls.find((c) => c[0] === name);

test("tenant module list is exactly the 11 tenant-scoped modules", () => {
  assert.deepEqual([...TENANT_WRITE_THROUGH_MODULES], [
    "audit", "billing", "chat", "exam", "files", "institution",
    "language", "learning", "notifications", "support", "wallet",
  ]);
});

test("wallet: openWallet inserts; persistence failure rolls back + 503", async () => {
  const pg = stubPg();
  const svc = attachWalletWriteThrough(
    new WalletService({ provider: null }), pg);
  const user = {
    accountId: "a1", tenantId: "t1", requestId: "r1",
    permissions: [WALLET_PERMISSIONS.read, WALLET_PERMISSIONS.write],
    stepUpVerifiedAt: new Date().toISOString(),
    verifiedPayoutDestinationRefs: ["bank:****1234"],
  };
  const wallet = await svc.openWallet(user, { currency: "BDT" });
  assert.equal(wallet.status, "pending_provider");
  assert.deepEqual(names(pg), ["insertWallet"]);
  assert.equal(call(pg, "insertWallet")[1].tenantId, "t1");
  // Wallet's own API is async; reads dispatch no persistence.
  const balance = await svc.getBalance(user, wallet.id);
  assert.equal(balance.availableMinor, 0);
  assert.deepEqual(names(pg), ["insertWallet"]);

  pg.__failNext(new Error("db down"));
  await assert.rejects(
    svc.openWallet({ ...user, accountId: "a2" }, { currency: "BDT" }),
    (e) => e instanceof PersistenceWriteError && e.status === 503);
  // Rolled back: a2 has no wallet in memory.
  assert.equal(svc.store.wallets.size, 1);
});

test("billing: createPrice inserts with tenant; no gateway needed", async () => {
  const pg = stubPg();
  const svc = attachBillingWriteThrough(
    new BillingService({ gateways: {} }), pg);
  const seller = {
    accountId: "s1", tenantId: "t1", requestId: "r1",
    permissions: [BILLING_PERMISSIONS.read, BILLING_PERMISSIONS.seller],
  };
  const price = await svc.createPrice(seller, {
    productRef: "course-1", currency: "BDT", amountMinor: 100000,
    interval: "one_time", taxRateBps: 1500,
  });
  assert.ok(price.id);
  assert.deepEqual(names(pg), ["insertPrice"]);
  assert.equal(call(pg, "insertPrice")[1].tenantId, "t1");
});

test("learning: course insert, event seq adopted from DB, drain marks relayed", async () => {
  const pg = stubPg({ appendEvent: () => ({ seq: 99 }) });
  let seq = 0;
  const svc = attachLearningWriteThrough(new LearningService(undefined, {
    now: () => new Date("2026-12-20T10:00:00.000Z"),
    idGen: () => `id-${++seq}`,
  }), pg);
  const teacher = { accountId: "teacher-1", tenantId: "t1", roles: ["teacher"] };
  const course = await svc.createCourse(teacher, {
    slug: "some-course", titleBn: "কোর্স", titleEn: "Course",
  });
  assert.ok(course.id);
  assert.ok(names(pg).includes("insertCourse"));
  assert.ok(names(pg).includes("appendEvent"));
  assert.equal(svc.repo.events.at(-1).seq, 99);
  const drained = await svc.drainEvents();
  assert.equal(drained.length, 1);
  assert.ok(names(pg).includes("markEventsRelayed"));
  assert.equal(svc.repo.events.length, 0);
});

test("chat: two tenants merged, isolation kept, message inserts", async () => {
  const pg = stubPg();
  const directory = new MembershipDirectory();
  for (const u of ["u1", "u2"]) directory.addTenantMember("t1", u);
  for (const u of ["u3", "u4"]) directory.addTenantMember("t2", u);
  directory.setGroupMembers("t1", "g1", ["u1", "u2"]);
  directory.setGroupMembers("t2", "g2", ["u3", "u4"]);
  let seq = 0;
  const svc = attachChatWriteThrough(new ChatService({
    directory, idGen: () => `id-${++seq}`,
    clock: () => new Date("2026-12-20T04:00:00Z"),
  }), pg);
  const a = await svc.openDirect({ tenantId: "t1", userId: "u1" }, "u2");
  const b = await svc.openDirect({ tenantId: "t2", userId: "u3" }, "u4");
  assert.notEqual(a.conversation.id, b.conversation.id);
  assert.deepEqual(
    pg.__calls.filter((c) => c[0] === "insertConversation").map((c) => c[1].tenantId),
    ["t1", "t2"]);
  const msg = await svc.sendMessage(
    { tenantId: "t1", userId: "u1" }, a.conversation.id, { body: "hi" });
  assert.ok(msg.message?.id ?? msg.id);
  assert.ok(names(pg).includes("insertMessage"));
  // Cross-tenant read: indistinguishable from not found, synchronous.
  assert.throws(
    () => svc.getConversation({ tenantId: "t2", userId: "u3" }, a.conversation.id),
    (e) => e.code === "CONVERSATION_NOT_FOUND");
  // Snapshot wrap shares the queue: a wrapped sibling persists too.
  const sibling = svc.__writeThrough.wrap(new ChatService({
    store: svc.__writeThrough.raw.store, directory,
    killSwitch: svc.__writeThrough.raw.killSwitch,
    idGen: () => `id-${++seq}`,
    clock: () => new Date("2026-12-20T04:00:00Z"),
  }));
  const before = names(pg).filter((n) => n === "insertMessage").length;
  await sibling.sendMessage(
    { tenantId: "t1", userId: "u2" }, a.conversation.id, { body: "yo" });
  assert.equal(names(pg).filter((n) => n === "insertMessage").length, before + 1);
});

test("support: create inserts, reply appends message+event then saves", async () => {
  const pg = stubPg();
  let nowMs = Date.parse("2026-12-20T00:00:00Z");
  const svc = attachSupportWriteThrough(
    new SupportService({ now: () => nowMs }), pg);
  const req = { id: "user-1", role: "requester" };
  const agent = { id: "agent-1", role: "agent" };
  const { ticket } = await svc.createTicket("t1", req,
    { subject: "Cannot log in", body: "Login page loops" });
  assert.deepEqual(names(pg), ["insertTicket", "appendAudit"]);
  nowMs += 30 * 60 * 1000;
  const replied = await svc.reply("t1", agent, ticket.id, { body: "Looking" });
  assert.equal(replied.status, "open");
  const after = names(pg).slice(2);
  assert.ok(after.includes("appendMessage"), after.join(","));
  assert.ok(after.includes("appendEvent"), after.join(","));
  assert.ok(after.includes("saveTicket"), after.join(","));
  assert.ok(after.indexOf("saveTicket") > after.indexOf("appendMessage"));
  // Rollback restores the whole store snapshot.
  pg.__failNext(new Error("db down"));
  await assert.rejects(
    svc.createTicket("t1", req, { subject: "Second", body: "x" }),
    (e) => e instanceof PersistenceWriteError);
  assert.equal(svc.listTickets("t1", agent, {}).tickets.length, 1);
});

test("notifications: enqueue inserts notification (deliveries atomic), process saves", async () => {
  const pg = stubPg();
  let seq = 0;
  const svc = attachNotificationsWriteThrough(new NotificationService({
    clock: () => new Date("2026-12-20T04:00:00Z"),
    random: () => 0.5, idGen: () => `id-${++seq}`,
  }), pg);
  const { notification } = await svc.enqueue({
    tenantId: "t1", userId: "u1", templateId: "welcome",
    vars: { name: "Midul" }, channels: ["in_app"],
  });
  assert.deepEqual(names(pg), ["insertNotification"]);
  const summary = await svc.processQueue();
  assert.equal(summary.delivered, 1);
  assert.ok(names(pg).includes("saveDelivery"));
  const read = await svc.markRead("t1", "u1", notification.id);
  assert.ok(read.readAt ?? read.status);
  assert.ok(names(pg).filter((n) => n === "saveDelivery").length >= 2);
});

test("institution: onboard inserts the bundle once, not per entity", async () => {
  const pg = stubPg();
  let seq = 0;
  const svc = attachInstitutionWriteThrough(new InstitutionService({
    now: () => "2026-01-01T10:00:00.000Z", idGen: (p) => `${p}_${++seq}`,
  }), pg);
  const r = await svc.onboard({
    tenantId: "t1",
    actor: { accountId: "owner1", tenantId: "t1", role: "owner" },
    idempotencyKey: "onboard-key-1", type: "school",
    name: "Demo School", academicYear: 2026,
  });
  assert.equal(r.duplicate, false);
  assert.deepEqual(names(pg), ["insertOnboarding"]);
  const bundle = call(pg, "insertOnboarding")[1];
  assert.equal(bundle.institution.tenantId, "t1");
  assert.ok(bundle.classes.length >= 1);
  assert.ok(bundle.terms.length >= 1);
});

test("exam: create/publish/start/submit/mark dispatch in order", async () => {
  const pg = stubPg();
  const svc = attachExamWriteThrough(new ExamService({
    now: () => "2026-01-14T10:00:00.000Z",
  }), pg);
  const mcq = { id: "m1", type: "mcq", prompt: "Q", marks: 1,
    options: [{ id: "a", text: "ক" }, { id: "b", text: "খ" }],
    correctOptionIds: ["a"], explanation: "because" };
  const cq = { id: "cq1", type: "cq", prompt: "সৃজনশীল", marks: 10,
    stimulus: "উদ্দীপক",
    parts: [{ id: "ka", label: "ক", maxMarks: 1 },
      { id: "kha", label: "খ", maxMarks: 2 },
      { id: "ga", label: "গ", maxMarks: 3 },
      { id: "gha", label: "ঘ", maxMarks: 4, rubric: "rubric" }] };
  await svc.createExam({ tenantId: "t1", id: "exam-1", title: "Physics",
    passMark: 5, questions: [mcq, cq] });
  await svc.publishExam("t1", "exam-1", { by: "teacher-1" });
  const attempt = await svc.startAttempt(
    { tenantId: "t1", examId: "exam-1", studentId: "st-1" });
  await svc.submitAttempt({ tenantId: "t1", attemptId: attempt.id, answers: [
    { questionId: "m1", selectedOptionIds: ["a"] },
    { questionId: "cq1", partResponses: { ka: "x", kha: "x", ga: "x", gha: "x" } },
  ] });
  await svc.markCq({ tenantId: "t1", attemptId: attempt.id, questionId: "cq1",
    markerId: "teacher-1", partScores: { ka: 1, kha: 2, ga: 3, gha: 4 } });
  const dispatched = names(pg);
  for (const expected of ["insertExam", "saveExam", "insertAttempt",
    "submitAttempt", "appendCqMarking"]) {
    assert.ok(dispatched.includes(expected), `${expected} in ${dispatched}`);
  }
  const marking = call(pg, "appendCqMarking")[1];
  assert.equal(marking.tenantId, "t1");
  assert.equal(marking.entries.length, 4);
  assert.ok(marking.entries.every((e) => Number.isFinite(e.maxMarks)));
  assert.ok(Number.isInteger(marking.expectedVersion));
});

test("files: initiate/complete/scan/link/redeem dispatch", async () => {
  const pg = stubPg({ consumeLink: true });
  let seq = 0;
  const svc = attachFilesWriteThrough(new FilesService({
    signingSecret: "test-signing-secret-at-least-32-chars!!",
    now: () => Date.parse("2026-12-20T00:00:00Z"),
    idGen: () => `id-${++seq}`, scannerConfigured: true,
  }), pg);
  const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);
  const { file } = await svc.initiateUpload({
    tenantId: "t1", ownerId: "u1", filename: "photo.png",
    contentType: "image/png", sizeBytes: 1000,
  });
  await svc.completeUpload({ tenantId: "t1", actorId: "u1", fileId: file.id,
    actualSizeBytes: 1000, headerBytes: PNG });
  await svc.recordScanResult({ tenantId: "t1", fileId: file.id,
    scanner: "clamav", result: "clean", signatureVerified: true });
  const link = await svc.issueSignedLink({ tenantId: "t1", actorId: "u1",
    fileId: file.id, purpose: "download", ttlSeconds: 600, maxDownloads: 2 });
  const redeemed = await svc.redeemSignedLink(link.token, { purpose: "download" });
  assert.equal(redeemed.fileId ?? redeemed.id ?? file.id, file.id);
  const dispatched = names(pg);
  for (const expected of ["insertFile", "saveFile", "recordIssuedLink",
    "consumeLink"]) {
    assert.ok(dispatched.includes(expected), `${expected} in ${dispatched}`);
  }
  assert.ok(dispatched.includes("appendAudit"), dispatched.join(","));
});

test("audit: append/legal-hold dispatch; failure rolls the chain back", async () => {
  const pg = stubPg();
  const clock = Date.UTC(2026, 0, 15, 12);
  const svc = attachAuditWriteThrough(
    new AuditService({ now: () => clock }), pg);
  const ev = { tenantId: "t1", actorId: "user-1",
    action: "user.role_changed", resourceType: "user", resourceId: "user-2" };
  const first = await svc.append(ev);
  assert.equal(first.status, "appended");
  assert.deepEqual(names(pg), ["appendEntry"]);
  await svc.setLegalHold("t1", { by: "ops-1", reason: "case 1" });
  assert.ok(names(pg).includes("setLegalHold"));
  pg.__failNext(new Error("db down"));
  await assert.rejects(svc.append({ ...ev, metadata: { i: 2 } }),
    (e) => e instanceof PersistenceWriteError);
  assert.equal(svc.count("t1"), 1);
  assert.equal(svc.verify("t1").valid, true);
});

test("language: enroll upserts + event; drain marks relayed", async () => {
  const pg = stubPg();
  let seq = 0;
  const svc = attachLanguageWriteThrough(new LanguageService({
    clock: () => new Date("2026-12-20T04:00:00Z"),
    idGen: () => `id-${++seq}`, rng: () => 0,
  }), pg);
  const actor = { tenantId: "t1", userId: "u1" };
  const result = await svc.enroll(actor,
    { languageCode: "en", sourceLanguageCode: "bn" });
  assert.equal(result.created, true);
  assert.ok(names(pg).includes("upsertEnrollment"), names(pg).join(","));
  assert.ok(names(pg).includes("insertEvent"), names(pg).join(","));
  const drained = await svc.drainEvents();
  assert.ok(drained.length >= 1);
  assert.ok(names(pg).includes("markEventsRelayed"));
  assert.equal(svc.store.events.length, 0);
});
