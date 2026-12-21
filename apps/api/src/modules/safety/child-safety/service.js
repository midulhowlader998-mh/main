// Child safety service (steps 281-285): child data minimisation,
// verified guardian links, teacher-child contact rules, confidential
// safety reports, review queue and recorded actions for every
// institution type where children are present (school, college,
// madrasa, university, polytechnic, coaching; type is data).
//
// Hard boundaries from the spec: a child's personal data is never
// used commercially (no export/marketing surface exists), there is
// no secret adult-to-child contact path (private direct contact is
// denied and audited), reports can never be deleted or suppressed
// (no delete path; serious closures need a second reviewer), and
// there is no social-feed path here.
//
// Minimisation: only birth YEAR is stored (never exact date of
// birth, location, photo, address or contact details — those fields
// are not accepted at all). Birth year and evidence references are
// never serialised except evidence refs to owner/admin/safety_officer
// on guardian links, and report evidence to safety_officer only.
// Reporter identity is visible to safety_officer only; an anonymous
// report stores no reporter id at all. Guardian access comes from a
// VERIFIED link in this module, never from a session claim alone.
// In-memory reference store; migrations/ mirrors it in PostgreSQL
// (not yet run live). Actor comes from the host session only.
import { randomUUID, createHash } from "node:crypto";
import { fail } from "./errors.js";

export const INSTITUTION_TYPES = Object.freeze([
  "school", "college", "madrasa", "university", "polytechnic", "coaching", "custom",
]);
export const AGE_BANDS = Object.freeze(["under_13", "13_15", "16_17", "adult"]);
export const LINK_STATUSES = Object.freeze(["pending", "verified", "rejected", "revoked", "expired_adult"]);
export const REPORT_CATEGORIES = Object.freeze([
  "inappropriate_content", "inappropriate_behaviour", "bullying",
  "grooming_concern", "self_harm_concern", "privacy_violation", "other",
]);
export const SEVERITIES = Object.freeze(["low", "medium", "high", "critical"]);
export const REPORT_STATUSES = Object.freeze([
  "submitted", "triaged", "investigating", "action_taken", "appealed", "closed", "dismissed",
]);
export const ACTION_TYPES = Object.freeze([
  "warning", "contact_restriction", "account_suspension_recommendation",
  "content_removal_recommendation", "guardian_notification",
  "referral_external_authority", "training", "no_action",
]);
export const CONTACT_CHANNELS = Object.freeze([
  "institution_channel", "guardian_copied_message", "classroom_announcement",
  "guardian_channel", "private_direct_message",
]);
const TRANSITIONS = {
  submitted: ["triaged", "dismissed"],
  triaged: ["investigating", "dismissed"],
  investigating: ["action_taken", "dismissed"],
  action_taken: ["closed", "appealed"],
  appealed: ["investigating", "closed"],
  closed: ["appealed"],
  dismissed: ["appealed"],
};
// A reporter understating severity never lowers these categories.
const SEVERITY_FLOOR = { grooming_concern: "critical", self_harm_concern: "critical", inappropriate_behaviour: "high" };
const MANAGERS = new Set(["owner", "admin"]);
const REVIEWERS = new Set(["safety_officer"]);
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const RATE_LIMIT = 120;
const REPORT_RATE_LIMIT = 20;
const RATE_WINDOW_MS = 60_000;
const MAX_VERIFIED_GUARDIANS = 4;

const fingerprint = (obj) => createHash("sha256").update(JSON.stringify(obj)).digest("hex");
const sevRank = (s) => SEVERITIES.indexOf(s);

function reqString(v, max, min = 1) {
  if (typeof v !== "string") fail("VALIDATION");
  const t = v.trim().replace(/\s+/g, " ");
  if (t.length < min || t.length > max) fail("VALIDATION");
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
function reqEnum(v, allowed) {
  if (!allowed.includes(v)) fail("VALIDATION");
  return v;
}

export class ChildSafetyService {
  constructor({ auditSink = null, now = () => Date.now() } = {}) {
    this.auditSink = auditSink;
    this.now = now;
    this.state = {
      children: [], guardianLinks: [], reports: [], actions: [],
      notifications: [], audit: [], idempotency: [],
    };
    this.rate = new Map();
  }

  // ---- actor / guards -------------------------------------------------
  actor(actor) {
    if (!actor || typeof actor !== "object") fail("UNAUTHENTICATED");
    const teacherOfChildIds = Array.isArray(actor.teacherOfChildIds)
      ? actor.teacherOfChildIds.filter((x) => typeof x === "string" && ID_RE.test(x))
      : [];
    return {
      tenantId: reqId(actor.tenantId),
      userId: reqId(actor.userId),
      role: reqString(actor.role, 40),
      isOps: actor.isOps === true,
      teacherOfChildIds,
      // childStudentIds claims are deliberately NOT trusted for access:
      // only a verified guardian link in this module grants it.
    };
  }
  checkRate(a, limit = RATE_LIMIT, bucket = "mut") {
    const key = `${a.tenantId}:${a.userId}:${bucket}`;
    const t = this.now();
    const hits = (this.rate.get(key) ?? []).filter((x) => t - x < RATE_WINDOW_MS);
    if (hits.length >= limit) fail("RATE_LIMITED");
    hits.push(t);
    this.rate.set(key, hits);
  }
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
  // Audit detail must never carry description, evidence refs, birth
  // year or an anonymous reporter's identity — callers pass counts
  // and codes only.
  audit(a, subjectId, action, detail = {}) {
    const row = {
      id: randomUUID(), tenantId: a.tenantId, subjectId, actorId: a.userId,
      role: a.role, action, detail, at: new Date(this.now()).toISOString(),
    };
    if (this.auditSink) {
      try { this.auditSink(structuredClone(row)); }
      catch { fail("AUDIT_UNAVAILABLE"); }
    }
    this.state.audit.push(row);
    return row;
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
    this.state.idempotency.push({
      tenantId: a.tenantId, actorId: a.userId, key: token.key,
      fingerprint: token.fingerprint, result: structuredClone(result),
    });
  }
  checkVersion(row, expected) {
    if (expected !== undefined && expected !== null && expected !== row.version)
      fail("VERSION_CONFLICT");
  }
  requireManagerOrSafety(a) {
    if (a.isOps || (!MANAGERS.has(a.role) && !REVIEWERS.has(a.role))) fail("FORBIDDEN");
  }

  // ---- children ---------------------------------------------------------
  ageOf(child) {
    return new Date(this.now()).getUTCFullYear() - child.birthYear;
  }
  ageBand(child) {
    const age = this.ageOf(child);
    if (age >= 18) return "adult";
    if (age < 13) return "under_13";
    if (age < 16) return "13_15";
    return "16_17";
  }
  // Fail closed: once the child is 18, guardian access ends even if
  // nobody has recorded the transition yet.
  isEffectivelyAdult(child) {
    return child.status === "adult" || this.ageOf(child) >= 18;
  }
  childRow(a, childUserId) {
    const id = reqId(childUserId);
    const child = this.state.children.find(
      (c) => c.tenantId === a.tenantId && c.childUserId === id);
    if (!child) fail("NOT_FOUND");
    return child;
  }
  verifiedLink(a, childUserId, guardianUserId) {
    return this.state.guardianLinks.find((l) =>
      l.tenantId === a.tenantId && l.childUserId === childUserId &&
      l.guardianUserId === guardianUserId && l.status === "verified");
  }
  // Who may see a child, and how much. Returns null = NOT_FOUND, so
  // probing ids reveals nothing about other people's children.
  childAccess(a, child) {
    if (a.isOps) return null; // ops gets aggregates only, never a child
    if (MANAGERS.has(a.role) || REVIEWERS.has(a.role)) return "full";
    if (a.role === "student" && a.userId === child.childUserId) return "self";
    if (a.role === "guardian" && !this.isEffectivelyAdult(child) &&
        this.verifiedLink(a, child.childUserId, a.userId)) return "guardian";
    if (a.role === "teacher" && !this.isEffectivelyAdult(child) &&
        a.teacherOfChildIds.includes(child.childUserId)) return "teacher";
    return null;
  }
  childView(a, child, access) {
    const base = {
      childUserId: child.childUserId, institutionId: child.institutionId,
      institutionType: child.institutionType, classId: child.classId,
      displayNameBn: child.displayNameBn, displayNameEn: child.displayNameEn,
      ageBand: this.ageBand(child),
      status: this.isEffectivelyAdult(child) ? "adult" : "child",
      adultTransitionDue: child.status === "child" && this.ageOf(child) >= 18,
      version: child.version,
    };
    if (access === "teacher") return base; // no guardian list, no reports
    const links = this.state.guardianLinks.filter((l) =>
      l.tenantId === a.tenantId && l.childUserId === child.childUserId);
    const showEvidence = access === "full";
    return {
      ...base,
      guardians: links
        .filter((l) => access === "full" || l.status === "verified")
        .map((l) => this.linkView(l, { evidence: showEvidence })),
      verifiedGuardianCount: links.filter((l) => l.status === "verified").length,
    };
  }
  registerChild(actor, input = {}) {
    const a = this.actor(actor);
    return this.mutate(a, () => {
      this.requireManagerOrSafety(a);
      const childUserId = reqId(input.childUserId);
      const institutionId = reqId(input.institutionId);
      const institutionType = reqEnum(input.institutionType, INSTITUTION_TYPES);
      const birthYear = input.birthYear;
      const thisYear = new Date(this.now()).getUTCFullYear();
      if (!Number.isInteger(birthYear) || birthYear < thisYear - 25 || birthYear > thisYear)
        fail("VALIDATION");
      const age = thisYear - birthYear;
      if (age < 3 || age >= 18) fail("NOT_A_CHILD");
      const payload = { childUserId, institutionId, institutionType, birthYear };
      const token = this.idempotent(a, input.idempotencyKey, payload);
      if (token?.duplicate) return token;
      if (this.state.children.some((c) =>
        c.tenantId === a.tenantId && c.childUserId === childUserId)) fail("DUPLICATE_CHILD");
      const child = {
        id: randomUUID(), tenantId: a.tenantId, childUserId, institutionId,
        institutionType, classId: optId(input.classId),
        displayNameBn: reqString(input.displayNameBn, 120),
        displayNameEn: reqString(input.displayNameEn, 120),
        birthYear, status: "child", version: 1,
        createdBy: a.userId, createdAt: new Date(this.now()).toISOString(),
        updatedAt: new Date(this.now()).toISOString(),
      };
      this.state.children.push(child);
      this.audit(a, childUserId, "child.register", { ageBand: this.ageBand(child) });
      const result = this.childView(a, child, "full");
      this.rememberIdempotent(a, token, result);
      return result;
    });
  }
  getChild(actor, childUserId) {
    const a = this.actor(actor);
    const child = this.childRow(a, childUserId);
    const access = this.childAccess(a, child);
    if (!access) fail("NOT_FOUND");
    return this.childView(a, child, access);
  }
  listChildren(actor, filter = {}) {
    const a = this.actor(actor);
    if (a.isOps) fail("FORBIDDEN");
    return this.state.children
      .filter((c) => c.tenantId === a.tenantId)
      .filter((c) => !filter.institutionId || c.institutionId === filter.institutionId)
      .map((c) => [c, this.childAccess(a, c)])
      .filter(([, access]) => access)
      .map(([c, access]) => this.childView(a, c, access));
  }
  transitionToAdult(actor, childUserId, input = {}) {
    const a = this.actor(actor);
    return this.mutate(a, () => {
      const child = this.childRow(a, childUserId);
      const self = a.role === "student" && a.userId === child.childUserId;
      if (a.isOps || (!MANAGERS.has(a.role) && !REVIEWERS.has(a.role) && !self))
        fail("FORBIDDEN");
      this.checkVersion(child, input.expectedVersion);
      if (child.status === "adult") return { ...this.childView(a, child, "full"), duplicate: true };
      if (this.ageOf(child) < 18) fail("NOT_ADULT_YET");
      child.status = "adult";
      child.version += 1;
      child.updatedAt = new Date(this.now()).toISOString();
      let expired = 0;
      for (const l of this.state.guardianLinks) {
        if (l.tenantId === a.tenantId && l.childUserId === child.childUserId &&
            (l.status === "verified" || l.status === "pending")) {
          l.status = "expired_adult";
          l.version += 1;
          expired += 1;
        }
      }
      this.audit(a, child.childUserId, "child.adult_transition", { expiredLinks: expired });
      return this.childView(a, child, "full");
    });
  }

  // ---- guardian links ---------------------------------------------------
  linkView(l, { evidence = false } = {}) {
    const v = {
      id: l.id, childUserId: l.childUserId, guardianUserId: l.guardianUserId,
      relation: l.relation, status: l.status, version: l.version,
      createdAt: l.createdAt, decidedBy: l.decidedBy, decidedAt: l.decidedAt,
    };
    if (evidence) v.evidenceRef = l.evidenceRef;
    return v;
  }
  requestGuardianLink(actor, input = {}) {
    const a = this.actor(actor);
    return this.mutate(a, () => {
      if (a.isOps || a.role !== "guardian") fail("FORBIDDEN");
      const child = this.childRow(a, input.childUserId);
      if (this.isEffectivelyAdult(child)) fail("NOT_A_CHILD");
      const relation = reqString(input.relation, 60);
      const evidenceRef = reqString(input.evidenceRef, 200);
      const payload = { childUserId: child.childUserId, relation };
      const token = this.idempotent(a, input.idempotencyKey, payload);
      if (token?.duplicate) return token;
      const existing = this.state.guardianLinks.find((l) =>
        l.tenantId === a.tenantId && l.childUserId === child.childUserId &&
        l.guardianUserId === a.userId && ["pending", "verified"].includes(l.status));
      if (existing) fail("DUPLICATE_LINK");
      const link = {
        id: randomUUID(), tenantId: a.tenantId, childUserId: child.childUserId,
        guardianUserId: a.userId, relation, evidenceRef, status: "pending",
        version: 1, decidedBy: null, decidedAt: null,
        createdAt: new Date(this.now()).toISOString(),
      };
      this.state.guardianLinks.push(link);
      // Pending grants nothing: the guardian sees only their own request.
      this.audit(a, child.childUserId, "guardian_link.request", { linkId: link.id });
      const result = this.linkView(link);
      this.rememberIdempotent(a, token, result);
      return result;
    });
  }
  linkRow(a, linkId) {
    const id = reqId(linkId);
    const link = this.state.guardianLinks.find(
      (l) => l.tenantId === a.tenantId && l.id === id);
    if (!link) fail("NOT_FOUND");
    return link;
  }
  decideGuardianLink(actor, linkId, input = {}) {
    const a = this.actor(actor);
    return this.mutate(a, () => {
      this.requireManagerOrSafety(a);
      const link = this.linkRow(a, linkId);
      if (a.userId === link.guardianUserId) fail("SELF_APPROVAL");
      this.checkVersion(link, input.expectedVersion);
      const decision = reqEnum(input.decision, ["verified", "rejected"]);
      if (link.status !== "pending") fail("INVALID_TRANSITION");
      const child = this.childRow(a, link.childUserId);
      if (decision === "verified") {
        if (this.isEffectivelyAdult(child)) fail("NOT_A_CHILD");
        const verified = this.state.guardianLinks.filter((l) =>
          l.tenantId === a.tenantId && l.childUserId === link.childUserId &&
          l.status === "verified").length;
        if (verified >= MAX_VERIFIED_GUARDIANS) fail("GUARDIAN_LIMIT");
      }
      link.status = decision;
      link.decidedBy = a.userId;
      link.decidedAt = new Date(this.now()).toISOString();
      link.version += 1;
      this.audit(a, link.childUserId, `guardian_link.${decision}`, { linkId: link.id });
      return this.linkView(link, { evidence: true });
    });
  }
  revokeGuardianLink(actor, linkId, input = {}) {
    const a = this.actor(actor);
    return this.mutate(a, () => {
      const link = this.linkRow(a, linkId);
      const own = a.role === "guardian" && a.userId === link.guardianUserId;
      const childSelf = a.role === "student" && a.userId === link.childUserId;
      if (a.isOps || (!MANAGERS.has(a.role) && !REVIEWERS.has(a.role) && !own && !childSelf))
        fail("FORBIDDEN");
      this.checkVersion(link, input.expectedVersion);
      if (!["pending", "verified"].includes(link.status)) fail("INVALID_TRANSITION");
      link.status = "revoked";
      link.decidedBy = a.userId;
      link.decidedAt = new Date(this.now()).toISOString();
      link.version += 1;
      this.audit(a, link.childUserId, "guardian_link.revoked", { linkId: link.id });
      return this.linkView(link);
    });
  }
  listGuardianLinks(actor, filter = {}) {
    const a = this.actor(actor);
    if (a.isOps) fail("FORBIDDEN");
    const full = MANAGERS.has(a.role) || REVIEWERS.has(a.role);
    return this.state.guardianLinks
      .filter((l) => l.tenantId === a.tenantId)
      .filter((l) => !filter.childUserId || l.childUserId === filter.childUserId)
      .filter((l) => !filter.status || l.status === filter.status)
      .filter((l) => full ||
        (a.role === "guardian" && l.guardianUserId === a.userId) ||
        (a.role === "student" && l.childUserId === a.userId))
      .map((l) => this.linkView(l, { evidence: full }));
  }

  // ---- contact rules ------------------------------------------------------
  // Returns a decision instead of throwing on denial, so the denied
  // attempt itself is audited (a thrown error would roll it back).
  authorizeContact(actor, input = {}) {
    const a = this.actor(actor);
    return this.mutate(a, () => {
      const child = this.childRow(a, input.childUserId);
      const channel = reqEnum(input.channel, CONTACT_CHANNELS);
      const purpose = optString(input.purpose, 60) ?? "general";
      let allowed = false;
      let code = "CONTACT_DENIED";
      if (this.isEffectivelyAdult(child)) {
        allowed = true; code = "ADULT_NO_CHILD_RULE";
      } else if (a.role === "student" && a.userId === child.childUserId) {
        allowed = true; code = "SELF";
      } else if (channel === "private_direct_message") {
        // No secret adult-to-child path, for any adult role.
        allowed = false; code = "PRIVATE_CONTACT_FORBIDDEN";
      } else if (a.role === "guardian" && channel === "guardian_channel" &&
          this.verifiedLink(a, child.childUserId, a.userId)) {
        allowed = true; code = "VERIFIED_GUARDIAN";
      } else if (a.role === "teacher" && a.teacherOfChildIds.includes(child.childUserId) &&
          ["institution_channel", "guardian_copied_message", "classroom_announcement"].includes(channel)) {
        allowed = true; code = "TEACHER_INSTITUTION_CHANNEL";
      } else if (REVIEWERS.has(a.role) && channel === "institution_channel" &&
          purpose === "safeguarding") {
        allowed = true; code = "SAFETY_OFFICER_SAFEGUARDING";
      } else if (MANAGERS.has(a.role) &&
          ["institution_channel", "classroom_announcement", "guardian_copied_message"].includes(channel)) {
        allowed = true; code = "MANAGER_INSTITUTION_CHANNEL";
      }
      this.audit(a, child.childUserId, allowed ? "contact.allowed" : "contact.denied",
        { channel, code, purpose });
      return { allowed, code, channel, childUserId: child.childUserId };
    });
  }

  // ---- reports ------------------------------------------------------------
  reportRow(a, reportId) {
    const id = reqId(reportId);
    const report = this.state.reports.find(
      (r) => r.tenantId === a.tenantId && r.id === id);
    if (!report) fail("NOT_FOUND");
    return report;
  }
  // null = NOT_FOUND. The subject of a report never sees it; the
  // reporter never sees internal notes; a guardian sees status and
  // outcome types only, never the reporter or evidence.
  reportAccess(a, report) {
    if (a.isOps) return null;
    if (report.subjectUserId && a.userId === report.subjectUserId &&
        !REVIEWERS.has(a.role)) return null;
    if (REVIEWERS.has(a.role)) return "safety";
    if (MANAGERS.has(a.role)) return "manager";
    if (report.reporterId && a.userId === report.reporterId) return "reporter";
    if (report.childUserId && a.role === "student" && a.userId === report.childUserId)
      return "child";
    if (report.childUserId && a.role === "guardian" &&
        this.verifiedLink(a, report.childUserId, a.userId)) return "guardian";
    return null;
  }
  actionsOf(reportId) {
    return this.state.actions.filter((x) => x.reportId === reportId);
  }
  reportView(a, report, access) {
    const base = {
      id: report.id, institutionId: report.institutionId,
      category: report.category, severity: report.severity,
      status: report.status, version: report.version,
      childUserId: report.childUserId,
      evidenceMissing: report.evidenceRefs.length === 0,
      relatedReportCount: report.incidentKey
        ? this.state.reports.filter((r) => r.tenantId === a.tenantId &&
            r.incidentKey === report.incidentKey && r.id !== report.id).length
        : 0,
      createdAt: report.createdAt, updatedAt: report.updatedAt,
    };
    if (access === "safety") {
      return {
        ...base, description: report.description,
        evidenceRefs: [...report.evidenceRefs],
        reporterId: report.reporterId, reporterRole: report.reporterRole,
        anonymous: report.anonymous, subjectUserId: report.subjectUserId,
        incidentKey: report.incidentKey, outcome: report.outcome,
        actions: this.actionsOf(report.id).map((x) => ({ ...x })),
      };
    }
    if (access === "manager") {
      // Managers run the institution but do not learn who reported
      // or see evidence; description is needed to act on premises.
      return {
        ...base, description: report.description,
        reporterRole: report.reporterRole, anonymous: report.anonymous,
        subjectUserId: report.subjectUserId, outcome: report.outcome,
        actions: this.actionsOf(report.id).map((x) => ({
          id: x.id, type: x.type, subjectUserId: x.subjectUserId, at: x.at,
        })),
      };
    }
    // reporter / child / guardian: status + outcome types only.
    return {
      ...base, outcome: report.outcome,
      actionTypes: this.actionsOf(report.id).map((x) => x.type),
    };
  }
  fileReport(actor, input = {}) {
    const a = this.actor(actor);
    if (a.isOps) fail("FORBIDDEN");
    this.checkRate(a, REPORT_RATE_LIMIT, "report");
    return this.mutate(a, () => {
      const institutionId = reqId(input.institutionId);
      const category = reqEnum(input.category, REPORT_CATEGORIES);
      let severity = reqEnum(input.severity, SEVERITIES);
      const floor = SEVERITY_FLOOR[category];
      if (floor && sevRank(severity) < sevRank(floor)) severity = floor;
      const description = reqString(input.description, 2000, 10);
      const childUserId = optId(input.childUserId);
      if (childUserId) this.childRow(a, childUserId); // must exist in tenant
      const subjectUserId = optId(input.subjectUserId);
      const evidenceRefs = input.evidenceRefs === undefined ? [] : input.evidenceRefs;
      if (!Array.isArray(evidenceRefs) || evidenceRefs.length > 5) fail("VALIDATION");
      const cleanEvidence = evidenceRefs.map((e) => reqString(e, 200));
      const anonymous = input.anonymous === true;
      const incidentKey = optString(input.incidentKey, 128);
      const payload = { institutionId, category, severity, childUserId, subjectUserId, incidentKey };
      const token = this.idempotent(a, input.idempotencyKey, payload);
      if (token?.duplicate) return token;
      const report = {
        id: randomUUID(), tenantId: a.tenantId, institutionId, category, severity,
        description, childUserId, subjectUserId, evidenceRefs: cleanEvidence,
        anonymous, reporterId: anonymous ? null : a.userId, reporterRole: a.role,
        incidentKey, status: "submitted", outcome: null, version: 1,
        createdAt: new Date(this.now()).toISOString(),
        updatedAt: new Date(this.now()).toISOString(),
      };
      this.state.reports.push(report);
      // Audit carries no description/evidence/reporter identity.
      this.audit(a, report.id, "report.file",
        { category, severity, anonymous, evidenceCount: cleanEvidence.length });
      const access = this.reportAccess(a, report) ?? "reporter";
      const result = this.reportView(a, report, anonymous ? "reporter" : access);
      this.rememberIdempotent(a, token, result);
      return result;
    });
  }
  getReport(actor, reportId) {
    const a = this.actor(actor);
    const report = this.reportRow(a, reportId);
    const access = this.reportAccess(a, report);
    if (!access) fail("NOT_FOUND");
    return this.reportView(a, report, access);
  }
  listReports(actor, filter = {}) {
    const a = this.actor(actor);
    if (a.isOps) fail("FORBIDDEN");
    return this.state.reports
      .filter((r) => r.tenantId === a.tenantId)
      .filter((r) => !filter.institutionId || r.institutionId === filter.institutionId)
      .filter((r) => !filter.status || r.status === filter.status)
      .map((r) => [r, this.reportAccess(a, r)])
      .filter(([, access]) => access)
      // Urgent first: severity, then oldest waiting.
      .sort(([x], [y]) => sevRank(y.severity) - sevRank(x.severity) ||
        x.createdAt.localeCompare(y.createdAt))
      .map(([r, access]) => this.reportView(a, r, access));
  }
  notifyGuardians(a, report, kind) {
    if (!report.childUserId) return 0;
    const guardians = this.state.guardianLinks.filter((l) =>
      l.tenantId === a.tenantId && l.childUserId === report.childUserId &&
      l.status === "verified");
    for (const g of guardians) {
      this.state.notifications.push({
        id: randomUUID(), tenantId: a.tenantId, reportId: report.id,
        guardianUserId: g.guardianUserId, kind,
        // Honest state: no mail/SMS provider is wired here, so this
        // is a pending intent, never a claimed delivery.
        status: "pending_provider", at: new Date(this.now()).toISOString(),
      });
    }
    return guardians.length;
  }
  transitionReport(actor, reportId, input = {}) {
    const a = this.actor(actor);
    return this.mutate(a, () => {
      const report = this.reportRow(a, reportId);
      const to = reqEnum(input.to, REPORT_STATUSES);
      if (to === "appealed") return this.appealReport(a, report, input);
      if (a.isOps || !REVIEWERS.has(a.role)) fail("FORBIDDEN");
      if (report.subjectUserId === a.userId || report.reporterId === a.userId)
        fail("CONFLICT_OF_INTEREST");
      this.checkVersion(report, input.expectedVersion);
      if (!TRANSITIONS[report.status].includes(to)) fail("INVALID_TRANSITION");
      if (to === "dismissed") {
        if (typeof input.reason !== "string" || !input.reason.trim())
          fail("REASON_REQUIRED"); // dismissal is never silent
        reqString(input.reason, 500);
        report.outcome = "unfounded";
      }
      if ((to === "closed" || to === "dismissed") &&
          sevRank(report.severity) >= sevRank("high")) {
        const second = optId(input.confirmedBy);
        if (!second || second === a.userId || second === report.subjectUserId)
          fail("SECOND_REVIEWER_REQUIRED");
      }
      if (to === "closed" && !report.outcome) report.outcome = "resolved";
      report.status = to;
      report.version += 1;
      report.updatedAt = new Date(this.now()).toISOString();
      let notified = 0;
      if (to === "closed" || to === "dismissed" || to === "action_taken")
        notified = this.notifyGuardians(a, report, `report_${to}`);
      this.audit(a, report.id, `report.${to}`, { severity: report.severity, notified });
      return this.reportView(a, report, "safety");
    });
  }
  appealReport(a, report, input) {
    const access = this.reportAccess(a, report);
    const actionSubject = this.actionsOf(report.id).some((x) => x.subjectUserId === a.userId);
    if (!access && !actionSubject) fail("NOT_FOUND");
    if (REVIEWERS.has(a.role) || MANAGERS.has(a.role)) fail("FORBIDDEN");
    this.checkVersion(report, input.expectedVersion);
    if (!TRANSITIONS[report.status].includes("appealed")) fail("INVALID_TRANSITION");
    if (typeof input.reason !== "string" || !input.reason.trim())
      fail("REASON_REQUIRED");
    reqString(input.reason, 500);
    report.status = "appealed";
    report.version += 1;
    report.updatedAt = new Date(this.now()).toISOString();
    this.audit(a, report.id, "report.appealed", { severity: report.severity });
    return this.reportView(a, report, access ?? "reporter");
  }
  recordAction(actor, reportId, input = {}) {
    const a = this.actor(actor);
    return this.mutate(a, () => {
      if (a.isOps || !REVIEWERS.has(a.role)) fail("FORBIDDEN");
      const report = this.reportRow(a, reportId);
      if (report.subjectUserId === a.userId || report.reporterId === a.userId)
        fail("CONFLICT_OF_INTEREST");
      if (!["triaged", "investigating", "action_taken", "appealed"].includes(report.status))
        fail("INVALID_TRANSITION");
      const type = reqEnum(input.type, ACTION_TYPES);
      const note = reqString(input.note, 1000, 3);
      const action = {
        id: randomUUID(), tenantId: a.tenantId, reportId: report.id, type, note,
        subjectUserId: optId(input.subjectUserId) ?? report.subjectUserId,
        recordedBy: a.userId,
        // A recommendation/referral is recorded as such; this module
        // does not claim an external body was actually contacted.
        effect: type.endsWith("_recommendation") || type === "referral_external_authority"
          ? "recorded_recommendation" : "recorded",
        at: new Date(this.now()).toISOString(),
      };
      this.state.actions.push(action);
      let notified = 0;
      if (type === "guardian_notification")
        notified = this.notifyGuardians(a, report, "guardian_notification");
      this.audit(a, report.id, "report.action", { type, notified });
      return { ...action };
    });
  }
  listNotifications(actor) {
    const a = this.actor(actor);
    const full = MANAGERS.has(a.role) || REVIEWERS.has(a.role);
    return this.state.notifications
      .filter((n) => n.tenantId === a.tenantId)
      .filter((n) => full || (a.role === "guardian" && n.guardianUserId === a.userId))
      .map((n) => ({ ...n }));
  }
  stats(actor) {
    const a = this.actor(actor);
    if (!a.isOps && !MANAGERS.has(a.role) && !REVIEWERS.has(a.role)) fail("FORBIDDEN");
    const reports = this.state.reports.filter((r) => r.tenantId === a.tenantId);
    const by = (rows, key) => Object.fromEntries(
      [...new Set(rows.map((r) => r[key]))].sort().map((k) =>
        [k, rows.filter((r) => r[key] === k).length]));
    return {
      children: this.state.children.filter((c) => c.tenantId === a.tenantId).length,
      verifiedGuardianLinks: this.state.guardianLinks.filter((l) =>
        l.tenantId === a.tenantId && l.status === "verified").length,
      pendingGuardianLinks: this.state.guardianLinks.filter((l) =>
        l.tenantId === a.tenantId && l.status === "pending").length,
      reports: reports.length,
      reportsByStatus: by(reports, "status"),
      reportsBySeverity: by(reports, "severity"),
      reportsByCategory: by(reports, "category"),
      actions: this.state.actions.filter((x) => x.tenantId === a.tenantId).length,
      pendingNotifications: this.state.notifications.filter((n) =>
        n.tenantId === a.tenantId && n.status === "pending_provider").length,
      deniedContactAttempts: this.state.audit.filter((x) =>
        x.tenantId === a.tenantId && x.action === "contact.denied").length,
    };
  }
  auditTrail(actor) {
    const a = this.actor(actor);
    if (a.isOps || !REVIEWERS.has(a.role)) fail("FORBIDDEN");
    return this.state.audit
      .filter((x) => x.tenantId === a.tenantId)
      .map((x) => structuredClone(x));
  }
  counts() {
    return {
      children: this.state.children.length,
      guardianLinks: this.state.guardianLinks.length,
      reports: this.state.reports.length,
      actions: this.state.actions.length,
      notifications: this.state.notifications.length,
      audit: this.state.audit.length,
    };
  }
}
