// Steps 176-179: design invariants, core flow, screen/API, edges.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CORE_TABLES, validateDefinition, validateDefinitions, definitionHash,
  createDataModelService, createDataModelRoutes,
  screenForDataModel, screenForMigrationStatus,
} from "../index.js";

const admin = { accountId: "a1", role: "platform_admin" };
const member = { accountId: "u1", role: "member" };
const clone = (x) => structuredClone(x);
const tenantTable = (over = {}) => ({
  table: "notes", entity: "note", module: "notes", scope: "tenant",
  deleteRule: "soft", rls: true,
  fields: [
    { name: "id", type: "uuid", pk: true },
    { name: "tenant_id", type: "uuid" },
    { name: "title", type: "text" },
    { name: "created_at", type: "timestamptz" },
    { name: "updated_at", type: "timestamptz" },
    { name: "deleted_at", type: "timestamptz", nullable: true },
  ],
  foreignKeys: [{ field: "tenant_id", referencesTable: "tenants",
    referencesField: "id", onDelete: "restrict" }],
  indexes: [{ fields: ["tenant_id"] }],
  ...over,
});

// --- 176/177: core definitions + registration flow ---
test("core tables: 10 definitions, all invariants pass, counted", () => {
  const v = validateDefinitions(CORE_TABLES);
  assert.equal(v.ok, true, v.problems.join(","));
  assert.equal(v.count, 10);
  const svc = createDataModelService();
  const s = svc.summaryForAdmin(admin);
  assert.equal(s.counts.tables, 10);
  assert.equal(s.counts.tenantScoped, 4); // memberships,wallets,ledger,orders
  assert.equal(s.counts.appendOnly, 3); // ledger,reputation,audit
  assert.ok(s.counts.relations >= 9);
  assert.equal(s.counts.moneyFields, 3);
  assert.equal(s.valid, true);
});

test("every tenant table has tenant_id + leading index + RLS", () => {
  for (const d of CORE_TABLES.filter((x) => x.scope === "tenant")) {
    assert.ok(d.fields.some((x) => x.name === "tenant_id" && !x.nullable), d.table);
    assert.ok(d.indexes.some((i) => i.fields[0] === "tenant_id"), d.table);
    assert.equal(d.rls, true, d.table);
  }
});

test("money is bigint minor units with currency, never float/text", () => {
  for (const d of CORE_TABLES)
    for (const fld of d.fields.filter((x) => x.money)) {
      assert.equal(fld.type, "bigint", `${d.table}.${fld.name}`);
      assert.equal(fld.money.unit, "minor");
      assert.ok(d.fields.some((x) => x.name === fld.money.currencyField));
    }
  const bad = tenantTable();
  bad.fields.push({ name: "price", type: "double" });
  assert.ok(validateDefinition(bad).includes("float_type_forbidden:price"));
  const bad2 = tenantTable();
  bad2.fields.push({ name: "amount", type: "text" });
  assert.ok(validateDefinition(bad2).includes("money_in_text:amount"));
});

test("register a valid tenant table; hash stable across key order", () => {
  const svc = createDataModelService();
  const def = tenantTable();
  const r = svc.register(def);
  assert.match(r.hash, /^[0-9a-f]{64}$/);
  const reordered = Object.fromEntries(Object.entries(clone(def)).reverse());
  assert.equal(definitionHash(reordered), r.hash);
  assert.equal(svc.summaryForAdmin(admin).counts.tables, 11);
  assert.equal(svc.validateAll().ok, true);
});

test("same entity defined differently in another module is rejected", () => {
  const svc = createDataModelService();
  const rival = tenantTable({ table: "shop_orders", entity: "order",
    module: "commerce" });
  assert.throws(() => svc.register(rival), (e) => e.code === "DUPLICATE");
  const v = validateDefinitions([...CORE_TABLES, rival]);
  assert.ok(v.problems.some((p) =>
    p.includes("entity_defined_differently:order")), v.problems.join(","));
  // Rejected attempt is in the audit log, not hidden.
  assert.ok(svc.auditLog().some((a) =>
    a.table === "shop_orders" && a.result === "rejected"));
});

// --- 178: screen/API ---
test("admin reads registry + screens bn/en; member 403; anon 401", async () => {
  const handle = createDataModelRoutes(createDataModelService());
  const ok = await handle({ method: "GET", path: "/api/admin/data-model",
    actor: admin, query: { locale: "bn", role: "member" } });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.data.counts.tables, 10);
  assert.match(ok.body.screen.title, /[\u0980-\u09FF]/);
  assert.equal(ok.body.screen.touchTargetPx, 44);
  assert.equal(ok.body.migrationScreen.state, "unknown");
  assert.equal(ok.body.migrationScreen.claimedApplied, null);
  const en = await handle({ method: "GET", path: "/api/admin/data-model",
    actor: admin, query: { locale: "en" } });
  assert.equal(en.body.screen.title, "Data model");
  assert.equal((await handle({ method: "GET",
    path: "/api/admin/data-model", actor: member,
    query: { role: "platform_admin" } })).status, 403);
  assert.equal((await handle({ method: "GET",
    path: "/api/admin/data-model" })).status, 401);
});

test("table detail, unknown table 404, write method 405, bad path 404", async () => {
  const handle = createDataModelRoutes(createDataModelService());
  const one = await handle({ method: "GET",
    path: "/api/admin/data-model/tables/ledger_entries", actor: admin });
  assert.equal(one.status, 200);
  assert.equal(one.body.data.deleteRule, "never");
  assert.match(one.body.data.hash, /^[0-9a-f]{64}$/);
  assert.equal((await handle({ method: "GET",
    path: "/api/admin/data-model/tables/nope", actor: admin })).status, 404);
  assert.equal((await handle({ method: "POST",
    path: "/api/admin/data-model", actor: admin })).status, 405);
  assert.equal((await handle({ method: "GET",
    path: "/api/admin/data-model/tables/..%2fetc", actor: admin })).status, 404);
});

test("empty registry screen is honest; rows cap at 50", () => {
  const empty = screenForDataModel({ tables: [], counts: {} }, "bn");
  assert.equal(empty.state, "empty");
  assert.match(empty.label, /[\u0980-\u09FF]/);
  const many = { valid: true, problems: [],
    counts: { tables: 60, tenantScoped: 0, appendOnly: 0 },
    tables: Array.from({ length: 60 }, (_, i) => ({
      table: `t${i}`, entity: `e${i}`, module: "m", scope: "platform",
      deleteRule: "soft" })) };
  const s = screenForDataModel(many, "en");
  assert.equal(s.rows.length, 50);
  assert.equal(s.truncated, true);
  assert.equal(s.totalRows, 60);
  assert.equal(screenForMigrationStatus(null, "en").state, "unknown");
});

// --- 179: edges ---
test("orphan FK target, missing unique index, lookup without index", () => {
  const svc = createDataModelService();
  const orphan = tenantTable({ foreignKeys: [
    { field: "tenant_id", referencesTable: "ghost_table",
      referencesField: "id", onDelete: "restrict" }] });
  assert.throws(() => svc.register(orphan),
    (e) => e.code === "VALIDATION_FAILED");
  const noIdx = tenantTable({ uniques: [["title"]] });
  assert.ok(validateDefinition(noIdx)
    .includes("unique_without_index:title"));
  const lookup = tenantTable();
  lookup.fields.push({ name: "code", type: "text", lookup: true });
  assert.ok(validateDefinition(lookup)
    .includes("lookup_without_index:code"));
});

test("tenant table without tenant_id/index/RLS is rejected, each named", () => {
  const bad = tenantTable({ rls: false, indexes: [] });
  bad.fields = bad.fields.filter((x) => x.name !== "tenant_id");
  bad.foreignKeys = [];
  const p = validateDefinition(bad);
  for (const code of ["tenant_id_missing", "tenant_index_missing",
    "rls_not_enabled"]) assert.ok(p.includes(code), code);
});

test("negative-balance guard, status enum, soft-delete marker required", () => {
  const bad = tenantTable();
  bad.fields.push({ name: "balance_minor", type: "bigint",
    money: { unit: "minor", currencyField: "currency" } },
    { name: "currency", type: "text" }, { name: "status", type: "text" });
  bad.fields = bad.fields.filter((x) => x.name !== "deleted_at");
  const p = validateDefinition(bad);
  assert.ok(p.includes("balance_without_non_negative_check:balance_minor"));
  assert.ok(p.includes("status_without_enum_check"));
  assert.ok(p.includes("soft_delete_without_deleted_at"));
});

test("orphan and cross-tenant rows are found by relation scan", () => {
  const svc = createDataModelService();
  const r = svc.scanRelations({
    tenants: [{ id: "t1" }, { id: "t2" }],
    accounts: [{ id: "a1" }],
    wallets: [{ id: "w1", tenant_id: "t1", account_id: "a1" }],
    ledger_entries: [
      { id: "l1", tenant_id: "t1", wallet_id: "w1" },      // ok
      { id: "l2", tenant_id: "t1", wallet_id: "missing" }, // orphan
      { id: "l3", tenant_id: "t2", wallet_id: "w1" },      // cross-tenant
    ],
  });
  assert.equal(r.ok, false);
  assert.deepEqual(r.orphans.map((o) => o.id), ["l2"]);
  assert.deepEqual(r.crossTenant.map((o) => o.id), ["l3"]);
});

test("delete plan: ledger/audit never, restrict blocks, soft marks", () => {
  const svc = createDataModelService();
  assert.equal(svc.deletePlan("ledger_entries").allowed, false);
  assert.equal(svc.deletePlan("audit_log").mode, "never");
  const blocked = svc.deletePlan("tenants", { memberships: 3 });
  assert.equal(blocked.allowed, false);
  assert.ok(blocked.blockers.some((b) => b.table === "memberships"));
  const soft = svc.deletePlan("orders", {});
  assert.deepEqual([soft.allowed, soft.mode], [true, "soft"]);
  assert.throws(() => svc.deletePlan("nope"), (e) => e.code === "NOT_FOUND");
});

test("drift audit: missing table/column/index + unregistered table", () => {
  const svc = createDataModelService();
  const snapshot = { tables: {} };
  for (const d of CORE_TABLES)
    snapshot.tables[d.table] = { columns: d.fields.map((x) => x.name),
      indexes: d.indexes.map((i) => i.fields) };
  assert.equal(svc.auditSnapshot(admin, snapshot).ok, true);
  delete snapshot.tables.orders;
  snapshot.tables.wallets.columns =
    snapshot.tables.wallets.columns.filter((c) => c !== "balance_minor");
  snapshot.tables.wallets.indexes = [];
  snapshot.tables.shadow_table = { columns: ["id"], indexes: [] };
  const r = svc.auditSnapshot(admin, snapshot);
  assert.equal(r.ok, false);
  for (const frag of ["orders:table_missing_live",
    "wallets:column_missing_live:balance_minor",
    "wallets:index_missing_live", "shadow_table:table_not_registered"])
    assert.ok(r.findings.some((x) => x.startsWith(frag)), frag);
  assert.throws(() => svc.auditSnapshot(member, snapshot),
    (e) => e.code === "FORBIDDEN");
});
