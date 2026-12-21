import test from "node:test";
import assert from "node:assert/strict";
import { createPersonalProjectService } from "../service.js";
import { createPersonalProjectRoutes } from "../routes.js";

const directory = async ({ tenantId, userId }) => ({ exists: ["viewer-1", "editor-1"].includes(userId), tenantId });
const svc = (opts = {}) => createPersonalProjectService({ userDirectory: directory, ...opts });
const owner = { tenantId: "t1", actorId: "owner-1" };
async function make(s, extra = {}) { return s.createProject({ ...owner, titleBn: "গোপন প্রজেক্ট", noteBn: "গোপন নোট", ...extra }); }

test("বাইরের ব্যক্তি ও অন্য tenant ঠিকানা অনুমান করেও পড়তে পারেন না (অস্তিত্ব ফাঁস নয়)", async () => {
  const s = svc(); const p = await make(s);
  for (const ctx of [{ tenantId: "t1", actorId: "outsider" }, { tenantId: "t2", actorId: "owner-1" }]) {
    assert.throws(() => s.getProject({ ...ctx, projectId: p.id }), (e) => e.code === "NOT_FOUND");
    assert.throws(() => s.exportProject({ ...ctx, projectId: p.id }), (e) => e.code === "NOT_FOUND");
    assert.throws(() => s.listAudit({ ...ctx, projectId: p.id }), (e) => e.code === "NOT_FOUND");
    assert.deepEqual(s.listProjects(ctx).sharedWithMe, []);
  }
});
test("প্রকাশ্য দৃশ্যমানতা, ভুয়া অগ্রগতি ও ভুয়া সহযোগী পাঠালে বাতিল", async () => {
  const s = svc();
  for (const bad of [{ visibility: "public" }, { isPublic: true }, { progressPercent: 90 },
    { collaborators: ["x"] }, { ownerId: "other" }, { published: true }, { price: 100 }])
    await assert.rejects(make(s, bad), (e) => e.code === "FORBIDDEN_FIELD");
  assert.deepEqual(s.listProjects(owner).own, []);
});
test("directory না থাকলে বা প্রাপক যাচাই না হলে ভাগ হয় না, প্রজেক্ট ব্যক্তিগতই থাকে", async () => {
  const noDir = createPersonalProjectService(); const p1 = await make(noDir);
  await assert.rejects(noDir.shareProject({ ...owner, projectId: p1.id, recipientId: "viewer-1", permission: "view", explicitShare: true }),
    (e) => e.code === "DIRECTORY_UNAVAILABLE");
  const s = svc(); const p = await make(s);
  await assert.rejects(s.shareProject({ ...owner, projectId: p.id, recipientId: "ghost", permission: "view", explicitShare: true }),
    (e) => e.code === "RECIPIENT_NOT_FOUND");
  await assert.rejects(s.shareProject({ ...owner, projectId: p.id, recipientId: "owner-1", permission: "edit", explicitShare: true }),
    (e) => e.code === "VALIDATION");
  assert.equal(s.getProject({ ...owner, projectId: p.id }).visibility, "private");
});
test("দেখার অনুমতির ব্যক্তি সম্পাদনা/ভাগ/রপ্তানি/মুছতে পারেন না; সম্পাদকও ভাগ-রপ্তানি পারেন না", async () => {
  const s = svc(); const p = await make(s);
  await s.shareProject({ ...owner, projectId: p.id, recipientId: "viewer-1", permission: "view", explicitShare: true });
  await s.shareProject({ ...owner, projectId: p.id, recipientId: "editor-1", permission: "edit", explicitShare: true });
  const viewer = { tenantId: "t1", actorId: "viewer-1" }; const editor = { tenantId: "t1", actorId: "editor-1" };
  assert.throws(() => s.updateProject({ ...viewer, projectId: p.id, noteBn: "x" }), (e) => e.code === "FORBIDDEN");
  assert.throws(() => s.addTask({ ...viewer, projectId: p.id, titleBn: "x" }), (e) => e.code === "FORBIDDEN");
  for (const ctx of [viewer, editor]) {
    await assert.rejects(s.shareProject({ ...ctx, projectId: p.id, recipientId: "viewer-1", permission: "edit", explicitShare: true }),
      (e) => e.code === "FORBIDDEN");
    assert.throws(() => s.exportProject({ ...ctx, projectId: p.id }), (e) => e.code === "FORBIDDEN");
    assert.throws(() => s.deleteProject({ ...ctx, projectId: p.id, confirm: true }), (e) => e.code === "FORBIDDEN");
    assert.throws(() => s.createLink({ ...ctx, projectId: p.id, explicitShare: true }), (e) => e.code === "FORBIDDEN");
  }
});
test("লিংক শুধু দেখার, প্রত্যাহার/ঘূর্ণনে পুরোনো লিংক বন্ধ, ভুল tenant-এ চলে না", async () => {
  const s = svc(); const p = await make(s);
  const first = s.createLink({ ...owner, projectId: p.id, explicitShare: true });
  const seen = s.accessByLink({ tenantId: "t1", token: first.token });
  assert.equal(seen.role, "link_viewer"); assert.equal(seen.ownerId, null); assert.deepEqual(seen.capabilities, []);
  assert.throws(() => s.accessByLink({ tenantId: "t2", token: first.token }), (e) => e.code === "LINK_INVALID");
  const second = s.createLink({ ...owner, projectId: p.id, explicitShare: true });
  assert.throws(() => s.accessByLink({ tenantId: "t1", token: first.token }), (e) => e.code === "LINK_INVALID");
  s.revokeLink({ ...owner, projectId: p.id });
  assert.throws(() => s.accessByLink({ tenantId: "t1", token: second.token }), (e) => e.code === "LINK_INVALID");
  assert.equal(s.getProject({ ...owner, projectId: p.id }).visibility, "private");
});
test("ক্ষতিকর/ছদ্ম ফাইল বাতিল; scanner না থাকলে অযাচাইকৃত ও নামানো বন্ধ, clean হলেই খোলে", async () => {
  const s = svc(); const p = await make(s);
  for (const bad of [
    { fileRef: "f1", fileName: "x.html", mimeType: "text/html", sizeBytes: 10 },
    { fileRef: "f2", fileName: "x.pdf.exe", mimeType: "application/pdf", sizeBytes: 10 },
    { fileRef: "https://evil.example/x.pdf", fileName: "x.pdf", mimeType: "application/pdf", sizeBytes: 10 },
    { fileRef: "f4", fileName: "../x.pdf", mimeType: "application/pdf", sizeBytes: 10 },
    { fileRef: "f5", fileName: "x.svg", mimeType: "image/svg+xml", sizeBytes: 10 },
    { fileRef: "f6", fileName: "x.pdf", mimeType: "application/pdf", sizeBytes: 11 * 1024 * 1024 },
  ]) await assert.rejects(s.addAttachment({ ...owner, projectId: p.id, ...bad }), (e) => e.code === "ATTACHMENT_REJECTED");
  const unverified = await s.addAttachment({ ...owner, projectId: p.id, fileRef: "f7", fileName: "note.pdf", mimeType: "application/pdf", sizeBytes: 10 });
  assert.equal(unverified.scanStatus, "unverified_no_port"); assert.equal(unverified.downloadAllowed, false);

  const scanned = svc({ fileScanner: async ({ fileRef }) => ({ status: fileRef === "bad" ? "infected" : "clean" }) });
  const p2 = await make(scanned);
  await assert.rejects(scanned.addAttachment({ ...owner, projectId: p2.id, fileRef: "bad", fileName: "a.pdf", mimeType: "application/pdf", sizeBytes: 10 }),
    (e) => e.code === "ATTACHMENT_REJECTED");
  const clean = await scanned.addAttachment({ ...owner, projectId: p2.id, fileRef: "good", fileName: "a.pdf", mimeType: "application/pdf", sizeBytes: 10 });
  assert.equal(clean.downloadAllowed, true);
});
test("মালিকের হিসাব বন্ধ হলে সব ভাগ/লিংক প্রত্যাহার ও সংরক্ষণ; আবার খুললেও পুরোনো ভাগ ফেরে না", async () => {
  const s = svc(); const p = await make(s);
  await s.shareProject({ ...owner, projectId: p.id, recipientId: "viewer-1", permission: "view", explicitShare: true });
  const link = s.createLink({ ...owner, projectId: p.id, explicitShare: true });
  assert.deepEqual(s.handleOwnerAccountClosed({ tenantId: "t1", ownerId: "owner-1" }), { affected: 1 });
  assert.throws(() => s.getProject({ tenantId: "t1", actorId: "viewer-1", projectId: p.id }), (e) => e.code === "NOT_FOUND");
  assert.throws(() => s.accessByLink({ tenantId: "t1", token: link.token }), (e) => e.code === "LINK_INVALID");
  assert.equal(s.getProject({ ...owner, projectId: p.id }).status, "archived");
  s.handleOwnerAccountReopened({ tenantId: "t1", ownerId: "owner-1" });
  assert.equal(s.getProject({ ...owner, projectId: p.id }).visibility, "private");
});
test("audit বাংলা+ইংরেজি, তাতে শিরোনাম/নোট নেই; tenant বিচ্ছিন্নতায় audit-ও বন্ধ", async () => {
  const s = svc(); const p = await make(s);
  s.updateProject({ ...owner, projectId: p.id, noteBn: "আরেক গোপন কথা" });
  const audit = s.listAudit({ ...owner, projectId: p.id });
  assert.ok(audit.every((a) => a.messageBn && a.messageEn));
  assert.ok(!JSON.stringify(audit).includes("গোপন"));
  assert.throws(() => s.listAudit({ tenantId: "t2", actorId: "owner-1", projectId: p.id }), (e) => e.code === "NOT_FOUND");
});
test("kill-switch: লেখা/ভাগ বন্ধ থাকলেও দেখা, রপ্তানি ও প্রত্যাহার চলে", async () => {
  const s = svc(); const p = await make(s);
  await s.shareProject({ ...owner, projectId: p.id, recipientId: "viewer-1", permission: "view", explicitShare: true });
  s.setEnabled(false);
  await assert.rejects(make(s), (e) => e.code === "MODULE_DISABLED");
  await assert.rejects(s.shareProject({ ...owner, projectId: p.id, recipientId: "editor-1", permission: "view", explicitShare: true }),
    (e) => e.code === "MODULE_DISABLED");
  assert.equal(s.getProject({ ...owner, projectId: p.id }).id, p.id);
  assert.equal(s.exportProject({ ...owner, projectId: p.id }).project.id, p.id);
  assert.equal(s.revokeShare({ ...owner, projectId: p.id, recipientId: "viewer-1" }).revoked, true);
});
test("version সংঘাতে পুরোনো সম্পাদনা জেতে না; route ত্রুটি বাংলা/ইংরেজিতে আসে", async () => {
  const s = svc(); const p = await make(s);
  s.updateProject({ ...owner, projectId: p.id, noteBn: "নতুন" });
  assert.throws(() => s.updateProject({ ...owner, projectId: p.id, noteBn: "পুরোনো", expectedVersion: p.version }),
    (e) => e.code === "VERSION_CONFLICT");
  const handle = createPersonalProjectRoutes(s);
  const bn = await handle({ method: "GET", path: `/api/me/projects/${p.id}`, context: { tenantId: "t1", actorId: "outsider", locale: "bn" } });
  const en = await handle({ method: "GET", path: `/api/me/projects/${p.id}`, context: { tenantId: "t1", actorId: "outsider", locale: "en" } });
  assert.equal(bn.status, 404); assert.match(bn.body.error.message, /পাওয়া যায়নি/);
  assert.match(en.body.error.message, /not found/);
});
