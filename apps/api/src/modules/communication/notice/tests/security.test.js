// Notice Security (step 260): every attack runs directly against
// the service/API, bypassing any screen.
import test from "node:test";
import assert from "node:assert/strict";
import { NoticeService } from "../service.js";
import { createNoticeRoutes } from "../routes.js";

const T = "tenant-1";
const admin = { accountId: "admin-1", tenantId: T, role: "admin" };
const teacher = { accountId: "teacher-1", tenantId: T, role: "teacher",
  classIds: ["class-6"], sectionIds: ["sec-6a"] };
const staff = { accountId: "staff-1", tenantId: T, role: "staff" };
const student6 = { accountId: "student-1", tenantId: T, role: "student",
  classIds: ["class-6"], sectionIds: ["sec-6a"] };
const guardian6 = { accountId: "guardian-1", tenantId: T,
  role: "guardian", classIds: ["class-6"], sectionIds: ["sec-6a"] };
const otherAdmin = { accountId: "admin-9", tenantId: "tenant-2",
  role: "admin" };
const ops = { accountId: "ops-1", tenantId: T, role: "admin", isOps: true };

const draft = (svc, actor = admin, over = {}) => svc.createNotice({
  tenantId: T, actor, institutionId: "inst-1",
  titleBn: "নোটিশ", bodyBn: "লেখা",
  audiences: [{ kind: "class", classId: "class-6", role: "student" }],
  ...over });
const code = (fn) => {
  try { fn(); } catch (e) { return e.code; }
  return null;
};

test("260: cross-tenant read/publish/withdraw/audit all NOT_FOUND", () => {
  const svc = new NoticeService();
  const n = draft(svc);
  svc.publishNotice({ tenantId: T, actor: admin, noticeId: n.id });
  assert.equal(code(() => svc.getNotice(
    { tenantId: "tenant-2", actor: otherAdmin, noticeId: n.id })),
    "NOT_FOUND");
  // Claiming the victim tenant with a foreign session also fails.
  assert.equal(code(() => svc.getNotice(
    { tenantId: T, actor: otherAdmin, noticeId: n.id })), "NOT_FOUND");
  assert.equal(code(() => svc.withdrawNotice(
    { tenantId: "tenant-2", actor: otherAdmin, noticeId: n.id })),
    "NOT_FOUND");
  assert.equal(code(() => svc.auditForNotice(
    { tenantId: "tenant-2", actor: otherAdmin, noticeId: n.id })),
    "NOT_FOUND");
  assert.equal(svc.listNotices(
    { tenantId: "tenant-2", actor: otherAdmin }).total, 0);
  assert.equal(svc.getNotice(
    { tenantId: T, actor: student6, noticeId: n.id }).status, "published");
});

test("260: audience cannot be widened by teacher/staff payloads", () => {
  const svc = new NoticeService();
  assert.equal(code(() => draft(svc, teacher,
    { audiences: [{ kind: "all" }] })), "AUDIENCE_FORBIDDEN");
  assert.equal(code(() => draft(svc, teacher,
    { audiences: [{ kind: "role", role: "student" }] })),
    "AUDIENCE_FORBIDDEN");
  assert.equal(code(() => draft(svc, teacher,
    { audiences: [{ kind: "class", classId: "class-7" }] })),
    "AUDIENCE_FORBIDDEN");
  assert.equal(code(() => draft(svc, teacher,
    { audiences: [{ kind: "section", classId: "class-7",
      sectionId: "sec-6a" }] })), "AUDIENCE_FORBIDDEN");
  assert.equal(code(() => draft(svc, teacher, { priority: "urgent" })),
    "AUDIENCE_FORBIDDEN");
  assert.equal(code(() => draft(svc, staff,
    { audiences: [{ kind: "all" }] })), "AUDIENCE_FORBIDDEN");
  assert.equal(code(() => draft(svc, staff,
    { audiences: [{ kind: "role", role: "admin" }] })),
    "AUDIENCE_FORBIDDEN");
  // Students/guardians cannot author at all.
  assert.equal(code(() => draft(svc, student6)), "FORBIDDEN");
  assert.equal(code(() => draft(svc, guardian6)), "FORBIDDEN");
  assert.equal(svc.counts({ tenantId: T, actor: admin }).notices, 0);
});

test("260: self-review blocked; ops read-only; unauthenticated 401", () => {
  const svc = new NoticeService();
  const n = draft(svc, teacher);
  // Same account returning with an admin role still cannot self-publish.
  const teacherAsAdmin = { ...teacher, role: "admin" };
  assert.equal(code(() => svc.publishNotice(
    { tenantId: T, actor: teacherAsAdmin, noticeId: n.id })),
    "REVIEW_REQUIRED");
  svc.publishNotice({ tenantId: T, actor: admin, noticeId: n.id });
  assert.equal(svc.getNotice(
    { tenantId: T, actor: ops, noticeId: n.id }).status, "published");
  assert.equal(code(() => svc.withdrawNotice(
    { tenantId: T, actor: ops, noticeId: n.id })), "FORBIDDEN");
  assert.equal(code(() => draft(svc, ops)), "FORBIDDEN");
  assert.equal(code(() => svc.listNotices({ tenantId: T, actor: null })),
    "UNAUTHENTICATED");
});

test("260: mass-assignment via API cannot forge status/role/tenant", async () => {
  const svc = new NoticeService();
  const handle = createNoticeRoutes(svc);
  const res = await handle({ method: "POST",
    path: "/api/communication/notices", actor: student6, tenantId: T,
    body: { institutionId: "inst-1", titleBn: "ভুয়া", bodyBn: "লেখা",
      audiences: [{ kind: "all" }], role: "admin", isOps: true,
      status: "published", tenantId: T, createdBy: "admin-1" } });
  assert.equal(res.status, 403);
  const ok = await handle({ method: "POST",
    path: "/api/communication/notices", actor: admin, tenantId: T,
    body: { institutionId: "inst-1", titleBn: "আসল", bodyBn: "লেখা",
      audiences: [{ kind: "all" }], status: "published",
      publishedBy: "someone", version: 99 } });
  assert.equal(ok.status, 201);
  assert.equal(ok.body.data.status, "draft");
  assert.equal(ok.body.data.publishedBy, null);
  assert.equal(ok.body.data.version, 1);
});

test("260: read receipts cannot be forged or used for surveillance", () => {
  const svc = new NoticeService();
  const n = draft(svc);
  svc.publishNotice({ tenantId: T, actor: admin, noticeId: n.id });
  // Admin is not in the student audience: peeking does not count.
  assert.equal(code(() => svc.markRead(
    { tenantId: T, actor: admin, noticeId: n.id })), "NOT_FOUND");
  // Guardian not targeted by this student-only notice either.
  assert.equal(code(() => svc.markRead(
    { tenantId: T, actor: guardian6, noticeId: n.id })), "NOT_FOUND");
  svc.markRead({ tenantId: T, actor: student6, noticeId: n.id });
  const view = svc.getNotice({ tenantId: T, actor: student6, noticeId: n.id });
  assert.equal("readCount" in view, false);
  assert.doesNotMatch(JSON.stringify(view), /class-7|guardian-1/);
  assert.equal(code(() => svc.readStats(
    { tenantId: T, actor: student6, noticeId: n.id })), "NOT_FOUND");
  assert.equal(svc.listReads(
    { tenantId: T, actor: admin, noticeId: n.id }).items.length, 1);
});

test("260: draft of another author is invisible and uneditable", () => {
  const svc = new NoticeService();
  const n = draft(svc, teacher);
  const otherTeacher = { accountId: "teacher-2", tenantId: T,
    role: "teacher", classIds: ["class-6"], sectionIds: ["sec-6a"] };
  assert.equal(code(() => svc.getNotice(
    { tenantId: T, actor: otherTeacher, noticeId: n.id })), "NOT_FOUND");
  assert.equal(code(() => svc.updateNotice({ tenantId: T,
    actor: otherTeacher, noticeId: n.id, bodyBn: "দখল" })), "NOT_FOUND");
  assert.equal(code(() => svc.discardNotice(
    { tenantId: T, actor: otherTeacher, noticeId: n.id })), "NOT_FOUND");
  assert.equal(svc.listNotices({ tenantId: T, actor: otherTeacher }).total, 0);
});

test("260: audit order is provable and carries no body/idempotency key", () => {
  const svc = new NoticeService();
  const n = draft(svc, admin, { idempotencyKey: "secret-key-1" });
  svc.publishNotice({ tenantId: T, actor: admin, noticeId: n.id });
  svc.markRead({ tenantId: T, actor: student6, noticeId: n.id });
  svc.withdrawNotice({ tenantId: T, actor: admin, noticeId: n.id });
  const audit = svc.auditForNotice(
    { tenantId: T, actor: admin, noticeId: n.id }).items;
  assert.deepEqual(audit.map((e) => e.action),
    ["notice.create", "notice.publish", "notice.read", "notice.withdraw"]);
  assert.doesNotMatch(JSON.stringify(audit), /secret-key-1/);
  const outbox = svc.listNotifications(
    { tenantId: T, actor: admin, noticeId: n.id }).items;
  assert.equal(outbox.length, 1);
  assert.equal(outbox[0].status, "pending"); // never claimed sent
});

test("260: mutation rate limit per actor", () => {
  let now = new Date("2026-12-21T00:00:00Z");
  const svc = new NoticeService({ now: () => now });
  for (let i = 0; i < 120; i++) draft(svc);
  assert.equal(code(() => draft(svc)), "RATE_LIMITED");
  now = new Date(now.getTime() + 61_000);
  assert.equal(draft(svc).status, "draft");
});
