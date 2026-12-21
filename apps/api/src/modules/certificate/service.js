// Certificate service (steps 276-280): institution certificates for
// school/college/madrasa/university/polytechnic/coaching alike (the
// institution type is data, never a hard-coded shape). NO FAKE
// CERTIFICATE is the central rule: a certificate is issued only from a
// recorded completion, every printed field is a snapshot of that
// completion (issue payloads carry only completionId + templateId),
// and the person who recorded the completion cannot issue it.
// Verification codes are 128-bit random, stored only as SHA-256
// hashes, shown once at issue/rotate. Revocation is permanent and
// visible in public verification; revoking a completion revokes its
// active certificate in the same mutation. Distinct from the learning
// module's own course certificates. In-memory reference store;
// migrations/ mirrors it in PostgreSQL (not yet run live). Actor comes
// from the host session argument only; tenant/role/name/grade in
// caller payloads are never trusted.
import { randomUUID, randomBytes, createHash, timingSafeEqual } from "node:crypto";
import { fail } from "./errors.js";

export const INSTITUTION_TYPES = Object.freeze([
  "school", "college", "madrasa", "university", "polytechnic", "coaching", "custom",
]);
export const SOURCE_TYPES = Object.freeze(["course", "exam"]);
export const CERTIFICATE_STATUSES = Object.freeze(["issued", "revoked"]);
export const PLACEHOLDERS = Object.freeze([
  "studentName", "title", "institutionName", "result",
  "completedOn", "issuedOn", "serial",
]);
const MANAGERS = new Set(["owner", "admin"]);
const RECORDERS = new Set(["owner", "admin", "teacher"]);
const READ_ALL = new Set(["owner", "admin", "staff"]);
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const RATE_LIMIT = 120;
const VERIFY_RATE_LIMIT = 30;
const RATE_WINDOW_MS = 60_000;

const fingerprint = (obj) => createHash("sha256").update(JSON.stringify(obj)).digest("hex");
const codeHash = (code) => createHash("sha256").update(code).digest("hex");
// Crockford-style alphabet without look-alikes; 26 chars ≈ 128 bits.
const CODE_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
function newCode() {
  const bytes = randomBytes(26);
  let raw = "";
  for (const b of bytes) raw += CODE_ALPHABET[b % 32];
  return raw.replace(/(.{4})(?=.)/g, "$1-");
}
const normalizeCode = (v) =>
  typeof v === "string" ? v.toUpperCase().replace(/[^0-9A-Z]/g, "") : "";
const storedCode = (plain) => normalizeCode(plain);
function hashMatches(code, hashHex) {
  const a = Buffer.from(codeHash(storedCode(code)), "hex");
  const b = Buffer.from(hashHex, "hex");
  return a.length === b.length && timingSafeEqual(a, b);
}
const maskName = (name) => {
  const first = String(name).trim().split(/\s+/)[0] ?? "";
  return first ? `${first} ***` : "***";
};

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
function reqDate(v) {
  if (typeof v !== "string" || !DATE_RE.test(v)) fail("VALIDATION");
  const d = new Date(`${v}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== v) fail("VALIDATION");
  return v;
}
function checkPlaceholders(body) {
  for (const m of body.matchAll(/\{([^{}]*)\}/g))
    if (!PLACEHOLDERS.includes(m[1])) fail("VALIDATION");
}
function render(body, values) {
  return body.replace(/\{([^{}]*)\}/g, (_, k) => values[k] ?? "");
}

export class CertificateService {
  constructor({ auditSink = null, now = () => Date.now() } = {}) {
    this.auditSink = auditSink;
    this.now = now;
    this.state = {
      completions: [], templates: [], certificates: [],
      verifications: [], audit: [], idempotency: [], serials: {},
    };
    this.rate = new Map();
  }

  // ---- actor / guards -------------------------------------------------
  actor(actor) {
    if (!actor || typeof actor !== "object") fail("UNAUTHENTICATED");
    const childStudentIds = Array.isArray(actor.childStudentIds)
      ? actor.childStudentIds.filter((x) => typeof x === "string" && ID_RE.test(x))
      : [];
    return {
      tenantId: reqId(actor.tenantId),
      userId: reqId(actor.userId),
      role: reqString(actor.role, 40),
      isOps: actor.isOps === true,
      studentId: optId(actor.studentId),
      childStudentIds,
    };
  }
  checkRate(key, limit) {
    const t = this.now();
    const hits = (this.rate.get(key) ?? []).filter((x) => t - x < RATE_WINDOW_MS);
    if (hits.length >= limit) fail("RATE_LIMITED");
    hits.push(t);
    this.rate.set(key, hits);
  }
  // Every mutation runs against a snapshot: any failure (validation,
  // audit sink, …) restores the whole prior state — no partial writes.
  mutate(a, fn) {
    this.checkRate(`${a.tenantId}:${a.userId}`, RATE_LIMIT);
    const snapshot = structuredClone(this.state);
    try {
      return fn();
    } catch (e) {
      this.state = snapshot;
      throw e;
    }
  }
  audit(a, certificateId, action, detail = {}) {
    const row = {
      id: randomUUID(), tenantId: a.tenantId, certificateId,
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
  requireManager(a) {
    if (a.isOps || !MANAGERS.has(a.role)) fail("FORBIDDEN");
  }
  completion(a, id) {
    const row = this.state.completions.find(
      (c) => c.tenantId === a.tenantId && c.id === reqId(id));
    if (!row) fail("NOT_FOUND");
    return row;
  }
  template(a, id) {
    const row = this.state.templates.find(
      (t) => t.tenantId === a.tenantId && t.id === reqId(id));
    if (!row) fail("NOT_FOUND");
    return row;
  }
  certificate(a, id) {
    const row = this.state.certificates.find(
      (c) => c.tenantId === a.tenantId && c.id === reqId(id));
    if (!row) fail("NOT_FOUND");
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
  today() { return new Date(this.now()).toISOString().slice(0, 10); }

  // ---- views ----------------------------------------------------------
  // The verification code and its hash are in NO view, ever. The plain
  // code exists only in the issue/rotate response.
  certView(c) {
    return {
      id: c.id, serial: c.serial, status: c.status,
      completionId: c.completionId, templateId: c.templateId,
      templateVersion: c.templateVersion, supersedesId: c.supersedesId,
      institutionId: c.institutionId, institutionType: c.institutionType,
      institutionNameBn: c.institutionNameBn, institutionNameEn: c.institutionNameEn,
      studentId: c.studentId,
      studentNameBn: c.studentNameBn, studentNameEn: c.studentNameEn,
      isMinor: c.isMinor, sourceType: c.sourceType, sourceId: c.sourceId,
      titleBn: c.titleBn, titleEn: c.titleEn, resultLabel: c.resultLabel,
      completedOn: c.completedOn, issuedOn: c.issuedOn, expiresOn: c.expiresOn,
      issuedBy: c.issuedBy, revokedOn: c.revokedOn, revokeReason: c.revokeReason,
      renderedBn: c.renderedBn, renderedEn: c.renderedEn, version: c.version,
    };
  }
  completionView(c) {
    return {
      id: c.id, status: c.status, institutionId: c.institutionId,
      institutionType: c.institutionType,
      institutionNameBn: c.institutionNameBn, institutionNameEn: c.institutionNameEn,
      studentId: c.studentId,
      studentNameBn: c.studentNameBn, studentNameEn: c.studentNameEn,
      isMinor: c.isMinor, sourceType: c.sourceType, sourceId: c.sourceId,
      titleBn: c.titleBn, titleEn: c.titleEn, resultLabel: c.resultLabel,
      completedOn: c.completedOn, recordedBy: c.recordedBy,
      revokedOn: c.revokedOn, revokeReason: c.revokeReason, version: c.version,
    };
  }
  templateView(t) {
    return {
      id: t.id, institutionId: t.institutionId,
      nameBn: t.nameBn, nameEn: t.nameEn, bodyBn: t.bodyBn, bodyEn: t.bodyEn,
      validityDays: t.validityDays, active: t.active, version: t.version,
    };
  }
  canSee(a, cert) {
    if (READ_ALL.has(a.role) || a.isOps) return true;
    if (a.role === "student") return a.studentId !== null && cert.studentId === a.studentId;
    if (a.role === "guardian") return a.childStudentIds.includes(cert.studentId);
    return false;
  }

  // ---- templates ------------------------------------------------------
  createTemplate(actor, input = {}) {
    const a = this.actor(actor);
    this.requireManager(a);
    return this.mutate(a, () => {
      const data = {
        institutionId: reqId(input.institutionId),
        nameBn: reqString(input.nameBn, 120),
        nameEn: reqString(input.nameEn, 120),
        bodyBn: reqString(input.bodyBn, 2000),
        bodyEn: reqString(input.bodyEn, 2000),
        validityDays: input.validityDays === undefined || input.validityDays === null
          ? null : input.validityDays,
      };
      checkPlaceholders(data.bodyBn);
      checkPlaceholders(data.bodyEn);
      if (data.validityDays !== null &&
          (!Number.isInteger(data.validityDays) || data.validityDays < 1 || data.validityDays > 36500))
        fail("VALIDATION");
      const token = this.idempotent(a, input.idempotencyKey, data);
      if (token?.duplicate) return token;
      const tpl = {
        id: randomUUID(), tenantId: a.tenantId, ...data,
        active: true, version: 1, createdBy: a.userId,
        createdAt: new Date(this.now()).toISOString(),
      };
      this.state.templates.push(tpl);
      this.audit(a, null, "template.create", { templateId: tpl.id, institutionId: data.institutionId });
      const result = this.templateView(tpl);
      this.rememberIdempotent(a, token, result);
      return result;
    });
  }
  updateTemplate(actor, templateId, input = {}) {
    const a = this.actor(actor);
    this.requireManager(a);
    return this.mutate(a, () => {
      const tpl = this.template(a, templateId);
      if (input.expectedVersion !== undefined && input.expectedVersion !== null &&
          input.expectedVersion !== tpl.version) fail("VERSION_CONFLICT");
      if (input.nameBn !== undefined) tpl.nameBn = reqString(input.nameBn, 120);
      if (input.nameEn !== undefined) tpl.nameEn = reqString(input.nameEn, 120);
      if (input.bodyBn !== undefined) { tpl.bodyBn = reqString(input.bodyBn, 2000); checkPlaceholders(tpl.bodyBn); }
      if (input.bodyEn !== undefined) { tpl.bodyEn = reqString(input.bodyEn, 2000); checkPlaceholders(tpl.bodyEn); }
      if (input.validityDays !== undefined) {
        tpl.validityDays = input.validityDays === null ? null : input.validityDays;
        if (tpl.validityDays !== null &&
            (!Number.isInteger(tpl.validityDays) || tpl.validityDays < 1 || tpl.validityDays > 36500))
          fail("VALIDATION");
      }
      if (input.active !== undefined) {
        if (typeof input.active !== "boolean") fail("VALIDATION");
        tpl.active = input.active;
      }
      tpl.version += 1;
      this.audit(a, null, "template.update", { templateId: tpl.id, version: tpl.version });
      return this.templateView(tpl);
    });
  }
  listTemplates(actor) {
    const a = this.actor(actor);
    if (!READ_ALL.has(a.role) && !a.isOps) fail("FORBIDDEN");
    return this.state.templates
      .filter((t) => t.tenantId === a.tenantId)
      .map((t) => this.templateView(t));
  }

  // ---- completions (the evidence a certificate stands on) -------------
  recordCompletion(actor, input = {}) {
    const a = this.actor(actor);
    if (a.isOps || !RECORDERS.has(a.role)) fail("FORBIDDEN");
    return this.mutate(a, () => {
      const data = {
        institutionId: reqId(input.institutionId),
        institutionType: reqString(input.institutionType, 40),
        institutionNameBn: reqString(input.institutionNameBn, 160),
        institutionNameEn: reqString(input.institutionNameEn, 160),
        studentId: reqId(input.studentId),
        studentNameBn: reqString(input.studentNameBn, 160),
        studentNameEn: reqString(input.studentNameEn, 160),
        isMinor: input.isMinor === true,
        sourceType: reqString(input.sourceType, 20),
        sourceId: reqId(input.sourceId),
        titleBn: reqString(input.titleBn, 200),
        titleEn: reqString(input.titleEn, 200),
        resultLabel: optString(input.resultLabel, 80),
        completedOn: reqDate(input.completedOn),
      };
      if (!INSTITUTION_TYPES.includes(data.institutionType)) fail("VALIDATION");
      if (!SOURCE_TYPES.includes(data.sourceType)) fail("VALIDATION");
      if (typeof input.isMinor !== "boolean") fail("VALIDATION");
      if (data.completedOn > this.today()) fail("VALIDATION");
      const token = this.idempotent(a, input.idempotencyKey, data);
      if (token?.duplicate) return token;
      const clash = this.state.completions.some((c) =>
        c.tenantId === a.tenantId && c.status === "active" &&
        c.sourceType === data.sourceType && c.sourceId === data.sourceId &&
        c.studentId === data.studentId);
      if (clash) fail("DUPLICATE_COMPLETION");
      const row = {
        id: randomUUID(), tenantId: a.tenantId, ...data, status: "active",
        recordedBy: a.userId, revokedOn: null, revokeReason: null, version: 1,
        createdAt: new Date(this.now()).toISOString(),
      };
      this.state.completions.push(row);
      this.audit(a, null, "completion.record",
        { completionId: row.id, sourceType: data.sourceType, sourceId: data.sourceId });
      const result = this.completionView(row);
      this.rememberIdempotent(a, token, result);
      return result;
    });
  }
  revokeCompletion(actor, completionId, input = {}) {
    const a = this.actor(actor);
    this.requireManager(a);
    return this.mutate(a, () => {
      const row = this.completion(a, completionId);
      const reason = optString(input.reason, 500);
      if (!reason) fail("REASON_REQUIRED");
      if (row.status === "revoked") fail("ALREADY_REVOKED");
      row.status = "revoked";
      row.revokedOn = this.today();
      row.revokeReason = reason;
      row.version += 1;
      // The basis is gone, so its active certificate falls with it —
      // same mutation, never a window where a baseless certificate
      // still verifies as valid.
      let certificatesRevoked = 0;
      for (const cert of this.state.certificates) {
        if (cert.completionId === row.id && cert.status === "issued") {
          cert.status = "revoked";
          cert.revokedOn = this.today();
          cert.revokeReason = "completion_revoked";
          cert.version += 1;
          certificatesRevoked += 1;
          this.audit(a, cert.id, "certificate.revoke", { reason: "completion_revoked" });
        }
      }
      this.audit(a, null, "completion.revoke", { completionId: row.id, certificatesRevoked });
      return { ...this.completionView(row), certificatesRevoked };
    });
  }
  correctName(actor, completionId, input = {}) {
    const a = this.actor(actor);
    this.requireManager(a);
    return this.mutate(a, () => {
      const row = this.completion(a, completionId);
      const reason = optString(input.reason, 500);
      if (!reason) fail("REASON_REQUIRED");
      if (row.status === "revoked") fail("COMPLETION_REVOKED");
      const nameBn = reqString(input.studentNameBn, 160);
      const nameEn = reqString(input.studentNameEn, 160);
      if (nameBn === row.studentNameBn && nameEn === row.studentNameEn)
        return { ...this.completionView(row), certificatesRevoked: 0 };
      const previous = { studentNameBn: row.studentNameBn, studentNameEn: row.studentNameEn };
      row.studentNameBn = nameBn;
      row.studentNameEn = nameEn;
      row.version += 1;
      // A certificate already printed with the old name is revoked, not
      // silently edited; reissue carries the corrected name.
      let certificatesRevoked = 0;
      for (const cert of this.state.certificates) {
        if (cert.completionId === row.id && cert.status === "issued") {
          cert.status = "revoked";
          cert.revokedOn = this.today();
          cert.revokeReason = "name_correction";
          cert.version += 1;
          certificatesRevoked += 1;
          this.audit(a, cert.id, "certificate.revoke", { reason: "name_correction" });
        }
      }
      this.audit(a, null, "completion.correct_name",
        { completionId: row.id, previous, certificatesRevoked });
      return { ...this.completionView(row), certificatesRevoked };
    });
  }
  listCompletions(actor) {
    const a = this.actor(actor);
    if (!READ_ALL.has(a.role) && !a.isOps && a.role !== "teacher") fail("FORBIDDEN");
    return this.state.completions
      .filter((c) => c.tenantId === a.tenantId)
      .filter((c) => a.role !== "teacher" || c.recordedBy === a.userId)
      .map((c) => this.completionView(c));
  }

  // ---- issue / revoke / rotate ----------------------------------------
  issue(actor, input = {}) {
    const a = this.actor(actor);
    this.requireManager(a);
    return this.mutate(a, () => {
      // Only references are accepted. Name, grade, institution and
      // dates come from the completion snapshot — there is no path
      // for hand-typed certificate data.
      const completionId = reqId(input.completionId);
      const templateId = reqId(input.templateId);
      const token = this.idempotent(a, input.idempotencyKey, { completionId, templateId });
      if (token?.duplicate) {
        // Replay reflects the certificate's current state (it may have
        // been revoked since), never a stale "issued" snapshot.
        const current = this.state.certificates.find((c) => c.id === token.id);
        return {
          ...(current ? this.certView(current) : token),
          duplicate: true, verificationCode: null,
        };
      }
      const comp = this.completion(a, completionId);
      const tpl = this.template(a, templateId);
      if (comp.status === "revoked") fail("COMPLETION_REVOKED");
      if (tpl.institutionId !== comp.institutionId) fail("INSTITUTION_MISMATCH");
      if (!tpl.active) fail("TEMPLATE_INACTIVE");
      if (comp.recordedBy === a.userId) fail("ISSUER_IS_RECORDER");
      const active = this.state.certificates.find(
        (c) => c.completionId === comp.id && c.status === "issued");
      if (active) fail("DUPLICATE_CERTIFICATE");
      const prior = this.state.certificates
        .filter((c) => c.completionId === comp.id)
        .at(-1) ?? null;
      const year = this.today().slice(0, 4);
      const seqKey = `${a.tenantId}:${year}`;
      const seq = (this.state.serials[seqKey] ?? 0) + 1;
      this.state.serials[seqKey] = seq;
      const serial = `CERT-${year}-${String(seq).padStart(6, "0")}`;
      const issuedOn = this.today();
      const expiresOn = tpl.validityDays === null ? null
        : new Date(this.now() + tpl.validityDays * 86_400_000).toISOString().slice(0, 10);
      const code = newCode();
      const valuesBn = {
        studentName: comp.studentNameBn, title: comp.titleBn,
        institutionName: comp.institutionNameBn,
        result: comp.resultLabel ?? "", completedOn: comp.completedOn,
        issuedOn, serial,
      };
      const valuesEn = {
        studentName: comp.studentNameEn, title: comp.titleEn,
        institutionName: comp.institutionNameEn,
        result: comp.resultLabel ?? "", completedOn: comp.completedOn,
        issuedOn, serial,
      };
      const cert = {
        id: randomUUID(), tenantId: a.tenantId, serial, status: "issued",
        completionId: comp.id, templateId: tpl.id, templateVersion: tpl.version,
        supersedesId: prior ? prior.id : null,
        institutionId: comp.institutionId, institutionType: comp.institutionType,
        institutionNameBn: comp.institutionNameBn,
        institutionNameEn: comp.institutionNameEn,
        studentId: comp.studentId,
        studentNameBn: comp.studentNameBn, studentNameEn: comp.studentNameEn,
        isMinor: comp.isMinor, sourceType: comp.sourceType, sourceId: comp.sourceId,
        titleBn: comp.titleBn, titleEn: comp.titleEn,
        resultLabel: comp.resultLabel, completedOn: comp.completedOn,
        issuedOn, expiresOn, issuedBy: a.userId,
        revokedOn: null, revokeReason: null,
        renderedBn: render(tpl.bodyBn, valuesBn),
        renderedEn: render(tpl.bodyEn, valuesEn),
        codeHash: codeHash(storedCode(code)), version: 1,
        createdAt: new Date(this.now()).toISOString(),
      };
      this.state.certificates.push(cert);
      this.audit(a, cert.id, "certificate.issue",
        { serial, completionId: comp.id, templateId: tpl.id, supersedesId: cert.supersedesId });
      const result = this.certView(cert);
      // The stored idempotent result never contains the code.
      this.rememberIdempotent(a, token, result);
      return { ...result, verificationCode: code };
    });
  }
  revoke(actor, certificateId, input = {}) {
    const a = this.actor(actor);
    this.requireManager(a);
    return this.mutate(a, () => {
      const cert = this.certificate(a, certificateId);
      const reason = optString(input.reason, 500);
      if (!reason) fail("REASON_REQUIRED");
      if (cert.status === "revoked") fail("ALREADY_REVOKED");
      if (input.expectedVersion !== undefined && input.expectedVersion !== null &&
          input.expectedVersion !== cert.version) fail("VERSION_CONFLICT");
      cert.status = "revoked";
      cert.revokedOn = this.today();
      cert.revokeReason = reason;
      cert.version += 1;
      this.audit(a, cert.id, "certificate.revoke", { serial: cert.serial });
      return this.certView(cert);
    });
  }
  rotateCode(actor, certificateId) {
    const a = this.actor(actor);
    return this.mutate(a, () => {
      const cert = this.certificate(a, certificateId);
      const owner = (a.role === "student" && a.studentId === cert.studentId) ||
        (a.role === "guardian" && a.childStudentIds.includes(cert.studentId));
      if (!owner) this.requireManager(a);
      if (cert.status === "revoked") fail("ALREADY_REVOKED");
      const code = newCode();
      cert.codeHash = codeHash(storedCode(code));
      cert.version += 1;
      this.audit(a, cert.id, "certificate.rotate_code", { serial: cert.serial });
      return { id: cert.id, serial: cert.serial, verificationCode: code };
    });
  }

  // ---- public verification --------------------------------------------
  // No actor: anyone holding the code can check authenticity. The
  // answer is minimal — no studentId, no grade, a minor's name masked,
  // and one generic "invalid" that never says which part was wrong.
  // Every attempt is logged by hash + result, never by plain code.
  verify(input = {}, callerKey = "anonymous") {
    this.checkRate(`verify:${String(callerKey).slice(0, 128)}`, VERIFY_RATE_LIMIT);
    const code = normalizeCode(input.code);
    let result = { status: "invalid" };
    let matched = null;
    if (code.length >= 20) {
      matched = this.state.certificates.find((c) => hashMatches(code, c.codeHash)) ?? null;
    }
    if (matched) {
      const name = (n) => (matched.isMinor ? maskName(n) : n);
      const base = {
        serial: matched.serial,
        studentNameBn: name(matched.studentNameBn),
        studentNameEn: name(matched.studentNameEn),
        titleBn: matched.titleBn, titleEn: matched.titleEn,
        institutionNameBn: matched.institutionNameBn,
        institutionNameEn: matched.institutionNameEn,
        issuedOn: matched.issuedOn, expiresOn: matched.expiresOn,
      };
      if (matched.status === "revoked")
        result = { ...base, status: "revoked", revokedOn: matched.revokedOn };
      else if (matched.expiresOn && matched.expiresOn < this.today())
        result = { ...base, status: "expired" };
      else
        result = { ...base, status: "valid" };
    }
    this.state.verifications.push({
      id: randomUUID(),
      tenantId: matched ? matched.tenantId : null,
      certificateId: matched ? matched.id : null,
      codeHash: codeHash(code), result: result.status,
      at: new Date(this.now()).toISOString(),
    });
    return result;
  }

  // ---- reads ----------------------------------------------------------
  getCertificate(actor, certificateId) {
    const a = this.actor(actor);
    const cert = this.certificate(a, certificateId);
    if (!this.canSee(a, cert)) fail("NOT_FOUND");
    return this.certView(cert);
  }
  listCertificates(actor, filter = {}) {
    const a = this.actor(actor);
    return this.state.certificates
      .filter((c) => c.tenantId === a.tenantId)
      .filter((c) => this.canSee(a, c))
      .filter((c) => !filter.status || c.status === filter.status)
      .filter((c) => !filter.institutionId || c.institutionId === filter.institutionId)
      .map((c) => this.certView(c));
  }
  // Honest text rendition with the serial; the verification code is
  // not in it (hash-only storage) and this is not claimed to be a PDF.
  download(actor, certificateId, locale = "bn") {
    const a = this.actor(actor);
    const cert = this.certificate(a, certificateId);
    const owner = (a.role === "student" && a.studentId === cert.studentId) ||
      (a.role === "guardian" && a.childStudentIds.includes(cert.studentId));
    if (!owner && !(MANAGERS.has(a.role) && !a.isOps)) fail("NOT_FOUND");
    const en = locale === "en";
    const lines = [
      en ? cert.institutionNameEn : cert.institutionNameBn,
      en ? cert.renderedEn : cert.renderedBn,
      `${en ? "Serial" : "ক্রমিক"}: ${cert.serial}`,
      `${en ? "Issued" : "ইস্যু"}: ${cert.issuedOn}`,
    ];
    if (cert.expiresOn) lines.push(`${en ? "Expires" : "মেয়াদ শেষ"}: ${cert.expiresOn}`);
    if (cert.status === "revoked")
      lines.push(en ? `REVOKED on ${cert.revokedOn}` : `বাতিল করা হয়েছে: ${cert.revokedOn}`);
    return {
      id: cert.id, serial: cert.serial, status: cert.status,
      format: "text", content: lines.join("\n"),
    };
  }
  auditTrail(actor, certificateId) {
    const a = this.actor(actor);
    const cert = this.certificate(a, certificateId);
    if (!(MANAGERS.has(a.role) && !a.isOps) && !a.isOps) fail("FORBIDDEN");
    return this.state.audit
      .filter((r) => r.certificateId === cert.id)
      .map((r) => ({ id: r.id, actorId: r.actorId, role: r.role, action: r.action, detail: r.detail, at: r.at }));
  }
  counts(actor) {
    const a = this.actor(actor);
    if (!READ_ALL.has(a.role) && !a.isOps) fail("FORBIDDEN");
    const mine = (rows) => rows.filter((r) => r.tenantId === a.tenantId).length;
    const certs = this.state.certificates.filter((c) => c.tenantId === a.tenantId);
    return {
      completions: mine(this.state.completions),
      templates: mine(this.state.templates),
      certificates: certs.length,
      issued: certs.filter((c) => c.status === "issued").length,
      revoked: certs.filter((c) => c.status === "revoked").length,
      verifications: mine(this.state.verifications),
      audit: mine(this.state.audit),
    };
  }
}
