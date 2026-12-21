/**
 * Wave 26 Dev3: terms version admin routes + DB write-back.
 *
 * HTTP E2E through the wired app: no permission -> 403 (member),
 * platform_ops can list (audit.read) but not publish
 * (platform.terms.manage is super-admin only), placeholder can
 * neither be created nor turned real, hash mismatch refuses with
 * nothing changed, ops registers + makes a real version effective,
 * placeholder acceptance then requires re-consent and the
 * readiness terms gate flips. Write-back failure rolls back.
 *
 * DB proof uses a stateful fake pool/adapter (no live PostgreSQL
 * in this workspace — statement shapes and row state only, no
 * claim about a real server): hydrate from platform_terms_* rows,
 * admin change writes version rows back in one transaction
 * (retired before effective), re-hydrate sees the new state.
 * No legal text is invented: content below is a test fixture the
 * "operator" supplies and the registry only hashes to verify.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createWiredApp } from "../wiring.js";
import { createPostgresWiring } from "../postgres-wiring.js";
import {
  TermsRegistry, createDefaultTermsRegistry, hashTermsContent,
} from "../terms-registry.js";
import { IdentityService } from "../../modules/identity/service.ts";
import { InMemoryIdentityRepository }
  from "../../modules/identity/memory-repository.ts";
import { PostgresIdentityRepository }
  from "../../modules/identity/postgres-repository.ts";

const CONTENT = "operator-approved terms text (test fixture)";
const HASH = hashTermsContent(CONTENT);
const PASSWORD = "correct-horse-9";

class Client {
  constructor(base) { this.base = base; this.cookies = new Map(); }
  async req(method, path, body) {
    const headers = {};
    if (this.cookies.size) {
      headers.cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
    }
    if (!["GET", "HEAD"].includes(method)) {
      const token = [...this.cookies].find(([k]) => k.endsWith("csrf"))?.[1];
      if (token) headers["x-csrf-token"] = token;
    }
    if (body !== undefined) headers["content-type"] = "application/json";
    const res = await fetch(`${this.base}${path}`, {
      method, headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    for (const setCookie of res.headers.getSetCookie()) {
      const [pair] = setCookie.split(";");
      const eq = pair.indexOf("=");
      const name = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1).trim();
      if (value === "" || /max-age=0/i.test(setCookie)) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
    const json = await res.json().catch(() => null);
    return { status: res.status, json, data: json?.data, error: json?.error };
  }
  get(path) { return this.req("GET", path); }
  post(path, body = {}) { return this.req("POST", path, body); }
}

async function makeUser(base, handle, termsVersion = "v1") {
  const client = new Client(base);
  const registered = await client.post("/api/v1/auth/register", {
    email: `${handle}@example.com`, handle, displayName: handle,
    password: PASSWORD, dateOfBirth: "2000-01-15",
    termsAccepted: true, termsVersion,
  });
  assert.equal(registered.status, 202, JSON.stringify(registered.json));
  const login = await client.post("/api/v1/auth/login", {
    email: `${handle}@example.com`, password: PASSWORD,
  });
  assert.equal(login.status, 200, JSON.stringify(login.json));
  return { client, accountId: login.data.accountId, registered };
}

const VERSIONS = "/api/v1/identity/terms/versions";

test("terms admin HTTP: gate, placeholder immutable, mismatch refuses, publish flips re-consent + readiness", async () => {
  const app = await createWiredApp({ loadModuleCode: false, rateLimit: false });
  const { port } = await app.start(0);
  const base = `http://127.0.0.1:${port}`;
  try {
    const member = await makeUser(base, "ta_member");
    const staff = await makeUser(base, "ta_lead");
    const ops = await makeUser(base, "ta_person");
    app.services.rbac.bootstrapPlatformSuperAdmin(ops.accountId,
      { by: "host", reason: "terms admin test operator" });
    app.services.rbac.assignRole(ops.accountId, {
      userId: staff.accountId, roleCode: "platform_ops",
      reason: "terms admin test staff",
    });

    // Gate: anon 401, member 403 everywhere, platform_ops lists
    // (audit.read) but cannot publish (no platform.terms.manage).
    assert.equal((await new Client(base).get(VERSIONS)).status, 401);
    assert.equal((await member.client.get(VERSIONS)).status, 403);
    assert.equal((await member.client.post(VERSIONS, {
      version: "v2", contentRef: "docs/legal/terms-v2",
      contentHash: HASH, content: CONTENT,
    })).status, 403);
    assert.equal((await member.client.post(`${VERSIONS}/v2/effective`,
      { content: CONTENT })).status, 403);
    assert.equal((await staff.client.get(VERSIONS)).status, 200,
      "platform_ops holds platform.audit.read");
    const staffWrite = await staff.client.post(VERSIONS, {
      version: "v2", contentRef: "docs/legal/terms-v2",
      contentHash: HASH, content: CONTENT,
    });
    assert.equal(staffWrite.status, 403, JSON.stringify(staffWrite.json));
    assert.equal(staffWrite.error.details.permission, "platform.terms.manage");

    // Status: v1 placeholder effective, readiness gate red.
    const before = await ops.client.get(VERSIONS);
    assert.equal(before.status, 200, JSON.stringify(before.json));
    assert.equal(before.data.versions.length, 1);
    assert.equal(before.data.current.version, "v1");
    assert.equal(before.data.current.placeholder, true);
    assert.equal(before.data.current.consentKind, "placeholder-consent");
    assert.equal(before.data.readiness.ok, false);
    assert.deepEqual(before.data.acceptedVersions, ["v1"]);
    const readyBefore = await (await fetch(`${base}/health/ready`)).json();
    assert.deepEqual(readyBefore.data.checks.terms, { ok: false });

    // Placeholder cannot be created here, nor v1 turned real.
    assert.equal((await ops.client.post(VERSIONS, { version: "v2" })).status,
      400, "admin register requires contentRef + contentHash");
    assert.equal((await ops.client.post(VERSIONS, {
      version: "v2", placeholder: true,
      contentRef: "docs/legal/terms-v2", contentHash: HASH, content: CONTENT,
    })).status, 400);
    const flipV1 = await ops.client.post(VERSIONS, {
      version: "v1", contentRef: "docs/legal/terms-v1",
      contentHash: HASH, content: CONTENT,
    });
    assert.equal(flipV1.status, 409, JSON.stringify(flipV1.json));
    assert.equal(flipV1.error.code, "TERMS_CONFLICT");
    assert.equal(flipV1.error.details.reason, "TERMS_VERSION_EXISTS");

    // Hash mismatch at register: 422, nothing registered.
    const mismatch = await ops.client.post(VERSIONS, {
      version: "v2", contentRef: "docs/legal/terms-v2",
      contentHash: hashTermsContent("some other text"), content: CONTENT,
    });
    assert.equal(mismatch.status, 422, JSON.stringify(mismatch.json));
    assert.equal(mismatch.error.code, "TERMS_CONTENT_REJECTED");
    assert.equal(mismatch.error.details.reason, "TERMS_CONTENT_HASH_MISMATCH");
    assert.equal((await ops.client.get(VERSIONS)).data.versions.length, 1);

    // Register real v2 (hash pinned, content not yet supplied).
    const registered = await ops.client.post(VERSIONS, {
      version: "v2", contentRef: "docs/legal/terms-v2", contentHash: HASH,
    });
    assert.equal(registered.status, 201, JSON.stringify(registered.json));
    assert.equal(registered.data.status, "draft");
    assert.equal(registered.data.placeholder, false);
    assert.equal(registered.data.contentVerified, false);
    assert.equal(registered.data.consentKind, "terms-consent");
    assert.equal((await ops.client.post(VERSIONS, {
      version: "v2", contentRef: "docs/legal/terms-v2",
      contentHash: HASH, content: CONTENT,
    })).status, 409, "duplicate version refused");

    // Effective refuses unverified, wrong content, placeholder grace.
    const unverified = await ops.client.post(`${VERSIONS}/v2/effective`, {});
    assert.equal(unverified.status, 422);
    assert.equal(unverified.error.details.reason, "TERMS_CONTENT_UNVERIFIED");
    const wrong = await ops.client.post(`${VERSIONS}/v2/effective`,
      { content: "tampered text" });
    assert.equal(wrong.status, 422);
    assert.equal(wrong.error.details.reason, "TERMS_CONTENT_HASH_MISMATCH");
    const grace = await ops.client.post(`${VERSIONS}/v2/effective`, {
      content: CONTENT, acceptPreviousUntil: "2027-01-20T00:00:00.000Z",
    });
    assert.equal(grace.status, 409, JSON.stringify(grace.json));
    assert.equal(grace.error.details.reason, "TERMS_PLACEHOLDER_GRACE_REFUSED");
    assert.equal((await ops.client.get(VERSIONS)).data.current.version, "v1",
      "every refusal leaves v1 effective");
    assert.equal((await ops.client.post(`${VERSIONS}/v9/effective`,
      { content: CONTENT })).status, 404, "unknown version");

    // Publish: verified content makes v2 effective.
    const published = await ops.client.post(`${VERSIONS}/v2/effective`,
      { content: CONTENT });
    assert.equal(published.status, 200, JSON.stringify(published.json));
    assert.equal(published.data.current.version, "v2");
    assert.equal(published.data.current.contentVerified, true);
    assert.deepEqual(published.data.acceptedVersions, ["v2"]);
    assert.equal(published.data.readiness.ok, true);
    const readyAfter = await (await fetch(`${base}/health/ready`)).json();
    assert.deepEqual(readyAfter.data.checks.terms, { ok: true },
      "readiness flips without restart");
    assert.equal((await ops.client.post(`${VERSIONS}/v1/effective`, {})).status,
      409, "retired placeholder cannot come back");

    // Existing placeholder acceptance no longer counts.
    const me = await member.client.get("/api/v1/identity/terms/me");
    assert.equal(me.data.currentVersion, "v2");
    assert.equal(me.data.acceptedVersion, "v1");
    assert.equal(me.data.acceptedConsentKind, "placeholder-consent");
    assert.equal(me.data.hasAcceptedCurrent, false);
    assert.equal(me.data.requiresReconsent, true);
    assert.equal((await member.client.post("/api/v1/identity/terms/accept",
      { termsVersion: "v1" })).status, 400,
      "placeholder version no longer acceptable");
    const accepted = await member.client.post("/api/v1/identity/terms/accept",
      { termsVersion: "v2" });
    assert.equal(accepted.status, 200, JSON.stringify(accepted.json));
    assert.equal(accepted.data.consentKind, "terms-consent");
    assert.equal(accepted.data.contentHash, HASH);
    assert.equal((await member.client.get("/api/v1/identity/terms/me"))
      .data.requiresReconsent, false);

    // New registrations must name v2 now.
    const stale = await new Client(base).post("/api/v1/auth/register", {
      email: "ta_stale@example.com", handle: "ta_stale",
      displayName: "Stale", password: PASSWORD,
      dateOfBirth: "2000-01-15", termsAccepted: true, termsVersion: "v1",
    });
    assert.equal(stale.status, 400, JSON.stringify(stale.json));
    const fresh = await makeUser(base, "ta_fresh", "v2");
    assert.equal(fresh.registered.data.terms.consentKind, "terms-consent");
    assert.equal(fresh.registered.data.terms.placeholder, false);
  } finally {
    await app.close();
  }
});

test("terms admin write-back failure rolls the registry back (no fake publish)", async () => {
  const registry = createDefaultTermsRegistry();
  let failWriteBack = true;
  const app = await createWiredApp({
    loadModuleCode: false, rateLimit: false,
    identityDeps: {
      termsRegistry: registry,
      onTermsVersionsChange: async () => {
        if (failWriteBack) throw new Error("simulated durable write failure");
      },
    },
  });
  const { port } = await app.start(0);
  const base = `http://127.0.0.1:${port}`;
  try {
    const ops = await makeUser(base, "ta_rb_person");
    app.services.rbac.bootstrapPlatformSuperAdmin(ops.accountId,
      { by: "host", reason: "terms rollback test operator" });
    const refused = await ops.client.post(VERSIONS, {
      version: "v2", contentRef: "docs/legal/terms-v2",
      contentHash: HASH, content: CONTENT,
    });
    assert.equal(refused.status, 500, JSON.stringify(refused.json));
    const list = await ops.client.get(VERSIONS);
    assert.equal(list.data.versions.length, 1,
      "failed write-back leaves no v2 behind");
    assert.equal(list.data.current.version, "v1");
    failWriteBack = false;
    const ok = await ops.client.post(VERSIONS, {
      version: "v2", contentRef: "docs/legal/terms-v2",
      contentHash: HASH, content: CONTENT,
    });
    assert.equal(ok.status, 201, JSON.stringify(ok.json));
    assert.equal((await ops.client.get(VERSIONS)).data.versions.length, 2);
  } finally {
    await app.close();
  }
});

/**
 * Stateful fake for the identity PG adapter port: platform_terms_*
 * rows in Maps, transaction = snapshot/restore, acceptance insert
 * enforces the version FK, one-effective enforced like the partial
 * unique index. `legacyShape` simulates pre-0006 (42703 on hash
 * columns); `failEffectiveVersion` simulates a mid-sync DB failure.
 */
function fakeTermsDb({ legacyShape = false } = {}) {
  const state = {
    versions: new Map(), acceptances: [], upsertOrder: [],
    failEffectiveVersion: null, transactions: 0,
  };
  const seedV1 = {
    version: "v1", status: "effective", content_ref: null,
    content_hash: null, content_verified: false, placeholder: true,
    effective_from: "2026-12-20T00:00:00.000Z", accepted_until: null,
    registered_at: "2026-12-20T00:00:00.000Z", retired_at: null,
  };
  state.versions.set("v1", { ...seedV1 });

  async function query(text, params = []) {
    const sql = text.trim();
    if (legacyShape && sql.includes("content_hash")) {
      const err = new Error("column content_hash does not exist (simulated)");
      err.code = "42703";
      throw err;
    }
    if (sql.startsWith("INSERT INTO platform_terms_versions")) {
      const withHash = sql.includes("content_hash");
      const row = withHash
        ? { version: params[0], status: params[1], content_ref: params[2],
            content_hash: params[3], content_verified: params[4],
            placeholder: params[5], effective_from: params[6],
            accepted_until: params[7], registered_at: params[8],
            retired_at: params[9] }
        : { version: params[0], status: params[1], content_ref: params[2],
            content_hash: null, content_verified: false,
            placeholder: params[3], effective_from: params[4],
            accepted_until: params[5], registered_at: params[6],
            retired_at: params[7] };
      if (state.failEffectiveVersion === row.version &&
          row.status === "effective") {
        const err = new Error("simulated mid-sync failure");
        err.code = "57P01";
        throw err;
      }
      for (const other of state.versions.values()) {
        if (other.version !== row.version &&
            other.status === "effective" && row.status === "effective") {
          const err = new Error("duplicate key: one effective (simulated)");
          err.code = "23505";
          throw err;
        }
      }
      const existing = state.versions.get(row.version);
      state.versions.set(row.version,
        { ...row, registered_at: existing?.registered_at ?? row.registered_at });
      state.upsertOrder.push(`${row.version}:${row.status}`);
      return { rows: [], rowCount: 1 };
    }
    if (sql.includes("FROM platform_terms_versions")) {
      return { rows: [...state.versions.values()].map((r) => ({ ...r })),
        rowCount: state.versions.size };
    }
    if (sql.startsWith("INSERT INTO platform_terms_acceptances")) {
      const withHash = sql.includes("consent_kind");
      const record = withHash
        ? { account_id: params[0], version: params[1],
            accepted_at: params[2], source: params[3],
            placeholder: params[4], consent_kind: params[5],
            content_hash: params[6] }
        : { account_id: params[0], version: params[1],
            accepted_at: params[2], source: params[3],
            placeholder: params[4], consent_kind: null, content_hash: null };
      if (!state.versions.has(record.version)) {
        const err = new Error("FK violation: version row missing (simulated)");
        err.code = "23503";
        throw err;
      }
      state.acceptances.push(record);
      return { rows: [], rowCount: 1 };
    }
    if (sql.includes("FROM platform_terms_acceptances")) {
      return { rows: state.acceptances.map((r) => ({ ...r })),
        rowCount: state.acceptances.length };
    }
    throw new Error(`fakeTermsDb: unexpected SQL: ${sql.slice(0, 80)}`);
  }

  const db = {
    query,
    async transaction(fn) {
      state.transactions += 1;
      const versions = new Map(
        [...state.versions].map(([k, v]) => [k, { ...v }]));
      const acceptances = state.acceptances.map((r) => ({ ...r }));
      const order = [...state.upsertOrder];
      try {
        return await fn(db);
      } catch (err) {
        state.versions = versions;
        state.acceptances = acceptances;
        state.upsertOrder = order;
        throw err;
      }
    },
  };
  return { db, state };
}

test("DB mode: hydrate, admin write-back in one tx, re-hydrate, acceptance FK", async () => {
  const { db, state } = fakeTermsDb();
  const repo = new PostgresIdentityRepository(db);

  // Hydrate exactly like postgres-wiring does.
  const snapshot = await repo.loadTermsSnapshot();
  const registry = new TermsRegistry();
  registry.restore(snapshot);
  assert.equal(registry.currentVersion().version, "v1");
  assert.equal(registry.currentVersion().placeholder, true);
  assert.equal(registry.readiness().ok, false);

  const service = new IdentityService({
    repo: new InMemoryIdentityRepository(),
    termsRegistry: registry,
    onTermsVersionsChange: (versions) => repo.syncTermsVersions(versions),
    onTermsAcceptance: (record) => repo.insertTermsAcceptance(record),
  });

  // Register writes the v2 row back (and re-syncs v1) before success.
  const draft = await service.registerTermsVersion({
    version: "v2", contentRef: "docs/legal/terms-v2",
    contentHash: HASH, content: CONTENT,
  });
  assert.equal(draft.status, "draft");
  assert.equal(state.versions.get("v2").status, "draft");
  assert.equal(state.versions.get("v2").content_hash, HASH);
  assert.equal(state.versions.get("v2").content_verified, true);
  assert.equal(state.versions.get("v2").placeholder, false);
  assert.equal(state.versions.get("v1").status, "effective");

  // Mid-sync DB failure: transaction rolls back AND the in-memory
  // registry rolls back — v1 stays effective everywhere.
  state.failEffectiveVersion = "v2";
  await assert.rejects(
    () => service.makeTermsVersionEffective("v2", {}),
    /simulated mid-sync failure/);
  assert.equal(registry.currentVersion().version, "v1",
    "in-memory registry rolled back");
  assert.equal(registry.getVersion("v2").status, "draft");
  assert.equal(state.versions.get("v1").status, "effective",
    "stored rows rolled back");
  assert.equal(state.versions.get("v2").status, "draft");
  state.failEffectiveVersion = null;

  // Publish: one transaction, retired row written before effective
  // (the fake enforces the one-effective index, so order matters).
  const orderBefore = state.upsertOrder.length;
  const txBefore = state.transactions;
  const published = await service.makeTermsVersionEffective("v2", {});
  assert.equal(published.current.version, "v2");
  assert.equal(published.readiness.ok, true);
  assert.equal(state.transactions, txBefore + 1, "single transaction");
  assert.deepEqual(state.upsertOrder.slice(orderBefore),
    ["v1:retired", "v2:effective"]);
  assert.equal(
    [...state.versions.values()].filter((r) => r.status === "effective")
      .length, 1);

  // Re-hydrate from stored rows: new registry sees real v2.
  const rehydrated = new TermsRegistry();
  rehydrated.restore(await repo.loadTermsSnapshot());
  assert.equal(rehydrated.currentVersion().version, "v2");
  assert.equal(rehydrated.currentVersion().placeholder, false);
  assert.equal(rehydrated.readiness().ok, true);
  assert.deepEqual(rehydrated.acceptedVersions(), ["v2"]);

  // Acceptance append lands against the written version row (FK).
  const acceptance = rehydrated.recordAcceptance(
    { accountId: "acct-1", version: "v2", source: "re-consent" });
  await repo.insertTermsAcceptance(acceptance);
  assert.equal(state.acceptances.length, 1);
  assert.equal(state.acceptances[0].consent_kind, "terms-consent");
  assert.equal(state.acceptances[0].content_hash, HASH);
});

test("DB mode pre-0006: sync retries whole transaction in legacy shape", async () => {
  const { db, state } = fakeTermsDb({ legacyShape: true });
  const repo = new PostgresIdentityRepository(db);
  const registry = new TermsRegistry();
  registry.restore(await repo.loadTermsSnapshot());
  const service = new IdentityService({
    repo: new InMemoryIdentityRepository(),
    termsRegistry: registry,
    onTermsVersionsChange: (versions) => repo.syncTermsVersions(versions),
  });
  await service.registerTermsVersion({
    version: "v2", contentRef: "docs/legal/terms-v2",
    contentHash: HASH, content: CONTENT,
  });
  assert.equal(state.versions.get("v2").status, "draft",
    "legacy-shape write-back landed");
  assert.equal(state.versions.get("v1").status, "effective");
});

test("postgres-wiring: hydrated registry + onTermsVersionsChange writes rows", async () => {
  const statements = [];
  const v1Row = {
    version: "v1", status: "effective", content_ref: null,
    content_hash: null, content_verified: false, placeholder: true,
    effective_from: "2026-12-20T00:00:00.000Z", accepted_until: null,
    registered_at: "2026-12-20T00:00:00.000Z", retired_at: null,
  };
  async function query(text, params = []) {
    statements.push({ text, params });
    const sql = text.trim();
    if (sql === "SELECT 1 AS ok") return { rows: [{ ok: 1 }], rowCount: 1 };
    if (sql.includes("to_regclass")) {
      return { rows: [{ reg: "rate_limit_buckets" }], rowCount: 1 };
    }
    if (sql.includes("has_table_privilege")) {
      return { rows: [{ can_select: true, can_insert: true,
        can_update: true }], rowCount: 1 };
    }
    if (sql.includes("FROM platform_terms_versions")) {
      return { rows: [v1Row], rowCount: 1 };
    }
    if (/AS seq\b/.test(sql)) return { rows: [{ seq: 0 }], rowCount: 1 };
    if (/count\(\*\)/i.test(sql)) {
      return { rows: [{ n: 0, count: 0 }], rowCount: 1 };
    }
    if (/^(INSERT|UPDATE|DELETE)\b/i.test(sql)) {
      return { rows: [{}], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  }
  const pool = {
    query,
    async connect() { return { query, release: () => {} }; },
    async end() {},
  };
  const pg = await createPostgresWiring({ pool, deps: {}, env: {} });
  try {
    const identityDeps = pg.deps.identityDeps;
    assert.equal(identityDeps.termsRegistry.currentVersion().version, "v1",
      "registry hydrated from platform_terms_versions");
    assert.equal(typeof identityDeps.onTermsVersionsChange, "function");
    const before = statements.length;
    await identityDeps.onTermsVersionsChange([
      { version: "v2", status: "effective",
        contentRef: "docs/legal/terms-v2", contentHash: HASH,
        contentVerified: true, placeholder: false,
        effectiveFrom: "2026-12-21T00:00:00.000Z", acceptedUntil: null,
        registeredAt: "2026-12-21T00:00:00.000Z", retiredAt: null },
      { version: "v1", status: "retired", contentRef: null,
        contentHash: null, contentVerified: false, placeholder: true,
        effectiveFrom: "2026-12-20T00:00:00.000Z", acceptedUntil: null,
        registeredAt: "2026-12-20T00:00:00.000Z",
        retiredAt: "2026-12-21T00:00:00.000Z" },
    ]);
    const writes = statements.slice(before)
      .filter((s) => s.text.includes("INSERT INTO platform_terms_versions"));
    assert.equal(writes.length, 2, "both version rows written back");
    assert.deepEqual(writes.map((w) => `${w.params[0]}:${w.params[1]}`),
      ["v1:retired", "v2:effective"],
      "retired first even when caller lists effective first");
  } finally {
    await pg.close();
  }
});
