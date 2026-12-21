// Notice QA (steps 256-259): main flow, screens/API, edge cases.
import test from "node:test";
import assert from "node:assert/strict";
import { NoticeService } from "../service.js";
import { createNoticeRoutes } from "../routes.js";
import { screenForNotices } from "../screen.js";

const T = "tenant-1";
const admin = { accountId: "admin-1", tenantId: T, role: "admin" };
const teacher = { accountId: "teacher-1", tenantId: T, role: "teacher",
  classIds: ["class-6"], sectionIds: ["sec-6a"] };
const student6 = { accountId: "student-1", tenantId: T, role: "student",
  classIds: ["class-6"], sectionIds: ["sec-6a"] };
const student7 = { accountId: "student-2", tenantId: T, role: "student",
  classIds: ["class-7"], sectionIds: ["sec-7a"] };
const guardian6 = { accountId: "guardian-1", tenantId: T,
  role: "guardian", classIds: ["class-6"], sectionIds: ["sec-6a"] };

const draft = (svc, actor = admin, over = {}) => svc.createNotice({
  tenantId: T, actor, institutionId: "inst-1",
  titleBn: "ছুটির নোটিশ", bodyBn: "আগামীকাল প্রতিষ্ঠান বন্ধ থাকবে।",
  titleEn: "Holiday notice", bodyEn: "The institution is closed tomorrow.",
  audiences: [{ kind: "class", classId: "class-6", role: "student" },
    { kind: "class", classId: "class-6", role: "guardian" }],
  ...over });
const code = (fn) => {
  try { fn(); } catch (e) { return e.code; }
  return null;
};

test("257: draft -> publish -> audience reads, counts reconcile", () => {
  const svc = new NoticeService();
  const n = draft(svc);
  assert.equal(n.status, "draft");
  // Draft is invisible to the audience.
  assert.equal(code(() => svc.getNotice(
    { tenantId: T, actor: student6, noticeId: n.id })), "NOT_FOUND");
  const pub = svc.publishNotice({ tenantId: T, actor: admin, noticeId: n.id });
  assert.equal(pub.status, "published");
  assert.ok(pub.publishedAt);
  const seen = svc.getNotice({ tenantId: T, actor: student6, noticeId: n.id });
  assert.equal(seen.titleBn, "ছুটির নোটিশ");
  assert.equal(seen.isRead, false);
  // Other class never receives it; audience list is hidden from students.
  assert.equal(code(() => svc.getNotice(
    { tenantId: T, actor: student7, noticeId: n.id })), "NOT_FOUND");
  assert.deepEqual(seen.audiences, []);
  assert.equal(svc.listNotices({ tenantId: T, actor: student7 }).total, 0);
  assert.equal(svc.listNotices({ tenantId: T, actor: guardian6 }).total, 1);
  const r1 = svc.markRead({ tenantId: T, actor: student6, noticeId: n.id });
  const r2 = svc.markRead({ tenantId: T, actor: student6, noticeId: n.id });
  assert.equal(r1.duplicate, false);
  assert.equal(r2.duplicate, true);
  svc.markRead({ tenantId: T, actor: guardian6, noticeId: n.id });
  assert.deepEqual(svc.readStats({ tenantId: T, actor: admin, noticeId: n.id }),
    { noticeId: n.id, readCount: 2, byRole: { student: 1, guardian: 1 } });
  assert.deepEqual(svc.counts({ tenantId: T, actor: admin }), {
    notices: 1, byStatus: { published: 1 }, audiences: 2,
    attachments: 0, reads: 2, pendingNotifications: 1 });
});

test("257: teacher drafts own class, admin review publishes", () => {
  const svc = new NoticeService();
  const n = draft(svc, teacher);
  assert.equal(code(() => svc.publishNotice(
    { tenantId: T, actor: teacher, noticeId: n.id })), "FORBIDDEN");
  const pub = svc.publishNotice({ tenantId: T, actor: admin, noticeId: n.id });
  assert.equal(pub.publishedBy, "admin-1");
  assert.equal(svc.listNotices({ tenantId: T, actor: student6 }).total, 1);
  // Author sees aggregate only, never who read.
  svc.markRead({ tenantId: T, actor: student6, noticeId: n.id });
  assert.equal(svc.readStats(
    { tenantId: T, actor: teacher, noticeId: n.id }).readCount, 1);
  assert.equal(code(() => svc.listReads(
    { tenantId: T, actor: teacher, noticeId: n.id })), "FORBIDDEN");
});

test("257: urgent first, role and all audiences resolve server-side", () => {
  const svc = new NoticeService();
  const a = draft(svc, admin, { titleBn: "সাধারণ", bodyBn: "লেখা",
    audiences: [{ kind: "all" }] });
  const b = draft(svc, admin, { titleBn: "জরুরি", bodyBn: "লেখা",
    priority: "urgent", audiences: [{ kind: "role", role: "teacher" }] });
  svc.publishNotice({ tenantId: T, actor: admin, noticeId: a.id });
  svc.publishNotice({ tenantId: T, actor: admin, noticeId: b.id });
  const forTeacher = svc.listNotices({ tenantId: T, actor: teacher });
  assert.equal(forTeacher.total, 2);
  assert.equal(forTeacher.items[0].id, b.id); // urgent first
  assert.equal(svc.listNotices({ tenantId: T, actor: student6 }).total, 1);
});

test("258: API create/publish/read + bn/en screens, honest empty", async () => {
  const svc = new NoticeService();
  const handle = createNoticeRoutes(svc);
  const empty = await handle({ method: "GET",
    path: "/api/communication/notices", actor: student6, tenantId: T });
  assert.equal(empty.status, 200);
  assert.match(empty.body.screen, /এখনো কোনো নোটিশ নেই/);
  const created = await handle({ method: "POST",
    path: "/api/communication/notices", actor: admin, tenantId: T,
    body: { institutionId: "inst-1", titleBn: "পরীক্ষা",
      bodyBn: "রবিবার পরীক্ষা।", titleEn: "Exam", bodyEn: "Exam on Sunday.",
      audiences: [{ kind: "class", classId: "class-6" }],
      status: "published", tenantId: "evil", role: "owner" } });
  assert.equal(created.status, 201);
  assert.equal(created.body.data.status, "draft"); // payload status dropped
  assert.equal(created.body.data.tenantId, T);
  const id = created.body.data.id;
  const pub = await handle({ method: "POST",
    path: `/api/communication/notices/${id}/publish`,
    actor: admin, tenantId: T, body: {} });
  assert.equal(pub.status, 200);
  const list = await handle({ method: "GET",
    path: "/api/communication/notices", actor: student6, tenantId: T,
    query: { locale: "en" } });
  assert.match(list.body.screen, /Exam on Sunday/);
  assert.match(list.body.screen, /min-height:44px/);
  const read = await handle({ method: "POST",
    path: `/api/communication/notices/${id}/read`,
    actor: student6, tenantId: T, body: {} });
  assert.equal(read.status, 200);
  const unknown = await handle({ method: "GET",
    path: "/api/communication/notices/nope", actor: admin, tenantId: T });
  assert.equal(unknown.status, 404);
  const put = await handle({ method: "PUT",
    path: `/api/communication/notices/${id}`, actor: admin, tenantId: T });
  assert.equal(put.status, 405);
});

test("258: screen escapes markup, bn-only notice falls back in en", () => {
  const html = screenForNotices([{ id: "n1", status: "published",
    priority: "urgent", titleBn: "<script>x</script>", titleEn: null,
    bodyBn: "লেখা <b>গুরুত্বপূর্ণ</b>", bodyEn: null, attachments: [],
    isRead: false, expired: false }], "en");
  assert.match(html, /Urgent/);
  assert.match(html, /&lt;script&gt;/);
  assert.doesNotMatch(html, /<script>/);
});

test("259: empty/incomplete language and bad audience rejected, no partial write", () => {
  const svc = new NoticeService();
  assert.equal(code(() => draft(svc, admin,
    { titleBn: "  ", bodyBn: "", titleEn: null, bodyEn: null })),
    "VALIDATION");
  assert.equal(code(() => draft(svc, admin,
    { titleEn: null, bodyEn: null, bodyBn: "" })), "VALIDATION");
  assert.equal(code(() => draft(svc, admin, { audiences: [] })), "VALIDATION");
  assert.equal(code(() => draft(svc, admin,
    { audiences: [{ kind: "class" }] })), "VALIDATION");
  assert.equal(code(() => draft(svc, admin,
    { audiences: [{ kind: "all", classId: "class-6" }] })), "VALIDATION");
  assert.equal(code(() => draft(svc, admin,
    { audiences: [{ kind: "class", classId: "class-6", role: "admin" }] })),
    "VALIDATION");
  assert.equal(svc.counts({ tenantId: T, actor: admin }).notices, 0);
});

test("259: published text locked, double publish, withdraw hides link", () => {
  const svc = new NoticeService();
  const n = draft(svc);
  svc.publishNotice({ tenantId: T, actor: admin, noticeId: n.id });
  assert.equal(code(() => svc.updateNotice({ tenantId: T, actor: admin,
    noticeId: n.id, bodyBn: "বদলে দেওয়া" })), "NOTICE_NOT_DRAFT");
  assert.equal(code(() => svc.publishNotice(
    { tenantId: T, actor: admin, noticeId: n.id })),
    "NOTICE_ALREADY_PUBLISHED");
  svc.markRead({ tenantId: T, actor: student6, noticeId: n.id });
  const w = svc.withdrawNotice({ tenantId: T, actor: admin, noticeId: n.id,
    reason: "ভুল তারিখ" });
  assert.equal(w.status, "withdrawn");
  // Withdrawn link is dead for the audience; history stays for admin.
  assert.equal(code(() => svc.getNotice(
    { tenantId: T, actor: student6, noticeId: n.id })), "NOT_FOUND");
  assert.equal(svc.listNotices({ tenantId: T, actor: student6 }).total, 0);
  assert.equal(svc.readStats(
    { tenantId: T, actor: admin, noticeId: n.id }).readCount, 1);
  assert.equal(code(() => svc.publishNotice(
    { tenantId: T, actor: admin, noticeId: n.id })), "NOTICE_NOT_DRAFT");
  assert.equal(code(() => svc.withdrawNotice(
    { tenantId: T, actor: admin, noticeId: n.id })), "NOTICE_NOT_PUBLISHED");
});

test("259: attachments allowlist, size cap, duplicate file", () => {
  const svc = new NoticeService();
  const ok = draft(svc, admin, { attachments: [
    { fileId: "file-1", name: "routine.pdf", mime: "application/pdf",
      sizeBytes: 1024 }] });
  assert.equal(ok.attachments.length, 1);
  assert.equal(code(() => draft(svc, admin, { attachments: [
    { fileId: "f2", name: "evil.html", mime: "text/html", sizeBytes: 10 }] })),
    "ATTACHMENT_TYPE");
  assert.equal(code(() => draft(svc, admin, { attachments: [
    { fileId: "f3", name: "x.svg", mime: "image/svg+xml", sizeBytes: 10 }] })),
    "ATTACHMENT_TYPE");
  // Extension/mime mismatch (renamed executable) is rejected too.
  assert.equal(code(() => draft(svc, admin, { attachments: [
    { fileId: "f4", name: "x.exe", mime: "application/pdf", sizeBytes: 10 }] })),
    "ATTACHMENT_TYPE");
  assert.equal(code(() => draft(svc, admin, { attachments: [
    { fileId: "f5", name: "big.pdf", mime: "application/pdf",
      sizeBytes: 5 * 1024 * 1024 + 1 }] })), "ATTACHMENT_TOO_LARGE");
  assert.equal(code(() => draft(svc, admin, { attachments: [
    { fileId: "f6", name: "../secret.pdf", mime: "application/pdf",
      sizeBytes: 10 }] })), "VALIDATION");
});

test("259: deleted audience class / unverified attachment block publish", () => {
  let classAlive = true;
  const svc = new NoticeService({
    audienceChecker: () => classAlive,
    attachmentChecker: ({ attachment }) => attachment.fileId === "good" });
  const n = draft(svc);
  classAlive = false; // class deleted after drafting
  assert.equal(code(() => svc.publishNotice(
    { tenantId: T, actor: admin, noticeId: n.id })), "AUDIENCE_NOT_FOUND");
  classAlive = true;
  assert.equal(code(() => draft(svc, admin, { attachments: [
    { fileId: "bad", name: "a.pdf", mime: "application/pdf",
      sizeBytes: 10 }] })), "ATTACHMENT_NOT_FOUND");
  svc.publishNotice({ tenantId: T, actor: admin, noticeId: n.id });
});

test("259: expiry hides from audience, expired draft cannot publish", () => {
  let now = new Date("2026-12-21T00:00:00Z");
  const svc = new NoticeService({ now: () => now });
  const n = draft(svc, admin,
    { expiresAt: "2026-12-22T00:00:00Z" });
  svc.publishNotice({ tenantId: T, actor: admin, noticeId: n.id });
  assert.equal(svc.listNotices({ tenantId: T, actor: student6 }).total, 1);
  now = new Date("2026-12-23T00:00:00Z");
  assert.equal(svc.listNotices({ tenantId: T, actor: student6 }).total, 0);
  assert.equal(code(() => svc.markRead(
    { tenantId: T, actor: student6, noticeId: n.id })), "NOT_FOUND");
  assert.equal(svc.getNotice(
    { tenantId: T, actor: admin, noticeId: n.id }).expired, true);
  const late = draft(svc, admin,
    { expiresAt: "2026-12-24T00:00:00Z" });
  now = new Date("2026-12-25T00:00:00Z");
  assert.equal(code(() => svc.publishNotice(
    { tenantId: T, actor: admin, noticeId: late.id })), "NOTICE_EXPIRED");
});

test("259: idempotent create, version conflict, discard draft only", () => {
  const svc = new NoticeService();
  const a = draft(svc, admin, { idempotencyKey: "key-1" });
  const b = draft(svc, admin, { idempotencyKey: "key-1" });
  assert.equal(b.id, a.id);
  assert.equal(b.duplicate, true);
  assert.equal(code(() => draft(svc, admin,
    { idempotencyKey: "key-1", titleBn: "অন্য" })), "IDEMPOTENCY_CONFLICT");
  assert.equal(code(() => svc.updateNotice({ tenantId: T, actor: admin,
    noticeId: a.id, expectedVersion: 99, titleBn: "নতুন" })),
    "VERSION_CONFLICT");
  const upd = svc.updateNotice({ tenantId: T, actor: admin, noticeId: a.id,
    expectedVersion: a.version, titleBn: "নতুন শিরোনাম" });
  assert.equal(upd.titleBn, "নতুন শিরোনাম");
  assert.equal(svc.discardNotice(
    { tenantId: T, actor: admin, noticeId: a.id }).status, "discarded");
  assert.equal(svc.listNotices({ tenantId: T, actor: admin }).total, 0);
  const p = draft(svc);
  svc.publishNotice({ tenantId: T, actor: admin, noticeId: p.id });
  assert.equal(code(() => svc.discardNotice(
    { tenantId: T, actor: admin, noticeId: p.id })), "NOTICE_NOT_DRAFT");
});

test("259: audit sink failure rolls the whole mutation back", () => {
  const svc = new NoticeService({
    auditSink: () => { throw new Error("down"); } });
  assert.equal(code(() => draft(svc)), "AUDIT_UNAVAILABLE");
  assert.equal(svc.counts({ tenantId: T, actor: admin }).notices, 0);
});
