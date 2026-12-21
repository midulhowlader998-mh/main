// Teacher invitations (steps 226-230): an institution owner/admin
// invites a teacher (by email or account) with a proposed role and
// subject duties; only the invited person, signed in as themselves,
// can accept or decline. Accepting creates an institution_members
// row — restricted (no child/student data) until identity is
// verified. In-memory reference store; migrations/ mirrors it in
// PostgreSQL (not yet run live). Actor comes from the host session
// argument only; tenant/role/status in payloads are never trusted.
//
// Honest delivery: the notifier port is an outbox enqueue. Without
// it, deliveryStatus is "not_sent_no_provider" — the invitation
// exists and the invitee can still accept in-app after signing in,
// but nobody is told a mail was sent. With it, the best claim is
// "queued" (never sent/delivered; that evidence is the mail
// module's, steps 76-80). The raw token is passed only to the
// notifier, stored only as a SHA-256 hash, and never returned.
import { randomUUID, randomBytes, createHash, timingSafeEqual }
  from "node:crypto";
import { fail } from "./errors.js";

export const INVITABLE_ROLES = Object.freeze(
  ["teacher", "assistant_teacher", "department_head"]);
export const INSTITUTION_TYPES = Object.freeze([
  "kindergarten", "primary_school", "school", "college",
  "school_and_college", "madrasa", "university", "polytechnic",
  "coaching", "custom"]);
export const INVITATION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const MAX_RESENDS = 5;
export const MAX_MEMBERSHIPS_PER_ACCOUNT = 10;
const RESEND_MIN_INTERVAL_MS = 60_000;
const CREATE_LIMIT_PER_HOUR = 30; // per actor: bulk-spam brake
const PENDING_CAP_PER_INSTITUTION = 500;
const RATE_LIMIT = 120; // mutations per actor per minute
const RATE_WINDOW_MS = 60_000;
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

const hash = (s) => createHash("sha256").update(s).digest("hex");
const maskEmail = (e) => {
  if (!e) return null;
  const [local, domain] = e.split("@");
  return `${local.slice(0, 1)}***@${domain}`;
};

function reqId(v) {
  if (typeof v !== "string" || !ID_RE.test(v)) fail("VALIDATION");
  return v;
}
function optId(v) {
  if (v === undefined || v === null) return null;
  return reqId(v);
}
function normEmail(v) {
  if (typeof v !== "string") fail("VALIDATION");
  const e = v.trim().toLowerCase();
  if (e.length > 254 || !EMAIL_RE.test(e)) fail("VALIDATION");
  return e;
}
function optMessage(v) {
  if (v === undefined || v === null || v === "") return null;
  if (typeof v !== "string") fail("VALIDATION");
  const m = v.trim();
  // No links in the free-text message: an invitation mail carrying an
  // admin-supplied URL is a phishing vector. The only link is ours.
  if (!m || m.length > 500 || /https?:\/\/|www\./i.test(m))
    fail("VALIDATION");
  return m;
}
function normDuties(v) {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || v.length > 20) fail("VALIDATION");
  const seen = new Set();
  return v.map((d) => {
    if (!d || typeof d !== "object") fail("VALIDATION");
    const subjectId = reqId(d.subjectId);
    const classId = optId(d.classId);
    const key = `${subjectId}:${classId ?? ""}`;
    if (seen.has(key)) fail("VALIDATION");
    seen.add(key);
    return { subjectId, classId };
  });
}

export class TeacherInvitationService {
  // Ports (all optional, host-wired by the Coordinator):
  //  auditSink(entry) — throwing rolls the mutation back.
  //  notifier({channel,to,token,invitation}) — outbox enqueue; may be
  //    async; returns {outboxId?}. Absent = mail honestly not sent.
  //  institutionDirectory(tenantId, institutionId) ->
  //    {status:"active"|"inactive", type} | null. When present, a
  //    missing/inactive institution blocks create and accept.
  //  subjectDirectory(tenantId, institutionId, subjectId) -> bool.
  //    When absent, duties are stored as proposed/unverified.
  constructor({ now = () => new Date(), auditSink = null,
    notifier = null, institutionDirectory = null,
    subjectDirectory = null } = {}) {
    this.now = now;
    this.auditSink = auditSink;
    this.notifier = notifier;
    this.institutionDirectory = institutionDirectory;
    this.subjectDirectory = subjectDirectory;
    this.invitations = new Map();
    this.members = new Map();
    this.audit = [];
    this.idempotency = new Map();
    this.rate = new Map();
    this.createRate = new Map();
  }

  // ---- actor / permission helpers -------------------------------------
  #actor(tenantId, actor) {
    if (!actor || typeof actor.accountId !== "string" || !actor.accountId)
      fail("UNAUTHENTICATED");
    if (!tenantId || actor.tenantId !== tenantId) fail("NOT_FOUND");
    return actor;
  }
  // Owner is tenant-wide; admin is scoped to their own institution.
  #manager(tenantId, actor, institutionId) {
    this.#actor(tenantId, actor);
    if (actor.isOps) fail("FORBIDDEN");
    if (actor.role === "owner") return actor;
    if (actor.role === "admin" && institutionId &&
        actor.institutionId === institutionId) return actor;
    fail("FORBIDDEN");
  }
  #canReadInstitution(actor, institutionId) {
    if (actor.isOps || actor.role === "owner" || actor.role === "staff")
      return true;
    return actor.role === "admin" &&
      actor.institutionId === institutionId;
  }
  #rateLimit(actor) {
    const t = this.now().getTime();
    const hits = (this.rate.get(actor.accountId) ?? [])
      .filter((x) => t - x < RATE_WINDOW_MS);
    if (hits.length >= RATE_LIMIT) fail("RATE_LIMITED");
    hits.push(t);
    this.rate.set(actor.accountId, hits);
  }
  #createRateLimit(actor) {
    const t = this.now().getTime();
    const hits = (this.createRate.get(actor.accountId) ?? [])
      .filter((x) => t - x < 60 * 60 * 1000);
    if (hits.length >= CREATE_LIMIT_PER_HOUR) fail("RATE_LIMITED");
    hits.push(t);
    this.createRate.set(actor.accountId, hits);
  }
  #checkInstitution(tenantId, institutionId) {
    if (!this.institutionDirectory) return null;
    const inst = this.institutionDirectory(tenantId, institutionId);
    if (!inst) fail("NOT_FOUND");
    if (inst.status !== "active") fail("INSTITUTION_INACTIVE");
    return inst;
  }

  #mutate(actor, tenantId, action, invitationId, detail, apply) {
    const snap = {
      invitations: structuredClone(this.invitations),
      members: structuredClone(this.members),
      idempotency: structuredClone(this.idempotency),
      auditLen: this.audit.length,
    };
    const result = apply();
    const entry = { id: randomUUID(), tenantId,
      actorId: actor.accountId, action,
      invitationId: invitationId ?? null, detail,
      at: this.now().toISOString() };
    try {
      if (this.auditSink) this.auditSink(structuredClone(entry));
    } catch {
      this.invitations = snap.invitations;
      this.members = snap.members;
      this.idempotency = snap.idempotency;
      this.audit.length = snap.auditLen;
      fail("AUDIT_UNAVAILABLE");
    }
    this.audit.push(entry);
    return result;
  }

  #expireIfDue(inv) {
    if (inv.status === "pending" &&
        this.now().getTime() >= Date.parse(inv.expiresAt)) {
      inv.status = "expired";
      inv.tokenHash = null;
    }
    return inv;
  }
  #get(tenantId, invitationId) {
    const inv = this.invitations.get(invitationId);
    if (!inv || inv.tenantId !== tenantId) fail("NOT_FOUND");
    return this.#expireIfDue(inv);
  }
  // The invitee is who the invitation was addressed to — account id,
  // or the exact email on a verified-email session. A forwarded link
  // alone proves nothing.
  #isInvitee(actor, inv) {
    if (inv.inviteeAccountId) return actor.accountId === inv.inviteeAccountId;
    return typeof actor.email === "string" &&
      actor.email.trim().toLowerCase() === inv.inviteeEmail;
  }
  #checkToken(inv, token) {
    if (token === undefined || token === null) return;
    if (typeof token !== "string" || !inv.tokenHash) fail("TOKEN_INVALID");
    const a = Buffer.from(hash(token));
    const b = Buffer.from(inv.tokenHash);
    if (a.length !== b.length || !timingSafeEqual(a, b))
      fail("TOKEN_INVALID");
  }
  #view(inv, actor) {
    const { tokenHash, ...rest } = structuredClone(inv);
    if (actor?.isOps) rest.inviteeEmail = maskEmail(rest.inviteeEmail);
    return rest;
  }
  #memberView(m) {
    const restricted = m.status !== "active";
    return { ...structuredClone(m),
      accessLevel: restricted ? "restricted" : "standard",
      // Unverified identity: no child/student data, ever. Verified
      // teacher: assigned scope only, never blanket child access.
      permissions: restricted
        ? ["view_own_profile", "view_own_invitation"]
        : ["view_own_profile", "view_assigned_classes",
           "view_assigned_subjects",
           ...(m.role === "department_head"
             ? ["manage_subject_duties"] : [])],
      childDataAccess: false };
  }
  #activeMember(tenantId, institutionId, { accountId, email }) {
    return [...this.members.values()].find((m) =>
      m.tenantId === tenantId && m.institutionId === institutionId &&
      m.status !== "ended" &&
      ((accountId && m.accountId === accountId) ||
       (email && m.email === email)));
  }

  async #dispatch(actor, inv, token) {
    let delivery;
    if (!this.notifier) {
      delivery = { status: "not_sent_no_provider", channel:
        inv.inviteeEmail ? "email" : "in_app", outboxId: null };
    } else {
      try {
        const r = await this.notifier({
          channel: inv.inviteeEmail ? "email" : "in_app",
          to: inv.inviteeEmail ?? inv.inviteeAccountId,
          token, invitation: this.#view(inv, actor) });
        delivery = { status: "queued", channel:
          inv.inviteeEmail ? "email" : "in_app",
          outboxId: typeof r?.outboxId === "string" ? r.outboxId : null };
      } catch {
        delivery = { status: "dispatch_failed", channel:
          inv.inviteeEmail ? "email" : "in_app", outboxId: null };
      }
    }
    // Record the honest outcome; if audit fails here the invitation
    // itself stands (it was already audited) and delivery reads
    // "not_dispatched" rather than a claim we cannot evidence.
    try {
      this.#mutate(actor, inv.tenantId, "invitation.delivery", inv.id,
        { deliveryStatus: delivery.status }, () => {
          const row = this.invitations.get(inv.id);
          row.deliveryStatus = delivery.status;
          row.deliveryChannel = delivery.channel;
          row.outboxId = delivery.outboxId;
          row.updatedAt = this.now().toISOString();
        });
    } catch { /* deliveryStatus stays not_dispatched: honest */ }
    return this.#view(this.invitations.get(inv.id), actor);
  }

  // ---- create (step 227 core flow) -------------------------------------
  async createInvitation(input = {}) {
    const { tenantId, actor } = input;
    const institutionId = reqId(input.institutionId);
    this.#manager(tenantId, actor, institutionId);
    this.#rateLimit(actor);
    const inst = this.#checkInstitution(tenantId, institutionId);
    const institutionType = input.institutionType ?? inst?.type ?? null;
    if (institutionType !== null &&
        !INSTITUTION_TYPES.includes(institutionType)) fail("VALIDATION");
    if (inst?.type && institutionType !== inst.type) fail("VALIDATION");
    const hasEmail = input.inviteeEmail !== undefined &&
      input.inviteeEmail !== null;
    const hasAccount = input.inviteeAccountId !== undefined &&
      input.inviteeAccountId !== null;
    if (hasEmail === hasAccount) fail("VALIDATION"); // exactly one
    const inviteeEmail = hasEmail ? normEmail(input.inviteeEmail) : null;
    const inviteeAccountId = hasAccount
      ? reqId(input.inviteeAccountId) : null;
    if (inviteeAccountId === actor.accountId) fail("VALIDATION");
    const role = input.role ?? "teacher";
    if (!INVITABLE_ROLES.includes(role)) fail("ROLE_NOT_INVITABLE");
    if (role === "department_head" && actor.role !== "owner")
      fail("ROLE_NOT_INVITABLE");
    const duties = normDuties(input.subjectDuties);
    let dutiesVerified = false;
    if (this.subjectDirectory) {
      for (const d of duties)
        if (!this.subjectDirectory(tenantId, institutionId, d.subjectId))
          fail("NOT_FOUND");
      dutiesVerified = true;
    }
    const message = optMessage(input.message);
    const clean = { institutionId, institutionType, inviteeEmail,
      inviteeAccountId, role, duties, message };
    const key = optId(input.idempotencyKey);
    if (key) {
      const seen = this.idempotency.get(`${tenantId}:${key}`);
      if (seen) {
        if (seen.fp !== hash(JSON.stringify(clean)))
          fail("IDEMPOTENCY_CONFLICT");
        const existing = this.#expireIfDue(
          this.invitations.get(seen.invitationId));
        return { ...this.#view(existing, actor), duplicate: true };
      }
    }
    this.#createRateLimit(actor);
    const scope = [...this.invitations.values()].map((i) =>
      this.#expireIfDue(i)).filter((i) => i.tenantId === tenantId &&
      i.institutionId === institutionId);
    if (scope.filter((i) => i.status === "pending").length >=
        PENDING_CAP_PER_INSTITUTION) fail("RATE_LIMITED");
    if (scope.some((i) => i.status === "pending" &&
        ((inviteeEmail && i.inviteeEmail === inviteeEmail) ||
         (inviteeAccountId &&
          i.inviteeAccountId === inviteeAccountId))))
      fail("DUPLICATE_PENDING");
    if (this.#activeMember(tenantId, institutionId,
        { accountId: inviteeAccountId, email: inviteeEmail }))
      fail("ALREADY_MEMBER");
    const token = randomBytes(32).toString("base64url");
    const ts = this.now();
    const inv = { id: randomUUID(), tenantId, institutionId,
      institutionType, inviteeEmail, inviteeAccountId, role,
      subjectDuties: duties, dutiesVerified, message,
      status: "pending", deliveryStatus: "not_dispatched",
      deliveryChannel: null, outboxId: null,
      tokenHash: hash(token), resendCount: 0,
      invitedBy: actor.accountId, acceptedBy: null, memberId: null,
      createdAt: ts.toISOString(), updatedAt: ts.toISOString(),
      expiresAt: new Date(ts.getTime() + INVITATION_TTL_MS)
        .toISOString(),
      decidedAt: null, revokedAt: null, revokeReason: null,
      lastSentAt: ts.toISOString() };
    this.#mutate(actor, tenantId, "invitation.create", inv.id,
      { role, invitee: maskEmail(inviteeEmail) ?? "account",
        dutyCount: duties.length }, () => {
        this.invitations.set(inv.id, inv);
        if (key) this.idempotency.set(`${tenantId}:${key}`,
          { fp: hash(JSON.stringify(clean)), invitationId: inv.id });
      });
    return this.#dispatch(actor, inv, token);
  }

  // ---- read -------------------------------------------------------------
  listInvitations({ tenantId, actor, institutionId, status, limit,
    offset } = {}) {
    this.#actor(tenantId, actor);
    institutionId = reqId(institutionId);
    if (!this.#canReadInstitution(actor, institutionId))
      fail("FORBIDDEN");
    if (status !== undefined && !["pending", "accepted", "declined",
        "revoked", "expired"].includes(status)) fail("VALIDATION");
    limit = limit === undefined ? 50 : limit;
    offset = offset === undefined ? 0 : offset;
    if (!Number.isInteger(limit) || limit < 1 || limit > 100 ||
        !Number.isInteger(offset) || offset < 0) fail("VALIDATION");
    const rows = [...this.invitations.values()]
      .map((i) => this.#expireIfDue(i))
      .filter((i) => i.tenantId === tenantId &&
        i.institutionId === institutionId &&
        (status === undefined || i.status === status))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return { total: rows.length, items: rows
      .slice(offset, offset + limit).map((i) => this.#view(i, actor)) };
  }

  myInvitations({ tenantId, actor } = {}) {
    this.#actor(tenantId, actor);
    return [...this.invitations.values()]
      .map((i) => this.#expireIfDue(i))
      .filter((i) => i.tenantId === tenantId && this.#isInvitee(actor, i))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map((i) => this.#view(i, actor));
  }

  getInvitation({ tenantId, actor, invitationId } = {}) {
    this.#actor(tenantId, actor);
    const inv = this.#get(tenantId, invitationId);
    if (!this.#canReadInstitution(actor, inv.institutionId) &&
        !this.#isInvitee(actor, inv)) fail("NOT_FOUND");
    return this.#view(inv, actor);
  }

  // ---- invitee decision ---------------------------------------------------
  #decidable(tenantId, actor, invitationId, token) {
    this.#actor(tenantId, actor);
    if (actor.isOps) fail("FORBIDDEN");
    const inv = this.#get(tenantId, invitationId);
    if (!this.#isInvitee(actor, inv)) fail("INVITEE_MISMATCH");
    if (inv.inviteeEmail && actor.emailVerified !== true)
      fail("EMAIL_UNVERIFIED");
    this.#checkToken(inv, token);
    if (inv.status === "expired") fail("INVITATION_EXPIRED");
    if (inv.status !== "pending") fail("INVITATION_CLOSED");
    return inv;
  }

  acceptInvitation({ tenantId, actor, invitationId, token } = {}) {
    this.#actor(tenantId, actor);
    this.#rateLimit(actor);
    const inv = this.#decidable(tenantId, actor, invitationId, token);
    this.#checkInstitution(tenantId, inv.institutionId);
    if (this.#activeMember(tenantId, inv.institutionId,
        { accountId: actor.accountId, email: inv.inviteeEmail }))
      fail("ALREADY_MEMBER");
    const mine = [...this.members.values()].filter((m) =>
      m.tenantId === tenantId && m.accountId === actor.accountId &&
      m.status !== "ended");
    if (mine.length >= MAX_MEMBERSHIPS_PER_ACCOUNT)
      fail("MEMBERSHIP_LIMIT");
    const verified = actor.identityVerified === true;
    const ts = this.now().toISOString();
    const member = { id: randomUUID(), tenantId,
      institutionId: inv.institutionId, accountId: actor.accountId,
      email: inv.inviteeEmail ??
        (typeof actor.email === "string"
          ? actor.email.trim().toLowerCase() : null),
      role: inv.role, subjectDuties: structuredClone(inv.subjectDuties),
      dutiesVerified: inv.dutiesVerified,
      status: verified ? "active" : "pending_verification",
      identityVerifiedAt: verified ? ts : null,
      identityEvidenceRef: null, invitationId: inv.id,
      joinedAt: ts, endedAt: null, endReason: null, version: 1 };
    return this.#mutate(actor, tenantId, "invitation.accept", inv.id,
      { role: inv.role, memberStatus: member.status }, () => {
        this.members.set(member.id, member);
        const row = this.invitations.get(inv.id);
        row.status = "accepted";
        row.acceptedBy = actor.accountId;
        row.memberId = member.id;
        row.tokenHash = null; // single use
        row.decidedAt = ts;
        row.updatedAt = ts;
        return { invitation: this.#view(row, actor),
          member: this.#memberView(member) };
      });
  }

  declineInvitation({ tenantId, actor, invitationId, token } = {}) {
    this.#actor(tenantId, actor);
    this.#rateLimit(actor);
    const inv = this.#decidable(tenantId, actor, invitationId, token);
    const ts = this.now().toISOString();
    return this.#mutate(actor, tenantId, "invitation.decline", inv.id,
      {}, () => {
        const row = this.invitations.get(inv.id);
        row.status = "declined";
        row.tokenHash = null;
        row.decidedAt = ts;
        row.updatedAt = ts;
        return this.#view(row, actor);
      });
  }

  // ---- admin actions -------------------------------------------------------
  revokeInvitation({ tenantId, actor, invitationId, reason } = {}) {
    this.#actor(tenantId, actor);
    this.#rateLimit(actor);
    const inv = this.#get(tenantId, invitationId);
    this.#manager(tenantId, actor, inv.institutionId);
    if (inv.status === "revoked")
      return { ...this.#view(inv, actor), duplicate: true };
    if (inv.status !== "pending") fail("INVITATION_CLOSED");
    const ts = this.now().toISOString();
    return this.#mutate(actor, tenantId, "invitation.revoke", inv.id,
      {}, () => {
        const row = this.invitations.get(inv.id);
        row.status = "revoked";
        row.tokenHash = null;
        row.revokedAt = ts;
        row.revokeReason = reason === undefined ? null
          : String(reason).slice(0, 300);
        row.updatedAt = ts;
        return this.#view(row, actor);
      });
  }

  async resendInvitation({ tenantId, actor, invitationId } = {}) {
    this.#actor(tenantId, actor);
    this.#rateLimit(actor);
    const inv = this.#get(tenantId, invitationId);
    this.#manager(tenantId, actor, inv.institutionId);
    if (inv.status === "expired") fail("INVITATION_EXPIRED");
    if (inv.status !== "pending") fail("INVITATION_CLOSED");
    if (inv.resendCount >= MAX_RESENDS) fail("RESEND_LIMIT");
    if (this.now().getTime() - Date.parse(inv.lastSentAt) <
        RESEND_MIN_INTERVAL_MS) fail("RESEND_TOO_SOON");
    this.#checkInstitution(tenantId, inv.institutionId);
    const token = randomBytes(32).toString("base64url");
    const ts = this.now();
    this.#mutate(actor, tenantId, "invitation.resend", inv.id,
      { resendCount: inv.resendCount + 1 }, () => {
        const row = this.invitations.get(inv.id);
        row.tokenHash = hash(token); // old link dies here
        row.resendCount += 1;
        row.lastSentAt = ts.toISOString();
        row.expiresAt = new Date(ts.getTime() + INVITATION_TTL_MS)
          .toISOString();
        row.deliveryStatus = "not_dispatched";
        row.updatedAt = ts.toISOString();
      });
    return this.#dispatch(actor, this.invitations.get(inv.id), token);
  }

  // ---- members ---------------------------------------------------------------
  listMembers({ tenantId, actor, institutionId } = {}) {
    this.#actor(tenantId, actor);
    institutionId = reqId(institutionId);
    const self = [...this.members.values()].some((m) =>
      m.tenantId === tenantId && m.institutionId === institutionId &&
      m.accountId === actor.accountId && m.status !== "ended");
    if (!this.#canReadInstitution(actor, institutionId) && !self)
      fail("FORBIDDEN");
    const rows = [...this.members.values()].filter((m) =>
      m.tenantId === tenantId && m.institutionId === institutionId);
    // A plain member sees only their own row, never the roster.
    const visible = this.#canReadInstitution(actor, institutionId)
      ? rows : rows.filter((m) => m.accountId === actor.accountId);
    return visible.sort((a, b) => a.joinedAt.localeCompare(b.joinedAt))
      .map((m) => this.#memberView(m));
  }

  verifyMemberIdentity({ tenantId, actor, memberId, evidenceRef } = {}) {
    this.#actor(tenantId, actor);
    this.#rateLimit(actor);
    const m = this.members.get(memberId);
    if (!m || m.tenantId !== tenantId) fail("NOT_FOUND");
    this.#manager(tenantId, actor, m.institutionId);
    if (typeof evidenceRef !== "string" || !evidenceRef.trim() ||
        evidenceRef.length > 200) fail("VALIDATION");
    if (m.status === "active")
      return { ...this.#memberView(m), duplicate: true };
    if (m.status !== "pending_verification") fail("INVITATION_CLOSED");
    const ts = this.now().toISOString();
    return this.#mutate(actor, tenantId, "member.identity_verify",
      m.invitationId, { memberId: m.id }, () => {
        const row = this.members.get(m.id);
        row.status = "active";
        row.identityVerifiedAt = ts;
        row.identityEvidenceRef = evidenceRef.trim();
        row.version += 1;
        return this.#memberView(row);
      });
  }

  endMembership({ tenantId, actor, memberId, reason } = {}) {
    this.#actor(tenantId, actor);
    this.#rateLimit(actor);
    const m = this.members.get(memberId);
    if (!m || m.tenantId !== tenantId) fail("NOT_FOUND");
    this.#manager(tenantId, actor, m.institutionId);
    if (m.status === "ended")
      return { ...this.#memberView(m), duplicate: true };
    const ts = this.now().toISOString();
    return this.#mutate(actor, tenantId, "member.end", m.invitationId,
      { memberId: m.id }, () => {
        const row = this.members.get(m.id);
        row.status = "ended";
        row.endedAt = ts;
        row.endReason = reason === undefined ? null
          : String(reason).slice(0, 300);
        row.version += 1;
        return this.#memberView(row);
      });
  }

  auditForInvitation({ tenantId, actor, invitationId } = {}) {
    this.#actor(tenantId, actor);
    const inv = this.#get(tenantId, invitationId);
    if (!actor.isOps && actor.role !== "owner" &&
        !(actor.role === "admin" &&
          actor.institutionId === inv.institutionId)) fail("FORBIDDEN");
    return this.audit.filter((a) => a.tenantId === tenantId &&
      a.invitationId === invitationId).map((a) => structuredClone(a));
  }

  counts({ tenantId, actor, institutionId } = {}) {
    this.#actor(tenantId, actor);
    institutionId = reqId(institutionId);
    if (!this.#canReadInstitution(actor, institutionId))
      fail("FORBIDDEN");
    const invs = [...this.invitations.values()]
      .map((i) => this.#expireIfDue(i))
      .filter((i) => i.tenantId === tenantId &&
        i.institutionId === institutionId);
    const mems = [...this.members.values()].filter((m) =>
      m.tenantId === tenantId && m.institutionId === institutionId);
    const by = (rows, s) => rows.filter((r) => r.status === s).length;
    return { invitations: invs.length, pending: by(invs, "pending"),
      accepted: by(invs, "accepted"), declined: by(invs, "declined"),
      revoked: by(invs, "revoked"), expired: by(invs, "expired"),
      notSentNoProvider: invs.filter((i) =>
        i.deliveryStatus === "not_sent_no_provider").length,
      members: mems.length, activeMembers: by(mems, "active"),
      pendingVerification: by(mems, "pending_verification"),
      endedMembers: by(mems, "ended") };
  }
}
