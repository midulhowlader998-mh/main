// Learning streak service (steps 326-330): StreakCalculator +
// EncouragementService. The streak derives ONLY from recorded,
// verifier-confirmed meaningful activity events — never from opening
// a screen, never caller-supplied counts/dates, never backdated.
// The local day comes from the server clock in the learner's explicit
// timezone (profile port, else the documented Asia/Dhaka default,
// always echoed in the view). Freeze/repair exists only as the
// schedule rule in the design doc, with audit; there is no manual
// freeze or repair path.
//
// Ports (injected by the Coordinator when wiring; unbound = honest
// blocked, never a guessed success):
//   activityVerifier.verify({ tenantId, learnerId, type, sourceRef })
//     -> bool  (the source system really recorded this event)
//   guardianLinks.isVerifiedGuardian(tenantId, guardianId, learnerId)
//     -> bool
//   teacherScope.listLearners(tenantId, teacherId, courseId) -> [learnerId]
//     (class aggregate only; unbound = honest blocked)
//   learnerProfiles.getTimezone(tenantId, learnerId) -> string|null
//     (optional; null/unbound = Asia/Dhaka default, echoed as such;
//      a bound port that fails blocks instead of guessing the day)
//   auditSink(row)             (optional hook; failure rolls back)
//
// Actor, tenant and role come from the host session argument only;
// payload tenant/role/streak/date claims are never trusted.
// Child-data minimisation: views carry ids, dates, counts, states
// and messages only — no names, contacts, age, device or source refs.
import { randomUUID, createHash } from "node:crypto";
import { fail } from "./errors.js";

export const MEANINGFUL_TYPES = Object.freeze([
  "lesson_completed", "exercise_submitted", "practice_completed",
  "assessment_submitted", "review_completed",
]);
export const NON_MEANINGFUL_TYPES = Object.freeze(["app_opened", "page_viewed"]);
export const DEFAULT_TIMEZONE = "Asia/Dhaka";
export const FREEZE_EARN_EVERY_DAYS = 7;
export const FREEZE_MAX_BANK = 2;
export const HISTORY_MAX_DAYS = 180;
export const PAUSE_MAX_DAYS = 14;
export const WEEKLY_GOAL_DEFAULT = 5;

const LEARNER_ROLES = new Set(["learner", "student"]);
const GUARDIAN_ROLES = new Set(["guardian", "parent"]);
const TEACHER_ROLES = new Set(["teacher"]);
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const RATE_LIMIT = 240;
const RATE_WINDOW_MS = 60_000;
const FUTURE_SKEW_MS = 5 * 60_000;
const PAST_SKEW_MS = 48 * 60 * 60_000;
const DAY_MS = 86_400_000;

const fingerprint = (obj) => createHash("sha256").update(JSON.stringify(obj)).digest("hex");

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

// ---- local-date helpers (date strings only; no client clock) --------------
export function isValidTimezone(tz) {
  if (typeof tz !== "string" || !tz || tz.length > 64) return false;
  try {
    new Intl.DateTimeFormat("en-CA", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}
export function localDateOf(nowMs, timezone) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(new Date(nowMs));
  const p = Object.fromEntries(parts.map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}`;
}
const dayNumber = (dateStr) => {
  const [y, m, d] = dateStr.split("-").map(Number);
  return Date.UTC(y, m - 1, d) / DAY_MS;
};
const dateOfDayNumber = (n) => new Date(n * DAY_MS).toISOString().slice(0, 10);

function missedSince(lastActive, today, pauses) {
  let missed = 0;
  for (let n = dayNumber(lastActive) + 1; n < dayNumber(today); n += 1)
    if (!pauses.has(dateOfDayNumber(n))) missed += 1;
  return missed;
}
export function weekStartOf(dateStr) {
  const n = dayNumber(dateStr);
  const dow = new Date(n * DAY_MS).getUTCDay(); // 0 Sun .. 6 Sat
  return dateOfDayNumber(n - ((dow + 6) % 7)); // Monday
}
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
export function isValidDateStr(v) {
  return typeof v === "string" && DATE_RE.test(v) &&
    dateOfDayNumber(dayNumber(v)) === v;
}

// ---- calculator (single source of truth) -----------------------------------
// Chronological simulation over recorded active local dates. A freeze
// credit is earned when a run crosses each multiple of 7 covered
// days (bank capped at 2) and is spent only to bridge exactly one
// missed day before the next active day; the bridged day is frozen,
// never active. Two or more missed days break the run honestly.
export function calculateStreak(activeDates, today, pauseDates = []) {
  const dates = [...new Set(activeDates)].sort();
  const pauses = new Set(pauseDates);
  const freezeDays = [];
  let credits = 0;
  let run = 0;
  let best = 0;
  let prev = null;
  for (const date of dates) {
    const before = run;
    if (prev === null) {
      run = 1;
    } else {
      const gap = dayNumber(date) - dayNumber(prev);
      // Pause days bridge without counting and without spending a
      // freeze; exactly one non-pause missed day may be frozen.
      const missed = [];
      for (let n = dayNumber(prev) + 1; n < dayNumber(date); n += 1) {
        const d = dateOfDayNumber(n);
        if (!pauses.has(d)) missed.push(d);
      }
      if (gap === 1 || missed.length === 0) {
        run += 1;
      } else if (missed.length === 1 && credits > 0) {
        credits -= 1;
        freezeDays.push(missed[0]);
        run += 2;
      } else {
        run = 1;
      }
    }
    const earned = Math.floor(run / FREEZE_EARN_EVERY_DAYS) -
      Math.floor((prev !== null && run > before ? before : 0) / FREEZE_EARN_EVERY_DAYS);
    if (earned > 0) credits = Math.min(FREEZE_MAX_BANK, credits + earned);
    best = Math.max(best, run);
    prev = date;
  }

  const lastActiveDate = dates.length ? dates[dates.length - 1] : null;
  let state = "empty";
  let current = 0;
  if (lastActiveDate !== null) {
    const sinceLast = dayNumber(today) - dayNumber(lastActiveDate);
    if (sinceLast <= 0) {
      state = "active_today";
      current = run;
    } else if (pauses.has(today) && missedSince(lastActiveDate, today, pauses) === 0) {
      state = "pause_today";
      current = run;
    } else if (sinceLast === 1 || missedSince(lastActiveDate, today, pauses) === 0) {
      state = "pending_today";
      current = run;
    } else if (missedSince(lastActiveDate, today, pauses) === 1 && credits > 0) {
      // Yesterday was missed; acting today spends one freeze to
      // bridge it. Until then the run is rescuable, not yet extended.
      state = "freeze_pending";
      current = run;
    } else {
      state = "broken";
      current = 0;
    }
  }
  return {
    state,
    currentStreak: current,
    bestStreak: best,
    totalActiveDays: dates.length,
    totalFrozenDays: freezeDays.length,
    freezeDays,
    freezeCredits: credits,
    lastActiveDate,
    activeToday: state === "active_today",
    pauseToday: state === "pause_today",
    pendingToday: state === "pending_today" || state === "freeze_pending",
  };
}

// ---- encouragement (habit, not pressure) ------------------------------------
// No threats, no loss framing, no comparison with anyone else, no
// shame after a break. Keys are stable; text ships bn+en together.
const ENCOURAGEMENT = {
  start: {
    bn: "আজ ছোট্ট একটা চর্চা দিয়েই শুরু হোক।",
    en: "Let today start with one small practice.",
  },
  active_today: {
    bn: "আজকের চর্চা হয়ে গেছে — এই ছন্দটাই আসল।",
    en: "Today's practice is done — this rhythm is what counts.",
  },
  pending_today: {
    bn: "আজ একটু চর্চা করলেই ছন্দটা চলতে থাকবে।",
    en: "A little practice today keeps the rhythm going.",
  },
  freeze_pending: {
    bn: "গতকাল বাদ গেছে, তাতে কিছু নয় — আজ চর্চা করলে ধারা সেতু হয়ে চলবে।",
    en: "Yesterday was missed, and that is fine — practice today and the streak bridges on.",
  },
  broken: {
    bn: "বিরতির পর ফেরাটাই বড় কথা — আজ থেকে নতুন ছন্দ শুরু হোক।",
    en: "Coming back after a break is what matters — let a new rhythm start today.",
  },
  pause_today: {
    bn: "আজ বিশ্রামের দিন — ছন্দটা ঠিকই থাকবে, নিজের গতিতে ফিরুন।",
    en: "Today is a rest day — the rhythm will hold; return at your own pace.",
  },
  weekly_goal_met: {
    bn: "এই সপ্তাহের লক্ষ্য পূরণ হয়েছে — নিজের ছন্দে এগিয়ে যান।",
    en: "This week's goal is met — keep going at your own pace.",
  },
  milestone: {
    bn: "দারুণ ধারাবাহিকতা! এই ছন্দ ধরে রাখুন, নিজের গতিতেই।",
    en: "Wonderful consistency! Keep this rhythm, at your own pace.",
  },
};
export function encouragementFor(calc, weekly = null) {
  const milestone = calc.activeToday && calc.currentStreak > 0 &&
    calc.currentStreak % FREEZE_EARN_EVERY_DAYS === 0;
  const key = milestone ? "milestone"
    : calc.state === "pause_today" ? "pause_today"
    : weekly?.goalMet && calc.activeToday ? "weekly_goal_met"
    : calc.state === "empty" ? "start" : calc.state;
  return { key, message: { ...ENCOURAGEMENT[key] } };
}

export class StreakService {
  constructor({
    activityVerifier = null, guardianLinks = null,
    learnerProfiles = null, teacherScope = null, auditSink = null,
    now = () => Date.now(),
  } = {}) {
    this.activityVerifier = activityVerifier;
    this.guardianLinks = guardianLinks;
    this.learnerProfiles = learnerProfiles;
    this.teacherScope = teacherScope;
    this.auditSink = auditSink;
    this.now = now;
    this.state = {
      events: [], days: [], snapshots: [], freezes: [],
      settings: [], pauses: [], audit: [], idempotency: [],
    };
    this.rate = new Map();
  }

  // ---- actor / guards ---------------------------------------------------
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
  // port, audit sink) restores the whole prior state — no partial writes.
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

  // ---- timezone -----------------------------------------------------------
  async timezoneFor(a, learnerId) {
    if (!this.learnerProfiles?.getTimezone)
      return { timezone: DEFAULT_TIMEZONE, timezoneSource: "default" };
    let tz;
    try { tz = await this.learnerProfiles.getTimezone(a.tenantId, learnerId); }
    catch { fail("TIMEZONE_UNAVAILABLE"); }
    if (tz === null || tz === undefined || tz === "")
      return { timezone: DEFAULT_TIMEZONE, timezoneSource: "default" };
    if (!isValidTimezone(tz))
      return { timezone: DEFAULT_TIMEZONE, timezoneSource: "default" };
    return { timezone: tz, timezoneSource: "profile" };
  }

  // Who may read whose streak. Learner: own only. Guardian: only a
  // verified link (unbound port = honest blocked). Teacher, admin
  // and ops: nobody's streak under this contract.
  async authorizeRead(a, learnerId) {
    if (a.isOps) fail("FORBIDDEN");
    if (LEARNER_ROLES.has(a.role)) {
      if (learnerId !== a.userId) fail("FORBIDDEN");
      return;
    }
    if (GUARDIAN_ROLES.has(a.role)) {
      if (!this.guardianLinks?.isVerifiedGuardian) fail("GUARDIAN_LINK_UNAVAILABLE");
      let ok;
      try { ok = await this.guardianLinks.isVerifiedGuardian(a.tenantId, a.userId, learnerId); }
      catch { fail("GUARDIAN_LINK_UNAVAILABLE"); }
      if (ok !== true) fail("FORBIDDEN");
      return;
    }
    fail("FORBIDDEN");
  }
  targetLearner(a, query = {}) {
    if (a.isOps || (!LEARNER_ROLES.has(a.role) && !GUARDIAN_ROLES.has(a.role)))
      fail("FORBIDDEN");
    const named = optId(query.learnerId);
    if (named !== null) return named;
    if (LEARNER_ROLES.has(a.role)) return a.userId;
    fail("VALIDATION"); // a guardian must name the learner
  }

  // ---- view -----------------------------------------------------------------
  activeDates(a, learnerId) {
    return this.state.days
      .filter((d) => d.tenantId === a.tenantId && d.learnerId === learnerId)
      .map((d) => d.localDate);
  }
  pauseDates(a, learnerId) {
    const out = [];
    for (const pz of this.state.pauses)
      if (pz.tenantId === a.tenantId && pz.learnerId === learnerId)
        for (let n = dayNumber(pz.startDate); n <= dayNumber(pz.endDate); n += 1)
          out.push(dateOfDayNumber(n));
    return out;
  }
  settingsFor(a, learnerId) {
    return this.state.settings.find(
      (r) => r.tenantId === a.tenantId && r.learnerId === learnerId) ??
      { weeklyGoalDays: WEEKLY_GOAL_DEFAULT };
  }
  async view(a, learnerId) {
    const { timezone, timezoneSource } = await this.timezoneFor(a, learnerId);
    const today = localDateOf(this.now(), timezone);
    const active = this.activeDates(a, learnerId);
    const calc = calculateStreak(active, today, this.pauseDates(a, learnerId));
    const weekStart = weekStartOf(today);
    const activeDaysThisWeek = active.filter(
      (d) => d >= weekStart && d <= today).length;
    const weeklyGoalDays = this.settingsFor(a, learnerId).weeklyGoalDays;
    const weekly = {
      weekStart, weeklyGoalDays, activeDaysThisWeek,
      goalMet: activeDaysThisWeek >= weeklyGoalDays,
    };
    return {
      learnerId,
      timezone,
      timezoneSource,
      today,
      state: calc.state,
      currentStreak: calc.currentStreak,
      bestStreak: calc.bestStreak,
      totalActiveDays: calc.totalActiveDays,
      totalFrozenDays: calc.totalFrozenDays,
      freezeCredits: calc.freezeCredits,
      activeToday: calc.activeToday,
      pauseToday: calc.pauseToday,
      pendingToday: calc.pendingToday,
      ...weekly,
      lastActiveDate: calc.lastActiveDate,
      empty: calc.totalActiveDays === 0,
      encouragement: encouragementFor(calc, weekly),
    };
  }

  // ---- write path -------------------------------------------------------------
  // The learner reports one meaningful activity; it counts only when
  // the verifier confirms the source system recorded it. The day is
  // the server's local day for the learner — client time, dates and
  // streak claims never move it, so backdating has no path in.
  async ping(actor, input = {}) {
    const a = this.actor(actor);
    return this.mutate(a, async () => {
      if (a.isOps || !LEARNER_ROLES.has(a.role)) fail("FORBIDDEN");
      const learnerId = a.userId;
      if (input.learnerId !== undefined && input.learnerId !== null &&
          input.learnerId !== a.userId)
        fail("FORBIDDEN"); // nobody records activity for someone else
      const type = typeof input.type === "string" ? input.type : fail("VALIDATION");
      if (input.clientTime !== undefined && input.clientTime !== null) {
        const t = Date.parse(input.clientTime);
        if (!Number.isFinite(t) || t > this.now() + FUTURE_SKEW_MS ||
            t < this.now() - PAST_SKEW_MS)
          fail("VALIDATION"); // device clock far off; never used for the day
      }
      if (NON_MEANINGFUL_TYPES.includes(type)) {
        // Opening a screen is honest non-activity: recorded nowhere,
        // counted nowhere, and the reply says so plainly.
        const v = await this.view(a, learnerId);
        return { counted: false, duplicate: false, reason: "not_meaningful", ...v };
      }
      if (!MEANINGFUL_TYPES.includes(type)) fail("VALIDATION");
      const sourceRef = reqString(input.sourceRef, 500);
      const sourceHash = fingerprint({ sourceRef });

      const payload = { type, learnerId, sourceHash };
      let idemKey = null;
      if (input.idempotencyKey !== undefined && input.idempotencyKey !== null) {
        idemKey = reqString(input.idempotencyKey, 200);
        const prior = this.state.idempotency.find(
          (r) => r.tenantId === a.tenantId && r.actorId === a.userId &&
            r.operation === "streak.ping" && r.key === idemKey);
        if (prior) {
          if (prior.fingerprint !== fingerprint(payload)) fail("IDEMPOTENCY_CONFLICT");
          return { ...structuredClone(prior.result), duplicate: true };
        }
      }
      const priorEvent = this.state.events.find(
        (e) => e.tenantId === a.tenantId && e.learnerId === learnerId &&
          e.sourceHash === sourceHash);
      if (priorEvent) {
        if (priorEvent.type !== type) fail("IDEMPOTENCY_CONFLICT");
        const v = await this.view(a, learnerId);
        return { counted: true, duplicate: true, ...v };
      }

      if (!this.activityVerifier?.verify) fail("ACTIVITY_VERIFIER_UNAVAILABLE");
      let verified;
      try {
        verified = await this.activityVerifier.verify({
          tenantId: a.tenantId, learnerId, type, sourceRef,
        });
      } catch { fail("EVENT_NOT_VERIFIED"); }
      if (verified !== true) fail("EVENT_NOT_VERIFIED");

      const { timezone } = await this.timezoneFor(a, learnerId);
      const localDate = localDateOf(this.now(), timezone);
      this.state.events.push({
        id: randomUUID(), tenantId: a.tenantId, learnerId, type,
        // The source reference itself is never stored or echoed.
        sourceHash, localDate, timezone,
        at: new Date(this.now()).toISOString(),
      });
      let day = this.state.days.find(
        (d) => d.tenantId === a.tenantId && d.learnerId === learnerId &&
          d.localDate === localDate);
      if (!day) {
        // A recorded day keeps its local date and timezone forever;
        // a later timezone change never rewrites it.
        day = {
          tenantId: a.tenantId, learnerId, localDate, timezone,
          eventCount: 0,
        };
        this.state.days.push(day);
      }
      day.eventCount += 1;
      this.audit(a, learnerId, `streak.${type}`, { localDate });

      const v = await this.view(a, learnerId);
      // Materialise derived freeze bridges once, each with audit.
      const calc = calculateStreak(this.activeDates(a, learnerId), v.today, this.pauseDates(a, learnerId));
      for (const freezeDate of calc.freezeDays) {
        const exists = this.state.freezes.some(
          (f) => f.tenantId === a.tenantId && f.learnerId === learnerId &&
            f.localDate === freezeDate);
        if (!exists) {
          this.state.freezes.push({
            id: randomUUID(), tenantId: a.tenantId, learnerId,
            localDate: freezeDate, reason: "earned_weekly_bridge",
            at: new Date(this.now()).toISOString(),
          });
          this.audit(a, learnerId, "streak.freeze_applied", { localDate: freezeDate });
        }
      }
      const snap = {
        id: randomUUID(), tenantId: a.tenantId, learnerId,
        localDate, timezone: v.timezone,
        currentStreak: v.currentStreak, bestStreak: v.bestStreak,
        totalActiveDays: v.totalActiveDays,
        totalFrozenDays: v.totalFrozenDays,
        freezeCredits: v.freezeCredits,
        at: new Date(this.now()).toISOString(),
      };
      this.state.snapshots.push(snap);
      const result = { counted: true, duplicate: false, snapshotId: snap.id, ...v };
      if (idemKey) {
        this.state.idempotency.push({
          tenantId: a.tenantId, actorId: a.userId, operation: "streak.ping",
          key: idemKey, fingerprint: fingerprint(payload),
          result: structuredClone(result),
        });
      }
      return result;
    });
  }

  // ---- read paths ---------------------------------------------------------------
  async getMyStreak(actor, query = {}) {
    const a = this.actor(actor);
    const learnerId = this.targetLearner(a, query);
    await this.authorizeRead(a, learnerId);
    return this.view(a, learnerId);
  }

  async getHistory(actor, query = {}) {
    const a = this.actor(actor);
    const learnerId = this.targetLearner(a, query);
    await this.authorizeRead(a, learnerId);
    let days = 84;
    if (query.days !== undefined && query.days !== null && query.days !== "") {
      days = Number(query.days);
      if (!Number.isSafeInteger(days) || days < 1 || days > HISTORY_MAX_DAYS)
        fail("VALIDATION");
    }
    const v = await this.view(a, learnerId);
    const calc = calculateStreak(this.activeDates(a, learnerId), v.today, this.pauseDates(a, learnerId));
    const active = new Set(this.activeDates(a, learnerId));
    const frozen = new Set(calc.freezeDays);
    const pauseSet = new Set(this.pauseDates(a, learnerId));
    const firstActive = [...active].sort()[0] ?? null;
    const entries = [];
    for (let i = days - 1; i >= 0; i -= 1) {
      const date = dateOfDayNumber(dayNumber(v.today) - i);
      const state = active.has(date) ? "active"
        : frozen.has(date) ? "frozen"
        : pauseSet.has(date) ? "pause"
        : date === v.today ? "pending"
        : firstActive === null || date < firstActive ? "none" : "missed";
      entries.push({ date, state });
    }
    return {
      ...v,
      days,
      entries,
      windowActiveDays: entries.filter((e) => e.state === "active").length,
      windowFrozenDays: entries.filter((e) => e.state === "frozen").length,
      windowPauseDays: entries.filter((e) => e.state === "pause").length,
    };
  }

  async updateSettings(actor, input = {}) {
    const a = this.actor(actor);
    return this.mutate(a, async () => {
      if (a.isOps || !LEARNER_ROLES.has(a.role)) fail("FORBIDDEN");
      if (input.learnerId !== undefined && input.learnerId !== null &&
          input.learnerId !== a.userId) fail("FORBIDDEN");
      const goal = input.weeklyGoalDays;
      if (!Number.isSafeInteger(goal) || goal < 1 || goal > 7) fail("VALIDATION");
      let row = this.state.settings.find(
        (r) => r.tenantId === a.tenantId && r.learnerId === a.userId);
      if (!row) {
        row = { tenantId: a.tenantId, learnerId: a.userId, weeklyGoalDays: goal };
        this.state.settings.push(row);
      } else row.weeklyGoalDays = goal;
      this.audit(a, a.userId, "streak.settings_updated", { weeklyGoalDays: goal });
      return this.view(a, a.userId);
    });
  }

  async createPause(actor, input = {}) {
    const a = this.actor(actor);
    return this.mutate(a, async () => {
      if (a.isOps || !LEARNER_ROLES.has(a.role)) fail("FORBIDDEN");
      if (input.learnerId !== undefined && input.learnerId !== null &&
          input.learnerId !== a.userId) fail("FORBIDDEN");
      if (!isValidDateStr(input.startDate) || !isValidDateStr(input.endDate))
        fail("VALIDATION");
      const { timezone } = await this.timezoneFor(a, a.userId);
      const today = localDateOf(this.now(), timezone);
      const length = dayNumber(input.endDate) - dayNumber(input.startDate) + 1;
      if (length < 1) fail("VALIDATION");
      if (length > PAUSE_MAX_DAYS) fail("PAUSE_TOO_LONG");
      const activeToday = this.activeDates(a, a.userId).includes(today);
      if (input.startDate < today || (input.startDate === today && activeToday))
        fail("PAUSE_IN_PAST");
      const overlap = this.state.pauses.some((pz) =>
        pz.tenantId === a.tenantId && pz.learnerId === a.userId &&
        pz.startDate <= input.endDate && input.startDate <= pz.endDate);
      if (overlap) fail("PAUSE_OVERLAP");
      const row = {
        id: randomUUID(), tenantId: a.tenantId, learnerId: a.userId,
        startDate: input.startDate, endDate: input.endDate,
        at: new Date(this.now()).toISOString(),
      };
      this.state.pauses.push(row);
      this.audit(a, a.userId, "streak.pause_created",
        { startDate: row.startDate, endDate: row.endDate });
      return { pause: { id: row.id, startDate: row.startDate, endDate: row.endDate },
        ...(await this.view(a, a.userId)) };
    });
  }

  async cancelPause(actor, pauseId) {
    const a = this.actor(actor);
    return this.mutate(a, async () => {
      if (a.isOps || !LEARNER_ROLES.has(a.role)) fail("FORBIDDEN");
      const id = reqId(pauseId);
      const idx = this.state.pauses.findIndex((pz) =>
        pz.id === id && pz.tenantId === a.tenantId && pz.learnerId === a.userId);
      if (idx < 0) fail("NOT_FOUND");
      const { timezone } = await this.timezoneFor(a, a.userId);
      const today = localDateOf(this.now(), timezone);
      if (this.state.pauses[idx].endDate < today) fail("VALIDATION");
      this.state.pauses.splice(idx, 1);
      this.audit(a, a.userId, "streak.pause_cancelled", {});
      return this.view(a, a.userId);
    });
  }

  // Teacher class aggregate: counts only — no ids, names, individual
  // streaks or ranking ever leave this method.
  async getClassSummary(actor, courseId) {
    const a = this.actor(actor);
    if (a.isOps || !TEACHER_ROLES.has(a.role)) fail("FORBIDDEN");
    const course = reqId(courseId);
    if (!this.teacherScope?.listLearners) fail("TEACHER_SCOPE_UNAVAILABLE");
    let learnerIds;
    try { learnerIds = await this.teacherScope.listLearners(a.tenantId, a.userId, course); }
    catch { fail("TEACHER_SCOPE_UNAVAILABLE"); }
    if (!Array.isArray(learnerIds)) fail("TEACHER_SCOPE_UNAVAILABLE");
    let activeToday = 0, activeThisWeek = 0;
    for (const learnerId of learnerIds) {
      const v = await this.view(a, learnerId);
      if (v.activeToday) activeToday += 1;
      if (v.activeDaysThisWeek > 0) activeThisWeek += 1;
    }
    return {
      courseId: course, learnerCount: learnerIds.length,
      activeTodayCount: activeToday, activeThisWeekCount: activeThisWeek,
    };
  }

  counts(actor) {
    const a = this.actor(actor);
    const mine = (r) => r.tenantId === a.tenantId;
    return {
      events: this.state.events.filter(mine).length,
      days: this.state.days.filter(mine).length,
      snapshots: this.state.snapshots.filter(mine).length,
      freezes: this.state.freezes.filter(mine).length,
      pauses: this.state.pauses.filter(mine).length,
      audit: this.state.audit.filter(mine).length,
    };
  }
}

// Named aliases matching the step spec's domain language.
export { StreakService as StreakCalculator };
export { StreakService as EncouragementService };
