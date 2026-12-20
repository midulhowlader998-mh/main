import { InstitutionError } from "./errors.js";
import { KillSwitch } from "./kill-switch.js";
import { InstitutionService } from "./service.js";

/**
 * PostgreSQL persistence for Institution over the packages/db port.
 *
 * Host wiring (coordinator-owned):
 *   import { createPostgresAdapter } from ".../packages/db/src/index.js";
 *   const pg = new PostgresInstitutionStore(createPostgresAdapter({ env }));
 *   const service = await pg.hydrate(tenantId, { serviceOptions });
 * Requires migrations 0001 + 0002 applied.
 *
 * Honest scope: InstitutionService is synchronous over in-memory
 * Maps, so this adapter is the durable layer beside it, NOT a drop-in
 * store: hydrate(tenantId) loads one tenant's structure and the
 * write methods persist each record in the exact shapes the service
 * produces (insertOnboarding persists the whole auto-created
 * structure in one transaction, mirroring onboard's atomicity).
 * Wiring every service mutation through to these writes (or making
 * the service async) is host/coordinator work; nothing here claims
 * the live service is already database-backed, and no live
 * PostgreSQL has been exercised by the tests (recording fake pool).
 *
 * Isolation: every institution_* tenant table is FORCE RLS on
 * app.tenant_id (0001) with composite (tenant_id, id) foreign keys,
 * so every tenant operation runs through db.withTenant(tenantId, ...)
 * when the adapter provides it AND filters tenant_id in SQL. Hydrate
 * is per-tenant; cross-tenant/ops reads need the BYPASSRLS service
 * role and are deliberately not offered. The kill switch is platform
 * state: the app role may read it (0002) but writes are denied, so
 * setKillSwitch only works on the service connection.
 *
 * Denormalised service fields classCode / subjectCode are not
 * columns; they are rebuilt by join on load. Term dates are selected
 * ::text so calendar dates round-trip with no timezone shift.
 * Backstops mapped to service errors: one institution per tenant ->
 * ALREADY_ONBOARDED (idempotency replay is the caller's getInstitution
 * check first, exactly as the service does), duplicate class/subject/
 * section/term/link -> DUPLICATE.
 */

const INSTITUTION_COLS =
  "id, tenant_id, type, name, name_bn, eiin, locale, academic_year, " +
  "status, idempotency_key, payload_fingerprint, created_by, " +
  "created_at, updated_at";
const CLASS_COLS =
  "id, tenant_id, institution_id, code, name_en, name_bn, ordinal, " +
  "stage, unit_code, status, created_at, updated_at";
const SECTION_COLS =
  "id, tenant_id, class_id, name, ordinal, status, created_at, updated_at";
const SUBJECT_COLS = "id, tenant_id, code, name_en, name_bn, status, created_at";
const LINK_COLS =
  "id, tenant_id, class_id, section_id, subject_id, kind, created_at";
const TERM_COLS =
  "id, tenant_id, institution_id, code, name_en, name_bn, ordinal, " +
  "academic_year, starts_on::text AS starts_on, ends_on::text AS ends_on, " +
  "status, created_at, updated_at";
const AUDIT_COLS = "id, tenant_id, actor_id, action, detail, created_at";

function iso(value) {
  if (value instanceof Date) return value.toISOString();
  return new Date(value).toISOString();
}
function json(value) {
  return typeof value === "string" ? JSON.parse(value) : value;
}

function toInstitution(r) {
  return {
    id: r.id, tenantId: r.tenant_id, type: r.type, name: r.name,
    nameBn: r.name_bn ?? null, eiin: r.eiin ?? null, locale: r.locale,
    academicYear: r.academic_year, status: r.status,
    idempotencyKey: r.idempotency_key, fingerprint: r.payload_fingerprint,
    createdBy: r.created_by, createdAt: iso(r.created_at),
    updatedAt: iso(r.updated_at),
  };
}
function institutionParams(i) {
  return [i.id, i.tenantId, i.type, i.name, i.nameBn ?? null, i.eiin ?? null,
    i.locale, i.academicYear, i.status, i.idempotencyKey, i.fingerprint,
    i.createdBy, i.createdAt, i.updatedAt];
}
function toClass(r) {
  return {
    id: r.id, tenantId: r.tenant_id, institutionId: r.institution_id,
    code: r.code, nameEn: r.name_en, nameBn: r.name_bn, ordinal: r.ordinal,
    stage: r.stage, unitCode: r.unit_code ?? null, status: r.status,
    createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
  };
}
function classParams(c) {
  return [c.id, c.tenantId, c.institutionId, c.code, c.nameEn, c.nameBn,
    c.ordinal, c.stage, c.unitCode ?? null, c.status, c.createdAt, c.updatedAt];
}
function toSection(r) {
  return {
    id: r.id, tenantId: r.tenant_id, classId: r.class_id,
    classCode: r.class_code, name: r.name, ordinal: r.ordinal,
    status: r.status, createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
  };
}
function sectionParams(s) {
  return [s.id, s.tenantId, s.classId, s.name, s.ordinal, s.status,
    s.createdAt, s.updatedAt];
}
function toSubject(r) {
  return {
    id: r.id, tenantId: r.tenant_id, code: r.code, nameEn: r.name_en,
    nameBn: r.name_bn, status: r.status, createdAt: iso(r.created_at),
  };
}
function subjectParams(s) {
  return [s.id, s.tenantId, s.code, s.nameEn, s.nameBn, s.status, s.createdAt];
}
function toLink(r) {
  return {
    id: r.id, tenantId: r.tenant_id, classId: r.class_id,
    sectionId: r.section_id ?? null, subjectId: r.subject_id,
    subjectCode: r.subject_code, kind: r.kind, createdAt: iso(r.created_at),
  };
}
function linkParams(l) {
  return [l.id, l.tenantId, l.classId, l.sectionId ?? null, l.subjectId,
    l.kind, l.createdAt];
}
function toTerm(r) {
  return {
    id: r.id, tenantId: r.tenant_id, institutionId: r.institution_id,
    code: r.code, nameEn: r.name_en, nameBn: r.name_bn, ordinal: r.ordinal,
    academicYear: r.academic_year, startsOn: String(r.starts_on).slice(0, 10),
    endsOn: String(r.ends_on).slice(0, 10), status: r.status,
    createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
  };
}
function termParams(t) {
  return [t.id, t.tenantId, t.institutionId, t.code, t.nameEn, t.nameBn,
    t.ordinal, t.academicYear, t.startsOn, t.endsOn, t.status,
    t.createdAt, t.updatedAt];
}
function toAudit(r) {
  return { id: r.id, tenantId: r.tenant_id, actorId: r.actor_id,
    action: r.action, detail: json(r.detail) ?? {}, at: iso(r.created_at) };
}

function pgCause(err) {
  return err?.cause ?? err;
}
function mapDbError(err) {
  if (err instanceof InstitutionError) return err;
  const cause = pgCause(err);
  if (cause?.code !== "23505") return null;
  const constraint = String(cause.constraint ?? "");
  if (constraint.includes("institutions_tenant_id")) {
    return new InstitutionError("ALREADY_ONBOARDED",
      "tenant already has an institution; edit structure with " +
      "addClass/addSection/addSubjectToClass/addTerm");
  }
  return new InstitutionError("DUPLICATE",
    `duplicate record (${constraint || "unique constraint"})`);
}

const placeholders = (n) => Array.from({ length: n }, (_, i) => `$${i + 1}`).join(",");
const upsertSets = (cols) => cols.split(", ").slice(1)
  .map((col) => `${col.replace(/::text AS \w+$/, "")} = EXCLUDED.${col.replace(/::text AS \w+$/, "")}`)
  .join(", ");

export class PostgresInstitutionStore {
  constructor(db) {
    if (!db || typeof db.query !== "function" || typeof db.transaction !== "function") {
      throw new TypeError(
        "PostgresInstitutionStore needs a packages/db adapter ({ query, transaction, withTenant })");
    }
    this.db = db;
  }

  async #scoped(tenantId, fn) {
    try {
      if (typeof this.db.withTenant === "function") {
        return await this.db.withTenant(tenantId, fn);
      }
      return await this.db.transaction(fn);
    } catch (err) {
      throw mapDbError(err) ?? err;
    }
  }
  async #guard(fn) {
    try { return await fn(); }
    catch (err) { throw mapDbError(err) ?? err; }
  }

  async #upsert(q, table, cols, params, conflict = "id") {
    await q.query(
      `INSERT INTO ${table} (${cols.replace(/::text AS \w+/g, "")}) ` +
        `VALUES (${placeholders(params.length)}) ` +
        `ON CONFLICT (${conflict}) DO UPDATE SET ${upsertSets(cols)}`,
      params);
  }

  /**
   * Persist a whole onboarding atomically: institution + classes +
   * sections + subjects + class-subject links + terms (+ audit rows
   * when supplied), in the shapes InstitutionService.onboard builds.
   * A second onboarding for the tenant -> ALREADY_ONBOARDED.
   */
  async insertOnboarding({ institution, classes = [], sections = [],
    subjects = [], classSubjects = [], terms = [], audit = [] }) {
    const tenantId = institution.tenantId;
    return this.#scoped(tenantId, async (tx) => {
      await tx.query(
        `INSERT INTO institution_institutions (${INSTITUTION_COLS}) ` +
          `VALUES (${placeholders(14)})`,
        institutionParams(institution));
      for (const c of classes) {
        await tx.query(
          `INSERT INTO institution_classes (${CLASS_COLS}) VALUES (${placeholders(12)})`,
          classParams(c));
      }
      for (const s of sections) {
        await tx.query(
          `INSERT INTO institution_sections (${SECTION_COLS}) VALUES (${placeholders(8)})`,
          sectionParams(s));
      }
      for (const s of subjects) {
        await tx.query(
          `INSERT INTO institution_subjects (${SUBJECT_COLS}) VALUES (${placeholders(7)})`,
          subjectParams(s));
      }
      for (const l of classSubjects) {
        await tx.query(
          `INSERT INTO institution_class_subjects (${LINK_COLS}) VALUES (${placeholders(7)})`,
          linkParams(l));
      }
      for (const t of terms) {
        await tx.query(
          "INSERT INTO institution_terms (id, tenant_id, institution_id, code, " +
            "name_en, name_bn, ordinal, academic_year, starts_on, ends_on, " +
            `status, created_at, updated_at) VALUES (${placeholders(13)})`,
          termParams(t));
      }
      for (const a of audit) await this.#insertAudit(tx, a);
      return structuredClone(institution);
    });
  }

  async getInstitution(tenantId) {
    const { rows } = await this.#scoped(tenantId, (q) => q.query(
      `SELECT ${INSTITUTION_COLS} FROM institution_institutions WHERE tenant_id = $1`,
      [tenantId]));
    return rows.length ? toInstitution(rows[0]) : null;
  }

  // ---- structure mutations after onboarding ----
  async upsertClass(cls) {
    await this.#scoped(cls.tenantId, (q) =>
      this.#upsert(q, "institution_classes", CLASS_COLS, classParams(cls)));
    return structuredClone(cls);
  }
  async upsertSection(section) {
    await this.#scoped(section.tenantId, (q) =>
      this.#upsert(q, "institution_sections", SECTION_COLS, sectionParams(section)));
    return structuredClone(section);
  }
  async upsertSubject(subject) {
    await this.#scoped(subject.tenantId, (q) =>
      this.#upsert(q, "institution_subjects", SUBJECT_COLS, subjectParams(subject)));
    return structuredClone(subject);
  }
  /** Insert-only: a duplicate link is DUPLICATE, never a silent merge. */
  async insertClassSubject(link) {
    await this.#scoped(link.tenantId, (q) => q.query(
      `INSERT INTO institution_class_subjects (${LINK_COLS}) VALUES (${placeholders(7)})`,
      linkParams(link)));
    return structuredClone(link);
  }
  async upsertTerm(term) {
    await this.#scoped(term.tenantId, (q) => this.#upsert(
      q, "institution_terms",
      "id, tenant_id, institution_id, code, name_en, name_bn, ordinal, " +
        "academic_year, starts_on, ends_on, status, created_at, updated_at",
      termParams(term)));
    return structuredClone(term);
  }

  /** Archive a class and its active sections atomically (never delete). */
  async archiveClass(tenantId, classId, at) {
    return this.#scoped(tenantId, async (tx) => {
      const { rows } = await tx.query(
        "UPDATE institution_classes SET status = 'archived', updated_at = $3 " +
          "WHERE tenant_id = $1 AND id = $2 RETURNING id",
        [tenantId, classId, at]);
      if (!rows.length) {
        throw new InstitutionError("NOT_FOUND", "class not found");
      }
      const sections = await tx.query(
        "UPDATE institution_sections SET status = 'archived', updated_at = $3 " +
          "WHERE tenant_id = $1 AND class_id = $2 AND status = 'active' " +
          "RETURNING id",
        [tenantId, classId, at]);
      return { classId, archivedSections: sections.rows.length };
    });
  }

  async #insertAudit(q, event) {
    await q.query(
      `INSERT INTO institution_audit_log (${AUDIT_COLS}) ` +
        "VALUES ($1,$2,$3,$4,$5::jsonb,$6) ON CONFLICT (id) DO NOTHING",
      [event.id, event.tenantId, event.actorId, event.action,
        JSON.stringify(event.detail ?? {}), event.at]);
  }
  async appendAudit(event) {
    await this.#scoped(event.tenantId, (q) => this.#insertAudit(q, event));
  }
  async listAudit(tenantId, limit = 1000) {
    const { rows } = await this.#scoped(tenantId, (q) => q.query(
      `SELECT ${AUDIT_COLS} FROM institution_audit_log WHERE tenant_id = $1 ` +
        "ORDER BY created_at, id LIMIT $2",
      [tenantId, limit]));
    return rows.map(toAudit);
  }

  // ---- kill switch (platform state; writes are service-role only) ----
  async loadKillSwitch() {
    return this.#guard(async () => {
      const { rows } = await this.db.query(
        "SELECT flag, enabled FROM institution_kill_switch");
      const flags = { module: true, onboarding: true, structureMutation: true };
      for (const r of rows) if (r.flag in flags) flags[r.flag] = r.enabled;
      return flags;
    });
  }
  async setKillSwitch(flag, enabled, { by = null, reason = null, at } = {}) {
    return this.#guard(async () => {
      await this.db.query(
        "INSERT INTO institution_kill_switch " +
          "(flag, enabled, changed_by, reason, changed_at) VALUES ($1,$2,$3,$4,$5) " +
          "ON CONFLICT (flag) DO UPDATE SET enabled = EXCLUDED.enabled, " +
          "changed_by = EXCLUDED.changed_by, reason = EXCLUDED.reason, " +
          "changed_at = EXCLUDED.changed_at",
        [flag, Boolean(enabled), by, reason, at ?? new Date().toISOString()]);
    });
  }

  // ---- snapshot / hydrate ----

  /** One tenant's whole structure in the service's record shapes. */
  async loadSnapshot(tenantId) {
    return this.#scoped(tenantId, async (q) => {
      const institution = await q.query(
        `SELECT ${INSTITUTION_COLS} FROM institution_institutions WHERE tenant_id = $1`,
        [tenantId]);
      const classes = await q.query(
        `SELECT ${CLASS_COLS} FROM institution_classes WHERE tenant_id = $1 ` +
          "ORDER BY ordinal, code",
        [tenantId]);
      const sections = await q.query(
        "SELECT s.id, s.tenant_id, s.class_id, c.code AS class_code, s.name, " +
          "s.ordinal, s.status, s.created_at, s.updated_at " +
          "FROM institution_sections s JOIN institution_classes c " +
          "ON c.tenant_id = s.tenant_id AND c.id = s.class_id " +
          "WHERE s.tenant_id = $1 ORDER BY s.class_id, s.ordinal",
        [tenantId]);
      const subjects = await q.query(
        `SELECT ${SUBJECT_COLS} FROM institution_subjects WHERE tenant_id = $1 ` +
          "ORDER BY code",
        [tenantId]);
      const links = await q.query(
        "SELECT l.id, l.tenant_id, l.class_id, l.section_id, l.subject_id, " +
          "sub.code AS subject_code, l.kind, l.created_at " +
          "FROM institution_class_subjects l JOIN institution_subjects sub " +
          "ON sub.tenant_id = l.tenant_id AND sub.id = l.subject_id " +
          "WHERE l.tenant_id = $1 ORDER BY l.created_at, l.id",
        [tenantId]);
      const terms = await q.query(
        `SELECT ${TERM_COLS} FROM institution_terms WHERE tenant_id = $1 ` +
          "ORDER BY academic_year, ordinal",
        [tenantId]);
      const audit = await q.query(
        `SELECT ${AUDIT_COLS} FROM institution_audit_log WHERE tenant_id = $1 ` +
          "ORDER BY created_at, id",
        [tenantId]);
      return {
        institution: institution.rows.length
          ? toInstitution(institution.rows[0]) : null,
        classes: classes.rows.map(toClass),
        sections: sections.rows.map(toSection),
        subjects: subjects.rows.map(toSubject),
        classSubjects: links.rows.map(toLink),
        terms: terms.rows.map(toTerm),
        audit: audit.rows.map(toAudit),
      };
    });
  }

  /**
   * Load a ready-to-use InstitutionService for one tenant, with the
   * persisted kill-switch flags applied. A tenant with no institution
   * hydrates empty (onboarding then works as usual).
   */
  async hydrate(tenantId, { serviceOptions = {} } = {}) {
    const snapshot = await this.loadSnapshot(tenantId);
    const flags = await this.loadKillSwitch();
    const service = new InstitutionService({
      ...serviceOptions,
      killSwitch: serviceOptions.killSwitch ??
        new KillSwitch({ flags, now: serviceOptions.now }),
    });
    if (snapshot.institution) {
      service.institutions.set(tenantId, snapshot.institution);
    }
    for (const c of snapshot.classes) service.classes.set(c.id, c);
    for (const s of snapshot.sections) service.sections.set(s.id, s);
    for (const s of snapshot.subjects) service.subjects.set(s.id, s);
    for (const l of snapshot.classSubjects) service.classSubjects.set(l.id, l);
    for (const t of snapshot.terms) service.terms.set(t.id, t);
    service.audit.push(...snapshot.audit);
    return service;
  }
}

export function createPostgresInstitutionStore(db) {
  return new PostgresInstitutionStore(db);
}
