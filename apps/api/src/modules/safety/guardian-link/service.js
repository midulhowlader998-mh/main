// Guardian link service (steps 336-340): a guardian is linked to a
// student's learning summary only through (a) a code the student
// issued, (b) a guardian request the student accepted, or (c)
// evidence verified through a bound evidence port plus a safety
// officer decision. There is no admin-forced path: owner/admin can
// only read the access log in a dispute. The student (or guardian)
// can revoke at any moment and revocation is immediate: the next
// children list / access check already excludes the link.
// Guardians are view-only; acting as the student is denied and
// logged. Every guardian access (allowed or denied) is written to
// the access log; if the audit hook fails, access fails closed.
//
// Minimisation: no birthdate, contact, address, photo or location
// field is accepted or stored. The children view carries only the
// opaque student id, relation, basis and view scopes — no profile
// port is bound here, so no name is invented. Invite codes are
// stored only as a salted hash and shown once at creation.
// In-memory reference store; migrations/ mirrors it in PostgreSQL
// (not yet run live). Actor comes from the host session only; a
// session claim of linked children grants nothing.
import { randomUUID, randomBytes, createHash, timingSafeEqual } from "node:crypto";
import { fail } from "./errors.js";

export const INVITE_MODES = Object.freeze(["student_code", "guardian_request"]);
export const INVITE_STATUSES = Object.freeze(
  ["pending", "accepted", "declined", "cancelled", "expired", "locked"]);
export const LINK_STATUSES = Object.freeze(
  ["active", "revoked", "pending_verification", "rejected"]);
export const LINK_BASES = Object.freeze(
  ["student_code", "student_consent", "verified_evidence"]);
export const VIEW_SCOPES = Object.freeze(
  ["view_summary", "view_progress", "view_attendance"]);
const MAX_ACTIVE_GUARDIANS = 4;
const MAX_CODE_ATTEMPTS = 5;
const RATE_LIMIT = 120;
const ACCEPT_RATE_LIMIT = 20;
const RATE_WINDOW_MS = 60_000;
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

const fingerprint = (obj) =>
  createHash("sha256").update(JSON.stringify(obj)).digest("hex");
const codeHash = (tenantId, inviteId, code) =>
  createHash("sha256").update(`${tenantId}:${inviteId}:${code}`).digest("hex");

function reqString(v, max, min = 1) {
  if (typeof v !== "string") fail("VALIDATION");
  const t = v.trim().replace(/\s+/g, " ");
  if (t.length < min || t.length > max) fail("VALIDATION");
  return t;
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

export class GuardianLinkService {
  // evidencePort: { verify(evidenceRef) -> true } bound by the host.
  // Unbound (null) = the evidence path is honestly blocked (503).
  constructor({ auditSink = null, evidencePort = null, now = () => Date.now() } = {}) {
    this.auditSink = auditSink;
    this.evidencePort = evidencePort;
    this.now = now;
    this.state = {
      invites: [], links: [], consents: [], accessLogs: [],
      audit: [], idempotency: [],
    };
    this.rate = new Map();
  }

  actor(actor) {
    if (!actor || typeof actor !== "object") fail("UNAUTHENTICATED");
    return {
      tenantId: reqId(actor.tenantId),
      userId: reqId(actor.userId),
      role: reqString(actor.role, 40),
      isOps: actor.isOps === true,
      // linkedChildIds / childStudentIds claims are deliberately NOT
      // trusted: only an active link in this module grants access.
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
      // A wrong-code attempt must still count: acceptInvite records
      // attempts in a non-throwing pre-pass, so rollback here never
      // erases attempt/lock state.
      this.state = snapshot;
      throw e;
    }
  }
  // Audit/access detail carries codes and ids of the parties only:
  // never a code, evidence ref, or child data.
  audit(a, subjectId, action, detail = {}) {
    const row = {
      id: randomUUID(), tenantId: a.tenantId, subjectId,
      actorId: a.userId, role: a.role, action, detail,
      at: new Date(this.now()).toISOString(),
    };
    if (this.auditSink) {
      try { this.auditSink(structuredClone(row)); }
      catch { fail("AUDIT_UNAVAILABLE"); }
    }
    this.state.audit.push(row);
    return row;
  }
  logAccess(a, { linkId = null, studentUserId = null, action, result }) {
    const row = {
      id: randomUUID(), tenantId: a.tenantId, linkId,
      guardianUserId: a.userId, studentUserId, action, result,
      at: new Date(this.now()).toISOString(),
    };
    // Fail closed: an access that cannot be recorded does not happen.
    this.audit(a, linkId ?? studentUserId ?? a.userId, "guardian.access",
      { action, result });
    this.state.accessLogs.push(row);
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

  // ---- views (never code hash, never child data) ----------------------
  inviteView(inv) {
    return {
      id: inv.id, mode: inv.mode, studentUserId: inv.studentUserId,
      guardianUserId: inv.guardianUserId, relation: inv.relation,
      status: this.effectiveInviteStatus(inv), version: inv.version,
      expiresAt: new Date(inv.expiresAtMs).toISOString(),
    };
  }
  linkView(a, link) {
    const view = {
      id: link.id, studentUserId: link.studentUserId,
      guardianUserId: link.guardianUserId, relation: link.relation,
      basis: link.basis, status: link.status, scopes: [...VIEW_SCOPES],
      version: link.version,
    };
    if (a.role === "safety_officer" && !a.isOps && link.evidenceRef)
      view.evidenceRef = link.evidenceRef;
    return view;
  }
  effectiveInviteStatus(inv) {
    if (inv.status === "pending" && this.now() >= inv.expiresAtMs) return "expired";
    return inv.status;
  }
  inviteRow(a, inviteId) {
    const id = reqId(inviteId);
    const inv = this.state.invites.find(
      (i) => i.tenantId === a.tenantId && i.id === id);
    if (!inv) fail("NOT_FOUND");
    return inv;
  }
  linkRow(a, linkId) {
    const id = reqId(linkId);
    const link = this.state.links.find(
      (l) => l.tenantId === a.tenantId && l.id === id);
    if (!link) fail("NOT_FOUND");
    return link;
  }
  activeLink(a, studentUserId, guardianUserId) {
    return this.state.links.find((l) =>
      l.tenantId === a.tenantId && l.studentUserId === studentUserId &&
      l.guardianUserId === guardianUserId && l.status === "active");
  }
  assertCanActivate(a, studentUserId, guardianUserId) {
    if (this.activeLink(a, studentUserId, guardianUserId)) fail("DUPLICATE_LINK");
    const active = this.state.links.filter((l) =>
      l.tenantId === a.tenantId && l.studentUserId === studentUserId &&
      l.status === "active").length;
    if (active >= MAX_ACTIVE_GUARDIANS) fail("GUARDIAN_LIMIT");
  }
  activateLink(a, { studentUserId, guardianUserId, relation, basis, inviteId = null }) {
    this.assertCanActivate(a, studentUserId, guardianUserId);
    const link = {
      id: randomUUID(), tenantId: a.tenantId, studentUserId, guardianUserId,
      relation, basis, status: "active", evidenceRef: null, version: 1,
      revokedBy: null, revokeReasonCode: null,
      createdAt: new Date(this.now()).toISOString(),
    };
    this.state.links.push(link);
    this.state.consents.push({
      id: randomUUID(), tenantId: a.tenantId, linkId: link.id, inviteId,
      studentUserId, guardianUserId,
      decision: basis === "verified_evidence" ? "verified_evidence" : "accepted",
      actorId: a.userId, at: new Date(this.now()).toISOString(),
    });
    this.audit(a, link.id, "guardian.link_activated", { basis });
    return link;
  }

  // ---- invite / accept / decline ---------------------------------------
  createInvite(actor, input = {}) {
    const a = this.actor(actor);
    return this.mutate(a, () => {
      const mode = reqEnum(input.mode, INVITE_MODES);
      const relation = reqString(input.relation, 60);
      const ttl = input.ttlMinutes === undefined ? 1440 : input.ttlMinutes;
      if (!Number.isInteger(ttl) || ttl < 5 || ttl > 10080) fail("VALIDATION");
      let studentUserId, guardianUserId;
      if (mode === "student_code") {
        // Only the student issues a code for themselves. An admin or
        // guardian issuing one would be a forced link.
        if (a.role !== "student" || a.isOps) fail("FORBIDDEN");
        studentUserId = a.userId;
        if (input.studentUserId !== undefined && input.studentUserId !== a.userId)
          fail("FORBIDDEN");
        guardianUserId = optId(input.guardianUserId); // optional target
        if (guardianUserId === a.userId) fail("SELF_LINK");
      } else {
        if (a.role !== "guardian" || a.isOps) fail("FORBIDDEN");
        guardianUserId = a.userId;
        studentUserId = reqId(input.studentUserId);
        if (studentUserId === a.userId) fail("SELF_LINK");
      }
      const payload = { mode, studentUserId, guardianUserId, relation };
      const token = this.idempotent(a, input.idempotencyKey, payload);
      if (token?.duplicate) return { ...token, code: null, codeShownOnce: true };
      if (mode === "guardian_request") {
        // A student refusal stands: the same guardian cannot keep
        // re-requesting. The student may still issue a code.
        if (this.state.invites.some((i) =>
          i.tenantId === a.tenantId && i.mode === "guardian_request" &&
          i.studentUserId === studentUserId &&
          i.guardianUserId === guardianUserId && i.status === "declined"))
          fail("STUDENT_DECLINED");
        if (this.activeLink(a, studentUserId, guardianUserId))
          fail("DUPLICATE_LINK");
        if (this.state.invites.some((i) =>
          i.tenantId === a.tenantId && i.mode === "guardian_request" &&
          i.studentUserId === studentUserId &&
          i.guardianUserId === guardianUserId &&
          this.effectiveInviteStatus(i) === "pending"))
          fail("DUPLICATE_LINK");
      }
      const id = randomUUID();
      let code = null, hash = null;
      if (mode === "student_code") {
        code = Array.from(randomBytes(10),
          (b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join("");
        hash = codeHash(a.tenantId, id, code);
      }
      const inv = {
        id, tenantId: a.tenantId, mode, studentUserId, guardianUserId,
        relation, codeHash: hash, attempts: 0, status: "pending",
        expiresAtMs: this.now() + ttl * 60_000, version: 1,
        createdBy: a.userId, createdAt: new Date(this.now()).toISOString(),
      };
      this.state.invites.push(inv);
      if (mode === "student_code")
        this.state.consents.push({
          id: randomUUID(), tenantId: a.tenantId, linkId: null, inviteId: id,
          studentUserId, guardianUserId, decision: "code_issued",
          actorId: a.userId, at: new Date(this.now()).toISOString(),
        });
      this.audit(a, id, "guardian.invite_created", { mode });
      const result = { ...this.inviteView(inv), code, codeShownOnce: code !== null };
      this.rememberIdempotent(a, token,
        { ...this.inviteView(inv), code: null, codeShownOnce: code !== null });
      return result;
    });
  }

  acceptInvite(actor, input = {}) {
    const a = this.actor(actor);
    this.checkRate(a, ACCEPT_RATE_LIMIT, "accept");
    // Pre-pass (no rollback): expiry/lock/wrong-code state must stick
    // even though the attempt itself fails.
    const inv = this.inviteRow(a, input.inviteId);
    if (inv.status === "locked") fail("INVITE_LOCKED");
    if (inv.status !== "pending") fail("INVITE_NOT_PENDING");
    if (this.now() >= inv.expiresAtMs) {
      inv.status = "expired"; inv.version += 1;
      fail("INVITE_EXPIRED");
    }
    if (inv.mode === "student_code") {
      if (a.role !== "guardian" || a.isOps) fail("FORBIDDEN");
      if (a.userId === inv.studentUserId) fail("SELF_LINK");
      if (inv.guardianUserId && inv.guardianUserId !== a.userId) fail("FORBIDDEN");
      const code = typeof input.code === "string"
        ? input.code.trim().toUpperCase() : "";
      const given = Buffer.from(codeHash(a.tenantId, inv.id, code));
      const stored = Buffer.from(inv.codeHash ?? "");
      if (given.length !== stored.length || !timingSafeEqual(given, stored)) {
        inv.attempts += 1;
        if (inv.attempts >= MAX_CODE_ATTEMPTS) {
          inv.status = "locked"; inv.version += 1;
          this.audit(a, inv.id, "guardian.invite_locked", { attempts: inv.attempts });
          fail("INVITE_LOCKED");
        }
        this.audit(a, inv.id, "guardian.code_rejected", { attempts: inv.attempts });
        fail("INVALID_CODE");
      }
    } else {
      // Guardian request: only the named student can consent.
      if (a.role !== "student" || a.userId !== inv.studentUserId || a.isOps)
        fail("FORBIDDEN");
    }
    return this.mutate(a, () => {
      const fresh = this.inviteRow(a, inv.id);
      this.checkVersion(fresh, input.expectedVersion);
      if (fresh.status !== "pending") fail("INVITE_NOT_PENDING");
      const guardianUserId = fresh.mode === "student_code"
        ? a.userId : fresh.guardianUserId;
      const link = this.activateLink(a, {
        studentUserId: fresh.studentUserId, guardianUserId,
        relation: fresh.relation, inviteId: fresh.id,
        basis: fresh.mode === "student_code" ? "student_code" : "student_consent",
      });
      fresh.status = "accepted"; fresh.version += 1;
      fresh.guardianUserId = guardianUserId;
      return { invite: this.inviteView(fresh), link: this.linkView(a, link) };
    });
  }

  declineInvite(actor, input = {}) {
    const a = this.actor(actor);
    return this.mutate(a, () => {
      const inv = this.inviteRow(a, input.inviteId);
      this.checkVersion(inv, input.expectedVersion);
      if (inv.status !== "pending") fail("INVITE_NOT_PENDING");
      let status;
      if (a.role === "student" && a.userId === inv.studentUserId && !a.isOps)
        status = inv.mode === "guardian_request" ? "declined" : "cancelled";
      else if (a.role === "guardian" && a.userId === inv.guardianUserId &&
               inv.mode === "guardian_request" && !a.isOps)
        status = "cancelled";
      else fail("FORBIDDEN");
      inv.status = status; inv.version += 1;
      this.state.consents.push({
        id: randomUUID(), tenantId: a.tenantId, linkId: null, inviteId: inv.id,
        studentUserId: inv.studentUserId, guardianUserId: inv.guardianUserId,
        decision: status, actorId: a.userId,
        at: new Date(this.now()).toISOString(),
      });
      this.audit(a, inv.id, "guardian.invite_closed", { status });
      return this.inviteView(inv);
    });
  }

  listInvites(actor) {
    const a = this.actor(actor);
    if (a.isOps || !["student", "guardian"].includes(a.role)) fail("FORBIDDEN");
    return this.state.invites
      .filter((i) => i.tenantId === a.tenantId &&
        (a.role === "student"
          ? i.studentUserId === a.userId
          : i.guardianUserId === a.userId))
      .map((i) => this.inviteView(i));
  }

  // ---- verified-evidence path (honestly blocked when unbound) ----------
  submitEvidence(actor, input = {}) {
    const a = this.actor(actor);
    return this.mutate(a, () => {
      if (a.role !== "guardian" || a.isOps) fail("FORBIDDEN");
      const studentUserId = reqId(input.studentUserId);
      if (studentUserId === a.userId) fail("SELF_LINK");
      const relation = reqString(input.relation, 60);
      const evidenceRef = reqString(input.evidenceRef, 200);
      // No bound document/evidence port: nothing is created and no
      // success is claimed.
      if (!this.evidencePort || typeof this.evidencePort.verify !== "function")
        fail("EVIDENCE_UNAVAILABLE");
      const token = this.idempotent(a, input.idempotencyKey,
        { studentUserId, relation, evidenceRef });
      if (token?.duplicate) return token;
      if (this.activeLink(a, studentUserId, a.userId)) fail("DUPLICATE_LINK");
      if (this.state.links.some((l) =>
        l.tenantId === a.tenantId && l.studentUserId === studentUserId &&
        l.guardianUserId === a.userId && l.status === "pending_verification"))
        fail("DUPLICATE_LINK");
      const link = {
        id: randomUUID(), tenantId: a.tenantId, studentUserId,
        guardianUserId: a.userId, relation, basis: "verified_evidence",
        status: "pending_verification", evidenceRef, version: 1,
        revokedBy: null, revokeReasonCode: null,
        createdAt: new Date(this.now()).toISOString(),
      };
      this.state.links.push(link);
      this.audit(a, link.id, "guardian.evidence_submitted", {});
      const result = this.linkView(a, link);
      this.rememberIdempotent(a, token, result);
      return result;
    });
  }

  decideEvidence(actor, linkId, input = {}) {
    const a = this.actor(actor);
    return this.mutate(a, () => {
      // Institution verification is a safety decision, never the
      // guardian's own, never an admin forcing a link, and never
      // without the bound evidence port actually verifying.
      if (a.role !== "safety_officer" || a.isOps) fail("FORBIDDEN");
      const link = this.linkRow(a, linkId);
      this.checkVersion(link, input.expectedVersion);
      if (link.status !== "pending_verification") fail("INVITE_NOT_PENDING");
      if (a.userId === link.guardianUserId || a.userId === link.studentUserId)
        fail("FORBIDDEN");
      const decision = reqEnum(input.decision, ["verified", "rejected"]);
      if (decision === "rejected") {
        link.status = "rejected"; link.version += 1;
        this.audit(a, link.id, "guardian.evidence_rejected", {});
        return this.linkView(a, link);
      }
      if (!this.evidencePort || typeof this.evidencePort.verify !== "function")
        fail("EVIDENCE_UNAVAILABLE");
      let verdict;
      try { verdict = this.evidencePort.verify(link.evidenceRef); }
      catch { fail("EVIDENCE_UNAVAILABLE"); }
      if (verdict !== true) fail("EVIDENCE_NOT_VERIFIED");
      this.assertCanActivate(a, link.studentUserId, link.guardianUserId);
      link.status = "active"; link.version += 1;
      this.state.consents.push({
        id: randomUUID(), tenantId: a.tenantId, linkId: link.id, inviteId: null,
        studentUserId: link.studentUserId, guardianUserId: link.guardianUserId,
        decision: "verified_evidence", actorId: a.userId,
        at: new Date(this.now()).toISOString(),
      });
      this.audit(a, link.id, "guardian.link_activated",
        { basis: "verified_evidence" });
      return this.linkView(a, link);
    });
  }

  // ---- revoke (immediate) / lists / access ------------------------------
  revokeLink(actor, linkId, input = {}) {
    const a = this.actor(actor);
    return this.mutate(a, () => {
      const link = this.linkRow(a, linkId);
      this.checkVersion(link, input.expectedVersion);
      const isParty = !a.isOps &&
        ((a.role === "student" && a.userId === link.studentUserId) ||
         (a.role === "guardian" && a.userId === link.guardianUserId));
      const isSafety = a.role === "safety_officer" && !a.isOps;
      if (!isParty && !isSafety) fail("FORBIDDEN");
      if (link.status !== "active" && link.status !== "pending_verification")
        fail("INVITE_NOT_PENDING");
      let reasonCode = null;
      if (isSafety && !isParty) {
        if (input.reasonCode === undefined || input.reasonCode === null)
          fail("REASON_REQUIRED");
        reasonCode = reqString(input.reasonCode, 60);
      }
      else if (input.reasonCode !== undefined)
        reasonCode = reqString(input.reasonCode, 60);
      link.status = "revoked"; link.version += 1;
      link.revokedBy = a.userId; link.revokeReasonCode = reasonCode;
      this.state.consents.push({
        id: randomUUID(), tenantId: a.tenantId, linkId: link.id, inviteId: null,
        studentUserId: link.studentUserId, guardianUserId: link.guardianUserId,
        decision: "revoked", actorId: a.userId,
        at: new Date(this.now()).toISOString(),
      });
      this.audit(a, link.id, "guardian.link_revoked",
        { by: isSafety && !isParty ? "safety_officer" : a.role });
      return this.linkView(a, link);
    });
  }

  listLinks(actor, filter = {}) {
    const a = this.actor(actor);
    if (a.isOps) fail("FORBIDDEN");
    let rows = this.state.links.filter((l) => l.tenantId === a.tenantId);
    if (a.role === "student") rows = rows.filter((l) => l.studentUserId === a.userId);
    else if (a.role === "guardian")
      rows = rows.filter((l) => l.guardianUserId === a.userId);
    else if (a.role !== "safety_officer") fail("FORBIDDEN"); // admin: dispute log only
    if (filter.status !== undefined) {
      reqEnum(filter.status, LINK_STATUSES);
      rows = rows.filter((l) => l.status === filter.status);
    }
    return rows.map((l) => this.linkView(a, l));
  }

  listChildren(actor) {
    const a = this.actor(actor);
    if (a.role !== "guardian" || a.isOps) fail("FORBIDDEN");
    const links = this.state.links.filter((l) =>
      l.tenantId === a.tenantId && l.guardianUserId === a.userId &&
      l.status === "active");
    if (!links.length)
      this.logAccess(a, { action: "list_children", result: "allowed" });
    return links.map((l) => {
      this.logAccess(a, {
        linkId: l.id, studentUserId: l.studentUserId,
        action: "list_children", result: "allowed",
      });
      // Minimised summary stub: opaque id + relation + scopes only.
      // No name/birthdate/contact is stored or invented here.
      return {
        linkId: l.id, studentUserId: l.studentUserId,
        relation: l.relation, basis: l.basis, scopes: [...VIEW_SCOPES],
      };
    });
  }

  authorizeGuardianAccess(actor, input = {}) {
    const a = this.actor(actor);
    if (a.role !== "guardian" || a.isOps) fail("FORBIDDEN");
    const studentUserId = reqId(input.studentUserId);
    const action = reqString(input.action, 60);
    const link = this.activeLink(a, studentUserId, a.userId);
    if (!link) {
      this.logAccess(a, { studentUserId, action, result: "denied" });
      fail("NOT_FOUND");
    }
    if (!VIEW_SCOPES.includes(action)) {
      this.logAccess(a, {
        linkId: link.id, studentUserId, action, result: "denied",
      });
      fail("VIEW_ONLY");
    }
    this.logAccess(a, {
      linkId: link.id, studentUserId, action, result: "allowed",
    });
    return { allowed: true, linkId: link.id, studentUserId, scopes: [...VIEW_SCOPES] };
  }

  accessLog(actor, linkId) {
    const a = this.actor(actor);
    const link = this.linkRow(a, linkId);
    const allowed = !a.isOps && (
      ["owner", "admin", "safety_officer"].includes(a.role) ||
      (a.role === "student" && a.userId === link.studentUserId) ||
      (a.role === "guardian" && a.userId === link.guardianUserId));
    if (!allowed) fail("NOT_FOUND");
    return this.state.accessLogs
      .filter((r) => r.tenantId === a.tenantId && r.linkId === link.id)
      .map(({ tenantId, ...rest }) => rest);
  }

  auditTrail(actor) {
    const a = this.actor(actor);
    if (a.isOps || !["owner", "admin", "safety_officer"].includes(a.role))
      fail("FORBIDDEN");
    return this.state.audit
      .filter((r) => r.tenantId === a.tenantId)
      .map((r) => structuredClone(r));
  }
}
