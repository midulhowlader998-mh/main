// Lesson-experience service (steps 291-295): the deep lesson layer
// over a course-catalog / learning-core lesson, keyed by the external
// (courseId, lessonId) pair — it never creates a second course or
// lesson catalogue. Content blocks, block order, lesson prerequisites,
// evidence-based completion rules, published versions and revisions,
// teacher preview and the learner reading view live here; the gaps it
// fills are exactly those the neighbouring modules do not cover
// (one kind + one contentRef, completion as a bare id list).
// In-memory reference store; migrations/ mirrors it in PostgreSQL
// (not yet run live). Actor, tenant, role and child/age claims come
// from the host session argument only; caller payloads are never
// trusted for them, nor for completion, scores, or status.
// Honest by construction: enrollment (entitlement), exercise scores,
// media resolution and the child external-link allowlist are injected
// ports — absent a port the path is blocked/not_configured, never a
// fake success.
import { randomUUID, createHash } from "node:crypto";
import { fail } from "./errors.js";

export const LESSON_STATUSES = Object.freeze(["draft", "published", "superseded", "archived"]);
export const BLOCK_TYPES = Object.freeze(["text", "video", "audio", "exercise", "file", "external_link"]);
export const CHILD_SUITABILITY = Object.freeze(["all_ages", "guardian_required", "adults_only"]);
export const RIGHTS_DECLARATIONS = Object.freeze(["own", "licensed", "public_domain"]);
export const COMPLETION_TYPES = Object.freeze(["all_required", "required_percent"]);
const CREATORS = new Set(["teacher", "institution_admin", "owner"]);
const ADMINS = new Set(["institution_admin", "owner"]);
const REVIEWERS = new Set(["course_reviewer", "lesson_reviewer"]);
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const RATE_LIMIT = 120;
const RATE_WINDOW_MS = 60_000;

const fingerprint = (obj) => createHash("sha256").update(JSON.stringify(obj)).digest("hex");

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
// Lesson body text keeps its line breaks; only outer space is trimmed.
function optBody(v, max) {
  if (v === undefined || v === null) return null;
  if (typeof v !== "string") fail("VALIDATION");
  const t = v.trim();
  if (!t || t.length > max) fail("VALIDATION");
  return t;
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
function optBool(v, fallback) {
  if (v === undefined || v === null) return fallback;
  if (typeof v !== "boolean") fail("VALIDATION");
  return v;
}
function reqPercent(v, min, max) {
  if (!Number.isSafeInteger(v) || v < min || v > max) fail("VALIDATION");
  return v;
}
function optPercent(v, min, max, fallback) {
  if (v === undefined || v === null) return fallback;
  return reqPercent(v, min, max);
}
function reqPosition(v) {
  if (!Number.isSafeInteger(v) || v < 1 || v > 10000) fail("VALIDATION");
  return v;
}

export class LessonService {
  constructor({
    auditSink = null, entitlements = null, exercises = null, media = null,
    externalAllowlist = null, now = () => Date.now(),
  } = {}) {
    this.auditSink = auditSink;
    this.entitlements = entitlements;
    this.exercises = exercises;
    this.media = media;
    this.externalAllowlist = Array.isArray(externalAllowlist)
      ? externalAllowlist.map((d) => String(d).toLowerCase()) : null;
    this.now = now;
    this.state = {
      experiences: [], blocks: [], prerequisites: [], progress: [],
      versions: [], audit: [], idempotency: [],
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
  // audit sink, port, …) restores the whole prior state.
  mutate(a, fn) {
    this.checkRate(a);
    const snapshot = structuredClone(this.state);
    try { return fn(); } catch (e) { this.state = snapshot; throw e; }
  }
  async mutateAsync(a, fn) {
    this.checkRate(a);
    const snapshot = structuredClone(this.state);
    try { return await fn(); } catch (e) { this.state = snapshot; throw e; }
  }
  audit(a, exp, action, detail = {}) {
    const row = {
      id: randomUUID(), tenantId: a.tenantId, experienceId: exp.id,
      courseId: exp.courseId, lessonId: exp.lessonId,
      actorId: a.userId, role: a.role, action, detail,
      at: new Date(this.now()).toISOString(),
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
  checkVersion(exp, expectedVersion) {
    if (expectedVersion === undefined || expectedVersion === null) return;
    if (!Number.isSafeInteger(expectedVersion) || expectedVersion !== exp.version)
      fail("VERSION_CONFLICT");
  }
  touch(exp) {
    exp.version += 1;
    exp.updatedAt = new Date(this.now()).toISOString();
  }

  // ---- lookups / visibility -------------------------------------------
  expRow(a, experienceId) {
    const id = reqId(experienceId);
    const exp = this.state.experiences.find(
      (e) => e.tenantId === a.tenantId && e.id === id);
    if (!exp) fail("NOT_FOUND");
    return exp;
  }
  blocksOf(exp) {
    return this.state.blocks
      .filter((b) => b.tenantId === exp.tenantId && b.experienceId === exp.id)
      .sort((x, y) => x.position - y.position);
  }
  prereqsOf(exp) {
    return this.state.prerequisites
      .filter((p) => p.tenantId === exp.tenantId && p.experienceId === exp.id)
      .map((p) => p.prerequisiteLessonId);
  }
  // The current published experience for a (course, lesson), if any.
  publishedFor(tenantId, courseId, lessonId) {
    return this.state.experiences.find((e) =>
      e.tenantId === tenantId && e.courseId === courseId &&
      e.lessonId === lessonId && e.status === "published") ?? null;
  }
  isManager(a, exp) {
    return exp.ownerId === a.userId || ADMINS.has(a.role);
  }
  canSee(a, exp) {
    if (a.isOps || this.isManager(a, exp) || REVIEWERS.has(a.role)) return true;
    return exp.status === "published" || exp.status === "archived";
  }
  visibleExp(a, experienceId) {
    const exp = this.expRow(a, experienceId);
    if (!this.canSee(a, exp)) fail("NOT_FOUND");
    return exp;
  }
  managerExp(a, experienceId) {
    const exp = this.expRow(a, experienceId);
    if (!this.canSee(a, exp) && exp.ownerId !== a.userId) fail("NOT_FOUND");
    if (a.isOps || !this.isManager(a, exp)) fail("FORBIDDEN");
    return exp;
  }
  assertChildSuitable(a, exp) {
    if (a.ageYears !== null && a.ageYears < exp.minAge) fail("CHILD_NOT_SUITABLE");
    if (a.isChild && exp.childSuitability === "adults_only") fail("CHILD_NOT_SUITABLE");
    if (a.isChild && exp.childSuitability === "guardian_required" && !a.guardianConsent)
      fail("CHILD_NOT_SUITABLE");
    if (!a.isChild && a.ageYears !== null && a.ageYears < 18 &&
        exp.childSuitability === "adults_only") fail("CHILD_NOT_SUITABLE");
  }
  progressRow(tenantId, courseId, lessonId, learnerId) {
    return this.state.progress.find((p) =>
      p.tenantId === tenantId && p.courseId === courseId &&
      p.lessonId === lessonId && p.learnerId === learnerId) ?? null;
  }
  // Evidence is keyed by block id, so block order changes and
  // revisions (which keep block ids) never erase recorded proof.
  blockSatisfied(exp, block, evidence) {
    if (!evidence) return false;
    if (block.type === "video" || block.type === "audio")
      return (evidence.watchedPercent ?? 0) >= exp.watchThresholdPercent;
    if (block.type === "exercise")
      return evidence.exerciseVerified === true &&
        (evidence.bestScorePercent ?? -1) >= exp.passPercent;
    return evidence.readConfirmed === true;
  }
  progressView(a, exp, learnerId = a.userId) {
    const row = this.progressRow(exp.tenantId, exp.courseId, exp.lessonId, learnerId);
    const blocks = this.blocksOf(exp);
    const required = blocks.filter((b) => b.required);
    const satisfied = required.filter(
      (b) => this.blockSatisfied(exp, b, row?.evidence?.[b.id]));
    const percent = required.length === 0 ? 0
      : Math.round((satisfied.length / required.length) * 100);
    const isComplete = required.length > 0 && (exp.completionType === "all_required"
      ? satisfied.length === required.length
      : percent >= exp.completionPercent);
    return {
      courseId: exp.courseId, lessonId: exp.lessonId, learnerId,
      completedRequired: satisfied.length, totalRequired: required.length,
      progressPercent: percent, isComplete,
      blocks: blocks.map((b) => ({
        blockId: b.id, required: b.required,
        satisfied: this.blockSatisfied(exp, b, row?.evidence?.[b.id]),
      })),
    };
  }
  prerequisitesMet(a, exp) {
    return this.prereqsOf(exp).every((lessonId) => {
      const pre = this.publishedFor(exp.tenantId, exp.courseId, lessonId);
      return pre !== null && this.progressView(a, pre).isComplete;
    });
  }
  async hasEntitlement(a, exp) {
    if (!this.entitlements) return false;
    try {
      return Boolean(await this.entitlements.hasLessonAccess(
        a.tenantId, a.userId, exp.courseId, exp.lessonId));
    } catch { return false; }
  }

  // ---- views ------------------------------------------------------------
  // Content fields (body, mediaRef, externalUrl, exerciseRef) appear
  // only when the caller may open the block: manager/reviewer, an
  // entitled learner whose prerequisites are met, or a free-preview
  // block. Ops sees metadata only. Locked blocks say so in text.
  expView(a, exp, { entitled = false, preview = false } = {}) {
    const manager = this.isManager(a, exp) && !a.isOps;
    const reviewer = REVIEWERS.has(a.role) && !a.isOps;
    const prereqMet = manager || reviewer || preview || this.prerequisitesMet(a, exp);
    // Ops is metadata-only and an unsuitable child sees no content,
    // not even free-preview blocks (list views included).
    let suitable = true;
    if (!manager && !reviewer && !preview) {
      try { this.assertChildSuitable(a, exp); } catch { suitable = false; }
    }
    const openAll = manager || reviewer || preview ||
      (entitled && prereqMet && suitable && exp.status === "published");
    const progress = a.role === "learner" && !preview
      ? this.progressView(a, exp) : null;
    const satisfiedById = new Map(
      (progress?.blocks ?? []).map((b) => [b.blockId, b.satisfied]));
    const blocks = this.blocksOf(exp).map((b) => {
      const open = openAll || (b.freePreview && prereqMet && suitable &&
        !a.isOps && exp.status === "published");
      const view = {
        id: b.id, type: b.type, titleBn: b.titleBn, titleEn: b.titleEn,
        position: b.position, required: b.required, freePreview: b.freePreview,
        durationSec: b.durationSec, locked: !open,
        satisfied: satisfiedById.get(b.id) ?? false,
        bodyBn: null, bodyEn: null, mediaRef: null,
        externalUrl: null, exerciseRef: null, sourceAttribution: null,
      };
      if (open) {
        view.bodyBn = b.bodyBn; view.bodyEn = b.bodyEn;
        view.mediaRef = b.mediaRef; view.externalUrl = b.externalUrl;
        view.exerciseRef = b.exerciseRef;
        view.sourceAttribution = b.sourceAttribution;
      }
      return view;
    });
    return {
      id: exp.id, courseId: exp.courseId, lessonId: exp.lessonId,
      titleBn: exp.titleBn, titleEn: exp.titleEn, ownerId: exp.ownerId,
      status: exp.status, revisionNo: exp.revisionNo,
      supersedesId: exp.supersedesId, version: exp.version,
      childSuitability: exp.childSuitability, minAge: exp.minAge,
      completionType: exp.completionType, completionPercent: exp.completionPercent,
      watchThresholdPercent: exp.watchThresholdPercent, passPercent: exp.passPercent,
      prerequisiteLessonIds: this.prereqsOf(exp),
      prerequisitesMet: prereqMet,
      blockCount: blocks.length,
      requiredBlockCount: blocks.filter((b) => b.required).length,
      blocks, progress, preview,
      createdAt: exp.createdAt, updatedAt: exp.updatedAt,
    };
  }

  // ---- experience lifecycle ---------------------------------------------
  createExperience(actor, input = {}) {
    const a = this.actor(actor);
    return this.mutate(a, () => {
      if (a.isOps || !CREATORS.has(a.role)) fail("FORBIDDEN");
      const courseId = reqId(input.courseId);
      const lessonId = reqId(input.lessonId);
      const payload = { courseId, lessonId, titleBn: input.titleBn, titleEn: input.titleEn };
      const { value, duplicate } = this.idempotent(
        a, "lesson.create", input.idempotencyKey, payload, () => {
          const clash = this.state.experiences.some((e) =>
            e.tenantId === a.tenantId && e.courseId === courseId &&
            e.lessonId === lessonId &&
            (e.status === "draft" || e.status === "published"));
          if (clash) fail("DUPLICATE_LESSON");
          const at = new Date(this.now()).toISOString();
          const exp = {
            id: randomUUID(), tenantId: a.tenantId, courseId, lessonId,
            titleBn: reqString(input.titleBn, 200),
            titleEn: reqString(input.titleEn, 200),
            ownerId: a.userId, status: "draft", revisionNo: 1,
            supersedesId: null, version: 1,
            childSuitability: optEnum(input.childSuitability, CHILD_SUITABILITY, null),
            minAge: optPercent(input.minAge, 0, 25, 0),
            completionType: optEnum(input.completionType, COMPLETION_TYPES, "all_required"),
            completionPercent: optPercent(input.completionPercent, 1, 100, 100),
            watchThresholdPercent: optPercent(input.watchThresholdPercent, 50, 100, 90),
            passPercent: optPercent(input.passPercent, 1, 100, 60),
            createdBy: a.userId, createdAt: at, updatedAt: at,
          };
          this.state.experiences.push(exp);
          this.audit(a, exp, "lesson.created", { revisionNo: 1 });
          return this.expView(a, exp);
        });
      return { ...value, duplicate };
    });
  }

  updateExperience(actor, experienceId, input = {}) {
    const a = this.actor(actor);
    return this.mutate(a, () => {
      const exp = this.managerExp(a, experienceId);
      this.checkVersion(exp, input.expectedVersion);
      if (exp.status !== "draft") fail("LESSON_LOCKED");
      if (input.titleBn !== undefined) exp.titleBn = reqString(input.titleBn, 200);
      if (input.titleEn !== undefined) exp.titleEn = reqString(input.titleEn, 200);
      if (input.childSuitability !== undefined)
        exp.childSuitability = optEnum(input.childSuitability, CHILD_SUITABILITY, null);
      if (input.minAge !== undefined) exp.minAge = optPercent(input.minAge, 0, 25, 0);
      if (input.completionType !== undefined)
        exp.completionType = reqEnum(input.completionType, COMPLETION_TYPES);
      if (input.completionPercent !== undefined)
        exp.completionPercent = reqPercent(input.completionPercent, 1, 100);
      if (input.watchThresholdPercent !== undefined)
        exp.watchThresholdPercent = reqPercent(input.watchThresholdPercent, 50, 100);
      if (input.passPercent !== undefined)
        exp.passPercent = reqPercent(input.passPercent, 1, 100);
      // Tightening suitability re-checks every external link already in.
      if (exp.childSuitability !== "adults_only")
        for (const b of this.blocksOf(exp))
          if (b.type === "external_link") this.assertExternalAllowed(exp, b.externalUrl);
      this.touch(exp);
      this.audit(a, exp, "lesson.updated", { version: exp.version });
      return this.expView(a, exp);
    });
  }

  // ---- blocks -------------------------------------------------------------
  // External links: https only, no credentials, no IP/localhost host.
  // Child-facing lessons additionally need the injected allowlist;
  // without one the block is honestly blocked, never waved through.
  assertExternalAllowed(exp, rawUrl) {
    let url;
    try { url = new URL(rawUrl); } catch { fail("VALIDATION"); }
    const host = url.hostname.toLowerCase();
    if (url.protocol !== "https:" || url.username || url.password ||
        host === "localhost" || host.endsWith(".local") ||
        /^\d+\.\d+\.\d+\.\d+$/.test(host) || host.includes(":") ||
        !host.includes("."))
      fail("EXTERNAL_LINK_BLOCKED", { status: "blocked", reason: "unsafe_url" });
    if (exp.childSuitability !== "adults_only") {
      if (!this.externalAllowlist)
        fail("EXTERNAL_LINK_BLOCKED",
          { status: "blocked", reason: "allowlist_not_configured" });
      const allowed = this.externalAllowlist.some(
        (d) => host === d || host.endsWith(`.${d}`));
      if (!allowed)
        fail("EXTERNAL_LINK_BLOCKED", { status: "blocked", reason: "not_allowlisted" });
    }
    return url.toString();
  }
  normalizeBlock(exp, input, base = null) {
    const type = base && input.type === undefined
      ? base.type : reqEnum(input.type, BLOCK_TYPES);
    const pick = (field, fn, fallback) =>
      input[field] !== undefined ? fn(input[field]) : (base ? base[field] : fallback);
    const block = {
      type,
      titleBn: pick("titleBn", (v) => reqString(v, 200), null),
      titleEn: pick("titleEn", (v) => reqString(v, 200), null),
      required: pick("required", (v) => optBool(v, true), true),
      freePreview: pick("freePreview", (v) => optBool(v, false), false),
      durationSec: pick("durationSec",
        (v) => (Number.isSafeInteger(v) && v >= 0 && v <= 86400 ? v : fail("VALIDATION")), 0),
      bodyBn: type === "text" ? pick("bodyBn", (v) => optBody(v, 20000), null) : null,
      bodyEn: type === "text" ? pick("bodyEn", (v) => optBody(v, 20000), null) : null,
      mediaRef: ["video", "audio", "file"].includes(type)
        ? pick("mediaRef", (v) => optString(v, 500), null) : null,
      exerciseRef: type === "exercise"
        ? pick("exerciseRef", (v) => optString(v, 500), null) : null,
      externalUrl: null,
      sourceAttribution: pick("sourceAttribution", (v) => optString(v, 500), null),
      rightsDeclaration: pick("rightsDeclaration",
        (v) => optEnum(v, RIGHTS_DECLARATIONS, null), null),
    };
    if (block.titleBn === null || block.titleEn === null) fail("VALIDATION");
    if (type === "external_link") {
      const raw = input.externalUrl !== undefined ? input.externalUrl : base?.externalUrl;
      if (typeof raw !== "string" || !raw.trim()) fail("VALIDATION");
      block.externalUrl = this.assertExternalAllowed(exp, raw.trim());
    }
    return block;
  }
  draftExp(a, experienceId) {
    const exp = this.managerExp(a, experienceId);
    if (exp.status !== "draft") fail("LESSON_LOCKED");
    return exp;
  }
  addBlock(actor, experienceId, input = {}) {
    const a = this.actor(actor);
    return this.mutate(a, () => {
      const exp = this.draftExp(a, experienceId);
      const existing = this.blocksOf(exp);
      const position = input.position === undefined
        ? existing.length + 1 : reqPosition(input.position);
      if (existing.some((b) => b.position === position)) fail("DUPLICATE_POSITION");
      const block = {
        id: randomUUID(), tenantId: a.tenantId, experienceId: exp.id,
        position, ...this.normalizeBlock(exp, input),
      };
      this.state.blocks.push(block);
      this.touch(exp);
      this.audit(a, exp, "lesson.block_added", { blockId: block.id, type: block.type, position });
      return this.expView(a, exp);
    });
  }
  updateBlock(actor, experienceId, blockId, input = {}) {
    const a = this.actor(actor);
    return this.mutate(a, () => {
      const exp = this.draftExp(a, experienceId);
      this.checkVersion(exp, input.expectedVersion);
      const block = this.blocksOf(exp).find((b) => b.id === reqId(blockId));
      if (!block) fail("NOT_FOUND");
      Object.assign(block, this.normalizeBlock(exp, input, block));
      this.touch(exp);
      this.audit(a, exp, "lesson.block_updated", { blockId: block.id, type: block.type });
      return this.expView(a, exp);
    });
  }
  removeBlock(actor, experienceId, blockId) {
    const a = this.actor(actor);
    return this.mutate(a, () => {
      const exp = this.draftExp(a, experienceId);
      const block = this.blocksOf(exp).find((b) => b.id === reqId(blockId));
      if (!block) fail("NOT_FOUND");
      this.state.blocks = this.state.blocks.filter(
        (b) => !(b.experienceId === exp.id && b.id === block.id));
      // Positions close up; recorded evidence (keyed by block id) stays.
      this.blocksOf(exp).forEach((b, i) => { b.position = i + 1; });
      this.touch(exp);
      this.audit(a, exp, "lesson.block_removed", { blockId: block.id, type: block.type });
      return this.expView(a, exp);
    });
  }
  reorderBlocks(actor, experienceId, input = {}) {
    const a = this.actor(actor);
    return this.mutate(a, () => {
      const exp = this.draftExp(a, experienceId);
      this.checkVersion(exp, input.expectedVersion);
      const blocks = this.blocksOf(exp);
      const ordered = input.orderedBlockIds;
      if (!Array.isArray(ordered) || ordered.length !== blocks.length ||
          new Set(ordered).size !== ordered.length ||
          !ordered.every((id) => blocks.some((b) => b.id === id)))
        fail("VALIDATION");
      ordered.forEach((id, i) => {
        blocks.find((b) => b.id === id).position = i + 1;
      });
      this.touch(exp);
      this.audit(a, exp, "lesson.blocks_reordered", { blockCount: blocks.length });
      return this.expView(a, exp);
    });
  }

  // ---- prerequisites ------------------------------------------------------
  setPrerequisites(actor, experienceId, input = {}) {
    const a = this.actor(actor);
    return this.mutate(a, () => {
      const exp = this.draftExp(a, experienceId);
      this.checkVersion(exp, input.expectedVersion);
      const ids = input.prerequisiteLessonIds;
      if (!Array.isArray(ids) || ids.length > 50) fail("VALIDATION");
      const wanted = [...new Set(ids.map((id) => reqId(id)))];
      if (wanted.includes(exp.lessonId)) fail("PREREQUISITE_CYCLE");
      for (const lessonId of wanted) {
        const exists = this.state.experiences.some((e) =>
          e.tenantId === a.tenantId && e.courseId === exp.courseId &&
          e.lessonId === lessonId && e.status !== "archived" &&
          e.status !== "superseded");
        if (!exists) fail("NOT_FOUND");
      }
      // Cycle check over the whole course graph with the new edges in.
      const edges = new Map();
      for (const e of this.state.experiences) {
        if (e.tenantId !== a.tenantId || e.courseId !== exp.courseId) continue;
        if (e.status === "archived" || e.status === "superseded") continue;
        const current = e.id === exp.id ? wanted : this.prereqsOf(e);
        if (!edges.has(e.lessonId) || e.status === "draft")
          edges.set(e.lessonId, current);
      }
      const visiting = new Set(); const done = new Set();
      const walk = (node) => {
        if (done.has(node)) return;
        if (visiting.has(node)) fail("PREREQUISITE_CYCLE");
        visiting.add(node);
        for (const next of edges.get(node) ?? []) walk(next);
        visiting.delete(node); done.add(node);
      };
      walk(exp.lessonId);
      this.state.prerequisites = this.state.prerequisites.filter(
        (p) => p.experienceId !== exp.id);
      for (const lessonId of wanted)
        this.state.prerequisites.push({
          tenantId: a.tenantId, experienceId: exp.id,
          courseId: exp.courseId, lessonId: exp.lessonId,
          prerequisiteLessonId: lessonId,
        });
      this.touch(exp);
      this.audit(a, exp, "lesson.prerequisites_set", { count: wanted.length });
      return this.expView(a, exp);
    });
  }

  // ---- publish / archive / revision ---------------------------------------
  publishGateGaps(exp) {
    const gaps = [];
    if (!exp.childSuitability) gaps.push("childSuitability");
    const blocks = this.blocksOf(exp);
    if (blocks.length === 0) gaps.push("blocks");
    if (blocks.length > 0 && !blocks.some((b) => b.required)) gaps.push("requiredBlock");
    for (const b of blocks) {
      if (b.type === "text" && (!b.bodyBn || !b.bodyEn)) gaps.push(`blockBody:${b.id}`);
      if (["video", "audio", "file"].includes(b.type) && !b.mediaRef)
        gaps.push(`blockMedia:${b.id}`);
      if (b.type === "exercise" && !b.exerciseRef) gaps.push(`blockExercise:${b.id}`);
      if (b.type !== "text") {
        if (!b.rightsDeclaration) gaps.push(`blockRights:${b.id}`);
        if (!b.sourceAttribution) gaps.push(`blockSource:${b.id}`);
      }
      if (b.type === "external_link" && exp.childSuitability !== "adults_only") {
        try { this.assertExternalAllowed(exp, b.externalUrl); }
        catch { gaps.push(`blockExternal:${b.id}`); }
      }
    }
    for (const lessonId of this.prereqsOf(exp))
      if (!this.publishedFor(exp.tenantId, exp.courseId, lessonId))
        gaps.push(`prerequisiteUnpublished:${lessonId}`);
    return gaps;
  }
  publish(actor, experienceId, input = {}) {
    const a = this.actor(actor);
    return this.mutate(a, () => {
      const exp = this.managerExp(a, experienceId);
      this.checkVersion(exp, input.expectedVersion);
      if (exp.status !== "draft") fail("INVALID_TRANSITION");
      const gaps = this.publishGateGaps(exp);
      if (gaps.length) fail("PUBLISH_GATE_FAILED", { gaps });
      const previous = this.publishedFor(exp.tenantId, exp.courseId, exp.lessonId);
      if (previous && previous.id !== exp.id) previous.status = "superseded";
      exp.status = "published";
      const blocks = this.blocksOf(exp);
      const snapshot = blocks.map((b) => ({
        id: b.id, type: b.type, position: b.position, required: b.required,
        freePreview: b.freePreview, titleBn: b.titleBn, titleEn: b.titleEn,
      }));
      this.state.versions.push({
        id: randomUUID(), tenantId: a.tenantId, experienceId: exp.id,
        courseId: exp.courseId, lessonId: exp.lessonId,
        revisionNo: exp.revisionNo, titleBn: exp.titleBn, titleEn: exp.titleEn,
        blockCount: blocks.length,
        requiredBlockCount: blocks.filter((b) => b.required).length,
        completionType: exp.completionType,
        snapshotHash: fingerprint(snapshot),
        publishedBy: a.userId, publishedAt: new Date(this.now()).toISOString(),
      });
      this.touch(exp);
      this.audit(a, exp, "lesson.published", {
        revisionNo: exp.revisionNo, blockCount: blocks.length,
        supersededId: previous && previous.id !== exp.id ? previous.id : null,
      });
      return this.expView(a, exp);
    });
  }
  archive(actor, experienceId, input = {}) {
    const a = this.actor(actor);
    return this.mutate(a, () => {
      const exp = this.managerExp(a, experienceId);
      this.checkVersion(exp, input.expectedVersion);
      if (exp.status === "archived" || exp.status === "superseded")
        fail("INVALID_TRANSITION");
      const dependents = this.state.prerequisites.filter((p) =>
        p.tenantId === a.tenantId && p.courseId === exp.courseId &&
        p.prerequisiteLessonId === exp.lessonId &&
        p.experienceId !== exp.id &&
        this.state.experiences.some((e) => e.id === p.experienceId &&
          (e.status === "draft" || e.status === "published")));
      if (dependents.length) fail("DEPENDENT_LESSONS", { count: dependents.length });
      exp.status = "archived";
      this.touch(exp);
      this.audit(a, exp, "lesson.archived", { revisionNo: exp.revisionNo });
      return this.expView(a, exp);
    });
  }
  // A published lesson is never edited in place: a revision is a new
  // draft (blocks keep their ids, so learner evidence carries over)
  // while the published revision keeps serving learners.
  createRevision(actor, experienceId) {
    const a = this.actor(actor);
    return this.mutate(a, () => {
      const source = this.managerExp(a, experienceId);
      if (source.status !== "published") fail("INVALID_TRANSITION");
      const draftExists = this.state.experiences.some((e) =>
        e.tenantId === a.tenantId && e.courseId === source.courseId &&
        e.lessonId === source.lessonId && e.status === "draft");
      if (draftExists) fail("DUPLICATE_LESSON");
      const at = new Date(this.now()).toISOString();
      const exp = {
        ...structuredClone(source), id: randomUUID(), status: "draft",
        revisionNo: source.revisionNo + 1, supersedesId: source.id,
        version: 1, createdBy: a.userId, createdAt: at, updatedAt: at,
      };
      this.state.experiences.push(exp);
      for (const b of this.blocksOf(source))
        this.state.blocks.push({ ...structuredClone(b), experienceId: exp.id });
      for (const lessonId of this.prereqsOf(source))
        this.state.prerequisites.push({
          tenantId: a.tenantId, experienceId: exp.id,
          courseId: exp.courseId, lessonId: exp.lessonId,
          prerequisiteLessonId: lessonId,
        });
      this.audit(a, exp, "lesson.revision_created",
        { supersedesId: source.id, revisionNo: exp.revisionNo });
      return this.expView(a, exp);
    });
  }

  // ---- learner progress -----------------------------------------------------
  // Completion is derived from evidence, never from a caller claim:
  // read confirmation for text/file/external, watched percent for
  // video/audio, and an exercise-port-verified score for exercises.
  // Without the exercise port that path is blocked, not faked.
  async recordProgress(actor, experienceId, input = {}) {
    const a = this.actor(actor);
    return this.mutateAsync(a, async () => {
      if (a.isOps || a.role !== "learner") fail("FORBIDDEN");
      const exp = this.visibleExp(a, experienceId);
      if (exp.status !== "published") fail("NOT_FOUND");
      this.assertChildSuitable(a, exp);
      if (!this.prerequisitesMet(a, exp)) fail("PREREQUISITE_NOT_MET");
      if (!(await this.hasEntitlement(a, exp))) fail("NOT_ENROLLED");
      const block = this.blocksOf(exp).find((b) => b.id === reqId(input.blockId));
      if (!block) fail("NOT_FOUND");
      let row = this.progressRow(exp.tenantId, exp.courseId, exp.lessonId, a.userId);
      if (!row) {
        row = {
          id: randomUUID(), tenantId: a.tenantId, courseId: exp.courseId,
          lessonId: exp.lessonId, learnerId: a.userId, evidence: {},
        };
        this.state.progress.push(row);
      }
      const before = this.progressView(a, exp);
      const evidence = { ...(row.evidence[block.id] ?? {}) };
      if (block.type === "video" || block.type === "audio") {
        const watched = reqPercent(input.watchedPercent, 0, 100);
        // Monotonic: re-reporting a smaller percent never rewinds proof.
        evidence.watchedPercent = Math.max(evidence.watchedPercent ?? 0, watched);
      } else if (block.type === "exercise") {
        if (!this.exercises)
          fail("EXERCISE_NOT_CONFIGURED", { status: "blocked" });
        const attemptRef = reqString(input.attemptRef, 500);
        let result = null;
        try {
          result = await this.exercises.verify({
            tenantId: a.tenantId, userId: a.userId, courseId: exp.courseId,
            lessonId: exp.lessonId, blockId: block.id,
            exerciseRef: block.exerciseRef, attemptRef,
          });
        } catch { result = null; }
        if (!result || !Number.isSafeInteger(result.scorePercent) ||
            result.scorePercent < 0 || result.scorePercent > 100)
          fail("EXERCISE_NOT_VERIFIED");
        evidence.bestScorePercent = Math.max(
          evidence.bestScorePercent ?? -1, result.scorePercent);
        evidence.exerciseVerified = true;
      } else {
        if (input.readConfirmed !== true) fail("VALIDATION");
        evidence.readConfirmed = true;
      }
      const changed = JSON.stringify(row.evidence[block.id] ?? null) !==
        JSON.stringify(evidence);
      row.evidence[block.id] = evidence;
      const after = this.progressView(a, exp);
      if (changed)
        this.audit(a, exp, after.isComplete && !before.isComplete
          ? "lesson.completed" : "lesson.progress_recorded",
          { blockId: block.id, type: block.type });
      return { ...after, duplicate: !changed };
    });
  }

  // ---- media resolution -------------------------------------------------------
  // The mediaRef is an opaque key. A real address exists only when the
  // injected media port returns one; absent port = not_configured,
  // port refusal/failure = unavailable. Never an invented URL.
  async resolveMedia(actor, experienceId, blockId) {
    const a = this.actor(actor);
    const exp = this.visibleExp(a, experienceId);
    const block = this.blocksOf(exp).find((b) => b.id === reqId(blockId));
    if (!block || !block.mediaRef) fail("NOT_FOUND");
    const manager = this.isManager(a, exp) && !a.isOps;
    const reviewer = REVIEWERS.has(a.role) && !a.isOps;
    if (!manager && !reviewer) {
      if (exp.status !== "published") fail("NOT_FOUND");
      this.assertChildSuitable(a, exp);
      if (!block.freePreview) {
        if (!this.prerequisitesMet(a, exp)) fail("PREREQUISITE_NOT_MET");
        if (!(await this.hasEntitlement(a, exp))) fail("NOT_ENROLLED");
      }
    }
    if (!this.media) fail("MEDIA_NOT_CONFIGURED", { status: "not_configured" });
    let resolved = null;
    try {
      resolved = await this.media.resolve(
        { tenantId: a.tenantId, mediaRef: block.mediaRef });
    } catch { resolved = null; }
    if (!resolved || typeof resolved.url !== "string" || !resolved.url)
      fail("MEDIA_UNAVAILABLE", { status: "unavailable" });
    return { blockId: block.id, status: "ready", url: resolved.url };
  }

  // ---- reads ------------------------------------------------------------------
  async getExperience(actor, experienceId) {
    const a = this.actor(actor);
    const exp = this.visibleExp(a, experienceId);
    if (exp.status === "published" && !this.isManager(a, exp) &&
        !REVIEWERS.has(a.role) && !a.isOps)
      this.assertChildSuitable(a, exp);
    const entitled = a.role === "learner" && exp.status === "published"
      ? await this.hasEntitlement(a, exp) : false;
    return this.expView(a, exp, { entitled });
  }
  // Teacher/reviewer preview: the learner reading view, clearly marked,
  // and it records no progress.
  preview(actor, experienceId) {
    const a = this.actor(actor);
    const exp = this.expRow(a, experienceId);
    if (!this.canSee(a, exp)) fail("NOT_FOUND");
    if (a.isOps || (!this.isManager(a, exp) && !REVIEWERS.has(a.role)))
      fail("FORBIDDEN");
    return this.expView(a, exp, { preview: true });
  }
  async listExperiences(actor, query = {}) {
    const a = this.actor(actor);
    let rows = this.state.experiences.filter(
      (e) => e.tenantId === a.tenantId && this.canSee(a, e));
    if (query.courseId !== undefined)
      rows = rows.filter((e) => e.courseId === reqId(query.courseId));
    if (query.status !== undefined) {
      const status = reqEnum(query.status, LESSON_STATUSES);
      rows = rows.filter((e) => e.status === status);
    }
    if (query.mine === true || query.mine === "true")
      rows = rows.filter((e) => e.ownerId === a.userId);
    rows.sort((x, y) => x.createdAt.localeCompare(y.createdAt) || x.id.localeCompare(y.id));
    const views = [];
    for (const exp of rows) {
      const entitled = a.role === "learner" && exp.status === "published"
        ? await this.hasEntitlement(a, exp) : false;
      views.push(this.expView(a, exp, { entitled }));
    }
    return views;
  }
  myProgress(actor) {
    const a = this.actor(actor);
    if (a.role !== "learner") fail("FORBIDDEN");
    return this.state.progress
      .filter((p) => p.tenantId === a.tenantId && p.learnerId === a.userId)
      .map((p) => {
        const exp = this.publishedFor(p.tenantId, p.courseId, p.lessonId);
        return exp
          ? { ...this.progressView(a, exp),
              titleBn: exp.titleBn, titleEn: exp.titleEn }
          : { courseId: p.courseId, lessonId: p.lessonId, learnerId: p.learnerId,
              completedRequired: 0, totalRequired: 0, progressPercent: 0,
              isComplete: false, blocks: [], titleBn: null, titleEn: null };
      });
  }
  listVersions(actor, experienceId) {
    const a = this.actor(actor);
    const exp = this.visibleExp(a, experienceId);
    return this.state.versions
      .filter((v) => v.tenantId === a.tenantId &&
        v.courseId === exp.courseId && v.lessonId === exp.lessonId)
      .map((v) => ({ ...v }));
  }
  listAudit(actor, experienceId) {
    const a = this.actor(actor);
    const exp = this.expRow(a, experienceId);
    if (!this.isManager(a, exp) && !a.isOps) fail("FORBIDDEN");
    return this.state.audit
      .filter((r) => r.tenantId === a.tenantId &&
        r.courseId === exp.courseId && r.lessonId === exp.lessonId)
      .map((r) => structuredClone(r));
  }
  counts(actor) {
    const a = this.actor(actor);
    const exps = this.state.experiences.filter(
      (e) => e.tenantId === a.tenantId && this.canSee(a, e));
    const ids = new Set(exps.map((e) => e.id));
    return {
      experiences: exps.length,
      draft: exps.filter((e) => e.status === "draft").length,
      published: exps.filter((e) => e.status === "published").length,
      archived: exps.filter((e) => e.status === "archived").length,
      blocks: this.state.blocks.filter((b) => ids.has(b.experienceId)).length,
      prerequisites: this.state.prerequisites.filter(
        (p) => ids.has(p.experienceId)).length,
      progressRecords: this.state.progress.filter((p) =>
        p.tenantId === a.tenantId && exps.some((e) =>
          e.courseId === p.courseId && e.lessonId === p.lessonId)).length,
      versions: this.state.versions.filter((v) =>
        v.tenantId === a.tenantId && exps.some((e) =>
          e.courseId === v.courseId && e.lessonId === v.lessonId)).length,
    };
  }
}
