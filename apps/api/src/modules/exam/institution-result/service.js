// Institution result service (steps 266-270): result computation from
// a complete mark set, grade bands snapshotted per sheet, merit ranking
// for passed students only, four-eyes publish, withdraw/republish, and
// correction revisions that preserve every prior published result.
// School/college/madrasa/university/polytechnic/coaching alike (the
// institution type is data). No result without marks: an incomplete
// mark set is rejected with the missing count, an absence is never a
// fake 0, and computation is server-side in integer hundredths so it
// re-verifies exactly. In-memory reference store; migrations/ mirrors
// it in PostgreSQL (not yet run live). Actor comes from the host
// session argument only; tenant/role/status in payloads are ignored.
import { randomUUID, createHash } from "node:crypto";
import { fail } from "./errors.js";

export const RESULT_STATUSES = Object.freeze(["draft", "published", "withdrawn"]);
export const INSTITUTION_TYPES = Object.freeze([
  "school", "college", "madrasa", "university", "polytechnic", "coaching", "custom",
]);
// Documented default (Bangladesh school/college bands). A sheet may
// carry its own bands; either way the bands used are snapshotted into
// the sheet, so a later rule change never rewrites an old result.
export const DEFAULT_GRADE_BANDS = Object.freeze([
  { minPercentage: 80, grade: "A+", gradePoint: 5 },
  { minPercentage: 70, grade: "A", gradePoint: 4 },
  { minPercentage: 60, grade: "A-", gradePoint: 3.5 },
  { minPercentage: 50, grade: "B", gradePoint: 3 },
  { minPercentage: 40, grade: "C", gradePoint: 2 },
  { minPercentage: 33, grade: "D", gradePoint: 1 },
  { minPercentage: 0, grade: "F", gradePoint: 0 },
]);
const MANAGERS = new Set(["owner", "admin"]);
const READ_ALL = new Set(["owner", "admin", "staff"]);
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const RATE_LIMIT = 120;
const RATE_WINDOW_MS = 60_000;

const fingerprint = (obj) => createHash("sha256").update(JSON.stringify(obj)).digest("hex");
const cents = (v) => Math.round(v * 100);
// Half-up division on integers: round(num/den) without float noise.
const divRound = (num, den) => Math.floor((2 * num + den) / (2 * den));
const pctCents = (scoreC, fullC) => divRound(scoreC * 10000, fullC);

function reqString(v, max) {
  if (typeof v !== "string") fail("VALIDATION");
  const t = v.trim().replace(/\s+/g, " ");
  if (!t || t.length > max) fail("VALIDATION");
  return t;
}
function optString(v, max) {
  if (v === undefined || v === null) return null;
  return reqString(v, max);
}
function reqId(v) {
  if (typeof v !== "string" || !ID_RE.test(v)) fail("VALIDATION");
  return v;
}
function optId(v) {
  if (v === undefined || v === null) return null;
  return reqId(v);
}
// Marks/percentages/points may be fractional but only to two decimals.
function reqNumber(v, { min, max, allowMin = true }) {
  if (typeof v !== "number" || !Number.isFinite(v)) fail("VALIDATION");
  if (v < min || v > max || (!allowMin && v === min)) fail("VALIDATION");
  if (Math.abs(Math.round(v * 100) - v * 100) > 1e-9) fail("VALIDATION");
  return Math.round(v * 100) / 100;
}

function validateBands(input) {
  if (input === undefined || input === null)
    return DEFAULT_GRADE_BANDS.map((b) => ({ ...b }));
  if (!Array.isArray(input) || !input.length || input.length > 20) fail("VALIDATION");
  const bands = input.map((b) => {
    if (!b || typeof b !== "object") fail("VALIDATION");
    return {
      minPercentage: reqNumber(b.minPercentage, { min: 0, max: 100 }),
      grade: reqString(b.grade, 10),
      gradePoint: reqNumber(b.gradePoint, { min: 0, max: 5 }),
    };
  }).sort((x, y) => y.minPercentage - x.minPercentage);
  if (bands[bands.length - 1].minPercentage !== 0) fail("VALIDATION");
  const grades = new Set();
  for (let i = 0; i < bands.length; i++) {
    if (grades.has(bands[i].grade.toLowerCase())) fail("VALIDATION");
    grades.add(bands[i].grade.toLowerCase());
    if (i > 0) {
      if (bands[i].minPercentage === bands[i - 1].minPercentage) fail("VALIDATION");
      if (bands[i].gradePoint > bands[i - 1].gradePoint) fail("VALIDATION");
    }
  }
  return bands;
}

function validateSubjects(input) {
  if (!Array.isArray(input) || !input.length || input.length > 50) fail("VALIDATION");
  const seen = new Set();
  return input.map((s) => {
    if (!s || typeof s !== "object") fail("VALIDATION");
    const subject = {
      subjectId: reqId(s.subjectId),
      nameBn: reqString(s.nameBn, 120),
      nameEn: reqString(s.nameEn, 120),
      fullMarks: reqNumber(s.fullMarks, { min: 0, max: 1000, allowMin: false }),
      // Pass marks are explicit per subject — never assumed.
      passMarks: reqNumber(s.passMarks, { min: 0, max: 1000 }),
    };
    if (subject.passMarks > subject.fullMarks) fail("VALIDATION");
    if (seen.has(subject.subjectId)) fail("VALIDATION");
    seen.add(subject.subjectId);
    return subject;
  });
}

// Normalise + completeness-check the mark set. Every candidate x
// subject needs a mark or an absence; anything missing rejects the
// whole sheet with the missing count and nothing written.
function validateCandidates(input, subjects) {
  if (!Array.isArray(input) || !input.length || input.length > 2000) fail("VALIDATION");
  const byId = new Map(subjects.map((s) => [s.subjectId, s]));
  const seenStudents = new Set();
  let missing = 0;
  const candidates = input.map((c) => {
    if (!c || typeof c !== "object") fail("VALIDATION");
    const studentId = reqId(c.studentId);
    if (seenStudents.has(studentId)) fail("VALIDATION");
    seenStudents.add(studentId);
    const roll = optString(c.roll, 40);
    if (c.marks !== undefined && !Array.isArray(c.marks)) fail("VALIDATION");
    const seenSubjects = new Set();
    const marks = (c.marks ?? []).map((m) => {
      if (!m || typeof m !== "object") fail("VALIDATION");
      const subject = byId.get(reqId(m.subjectId));
      if (!subject || seenSubjects.has(subject.subjectId)) fail("VALIDATION");
      seenSubjects.add(subject.subjectId);
      const absent = m.absent === true;
      let score = null;
      if (absent) {
        if (m.score !== undefined && m.score !== null) fail("VALIDATION");
      } else {
        score = reqNumber(m.score, { min: 0, max: 1000 });
        if (score > subject.fullMarks) fail("MARK_ABOVE_FULL");
      }
      return { subjectId: subject.subjectId, absent, score, sourceMarkId: optId(m.sourceMarkId) };
    });
    missing += subjects.length - seenSubjects.size;
    // Canonical order (subject order) so the snapshot hash is stable.
    marks.sort((x, y) => subjects.findIndex((s) => s.subjectId === x.subjectId) -
      subjects.findIndex((s) => s.subjectId === y.subjectId));
    return { studentId, roll, marks };
  });
  if (missing) fail("INCOMPLETE_MARKS", { missing });
  return candidates;
}

// Pure computation over a validated mark set. Absent in any subject ->
// status "absent" with null total/percentage/GPA/rank (a partial sum
// is never dressed up as a result). Failed in any subject -> GPA null.
// Merit rank: passed students only, competition ranking on total.
export function computeEntries(subjects, bands, candidates) {
  const totalFullC = subjects.reduce((t, s) => t + cents(s.fullMarks), 0);
  const entries = candidates.map((c) => {
    const subjectRows = subjects.map((s) => {
      const m = c.marks.find((x) => x.subjectId === s.subjectId);
      if (m.absent)
        return { subjectId: s.subjectId, absent: true, score: null,
          percentage: null, grade: null, gradePoint: null, passed: null };
      const pC = pctCents(cents(m.score), cents(s.fullMarks));
      const band = bands.find((b) => pC >= cents(b.minPercentage));
      return { subjectId: s.subjectId, absent: false, score: m.score,
        percentage: pC / 100, grade: band.grade, gradePoint: band.gradePoint,
        passed: cents(m.score) >= cents(s.passMarks) };
    });
    const base = { studentId: c.studentId, roll: c.roll, subjects: subjectRows,
      totalFull: totalFullC / 100 };
    if (subjectRows.some((r) => r.absent))
      return { ...base, status: "absent", total: null, percentage: null, gpa: null, rank: null };
    const totalC = subjectRows.reduce((t, r) => t + cents(r.score), 0);
    const passed = subjectRows.every((r) => r.passed);
    return { ...base, status: passed ? "passed" : "failed",
      total: totalC / 100, percentage: pctCents(totalC, totalFullC) / 100,
      gpa: passed
        ? divRound(subjectRows.reduce((t, r) => t + cents(r.gradePoint), 0),
            subjectRows.length) / 100
        : null,
      rank: null };
  });
  const ranked = entries.filter((e) => e.status === "passed")
    .sort((x, y) => cents(y.total) - cents(x.total) ||
      x.studentId.localeCompare(y.studentId));
  ranked.forEach((e, i) => {
    e.rank = i > 0 && cents(ranked[i - 1].total) === cents(e.total)
      ? ranked[i - 1].rank : i + 1;
  });
  return entries;
}

const marksHash = (subjects, bands, candidates) =>
  fingerprint({ subjects, bands, candidates });

export class InstitutionResultService {
  constructor({ auditSink = null, now = () => Date.now() } = {}) {
    this.auditSink = auditSink;
    this.now = now;
    this.state = { sheets: [], corrections: [], audit: [], idempotency: [] };
    this.rate = new Map();
  }

  actor(actor) {
    if (!actor || typeof actor !== "object") fail("UNAUTHENTICATED");
    const childStudentIds = Array.isArray(actor.childStudentIds)
      ? actor.childStudentIds.filter((x) => typeof x === "string" && ID_RE.test(x))
      : [];
    return {
      tenantId: reqId(actor.tenantId), userId: reqId(actor.userId),
      role: reqString(actor.role, 40), isOps: actor.isOps === true,
      studentId: optId(actor.studentId), childStudentIds,
    };
  }
  checkRate(a) {
    const key = `${a.tenantId}:${a.userId}`;
    const t = this.now();
    const hits = (this.rate.get(key) ?? []).filter((x) => t - x < RATE_WINDOW_MS);
    if (hits.length >= RATE_LIMIT) fail("RATE_LIMITED");
    hits.push(t);
    this.rate.set(key, hits);
  }
  mutate(a, fn) {
    this.checkRate(a);
    const snapshot = structuredClone(this.state);
    try { return fn(); } catch (e) { this.state = snapshot; throw e; }
  }
  audit(a, sheetId, action, detail = {}) {
    const row = { id: randomUUID(), tenantId: a.tenantId, sheetId,
      actorId: a.userId, role: a.role, action, detail,
      at: new Date(this.now()).toISOString() };
    if (this.auditSink) {
      try { this.auditSink(structuredClone(row)); }
      catch { fail("AUDIT_UNAVAILABLE"); }
    }
    this.state.audit.push(row);
    return row;
  }
  sheet(a, sheetId) {
    const id = reqId(sheetId);
    const sheet = this.state.sheets.find((s) => s.tenantId === a.tenantId && s.id === id);
    if (!sheet) fail("NOT_FOUND");
    return sheet;
  }
  requireManager(a) { if (a.isOps || !MANAGERS.has(a.role)) fail("FORBIDDEN"); }
  touch(sheet) {
    sheet.version += 1;
    sheet.updatedAt = new Date(this.now()).toISOString();
  }
  checkVersion(sheet, expected) {
    if (expected !== undefined && expected !== null && expected !== sheet.version)
      fail("VERSION_CONFLICT");
  }
  idempotent(a, key, payload) {
    if (key === undefined || key === null) return null;
    const k = reqString(key, 128);
    const fp = fingerprint(payload);
    const prior = this.state.idempotency.find(
      (r) => r.tenantId === a.tenantId && r.actorId === a.userId && r.key === k);
    if (prior) {
      if (prior.fingerprint !== fp) fail("IDEMPOTENCY_CONFLICT");
      return { ...structuredClone(prior.result), duplicate: true };
    }
    return { key: k, fingerprint: fp };
  }
  rememberIdempotent(a, token, result) {
    if (!token || token.duplicate) return;
    this.state.idempotency.push({ tenantId: a.tenantId, actorId: a.userId,
      key: token.key, fingerprint: token.fingerprint,
      result: structuredClone(result) });
  }
  currentRevision(sheet) { return sheet.revisions[sheet.revisions.length - 1]; }

  summary(entries) {
    const passed = entries.filter((e) => e.status === "passed").length;
    const failed = entries.filter((e) => e.status === "failed").length;
    const absent = entries.filter((e) => e.status === "absent").length;
    return { candidates: entries.length, passed, failed, absent,
      passRatePercentage: entries.length
        ? pctCents(passed * 100, entries.length * 100) / 100 : null };
  }

  // Role-scoped read; null = no business seeing this sheet (caller
  // turns it into NOT_FOUND / drops it from lists, so an unpublished
  // child's result never leaks by probing ids).
  view(a, sheet) {
    const rev = this.currentRevision(sheet);
    const base = {
      id: sheet.id, institutionId: sheet.institutionId,
      institutionType: sheet.institutionType, classId: sheet.classId,
      academicYear: sheet.academicYear, examId: sheet.examId,
      nameBn: sheet.nameBn, nameEn: sheet.nameEn, status: sheet.status,
      version: sheet.version, revision: rev.revision,
      subjects: structuredClone(sheet.subjects),
      gradeBands: structuredClone(sheet.gradeBands),
      candidateCount: rev.entries.length,
      createdBy: sheet.createdBy, publishedBy: sheet.publishedBy,
      publishedAt: sheet.publishedAt,
    };
    if (READ_ALL.has(a.role) || a.isOps) {
      const merit = rev.entries.filter((e) => e.rank !== null)
        .sort((x, y) => x.rank - y.rank || x.studentId.localeCompare(y.studentId))
        .map((e) => ({ rank: e.rank, studentId: e.studentId, roll: e.roll,
          total: e.total, percentage: e.percentage, gpa: e.gpa }));
      return { ...base, entries: structuredClone(rev.entries), merit,
        summary: this.summary(rev.entries),
        pendingCorrection: this.pendingCorrection(sheet.id) };
    }
    if (a.role === "teacher")
      return { ...base, entries: [], merit: [], summary: this.summary(rev.entries) };
    if (a.role === "student" || a.role === "guardian") {
      if (sheet.status !== "published") return null;
      const mine = a.role === "student"
        ? (a.studentId ? [a.studentId] : []) : a.childStudentIds;
      const own = rev.entries.filter((e) => mine.includes(e.studentId));
      if (!own.length) return null;
      return { ...base, entries: structuredClone(own) };
    }
    return null;
  }
  pendingCorrection(sheetId) {
    const c = this.state.corrections.find(
      (x) => x.sheetId === sheetId && x.status === "pending");
    return c ? { id: c.id, reason: c.reason, requestedBy: c.requestedBy,
      changes: structuredClone(c.changes), at: c.at } : null;
  }

  // ---- lifecycle ------------------------------------------------------
  createSheet(actor, input = {}) {
    const a = this.actor(actor);
    this.requireManager(a);
    return this.mutate(a, () => {
      const data = {
        institutionId: reqId(input.institutionId),
        institutionType: reqString(input.institutionType, 40),
        classId: reqId(input.classId),
        academicYear: input.academicYear,
        examId: reqId(input.examId),
        nameBn: reqString(input.nameBn, 120),
        nameEn: reqString(input.nameEn, 120),
      };
      if (!INSTITUTION_TYPES.includes(data.institutionType)) fail("VALIDATION");
      if (!Number.isInteger(data.academicYear) ||
          data.academicYear < 2000 || data.academicYear > 2100) fail("VALIDATION");
      const subjects = validateSubjects(input.subjects);
      const gradeBands = validateBands(input.gradeBands);
      const candidates = validateCandidates(input.candidates, subjects);
      const token = this.idempotent(a, input.idempotencyKey,
        { data, subjects, gradeBands, candidates });
      if (token?.duplicate) return token;
      const clash = this.state.sheets.some((s) =>
        s.tenantId === a.tenantId && s.institutionId === data.institutionId &&
        s.classId === data.classId && s.academicYear === data.academicYear &&
        s.examId === data.examId);
      if (clash) fail("DUPLICATE_SHEET");
      const entries = computeEntries(subjects, gradeBands, candidates);
      const nowIso = new Date(this.now()).toISOString();
      const sheet = {
        id: randomUUID(), tenantId: a.tenantId, ...data, subjects, gradeBands,
        status: "draft", version: 1, createdBy: a.userId,
        publishedBy: null, publishedAt: null,
        revisions: [{ revision: 1, candidates, entries,
          hash: marksHash(subjects, gradeBands, candidates),
          reason: null, by: a.userId, at: nowIso }],
        createdAt: nowIso, updatedAt: nowIso,
      };
      this.state.sheets.push(sheet);
      this.audit(a, sheet.id, "result.create",
        { examId: data.examId, candidates: candidates.length,
          subjects: subjects.length, hash: sheet.revisions[0].hash });
      const result = this.view(a, sheet);
      this.rememberIdempotent(a, token, result);
      return result;
    });
  }

  publish(actor, sheetId, input = {}) {
    const a = this.actor(actor);
    this.requireManager(a);
    return this.mutate(a, () => {
      const sheet = this.sheet(a, sheetId);
      if (sheet.status !== "draft" && sheet.status !== "withdrawn")
        fail("INVALID_TRANSITION");
      this.checkVersion(sheet, input.expectedVersion);
      // Four-eyes: whoever computed the result cannot publish it.
      if (a.userId === sheet.createdBy) fail("PUBLISHER_MUST_DIFFER");
      sheet.status = "published";
      sheet.publishedBy = a.userId;
      sheet.publishedAt = new Date(this.now()).toISOString();
      this.touch(sheet);
      this.audit(a, sheet.id, "result.publish",
        { revision: this.currentRevision(sheet).revision });
      return this.view(a, sheet);
    });
  }

  withdraw(actor, sheetId, input = {}) {
    const a = this.actor(actor);
    this.requireManager(a);
    return this.mutate(a, () => {
      const sheet = this.sheet(a, sheetId);
      if (sheet.status !== "published") fail("INVALID_TRANSITION");
      this.checkVersion(sheet, input.expectedVersion);
      const reason = optString(input.reason, 500);
      if (!reason) fail("REASON_REQUIRED");
      sheet.status = "withdrawn";
      this.touch(sheet);
      this.audit(a, sheet.id, "result.withdraw", { reason });
      return this.view(a, sheet);
    });
  }

  // ---- corrections ------------------------------------------------------
  // Draft: reasoned correction recomputes immediately as a new
  // revision. Published: two-step — one manager requests, a different
  // manager approves; only then does the new revision take effect.
  // Every prior revision (mark set, hash, entries) is kept untouched.
  requestCorrection(actor, sheetId, input = {}) {
    const a = this.actor(actor);
    this.requireManager(a);
    return this.mutate(a, () => {
      const sheet = this.sheet(a, sheetId);
      if (sheet.status === "withdrawn") fail("SHEET_LOCKED");
      this.checkVersion(sheet, input.expectedVersion);
      const reason = optString(input.reason, 500);
      if (!reason) fail("REASON_REQUIRED");
      if (!Array.isArray(input.changes) || !input.changes.length ||
          input.changes.length > 500) fail("VALIDATION");
      const token = this.idempotent(a, input.idempotencyKey,
        { sheetId: sheet.id, reason, changes: input.changes });
      if (token?.duplicate) return token;
      if (this.pendingCorrection(sheet.id)) fail("CORRECTION_PENDING");
      const rev = this.currentRevision(sheet);
      const next = structuredClone(rev.candidates);
      const seen = new Set();
      const changes = input.changes.map((ch) => {
        if (!ch || typeof ch !== "object") fail("VALIDATION");
        const studentId = reqId(ch.studentId);
        const subjectId = reqId(ch.subjectId);
        const key = `${studentId}:${subjectId}`;
        if (seen.has(key)) fail("VALIDATION");
        seen.add(key);
        const subject = sheet.subjects.find((s) => s.subjectId === subjectId);
        const candidate = next.find((c) => c.studentId === studentId);
        if (!subject || !candidate) fail("VALIDATION");
        const mark = candidate.marks.find((m) => m.subjectId === subjectId);
        const absent = ch.absent === true;
        let score = null;
        if (absent) {
          if (ch.score !== undefined && ch.score !== null) fail("VALIDATION");
        } else {
          score = reqNumber(ch.score, { min: 0, max: 1000 });
          if (score > subject.fullMarks) fail("MARK_ABOVE_FULL");
        }
        if (mark.absent === absent && mark.score === score) fail("VALIDATION");
        return { studentId, subjectId,
          previousAbsent: mark.absent, previousScore: mark.score, absent, score };
      });
      if (sheet.status === "draft") {
        this.applyCorrection(a, sheet, changes, reason);
        const result = { applied: true, sheet: this.view(a, sheet) };
        this.rememberIdempotent(a, token, result);
        return result;
      }
      const correction = { id: randomUUID(), tenantId: a.tenantId,
        sheetId: sheet.id, status: "pending", reason, changes,
        requestedBy: a.userId, decidedBy: null,
        at: new Date(this.now()).toISOString() };
      this.state.corrections.push(correction);
      this.touch(sheet);
      this.audit(a, sheet.id, "result.correction.request",
        { correctionId: correction.id, changes: changes.length, reason });
      const result = { applied: false, correctionId: correction.id,
        sheet: this.view(a, sheet) };
      this.rememberIdempotent(a, token, result);
      return result;
    });
  }

  applyCorrection(a, sheet, changes, reason) {
    const rev = this.currentRevision(sheet);
    const candidates = structuredClone(rev.candidates);
    for (const ch of changes) {
      const mark = candidates.find((c) => c.studentId === ch.studentId)
        .marks.find((m) => m.subjectId === ch.subjectId);
      mark.absent = ch.absent;
      mark.score = ch.score;
    }
    const entries = computeEntries(sheet.subjects, sheet.gradeBands, candidates);
    sheet.revisions.push({ revision: rev.revision + 1, candidates, entries,
      hash: marksHash(sheet.subjects, sheet.gradeBands, candidates),
      reason, by: a.userId, at: new Date(this.now()).toISOString() });
    this.touch(sheet);
    this.audit(a, sheet.id, "result.correction.apply",
      { revision: rev.revision + 1, changes: changes.length, reason });
  }

  decideCorrection(actor, sheetId, correctionId, approve) {
    const a = this.actor(actor);
    this.requireManager(a);
    return this.mutate(a, () => {
      const sheet = this.sheet(a, sheetId);
      const correction = this.state.corrections.find((c) =>
        c.tenantId === a.tenantId && c.sheetId === sheet.id &&
        c.id === reqId(correctionId));
      if (!correction) fail("NOT_FOUND");
      if (correction.status !== "pending") fail("SHEET_LOCKED");
      if (approve && a.userId === correction.requestedBy)
        fail("APPROVER_MUST_DIFFER");
      correction.status = approve ? "approved" : "rejected";
      correction.decidedBy = a.userId;
      if (approve) {
        if (sheet.status !== "published") fail("SHEET_LOCKED");
        this.applyCorrection(a, sheet, correction.changes, correction.reason);
      } else {
        this.touch(sheet);
      }
      this.audit(a, sheet.id,
        approve ? "result.correction.approve" : "result.correction.reject",
        { correctionId: correction.id });
      return { applied: approve, sheet: this.view(a, sheet) };
    });
  }

  // ---- reads ------------------------------------------------------------
  getSheet(actor, sheetId) {
    const a = this.actor(actor);
    const v = this.view(a, this.sheet(a, sheetId));
    if (!v) fail("NOT_FOUND");
    return v;
  }
  listSheets(actor, filter = {}) {
    const a = this.actor(actor);
    return this.state.sheets
      .filter((s) => s.tenantId === a.tenantId)
      .filter((s) => !filter.institutionId || s.institutionId === filter.institutionId)
      .filter((s) => !filter.classId || s.classId === filter.classId)
      .filter((s) => !filter.status || s.status === filter.status)
      .map((s) => this.view(a, s))
      .filter(Boolean);
  }
  revisions(actor, sheetId) {
    const a = this.actor(actor);
    const sheet = this.sheet(a, sheetId);
    if (!(MANAGERS.has(a.role) && !a.isOps) && !a.isOps) fail("FORBIDDEN");
    return sheet.revisions.map((r) => ({ revision: r.revision, hash: r.hash,
      reason: r.reason, by: r.by, at: r.at,
      candidates: structuredClone(r.candidates),
      entries: structuredClone(r.entries) }));
  }
  // Recompute from the stored mark snapshot and compare — a tampered
  // entry or hash fails verification instead of passing silently.
  verify(actor, sheetId) {
    const a = this.actor(actor);
    const sheet = this.sheet(a, sheetId);
    if (!(READ_ALL.has(a.role) && !a.isOps) && !a.isOps) fail("FORBIDDEN");
    const rev = this.currentRevision(sheet);
    const recomputed = computeEntries(sheet.subjects, sheet.gradeBands, rev.candidates);
    const hash = marksHash(sheet.subjects, sheet.gradeBands, rev.candidates);
    return { ok: hash === rev.hash &&
        JSON.stringify(recomputed) === JSON.stringify(rev.entries),
      revision: rev.revision, hash, entries: rev.entries.length };
  }
  auditTrail(actor, sheetId) {
    const a = this.actor(actor);
    const sheet = this.sheet(a, sheetId);
    if (!(MANAGERS.has(a.role) && !a.isOps) && !a.isOps) fail("FORBIDDEN");
    return this.state.audit.filter((r) => r.sheetId === sheet.id)
      .map((r) => ({ id: r.id, actorId: r.actorId, role: r.role,
        action: r.action, detail: r.detail, at: r.at }));
  }
  counts(actor) {
    const a = this.actor(actor);
    if (!READ_ALL.has(a.role) && !a.isOps) fail("FORBIDDEN");
    const mine = (rows) => rows.filter((r) => r.tenantId === a.tenantId);
    const sheets = mine(this.state.sheets);
    return { sheets: sheets.length,
      entries: sheets.reduce((t, s) => t + this.currentRevision(s).entries.length, 0),
      revisions: sheets.reduce((t, s) => t + s.revisions.length, 0),
      corrections: mine(this.state.corrections).length,
      audit: mine(this.state.audit).length };
  }
}
