import test from "node:test";
import assert from "node:assert/strict";
import { createPersonalProjectService } from "../service.js";
import { createPersonalProjectRoutes } from "../routes.js";
import { personalProjectListScreen, personalProjectDetailScreen, personalProjectShareScreen } from "../screen.js";

const directory = async ({ tenantId, userId }) => ({ exists: ["viewer-1", "editor-1"].includes(userId), tenantId });
const svc = (opts = {}) => createPersonalProjectService({ userDirectory: directory, ...opts });
const owner = { tenantId: "t1", actorId: "owner-1" };
async function make(s, extra = {}) { return s.createProject({ ...owner, titleBn: "শেখার প্রজেক্ট", titleEn: "Learning project", goalBn: "লক্ষ্য", ...extra }); }

test("তৈরি ডিফল্টে ব্যক্তিগত, অগ্রগতি শূন্য কাজে ০/০ ও ০%", async () => {
  const s = svc(); const p = await make(s);
  assert.equal(p.visibility, "private"); assert.deepEqual(p.shares, []);
  assert.deepEqual(p.progress, { completed: 0, total: 0, percent: 0 });
  assert.equal(s.listProjects(owner).own.length, 1);
});
test("একই নামে একাধিক প্রজেক্ট চলে এবং idempotent পুনঃজমায় একটাই হয়", async () => {
  const s = svc(); const a = await make(s, { idempotencyKey: "k1" });
  const again = await make(s, { idempotencyKey: "k1" }); const b = await make(s);
  assert.equal(a.id, again.id); assert.notEqual(a.id, b.id); assert.equal(s.listProjects(owner).own.length, 2);
});
test("কাজ যোগ ও সম্পন্ন চিহ্নে অগ্রগতি আসল গণনায় হয়", async () => {
  const s = svc(); const p = await make(s);
  const t1 = s.addTask({ ...owner, projectId: p.id, titleBn: "প্রথম কাজ" });
  s.addTask({ ...owner, projectId: p.id, titleEn: "Second task" });
  const done = s.updateTask({ ...owner, projectId: p.id, taskId: t1.task.id, done: true });
  assert.deepEqual(done.progress, { completed: 1, total: 2, percent: 50 });
  assert.equal(done.task.completedBy, "owner-1");
});
test("অবস্থা রূপান্তর: থামানো, সম্পন্ন, সংরক্ষণ ও ফেরা; অবৈধ রূপান্তর বাতিল", async () => {
  const s = svc(); const p = await make(s);
  assert.equal(s.updateProject({ ...owner, projectId: p.id, status: "paused" }).status, "paused");
  assert.equal(s.updateProject({ ...owner, projectId: p.id, status: "completed" }).status, "completed");
  assert.throws(() => s.updateProject({ ...owner, projectId: p.id, noteBn: "বদল" }), (e) => e.code === "INVALID_STATE");
  assert.equal(s.updateProject({ ...owner, projectId: p.id, status: "archived" }).status, "archived");
  assert.throws(() => s.updateProject({ ...owner, projectId: p.id, status: "completed" }), (e) => e.code === "INVALID_STATE");
  assert.equal(s.updateProject({ ...owner, projectId: p.id, status: "active" }).status, "active");
});
test("স্পষ্ট ভাগ: দেখা ও সম্পাদনা আলাদা, সম্পাদকের বদল ইতিহাসে থাকে", async () => {
  const s = svc(); const p = await make(s);
  await assert.rejects(s.shareProject({ ...owner, projectId: p.id, recipientId: "viewer-1", permission: "view" }),
    (e) => e.code === "EXPLICIT_SHARE_REQUIRED");
  const shared = await s.shareProject({ ...owner, projectId: p.id, recipientId: "editor-1", permission: "edit", explicitShare: true });
  assert.equal(shared.visibility, "shared");
  const edited = s.updateProject({ tenantId: "t1", actorId: "editor-1", projectId: p.id, noteBn: "সম্পাদকের নোট" });
  assert.equal(edited.noteBn, "সম্পাদকের নোট"); assert.deepEqual(edited.shares, []);
  const audit = s.listAudit({ ...owner, projectId: p.id });
  assert.ok(audit.some((a) => a.action === "updated" && a.actorId === "editor-1" && a.messageBn && a.messageEn));
  assert.ok(!JSON.stringify(audit).includes("সম্পাদকের নোট"));
});
test("প্রত্যাহারের পর ভাগ-পাওয়া ব্যক্তি আর দেখতে পান না; নিজে ছেড়ে যাওয়াও যায়", async () => {
  const s = svc(); const p = await make(s);
  await s.shareProject({ ...owner, projectId: p.id, recipientId: "viewer-1", permission: "view", explicitShare: true });
  assert.equal(s.getProject({ tenantId: "t1", actorId: "viewer-1", projectId: p.id }).role, "viewer");
  s.revokeShare({ ...owner, projectId: p.id, recipientId: "viewer-1" });
  assert.throws(() => s.getProject({ tenantId: "t1", actorId: "viewer-1", projectId: p.id }), (e) => e.code === "NOT_FOUND");
  await s.shareProject({ ...owner, projectId: p.id, recipientId: "viewer-1", permission: "view", explicitShare: true });
  s.revokeShare({ tenantId: "t1", actorId: "viewer-1", projectId: p.id });
  assert.equal(s.getProject({ ...owner, projectId: p.id }).visibility, "private");
});
test("রপ্তানি শুধু মালিকের, তাতে কাজ/ভাগ/ইতিহাস থাকে কিন্তু লিংক টোকেন থাকে না", async () => {
  const s = svc(); const p = await make(s); s.addTask({ ...owner, projectId: p.id, titleBn: "কাজ" });
  const link = s.createLink({ ...owner, projectId: p.id, explicitShare: true });
  const out = s.exportProject({ ...owner, projectId: p.id });
  assert.equal(out.project.tasks.length, 1); assert.ok(out.history.length >= 3);
  assert.ok(!JSON.stringify(out).includes(link.token));
});
test("মুছে ফেলা, পুনরুদ্ধার (পুরোনো ভাগ ফেরে না) ও স্থায়ী purge", async () => {
  const s = svc(); const p = await make(s);
  await s.shareProject({ ...owner, projectId: p.id, recipientId: "viewer-1", permission: "view", explicitShare: true });
  assert.throws(() => s.deleteProject({ ...owner, projectId: p.id }), (e) => e.code === "CONFIRM_REQUIRED");
  s.deleteProject({ ...owner, projectId: p.id, confirm: true });
  assert.throws(() => s.getProject({ tenantId: "t1", actorId: "viewer-1", projectId: p.id }), (e) => e.code === "NOT_FOUND");
  const restored = s.restoreProject({ ...owner, projectId: p.id });
  assert.equal(restored.visibility, "private"); assert.deepEqual(restored.shares, []);
  s.deleteProject({ ...owner, projectId: p.id, confirm: true });
  assert.deepEqual(s.purgeProject({ ...owner, projectId: p.id, confirm: true }), { purged: true });
  assert.throws(() => s.getProject({ ...owner, projectId: p.id }), (e) => e.code === "NOT_FOUND");
});
test("পর্দা বাংলা/ইংরেজি: খালি অবস্থায় আহ্বান, নমুনা প্রজেক্ট নয়; ভাগের পর্দায় অনুমতি", async () => {
  const s = svc();
  const empty = personalProjectListScreen(s.listProjects(owner), "bn");
  assert.match(empty.emptyState.action, /প্রথম প্রজেক্ট/); assert.deepEqual(empty.sections[0].cards, []);
  const p = await make(s);
  await s.shareProject({ ...owner, projectId: p.id, recipientId: "viewer-1", permission: "view", explicitShare: true });
  const view = s.getProject({ ...owner, projectId: p.id });
  assert.match(personalProjectDetailScreen(view, "en").privateNotice, /never enter a public/);
  assert.equal(personalProjectShareScreen(view, "bn").shares[0].permissionLabel, "দেখতে পারবেন");
  assert.equal(personalProjectListScreen(s.listProjects(owner), "en").sections[0].cards[0].visibilityLabel, "Shared with named people");
});
test("route-এ session-এর tenant/actor জেতে, body-র ছদ্ম মালিক উপেক্ষিত", async () => {
  const s = svc(); const handle = createPersonalProjectRoutes(s);
  const created = await handle({ method: "POST", path: "/api/me/projects",
    context: { tenantId: "t1", actorId: "owner-1", locale: "bn" },
    body: { titleBn: "আমার প্রজেক্ট", tenantId: "evil", actorId: "evil" } });
  assert.equal(created.status, 201); assert.equal(created.body.data.ownerId, "owner-1");
  const list = await handle({ method: "GET", path: "/api/me/projects", context: { tenantId: "t2", actorId: "owner-1" }, body: {} });
  assert.deepEqual(list.body.data.own, []);
});
test("বড় নোট ও অনেক কাজের সীমা সৎভাবে বাতিল হয়", async () => {
  const s = svc({ limits: { tasksPerProject: 2 } }); const p = await make(s);
  await assert.rejects(make(s, { noteBn: "ক".repeat(20001) }), (e) => e.code === "VALIDATION");
  s.addTask({ ...owner, projectId: p.id, titleBn: "এক" }); s.addTask({ ...owner, projectId: p.id, titleBn: "দুই" });
  assert.throws(() => s.addTask({ ...owner, projectId: p.id, titleBn: "তিন" }), (e) => e.code === "RATE_LIMITED");
});
