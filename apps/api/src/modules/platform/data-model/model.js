// Data model (steps 176-180): the single source of truth for where
// every subject's data lives -- table, fields, keys, constraints,
// indexes and delete rule -- so the same entity is never defined two
// different ways in two modules. Definitions are data, validated by
// validateDefinitions(); the DB mirror is model_registry (migration).
// Invariants (spec): every tenant table carries tenant_id with an
// index on it; money is integer minor units, never float or free
// text; delete means mark (soft), ledger and audit are never deleted.
import { createHash } from "node:crypto";

export const SCOPES = Object.freeze(["tenant", "account", "platform"]);
export const DELETE_RULES = Object.freeze(["soft", "restrict", "never"]);
export const FIELD_TYPES = Object.freeze([
  "uuid", "text", "boolean", "bigint", "integer", "timestamptz",
  "date", "jsonb",
]);
export const PII_CLASSES = Object.freeze(
  ["none", "personal", "sensitive", "credential"]);
const NAME_RE = /^[a-z][a-z0-9_]{1,62}$/;
const FLOAT_TYPES = ["real", "double", "float", "numeric", "decimal", "money"];
// Field names that must never hold a plaintext secret in any table.
const PLAINTEXT_SECRET_RE =
  /^(password|passwd|secret|api_key|private_key|otp|pin|cvv|card_number)$/;

const f = (name, type, opts = {}) => ({ name, type, ...opts });
const money = (currencyField = "currency") =>
  ({ unit: "minor", currencyField });

// Core tables from docs/architecture/03-data-model.md, defined once
// here. Other modules register their tables the same way (host-side);
// a second, different definition of the same entity is rejected.
export const CORE_TABLES = Object.freeze([
  { table: "tenants", entity: "tenant", module: "tenant",
    scope: "platform", noScopeReason: "tenant root itself",
    deleteRule: "soft", rls: true,
    fields: [f("id", "uuid", { pk: true }), f("slug", "text", { lookup: true }),
      f("kind", "text"), f("status", "text"),
      f("created_at", "timestamptz"), f("updated_at", "timestamptz"),
      f("deleted_at", "timestamptz", { nullable: true })],
    uniques: [["slug"]],
    checks: [{ field: "status", kind: "enum",
      values: ["active", "suspended", "closed"] }],
    indexes: [{ fields: ["slug"], unique: true }, { fields: ["status"] }] },
  { table: "accounts", entity: "account", module: "identity",
    scope: "platform", noScopeReason: "one person, one account, across tenants",
    deleteRule: "soft", rls: true,
    fields: [f("id", "uuid", { pk: true }),
      f("email", "text", { lookup: true, pii: "personal",
        purpose: "sign-in and contact", retentionDays: 3650 }),
      f("phone", "text", { nullable: true, pii: "personal",
        purpose: "sign-in and contact", retentionDays: 3650 }),
      f("password_hash", "text", { pii: "credential",
        purpose: "password verification", retentionDays: 3650 }),
      f("status", "text"),
      f("created_at", "timestamptz"), f("updated_at", "timestamptz"),
      f("deleted_at", "timestamptz", { nullable: true })],
    uniques: [["email"]],
    checks: [{ field: "status", kind: "enum",
      values: ["active", "suspended", "closed"] }],
    indexes: [{ fields: ["email"], unique: true }] },
  { table: "profiles", entity: "profile", module: "identity",
    scope: "account", deleteRule: "soft", rls: true,
    fields: [f("id", "uuid", { pk: true }), f("account_id", "uuid"),
      f("display_name", "text", { pii: "personal",
        purpose: "shown to others", retentionDays: 3650 }),
      f("photo_file_id", "uuid", { nullable: true }),
      f("locale", "text"), f("age_band", "text"),
      f("created_at", "timestamptz"), f("updated_at", "timestamptz"),
      f("deleted_at", "timestamptz", { nullable: true })],
    foreignKeys: [{ field: "account_id", referencesTable: "accounts",
      referencesField: "id", onDelete: "restrict" }],
    uniques: [["account_id"]],
    checks: [{ field: "locale", kind: "enum", values: ["bn", "en"] }],
    indexes: [{ fields: ["account_id"], unique: true }] },
  { table: "memberships", entity: "membership", module: "tenant",
    scope: "tenant", deleteRule: "soft", rls: true,
    fields: [f("id", "uuid", { pk: true }), f("tenant_id", "uuid"),
      f("account_id", "uuid"), f("role", "text"), f("status", "text"),
      f("created_at", "timestamptz"), f("updated_at", "timestamptz"),
      f("deleted_at", "timestamptz", { nullable: true })],
    foreignKeys: [
      { field: "tenant_id", referencesTable: "tenants",
        referencesField: "id", onDelete: "restrict" },
      { field: "account_id", referencesTable: "accounts",
        referencesField: "id", onDelete: "restrict" }],
    uniques: [["tenant_id", "account_id"]],
    checks: [{ field: "status", kind: "enum",
      values: ["invited", "active", "suspended", "removed"] }],
    indexes: [{ fields: ["tenant_id", "account_id"], unique: true },
      { fields: ["account_id"] }] },
  { table: "role_permissions", entity: "role_permission", module: "rbac",
    scope: "platform", noScopeReason: "platform permission matrix",
    deleteRule: "restrict", rls: true,
    fields: [f("id", "uuid", { pk: true }), f("role", "text", { lookup: true }),
      f("permission", "text", { lookup: true }),
      f("created_at", "timestamptz"), f("updated_at", "timestamptz")],
    uniques: [["role", "permission"]],
    indexes: [{ fields: ["role", "permission"], unique: true },
      { fields: ["permission"] }] },
  { table: "wallets", entity: "wallet", module: "wallet",
    scope: "tenant", deleteRule: "restrict", rls: true,
    fields: [f("id", "uuid", { pk: true }), f("tenant_id", "uuid"),
      f("account_id", "uuid"), f("currency", "text"),
      // Cached projection of the ledger; the ledger is the truth.
      f("balance_minor", "bigint", { money: money() }),
      f("created_at", "timestamptz"), f("updated_at", "timestamptz")],
    foreignKeys: [
      { field: "tenant_id", referencesTable: "tenants",
        referencesField: "id", onDelete: "restrict" },
      { field: "account_id", referencesTable: "accounts",
        referencesField: "id", onDelete: "restrict" }],
    uniques: [["tenant_id", "account_id", "currency"]],
    checks: [{ field: "balance_minor", kind: "non_negative" }],
    indexes: [{ fields: ["tenant_id", "account_id", "currency"],
        unique: true },
      { fields: ["account_id"] }] },
  { table: "ledger_entries", entity: "ledger_entry", module: "wallet",
    scope: "tenant", deleteRule: "never", appendOnly: true, rls: true,
    fields: [f("id", "uuid", { pk: true }), f("tenant_id", "uuid"),
      f("wallet_id", "uuid"), f("transaction_id", "uuid", { lookup: true }),
      f("direction", "text"), f("currency", "text"),
      f("amount_minor", "bigint", { money: money() }),
      f("created_at", "timestamptz")],
    foreignKeys: [
      { field: "tenant_id", referencesTable: "tenants",
        referencesField: "id", onDelete: "restrict" },
      { field: "wallet_id", referencesTable: "wallets",
        referencesField: "id", onDelete: "restrict", sameTenant: true }],
    checks: [
      { field: "direction", kind: "enum", values: ["debit", "credit"] },
      { field: "amount_minor", kind: "positive" }],
    indexes: [{ fields: ["tenant_id", "wallet_id"] },
      { fields: ["transaction_id"] }, { fields: ["wallet_id"] }] },
  { table: "orders", entity: "order", module: "shop",
    scope: "tenant", deleteRule: "soft", rls: true,
    fields: [f("id", "uuid", { pk: true }), f("tenant_id", "uuid"),
      f("buyer_account_id", "uuid"), f("status", "text"),
      f("currency", "text"),
      f("total_minor", "bigint", { money: money() }),
      f("created_at", "timestamptz"), f("updated_at", "timestamptz"),
      f("deleted_at", "timestamptz", { nullable: true })],
    foreignKeys: [
      { field: "tenant_id", referencesTable: "tenants",
        referencesField: "id", onDelete: "restrict" },
      { field: "buyer_account_id", referencesTable: "accounts",
        referencesField: "id", onDelete: "restrict" }],
    checks: [
      { field: "status", kind: "enum", values: ["pending", "paid",
        "fulfilled", "cancelled", "refunded"] },
      { field: "total_minor", kind: "non_negative" }],
    indexes: [{ fields: ["tenant_id", "status"] },
      { fields: ["buyer_account_id"] }] },
  { table: "reputation_events", entity: "reputation_event",
    module: "reputation", scope: "account", deleteRule: "never",
    appendOnly: true, rls: true,
    fields: [f("id", "uuid", { pk: true }), f("account_id", "uuid"),
      f("reason", "text"), f("delta", "integer"),
      f("created_at", "timestamptz")],
    foreignKeys: [{ field: "account_id", referencesTable: "accounts",
      referencesField: "id", onDelete: "restrict" }],
    indexes: [{ fields: ["account_id", "created_at"] }] },
  { table: "audit_log", entity: "audit_log", module: "audit",
    scope: "platform", noScopeReason: "platform audit; tenant_id recorded per row",
    deleteRule: "never", appendOnly: true, rls: true,
    fields: [f("id", "uuid", { pk: true }),
      f("tenant_id", "uuid", { nullable: true }),
      f("actor_account_id", "uuid", { nullable: true }),
      f("action", "text", { lookup: true }), f("subject", "text"),
      f("hash", "text"), f("created_at", "timestamptz")],
    indexes: [{ fields: ["tenant_id", "created_at"] },
      { fields: ["action"] }, { fields: ["actor_account_id"] }] },
]);

export function definitionHash(def) {
  // Deep-canonical JSON: sort keys at every level before hashing, so
  // key order never looks like a different definition.
  const seen = (v) => Array.isArray(v) ? v.map(seen)
    : v && typeof v === "object"
      ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, seen(v[k])]))
      : v;
  return createHash("sha256").update(JSON.stringify(seen(def))).digest("hex");
}

const hasIndexLeading = (def, field) =>
  (def.indexes ?? []).some((i) => i.fields?.[0] === field);
const hasIndexCovering = (def, fields) =>
  (def.indexes ?? []).some((i) =>
    fields.every((x, n) => i.fields?.[n] === x));

// Validate one definition in isolation; cross-table rules live in
// validateDefinitions. Returns problem codes, never throws.
export function validateDefinition(def) {
  const p = [];
  if (!def || typeof def !== "object") return ["definition_missing"];
  if (!NAME_RE.test(def.table ?? "")) p.push("table_name_invalid");
  if (!NAME_RE.test(def.entity ?? "")) p.push("entity_name_invalid");
  if (!NAME_RE.test(def.module ?? "")) p.push("module_name_invalid");
  if (!SCOPES.includes(def.scope)) p.push("scope_invalid");
  if (!DELETE_RULES.includes(def.deleteRule)) p.push("delete_rule_invalid");
  if (def.rls !== true) p.push("rls_not_enabled");
  const fields = Array.isArray(def.fields) ? def.fields : [];
  if (!fields.length) p.push("fields_missing");
  const names = new Set();
  for (const field of fields) {
    if (!NAME_RE.test(field?.name ?? "")) { p.push("field_name_invalid"); continue; }
    if (names.has(field.name)) p.push(`field_duplicate:${field.name}`);
    names.add(field.name);
    if (FLOAT_TYPES.includes(field.type))
      p.push(`float_type_forbidden:${field.name}`);
    else if (!FIELD_TYPES.includes(field.type))
      p.push(`field_type_unknown:${field.name}`);
    if (PLAINTEXT_SECRET_RE.test(field.name))
      p.push(`plaintext_secret_field:${field.name}`);
    if (field.money) {
      if (field.type !== "bigint") p.push(`money_not_bigint:${field.name}`);
      if (field.money.unit !== "minor") p.push(`money_not_minor:${field.name}`);
      if (!field.money.currencyField && !field.money.currency)
        p.push(`money_currency_missing:${field.name}`);
    }
    if (/_minor$/.test(field.name) && !field.money)
      p.push(`minor_field_not_money:${field.name}`);
    if (/(amount|balance|price|total|fee)/.test(field.name) &&
        field.type === "text")
      p.push(`money_in_text:${field.name}`);
    const pii = field.pii ?? "none";
    if (!PII_CLASSES.includes(pii)) p.push(`pii_class_invalid:${field.name}`);
    if (pii !== "none" && (!field.purpose || !(field.retentionDays > 0)))
      p.push(`pii_without_purpose_or_retention:${field.name}`);
    if (field.lookup && !hasIndexLeading(def, field.name) &&
        !(def.uniques ?? []).some((u) => u[0] === field.name))
      p.push(`lookup_without_index:${field.name}`);
  }
  if (!fields.some((x) => x.pk)) p.push("primary_key_missing");
  if (def.scope === "tenant") {
    const t = fields.find((x) => x.name === "tenant_id");
    if (!t) p.push("tenant_id_missing");
    else if (t.nullable) p.push("tenant_id_nullable");
    if (!hasIndexLeading(def, "tenant_id")) p.push("tenant_index_missing");
  }
  if (def.scope === "account") {
    const a = fields.find((x) => x.name === "account_id");
    if (!a || a.nullable) p.push("account_id_missing_or_nullable");
    if (!hasIndexLeading(def, "account_id")) p.push("account_index_missing");
  }
  if (def.scope === "platform" && !def.noScopeReason)
    p.push("platform_scope_without_reason");
  if (def.deleteRule === "soft" &&
      !fields.some((x) => x.name === "deleted_at" && x.nullable))
    p.push("soft_delete_without_deleted_at");
  if (def.appendOnly && def.deleteRule !== "never")
    p.push("append_only_must_never_delete");
  if (/(ledger|audit)/.test(def.table ?? "") && def.deleteRule !== "never")
    p.push("ledger_or_audit_must_never_delete");
  if (!fields.some((x) => x.name === "created_at"))
    p.push("created_at_missing");
  if (!def.appendOnly && !fields.some((x) => x.name === "updated_at"))
    p.push("updated_at_missing");
  for (const u of def.uniques ?? []) {
    for (const col of u) if (!names.has(col)) p.push(`unique_unknown_field:${col}`);
    if (!hasIndexCovering(def, u)) p.push(`unique_without_index:${u.join("+")}`);
  }
  for (const c of def.checks ?? []) {
    if (!names.has(c.field)) p.push(`check_unknown_field:${c.field}`);
    if (c.kind === "enum" && !(c.values?.length >= 2))
      p.push(`enum_check_without_values:${c.field}`);
    if (!["enum", "non_negative", "positive"].includes(c.kind))
      p.push(`check_kind_unknown:${c.field}`);
  }
  // Status-like fields need an enum check; balance needs non-negative.
  for (const field of fields) {
    if (field.name === "status" &&
        !(def.checks ?? []).some((c) => c.field === "status" && c.kind === "enum"))
      p.push("status_without_enum_check");
    if (/^balance/.test(field.name) &&
        !(def.checks ?? []).some((c) =>
          c.field === field.name && c.kind === "non_negative"))
      p.push(`balance_without_non_negative_check:${field.name}`);
  }
  for (const fk of def.foreignKeys ?? []) {
    if (!names.has(fk.field)) p.push(`fk_unknown_field:${fk.field}`);
    if (!NAME_RE.test(fk.referencesTable ?? ""))
      p.push(`fk_target_invalid:${fk.field}`);
    if (!["restrict", "cascade-owned"].includes(fk.onDelete))
      p.push(`fk_delete_rule_invalid:${fk.field}`);
    if (fk.onDelete === "cascade-owned" && def.scope !== "tenant" &&
        def.scope !== "account")
      p.push(`cascade_without_owner_scope:${fk.field}`);
    if (!hasIndexLeading(def, fk.field) &&
        !(def.indexes ?? []).some((i) => i.fields?.includes(fk.field)))
      p.push(`fk_without_index:${fk.field}`);
  }
  for (const i of def.indexes ?? [])
    for (const col of i.fields ?? [])
      if (!names.has(col)) p.push(`index_unknown_field:${col}`);
  return p;
}

// Cross-table rules: one entity, one definition; every FK target
// exists (no orphans by construction); tenant FKs stay same-tenant.
export function validateDefinitions(defs) {
  const problems = [];
  const byTable = new Map(), byEntity = new Map();
  for (const def of defs ?? []) {
    for (const code of validateDefinition(def))
      problems.push(`${def?.table ?? "?"}:${code}`);
    if (byTable.has(def?.table))
      problems.push(`${def.table}:table_defined_twice`);
    byTable.set(def?.table, def);
    const prior = byEntity.get(def?.entity);
    if (prior && definitionHash(prior) !== definitionHash(def))
      problems.push(`${def.table}:entity_defined_differently:${def.entity}` +
        `:${prior.module}_vs_${def.module}`);
    else if (prior) problems.push(`${def.table}:entity_defined_twice:${def.entity}`);
    byEntity.set(def?.entity, def);
  }
  for (const def of defs ?? [])
    for (const fk of def.foreignKeys ?? []) {
      const target = byTable.get(fk.referencesTable);
      if (!target) {
        problems.push(`${def.table}:fk_target_missing:${fk.field}` +
          `->${fk.referencesTable}`);
        continue;
      }
      if (!target.fields.some((x) => x.name === fk.referencesField && x.pk) &&
          !(target.uniques ?? []).some((u) =>
            u.length === 1 && u[0] === fk.referencesField))
        problems.push(`${def.table}:fk_target_not_unique:${fk.field}`);
      if (def.scope === "tenant" && target.scope === "tenant" &&
          fk.referencesTable !== "tenants" && fk.sameTenant !== true)
        problems.push(`${def.table}:tenant_fk_not_same_tenant:${fk.field}`);
      if (target.deleteRule === "never" && fk.onDelete !== "restrict")
        problems.push(`${def.table}:fk_to_append_only_must_restrict:${fk.field}`);
    }
  return { ok: problems.length === 0, count: (defs ?? []).length, problems };
}
