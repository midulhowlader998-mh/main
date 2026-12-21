// Migration SQL policy (steps 181-185): static, conservative checks
// run BEFORE anything touches a database. This is a gate, not a SQL
// parser: anything it cannot prove safe for its declared phase is
// blocked and sent back to Architect/Developer, never waved through.
//
// Phases (expand -> backfill -> contract, separate runs, same subject):
//  - expand:     additive only (CREATE TABLE/INDEX, ADD COLUMN that
//                old rows can survive: nullable or with a default).
//  - backfill:   data transform (UPDATE/INSERT ... SELECT) with a
//                declared row-count expectation to reconcile after.
//  - contract:   SET NOT NULL / ADD CONSTRAINT / DROP COLUMN, only
//                after expand+backfill already applied in earlier
//                runs and old-data violations counted as zero.
//  - standalone: additive-only change with no subject (like expand).
// DROP TABLE / TRUNCATE are always blocked in this topic. Permission
// tables and role/grant changes need declaration + Security review.
// Secrets or personal data as literals in SQL are blocked.
import { createHash } from "node:crypto";

export const PHASES = Object.freeze(
  ["expand", "backfill", "contract", "standalone"]);
export const ID_RE = /^(\d{4,})_([a-z0-9]+(?:_[a-z0-9]+)*)$/;
export const SCOPE_RE = /^[a-z][a-z0-9_-]{0,62}$/;
export const SUBJECT_RE = /^[a-z][a-z0-9_]{0,62}(\.[a-z][a-z0-9_]{0,62})?$/;

export const checksumOf = (sql) =>
  createHash("sha256").update(String(sql).replace(/\r\n/g, "\n")).digest("hex");

// Hash of the exact pending set (scope + id + checksum + phase), so a
// review / copy-test proof cannot be reused for different SQL.
export function planHashOf(scope, pending) {
  const lines = pending.map((m) => `${scope}/${m.id}:${m.checksum}:${m.phase}`);
  return createHash("sha256").update(lines.join("\n")).digest("hex");
}

// Strip comments and string literals for keyword detection, so a
// comment saying "never DROP TABLE" does not block, and a keyword
// hidden inside a literal does not count as a statement. Literal
// contents are checked separately for secrets before stripping.
function stripForScan(sql) {
  // Dollar-quoted bodies (trigger functions) are KEPT and scanned as
  // SQL, only their delimiters go: a permission change hidden inside
  // a function body must still be seen. String literals are emptied.
  return sql
    .replace(/--[^\n]*/g, " ")
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/'(?:[^']|'')*'/g, "''")
    .replace(/\$\$/g, " ");
}

const PERMISSION_TABLE =
  /\b(permissions|roles|role_permissions|permission_matrix|user_roles|rbac_[a-z0-9_]*)\b/i;
// Assignment-shaped secrets only: a bare word like 'secret' in a
// deny-list (real migrations carry those) is not a leaked secret.
const SECRET_LITERAL =
  /((password|passwd|secret|api[_-]?key|access[_-]?token)\s*[:=]\s*['"]?(?!\$)[A-Za-z0-9!@#%^*_+-]{4,}|bearer\s+\S{8,}|eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\.|-----BEGIN [A-Z ]*PRIVATE KEY|sk-[A-Za-z0-9]{16,}|[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})/i;

const blocker = (kind, id, detail) => ({ kind, id, detail });

/**
 * Validate one migration descriptor's shape. Returns a normalised,
 * frozen descriptor or throws via the caller's fail() with problems.
 * Descriptor: { id, phase, subject?, sql, transactional?,
 *   transform?: { sourceRows, expectedRows, allowRowLoss?, reason? },
 *   permissionChange?: boolean }
 */
export function normaliseMigration(raw) {
  const problems = [];
  if (!raw || typeof raw !== "object") return { problems: ["not-an-object"] };
  const m = ID_RE.exec(raw.id ?? "");
  if (!m) problems.push("id-must-look-like-0001_name");
  if (!PHASES.includes(raw.phase)) problems.push("phase-invalid");
  if (typeof raw.sql !== "string" || raw.sql.trim() === "")
    problems.push("sql-empty");
  if (typeof raw.sql === "string" && raw.sql.length > 200_000)
    problems.push("sql-too-large");
  const needsSubject = ["expand", "backfill", "contract"].includes(raw.phase);
  if (needsSubject && !SUBJECT_RE.test(raw.subject ?? ""))
    problems.push("subject-required");
  if (raw.subject !== undefined && !SUBJECT_RE.test(raw.subject))
    problems.push("subject-invalid");
  if (raw.phase === "backfill") {
    const t = raw.transform;
    if (!t || !Number.isInteger(t.sourceRows) || t.sourceRows < 0
        || !Number.isInteger(t.expectedRows) || t.expectedRows < 0)
      problems.push("transform-counts-required");
    else if (t.expectedRows < t.sourceRows
        && !(t.allowRowLoss === true
             && typeof t.reason === "string" && t.reason.trim().length >= 8))
      problems.push("row-loss-undeclared");
  }
  if (problems.length) return { problems };
  return {
    migration: Object.freeze({
      id: raw.id,
      version: Number(m[1]),
      phase: raw.phase,
      subject: raw.subject ?? null,
      sql: raw.sql,
      checksum: checksumOf(raw.sql),
      transactional: raw.transactional !== false,
      permissionChange: raw.permissionChange === true,
      transform: raw.phase === "backfill"
        ? Object.freeze({ sourceRows: raw.transform.sourceRows,
            expectedRows: raw.transform.expectedRows,
            allowRowLoss: raw.transform.allowRowLoss === true })
        : null,
    }),
  };
}

/** Static policy blockers for one normalised migration. */
export function policyBlockers(mig) {
  const out = [];
  const sql = mig.sql;
  const scan = stripForScan(sql);
  const has = (re) => re.test(scan);

  if (SECRET_LITERAL.test(sql))
    out.push(blocker("secret-or-personal-data-in-sql", mig.id,
      "SQL contains a secret/password/email-shaped literal; secrets and personal data never travel in a migration"));
  if (has(/\bDROP\s+TABLE\b/i) || has(/\bTRUNCATE\b/i))
    out.push(blocker("destructive-table-drop", mig.id,
      "DROP TABLE / TRUNCATE is always blocked here; retire data through expand/backfill/contract instead"));
  if (has(/\bCOPY\b[^;]*\bFROM\s+STDIN\b/i))
    out.push(blocker("bulk-load-in-migration", mig.id,
      "COPY FROM STDIN data loads do not belong in a schema migration"));

  const touchesPermissions = PERMISSION_TABLE.test(scan)
    || has(/\b(GRANT|REVOKE)\b/i)
    || has(/\b(CREATE|ALTER|DROP)\s+(ROLE|USER)\b/i);
  if (touchesPermissions && !mig.permissionChange)
    out.push(blocker("permission-change-undeclared", mig.id,
      "migration touches permission/role tables or grants without declaring permissionChange"));
  // Declared permission changes additionally need a Security review;
  // the service checks that attestation (it is not in the SQL).

  // PostgreSQL allows DROP without the COLUMN keyword, and RENAME
  // breaks running code exactly like a drop: both count as contract.
  const dropsColumn = has(/\bDROP\s+COLUMN\b/i)
    || has(/\bALTER\s+TABLE\s+\S+\s+DROP\s+(?!CONSTRAINT\b|INDEX\b|DEFAULT\b|NOT\s+NULL\b)/i);
  if (has(/\bRENAME\s+(TO|COLUMN)\b/i) || has(/\bALTER\s+TABLE\s+\S+\s+RENAME\b/i))
    out.push(blocker("rename-in-migration", mig.id,
      "RENAME breaks running code in one step; use expand/backfill/contract with a new name instead"));
  // Function/trigger bodies are scanned above, but dynamic SQL
  // (DO blocks, EXECUTE of a built string) cannot be reviewed
  // statically at all: blocked in every phase.
  if (/\bDO\s*(\$\$|')/i.test(sql) || has(/\bEXECUTE\s+(?!ON\b)/i))
    out.push(blocker("dynamic-sql", mig.id,
      "DO/EXECUTE dynamic SQL cannot be reviewed statically; use plain statements"));
  const setsNotNull = has(/\bSET\s+NOT\s+NULL\b/i);
  const addsConstraint = has(/\bADD\s+(CONSTRAINT|PRIMARY\s+KEY|UNIQUE|CHECK|FOREIGN\s+KEY)\b/i);
  const addsColumn = has(/\bADD\s+COLUMN\b/i);
  const writesData = has(/\b(UPDATE|DELETE\s+FROM|INSERT\s+INTO)\b/i);
  const deletesRows = has(/\bDELETE\s+FROM\b/i);

  if (mig.phase === "expand" || mig.phase === "standalone") {
    if (dropsColumn || setsNotNull || addsConstraint)
      out.push(blocker("contract-in-expand", mig.id,
        "expand is additive only; NOT NULL / constraints / DROP COLUMN belong to a later contract run"));
    if (writesData)
      out.push(blocker("data-write-in-expand", mig.id,
        "expand adds structure only; data transform belongs to backfill"));
    // ADD COLUMN ... NOT NULL without DEFAULT breaks existing rows.
    for (const stmt of scan.split(";")) {
      if (/\bADD\s+COLUMN\b/i.test(stmt) && /\bNOT\s+NULL\b/i.test(stmt)
          && !/\bDEFAULT\b/i.test(stmt))
        out.push(blocker("not-null-without-default", mig.id,
          "ADD COLUMN NOT NULL without DEFAULT fails on existing rows; add nullable, backfill, then contract"));
    }
  }
  if (mig.phase === "backfill") {
    if (dropsColumn || setsNotNull || addsConstraint || addsColumn
        || has(/\bCREATE\s+TABLE\b/i) || has(/\bALTER\s+TABLE\b/i))
      out.push(blocker("schema-change-in-backfill", mig.id,
        "backfill transforms data only; schema change belongs to expand/contract"));
    if (!writesData)
      out.push(blocker("backfill-without-transform", mig.id,
        "backfill must contain the data transform it declares counts for"));
    if (deletesRows && !(mig.transform?.allowRowLoss))
      out.push(blocker("delete-in-backfill", mig.id,
        "DELETE in backfill needs declared allowRowLoss with a reason"));
  }
  if (mig.phase === "contract") {
    if (writesData)
      out.push(blocker("data-write-in-contract", mig.id,
        "contract tightens structure only; fix data in backfill first"));
    if (!dropsColumn && !setsNotNull && !addsConstraint)
      out.push(blocker("contract-without-tightening", mig.id,
        "contract must actually tighten (SET NOT NULL, ADD CONSTRAINT or DROP COLUMN)"));
  }
  // Statements PostgreSQL cannot run inside a transaction must be
  // declared non-transactional, so partial DDL is an honest choice.
  if (mig.transactional && has(
      /\b(CREATE\s+(UNIQUE\s+)?INDEX\s+CONCURRENTLY|DROP\s+INDEX\s+CONCURRENTLY|VACUUM\b)/i))
    out.push(blocker("non-transactional-statement", mig.id,
      "statement cannot run in a transaction; declare transactional:false if intended"));
  return out;
}
