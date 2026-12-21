// Data-model service (steps 176-180): host-side registry of table
// definitions, drift audit against a live-schema snapshot, orphan
// and cross-tenant scan over rows, and delete planning that refuses
// to break relations. Registration is host-only -- there is no write
// route, so nobody can plant a second definition of an entity or
// weaken a constraint through the API. Admin reads are platform_admin
// only, bound from the session actor, never query/body.
import {
  CORE_TABLES, validateDefinition, validateDefinitions, definitionHash,
} from "./model.js";

export class DataModelError extends Error {
  constructor(code, status = 400) {
    super(code); this.name = "DataModelError";
    this.code = code; this.status = status;
  }
}
export const fail = (code, status) => { throw new DataModelError(code, status); };

const MESSAGES = {
  UNAUTHENTICATED: { bn: "আগে প্রবেশ করুন।", en: "Please sign in first." },
  FORBIDDEN: { bn: "এই কাজের অনুমতি আপনার নেই।",
    en: "You do not have permission for this." },
  NOT_FOUND: { bn: "খুঁজে পাওয়া যায়নি।", en: "Not found." },
  METHOD_NOT_ALLOWED: { bn: "এই পদ্ধতি চলবে না।",
    en: "This method is not allowed." },
  VALIDATION_FAILED: { bn: "তথ্য মডেলের সংজ্ঞা নিয়ম মানছে না।",
    en: "The data-model definition breaks the rules." },
  DUPLICATE: { bn: "এই সত্তা আগেই সংজ্ঞায়িত আছে।",
    en: "This entity is already defined." },
};
export function errorBody(code) {
  const m = MESSAGES[code] ?? MESSAGES.NOT_FOUND;
  return { error: { code: MESSAGES[code] ? code : "NOT_FOUND",
    message: { bn: m.bn, en: m.en } } };
}

export function createDataModelService({ extraDefinitions = [] } = {}) {
  const byTable = new Map();
  const audit = []; // registration attempts, honest record

  function register(def) {
    const problems = validateDefinition(def);
    if (problems.length) {
      audit.push({ table: def?.table ?? null, result: "rejected", problems });
      fail("VALIDATION_FAILED");
    }
    const priorTable = byTable.get(def.table);
    const priorEntity = [...byTable.values()]
      .find((d) => d.entity === def.entity);
    if (priorTable || priorEntity) {
      audit.push({ table: def.table, result: "rejected",
        problems: ["entity_or_table_defined_twice"] });
      fail("DUPLICATE", 409);
    }
    // FK targets must already exist (or be the table itself): an
    // orphan relation cannot be registered half-built.
    for (const fk of def.foreignKeys ?? [])
      if (fk.referencesTable !== def.table && !byTable.has(fk.referencesTable)) {
        audit.push({ table: def.table, result: "rejected",
          problems: [`fk_target_missing:${fk.referencesTable}`] });
        fail("VALIDATION_FAILED");
      }
    const frozen = Object.freeze(structuredClone(def));
    byTable.set(def.table, frozen);
    audit.push({ table: def.table, result: "registered", problems: [] });
    return { table: def.table, hash: definitionHash(frozen) };
  }
  for (const def of CORE_TABLES) register(def);
  for (const def of extraDefinitions) register(def);

  const requireAdmin = (actor) => {
    if (!actor?.accountId) fail("UNAUTHENTICATED", 401);
    if (actor.role !== "platform_admin") fail("FORBIDDEN", 403);
  };
  const definitions = () => [...byTable.values()];

  function summaryForAdmin(actor) {
    requireAdmin(actor);
    const defs = definitions();
    const v = validateDefinitions(defs);
    return {
      tables: defs.map((d) => ({
        table: d.table, entity: d.entity, module: d.module,
        scope: d.scope, deleteRule: d.deleteRule,
        appendOnly: d.appendOnly === true, rls: d.rls === true,
        fields: d.fields.length,
        foreignKeys: (d.foreignKeys ?? []).length,
        indexes: (d.indexes ?? []).length,
        hash: definitionHash(d),
      })).sort((a, b) => a.table.localeCompare(b.table)),
      counts: {
        tables: defs.length,
        tenantScoped: defs.filter((d) => d.scope === "tenant").length,
        appendOnly: defs.filter((d) => d.appendOnly).length,
        relations: defs.reduce((n, d) => n + (d.foreignKeys ?? []).length, 0),
        moneyFields: defs.reduce((n, d) =>
          n + d.fields.filter((x) => x.money).length, 0),
      },
      valid: v.ok, problems: v.problems,
      // Migration state is owned by the migrations topic (181-185);
      // until wired, say so instead of inventing a status.
      migrationStatus: { state: "unknown", source: "not_wired" },
    };
  }

  function tableForAdmin(actor, table) {
    requireAdmin(actor);
    const def = byTable.get(table);
    if (!def) fail("NOT_FOUND", 404);
    return { ...structuredClone(def), hash: definitionHash(def) };
  }

  // Drift: compare registered definitions with an introspected
  // snapshot { tables: { name: { columns: [], indexes: [[..]] } } }.
  // Missing table/column/index and unregistered tables are findings;
  // nothing is silently treated as matching.
  function auditSnapshot(actor, snapshot) {
    requireAdmin(actor);
    const actual = snapshot?.tables ?? {};
    const findings = [];
    for (const def of definitions()) {
      const live = actual[def.table];
      if (!live) { findings.push(`${def.table}:table_missing_live`); continue; }
      const cols = new Set(live.columns ?? []);
      for (const field of def.fields)
        if (!cols.has(field.name))
          findings.push(`${def.table}:column_missing_live:${field.name}`);
      const liveIdx = (live.indexes ?? []).map((i) => i.join("+"));
      for (const idx of def.indexes ?? [])
        if (!liveIdx.some((x) => x.startsWith(idx.fields.join("+"))))
          findings.push(`${def.table}:index_missing_live:${idx.fields.join("+")}`);
    }
    for (const name of Object.keys(actual))
      if (!byTable.has(name)) findings.push(`${name}:table_not_registered`);
    return { ok: findings.length === 0, findings,
      checkedTables: definitions().length };
  }

  // Orphan + cross-tenant scan over plain rows (host/QA use): a child
  // pointing at a missing parent, or at another tenant's parent.
  function scanRelations(rowsByTable = {}) {
    const orphans = [], crossTenant = [];
    for (const def of definitions())
      for (const fk of def.foreignKeys ?? []) {
        const parents = new Map((rowsByTable[fk.referencesTable] ?? [])
          .map((r) => [r[fk.referencesField], r]));
        for (const row of rowsByTable[def.table] ?? []) {
          const ref = row[fk.field];
          if (ref === null || ref === undefined) continue;
          const parent = parents.get(ref);
          if (!parent) orphans.push({ table: def.table, id: row.id,
            field: fk.field, referencesTable: fk.referencesTable });
          else if (def.scope === "tenant" && parent.tenant_id &&
              row.tenant_id && parent.tenant_id !== row.tenant_id)
            crossTenant.push({ table: def.table, id: row.id, field: fk.field });
        }
      }
    return { ok: orphans.length === 0 && crossTenant.length === 0,
      orphans, crossTenant };
  }

  // Delete planning: ledger/audit never; restrict children block;
  // otherwise soft-delete (mark), listing what stays related.
  function deletePlan(table, childCounts = {}) {
    const def = byTable.get(table);
    if (!def) fail("NOT_FOUND", 404);
    if (def.deleteRule === "never" || def.appendOnly)
      return { table, allowed: false, mode: "never",
        reason: "append_only_never_deleted", blockers: [] };
    const blockers = [];
    const related = [];
    for (const child of definitions())
      for (const fk of child.foreignKeys ?? [])
        if (fk.referencesTable === table) {
          const count = childCounts[child.table] ?? 0;
          related.push({ table: child.table, field: fk.field, count });
          if (fk.onDelete === "restrict" && count > 0)
            blockers.push({ table: child.table, field: fk.field, count });
        }
    if (blockers.length)
      return { table, allowed: false, mode: "restrict",
        reason: "related_records_exist", blockers, related };
    return { table, allowed: true,
      mode: def.deleteRule === "soft" ? "soft" : "restrict",
      reason: def.deleteRule === "soft"
        ? "mark_deleted_at_keep_relations" : "no_related_records",
      blockers: [], related };
  }

  return { register, summaryForAdmin, tableForAdmin, auditSnapshot,
    scanRelations, deletePlan, definitions,
    validateAll: () => validateDefinitions(definitions()),
    auditLog: () => [...audit] };
}
