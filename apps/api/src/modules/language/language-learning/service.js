// Language-learning path service (steps 311-315): ordered language
// paths (units -> lessons) for Bangla-speaking learners, on top of the
// existing language module beside this folder. That module already owns
// vocabulary/sentence-frame content (provenance-carrying import), the
// SM-2 SRS cards and XP/streak progress; this layer duplicates none of
// it. Lessons hold only references ({kind:"vocab"|"frame", refId}) into
// that content — no word, meaning or licence claim is invented here.
//
// Ports (host binds them; unbound means honest blocked/empty, never
// fake success):
//   contentSource.resolveRef/lookup/checkVocabAnswer — content truth.
//   evidenceVerifier.verifyCompletion — lesson completion evidence.
//   speechJudge.judgePronunciation — pronunciation verdict.
//   childSafety.check — age gate for child learners (required then).
//   auditSink — audit hook; its failure rolls the mutation back.
//   srsPort.recordAttempts — real attempts handed to the SRS module.
// Progress counts come only from recorded completions/attempts.
// Actor, tenant, role and child/age claims come from the host session
// argument only; caller payloads are never trusted for them.
import { randomUUID, createHash } from "node:crypto";
import { fail } from "./errors.js";

export const PATH_STATUSES = Object.freeze(["draft", "published", "archived"]);
export const CEFR_LEVELS = Object.freeze(["A1", "A2", "B1", "B2", "C1", "C2"]);
export const CHILD_SUITABILITY = Object.freeze(["all_ages", "guardian_required", "adults_only"]);
export const LESSON_KINDS = Object.freeze(
  ["vocabulary", "sentence", "pronunciation", "conversation", "mixed"]);
export const PRONUNCIATION_VERDICTS = Object.freeze(
  ["correct", "incorrect", "uncertain", "unavailable", "mic_denied"]);
const CREATORS = new Set(["teacher", "institution_admin", "owner", "admin"]);
const PUBLISHERS = new Set(["institution_admin", "owner", "admin"]);
const ADMINS = new Set(["institution_admin", "owner", "admin"]);
const LEARNERS = new Set(["learner", "student"]);
const GUARDIANS = new Set(["parent", "guardian"]);
const RTL_PRIMARY = new Set(["ar", "ur", "fa", "he", "ps", "sd", "ug", "dv", "yi", "ckb"]);
const SUITABILITY_RANK = { all_ages: 0, guardian_required: 1, adults_only: 2 };
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,119}$/;
const LANG_RE = /^[a-z]{2,3}(-[A-Za-z]{2,4}){0,2}$/;
const RATE_LIMIT = 120;
const RATE_WINDOW_MS = 60_000;
const CONFIDENCE_FLOOR = 0.6;

const fingerprint = (obj) => createHash("sha256").update(JSON.stringify(obj)).digest("hex");
const cefrIndex = (c) => CEFR_LEVELS.indexOf(c);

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
function reqEnum(v, allowed) {
  if (typeof v !== "string" || !allowed.includes(v)) fail("VALIDATION");
  return v;
}
function optEnum(v, allowed, fallback) {
  if (v === undefined || v === null) return fallback;
  return reqEnum(v, allowed);
}
function reqPosition(v) {
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 1 || v > 10000) fail("VALIDATION");
  return v;
}
function reqLanguage(v) {
  if (typeof v !== "string" || !LANG_RE.test(v)) fail("VALIDATION");
  const [primary, ...rest] = v.split("-");
  const norm = rest.map((s) => (s.length === 2 ? s.toUpperCase()
    : s.charAt(0).toUpperCase() + s.slice(1).toLowerCase()));
  return [primary.toLowerCase(), ...norm].join("-");
}
function reqRefs(v) {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || v.length > 50) fail("VALIDATION");
  const seen = new Set();
  const refs = [];
  for (const r of v) {
    if (!r || typeof r !== "object") fail("VALIDATION");
    const kind = reqEnum(r.kind, ["vocab", "frame"]);
    const refId = reqId(r.refId);
    const key = `${kind}:${refId}`;
    if (!seen.has(key)) { seen.add(key); refs.push({ kind, refId }); }
  }
  return refs;
}
function practiceSteps(lesson) {
  const steps = [];
  const hasVocab = lesson.contentRefs.some((r) => r.kind === "vocab");
  const hasFrame = lesson.contentRefs.some((r) => r.kind === "frame");
  if (hasVocab || lesson.kind === "vocabulary" || lesson.kind === "mixed")
    steps.push("vocabulary_review");
  if (hasFrame || lesson.kind === "sentence" || lesson.kind === "mixed")
    steps.push("sentence_practice");
  if (lesson.kind === "pronunciation" || lesson.kind === "mixed")
    steps.push("pronunciation");
  if (lesson.kind === "conversation" || lesson.kind === "mixed")
    steps.push("conversation_prompt");
  return steps.length ? steps : ["vocabulary_review"];
}

export class LanguagePathService {
  constructor({
    contentSource = null, evidenceVerifier = null, speechJudge = null,
    childSafety = null, auditSink = null, srsPort = null,
    now = () => Date.now(),
  } = {}) {
    this.contentSource = contentSource;
    this.evidenceVerifier = evidenceVerifier;
    this.speechJudge = speechJudge;
    this.childSafety = childSafety;
    this.auditSink = auditSink;
    this.srsPort = srsPort;
    this.now = now;
    this.state = {
      paths: [], units: [], lessons: [], enrollments: [], progress: [],
      pronunciationAttempts: [], vocabAttempts: [], audit: [], idempotency: [],
    };
    this.rate = new Map();
  }

  // ---- actor / guards -------------------------------------------------
  actor(actor) {
    if (!actor || typeof actor !== "object") fail("UNAUTHENTICATED");
    return {
      tenantId: reqId(actor.tenantId),
      userId: reqId(actor.userId),
      role: reqString(actor.role, 40),
      isOps: actor.isOps === true,
      // Child-safety claims: host session only, never the payload.
      isChild: actor.isChild === true,
      guardianConsent: actor.guardianConsent === true,
      ageYears: Number.isSafeInteger(actor.ageYears) && actor.ageYears >= 0 && actor.ageYears <= 120
        ? actor.ageYears : null,
      childIds: Array.isArray(actor.childIds)
        ? actor.childIds.filter((c) => typeof c === "string" && ID_RE.test(c)).slice(0, 50)
        : [],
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
  // Every mutation runs against a snapshot: any failure (validation,
  // audit sink, …) restores the whole prior state — no partial writes.
  mutate(a, fn) {
    this.checkRate(a);
    const snapshot = structuredClone(this.state);
    try {
      return fn();
    } catch (e) {
      this.state = snapshot;
      throw e;
    }
  }
  audit(a, pathId, action, detail = {}) {
    const row = {
      id: randomUUID(), tenantId: a.tenantId, pathId, actorId: a.userId,
      role: a.role, action, detail, at: new Date(this.now()).toISOString(),
    };
    if (this.auditSink) {
      try { this.auditSink(structuredClone(row)); }
      catch { fail("AUDIT_UNAVAILABLE"); }
    }
    this.state.audit.push(row);
  }
  idempotent(a, operation, key, payload, fn) {
    if (key === undefined || key === null) return { value: fn(), duplicate: false };
    const k = reqString(key, 200);
    const fp = fingerprint(payload);
    const prior = this.state.idempotency.find(
      (r) => r.tenantId === a.tenantId && r.actorId === a.userId &&
        r.operation === operation && r.key === k);
    if (prior) {
      if (prior.fingerprint !== fp) fail("IDEMPOTENCY_CONFLICT");
      return { value: structuredClone(prior.result), duplicate: true };
    }
    const value = fn();
    this.state.idempotency.push({
      tenantId: a.tenantId, actorId: a.userId, operation, key: k,
      fingerprint: fp, result: structuredClone(value),
    });
    return { value, duplicate: false };
  }
  checkVersion(path, expectedVersion) {
    if (expectedVersion === undefined || expectedVersion === null) return;
    if (!Number.isSafeInteger(expectedVersion) || expectedVersion !== path.version)
      fail("VERSION_CONFLICT");
  }
  touch(path) {
    path.version += 1;
    path.updatedAt = new Date(this.now()).toISOString();
  }
  // Age gate: local suitability rules always; the childSafety port is
  // mandatory for child learners — unbound means honestly blocked.
  async assertChildGate(a, path) {
    const suitability = path?.childSuitability ?? "all_ages";
    const minAge = path?.minAge ?? 0;
    if (suitability === "adults_only" &&
        (a.isChild || (a.ageYears !== null && a.ageYears < 18)))
      fail("CHILD_NOT_SUITABLE");
    if (a.ageYears !== null && a.ageYears < minAge) fail("CHILD_NOT_SUITABLE");
    if (suitability === "guardian_required" && a.isChild && !a.guardianConsent)
      fail("CHILD_NOT_SUITABLE");
    if (!a.isChild) return;
    if (!this.childSafety || typeof this.childSafety.check !== "function")
      fail("CHILD_SAFETY_UNAVAILABLE");
    let result;
    try {
      result = await this.childSafety.check({
        tenantId: a.tenantId, learnerId: a.userId, ageYears: a.ageYears,
        guardianConsent: a.guardianConsent, childSuitability: suitability, minAge,
        targetLanguage: path?.targetLanguage ?? null,
      });
    } catch { fail("CHILD_SAFETY_UNAVAILABLE"); }
    if (!result || result.allowed !== true) fail("CHILD_NOT_SUITABLE");
  }
  async handToSrs(a, attempts) {
    if (!attempts.length) return "none";
    if (!this.srsPort || typeof this.srsPort.recordAttempts !== "function") return "unbound";
    try {
      await this.srsPort.recordAttempts(
        { tenantId: a.tenantId, learnerId: a.userId, attempts });
      return "recorded";
    } catch {
      return "failed"; // reported honestly; progress itself is recorded
    }
  }

  // ---- lookups / visibility -------------------------------------------
  pathRow(a, pathId) {
    const id = reqId(pathId);
    const path = this.state.paths.find((p) => p.tenantId === a.tenantId && p.id === id);
    if (!path) fail("NOT_FOUND");
    return path;
  }
  unitsOf(path) {
    return this.state.units
      .filter((u) => u.tenantId === path.tenantId && u.pathId === path.id)
      .sort((x, y) => x.position - y.position);
  }
  lessonsOf(path, unitId = null) {
    const unitOrder = new Map(this.unitsOf(path).map((u, i) => [u.id, i]));
    return this.state.lessons
      .filter((l) => l.tenantId === path.tenantId && l.pathId === path.id &&
        (unitId === null || l.unitId === unitId))
      .sort((x, y) => (unitOrder.get(x.unitId) - unitOrder.get(y.unitId)) ||
        (x.position - y.position));
  }
  enrollmentOf(a, path, learnerId = a.userId) {
    return this.state.enrollments.find(
      (e) => e.tenantId === a.tenantId && e.pathId === path.id &&
        e.learnerId === learnerId) ?? null;
  }
  completedLessonIds(a, path, learnerId = a.userId) {
    return new Set(this.state.progress
      .filter((p) => p.tenantId === a.tenantId && p.pathId === path.id &&
        p.learnerId === learnerId)
      .map((p) => p.lessonId));
  }
  isManager(a, path) {
    return path.ownerId === a.userId || ADMINS.has(a.role);
  }
  canSee(a, path) {
    if (a.isOps || this.isManager(a, path)) return true;
    if (path.status === "published") return true;
    if (path.status === "archived") {
      const e = this.enrollmentOf(a, path);
      return e !== null && e.status === "active";
    }
    return false;
  }
  visiblePath(a, pathId) {
    const path = this.pathRow(a, pathId);
    if (!this.canSee(a, path)) fail("NOT_FOUND");
    return path;
  }
  managerPath(a, pathId) {
    const path = this.pathRow(a, pathId);
    if (!this.canSee(a, path) && path.ownerId !== a.userId) fail("NOT_FOUND");
    if (a.isOps || !this.isManager(a, path)) fail("FORBIDDEN");
    return path;
  }
  lessonRow(a, lessonId) {
    const id = reqId(lessonId);
    const lesson = this.state.lessons.find(
      (l) => l.tenantId === a.tenantId && l.id === id);
    if (!lesson) fail("NOT_FOUND");
    return lesson;
  }
  // Sequential lock: a lesson opens only when every earlier lesson in
  // path order is completed by this learner.
  isUnlocked(a, path, lesson, learnerId = a.userId) {
    const done = this.completedLessonIds(a, path, learnerId);
    for (const l of this.lessonsOf(path)) {
      if (l.id === lesson.id) return true;
      if (!done.has(l.id)) return false;
    }
    return false;
  }

  pathView(a, path, learnerId = a.userId) {
    const manager = this.isManager(a, path) || a.isOps;
    const enrollment = this.enrollmentOf(a, path, learnerId);
    const enrolled = enrollment !== null && enrollment.status === "active";
    const done = this.completedLessonIds(a, path, learnerId);
    const ordered = this.lessonsOf(path);
    let earlierIncomplete = false;
    const lockOf = new Map();
    for (const l of ordered) {
      lockOf.set(l.id, earlierIncomplete);
      if (!done.has(l.id)) earlierIncomplete = true;
    }
    const units = this.unitsOf(path).map((u) => ({
      id: u.id, titleBn: u.titleBn, titleEn: u.titleEn,
      position: u.position, cefr: u.cefr,
      lessons: this.lessonsOf(path, u.id).map((l) => {
        const completed = done.has(l.id);
        const locked = !manager && (!enrolled || (lockOf.get(l.id) && !completed));
        return {
          id: l.id, titleBn: l.titleBn, titleEn: l.titleEn,
          position: l.position, kind: l.kind,
          practiceSteps: practiceSteps(l),
          // Content references open only for managers and for enrolled
          // learners on unlocked/completed lessons.
          contentRefs: !locked ? structuredClone(l.contentRefs) : [],
          refCount: l.contentRefs.length,
          locked, completed,
        };
      }),
    }));
    const total = ordered.length;
    const completedCount = ordered.filter((l) => done.has(l.id)).length;
    const learnerCount = this.state.enrollments.filter(
      (e) => e.tenantId === a.tenantId && e.pathId === path.id &&
        e.status === "active").length;
    return {
      id: path.id, slug: path.slug,
      titleBn: path.titleBn, titleEn: path.titleEn,
      targetLanguage: path.targetLanguage, sourceLanguage: path.sourceLanguage,
      cefrLevel: path.cefrLevel, scriptDirection: path.scriptDirection,
      childSuitability: path.childSuitability, minAge: path.minAge,
      status: path.status, ownerId: path.ownerId, version: path.version,
      unitCount: units.length, lessonCount: total,
      // Derived from recorded enrollments/progress only.
      learnerCount,
      enrolled,
      completedLessons: completedCount,
      progressPercent: total === 0 ? 0 : Math.round((completedCount / total) * 100),
      contentStatus: this.contentSource ? "available" : "unbound",
      units,
      createdAt: path.createdAt, updatedAt: path.updatedAt,
    };
  }

  // ---- authoring --------------------------------------------------------
  createPath(actor, input = {}) {
    const a = this.actor(actor);
    if (a.isOps || !CREATORS.has(a.role)) fail("FORBIDDEN");
    return this.mutate(a, () => {
      const slug = reqString(input.slug, 120);
      if (!SLUG_RE.test(slug)) fail("VALIDATION");
      const targetLanguage = reqLanguage(input.targetLanguage);
      const sourceLanguage = input.sourceLanguage === undefined
        ? "bn" : reqLanguage(input.sourceLanguage);
      if (targetLanguage === sourceLanguage) fail("VALIDATION");
      const scriptDirection = optEnum(input.scriptDirection, ["ltr", "rtl"], "ltr");
      // A known RTL language claimed as ltr would break rendering and
      // mislead learners; reject instead of silently flipping it.
      if (RTL_PRIMARY.has(targetLanguage.split("-")[0]) && scriptDirection !== "rtl")
        fail("VALIDATION");
      const data = {
        slug,
        titleBn: reqString(input.titleBn, 200),
        titleEn: reqString(input.titleEn, 200),
        targetLanguage, sourceLanguage,
        cefrLevel: reqEnum(input.cefrLevel, CEFR_LEVELS),
        scriptDirection,
        childSuitability: optEnum(input.childSuitability, CHILD_SUITABILITY, null),
        minAge: input.minAge === undefined || input.minAge === null ? 0
          : (Number.isSafeInteger(input.minAge) && input.minAge >= 0 && input.minAge <= 25
            ? input.minAge : fail("VALIDATION")),
      };
      const { value, duplicate } = this.idempotent(
        a, "createPath", input.idempotencyKey, data, () => {
          const clash = this.state.paths.some((p) => p.tenantId === a.tenantId &&
            p.slug === slug && p.status !== "archived");
          if (clash) fail("DUPLICATE_SLUG");
          const nowIso = new Date(this.now()).toISOString();
          const path = {
            id: randomUUID(), tenantId: a.tenantId, ...data,
            status: "draft", ownerId: a.userId, createdBy: a.userId,
            version: 1, createdAt: nowIso, updatedAt: nowIso,
          };
          this.state.paths.push(path);
          this.audit(a, path.id, "path.created", { slug });
          return this.pathView(a, path);
        });
      return { ...value, duplicate };
    });
  }
  addUnit(actor, pathId, input = {}) {
    const a = this.actor(actor);
    const path = this.managerPath(a, pathId);
    return this.mutate(a, () => {
      if (path.status !== "draft") fail("PATH_LOCKED");
      const cefr = reqEnum(input.cefr, CEFR_LEVELS);
      if (cefrIndex(cefr) > cefrIndex(path.cefrLevel)) fail("VALIDATION");
      const units = this.unitsOf(path);
      const position = input.position === undefined
        ? (units.length ? units[units.length - 1].position + 1 : 1)
        : reqPosition(input.position);
      if (units.some((u) => u.position === position)) fail("DUPLICATE_POSITION");
      // Difficulty never goes backwards along the path.
      const before = units.filter((u) => u.position < position);
      const after = units.filter((u) => u.position > position);
      if (before.some((u) => cefrIndex(u.cefr) > cefrIndex(cefr)) ||
          after.some((u) => cefrIndex(u.cefr) < cefrIndex(cefr)))
        fail("VALIDATION");
      const unit = {
        id: randomUUID(), tenantId: a.tenantId, pathId: path.id,
        titleBn: reqString(input.titleBn, 200),
        titleEn: reqString(input.titleEn, 200),
        position, cefr,
      };
      this.state.units.push(unit);
      this.touch(path);
      this.audit(a, path.id, "unit.added", { unitId: unit.id, position });
      return { ...unit };
    });
  }
  addLesson(actor, pathId, unitId, input = {}) {
    const a = this.actor(actor);
    const path = this.managerPath(a, pathId);
    return this.mutate(a, () => {
      if (path.status !== "draft") fail("PATH_LOCKED");
      const uid = reqId(unitId);
      const unit = this.state.units.find((u) => u.tenantId === a.tenantId &&
        u.pathId === path.id && u.id === uid);
      if (!unit) fail("NOT_FOUND");
      const lessons = this.lessonsOf(path, unit.id);
      const position = input.position === undefined
        ? (lessons.length ? lessons[lessons.length - 1].position + 1 : 1)
        : reqPosition(input.position);
      if (lessons.some((l) => l.position === position)) fail("DUPLICATE_POSITION");
      const lesson = {
        id: randomUUID(), tenantId: a.tenantId, pathId: path.id, unitId: unit.id,
        titleBn: reqString(input.titleBn, 200),
        titleEn: reqString(input.titleEn, 200),
        position,
        kind: optEnum(input.kind, LESSON_KINDS, "mixed"),
        contentRefs: reqRefs(input.contentRefs),
      };
      this.state.lessons.push(lesson);
      this.touch(path);
      this.audit(a, path.id, "lesson.added",
        { lessonId: lesson.id, refCount: lesson.contentRefs.length });
      return {
        id: lesson.id, unitId: lesson.unitId, titleBn: lesson.titleBn,
        titleEn: lesson.titleEn, position: lesson.position, kind: lesson.kind,
        practiceSteps: practiceSteps(lesson),
        contentRefs: structuredClone(lesson.contentRefs),
      };
    });
  }
  async publishPath(actor, pathId, input = {}) {
    const a = this.actor(actor);
    const path = this.pathRow(a, pathId);
    if (!this.canSee(a, path) && path.ownerId !== a.userId) fail("NOT_FOUND");
    if (!a.isOps && !PUBLISHERS.has(a.role)) fail("FORBIDDEN");
    if (path.createdBy === a.userId) fail("SELF_REVIEW_FORBIDDEN");
    if (path.status !== "draft") fail("INVALID_TRANSITION");
    this.checkVersion(path, input.expectedVersion);
    const lessons = this.lessonsOf(path);
    const problems = [];
    if (this.unitsOf(path).length === 0) problems.push("no_units");
    if (lessons.length === 0) problems.push("no_lessons");
    if (lessons.some((l) => l.contentRefs.length === 0)) problems.push("lesson_without_refs");
    if (!path.childSuitability) problems.push("suitability_missing");
    if (problems.length) fail("PUBLISH_GATE_FAILED", { problems });
    // Content truth comes from the port; unbound = honestly blocked.
    if (!this.contentSource || typeof this.contentSource.resolveRef !== "function")
      fail("CONTENT_UNAVAILABLE");
    let unresolved = 0;
    for (const lesson of lessons) {
      for (const ref of lesson.contentRefs) {
        let resolved;
        try {
          resolved = await this.contentSource.resolveRef({
            tenantId: a.tenantId, kind: ref.kind, refId: ref.refId,
            targetLanguage: path.targetLanguage,
          });
        } catch { fail("CONTENT_UNAVAILABLE"); }
        if (!resolved || resolved.published !== true) { unresolved += 1; continue; }
        if (resolved.targetLanguage !== undefined &&
            resolved.targetLanguage !== path.targetLanguage) unresolved += 1;
        else if (resolved.cefr !== undefined &&
            (!CEFR_LEVELS.includes(resolved.cefr) ||
              cefrIndex(resolved.cefr) > cefrIndex(path.cefrLevel))) unresolved += 1;
        else if (resolved.childSuitability !== undefined &&
            (SUITABILITY_RANK[resolved.childSuitability] === undefined ||
              SUITABILITY_RANK[resolved.childSuitability] >
                SUITABILITY_RANK[path.childSuitability])) unresolved += 1;
      }
    }
    if (unresolved > 0)
      fail("PUBLISH_GATE_FAILED", { problems: ["unresolved_refs"], unresolvedCount: unresolved });
    return this.mutate(a, () => {
      if (path.status !== "draft") fail("INVALID_TRANSITION");
      path.status = "published";
      this.touch(path);
      this.audit(a, path.id, "path.published", { lessonCount: lessons.length });
      return this.pathView(a, path);
    });
  }
  archivePath(actor, pathId, input = {}) {
    const a = this.actor(actor);
    const path = this.pathRow(a, pathId);
    if (!this.canSee(a, path) && path.ownerId !== a.userId) fail("NOT_FOUND");
    if (!a.isOps && !ADMINS.has(a.role) && path.ownerId !== a.userId) fail("FORBIDDEN");
    return this.mutate(a, () => {
      if (path.status === "archived") fail("INVALID_TRANSITION");
      this.checkVersion(path, input.expectedVersion);
      path.status = "archived";
      this.touch(path);
      this.audit(a, path.id, "path.archived", {});
      return this.pathView(a, path);
    });
  }

  // ---- learner flow -----------------------------------------------------
  listPaths(actor, query = {}) {
    const a = this.actor(actor);
    let paths = this.state.paths.filter((p) => p.tenantId === a.tenantId &&
      this.canSee(a, p));
    if (query.targetLanguage !== undefined) {
      const target = reqLanguage(query.targetLanguage);
      paths = paths.filter((p) => p.targetLanguage === target);
    }
    if (query.status !== undefined) {
      const status = reqEnum(query.status, PATH_STATUSES);
      paths = paths.filter((p) => p.status === status);
    }
    if (query.mine === true || query.mine === "true")
      paths = paths.filter((p) => p.ownerId === a.userId);
    return paths.map((p) => this.pathView(a, p));
  }
  getPath(actor, pathId) {
    const a = this.actor(actor);
    return this.pathView(a, this.visiblePath(a, pathId));
  }
  // Spec route: the learner's own path for a target language. Empty is
  // honest — no invented path when nothing is published.
  myPath(actor, query = {}) {
    const a = this.actor(actor);
    if (!LEARNERS.has(a.role)) fail("FORBIDDEN");
    const targetLanguage = reqLanguage(query.targetLanguage);
    const paths = this.state.paths
      .filter((p) => p.tenantId === a.tenantId && p.status === "published" &&
        p.targetLanguage === targetLanguage)
      .map((p) => this.pathView(a, p));
    paths.sort((x, y) => Number(y.enrolled) - Number(x.enrolled));
    return {
      targetLanguage,
      sourceLanguage: paths[0]?.sourceLanguage ?? "bn",
      contentStatus: this.contentSource ? "available" : "unbound",
      empty: paths.length === 0,
      paths,
    };
  }
  async enroll(actor, pathId, input = {}) {
    const a = this.actor(actor);
    if (a.isOps || !LEARNERS.has(a.role)) fail("FORBIDDEN");
    const path = this.visiblePath(a, pathId);
    if (path.status !== "published") fail("INVALID_TRANSITION");
    await this.assertChildGate(a, path);
    return this.mutate(a, () => {
      const { value, duplicate } = this.idempotent(
        a, "enroll", input.idempotencyKey, { pathId: path.id }, () => {
          let enrollment = this.enrollmentOf(a, path);
          if (!enrollment) {
            enrollment = {
              id: randomUUID(), tenantId: a.tenantId, pathId: path.id,
              learnerId: a.userId, status: "active",
              enrolledAt: new Date(this.now()).toISOString(),
            };
            this.state.enrollments.push(enrollment);
          } else if (enrollment.status !== "active") {
            enrollment.status = "active";
            enrollment.enrolledAt = new Date(this.now()).toISOString();
          }
          this.audit(a, path.id, "learner.enrolled", {});
          return {
            pathId: path.id, status: enrollment.status,
            totalLessons: this.lessonsOf(path).length,
            completedLessons: this.completedLessonIds(a, path).size,
          };
        });
      return { ...value, duplicate };
    });
  }
  drop(actor, pathId) {
    const a = this.actor(actor);
    if (!LEARNERS.has(a.role)) fail("FORBIDDEN");
    const path = this.visiblePath(a, pathId);
    return this.mutate(a, () => {
      const enrollment = this.enrollmentOf(a, path);
      if (!enrollment || enrollment.status !== "active") fail("NOT_ENROLLED");
      enrollment.status = "dropped";
      this.audit(a, path.id, "learner.dropped", {});
      return { pathId: path.id, status: "dropped" };
    });
  }
  async completeLesson(actor, lessonId, input = {}) {
    const a = this.actor(actor);
    if (a.isOps || !LEARNERS.has(a.role)) fail("FORBIDDEN");
    const lesson = this.lessonRow(a, lessonId);
    const path = this.visiblePath(a, lesson.pathId);
    if (path.status !== "published") fail("INVALID_TRANSITION");
    const enrollment = this.enrollmentOf(a, path);
    if (!enrollment || enrollment.status !== "active") fail("NOT_ENROLLED");
    const done = this.completedLessonIds(a, path);
    if (done.has(lesson.id)) {
      // Duplicate submission: same recorded result, no double progress.
      return {
        lessonId: lesson.id, pathId: path.id, completed: true, duplicate: true,
        completedLessons: done.size, totalLessons: this.lessonsOf(path).length,
        srsStatus: "none",
      };
    }
    if (!this.isUnlocked(a, path, lesson)) fail("LESSON_LOCKED");
    await this.assertChildGate(a, path);
    const evidenceRef = reqString(input.evidenceRef, 500);
    if (!this.evidenceVerifier ||
        typeof this.evidenceVerifier.verifyCompletion !== "function")
      fail("EVIDENCE_UNAVAILABLE");
    let verdict;
    try {
      verdict = await this.evidenceVerifier.verifyCompletion({
        tenantId: a.tenantId, learnerId: a.userId, pathId: path.id,
        lessonId: lesson.id, evidenceRef,
        contentRefs: structuredClone(lesson.contentRefs),
      });
    } catch { fail("EVIDENCE_UNAVAILABLE"); }
    if (!verdict || verdict.verified !== true) fail("EVIDENCE_REJECTED");
    const result = this.mutate(a, () => {
      if (this.completedLessonIds(a, path).has(lesson.id))
        return { duplicate: true };
      this.state.progress.push({
        id: randomUUID(), tenantId: a.tenantId, pathId: path.id,
        lessonId: lesson.id, learnerId: a.userId, evidenceRef,
        completedAt: new Date(this.now()).toISOString(),
      });
      this.audit(a, path.id, "lesson.completed", { lessonId: lesson.id });
      return { duplicate: false };
    });
    const completedLessons = this.completedLessonIds(a, path).size;
    const srsStatus = result.duplicate ? "none" : await this.handToSrs(a,
      lesson.contentRefs.filter((r) => r.kind === "vocab")
        .map((r) => ({ kind: "vocab", refId: r.refId, correct: true, source: "lesson" })));
    return {
      lessonId: lesson.id, pathId: path.id, completed: true,
      duplicate: result.duplicate, completedLessons,
      totalLessons: this.lessonsOf(path).length, srsStatus,
    };
  }
  async recordPronunciation(actor, input = {}) {
    const a = this.actor(actor);
    if (a.isOps || !LEARNERS.has(a.role)) fail("FORBIDDEN");
    const targetRef = reqId(input.targetRef);
    const micDenied = input.micDenied === true;
    let path = null;
    let lesson = null;
    if (input.lessonId !== undefined && input.lessonId !== null) {
      lesson = this.lessonRow(a, input.lessonId);
      path = this.visiblePath(a, lesson.pathId);
      const enrollment = this.enrollmentOf(a, path);
      if (!enrollment || enrollment.status !== "active") fail("NOT_ENROLLED");
      if (!this.isUnlocked(a, path, lesson) &&
          !this.completedLessonIds(a, path).has(lesson.id)) fail("LESSON_LOCKED");
    }
    await this.assertChildGate(a, path);
    const clientAttemptId = input.clientAttemptId === undefined ||
      input.clientAttemptId === null ? null : reqString(input.clientAttemptId, 200);
    if (clientAttemptId) {
      const prior = this.state.pronunciationAttempts.find((p) =>
        p.tenantId === a.tenantId && p.learnerId === a.userId &&
        p.clientAttemptId === clientAttemptId);
      if (prior) return { ...this.pronunciationView(prior), duplicate: true };
    }
    let verdict = "mic_denied";
    let confidence = null;
    let audioRef = null;
    if (!micDenied) {
      audioRef = reqString(input.audioRef, 500);
      if (!this.speechJudge ||
          typeof this.speechJudge.judgePronunciation !== "function") {
        verdict = "unavailable"; // recorded honestly, never a fake pass
      } else {
        let judged;
        try {
          judged = await this.speechJudge.judgePronunciation({
            tenantId: a.tenantId, learnerId: a.userId,
            pathId: path?.id ?? null, lessonId: lesson?.id ?? null,
            targetRef, audioRef,
          });
        } catch {
          judged = null;
        }
        if (!judged || !["correct", "incorrect", "uncertain"].includes(judged.verdict) ||
            typeof judged.confidence !== "number" ||
            !(judged.confidence >= 0 && judged.confidence <= 1)) {
          verdict = "uncertain";
          confidence = null;
        } else {
          confidence = judged.confidence;
          verdict = confidence < CONFIDENCE_FLOOR ? "uncertain" : judged.verdict;
        }
      }
    }
    const attempt = this.mutate(a, () => {
      const row = {
        id: randomUUID(), tenantId: a.tenantId, learnerId: a.userId,
        pathId: path?.id ?? null, lessonId: lesson?.id ?? null,
        targetRef, audioRef, micDenied, verdict, confidence, clientAttemptId,
        createdAt: new Date(this.now()).toISOString(),
      };
      this.state.pronunciationAttempts.push(row);
      this.audit(a, path?.id ?? null, "pronunciation.attempted",
        { lessonId: lesson?.id ?? null, verdict });
      return row;
    });
    return { ...this.pronunciationView(attempt), duplicate: false };
  }
  pronunciationView(row) {
    return {
      id: row.id, pathId: row.pathId, lessonId: row.lessonId,
      targetRef: row.targetRef, micDenied: row.micDenied,
      verdict: row.verdict, confidence: row.confidence,
      createdAt: row.createdAt,
    };
  }
  async recordVocabAttempt(actor, input = {}) {
    const a = this.actor(actor);
    if (a.isOps || !LEARNERS.has(a.role)) fail("FORBIDDEN");
    const refId = reqId(input.refId);
    const answer = reqString(input.answer, 500);
    let path = null;
    let lesson = null;
    if (input.lessonId !== undefined && input.lessonId !== null) {
      lesson = this.lessonRow(a, input.lessonId);
      path = this.visiblePath(a, lesson.pathId);
      const enrollment = this.enrollmentOf(a, path);
      if (!enrollment || enrollment.status !== "active") fail("NOT_ENROLLED");
      if (!this.isUnlocked(a, path, lesson) &&
          !this.completedLessonIds(a, path).has(lesson.id)) fail("LESSON_LOCKED");
      if (!lesson.contentRefs.some((r) => r.kind === "vocab" && r.refId === refId))
        fail("VALIDATION");
    }
    await this.assertChildGate(a, path);
    const clientAttemptId = input.clientAttemptId === undefined ||
      input.clientAttemptId === null ? null : reqString(input.clientAttemptId, 200);
    if (clientAttemptId) {
      const prior = this.state.vocabAttempts.find((p) =>
        p.tenantId === a.tenantId && p.learnerId === a.userId &&
        p.clientAttemptId === clientAttemptId);
      if (prior) return { ...this.vocabAttemptView(prior), duplicate: true, srsStatus: "none" };
    }
    if (!this.contentSource ||
        typeof this.contentSource.checkVocabAnswer !== "function")
      fail("CONTENT_UNAVAILABLE");
    let checked;
    try {
      checked = await this.contentSource.checkVocabAnswer({
        tenantId: a.tenantId, learnerId: a.userId, refId, answer,
      });
    } catch { fail("CONTENT_UNAVAILABLE"); }
    if (!checked || typeof checked.correct !== "boolean") fail("CONTENT_UNAVAILABLE");
    const attempt = this.mutate(a, () => {
      const row = {
        id: randomUUID(), tenantId: a.tenantId, learnerId: a.userId,
        pathId: path?.id ?? null, lessonId: lesson?.id ?? null,
        refId, correct: checked.correct, clientAttemptId,
        createdAt: new Date(this.now()).toISOString(),
      };
      this.state.vocabAttempts.push(row);
      this.audit(a, path?.id ?? null, "vocab.attempted",
        { lessonId: lesson?.id ?? null, correct: checked.correct });
      return row;
    });
    const srsStatus = await this.handToSrs(a,
      [{ kind: "vocab", refId, correct: checked.correct, source: "vocab_attempt" }]);
    return { ...this.vocabAttemptView(attempt), duplicate: false, srsStatus };
  }
  vocabAttemptView(row) {
    return {
      id: row.id, pathId: row.pathId, lessonId: row.lessonId,
      refId: row.refId, correct: row.correct, createdAt: row.createdAt,
    };
  }
  // Honest dictionary: unknown stays unknown, every meaning the content
  // source returns is shown, nothing is invented or picked for the user.
  async lookup(actor, query = {}) {
    const a = this.actor(actor);
    this.checkRate(a);
    const targetLanguage = reqLanguage(query.targetLanguage);
    const sourceLanguage = query.sourceLanguage === undefined
      ? "bn" : reqLanguage(query.sourceLanguage);
    const term = reqString(query.term, 200);
    await this.assertChildGate(a, null);
    if (!this.contentSource || typeof this.contentSource.lookup !== "function")
      fail("CONTENT_UNAVAILABLE");
    let found;
    try {
      found = await this.contentSource.lookup({
        tenantId: a.tenantId, targetLanguage, sourceLanguage, term,
      });
    } catch { fail("CONTENT_UNAVAILABLE"); }
    const raw = Array.isArray(found?.meanings) ? found.meanings : [];
    const meanings = [];
    for (const m of raw.slice(0, 20)) {
      if (!m || typeof m !== "object") continue;
      const meaningBn = typeof m.meaningBn === "string" && m.meaningBn.trim()
        ? m.meaningBn.trim().slice(0, 500) : null;
      const meaningEn = typeof m.meaningEn === "string" && m.meaningEn.trim()
        ? m.meaningEn.trim().slice(0, 500) : null;
      if (!meaningBn && !meaningEn) continue;
      if (a.isChild && m.childSuitability === "adults_only") continue;
      if (a.isChild && m.childSuitability === "guardian_required" &&
          !a.guardianConsent) continue;
      meanings.push({
        meaningBn, meaningEn,
        partOfSpeech: typeof m.partOfSpeech === "string" && m.partOfSpeech.trim()
          ? m.partOfSpeech.trim().slice(0, 60) : null,
        // Provenance passes through only when the source states it.
        source: typeof m.source === "string" && m.source.trim()
          ? m.source.trim().slice(0, 500) : null,
      });
    }
    return {
      targetLanguage, sourceLanguage, term,
      known: meanings.length > 0, meanings,
    };
  }

  // ---- teacher / guardian / admin views ---------------------------------
  summary(actor, pathId) {
    const a = this.actor(actor);
    const path = this.visiblePath(a, pathId);
    const allowed = a.isOps || ADMINS.has(a.role) ||
      (a.role === "teacher" && path.ownerId === a.userId);
    if (!allowed) fail("FORBIDDEN");
    const enrollments = this.state.enrollments.filter(
      (e) => e.tenantId === a.tenantId && e.pathId === path.id);
    const progress = this.state.progress.filter(
      (p) => p.tenantId === a.tenantId && p.pathId === path.id);
    const pronunciation = this.state.pronunciationAttempts.filter(
      (p) => p.tenantId === a.tenantId && p.pathId === path.id);
    const vocab = this.state.vocabAttempts.filter(
      (p) => p.tenantId === a.tenantId && p.pathId === path.id);
    const verdictCounts = {};
    for (const v of PRONUNCIATION_VERDICTS) verdictCounts[v] = 0;
    for (const p of pronunciation) verdictCounts[p.verdict] += 1;
    // Counts only — no learner names or ids leave through this view.
    return {
      pathId: path.id, status: path.status,
      targetLanguage: path.targetLanguage, cefrLevel: path.cefrLevel,
      unitCount: this.unitsOf(path).length,
      lessonCount: this.lessonsOf(path).length,
      activeLearners: enrollments.filter((e) => e.status === "active").length,
      droppedLearners: enrollments.filter((e) => e.status === "dropped").length,
      completedLessons: progress.length,
      pronunciationAttempts: pronunciation.length,
      pronunciationVerdicts: verdictCounts,
      vocabAttempts: vocab.length,
      vocabCorrect: vocab.filter((p) => p.correct).length,
    };
  }
  childLevel(actor, query = {}) {
    const a = this.actor(actor);
    if (!GUARDIANS.has(a.role)) fail("FORBIDDEN");
    const childId = reqId(query.childId);
    if (!a.childIds.includes(childId)) fail("FORBIDDEN");
    const paths = this.state.paths
      .filter((p) => p.tenantId === a.tenantId && p.status !== "draft")
      .filter((p) => {
        const e = this.enrollmentOf(a, p, childId);
        return e !== null && e.status === "active";
      })
      .map((p) => {
        const total = this.lessonsOf(p).length;
        const completed = this.completedLessonIds(a, p, childId).size;
        return {
          pathId: p.id, titleBn: p.titleBn, titleEn: p.titleEn,
          targetLanguage: p.targetLanguage, cefrLevel: p.cefrLevel,
          totalLessons: total, completedLessons: completed,
          progressPercent: total === 0 ? 0 : Math.round((completed / total) * 100),
        };
      });
    return { childId, paths };
  }
  async quality(actor) {
    const a = this.actor(actor);
    if (!a.isOps && !ADMINS.has(a.role)) fail("FORBIDDEN");
    const contentBound = Boolean(this.contentSource &&
      typeof this.contentSource.resolveRef === "function");
    const rows = [];
    for (const path of this.state.paths.filter(
      (p) => p.tenantId === a.tenantId && p.status !== "archived")) {
      const lessons = this.lessonsOf(path);
      const refs = lessons.flatMap((l) => l.contentRefs);
      let unresolvedRefs = null;
      if (contentBound) {
        unresolvedRefs = 0;
        for (const ref of refs) {
          let resolved;
          try {
            resolved = await this.contentSource.resolveRef({
              tenantId: a.tenantId, kind: ref.kind, refId: ref.refId,
              targetLanguage: path.targetLanguage,
            });
          } catch { fail("CONTENT_UNAVAILABLE"); }
          if (!resolved || resolved.published !== true) unresolvedRefs += 1;
        }
      }
      rows.push({
        pathId: path.id, slug: path.slug, status: path.status,
        targetLanguage: path.targetLanguage,
        unitCount: this.unitsOf(path).length, lessonCount: lessons.length,
        lessonsWithoutRefs: lessons.filter((l) => l.contentRefs.length === 0).length,
        suitabilityMissing: !path.childSuitability,
        refCount: refs.length, unresolvedRefs,
      });
    }
    return { contentStatus: contentBound ? "available" : "unbound", paths: rows };
  }
  listAudit(actor, pathId) {
    const a = this.actor(actor);
    const path = this.visiblePath(a, pathId);
    if (!a.isOps && !ADMINS.has(a.role) && path.ownerId !== a.userId)
      fail("FORBIDDEN");
    return this.state.audit
      .filter((r) => r.tenantId === a.tenantId && r.pathId === path.id)
      .map((r) => structuredClone(r));
  }
}

// Spec name: vocabulary practice facade over the same service — lookup
// and real attempts only; SRS state itself stays in the SRS module.
export class VocabularyTrainer {
  constructor(service) {
    this.service = service;
  }
  lookup(actor, query) { return this.service.lookup(actor, query); }
  recordAttempt(actor, input) { return this.service.recordVocabAttempt(actor, input); }
}
