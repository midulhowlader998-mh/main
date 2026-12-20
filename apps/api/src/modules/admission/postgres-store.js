import { AdmissionError } from "./errors.js";
import { AdmissionService } from "./service.js";
import { KillSwitch } from "./kill-switch.js";

/**
 * PostgreSQL persistence for Admission over the packages/db adapter port.
 *
 * Host wiring (coordinator-owned):
 *   import { createPostgresAdapter } from ".../packages/db/src/index.js";
 *   const pg = new PostgresAdmissionStore(createPostgresAdapter({ env }));
 *   const service = await pg.hydrate({ serviceOptions });
 * Requires migrations 0001 + 0002 + 0003 + 0004 applied (0003
 * persists the kill-switch history; 0004 makes it deny-all).
 *
 * Honest scope: AdmissionService is synchronous over in-memory
 * Maps, so this adapter is the durable layer beside it, NOT a
 * drop-in store: hydrate() loads a snapshot at boot and the write
 * methods persist each record in the exact shapes the service
 * produces. Wiring every service mutation through to these writes
 * is host/coordinator work; nothing here claims the live service is
 * already database-backed, document files themselves are never
 * stored here (fileRef/checksum only, as in the service), and no
 * live PostgreSQL has been exercised by the tests (recording fake
 * pool).
 *
 * Isolation: cycles/applications/documents/reviews/audit are FORCE
 * RLS by institution_id (0002: institution is the tenant); writes
 * run through db.withTenant(institutionId), so application/document/
 * review writes take the institutionId explicitly. Kill-switch
 * history and the whole-store hydrate run on the plain connection,
 * which must be the BYPASSRLS service role. Seat capacity is also
 * enforced by the 0001 trigger; its refusal maps to
 * CAPACITY_BELOW_ALLOCATED. Scores are NUMERIC(5,2) and round-trip
 * at 2 decimal places; size_bytes is BIGINT (pg returns strings).
 */

const CYCLE_COLS =
  "id, institution_id, title, program, session, status, capacity, " +
  "opens_at, closes_at, offer_validity_days, ranking, created_by, " +
  "opened_at, closed_at, created_at, updated_at";
const APPLICATION_COLS =
  "id, cycle_id, applicant_id, full_name, contact_email, contact_phone, " +
  "previous_institution, statement, answers, status, score, " +
  "assigned_reviewer_id, submitted_at, waitlisted_at, offered_at, " +
  "offer_expires_at, accepted_at, enrolled_at, decided_at, " +
  "decision_reason, created_at, updated_at";
const DOCUMENT_COLS =
  "id, application_id, cycle_id, key, label, required, status, file_ref, " +
  "file_name, mime_type, size_bytes, checksum_sha256, version, " +
  "submitted_at, verified_by, verified_at, rejected_by, rejected_at, " +
  "rejection_reason, created_at, updated_at";
const REVIEW_COLS =
  "id, application_id, cycle_id, actor_id, decision, score, note, reason, created_at";

function iso(value) {
  if (value instanceof Date) return value.toISOString();
  return new Date(value).toISOString();
}
function isoOpt(value) {
  return value === null || value === undefined ? null : iso(value);
}
function bigintOpt(value, field) {
  if (value === null || value === undefined) return null;
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isSafeInteger(n)) {
    throw new Error(`admission ${field} is not a safe integer: ${String(value)}`);
  }
  return n;
}
function scoreOpt(value) {
  return value === null || value === undefined ? null : Number(value);
}

function toCycle(r, requiredDocuments = [], reviewerIds = []) {
  return {
    id: r.id, institutionId: r.institution_id, title: r.title,
    program: r.program ?? null, session: r.session ?? null,
    status: r.status, capacity: r.capacity,
    opensAt: isoOpt(r.opens_at), closesAt: isoOpt(r.closes_at),
    offerValidityDays: r.offer_validity_days, ranking: r.ranking,
    requiredDocuments, reviewerIds, createdBy: r.created_by,
    createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
    openedAt: isoOpt(r.opened_at), closedAt: isoOpt(r.closed_at),
  };
}
function toApplication(r) {
  return {
    id: r.id, cycleId: r.cycle_id, applicantId: r.applicant_id,
    fullName: r.full_name, contactEmail: r.contact_email ?? null,
    contactPhone: r.contact_phone ?? null,
    previousInstitution: r.previous_institution ?? null,
    statement: r.statement ?? null,
    answers: structuredClone(r.answers ?? {}), status: r.status,
    score: scoreOpt(r.score),
    assignedReviewerId: r.assigned_reviewer_id ?? null,
    submittedAt: isoOpt(r.submitted_at),
    waitlistedAt: isoOpt(r.waitlisted_at), offeredAt: isoOpt(r.offered_at),
    offerExpiresAt: isoOpt(r.offer_expires_at),
    acceptedAt: isoOpt(r.accepted_at), enrolledAt: isoOpt(r.enrolled_at),
    decidedAt: isoOpt(r.decided_at),
    decisionReason: r.decision_reason ?? null,
    createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
  };
}
function toDocument(r) {
  return {
    id: r.id, applicationId: r.application_id, cycleId: r.cycle_id,
    key: r.key, label: r.label, required: r.required, status: r.status,
    fileRef: r.file_ref ?? null, fileName: r.file_name ?? null,
    mimeType: r.mime_type ?? null,
    sizeBytes: bigintOpt(r.size_bytes, "size_bytes"),
    checksumSha256: r.checksum_sha256 ?? null, version: r.version,
    submittedAt: isoOpt(r.submitted_at),
    verifiedBy: r.verified_by ?? null, verifiedAt: isoOpt(r.verified_at),
    rejectedBy: r.rejected_by ?? null, rejectedAt: isoOpt(r.rejected_at),
    rejectionReason: r.rejection_reason ?? null,
    createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
  };
}
function toReview(r) {
  return {
    id: r.id, applicationId: r.application_id, cycleId: r.cycle_id,
    actorId: r.actor_id, decision: r.decision, score: scoreOpt(r.score),
    note: r.note ?? null, reason: r.reason ?? null, at: iso(r.created_at),
  };
}

function mapDbError(err) {
  if (err instanceof AdmissionError) return err;
  const cause = err?.cause ?? err;
  if (cause?.code === "23514" &&
      String(cause.message ?? "").includes("seat capacity exceeded")) {
    return new AdmissionError("CAPACITY_BELOW_ALLOCATED",
      "admission seat capacity exceeded for this cycle");
  }
  if (cause?.code === "23505") {
    const constraint = String(cause.constraint ?? "");
    if (constraint.includes("live_uniq")) {
      return new AdmissionError("APPLICATION_ALREADY_EXISTS",
        "applicant already has a live application in this cycle");
    }
    return new AdmissionError("CONFLICT",
      `unique constraint violated (${constraint || "unknown"}); re-read and retry`);
  }
  return null;
}

const placeholders = (n) =>
  Array.from({ length: n }, (_, i) => `$${i + 1}`).join(",");

export class PostgresAdmissionStore {
  constructor(db) {
    if (!db || typeof db.query !== "function" ||
        typeof db.transaction !== "function") {
      throw new TypeError(
        "PostgresAdmissionStore needs a packages/db adapter ({ query, transaction, withTenant })");
    }
    this.db = db;
  }

  async #guard(fn) {
    try { return await fn(); }
    catch (err) { throw mapDbError(err) ?? err; }
  }

  async #institution(institutionId, fn) {
    if (typeof this.db.withTenant === "function") {
      return this.db.withTenant(institutionId, fn);
    }
    return this.db.transaction(fn);
  }

  async #upsert(tx, table, cols, params) {
    const sets = cols.split(", ")
      .filter((col) => col !== "id" && col !== "created_at")
      .map((col) => `${col} = EXCLUDED.${col}`).join(", ");
    const { rows } = await tx.query(
      `INSERT INTO ${table} (${cols}) VALUES (${placeholders(params.length)}) ` +
        `ON CONFLICT (id) DO UPDATE SET ${sets} RETURNING ${cols}`,
      params);
    return rows[0];
  }

  /** Upsert a cycle with its reviewer + required-document sets atomically. */
  async upsertCycle(cycle) {
    return this.#guard(() => this.#institution(cycle.institutionId, async (tx) => {
      const row = await this.#upsert(tx, "admission_cycles", CYCLE_COLS,
        [cycle.id, cycle.institutionId, cycle.title, cycle.program ?? null,
          cycle.session ?? null, cycle.status, cycle.capacity,
          cycle.opensAt ?? null, cycle.closesAt ?? null,
          cycle.offerValidityDays, cycle.ranking, cycle.createdBy,
          cycle.openedAt ?? null, cycle.closedAt ?? null, cycle.createdAt,
          cycle.updatedAt]);
      await tx.query(
        "DELETE FROM admission_cycle_reviewers WHERE cycle_id = $1", [cycle.id]);
      for (const reviewerId of cycle.reviewerIds ?? []) {
        await tx.query(
          "INSERT INTO admission_cycle_reviewers (cycle_id, reviewer_id) VALUES ($1,$2)",
          [cycle.id, reviewerId]);
      }
      await tx.query(
        "DELETE FROM admission_required_documents WHERE cycle_id = $1", [cycle.id]);
      for (const spec of cycle.requiredDocuments ?? []) {
        await tx.query(
          "INSERT INTO admission_required_documents (cycle_id, key, label, required) " +
            `VALUES (${placeholders(4)})`,
          [cycle.id, spec.key, spec.label, Boolean(spec.required)]);
      }
      return toCycle(row, structuredClone(cycle.requiredDocuments ?? []),
        [...(cycle.reviewerIds ?? [])]);
    }));
  }

  async upsertApplication(application, institutionId) {
    return this.#guard(() => this.#institution(institutionId, async (tx) =>
      toApplication(await this.#upsert(tx, "admission_applications",
        APPLICATION_COLS,
        [application.id, application.cycleId, application.applicantId,
          application.fullName, application.contactEmail ?? null,
          application.contactPhone ?? null,
          application.previousInstitution ?? null,
          application.statement ?? null,
          JSON.stringify(application.answers ?? {}), application.status,
          application.score ?? null, application.assignedReviewerId ?? null,
          application.submittedAt ?? null, application.waitlistedAt ?? null,
          application.offeredAt ?? null, application.offerExpiresAt ?? null,
          application.acceptedAt ?? null, application.enrolledAt ?? null,
          application.decidedAt ?? null, application.decisionReason ?? null,
          application.createdAt, application.updatedAt]))));
  }

  async upsertDocument(document, institutionId) {
    return this.#guard(() => this.#institution(institutionId, async (tx) =>
      toDocument(await this.#upsert(tx, "admission_documents", DOCUMENT_COLS,
        [document.id, document.applicationId, document.cycleId, document.key,
          document.label, Boolean(document.required), document.status,
          document.fileRef ?? null, document.fileName ?? null,
          document.mimeType ?? null, document.sizeBytes ?? null,
          document.checksumSha256 ?? null, document.version,
          document.submittedAt ?? null, document.verifiedBy ?? null,
          document.verifiedAt ?? null, document.rejectedBy ?? null,
          document.rejectedAt ?? null, document.rejectionReason ?? null,
          document.createdAt, document.updatedAt]))));
  }

  /** Append one review decision (append-only history). */
  async insertReview(review, institutionId) {
    return this.#guard(() => this.#institution(institutionId, async (tx) => {
      const { rows } = await tx.query(
        `INSERT INTO admission_reviews (${REVIEW_COLS}) ` +
          `VALUES (${placeholders(9)}) ON CONFLICT (id) DO NOTHING ` +
          `RETURNING ${REVIEW_COLS}`,
        [review.id, review.applicationId, review.cycleId, review.actorId,
          review.decision, review.score ?? null, review.note ?? null,
          review.reason ?? null, review.at]);
      return rows.length ? toReview(rows[0]) : structuredClone(review);
    }));
  }

  async insertAudit(entry, { institutionId = null } = {}) {
    const run = async (tx) => {
      await tx.query(
        "INSERT INTO admission_audit_log (id, action, entity_id, detail, created_at, tenant_id) " +
          `VALUES (${placeholders(6)}) ON CONFLICT (id) DO NOTHING`,
        [entry.id, entry.action, entry.entityId,
          JSON.stringify(entry.detail ?? {}), entry.at, institutionId]);
    };
    return this.#guard(() => institutionId === null
      ? this.db.transaction(run)
      : this.#institution(institutionId, run));
  }

  async setKillSwitchFlag(record) {
    return this.#guard(async () => {
      await this.db.query(
        "INSERT INTO admission_kill_switch_history (flag, value, actor_id, reason, created_at) " +
          `VALUES (${placeholders(5)})`,
        [record.flag, Boolean(record.value), record.by,
          record.reason ?? null, record.at]);
      return { ...record };
    });
  }

  // ---- snapshot / hydrate (service connection only; see header) ----

  async loadSnapshot() {
    return this.#guard(async () => {
      const cycles = await this.db.query(
        `SELECT ${CYCLE_COLS} FROM admission_cycles ORDER BY created_at, id`);
      const reviewers = await this.db.query(
        "SELECT cycle_id, reviewer_id FROM admission_cycle_reviewers " +
          "ORDER BY cycle_id, reviewer_id");
      const required = await this.db.query(
        "SELECT cycle_id, key, label, required FROM admission_required_documents " +
          "ORDER BY cycle_id, key");
      const applications = await this.db.query(
        `SELECT ${APPLICATION_COLS} FROM admission_applications ORDER BY created_at, id`);
      const documents = await this.db.query(
        `SELECT ${DOCUMENT_COLS} FROM admission_documents ORDER BY created_at, id`);
      const reviews = await this.db.query(
        `SELECT ${REVIEW_COLS} FROM admission_reviews ORDER BY created_at, id`);
      const audit = await this.db.query(
        "SELECT id, action, entity_id, detail, created_at " +
          "FROM admission_audit_log ORDER BY created_at, id");
      const killSwitch = await this.db.query(
        "SELECT flag, value, actor_id, reason, created_at " +
          "FROM admission_kill_switch_history ORDER BY id");
      return {
        cycles: cycles.rows.map((r) => toCycle(r,
          required.rows.filter((d) => d.cycle_id === r.id)
            .map((d) => ({ key: d.key, label: d.label, required: d.required })),
          reviewers.rows.filter((v) => v.cycle_id === r.id)
            .map((v) => v.reviewer_id))),
        applications: applications.rows.map(toApplication),
        documents: documents.rows.map(toDocument),
        reviews: reviews.rows.map(toReview),
        audit: audit.rows.map((r) => ({
          id: r.id, action: r.action, entityId: r.entity_id,
          detail: structuredClone(r.detail ?? {}), at: iso(r.created_at),
        })),
        killSwitchHistory: killSwitch.rows.map((r) => ({
          flag: r.flag, value: r.value, by: r.actor_id,
          reason: r.reason ?? null, at: iso(r.created_at),
        })),
      };
    });
  }

  async hydrate({ serviceOptions = {} } = {}) {
    const snapshot = await this.loadSnapshot();
    const killSwitch = serviceOptions.killSwitch instanceof KillSwitch
      ? serviceOptions.killSwitch
      : new KillSwitch({ now: serviceOptions.now, ...(serviceOptions.killSwitch ?? {}) });
    for (const record of snapshot.killSwitchHistory) {
      if (record.flag in killSwitch.flags) {
        killSwitch.flags[record.flag] = record.value;
      }
    }
    killSwitch.history = snapshot.killSwitchHistory;
    const service = new AdmissionService({ ...serviceOptions, killSwitch });
    for (const cycle of snapshot.cycles) service.cycles.set(cycle.id, cycle);
    for (const app of snapshot.applications) {
      service.applications.set(app.id, app);
    }
    for (const doc of snapshot.documents) service.documents.set(doc.id, doc);
    service.reviews = snapshot.reviews;
    service.audit = snapshot.audit;
    return service;
  }
}

export function createPostgresAdmissionStore(db) {
  return new PostgresAdmissionStore(db);
}
