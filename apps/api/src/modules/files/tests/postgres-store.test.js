import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
// Real packages/db adapter over a recording fake pool: transaction
// framing, withTenant set_config and DbError wrapping are genuine,
// only the server is scripted. No live PostgreSQL is claimed.
import { createPostgresAdapter } from "../../../../../../packages/db/src/index.js";
import { PostgresFilesStore } from "../postgres-store.js";
import { FilesService } from "../service.js";
import { SignedLinks } from "../signed-links.js";
import { DEFAULT_QUOTA } from "../quota.js";

function fakeStore(script) {
  const calls = [];
  const queue = [...script];
  async function query(text, params = []) {
    calls.push({ sql: text, params });
    if (["BEGIN", "COMMIT", "ROLLBACK"].includes(text.trim()) ||
        text.includes("set_config('app.tenant_id'")) {
      return { rows: [], rowCount: 0 };
    }
    const entry = queue.shift();
    assert.ok(entry, `unscripted statement: ${text}`);
    assert.ok(text.includes(entry.match),
      `expected statement containing ${JSON.stringify(entry.match)}, got: ${text}`);
    if (entry.error) throw entry.error;
    return { rows: entry.rows ?? [], rowCount: (entry.rows ?? []).length };
  }
  const pool = {
    query,
    async connect() { return { query, release() {} }; },
    async end() {},
  };
  return { store: new PostgresFilesStore(createPostgresAdapter({ pool })), calls, queue };
}

const AT = "2026-12-20T10:00:00.000Z";
const file = {
  id: "file_1", tenantId: "ten_1", ownerId: "acc_1", visibility: "private",
  filename: "notes.pdf", extension: "pdf", contentType: "application/pdf",
  category: "document", sizeBytes: 1234, sha256: null,
  storageKey: "ten_1/file_1.pdf", status: "pending_upload",
  scanStatus: "pending", scanner: null, scannedAt: null, scanDetail: null,
  declarationHash: "decl_hash",
  uploadExpiresAt: "2026-12-20T11:00:00.000Z",
  createdAt: AT, updatedAt: AT, completedAt: null,
};
const fileRow = {
  id: "file_1", tenant_id: "ten_1", owner_id: "acc_1", visibility: "private",
  filename: "notes.pdf", extension: "pdf", content_type: "application/pdf",
  category: "document", size_bytes: "1234", sha256: null,
  storage_key: "ten_1/file_1.pdf", status: "pending_upload",
  scan_status: "pending", scanner: null, scanned_at: null, scan_detail: null,
  declaration_hash: "decl_hash", idempotency_key: "idem-1",
  upload_expires_at: new Date("2026-12-20T11:00:00.000Z"),
  completed_at: null, created_at: new Date(AT), updated_at: new Date(AT),
};

test("constructor refuses a missing packages/db adapter", () => {
  assert.throws(() => new PostgresFilesStore(null), TypeError);
  assert.throws(() => new PostgresFilesStore({}), TypeError);
});

test("insertFile is SEC-17 owner-scoped idempotent", async () => {
  const { store, calls } = fakeStore([
    { match: "INSERT INTO files_files", rows: [fileRow] },
    { match: "INSERT INTO files_files", rows: [] },
    { match: "FROM files_files", rows: [fileRow] },
  ]);
  const first = await store.insertFile(file, { idempotencyKey: "idem-1" });
  assert.equal(first.created, true);
  assert.deepEqual(first.file, file);
  const replay = await store.insertFile(
    { ...file, id: "file_2" }, { idempotencyKey: "idem-1" });
  assert.equal(replay.created, false);
  assert.equal(replay.file.id, "file_1");
  const insert = calls.find((c) => c.sql.includes("INSERT INTO files_files"));
  assert.match(insert.sql,
    /ON CONFLICT \(tenant_id, owner_id, idempotency_key\)/);
  assert.ok(calls.some((c) => c.sql.includes("set_config('app.tenant_id'") &&
    c.params[0] === "ten_1"));
});

test("saveFile updates tenant-scoped and never rewrites the idempotency key", async () => {
  const { store, calls } = fakeStore([
    { match: "UPDATE files_files", rows: [{ id: "file_1" }] },
    { match: "UPDATE files_files", rows: [] },
  ]);
  await store.saveFile({ ...file, status: "uploaded", completedAt: AT });
  const update = calls.find((c) => c.sql.includes("UPDATE files_files"));
  assert.match(update.sql, /WHERE tenant_id = \$2 AND id = \$1/);
  assert.ok(!update.sql.includes("idempotency_key ="));
  await assert.rejects(store.saveFile(file),
    (err) => err.code === "FILE_NOT_FOUND" && err.statusCode === 404);
});

test("reserveQuota is one conditional update against every limit", async () => {
  const limits = { ...DEFAULT_QUOTA };
  const usageRow = {
    reserved_bytes: "1234", stored_bytes: "0", file_count: 1,
    pending_count: 1, limits,
  };
  const { store, calls } = fakeStore([
    { match: "INSERT INTO files_quota_usage" },
    { match: "UPDATE files_quota_usage SET reserved_bytes", rows: [usageRow] },
    { match: "INSERT INTO files_quota_usage" },
    { match: "UPDATE files_quota_usage SET reserved_bytes", rows: [] },
    { match: "FROM files_quota_usage", rows: [{
      ...usageRow, pending_count: limits.maxPendingUploads,
    }] },
  ]);
  const ok = await store.reserveQuota("ten_1", 1234, limits, AT);
  assert.equal(ok.ok, true);
  assert.equal(ok.usage.reservedBytes, 1234);
  assert.equal(ok.usage.usedBytes, 1234);
  const update = calls.find((c) => c.sql.includes("SET reserved_bytes"));
  assert.match(update.sql, /pending_count \+ 1 <= \$3/);
  assert.match(update.sql, /reserved_bytes \+ stored_bytes \+ \$2 <= \$5/);
  const refused = await store.reserveQuota("ten_1", 1234, limits, AT);
  assert.equal(refused.ok, false);
  assert.equal(refused.exceeded, "pendingUploads");
});

test("consumeLink increments only under cap and unrevoked; revoke-all covers issued", async () => {
  const { store, calls } = fakeStore([
    { match: "INSERT INTO files_link_redemptions", rows: [{ downloads_used: 2 }] },
    { match: "INSERT INTO files_link_redemptions", rows: [] },
    { match: "INSERT INTO files_link_revocations",
      rows: [{ jti: "jti_1" }, { jti: "jti_2" }] },
  ]);
  const used = await store.consumeLink("ten_1",
    { jti: "jti_1", fileId: "file_1", maxDownloads: 3, at: AT });
  assert.deepEqual(used, { downloadsUsed: 2, downloadsRemaining: 1 });
  const consume = calls.find((c) => c.sql.includes("files_link_redemptions"));
  assert.match(consume.sql, /NOT EXISTS \(SELECT 1 FROM files_link_revocations/);
  assert.match(consume.sql, /downloads_used < \$4/);
  assert.equal(await store.consumeLink("ten_1",
    { jti: "jti_1", fileId: "file_1", maxDownloads: 2, at: AT }), null);
  const revoked = await store.revokeAllLinksForFile("ten_1", "file_1",
    { revokedBy: "acc_1", at: AT });
  assert.equal(revoked.revokedCount, 2);
  assert.match(calls.at(-2).sql, /FROM files_issued_links/);
});

test("hydrateSignedLinks restores revocation, redemption and byFile state", async () => {
  const { store } = fakeStore([
    { match: "FROM files_issued_links",
      rows: [{ jti: "jti_1", file_id: "file_1" }] },
    { match: "FROM files_link_revocations",
      rows: [{ jti: "jti_1", revoked_at: new Date(AT) }] },
    { match: "FROM files_link_redemptions",
      rows: [{ jti: "jti_1", downloads_used: 2 }] },
  ]);
  const links = new SignedLinks({ secret: "test-only-signing-secret-0123456789abcdef" });
  await store.hydrateSignedLinks("ten_1", links);
  assert.ok(links.byFile.get("file_1").has("jti_1"));
  assert.equal(links.revoked.get("jti_1"), Math.floor(Date.parse(AT) / 1000));
  assert.equal(links.redemptions.get("jti_1"), 2);
});

test("hydrate rebuilds SEC-17 scope; service sees the file, other tenant does not", async () => {
  const availableRow = {
    ...fileRow, status: "available", scan_status: "clean",
    scanner: "clamav", scanned_at: new Date(AT), completed_at: new Date(AT),
  };
  const { store, queue } = fakeStore([
    { match: "FROM files_files", rows: [availableRow] },
    { match: "FROM files_audit_log", rows: [] },
    { match: "FROM files_quota_usage", rows: [{
      reserved_bytes: "0", stored_bytes: "1234", file_count: 1,
      pending_count: 0, limits: { ...DEFAULT_QUOTA },
    }] },
  ]);
  const hydrated = await store.hydrate("ten_1");
  const scope = JSON.stringify(
    ["ten_1", "account:acc_1", "upload.initiate", "idem-1"]);
  assert.equal(hydrated.idempotency.get(scope), "file_1");
  const quota = await store.hydrateQuota("ten_1");
  assert.equal(quota.usageFor("ten_1").storedBytes, 1234);
  assert.equal(queue.length, 0);
  const service = new FilesService({
    store: hydrated, quota, signingSecret: "test-only-signing-secret-0123456789abcdef",
  });
  const view = service.getFile(
    { tenantId: "ten_1", actorId: "acc_1", fileId: "file_1" });
  assert.equal(view.file.downloadable, true);
  assert.ok(!("storageKey" in view.file));
  assert.throws(() => service.getFile(
    { tenantId: "ten_2", actorId: "acc_1", fileId: "file_1" }),
    (err) => err.code === "FILE_NOT_FOUND");
});

test("kill switch loads flags and refuses unknown flag / missing reason", async () => {
  const { store } = fakeStore([
    { match: "FROM files_kill_switches", rows: [
      { scope: "module", enabled: true }, { scope: "uploads", enabled: false },
    ] },
  ]);
  const killSwitch = await store.loadKillSwitch();
  assert.equal(killSwitch.isEnabled("uploads"), false);
  assert.equal(killSwitch.isEnabled("downloads"), true);
  await assert.rejects(store.setKillSwitch("nope", false, { by: "ops_1", reason: "x" }),
    (err) => err.code === "UNKNOWN_FLAG");
  await assert.rejects(store.setKillSwitch("uploads", false, { by: "ops_1" }),
    (err) => err.code === "REASON_REQUIRED");
});

test("migration 0004 records issued links with tenant RLS", () => {
  const up = readFileSync(new URL(
    "../migrations/0004_files_pg_adapter.sql", import.meta.url), "utf8");
  const down = readFileSync(new URL(
    "../migrations/0004_files_pg_adapter.down.sql", import.meta.url), "utf8");
  assert.match(up, /CREATE TABLE files_issued_links/);
  assert.match(up, /FORCE ROW LEVEL SECURITY/);
  assert.match(down, /DROP TABLE files_issued_links/);
});
