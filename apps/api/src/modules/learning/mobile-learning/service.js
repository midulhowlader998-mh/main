// Mobile-learning service (steps 356-360): same learning, same
// data, arranged for small screens and slow connections. Progress
// and completion are real only when the bound progressRecorder
// confirms the source system recorded them; a client claim, an
// opened screen, or a queued event is never completion. Offline
// events land in a recorded queue with fixed conflict rules
// (design doc); pending stays pending until the recorder confirms.
//
// Ports (injected by the Coordinator when wiring; unbound = honest
// blocked, never a guessed success):
//   lessonCatalog.getMobileHome({ tenantId, userId, role })
//     -> { lessons: [{ lessonId, titleBn, titleEn, state,
//          positionSeconds }] }   (state from the source system)
//   lessonCatalog.getLesson({ tenantId, userId, role, lessonId })
//     -> { lessonId, titleBn, titleEn, state, positionSeconds,
//          durationSeconds, mediaVariants: [{ variantId, kind,
//          quality, bytes, url }] } | null  (null = not found or
//          not assigned; indistinguishable on purpose)
//   progressRecorder.record({ tenantId, learnerId, lessonId,
//     positionSeconds, completed, clientEventId })
//     -> { recorded: true, serverPositionSeconds, serverCompleted }
//     (must be idempotent by clientEventId)
//   deviceRegistry.verify({ tenantId, userId, deviceId }) -> bool
//   pushPort.register({ tenantId, userId, deviceId, pushToken })
//     -> { subscriptionId }  (the token itself is never stored here)
//   guardianLinks.isVerifiedGuardian(tenantId, guardianId, learnerId)
//     -> bool
//   auditSink(row)  (optional hook; failure rolls the change back)
//
// Actor, tenant and role come from the host session argument only;
// payload tenant/role/completion claims are never trusted. Child-
// data minimisation: no location, device model/serial, contact or
// birthdate field is accepted or stored anywhere.
import { randomUUID, randomBytes, createHash, timingSafeEqual } from "node:crypto";
import { fail } from "./errors.js";

export const LESSON_STATES = Object.freeze(["not_started", "in_progress", "completed"]);
export const MEDIA_KINDS = Object.freeze(["video", "audio", "image", "document"]);
export const MEDIA_QUALITIES = Object.freeze(["low", "standard", "high"]);
export const CONNECTIONS = Object.freeze(["slow", "fast", "offline"]);
export const QUEUE_STATUSES = Object.freeze(
  ["applied", "duplicate", "conflict", "rejected", "pending"]);
export const MAX_BATCH_EVENTS = 100;
export const MAX_ACTIVE_DEVICES = 5;
export const MAX_FAILED_TOKEN_ATTEMPTS = 10;
export const TOUCH_TARGET_PX = 44;
export const BASE_FONT_PX = 16;

const LEARNER_ROLES = new Set(["learner", "student"]);
const TEACHER_ROLES = new Set(["teacher"]);
const GUARDIAN_ROLES = new Set(["guardian", "parent"]);
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const RATE_LIMIT = 240;
const RATE_WINDOW_MS = 60_000;
const FUTURE_SKEW_MS = 5 * 60_000;
const PAST_SKEW_MS = 7 * 24 * 60 * 60_000; // offline queue may be old
const MAX_POSITION_SECONDS = 86_400;

const sha256 = (s) => createHash("sha256").update(s).digest("hex");
const fingerprint = (obj) => sha256(JSON.stringify(obj));

function reqId(v) {
  if (typeof v !== "string" || !ID_RE.test(v)) fail("VALIDATION");
  return v;
}
function optId(v) {
  if (v === undefined || v === null) return null;
  return reqId(v);
}
function reqString(v, max) {
  if (typeof v !== "string") fail("VALIDATION");
  const t = v.trim();
  if (!t || t.length > max) fail("VALIDATION");
  return t;
}
function optBool(v, fallback) {
  if (v === undefined || v === null) return fallback;
  if (typeof v !== "boolean") fail("VALIDATION");
  return v;
}

// ---- layout model (one model for screen + API; rotation-safe) -----
// State lives on the server (position, queue), so rotating the
// screen changes only this layout, never the learning state.
export function layoutForWidth(width) {
  const w = Number.isSafeInteger(width) && width >= 240 && width <= 4096
    ? width : 360;
  const breakpoint = w < 360 ? "compact" : w < 768 ? "regular" : "wide";
  return {
    width: w,
    breakpoint,
    columns: breakpoint === "wide" ? 2 : 1,
    navigation: breakpoint === "wide" ? "side" : "bottom",
    touchTargetPx: TOUCH_TARGET_PX,
    baseFontPx: BASE_FONT_PX,
    longWordWrap: "anywhere",
  };
}

export const DEFAULT_PREFERENCES = Object.freeze({
  locale: "bn", dataSaver: false, textScale: 1, reduceMotion: false,
});

// Media choice: slow connection or data-saver takes the smallest
// variant; fast takes standard; offline chooses nothing and says so
// (a download we cannot prove is never claimed available).
export function chooseVariant(variants, connection) {
  if (!variants.length || connection === "offline") return null;
  const byBytes = [...variants].sort((x, y) => x.bytes - y.bytes);
  if (connection === "slow") return byBytes[0];
  return variants.find((v) => v.quality === "standard") ??
    variants.find((v) => v.quality === "high") ?? byBytes[0];
}

export class MobileLearningService {
  constructor({
    lessonCatalog = null, progressRecorder = null,
    deviceRegistry = null, pushPort = null, guardianLinks = null,
    auditSink = null, now = () => Date.now(),
  } = {}) {
    this.lessonCatalog = lessonCatalog;
    this.progressRecorder = progressRecorder;
    this.deviceRegistry = deviceRegistry;
    this.pushPort = pushPort;
    this.guardianLinks = guardianLinks;
    this.auditSink = auditSink;
    this.now = now;
    this.state = {
      sessions: [], preferences: [], variants: [], queue: [],
      progress: [], pushSubs: [], audit: [], idempotency: [],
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
  // port, audit sink) restores the whole prior state. The one
  // exception is failed-token counting, which must persist even
  // though the request fails (see requireBinding).
  async mutate(a, fn) {
    this.checkRate(a);
    const snapshot = structuredClone(this.state);
    try {
      return await fn();
    } catch (e) {
      this.state = snapshot;
      throw e;
    }
  }
  audit(a, learnerId, action, detail = {}) {
    const row = {
      id: randomUUID(), tenantId: a.tenantId, learnerId,
      actorId: a.userId, role: a.role, action, detail,
      at: new Date(this.now()).toISOString(),
    };
    if (this.auditSink) {
      try { this.auditSink(structuredClone(row)); }
      catch { fail("AUDIT_UNAVAILABLE"); }
    }
    this.state.audit.push(row);
  }
  requireOwnRole(a) {
    if (a.isOps || (!LEARNER_ROLES.has(a.role) && !TEACHER_ROLES.has(a.role)))
      fail("FORBIDDEN");
  }
  requireLearner(a) {
    if (a.isOps || !LEARNER_ROLES.has(a.role)) fail("FORBIDDEN");
  }

  // ---- device binding ---------------------------------------------------
  sessionOf(a, deviceId) {
    return this.state.sessions.find((s) =>
      s.tenantId === a.tenantId && s.userId === a.userId &&
      s.deviceId === deviceId && s.status !== "revoked") ?? null;
  }
  // Verifies the binding token. A wrong token is counted on the
  // session row and the count persists (not rolled back); at the
  // limit the binding locks until re-registration. The reply never
  // says which part was wrong.
  requireBinding(a, deviceId, deviceToken) {
    const id = reqId(deviceId);
    if (typeof deviceToken !== "string" || !deviceToken ||
        deviceToken.length > 256)
      fail("DEVICE_BINDING_INVALID");
    const session = this.sessionOf(a, id);
    if (!session) fail("DEVICE_BINDING_INVALID");
    if (session.status === "locked") fail("DEVICE_LOCKED");
    const given = Buffer.from(sha256(deviceToken), "hex");
    const stored = Buffer.from(session.tokenHash, "hex");
    if (given.length !== stored.length || !timingSafeEqual(given, stored)) {
      session.failedAttempts += 1;
      if (session.failedAttempts >= MAX_FAILED_TOKEN_ATTEMPTS)
        session.status = "locked";
      fail(session.status === "locked" ? "DEVICE_LOCKED" : "DEVICE_BINDING_INVALID");
    }
    return session;
  }

  async registerDevice(actor, input = {}) {
    const a = this.actor(actor);
    return this.mutate(a, async () => {
      this.requireOwnRole(a);
      const deviceId = reqId(input.deviceId);
      const label = input.label === undefined || input.label === null
        ? null : reqString(input.label, 40);
      let idemKey = null;
      if (input.idempotencyKey !== undefined && input.idempotencyKey !== null) {
        idemKey = reqString(input.idempotencyKey, 200);
        const prior = this.state.idempotency.find((r) =>
          r.tenantId === a.tenantId && r.actorId === a.userId &&
          r.operation === "mobile.device.register" && r.key === idemKey);
        if (prior) {
          if (prior.fingerprint !== fingerprint({ deviceId, label }))
            fail("IDEMPOTENCY_CONFLICT");
          // The token is shown once; a replay never shows it again.
          return { ...structuredClone(prior.result), duplicate: true,
            deviceToken: null, tokenShown: false };
        }
      }
      if (!this.deviceRegistry?.verify) fail("DEVICE_REGISTRY_UNAVAILABLE");
      let verified;
      try {
        verified = await this.deviceRegistry.verify(
          { tenantId: a.tenantId, userId: a.userId, deviceId });
      } catch { fail("DEVICE_REGISTRY_UNAVAILABLE"); }
      if (verified !== true) fail("DEVICE_NOT_VERIFIED");

      const existing = this.sessionOf(a, deviceId);
      const activeCount = this.state.sessions.filter((s) =>
        s.tenantId === a.tenantId && s.userId === a.userId &&
        s.status === "active").length;
      if (!existing && activeCount >= MAX_ACTIVE_DEVICES) fail("DEVICE_LIMIT");
      if (existing) existing.status = "revoked"; // rotation kills the old token
      const token = randomBytes(32).toString("base64url");
      const session = {
        id: randomUUID(), tenantId: a.tenantId, userId: a.userId,
        deviceId, label, tokenHash: sha256(token), status: "active",
        failedAttempts: 0, lastSeq: existing?.lastSeq ?? 0,
        createdAt: new Date(this.now()).toISOString(),
        lastSeenAt: new Date(this.now()).toISOString(),
      };
      this.state.sessions.push(session);
      this.audit(a, a.userId,
        existing ? "mobile.device_rotated" : "mobile.device_registered",
        { deviceId });
      const result = {
        sessionId: session.id, deviceId, label, status: "active",
        deviceToken: token, tokenShown: true, duplicate: false,
      };
      if (idemKey) {
        this.state.idempotency.push({
          tenantId: a.tenantId, actorId: a.userId,
          operation: "mobile.device.register", key: idemKey,
          fingerprint: fingerprint({ deviceId, label }),
          result: structuredClone({ ...result, deviceToken: null }),
        });
      }
      return result;
    });
  }

  async listDevices(actor) {
    const a = this.actor(actor);
    this.requireOwnRole(a);
    return {
      devices: this.state.sessions
        .filter((s) => s.tenantId === a.tenantId && s.userId === a.userId &&
          s.status !== "revoked")
        .map((s) => ({
          deviceId: s.deviceId, label: s.label, status: s.status,
          lastSeenAt: s.lastSeenAt,
        })),
    };
  }

  async revokeDevice(actor, deviceId) {
    const a = this.actor(actor);
    return this.mutate(a, async () => {
      this.requireOwnRole(a);
      const id = reqId(deviceId);
      const session = this.sessionOf(a, id);
      if (!session) fail("NOT_FOUND");
      session.status = "revoked";
      this.state.pushSubs = this.state.pushSubs.filter((p) =>
        !(p.tenantId === a.tenantId && p.userId === a.userId &&
          p.deviceId === id));
      this.audit(a, a.userId, "mobile.device_revoked", { deviceId: id });
      return { deviceId: id, status: "revoked" };
    });
  }

  // ---- preferences --------------------------------------------------------
  preferencesOf(a, deviceId) {
    const row = deviceId ? this.state.preferences.find((p) =>
      p.tenantId === a.tenantId && p.userId === a.userId &&
      p.deviceId === deviceId) : null;
    return row
      ? { locale: row.locale, dataSaver: row.dataSaver,
          textScale: row.textScale, reduceMotion: row.reduceMotion,
          source: "device" }
      : { ...DEFAULT_PREFERENCES, source: "default" };
  }

  async updatePreferences(actor, input = {}) {
    const a = this.actor(actor);
    const session = this.requireBinding(a, input.deviceId, input.deviceToken);
    return this.mutate(a, async () => {
      this.requireOwnRole(a);
      const current = this.preferencesOf(a, session.deviceId);
      const next = { ...current };
      if (input.locale !== undefined) {
        if (input.locale !== "bn" && input.locale !== "en") fail("VALIDATION");
        next.locale = input.locale;
      }
      next.dataSaver = optBool(input.dataSaver, current.dataSaver);
      next.reduceMotion = optBool(input.reduceMotion, current.reduceMotion);
      if (input.textScale !== undefined) {
        if (![1, 1.15, 1.3].includes(input.textScale)) fail("VALIDATION");
        next.textScale = input.textScale;
      }
      let row = this.state.preferences.find((p) =>
        p.tenantId === a.tenantId && p.userId === a.userId &&
        p.deviceId === session.deviceId);
      if (!row) {
        row = { tenantId: a.tenantId, userId: a.userId,
          deviceId: session.deviceId };
        this.state.preferences.push(row);
      }
      Object.assign(row, {
        locale: next.locale, dataSaver: next.dataSaver,
        textScale: next.textScale, reduceMotion: next.reduceMotion,
      });
      session.lastSeenAt = new Date(this.now()).toISOString();
      this.audit(a, a.userId, "mobile.preferences_updated",
        { deviceId: session.deviceId });
      return { deviceId: session.deviceId,
        preferences: this.preferencesOf(a, session.deviceId) };
    });
  }

  // ---- catalog views --------------------------------------------------------
  sanitizeLesson(raw) {
    if (!raw || typeof raw !== "object") fail("LESSON_CATALOG_UNAVAILABLE");
    const lessonId = typeof raw.lessonId === "string" && ID_RE.test(raw.lessonId)
      ? raw.lessonId : fail("LESSON_CATALOG_UNAVAILABLE");
    const title = (v) => typeof v === "string" ? v.slice(0, 200) : "";
    return {
      lessonId,
      title: { bn: title(raw.titleBn), en: title(raw.titleEn) },
      state: LESSON_STATES.includes(raw.state) ? raw.state : "not_started",
      positionSeconds: Number.isSafeInteger(raw.positionSeconds) &&
        raw.positionSeconds >= 0 ? raw.positionSeconds : 0,
    };
  }
  sanitizeVariants(raw) {
    if (!Array.isArray(raw)) return [];
    const out = [];
    for (const v of raw) {
      if (!v || typeof v !== "object") continue;
      if (typeof v.variantId !== "string" || !ID_RE.test(v.variantId)) continue;
      if (!MEDIA_KINDS.includes(v.kind)) continue;
      if (!MEDIA_QUALITIES.includes(v.quality)) continue;
      if (!Number.isSafeInteger(v.bytes) || v.bytes <= 0) continue;
      // Only https media leaves this service; anything else is dropped.
      if (typeof v.url !== "string" || !v.url.startsWith("https://") ||
          v.url.length > 2048) continue;
      out.push({ variantId: v.variantId, kind: v.kind,
        quality: v.quality, bytes: v.bytes, url: v.url });
    }
    return out;
  }
  connectionOf(input, preferences) {
    if (input.connection !== undefined && input.connection !== null) {
      if (!CONNECTIONS.includes(input.connection)) fail("VALIDATION");
      return input.connection;
    }
    return preferences.dataSaver ? "slow" : "fast";
  }
  queueCounts(a, learnerId) {
    const counts = { applied: 0, conflict: 0, rejected: 0, pending: 0 };
    for (const row of this.state.queue)
      if (row.tenantId === a.tenantId && row.learnerId === learnerId &&
          counts[row.status] !== undefined)
        counts[row.status] += 1;
    return counts;
  }
  // Optional device context on reads: if a device is named, its
  // binding must verify — a bad token is refused, never ignored.
  readDeviceContext(a, input) {
    const deviceId = optId(input.deviceId);
    if (deviceId === null) return null;
    return this.requireBinding(a, deviceId, input.deviceToken);
  }

  async getHome(actor, input = {}) {
    const a = this.actor(actor);
    if (a.isOps) fail("FORBIDDEN");
    let targetId = a.userId;
    let summaryOnly = false;
    if (GUARDIAN_ROLES.has(a.role)) {
      targetId = optId(input.learnerId) ?? fail("VALIDATION");
      if (!this.guardianLinks?.isVerifiedGuardian)
        fail("GUARDIAN_LINK_UNAVAILABLE");
      let ok;
      try {
        ok = await this.guardianLinks.isVerifiedGuardian(
          a.tenantId, a.userId, targetId);
      } catch { fail("GUARDIAN_LINK_UNAVAILABLE"); }
      if (ok !== true) fail("FORBIDDEN");
      summaryOnly = true;
    } else if (LEARNER_ROLES.has(a.role) || TEACHER_ROLES.has(a.role)) {
      if (input.learnerId !== undefined && input.learnerId !== null &&
          input.learnerId !== a.userId)
        fail("FORBIDDEN");
    } else fail("FORBIDDEN");

    if (!this.lessonCatalog?.getMobileHome) fail("LESSON_CATALOG_UNAVAILABLE");
    let home;
    try {
      home = await this.lessonCatalog.getMobileHome(
        { tenantId: a.tenantId, userId: targetId, role: a.role });
    } catch { fail("LESSON_CATALOG_UNAVAILABLE"); }
    if (!home || !Array.isArray(home.lessons))
      fail("LESSON_CATALOG_UNAVAILABLE");
    const lessons = home.lessons.map((l) => this.sanitizeLesson(l));
    const counts = {
      total: lessons.length,
      notStarted: lessons.filter((l) => l.state === "not_started").length,
      inProgress: lessons.filter((l) => l.state === "in_progress").length,
      completed: lessons.filter((l) => l.state === "completed").length,
    };
    const next = lessons.find((l) => l.state === "in_progress") ??
      lessons.find((l) => l.state === "not_started") ?? null;
    const view = {
      learnerId: targetId, role: a.role, summaryOnly,
      lessons, counts,
      nextLessonId: next?.lessonId ?? null,
      empty: lessons.length === 0,
      layout: layoutForWidth(input.width),
    };
    if (!summaryOnly) {
      const session = this.readDeviceContext(a, input);
      const preferences = this.preferencesOf(a, session?.deviceId ?? null);
      view.preferences = preferences;
      view.connection = this.connectionOf(input, preferences);
      view.queue = LEARNER_ROLES.has(a.role)
        ? this.queueCounts(a, a.userId) : null;
    }
    return view;
  }

  async getLesson(actor, lessonId, input = {}) {
    const a = this.actor(actor);
    this.requireOwnRole(a); // lesson content is not a guardian summary
    const id = reqId(lessonId);
    const session = this.readDeviceContext(a, input);
    const preferences = this.preferencesOf(a, session?.deviceId ?? null);
    const connection = this.connectionOf(input, preferences);
    if (!this.lessonCatalog?.getLesson) fail("LESSON_CATALOG_UNAVAILABLE");
    let raw;
    try {
      raw = await this.lessonCatalog.getLesson(
        { tenantId: a.tenantId, userId: a.userId, role: a.role, lessonId: id });
    } catch { fail("LESSON_CATALOG_UNAVAILABLE"); }
    if (raw === null || raw === undefined) fail("NOT_FOUND");
    const lesson = this.sanitizeLesson(raw);
    if (lesson.lessonId !== id) fail("LESSON_CATALOG_UNAVAILABLE");
    const variants = this.sanitizeVariants(raw.mediaVariants);
    // Record the catalog-provided variant metadata as a cache row;
    // it is never served as fresh when the catalog is unavailable.
    await this.mutate(a, async () => {
      for (const v of variants) {
        const exists = this.state.variants.some((r) =>
          r.tenantId === a.tenantId && r.lessonId === id &&
          r.variantId === v.variantId);
        if (!exists) this.state.variants.push({
          tenantId: a.tenantId, lessonId: id, ...v,
          recordedAt: new Date(this.now()).toISOString(),
        });
      }
    });
    const kinds = [...new Set(variants.map((v) => v.kind))];
    const media = kinds.map((kind) => {
      const ofKind = variants.filter((v) => v.kind === kind);
      const chosen = chooseVariant(ofKind, connection);
      return {
        kind,
        variants: ofKind.map(({ variantId, quality, bytes }) =>
          ({ variantId, quality, bytes })),
        chosen: chosen
          ? { variantId: chosen.variantId, quality: chosen.quality,
              bytes: chosen.bytes, url: chosen.url }
          : null,
        chosenReason: connection === "offline" ? "offline_no_media"
          : connection === "slow" ? "smallest_for_slow_connection"
          : "standard_for_fast_connection",
      };
    });
    const mirror = this.state.progress.find((p) =>
      p.tenantId === a.tenantId && p.learnerId === a.userId &&
      p.lessonId === id) ?? null;
    return {
      ...lesson,
      durationSeconds: Number.isSafeInteger(raw.durationSeconds) &&
        raw.durationSeconds >= 0 ? raw.durationSeconds : null,
      connection, preferences, media,
      recordedProgress: mirror
        ? { positionSeconds: mirror.positionSeconds,
            completed: mirror.completed, source: "progress_recorder" }
        : null,
      layout: layoutForWidth(input.width),
    };
  }

  // ---- offline queue / progress ---------------------------------------------
  progressOf(a, learnerId, lessonId) {
    return this.state.progress.find((p) =>
      p.tenantId === a.tenantId && p.learnerId === learnerId &&
      p.lessonId === lessonId) ?? null;
  }
  validateEvent(raw) {
    // Returns { event } or { reason } — per-event, never batch-fatal
    // (except an unusable clientEventId, which cannot key a row).
    if (!raw || typeof raw !== "object") return { reason: "invalid_event" };
    if (typeof raw.clientEventId !== "string" || !ID_RE.test(raw.clientEventId))
      return { reason: "invalid_client_event_id", unkeyable: true };
    const bad = (reason) => ({ reason, clientEventId: raw.clientEventId });
    if (typeof raw.lessonId !== "string" || !ID_RE.test(raw.lessonId))
      return bad("invalid_lesson_id");
    if (!Number.isSafeInteger(raw.clientSeq) || raw.clientSeq < 1)
      return bad("invalid_client_seq");
    if (!Number.isSafeInteger(raw.positionSeconds) ||
        raw.positionSeconds < 0 || raw.positionSeconds > MAX_POSITION_SECONDS)
      return bad("invalid_position");
    if (typeof raw.completed !== "boolean") return bad("invalid_completed");
    if (raw.clientTime !== undefined && raw.clientTime !== null) {
      const t = Date.parse(raw.clientTime);
      if (!Number.isFinite(t) || t > this.now() + FUTURE_SKEW_MS ||
          t < this.now() - PAST_SKEW_MS)
        return bad("invalid_client_time");
    }
    return { event: {
      clientEventId: raw.clientEventId, lessonId: raw.lessonId,
      clientSeq: raw.clientSeq, positionSeconds: raw.positionSeconds,
      completed: raw.completed,
    } };
  }

  // Applies one recorded queue row. Conflict rules run before the
  // recorder is called; only a recorder confirmation moves the
  // progress mirror. Returns the row's new status/reason.
  async applyRow(a, session, row) {
    const mirror = this.progressOf(a, a.userId, row.lessonId);
    const recordedPosition = mirror?.positionSeconds ?? 0;
    const recordedCompleted = mirror?.completed ?? false;
    if (recordedCompleted && !row.completed) {
      row.status = "conflict"; row.reason = "already_completed"; return row;
    }
    if (row.positionSeconds < recordedPosition &&
        !(row.completed && !recordedCompleted)) {
      row.status = "conflict"; row.reason = "stale_position"; return row;
    }
    if (!this.progressRecorder?.record) {
      row.status = "pending"; row.reason = "recorder_unavailable"; return row;
    }
    let result;
    try {
      result = await this.progressRecorder.record({
        tenantId: a.tenantId, learnerId: a.userId, lessonId: row.lessonId,
        positionSeconds: row.positionSeconds, completed: row.completed,
        clientEventId: row.clientEventId,
      });
    } catch {
      row.status = "pending"; row.reason = "recorder_error"; return row;
    }
    if (!result || result.recorded !== true) {
      row.status = "rejected"; row.reason = "recorder_refused"; return row;
    }
    const serverPosition = Number.isSafeInteger(result.serverPositionSeconds) &&
      result.serverPositionSeconds >= 0
      ? result.serverPositionSeconds : row.positionSeconds;
    let target = mirror;
    if (!target) {
      target = { tenantId: a.tenantId, learnerId: a.userId,
        lessonId: row.lessonId, positionSeconds: 0, completed: false };
      this.state.progress.push(target);
    }
    target.positionSeconds = Math.max(target.positionSeconds, serverPosition);
    target.completed = target.completed || result.serverCompleted === true;
    target.updatedAt = new Date(this.now()).toISOString();
    row.status = "applied"; row.reason = null;
    return row;
  }

  async sync(actor, input = {}) {
    const a = this.actor(actor);
    this.requireLearner(a);
    const session = this.requireBinding(a, input.deviceId, input.deviceToken);
    if (!Array.isArray(input.events)) fail("VALIDATION");
    if (input.events.length > MAX_BATCH_EVENTS) fail("BATCH_TOO_LARGE");
    return this.mutate(a, async () => {
      const results = [];
      // 1) Retry this device's pending rows first, oldest seq first,
      //    so an offline queue drains in the order it was recorded.
      const pending = this.state.queue
        .filter((r) => r.tenantId === a.tenantId &&
          r.learnerId === a.userId && r.deviceId === session.deviceId &&
          r.status === "pending")
        .sort((x, y) => x.clientSeq - y.clientSeq);
      for (const row of pending) {
        await this.applyRow(a, session, row);
        results.push({ clientEventId: row.clientEventId,
          status: row.status, reason: row.reason, retried: true });
      }
      // 2) Record and apply the new events, each with its own result.
      for (const raw of input.events) {
        const checked = this.validateEvent(raw);
        if (!checked.event) {
          if (!checked.unkeyable) {
            const exists = this.state.queue.some((r) =>
              r.tenantId === a.tenantId && r.learnerId === a.userId &&
              r.deviceId === session.deviceId &&
              r.clientEventId === checked.clientEventId);
            if (!exists) this.state.queue.push({
              id: randomUUID(), tenantId: a.tenantId, learnerId: a.userId,
              deviceId: session.deviceId,
              clientEventId: checked.clientEventId,
              lessonId: typeof raw.lessonId === "string" &&
                ID_RE.test(raw.lessonId) ? raw.lessonId : "invalid",
              clientSeq: Number.isSafeInteger(raw.clientSeq)
                ? raw.clientSeq : 0,
              positionSeconds: 0, completed: false,
              payloadHash: fingerprint(raw),
              status: "rejected", reason: checked.reason,
              recordedAt: new Date(this.now()).toISOString(),
            });
          }
          results.push({ clientEventId: checked.clientEventId ?? null,
            status: "rejected", reason: checked.reason });
          continue;
        }
        const ev = checked.event;
        const payloadHash = fingerprint(ev);
        const prior = this.state.queue.find((r) =>
          r.tenantId === a.tenantId && r.learnerId === a.userId &&
          r.deviceId === session.deviceId &&
          r.clientEventId === ev.clientEventId);
        if (prior) {
          if (prior.payloadHash !== payloadHash) {
            results.push({ clientEventId: ev.clientEventId,
              status: "conflict", reason: "idempotency_conflict" });
          } else if (prior.status === "pending") {
            await this.applyRow(a, session, prior);
            results.push({ clientEventId: ev.clientEventId,
              status: prior.status, reason: prior.reason, retried: true });
          } else {
            results.push({ clientEventId: ev.clientEventId,
              status: "duplicate", reason: prior.reason,
              originalStatus: prior.status });
          }
          continue;
        }
        const row = {
          id: randomUUID(), tenantId: a.tenantId, learnerId: a.userId,
          deviceId: session.deviceId, ...ev, payloadHash,
          status: "pending", reason: null,
          recordedAt: new Date(this.now()).toISOString(),
        };
        this.state.queue.push(row);
        if (ev.clientSeq <= session.lastSeq) {
          row.status = "conflict"; row.reason = "out_of_order";
        } else {
          session.lastSeq = ev.clientSeq;
          await this.applyRow(a, session, row);
        }
        results.push({ clientEventId: ev.clientEventId,
          status: row.status, reason: row.reason });
      }
      session.lastSeenAt = new Date(this.now()).toISOString();
      const counts = { applied: 0, duplicate: 0, conflict: 0,
        rejected: 0, pending: 0 };
      for (const r of results) counts[r.status] += 1;
      this.audit(a, a.userId, "mobile.sync", { deviceId: session.deviceId,
        ...counts });
      return {
        deviceId: session.deviceId, results, counts,
        queue: this.queueCounts(a, a.userId),
        recorderBound: Boolean(this.progressRecorder?.record),
      };
    });
  }

  // Single online progress report = a batch of one through the same
  // recorded queue, so online and offline obey identical rules.
  async submitProgress(actor, input = {}) {
    const { deviceId, deviceToken, ...event } = input;
    const out = await this.sync(actor,
      { deviceId, deviceToken, events: [event] });
    const result = out.results[out.results.length - 1];
    const a = this.actor(actor);
    const mirror = typeof event.lessonId === "string"
      ? this.progressOf(a, a.userId, event.lessonId) : null;
    return {
      ...result, queue: out.queue, recorderBound: out.recorderBound,
      recordedProgress: mirror
        ? { lessonId: mirror.lessonId,
            positionSeconds: mirror.positionSeconds,
            completed: mirror.completed }
        : null,
    };
  }

  async getSyncStatus(actor, input = {}) {
    const a = this.actor(actor);
    this.requireLearner(a);
    const session = this.requireBinding(a, input.deviceId, input.deviceToken);
    const rows = this.state.queue
      .filter((r) => r.tenantId === a.tenantId &&
        r.learnerId === a.userId && r.deviceId === session.deviceId)
      .slice(-50)
      .map((r) => ({ clientEventId: r.clientEventId,
        lessonId: r.lessonId, clientSeq: r.clientSeq,
        status: r.status, reason: r.reason }));
    return {
      deviceId: session.deviceId,
      queue: this.queueCounts(a, a.userId),
      recorderBound: Boolean(this.progressRecorder?.record),
      recent: rows,
    };
  }

  // ---- push -------------------------------------------------------------------
  async subscribePush(actor, input = {}) {
    const a = this.actor(actor);
    this.requireOwnRole(a);
    const session = this.requireBinding(a, input.deviceId, input.deviceToken);
    const pushToken = reqString(input.pushToken, 4096);
    return this.mutate(a, async () => {
      if (!this.pushPort?.register) fail("PUSH_UNAVAILABLE");
      let result;
      try {
        result = await this.pushPort.register({
          tenantId: a.tenantId, userId: a.userId,
          deviceId: session.deviceId, pushToken,
        });
      } catch { fail("PUSH_UNAVAILABLE"); }
      if (!result || typeof result.subscriptionId !== "string" ||
          !ID_RE.test(result.subscriptionId))
        fail("PUSH_UNAVAILABLE");
      // Only the subscription id is kept here; the push token itself
      // is never stored, echoed, or audited.
      this.state.pushSubs = this.state.pushSubs.filter((p) =>
        !(p.tenantId === a.tenantId && p.userId === a.userId &&
          p.deviceId === session.deviceId));
      this.state.pushSubs.push({
        tenantId: a.tenantId, userId: a.userId,
        deviceId: session.deviceId, subscriptionId: result.subscriptionId,
        at: new Date(this.now()).toISOString(),
      });
      this.audit(a, a.userId, "mobile.push_subscribed",
        { deviceId: session.deviceId });
      return { deviceId: session.deviceId, subscribed: true };
    });
  }

  counts(actor) {
    const a = this.actor(actor);
    const mine = (r) => r.tenantId === a.tenantId;
    return {
      sessions: this.state.sessions.filter(mine).length,
      preferences: this.state.preferences.filter(mine).length,
      variants: this.state.variants.filter(mine).length,
      queue: this.state.queue.filter(mine).length,
      progress: this.state.progress.filter(mine).length,
      pushSubs: this.state.pushSubs.filter(mine).length,
      audit: this.state.audit.filter(mine).length,
    };
  }
}

// Named aliases matching the step spec's domain language.
export { MobileLearningService as ResponsiveShell };
export { MobileLearningService as MobileLessonPlayer };
