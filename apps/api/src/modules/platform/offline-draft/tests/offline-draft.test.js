import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import {
  createDraftStore, createMemoryOfflineDraftStore,
  createOfflineDraftService, contentHash,
} from "../service.js";
import { createOfflineDraftRoutes, OFFLINE_DRAFT_ROUTES } from "../routes.js";
import { screenForSyncStatus, screenForConflict } from "../screen.js";

const student = { accountId: "stu-1", tenantId: "ten-1", role: "student" };
const teacher = { accountId: "tea-1", tenantId: "ten-1", role: "teacher" };
let n = 0;
const payload = (over = {}) => ({
  clientDraftId: "draft-1", clientMutationId: `mut-${++n}`,
  kind: "answer", targetRef: "exam/q1", content: "আমার উত্তর",
  deviceId: "phone-1", baseVersion: 0, ...over,
});

test("first sync records queue then applies as version 1, never submitted", () => {
  const svc = createOfflineDraftService();
  const r = svc.submitForSync(student, payload());
  assert.equal(r.status, "synced");
  assert.equal(r.serverVersion, 1);
  assert.equal(r.applied, true);
  assert.equal(r.isFinalSubmission, false);
  const st = svc.status(student, { includeContent: true });
  assert.equal(st.drafts[0].content, "আমার উত্তর");
  assert.equal(st.queueCounts.synced, 1);
});

test("queued-only receipt is honest: recorded, not applied, not saved claim", () => {
  const svc = createOfflineDraftService();
  const r = svc.submitForSync(student, payload(), { process: false });
  assert.equal(r.status, "queued");
  assert.equal(r.applied, false);
  assert.equal(svc.status(student).totalDrafts, 0);
  const counts = svc.processQueue(student);
  assert.deepEqual(counts, { attempted: 1, synced: 1, conflict: 0,
    retryable_failed: 0, failed: 0, stillQueued: 0 });
  assert.equal(svc.status(student).drafts[0].version, 1);
});

test("update on current base version applies as next version", () => {
  const svc = createOfflineDraftService();
  svc.submitForSync(student, payload());
  const r = svc.submitForSync(student,
    payload({ content: "সংশোধিত উত্তর", baseVersion: 1 }));
  assert.equal(r.status, "synced");
  assert.equal(r.serverVersion, 2);
});

test("same content again is duplicate: synced without version bump", () => {
  const svc = createOfflineDraftService();
  svc.submitForSync(student, payload());
  const r = svc.submitForSync(student, payload({ baseVersion: 0 }));
  assert.equal(r.status, "synced");
  assert.equal(r.serverVersion, 1);
  assert.equal(svc.status(student).drafts[0].version, 1);
});

test("two devices from same base: second is conflict, server not overwritten", () => {
  const svc = createOfflineDraftService();
  svc.submitForSync(student, payload());
  svc.submitForSync(student, payload({ content: "যন্ত্র ক", baseVersion: 1, deviceId: "phone-1" }));
  const r = svc.submitForSync(student,
    payload({ content: "যন্ত্র খ", baseVersion: 1, deviceId: "tablet-1" }));
  assert.equal(r.status, "conflict");
  assert.ok(r.conflictId);
  const st = svc.status(student, { includeContent: true });
  assert.equal(st.drafts[0].content, "যন্ত্র ক");
  assert.equal(st.drafts[0].version, 2);
  assert.equal(st.openConflicts, 1);
  const c = svc.getConflict(student, r.conflictId);
  assert.equal(c.serverContent, "যন্ত্র ক");
  assert.equal(c.clientContent, "যন্ত্র খ");
});

test("old draft never overwrites newer: stale base becomes conflict", () => {
  const svc = createOfflineDraftService();
  svc.submitForSync(student, payload({ content: "v1" }));
  svc.submitForSync(student, payload({ content: "v2", baseVersion: 1 }));
  svc.submitForSync(student, payload({ content: "v3", baseVersion: 2 }));
  const r = svc.submitForSync(student, payload({ content: "পুরোনো", baseVersion: 1 }));
  assert.equal(r.status, "conflict");
  assert.equal(svc.status(student, { includeContent: true }).drafts[0].content, "v3");
});

test("resolve keep_mine applies client content as new version", () => {
  const svc = createOfflineDraftService();
  svc.submitForSync(student, payload({ content: "সার্ভার" }));
  const r = svc.submitForSync(student, payload({ content: "আমার", baseVersion: 0 }));
  const out = svc.resolveConflict(student, { conflictId: r.conflictId, choice: "keep_mine" });
  assert.equal(out.serverVersion, 2);
  assert.equal(svc.status(student, { includeContent: true }).drafts[0].content, "আমার");
  assert.equal(svc.status(student).openConflicts, 0);
});

test("resolve keep_server keeps server, client revision stays in record", () => {
  const svc = createOfflineDraftService();
  svc.submitForSync(student, payload({ content: "সার্ভার" }));
  const r = svc.submitForSync(student, payload({ content: "আমার", baseVersion: 0 }));
  svc.resolveConflict(student, { conflictId: r.conflictId, choice: "keep_server" });
  assert.equal(svc.status(student, { includeContent: true }).drafts[0].content, "সার্ভার");
  assert.equal(svc.getConflict(student, r.conflictId).clientContent, "আমার");
});

test("resolve keep_both creates separate copy, original untouched", () => {
  const svc = createOfflineDraftService();
  svc.submitForSync(student, payload({ content: "সার্ভার" }));
  const r = svc.submitForSync(student, payload({ content: "আমার", baseVersion: 0 }));
  const out = svc.resolveConflict(student, { conflictId: r.conflictId, choice: "keep_both" });
  const st = svc.status(student, { includeContent: true });
  assert.equal(st.totalDrafts, 2);
  assert.equal(st.drafts.find((d) => d.clientDraftId === out.copyClientDraftId).content, "আমার");
  assert.equal(st.drafts.find((d) => d.clientDraftId === "draft-1").content, "সার্ভার");
});

test("resolve merged applies merged content; empty merged rejected", () => {
  const svc = createOfflineDraftService();
  svc.submitForSync(student, payload({ content: "ক" }));
  const r = svc.submitForSync(student, payload({ content: "খ", baseVersion: 0 }));
  assert.throws(() => svc.resolveConflict(student,
    { conflictId: r.conflictId, choice: "merged", mergedContent: null }),
    (e) => e.code === "VALIDATION_FAILED");
  const out = svc.resolveConflict(student,
    { conflictId: r.conflictId, choice: "merged", mergedContent: "ক+খ" });
  assert.equal(out.serverVersion, 2);
  assert.equal(svc.status(student, { includeContent: true }).drafts[0].content, "ক+খ");
});

test("resolve replay same choice idempotent; different choice rejected", () => {
  const svc = createOfflineDraftService();
  svc.submitForSync(student, payload({ content: "ক" }));
  const r = svc.submitForSync(student, payload({ content: "খ", baseVersion: 0 }));
  svc.resolveConflict(student, { conflictId: r.conflictId, choice: "keep_mine" });
  const again = svc.resolveConflict(student, { conflictId: r.conflictId, choice: "keep_mine" });
  assert.equal(again.replayed, true);
  assert.equal(svc.status(student).drafts[0].version, 2);
  assert.throws(() => svc.resolveConflict(student,
    { conflictId: r.conflictId, choice: "keep_server" }),
    (e) => e.code === "CONFLICT_ALREADY_RESOLVED");
});

test("keep_mine refused when server moved after conflict (no unseen clobber)", () => {
  const svc = createOfflineDraftService();
  svc.submitForSync(student, payload({ content: "v1" }));
  const r = svc.submitForSync(student, payload({ content: "আমার", baseVersion: 0 }));
  svc.submitForSync(student, payload({ content: "v2", baseVersion: 1 }));
  assert.throws(() => svc.resolveConflict(student,
    { conflictId: r.conflictId, choice: "keep_mine" }),
    (e) => e.code === "CONFLICT_STALE");
  assert.equal(svc.status(student).openConflicts, 1);
  const out = svc.resolveConflict(student, { conflictId: r.conflictId, choice: "keep_both" });
  assert.ok(out.copyClientDraftId);
});

test("mutation replay is idempotent; same id different content rejected", () => {
  const svc = createOfflineDraftService();
  const p = payload();
  const first = svc.submitForSync(student, p);
  const replay = svc.submitForSync(student, p);
  assert.equal(replay.replayed, true);
  assert.equal(replay.queueId, first.queueId);
  assert.equal(svc.status(student).queue.length, 1);
  assert.throws(() => svc.submitForSync(student, { ...p, content: "বদলানো" }),
    (e) => e.code === "IDEMPOTENCY_CONFLICT");
});

test("connection drops mid-apply: retryable, not synced; retry succeeds once", () => {
  let failOnce = true;
  const svc = createOfflineDraftService({ applyHook: () => {
    if (failOnce) { failOnce = false; throw new Error("dropped"); } } });
  const r = svc.submitForSync(student, payload());
  assert.equal(r.status, "retryable_failed");
  assert.equal(r.applied, false);
  assert.equal(svc.status(student).totalDrafts, 0);
  const counts = svc.processQueue(student);
  assert.equal(counts.synced, 1);
  assert.equal(svc.status(student).drafts[0].version, 1);
  assert.equal(svc.status(student).queue[0].attempts, 2);
});

test("queue order preserved per draft: later entry waits behind failed one", () => {
  let failures = 1;
  const svc = createOfflineDraftService({ applyHook: () => {
    if (failures-- > 0) throw new Error("dropped"); } });
  const first = svc.submitForSync(student, payload({ content: "প্রথম" }));
  assert.equal(first.status, "retryable_failed");
  const second = svc.submitForSync(student,
    payload({ content: "দ্বিতীয়", baseVersion: 1 }));
  assert.equal(second.status, "queued");
  svc.processQueue(student);
  const st = svc.status(student, { includeContent: true });
  assert.equal(st.drafts[0].content, "দ্বিতীয়");
  assert.equal(st.drafts[0].version, 2);
  assert.equal(st.queueCounts.synced, 2);
});

test("base version ahead of server fails honestly, nothing created", () => {
  const svc = createOfflineDraftService();
  const r = svc.submitForSync(student, payload({ baseVersion: 5 }));
  assert.equal(r.status, "failed");
  assert.equal(r.errorCode, "BASE_VERSION_AHEAD");
  assert.equal(svc.status(student).totalDrafts, 0);
});

test("checksum mismatch rejected before queueing; correct checksum passes", () => {
  const svc = createOfflineDraftService();
  assert.throws(() => svc.submitForSync(student,
    payload({ checksum: "0".repeat(64) })), (e) => e.code === "CHECKSUM_MISMATCH");
  assert.equal(svc.status(student).queue.length, 0);
  const content = "ঠিক লেখা";
  const r = svc.submitForSync(student,
    payload({ content, checksum: contentHash(content) }));
  assert.equal(r.status, "synced");
});

test("client claims of submitted/saved/version are ignored", () => {
  const svc = createOfflineDraftService();
  const r = svc.submitForSync(student, payload(
    { status: "submitted", submitted: true, version: 99, saved: true }),
    { process: false });
  assert.equal(r.status, "queued");
  assert.equal(r.isFinalSubmission, false);
  assert.equal(r.serverVersion, null);
});

test("validation: kind, ids, oversize, identity mismatch", () => {
  const svc = createOfflineDraftService();
  for (const bad of [{ kind: "exam" }, { clientDraftId: "x" },
    { deviceId: "" }, { baseVersion: -1 }, { content: 42 },
    { targetRef: "../secret" }, { content: "অ".repeat(60_000) }])
    assert.throws(() => svc.submitForSync(student, payload(bad)),
      (e) => e.code === "VALIDATION_FAILED", JSON.stringify(Object.keys(bad)));
  svc.submitForSync(student, payload());
  assert.throws(() => svc.submitForSync(student,
    payload({ kind: "comment", baseVersion: 1 })),
    (e) => e.code === "VALIDATION_FAILED");
});

test("empty status is honest zeros, no demo drafts", () => {
  const svc = createOfflineDraftService();
  const st = svc.status(student);
  assert.equal(st.totalDrafts, 0);
  assert.deepEqual(st.drafts, []);
  assert.equal(st.openConflicts, 0);
  assert.equal(st.encryptionAtRest, false);
});

test("audit records queue/apply/conflict/resolve without content", () => {
  const svc = createOfflineDraftService();
  svc.submitForSync(student, payload({ content: "গোপন লেখা" }));
  const r = svc.submitForSync(student, payload({ content: "অন্য", baseVersion: 0 }));
  svc.resolveConflict(student, { conflictId: r.conflictId, choice: "keep_server" });
  const audit = svc.auditFor(student);
  assert.deepEqual(audit.map((a) => a.type),
    ["sync_queued", "sync_applied", "sync_queued", "conflict_created", "conflict_resolved"]);
  assert.ok(!JSON.stringify(audit).includes("গোপন"));
});

test("encryption with key: ciphertext only in store, owner reads plaintext", () => {
  const store = createMemoryOfflineDraftStore();
  const svc = createOfflineDraftService(
    { store, encryptionKey: randomBytes(32).toString("hex") });
  const r = svc.submitForSync(student, payload({ content: "গোপন উত্তর" }));
  assert.equal(r.encryptionAtRest, true);
  assert.ok(!JSON.stringify([...store.drafts.values()]).includes("গোপন"));
  assert.ok(!JSON.stringify(store.queue).includes("গোপন"));
  assert.equal(svc.status(student, { includeContent: true }).drafts[0].content, "গোপন উত্তর");
});

test("without key encryption is honestly reported false; bad key rejected", () => {
  const svc = createOfflineDraftService();
  assert.equal(svc.encryptionAtRest, false);
  assert.equal(svc.submitForSync(student, payload()).encryptionAtRest, false);
  assert.throws(() => createOfflineDraftService({ encryptionKey: "short" }),
    (e) => e.code === "VALIDATION_FAILED");
});

// ---- DraftStore (device) ----
test("device draft survives offline and only receipt moves its status", () => {
  const local = createDraftStore();
  const saved = local.saveLocal(student, payload());
  assert.equal(saved.localStatus, "local_only");
  local.markSyncOutcome(student, "draft-1", { status: "queued" });
  assert.equal(local.getLocal(student, "draft-1").localStatus, "queued");
  local.markSyncOutcome(student, "draft-1", { status: "retryable_failed" });
  assert.equal(local.getLocal(student, "draft-1").content, "আমার উত্তর");
  local.markSyncOutcome(student, "draft-1", { status: "synced", serverVersion: 1 });
  const after = local.getLocal(student, "draft-1");
  assert.equal(after.localStatus, "synced");
  assert.equal(after.baseVersion, 1);
  assert.equal(after.isFinalSubmission, false);
});

test("device storage full: new save rejected, existing drafts preserved", () => {
  const local = createDraftStore({ maxBytes: 30, maxDrafts: 10 });
  local.saveLocal(student, payload({ content: "1234567890" }));
  assert.throws(() => local.saveLocal(student,
    payload({ clientDraftId: "draft-2", content: "x".repeat(25) })),
    (e) => e.code === "STORAGE_FULL");
  assert.equal(local.listLocal(student).length, 1);
  assert.equal(local.getLocal(student, "draft-1").content, "1234567890");
  // Growing an existing draft past quota preserves the old version.
  assert.throws(() => local.saveLocal(student, payload({ content: "y".repeat(31) })),
    (e) => e.code === "STORAGE_FULL");
  assert.equal(local.getLocal(student, "draft-1").content, "1234567890");
});

test("device draft-count cap is enforced honestly", () => {
  const local = createDraftStore({ maxDrafts: 1 });
  local.saveLocal(student, payload());
  assert.throws(() => local.saveLocal(student, payload({ clientDraftId: "draft-2" })),
    (e) => e.code === "STORAGE_FULL");
});

// ---- Routes + screen ----
test("routes: POST synced 200, status carries bn screen, resolve works", async () => {
  const svc = createOfflineDraftService();
  const handle = createOfflineDraftRoutes(svc);
  assert.equal(OFFLINE_DRAFT_ROUTES.length, 3);
  const post = await handle({ method: "POST", path: "/api/sync/drafts",
    actor: student, body: payload() });
  assert.equal(post.status, 200);
  assert.equal(post.body.data.status, "synced");
  const conflictPost = await handle({ method: "POST", path: "/api/sync/drafts",
    actor: student, body: payload({ content: "দ্বন্দ্ব", baseVersion: 0 }) });
  assert.equal(conflictPost.status, 409);
  const status = await handle({ method: "GET",
    path: "/api/sync/drafts/status", actor: student, query: {} });
  assert.equal(status.status, 200);
  assert.equal(status.body.screen.rows[0].state, "conflict");
  assert.match(status.body.screen.rows[0].label, /দ্বন্দ্ব/);
  const resolved = await handle({ method: "POST",
    path: "/api/sync/drafts/resolve", actor: student,
    body: { conflictId: conflictPost.body.data.conflictId, choice: "keep_server" } });
  assert.equal(resolved.status, 200);
  assert.equal(resolved.body.data.isFinalSubmission, false);
});

test("routes: retryable sync answers 202, never a saved claim", async () => {
  const svc = createOfflineDraftService(
    { applyHook: () => { throw new Error("down"); } });
  const handle = createOfflineDraftRoutes(svc);
  const res = await handle({ method: "POST", path: "/api/sync/drafts",
    actor: student, body: payload({ submitted: true, status: "saved" }) });
  assert.equal(res.status, 202);
  assert.equal(res.body.data.status, "retryable_failed");
  assert.equal(res.body.data.applied, false);
});

test("routes: unknown path 404, wrong method 405, bn+en errors", async () => {
  const handle = createOfflineDraftRoutes(createOfflineDraftService());
  const nf = await handle({ method: "GET", path: "/api/sync/nope", actor: student });
  assert.equal(nf.status, 404);
  assert.ok(nf.body.error.message.bn && nf.body.error.message.en);
  const mm = await handle({ method: "DELETE", path: "/api/sync/drafts", actor: student });
  assert.equal(mm.status, 405);
});

test("screen: queued row without server draft shows unsynced in bn and en", () => {
  const svc = createOfflineDraftService();
  svc.submitForSync(student, payload(), { process: false });
  const st = svc.status(student);
  const bn = screenForSyncStatus(st, "bn");
  assert.equal(bn.rows[0].state, "queued");
  assert.match(bn.rows[0].label, /এখনো মেলেনি/);
  const en = screenForSyncStatus(st, "en");
  assert.match(en.rows[0].label, /not synced yet/);
  assert.equal(en.encryptionAtRest, false);
  assert.match(en.encryptionNote.en, /not enabled/);
});

test("screen: empty state honest, synced label says not submitted", () => {
  const empty = screenForSyncStatus(createOfflineDraftService().status(student), "bn");
  assert.equal(empty.empty, true);
  assert.equal(empty.demoData, false);
  const svc = createOfflineDraftService();
  svc.submitForSync(teacher, payload({ kind: "comment", content: "মন্তব্য" }));
  const screen = screenForSyncStatus(svc.status(teacher), "en");
  assert.equal(screen.rows[0].state, "synced");
  assert.match(screen.rows[0].label, /not a final submission/);
});

test("conflict screen: both previews, four choices, no silent delete", () => {
  const svc = createOfflineDraftService();
  svc.submitForSync(student, payload({ content: "সার্ভার লেখা" }));
  const r = svc.submitForSync(student, payload({ content: "আমার লেখা", baseVersion: 0 }));
  const screen = screenForConflict(svc.getConflict(student, r.conflictId), "bn");
  assert.equal(screen.serverPreview, "সার্ভার লেখা");
  assert.equal(screen.clientPreview, "আমার লেখা");
  assert.equal(screen.choices.length, 4);
  assert.equal(screen.silentDelete, false);
  assert.ok(screen.choices.every((c) => c.labels.bn && c.labels.en));
  assert.ok(screen.choices.every((c) => c.touchTargetMinPx >= 44));
});

test("conflict screen truncates long previews with full-text flag", () => {
  const screen = screenForConflict({ conflictId: "c1", clientDraftId: "d1",
    serverContent: "ক".repeat(500), clientContent: "খ" }, "en");
  assert.equal(screen.truncated, true);
  assert.equal(screen.fullTextAvailable, true);
  assert.ok(screen.serverPreview.length <= 240);
});
