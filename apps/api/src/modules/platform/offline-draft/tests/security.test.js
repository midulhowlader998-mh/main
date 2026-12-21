import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  createDraftStore, createOfflineDraftService,
} from "../service.js";
import { createOfflineDraftRoutes } from "../routes.js";

const student = { accountId: "stu-1", tenantId: "ten-1", role: "student" };
const otherStudent = { accountId: "stu-2", tenantId: "ten-1", role: "student" };
const otherTenant = { accountId: "stu-1", tenantId: "ten-2", role: "student" };
const admin = { accountId: "adm-1", tenantId: "ten-1", role: "platform_admin" };
let n = 0;
const payload = (over = {}) => ({
  clientDraftId: "draft-1", clientMutationId: `mut-s${++n}`,
  kind: "answer", targetRef: "exam/q1", content: "গোপন উত্তর",
  deviceId: "phone-1", baseVersion: 0, ...over,
});

test("another user sees no drafts, queue or conflicts of the owner", () => {
  const svc = createOfflineDraftService();
  svc.submitForSync(student, payload());
  const r = svc.submitForSync(student, payload({ content: "দ্বন্দ্ব", baseVersion: 0 }));
  for (const intruder of [otherStudent, otherTenant, admin]) {
    const st = svc.status(intruder, { includeContent: true });
    assert.equal(st.totalDrafts, 0);
    assert.equal(st.queue.length, 0);
    assert.equal(st.conflicts.length, 0);
    assert.throws(() => svc.getConflict(intruder, r.conflictId),
      (e) => e.code === "NOT_FOUND");
    assert.throws(() => svc.resolveConflict(intruder,
      { conflictId: r.conflictId, choice: "keep_mine" }),
      (e) => e.code === "NOT_FOUND");
    assert.equal(svc.auditFor(intruder).length, 0);
  }
  // Owner's data untouched by the attempts.
  assert.equal(svc.status(student).openConflicts, 1);
});

test("same clientDraftId in another tenant/user is a separate draft", () => {
  const svc = createOfflineDraftService();
  svc.submitForSync(student, payload({ content: "আমার" }));
  const r = svc.submitForSync(otherTenant, payload({ content: "অন্যের" }));
  assert.equal(r.status, "synced");
  assert.equal(svc.status(student, { includeContent: true }).drafts[0].content, "আমার");
  assert.equal(svc.status(otherTenant, { includeContent: true }).drafts[0].content, "অন্যের");
});

test("unauthenticated and unknown roles are refused", () => {
  const svc = createOfflineDraftService();
  for (const actor of [null, {}, { accountId: "stu-1" },
    { accountId: "stu-1", tenantId: "ten-1", role: "anonymous" },
    { accountId: "stu-1", tenantId: "ten-1", role: "superuser" }]) {
    assert.throws(() => svc.submitForSync(actor, payload()),
      (e) => ["UNAUTHENTICATED", "FORBIDDEN"].includes(e.code));
    assert.throws(() => svc.status(actor),
      (e) => ["UNAUTHENTICATED", "FORBIDDEN"].includes(e.code));
  }
});

test("fake submission through sync path never becomes submitted", async () => {
  const svc = createOfflineDraftService();
  const handle = createOfflineDraftRoutes(svc);
  const res = await handle({ method: "POST", path: "/api/sync/drafts",
    actor: student, body: payload({ submitted: true, status: "submitted",
      ownerId: "stu-2", tenantId: "ten-9", role: "platform_admin" }) });
  assert.equal(res.body.data.isFinalSubmission, false);
  assert.equal(svc.status(otherStudent).totalDrafts, 0);
  assert.equal(svc.status(student).totalDrafts, 1);
  assert.ok(!JSON.stringify(svc.status(student)).includes("submitted\":true"));
});

test("body actor spoofing on resolve cannot resolve another's conflict", async () => {
  const svc = createOfflineDraftService();
  svc.submitForSync(student, payload());
  const r = svc.submitForSync(student, payload({ content: "খ", baseVersion: 0 }));
  const handle = createOfflineDraftRoutes(svc);
  const res = await handle({ method: "POST", path: "/api/sync/drafts/resolve",
    actor: otherStudent,
    body: { conflictId: r.conflictId, choice: "keep_mine",
      ownerId: "stu-1", tenantId: "ten-1" } });
  assert.equal(res.status, 404);
  assert.equal(svc.status(student).openConflicts, 1);
});

test("tampered content in sync path: checksum mismatch, queue untouched", () => {
  const svc = createOfflineDraftService();
  svc.submitForSync(student, payload({ content: "আসল" }));
  assert.throws(() => svc.submitForSync(student,
    payload({ content: "বদলানো", baseVersion: 1, checksum: "a".repeat(64) })),
    (e) => e.code === "CHECKSUM_MISMATCH");
  const st = svc.status(student, { includeContent: true });
  assert.equal(st.drafts[0].content, "আসল");
  assert.equal(st.queue.length, 1);
});

test("shared device: second user cannot list/read/remove first user's drafts", () => {
  const backing = new Map();
  const local = createDraftStore({ backing });
  local.saveLocal(student, payload());
  assert.equal(local.listLocal(otherStudent).length, 0);
  assert.equal(local.listLocal(otherTenant).length, 0);
  assert.throws(() => local.getLocal(otherStudent, "draft-1"),
    (e) => e.code === "NOT_FOUND");
  assert.throws(() => local.removeLocal(otherStudent, "draft-1"),
    (e) => e.code === "NOT_FOUND");
  assert.equal(local.getLocal(student, "draft-1").content, "গোপন উত্তর");
});

test("device store with key keeps ciphertext only in backing", () => {
  const backing = new Map();
  const local = createDraftStore({ backing,
    encryptionKey: "ab".repeat(32) });
  const saved = local.saveLocal(student, payload());
  assert.equal(saved.encryptionAtRest, true);
  assert.ok(!JSON.stringify([...backing.values()]).includes("গোপন"));
  assert.equal(local.getLocal(student, "draft-1").content, "গোপন উত্তর");
});

test("status without includeContent carries no draft content", () => {
  const svc = createOfflineDraftService();
  svc.submitForSync(student, payload());
  assert.ok(!JSON.stringify(svc.status(student)).includes("গোপন"));
});

test("migration: RLS owner+tenant, honest encryption, audit has no content", () => {
  const sql = readFileSync(new URL(
    "../migrations/0001_offline_draft.sql", import.meta.url), "utf8");
  for (const table of ["offline_drafts", "draft_sync_queue",
    "draft_conflicts", "draft_audit_events"]) {
    assert.match(sql, new RegExp(`CREATE TABLE ${table}`));
    assert.match(sql, new RegExp(`ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY`));
    assert.match(sql, new RegExp(`ALTER TABLE ${table} FORCE ROW LEVEL SECURITY`));
  }
  assert.match(sql, /app\.tenant_id/);
  assert.match(sql, /app\.account_id/);
  assert.match(sql, /UNIQUE \(tenant_id, owner_id, client_mutation_id\)/);
  assert.match(sql, /encryption_at_rest AND content_plaintext IS NULL/);
  const auditTable = sql.split("CREATE TABLE draft_audit_events")[1]
    .split("CREATE INDEX")[0];
  assert.ok(!/content_(plaintext|ciphertext)/.test(auditTable));
  const down = readFileSync(new URL(
    "../migrations/0001_offline_draft.down.sql", import.meta.url), "utf8");
  for (const table of ["offline_drafts", "draft_sync_queue",
    "draft_conflicts", "draft_audit_events"])
    assert.match(down, new RegExp(`DROP TABLE IF EXISTS ${table}`));
});
