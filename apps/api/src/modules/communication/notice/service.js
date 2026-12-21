// Notice service (steps 256-260): institution notices with a
// server-resolved target audience (all / role / class / section),
// draft -> publish -> withdraw, urgent marking, attachments by
// verified file reference, and read receipts. In-memory reference
// store; migrations/ mirrors it in PostgreSQL (not yet run live).
// Actor comes from the host session argument only; tenant, role or
// status in caller payloads are never trusted. Class/section claims
// on the actor are host-bound membership (for a guardian, the child's
// classes/sections; for a teacher, the classes they teach).
//
// Child safety: teachers/staff may only draft; publishing always
// needs an owner/admin, and a teacher/staff draft can never be
// published by its own author account. There is no automated content
// classifier here and none is claimed — the human review gate plus
// the attachment allowlist are the controls.
import { randomUUID, createHash } from "node:crypto";
import { fail } from "./errors.js";

export const NOTICE_STATUSES = Object.freeze(
  ["draft", "published", "withdrawn", "discarded"]);
export const AUDIENCE_KINDS = Object.freeze(
  ["all", "role", "class", "section"]);
export const AUDIENCE_ROLES = Object.freeze(
  ["owner", "admin", "staff", "teacher", "student", "guardian"]);
export const PRIORITIES = Object.freeze(["normal", "urgent"]);
// Executables, HTML and SVG (script-bearing) are deliberately absent.
export const ATTACHMENT_MIME = Object.freeze({
  "application/pdf": [".pdf"],
  "image/png": [".png"],
  "image/jpeg": [".jpg", ".jpeg"],
  "image/webp": [".webp"],
  "text/plain": [".txt"],
});
export const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024;
export const MAX_ATTACHMENTS = 5;
export const MAX_AUDIENCES = 20;

const MANAGERS = new Set(["owner", "admin"]);
const AUTHORS = new Set(["owner", "admin", "staff", "teacher"]);
const CLASS_ROLE_FILTERS = new Set(["teacher", "student", "guardian"]);
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const RATE_LIMIT = 120; // mutations per actor per minute
const RATE_WINDOW_MS = 60_000;
const YEAR_MS = 366 * 24 * 3600 * 1000;

const fingerprint = (obj) =>
  createHash("sha256").update(JSON.stringify(obj)).digest("hex");

function cleanText(v, max, { collapse = true } = {}) {
  if (typeof v !== "string") fail("VALIDATION");
  // Control characters other than tab/newline are never legitimate.
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(v))
    fail("VALIDATION");
  const t = collapse ? v.trim().replace(/\s+/g, " ")
    : v.replace(/\r\n?/g, "\n").trim();
  if (!t || t.length > max) fail("VALIDATION");
  return t;
}
function optText(v, max, opts) {
  if (v === undefined || v === null || v === "") return null;
  return cleanText(v, max, opts);
}
function optId(v) {
  if (v === undefined || v === null) return null;
  if (typeof v !== "string" || !ID_RE.test(v)) fail("VALIDATION");
  return v;
}
function reqId(v) {
  const id = optId(v);
  if (!id) fail("VALIDATION");
  return id;
}

// One audience descriptor. Shape is strict: a field that does not
// belong to the kind is rejected, so a payload cannot smuggle a
// wider target inside a narrower-looking one.
export function cleanAudience(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    fail("VALIDATION");
  const kind = raw.kind;
  if (!AUDIENCE_KINDS.includes(kind)) fail("VALIDATION");
  const role = raw.role ?? null;
  const classId = optId(raw.classId);
  const sectionId = optId(raw.sectionId);
  if (kind === "all") {
    if (role || classId || sectionId) fail("VALIDATION");
    return { kind, role: null, classId: null, sectionId: null };
  }
  if (kind === "role") {
    if (!AUDIENCE_ROLES.includes(role) || classId || sectionId)
      fail("VALIDATION");
    return { kind, role, classId: null, sectionId: null };
  }
  if (!classId) fail("VALIDATION");
  if (role !== null && !CLASS_ROLE_FILTERS.has(role)) fail("VALIDATION");
  if (kind === "class") {
    if (sectionId) fail("VALIDATION");
    return { kind, role, classId, sectionId: null };
  }
  if (!sectionId) fail("VALIDATION");
  return { kind, role, classId, sectionId };
}

export function cleanAudiences(raw) {
  if (!Array.isArray(raw) || raw.length < 1 ||
      raw.length > MAX_AUDIENCES) fail("VALIDATION");
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    const a = cleanAudience(item);
    const key = JSON.stringify(a);
    if (!seen.has(key)) { seen.add(key); out.push(a); }
  }
  // "all" already covers everything; narrower rows would be dead
  // weight that misleads reviewers about the real reach.
  if (out.some((a) => a.kind === "all"))
    return [{ kind: "all", role: null, classId: null, sectionId: null }];
  return out;
}

// Server-side audience resolution: does this host-session actor fall
// inside this descriptor? The client never expands the audience.
export function audienceMatches(actor, audience) {
  const classIds = new Set(Array.isArray(actor?.classIds)
    ? actor.classIds : []);
  const sectionIds = new Set(Array.isArray(actor?.sectionIds)
    ? actor.sectionIds : []);
  switch (audience.kind) {
    case "all": return true;
    case "role": return actor?.role === audience.role;
    case "class":
      return classIds.has(audience.classId) &&
        (!audience.role || actor?.role === audience.role);
    case "section":
      return sectionIds.has(audience.sectionId) &&
        (!audience.role || actor?.role === audience.role);
    default: return false;
  }
}

export function cleanAttachment(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    fail("VALIDATION");
  const fileId = reqId(raw.fileId);
  const name = cleanText(raw.name, 160);
  // No path separators or leading dot: the name is a label, never a path.
  if (/[/\\]/.test(name) || name.startsWith(".")) fail("VALIDATION");
  const mime = raw.mime;
  if (!Object.hasOwn(ATTACHMENT_MIME, mime)) fail("ATTACHMENT_TYPE");
  const lower = name.toLowerCase();
  if (!ATTACHMENT_MIME[mime].some((ext) => lower.endsWith(ext)))
    fail("ATTACHMENT_TYPE");
  if (!Number.isInteger(raw.sizeBytes) || raw.sizeBytes < 1)
    fail("VALIDATION");
  if (raw.sizeBytes > MAX_ATTACHMENT_BYTES) fail("ATTACHMENT_TOO_LARGE");
  return { fileId, name, mime, sizeBytes: raw.sizeBytes };
}

export function cleanAttachments(raw) {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw) || raw.length > MAX_ATTACHMENTS)
    fail("VALIDATION");
  const out = raw.map(cleanAttachment);
  if (new Set(out.map((a) => a.fileId)).size !== out.length)
    fail("VALIDATION");
  return out;
}

export class NoticeService {
  // auditSink(entry) optional host port; if it throws, the mutation
  // is rolled back (AUDIT_UNAVAILABLE).
  // audienceChecker({tenantId, institutionId, audience}) optional
  // host port proving a class/section still exists; without it that
  // existence check is honestly not performed (coordinator binds it).
  // attachmentChecker({tenantId, institutionId, attachment}) optional
  // host port proving the file exists, belongs to this tenant and
  // passed file verification; without it only the metadata allowlist
  // above is enforced — no scan is claimed.
  constructor({ now = () => new Date(), auditSink = null,
    audienceChecker = null, attachmentChecker = null } = {}) {
    this.now = now;
    this.auditSink = auditSink;
    this.audienceChecker = audienceChecker;
    this.attachmentChecker = attachmentChecker;
    this.notices = new Map();
    this.audiences = new Map(); // noticeId -> [audience]
    this.attachments = new Map(); // noticeId -> [attachment]
    this.reads = new Map(); // `${noticeId}:${accountId}` -> read
    this.notifications = []; // outbox intents, status pending
    this.audit = [];
    this.idempotency = new Map();
    this.rate = new Map();
  }

  // ---- actor / permission helpers ------------------------------------
  #actor(tenantId, actor) {
    if (!actor || typeof actor.accountId !== "string" || !actor.accountId)
      fail("UNAUTHENTICATED");
    if (!tenantId || actor.tenantId !== tenantId) fail("NOT_FOUND");
    return actor;
  }
  #manager(tenantId, actor) {
    this.#actor(tenantId, actor);
    if (actor.isOps || !MANAGERS.has(actor.role)) fail("FORBIDDEN");
    return actor;
  }
  #rateLimit(actor) {
    const t = this.now().getTime();
    const hits = (this.rate.get(actor.accountId) ?? []).filter(
      (x) => t - x < RATE_WINDOW_MS);
    if (hits.length >= RATE_LIMIT) fail("RATE_LIMITED");
    hits.push(t);
    this.rate.set(actor.accountId, hits);
  }
  #notice(tenantId, noticeId) {
    const n = this.notices.get(noticeId);
    if (!n || n.tenantId !== tenantId) fail("NOT_FOUND");
    return n;
  }
  #isManagerView(actor) {
    return Boolean(actor.isOps) || MANAGERS.has(actor.role);
  }
  #expired(notice) {
    return Boolean(notice.expiresAt) &&
      this.now().getTime() >= Date.parse(notice.expiresAt);
  }
  #inAudience(actor, notice) {
    return (this.audiences.get(notice.id) ?? [])
      .some((a) => audienceMatches(actor, a));
  }

  // Who may target what. Owner/admin: anything. Staff: no
  // institution-wide or leadership audiences. Teacher: only their
  // own classes/sections, never institution-wide — a teacher notice
  // can never become a mass message by widening the payload.
  #checkAudienceScope(actor, audiences) {
    if (MANAGERS.has(actor.role)) return;
    for (const a of audiences) {
      if (actor.role === "staff") {
        if (a.kind === "all" ||
            (a.kind === "role" && ["owner", "admin", "staff"].includes(a.role)))
          fail("AUDIENCE_FORBIDDEN");
      } else if (actor.role === "teacher") {
        const classIds = new Set(Array.isArray(actor.classIds)
          ? actor.classIds : []);
        const sectionIds = new Set(Array.isArray(actor.sectionIds)
          ? actor.sectionIds : []);
        const own = (a.kind === "class" && classIds.has(a.classId)) ||
          (a.kind === "section" && sectionIds.has(a.sectionId) &&
            classIds.has(a.classId));
        if (!own) fail("AUDIENCE_FORBIDDEN");
      } else {
        fail("FORBIDDEN");
      }
    }
  }

  #checkPorts(notice, audiences, attachments) {
    if (this.audienceChecker) {
      for (const audience of audiences) {
        if (audience.kind !== "class" && audience.kind !== "section")
          continue;
        const ok = this.audienceChecker({
          tenantId: notice.tenantId, institutionId: notice.institutionId,
          audience: structuredClone(audience) });
        if (!ok) fail("AUDIENCE_NOT_FOUND");
      }
    }
    if (this.attachmentChecker) {
      for (const attachment of attachments) {
        const ok = this.attachmentChecker({
          tenantId: notice.tenantId, institutionId: notice.institutionId,
          attachment: structuredClone(attachment) });
        if (!ok) fail("ATTACHMENT_NOT_FOUND");
      }
    }
  }

  #cleanContent(input, actor, existing = null) {
    const titleBn = optText(input.titleBn ?? existing?.titleBn, 200);
    const titleEn = optText(input.titleEn ?? existing?.titleEn, 200);
    const bodyBn = optText(input.bodyBn ?? existing?.bodyBn, 10000,
      { collapse: false });
    const bodyEn = optText(input.bodyEn ?? existing?.bodyEn, 10000,
      { collapse: false });
    // At least one complete language; a title without a body (or the
    // reverse) in both languages is an empty notice.
    if (!((titleBn && bodyBn) || (titleEn && bodyEn)))
      fail("VALIDATION");
    const priority = input.priority ?? existing?.priority ?? "normal";
    if (!PRIORITIES.includes(priority)) fail("VALIDATION");
    if (priority === "urgent" && !MANAGERS.has(actor.role))
      fail("AUDIENCE_FORBIDDEN");
    let expiresAt = input.expiresAt === undefined
      ? (existing?.expiresAt ?? null) : input.expiresAt;
    if (expiresAt !== null) {
      if (typeof expiresAt !== "string" ||
          Number.isNaN(Date.parse(expiresAt))) fail("VALIDATION");
      const t = Date.parse(expiresAt);
      if (t <= this.now().getTime() || t - this.now().getTime() > YEAR_MS)
        fail("VALIDATION");
      expiresAt = new Date(t).toISOString();
    }
    return { titleBn, titleEn, bodyBn, bodyEn, priority, expiresAt };
  }

  // Role-scoped view. Audience members never see the full target
  // list (other classes are not their business) nor anyone's read
  // state; read counts go to the author and managers only.
  #view(actor, notice) {
    const manager = this.#isManagerView(actor);
    const author = actor.accountId === notice.createdBy;
    const base = structuredClone(notice);
    delete base.withdrawReason;
    if (manager) base.withdrawReason = notice.withdrawReason;
    const view = { ...base,
      audiences: manager || author || actor.role === "teacher" ||
          actor.role === "staff"
        ? structuredClone(this.audiences.get(notice.id) ?? []) : [],
      attachments: structuredClone(
        this.attachments.get(notice.id) ?? []),
      expired: this.#expired(notice),
      isRead: this.reads.has(`${notice.id}:${actor.accountId}`) };
    if (manager || author) {
      view.readCount = [...this.reads.values()]
        .filter((r) => r.noticeId === notice.id).length;
    }
    return view;
  }

  #visible(actor, notice) {
    if (this.#isManagerView(actor)) return true;
    if (actor.accountId === notice.createdBy)
      return notice.status !== "discarded";
    return notice.status === "published" && !this.#expired(notice) &&
      this.#inAudience(actor, notice);
  }
  #getVisible(tenantId, actor, noticeId) {
    this.#actor(tenantId, actor);
    const notice = this.#notice(tenantId, noticeId);
    if (!this.#visible(actor, notice)) fail("NOT_FOUND");
    return notice;
  }

  // Mutation wrapper: snapshot, apply, audit; audit failure rolls back.
  #mutate(actor, tenantId, action, noticeId, detail, apply) {
    const snap = {
      notices: structuredClone(this.notices),
      audiences: structuredClone(this.audiences),
      attachments: structuredClone(this.attachments),
      reads: structuredClone(this.reads),
      notifications: structuredClone(this.notifications),
      idempotency: structuredClone(this.idempotency),
      auditLen: this.audit.length,
    };
    const result = apply();
    const entry = {
      id: randomUUID(), tenantId, actorId: actor.accountId, action,
      noticeId: noticeId ?? null, detail, at: this.now().toISOString(),
    };
    try {
      if (this.auditSink) this.auditSink(structuredClone(entry));
    } catch {
      this.notices = snap.notices; this.audiences = snap.audiences;
      this.attachments = snap.attachments; this.reads = snap.reads;
      this.notifications = snap.notifications;
      this.idempotency = snap.idempotency;
      this.audit.length = snap.auditLen;
      fail("AUDIT_UNAVAILABLE");
    }
    this.audit.push(entry);
    return result;
  }

  #touch(notice, patch = {}) {
    const next = { ...notice, ...patch, version: notice.version + 1,
      updatedAt: this.now().toISOString() };
    this.notices.set(notice.id, next);
    return next;
  }

  // ---- core flow (step 257) -------------------------------------------
  createNotice(input = {}) {
    const { tenantId, actor } = input;
    this.#actor(tenantId, actor);
    if (actor.isOps || !AUTHORS.has(actor.role)) fail("FORBIDDEN");
    this.#rateLimit(actor);
    const content = this.#cleanContent(input, actor);
    const audiences = cleanAudiences(input.audiences);
    this.#checkAudienceScope(actor, audiences);
    const attachments = cleanAttachments(input.attachments);
    const clean = {
      institutionId: reqId(input.institutionId), ...content,
      audiences, attachments,
    };
    const probe = { tenantId, institutionId: clean.institutionId };
    this.#checkPorts(probe, audiences, attachments);
    const key = optId(input.idempotencyKey);
    if (key) {
      const seen = this.idempotency.get(`${tenantId}:notice:${key}`);
      if (seen) {
        if (seen.fp !== fingerprint(clean))
          fail("IDEMPOTENCY_CONFLICT");
        const existing = this.notices.get(seen.noticeId);
        return { ...this.#view(actor, existing), duplicate: true };
      }
    }
    const ts = this.now().toISOString();
    const notice = { id: randomUUID(), tenantId,
      institutionId: clean.institutionId,
      titleBn: content.titleBn, titleEn: content.titleEn,
      bodyBn: content.bodyBn, bodyEn: content.bodyEn,
      priority: content.priority, expiresAt: content.expiresAt,
      status: "draft", version: 1, createdBy: actor.accountId,
      authorRole: actor.role, publishedBy: null, publishedAt: null,
      withdrawnBy: null, withdrawnAt: null, withdrawReason: null,
      createdAt: ts, updatedAt: ts };
    return this.#mutate(actor, tenantId, "notice.create", notice.id,
      { priority: notice.priority, audienceKinds:
          audiences.map((a) => a.kind),
        attachmentCount: attachments.length }, () => {
        this.notices.set(notice.id, notice);
        this.audiences.set(notice.id, audiences);
        this.attachments.set(notice.id, attachments);
        if (key) this.idempotency.set(`${tenantId}:notice:${key}`,
          { fp: fingerprint(clean), noticeId: notice.id });
        return this.#view(actor, notice);
      });
  }

  getNotice({ tenantId, actor, noticeId } = {}) {
    return this.#view(actor, this.#getVisible(tenantId, actor, noticeId));
  }

  listNotices({ tenantId, actor, institutionId, status,
    limit, offset } = {}) {
    this.#actor(tenantId, actor);
    if (status !== undefined && !NOTICE_STATUSES.includes(status))
      fail("VALIDATION");
    const lim = limit === undefined ? 50 : limit;
    const off = offset === undefined ? 0 : offset;
    if (!Number.isInteger(lim) || lim < 1 || lim > 100 ||
        !Number.isInteger(off) || off < 0) fail("VALIDATION");
    const inst = institutionId === undefined ? null : reqId(institutionId);
    const items = [...this.notices.values()]
      .filter((n) => n.tenantId === tenantId &&
        (!inst || n.institutionId === inst) &&
        this.#visible(actor, n) &&
        (status === undefined
          ? n.status !== "discarded" : n.status === status))
      .sort((a, b) =>
        (b.priority === "urgent") - (a.priority === "urgent") ||
        String(b.publishedAt ?? b.createdAt)
          .localeCompare(String(a.publishedAt ?? a.createdAt)) ||
        a.id.localeCompare(b.id));
    return { items: items.slice(off, off + lim)
        .map((n) => this.#view(actor, n)),
      total: items.length, limit: lim, offset: off };
  }

  updateNotice(input = {}) {
    const { tenantId, actor, noticeId } = input;
    this.#actor(tenantId, actor);
    if (actor.isOps) fail("FORBIDDEN");
    this.#rateLimit(actor);
    const notice = this.#notice(tenantId, noticeId);
    if (!MANAGERS.has(actor.role) &&
        actor.accountId !== notice.createdBy) fail("NOT_FOUND");
    if (input.expectedVersion !== undefined &&
        input.expectedVersion !== notice.version)
      fail("VERSION_CONFLICT");
    // Published text is what people already read; it never changes
    // under them. Withdraw and issue a new notice instead.
    if (notice.status !== "draft") fail("NOTICE_NOT_DRAFT");
    const content = this.#cleanContent(input, actor, notice);
    const audiences = input.audiences === undefined
      ? this.audiences.get(notice.id) : cleanAudiences(input.audiences);
    this.#checkAudienceScope(actor, audiences);
    const attachments = input.attachments === undefined
      ? this.attachments.get(notice.id)
      : cleanAttachments(input.attachments);
    this.#checkPorts(notice, audiences, attachments);
    return this.#mutate(actor, tenantId, "notice.update", notice.id,
      { priority: content.priority }, () => {
        this.audiences.set(notice.id, audiences);
        this.attachments.set(notice.id, attachments);
        return this.#view(actor, this.#touch(notice, content));
      });
  }

  publishNotice(input = {}) {
    const { tenantId, actor, noticeId } = input;
    this.#manager(tenantId, actor);
    this.#rateLimit(actor);
    const notice = this.#notice(tenantId, noticeId);
    if (input.expectedVersion !== undefined &&
        input.expectedVersion !== notice.version)
      fail("VERSION_CONFLICT");
    if (notice.status === "published")
      fail("NOTICE_ALREADY_PUBLISHED");
    if (notice.status !== "draft") fail("NOTICE_NOT_DRAFT");
    // Responsible review: a teacher/staff draft is published by an
    // owner/admin who is not the author account.
    if (!MANAGERS.has(notice.authorRole) &&
        actor.accountId === notice.createdBy)
      fail("REVIEW_REQUIRED");
    if (this.#expired(notice)) fail("NOTICE_EXPIRED");
    const audiences = this.audiences.get(notice.id) ?? [];
    if (!audiences.length) fail("VALIDATION");
    // Re-check at publish: the target class may have been deleted
    // or the attachment unverified since the draft was written.
    this.#checkPorts(notice, audiences,
      this.attachments.get(notice.id) ?? []);
    const ts = this.now().toISOString();
    return this.#mutate(actor, tenantId, "notice.publish", notice.id,
      { priority: notice.priority, audienceKinds:
          audiences.map((a) => a.kind) }, () => {
        const next = this.#touch(notice, { status: "published",
          publishedBy: actor.accountId, publishedAt: ts });
        // Outbox intent only — delivery is the host's job and is
        // never claimed sent here.
        this.notifications.push({ id: randomUUID(), tenantId,
          noticeId: notice.id, kind: "notice.published",
          priority: notice.priority, status: "pending",
          audiences: structuredClone(audiences), createdAt: ts });
        return this.#view(actor, next);
      });
  }

  withdrawNotice(input = {}) {
    const { tenantId, actor, noticeId } = input;
    this.#manager(tenantId, actor);
    this.#rateLimit(actor);
    const notice = this.#notice(tenantId, noticeId);
    if (input.expectedVersion !== undefined &&
        input.expectedVersion !== notice.version)
      fail("VERSION_CONFLICT");
    if (notice.status !== "published") fail("NOTICE_NOT_PUBLISHED");
    const reason = optText(input.reason, 300);
    const ts = this.now().toISOString();
    return this.#mutate(actor, tenantId, "notice.withdraw", notice.id,
      {}, () => this.#view(actor, this.#touch(notice,
        { status: "withdrawn", withdrawnBy: actor.accountId,
          withdrawnAt: ts, withdrawReason: reason })));
  }

  discardNotice(input = {}) {
    const { tenantId, actor, noticeId } = input;
    this.#actor(tenantId, actor);
    if (actor.isOps) fail("FORBIDDEN");
    this.#rateLimit(actor);
    const notice = this.#notice(tenantId, noticeId);
    if (!MANAGERS.has(actor.role) &&
        actor.accountId !== notice.createdBy) fail("NOT_FOUND");
    if (notice.status !== "draft") fail("NOTICE_NOT_DRAFT");
    return this.#mutate(actor, tenantId, "notice.discard", notice.id,
      {}, () => this.#view(actor,
        this.#touch(notice, { status: "discarded" })));
  }

  // Read receipt: only someone actually in the audience can mark
  // read (a manager peeking at a student notice does not inflate
  // the count), and marking twice is one row.
  markRead(input = {}) {
    const { tenantId, actor, noticeId } = input;
    this.#actor(tenantId, actor);
    this.#rateLimit(actor);
    const notice = this.#notice(tenantId, noticeId);
    if (notice.status !== "published" || this.#expired(notice) ||
        !this.#inAudience(actor, notice)) fail("NOT_FOUND");
    const key = `${notice.id}:${actor.accountId}`;
    const existing = this.reads.get(key);
    if (existing) return { noticeId: notice.id, readAt: existing.readAt,
      duplicate: true };
    const read = { id: randomUUID(), tenantId, noticeId: notice.id,
      accountId: actor.accountId, role: actor.role ?? null,
      readAt: this.now().toISOString() };
    return this.#mutate(actor, tenantId, "notice.read", notice.id, {},
      () => {
        this.reads.set(key, read);
        return { noticeId: notice.id, readAt: read.readAt,
          duplicate: false };
      });
  }

  // Aggregate for author + managers; the individual list (who read)
  // is manager/ops only — a teacher does not get per-student
  // surveillance of their own notice.
  readStats({ tenantId, actor, noticeId } = {}) {
    this.#actor(tenantId, actor);
    const notice = this.#notice(tenantId, noticeId);
    if (!this.#isManagerView(actor) &&
        actor.accountId !== notice.createdBy) fail("NOT_FOUND");
    const rows = [...this.reads.values()]
      .filter((r) => r.noticeId === notice.id);
    const byRole = {};
    for (const r of rows) byRole[r.role ?? "unknown"] =
      (byRole[r.role ?? "unknown"] ?? 0) + 1;
    return { noticeId: notice.id, readCount: rows.length, byRole };
  }

  listReads({ tenantId, actor, noticeId } = {}) {
    this.#actor(tenantId, actor);
    const notice = this.#notice(tenantId, noticeId);
    if (!this.#isManagerView(actor)) fail("FORBIDDEN");
    return { items: [...this.reads.values()]
      .filter((r) => r.noticeId === notice.id)
      .sort((a, b) => a.readAt.localeCompare(b.readAt))
      .map((r) => structuredClone(r)) };
  }

  listNotifications({ tenantId, actor, noticeId } = {}) {
    this.#actor(tenantId, actor);
    const notice = this.#notice(tenantId, noticeId);
    if (!this.#isManagerView(actor)) fail("FORBIDDEN");
    return { items: structuredClone(this.notifications
      .filter((n) => n.noticeId === notice.id)) };
  }

  auditForNotice({ tenantId, actor, noticeId } = {}) {
    this.#actor(tenantId, actor);
    const notice = this.#notice(tenantId, noticeId);
    if (!this.#isManagerView(actor)) fail("FORBIDDEN");
    return { items: structuredClone(this.audit
      .filter((e) => e.noticeId === notice.id)) };
  }

  counts({ tenantId, actor } = {}) {
    this.#actor(tenantId, actor);
    if (!this.#isManagerView(actor)) fail("FORBIDDEN");
    const mine = [...this.notices.values()]
      .filter((n) => n.tenantId === tenantId);
    const byStatus = {};
    for (const n of mine) byStatus[n.status] =
      (byStatus[n.status] ?? 0) + 1;
    const ids = new Set(mine.map((n) => n.id));
    return {
      notices: mine.length, byStatus,
      audiences: [...ids].reduce((s, id) =>
        s + (this.audiences.get(id)?.length ?? 0), 0),
      attachments: [...ids].reduce((s, id) =>
        s + (this.attachments.get(id)?.length ?? 0), 0),
      reads: [...this.reads.values()]
        .filter((r) => r.tenantId === tenantId).length,
      pendingNotifications: this.notifications.filter(
        (n) => n.tenantId === tenantId && n.status === "pending").length,
    };
  }
}
