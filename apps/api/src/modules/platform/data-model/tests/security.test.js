// Step 180: Security -- tenant isolation by construction, ledger
// tamper resistance, no plaintext secrets, PII minimisation, no
// write route, admin-only reads, no internals in error bodies.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  CORE_TABLES, validateDefinition, validateDefinitions,
  createDataModelService, createDataModelRoutes,
} from "../index.js";

const admin = { accountId: "a1", role: "platform_admin" };
const member = { accountId: "u1", role: "member" };
const clone = (x) => structuredClone(x);

test("tenant table without tenant_id cannot be registered (mixing)", () => {
  const svc = createDataModelService();
  const bad = { table: "secrets_box", entity: "secrets_box",
    module: "notes", scope: "tenant", deleteRule: "soft", rls: true,
    fields: [{ name: "id", type: "uuid", pk: true },
      { name: "body", type: "text" },
      { name: "created_at", type: "timestamptz" },
      { name: "updated_at", type: "timestamptz" },
      { name: "deleted_at", type: "timestamptz", nullable: true }],
    indexes: [] };
  assert.throws(() => svc.register(bad),
    (e) => e.code === "VALIDATION_FAILED");
  assert.equal(svc.summaryForAdmin(admin).counts.tables, 10);
});

test("tenant FK to another tenant table must declare sameTenant", () => {
  const defs = clone(CORE_TABLES);
  const ledger = defs.find((d) => d.table === "ledger_entries");
  delete ledger.foreignKeys.find((x) => x.field === "wallet_id").sameTenant;
  const v = validateDefinitions(defs);
  assert.ok(v.problems.includes(
    "ledger_entries:tenant_fk_not_same_tenant:wallet_id"), v.problems.join(","));
});

test("ledger/audit can never be redefined as deletable or mutable", () => {
  for (const name of ["ledger_entries", "audit_log"]) {
    const def = clone(CORE_TABLES.find((d) => d.table === name));
    def.deleteRule = "soft";
    def.fields.push({ name: "deleted_at", type: "timestamptz",
      nullable: true });
    const p = validateDefinition(def);
    assert.ok(p.includes("ledger_or_audit_must_never_delete"), name);
    assert.ok(p.includes("append_only_must_never_delete"), name);
  }
  const svc = createDataModelService();
  assert.equal(svc.deletePlan("ledger_entries", {}).allowed, false);
});

test("balance without non-negative check / float money rejected", () => {
  const wallet = clone(CORE_TABLES.find((d) => d.table === "wallets"));
  wallet.checks = [];
  assert.ok(validateDefinition(wallet)
    .includes("balance_without_non_negative_check:balance_minor"));
  const floaty = clone(CORE_TABLES.find((d) => d.table === "orders"));
  floaty.fields.find((x) => x.name === "total_minor").type = "double";
  const p = validateDefinition(floaty);
  assert.ok(p.includes("float_type_forbidden:total_minor"));
  assert.ok(p.includes("money_not_bigint:total_minor"));
});

test("plaintext secret fields and excess PII are rejected", () => {
  const def = clone(CORE_TABLES.find((d) => d.table === "accounts"));
  def.fields.push({ name: "password", type: "text" });
  assert.ok(validateDefinition(def)
    .includes("plaintext_secret_field:password"));
  const pii = clone(CORE_TABLES.find((d) => d.table === "profiles"));
  pii.fields.push({ name: "nid_number", type: "text", pii: "sensitive" });
  assert.ok(validateDefinition(pii)
    .includes("pii_without_purpose_or_retention:nid_number"));
  // Core model itself: every PII field has purpose + retention.
  for (const d of CORE_TABLES)
    for (const fld of d.fields.filter((x) => (x.pii ?? "none") !== "none"))
      assert.ok(fld.purpose && fld.retentionDays > 0,
        `${d.table}.${fld.name}`);
});

test("no write route; role in query/body cannot escalate", async () => {
  const handle = createDataModelRoutes(createDataModelService());
  for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
    const r = await handle({ method, path: "/api/admin/data-model",
      actor: admin, query: { role: "platform_admin" } });
    assert.equal(r.status, 405, method);
  }
  const r = await handle({ method: "GET", path: "/api/admin/data-model",
    actor: member, query: { role: "platform_admin", tenantId: "t9" } });
  assert.equal(r.status, 403);
  assert.equal(JSON.stringify(r.body).includes("ledger_entries"), false);
});

test("error bodies carry no table internals, paths or secrets", async () => {
  const handle = createDataModelRoutes(createDataModelService());
  const r = await handle({ method: "GET",
    path: "/api/admin/data-model/tables/model_registry", actor: admin });
  assert.equal(r.status, 404);
  const text = JSON.stringify(r.body);
  for (const frag of ["/home/", "SELECT", "password", "hash", "stack"])
    assert.equal(text.includes(frag), false, frag);
  assert.match(r.body.error.message.bn, /[\u0980-\u09FF]/);
  assert.ok(r.body.error.message.en.length > 0);
});

test("migration: model_registry guards + RLS FORCE on both tables", () => {
  const sql = readFileSync(new URL(
    "../migrations/0001_model_registry.sql", import.meta.url), "utf8");
  assert.match(sql, /CREATE TABLE model_registry \(/);
  assert.match(sql, /entity TEXT NOT NULL UNIQUE/);
  assert.match(sql, /definition_hash ~ '\^\[0-9a-f\]\{64\}\$'/);
  assert.match(sql, /NOT append_only OR delete_rule = 'never'/);
  assert.equal((sql.match(/FORCE ROW LEVEL SECURITY/g) ?? []).length, 2);
  assert.equal((sql.match(/ENABLE ROW LEVEL SECURITY/g) ?? []).length, 2);
  const down = readFileSync(new URL(
    "../migrations/0001_model_registry.down.sql", import.meta.url), "utf8");
  assert.match(down, /DROP TABLE IF EXISTS model_registry_history/);
  assert.match(down, /DROP TABLE IF EXISTS model_registry;/);
});

test("registered definitions are frozen against caller mutation", () => {
  const svc = createDataModelService();
  const before = svc.tableForAdmin(admin, "orders");
  before.deleteRule = "never";
  before.fields.length = 0;
  const after = svc.tableForAdmin(admin, "orders");
  assert.equal(after.deleteRule, "soft");
  assert.ok(after.fields.length > 5);
});
