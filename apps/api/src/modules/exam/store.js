import { fail } from "./errors.js";

/**
 * In-memory reference store, tenant-isolated by construction: every method
 * takes tenantId and only ever touches that tenant's bucket. There is no
 * cross-tenant read path (the SQL migration mirrors this with RLS). Swap
 * the Maps for the migration tables in production, keeping the same tenant
 * predicate on every query. Callers get structured clones, never live refs.
 */
export class ExamStore {
  constructor({ maxExamsPerTenant = 100_000, maxAttemptsPerTenant = 1_000_000, idgen } = {}) {
    this.maxExamsPerTenant = maxExamsPerTenant;
    this.maxAttemptsPerTenant = maxAttemptsPerTenant;
    this.tenants = new Map(); // tenantId -> { exams: Map, attempts: Map }
    this.seq = 0;
    this.idgen = idgen ?? ((prefix) => `${prefix}_${(++this.seq).toString(36)}_${Date.now().toString(36)}`);
  }
  #bucket(tenantId, create = false) {
    let b = this.tenants.get(tenantId);
    if (!b && create) { b = { exams: new Map(), attempts: new Map() }; this.tenants.set(tenantId, b); }
    return b ?? null;
  }
  nextId(prefix) { return this.idgen(prefix); }

  insertExam(exam) {
    const b = this.#bucket(exam.tenantId, true);
    if (b.exams.has(exam.id)) fail("CONFLICT", `exam "${exam.id}" already exists in this tenant`);
    if (b.exams.size >= this.maxExamsPerTenant)
      fail("TENANT_CAPACITY", `tenant exam capacity reached (${this.maxExamsPerTenant})`);
    b.exams.set(exam.id, exam);
    return exam;
  }
  getExam(tenantId, examId) { return this.#bucket(tenantId)?.exams.get(examId) ?? null; }
  listExams(tenantId) { return [...(this.#bucket(tenantId)?.exams.values() ?? [])]; }

  insertAttempt(attempt) {
    const b = this.#bucket(attempt.tenantId, true);
    if (b.attempts.has(attempt.id)) fail("CONFLICT", `attempt "${attempt.id}" already exists in this tenant`);
    if (b.attempts.size >= this.maxAttemptsPerTenant)
      fail("TENANT_CAPACITY", `tenant attempt capacity reached (${this.maxAttemptsPerTenant}); refusing rather than dropping records`);
    b.attempts.set(attempt.id, attempt);
    return attempt;
  }
  getAttempt(tenantId, attemptId) { return this.#bucket(tenantId)?.attempts.get(attemptId) ?? null; }
  attemptsForExam(tenantId, examId) {
    return [...(this.#bucket(tenantId)?.attempts.values() ?? [])].filter((a) => a.examId === examId);
  }
  attemptsForStudent(tenantId, examId, studentId) {
    return this.attemptsForExam(tenantId, examId).filter((a) => a.studentId === studentId);
  }
}
