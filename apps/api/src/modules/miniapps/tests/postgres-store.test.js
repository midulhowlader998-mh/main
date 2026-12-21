import { test } from "node:test";
import assert from "node:assert/strict";
// Real packages/db adapter over a recording fake pool. No live
// PostgreSQL is claimed.
import { createPostgresAdapter } from "../../../../../../packages/db/src/index.js";
import { PostgresMiniAppsStore } from "../postgres-store.js";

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
  return { store: new PostgresMiniAppsStore(createPostgresAdapter({ pool })), calls, queue };
}

const AT = "2026-12-20T10:00:00.000Z";
const manifest = {
  slug: "study-timer", name: "Study Timer", description: "A focus timer app",
  version: "1.0.0", entryUrl: "https://apps.example.com/timer",
  category: "education", scopes: ["storage.read", "storage.write"],
  optionalScopes: ["user.email.read"],
  privacyPolicyUrl: "https://apps.example.com/privacy",
};
const draft = { manifest, status: "draft", createdAt: AT, review: null };
const versionRow = (status, extra = {}) => ({
  slug: "study-timer", version: "1.0.0", status, manifest,
  review: null, yank: null, created_at: new Date(AT), ...extra,
});

test("constructor refuses a missing packages/db adapter", () => {
  assert.throws(() => new PostgresMiniAppsStore(null), TypeError);
  assert.throws(() => new PostgresMiniAppsStore({}), TypeError);
});

test("createApp inserts app + draft version atomically; non-draft refused", async () => {
  const { store, calls } = fakeStore([
    { match: "INSERT INTO miniapps_apps" },
    { match: "INSERT INTO miniapps_versions" },
  ]);
  assert.deepEqual(await store.createApp("pub-1", draft),
    { slug: "study-timer", publisherId: "pub-1", currentVersion: null });
  assert.equal(calls.at(-1).sql, "COMMIT");
  const empty = fakeStore([]);
  await assert.rejects(
    empty.store.insertVersion({ ...draft, status: "published" }),
    (err) => err.code === "INVALID_TRANSITION");
});

test("review transitions are conditional; publish sets current atomically", async () => {
  const review = { reviewerId: "ops-1", decision: "approved", reason: null,
    at: AT, addedScopes: [] };
  const { store } = fakeStore([
    { match: "UPDATE miniapps_versions SET status = 'submitted'",
      rows: [versionRow("submitted")] },
    { match: "UPDATE miniapps_versions SET status = $4",
      rows: [versionRow("approved", { review })] },
    { match: "UPDATE miniapps_versions SET status = 'published'",
      rows: [versionRow("published", { review })] },
    { match: "UPDATE miniapps_apps SET current_version" },
    { match: "UPDATE miniapps_versions SET status = 'published'", rows: [] },
  ]);
  assert.equal((await store.submitForReview("study-timer", "1.0.0")).status, "submitted");
  assert.equal((await store.reviewVersion("study-timer", "1.0.0", review)).review.decision, "approved");
  assert.equal((await store.publishVersion("study-timer", "1.0.0")).status, "published");
  await assert.rejects(store.publishVersion("study-timer", "1.0.0"),
    (err) => err.code === "INVALID_TRANSITION");
});

test("saveInstall runs in tenant RLS context and appends consent", async () => {
  const record = {
    tenantId: "tenant-1", userId: "user-1", slug: "study-timer",
    scope: "user", installedAt: AT, status: "active", version: "1.0.0",
    grantedScopes: ["storage.read", "storage.write"], installedBy: "user-1",
    uninstalledAt: null,
    consentHistory: [{ at: AT, version: "1.0.0",
      grantedScopes: ["storage.read", "storage.write"], sensitiveScopes: [] }],
  };
  const { store, calls } = fakeStore([
    { match: "INSERT INTO miniapps_installs", rows: [{
      tenant_id: "tenant-1", user_id: "user-1", slug: "study-timer",
      version: "1.0.0", status: "active",
      granted_scopes: record.grantedScopes, installed_by: "user-1",
      installed_at: new Date(AT), uninstalled_at: null }] },
    { match: "INSERT INTO miniapps_consent_history" },
  ]);
  const saved = await store.saveInstall(record, { consent: record.consentHistory[0] });
  assert.match(calls[1].sql, /set_config\('app\.tenant_id'/);
  assert.deepEqual(calls[1].params, ["tenant-1"]);
  assert.equal(saved.scope, "user");
  assert.match(calls.find((c) => c.sql.includes("miniapps_installs")).sql,
    /ON CONFLICT \(tenant_id, user_id, slug\) WHERE user_id IS NOT NULL/);
});

test("hydrate rebuilds registry + installs; launch gate and tenant isolation hold", async () => {
  const review = { reviewerId: "ops-1", decision: "approved", reason: null,
    at: AT, addedScopes: [] };
  const { store, queue } = fakeStore([
    { match: "FROM miniapps_apps ORDER BY", rows: [{
      slug: "study-timer", publisher_id: "pub-1", current_version: "1.0.0",
      killed_at: null, killed_by: null, kill_reason: null,
      created_at: new Date(AT) }] },
    { match: "FROM miniapps_versions ORDER BY",
      rows: [versionRow("published", { review })] },
    { match: "FROM miniapps_audit_log ORDER BY", rows: [{
      actor_id: "pub-1", action: "version.published", slug: "study-timer",
      detail: { version: "1.0.0" }, created_at: new Date(AT) }] },
    { match: "FROM miniapps_platform_kill_switch", rows: [{
      killed: false, actor_id: null, reason: null, changed_at: new Date(AT) }] },
    { match: "FROM miniapps_installs ORDER BY", rows: [{
      tenant_id: "tenant-1", user_id: "user-1", slug: "study-timer",
      version: "1.0.0", status: "active",
      granted_scopes: ["storage.read", "storage.write"],
      installed_by: "user-1", installed_at: new Date(AT),
      uninstalled_at: null }] },
    { match: "FROM miniapps_consent_history ORDER BY", rows: [{
      tenant_id: "tenant-1", user_id: "user-1", slug: "study-timer",
      version: "1.0.0", granted_scopes: ["storage.read", "storage.write"],
      sensitive_scopes: [], consented_at: new Date(AT) }] },
  ]);
  const { registry, installs } = await store.hydrate();
  assert.equal(queue.length, 0);
  assert.equal(registry.listPublished().length, 1);
  assert.deepEqual(registry.apps.get("study-timer").publishedHistory, ["1.0.0"]);
  const launch = installs.launch(
    { tenantId: "tenant-1", userId: "user-1", slug: "study-timer" });
  assert.equal(launch.entryUrl, manifest.entryUrl);
  // Another tenant has no install: launch denied, never assumed.
  assert.throws(() => installs.launch(
    { tenantId: "tenant-2", userId: "user-1", slug: "study-timer" }),
  (err) => err.code === "LAUNCH_DENIED");
  assert.equal(
    installs.getInstall({ tenantId: "tenant-1", userId: "user-1", slug: "study-timer" })
      .consentHistory.length, 1);
});

test("Wave 29 audit split: platform entry tenant_id NULL plain, tenant entry scoped", async () => {
  const { store, calls } = fakeStore([
    { match: "INSERT INTO miniapps_audit_log" },
    { match: "INSERT INTO miniapps_audit_log" },
  ]);
  await store.insertAudit({ at: AT, actorId: "pub-1",
    action: "version.published", slug: "study-timer",
    version: "1.0.0" });
  await store.insertAudit({ at: AT, actorId: "admin-1",
    action: "install.created", slug: "study-timer",
    tenantId: "tenant-1" });
  const inserts = calls.filter((c) =>
    c.sql.includes("INSERT INTO miniapps_audit_log"));
  assert.equal(inserts.length, 2);
  assert.match(inserts[0].sql, /tenant_id/);
  assert.equal(inserts[0].params[3], null,
    "platform audit row carries tenant_id NULL");
  assert.equal(inserts[1].params[3], "tenant-1");
  const contexts = calls
    .filter((c) => c.sql.includes("set_config('app.tenant_id'"))
    .map((c) => c.params[0]);
  assert.deepEqual(contexts, ["tenant-1"],
    "only the tenant audit entry ran withTenant");
});
