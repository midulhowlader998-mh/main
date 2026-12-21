// Identity verification (steps 201-205): subject identity claims for
// institution / teacher / student / guardian / staff, reviewed by a
// human reviewer. There is NO automated KYC provider wired: the
// provider path is honestly blocked (503) until the host supplies a
// real kycPort, and even then a provider signal never approves a
// case by itself — a reviewer decision is always required. This
// module issues no government ID, builds no biometric matching, and
// never marks anyone trusted without a recorded decision.
//
// Ports (host-supplied; absence is an honest 503, never fake success):
//   accountPort.getAccountStatus(accountId) -> "active"|"closed"|...
//   auditPort.record(event)                  -> required pre-mutation
//   kycPort.check({caseId, subjectType, documentTypes}) -> signal
//   filePort.serve({documentRef, grantId})   -> document bytes handle
// Document bytes live in the files module; here only opaque refs +
// metadata are kept, and refs never leave this module in any view.
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { fail } from "./errors.js";

export const POLICY_VERSION = "identity-verification-v1";
export const SUBJECT_TYPES = Object.freeze(
  ["institution", "teacher", "student", "guardian", "staff"]);
// Required document types per subject (Architect decision, step 201).
export const REQUIRED_DOCUMENTS = Object.freeze({
  institution: Object.freeze(["registration_certificate", "trade_licence"]),
  teacher: Object.freeze(["national_id", "education_certificate"]),
  student: Object.freeze(["birth_certificate", "guardian_id"]),
  guardian: Object.freeze(["national_id"]),
  staff: Object.freeze(["national_id", "appointment_letter"]),
});
export const DOCUMENT_TYPES = Object.freeze([...new Set(
  Object.values(REQUIRED_DOCUMENTS).flat())]);
export const REASON_CODES = Object.freeze({
  document_unclear: { bn: "নথি অস্পষ্ট — পরিষ্কার ছবি আবার দিন",
    en: "document is unclear; upload a clearer copy" },
  document_mismatch: { bn: "নথির তথ্য আবেদনের সঙ্গে মেলে না",
    en: "document details do not match the application" },
  document_expired: { bn: "নথির মেয়াদ শেষ",
    en: "document has expired" },
  wrong_document: { bn: "ভুল নথি দেওয়া হয়েছে",
    en: "the wrong document was submitted" },
  suspected_forgery: { bn: "নথির সত্যতা নিয়ে সন্দেহ আছে",
    en: "document authenticity is in doubt" },
  other: { bn: "অন্য কারণ — বিস্তারিত দেখুন",
    en: "other reason; see details" },
});
export const MAX_DOCUMENT_BYTES = 10 * 1024 * 1024;
export const MIN_DOCUMENT_BYTES = 1024;
export const CASE_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const GRANT_TTL_MS = 5 * 60 * 1000;
const REVIEWER_ROLES = ["identity_reviewer", "tenant_admin",
  "platform_admin"];
const ACTIVE = ["submitted", "under_review"];
// Magic-byte prefixes (hex) per accepted content type. Anything else
// (executables, HTML/SVG script carriers, archives) is refused.
const MAGIC = {
  "image/jpeg": ["ffd8ff"],
  "image/png": ["89504e47"],
  "image/webp": ["52494646"], // RIFF; WEBP tag checked separately
  "application/pdf": ["25504446"], // %PDF
};
const EXTENSIONS = {
  "image/jpeg": [".jpg", ".jpeg"], "image/png": [".png"],
  "image/webp": [".webp"], "application/pdf": [".pdf"],
};

const sha256 = (s) => createHash("sha256").update(s).digest("hex");
const isId = (v) => typeof v === "string" && v.length >= 1
  && v.length <= 128 && !/[\s/\\]/.test(v);

function requireActor(actor) {
  if (!actor || !isId(actor.accountId) || !isId(actor.tenantId)
      || !Array.isArray(actor.roles)) fail("UNAUTHENTICATED");
  return actor;
}
const isReviewer = (a) => a.roles.some((r) => REVIEWER_ROLES.includes(r));
const isPlatform = (a) => a.roles.includes("platform_admin");

function validateDocument(doc, subjectType) {
  if (!doc || typeof doc !== "object") fail("VALIDATION_FAILED");
  if (!DOCUMENT_TYPES.includes(doc.documentType)
      || !REQUIRED_DOCUMENTS[subjectType].includes(doc.documentType)) {
    fail("VALIDATION_FAILED", { field: "documentType" });
  }
  if (!isId(doc.fileRef)) fail("VALIDATION_FAILED", { field: "fileRef" });
  if (!Object.hasOwn(MAGIC, doc.contentType)) {
    fail("DOCUMENT_TYPE_NOT_ALLOWED", { field: "contentType" });
  }
  if (!Number.isInteger(doc.sizeBytes)
      || doc.sizeBytes < MIN_DOCUMENT_BYTES) {
    fail("VALIDATION_FAILED", { field: "sizeBytes" });
  }
  if (doc.sizeBytes > MAX_DOCUMENT_BYTES) fail("DOCUMENT_TOO_LARGE");
  if (typeof doc.checksumSha256 !== "string"
      || !/^[a-f0-9]{64}$/.test(doc.checksumSha256)) {
    fail("VALIDATION_FAILED", { field: "checksumSha256" });
  }
  // Interrupted/partial uploads are never accepted as evidence.
  if (doc.uploadComplete !== true) {
    fail("VALIDATION_FAILED", { field: "uploadComplete" });
  }
  const name = typeof doc.fileName === "string"
    ? doc.fileName.toLowerCase() : "";
  const exts = EXTENSIONS[doc.contentType];
  if (!exts.some((e) => name.endsWith(e))
      || (name.match(/\./g) ?? []).length !== 1) {
    fail("DOCUMENT_CONTENT_MISMATCH", { field: "fileName" });
  }
  const head = typeof doc.headerHex === "string"
    ? doc.headerHex.toLowerCase() : "";
  if (!MAGIC[doc.contentType].some((m) => head.startsWith(m))
      || (doc.contentType === "image/webp"
          && head.slice(16, 24) !== "57454250")) {
    fail("DOCUMENT_CONTENT_MISMATCH", { field: "headerHex" });
  }
  if (doc.capturedVia !== undefined
      && !["upload", "mobile_camera"].includes(doc.capturedVia)) {
    fail("VALIDATION_FAILED", { field: "capturedVia" });
  }
  return {
    id: randomUUID(), documentType: doc.documentType,
    fileRef: doc.fileRef, contentType: doc.contentType,
    sizeBytes: doc.sizeBytes, checksumSha256: doc.checksumSha256,
    capturedVia: doc.capturedVia ?? "upload", superseded: false,
  };
}

function validateDocumentSet(documents, subjectType) {
  if (!Array.isArray(documents) || documents.length === 0
      || documents.length > 8) fail("DOCUMENTS_INCOMPLETE");
  const docs = documents.map((d) => validateDocument(d, subjectType));
  const types = docs.map((d) => d.documentType);
  if (new Set(types).size !== types.length) {
    fail("VALIDATION_FAILED", { field: "documents" });
  }
  const missing = REQUIRED_DOCUMENTS[subjectType]
    .filter((t) => !types.includes(t));
  if (missing.length) fail("DOCUMENTS_INCOMPLETE", { missing });
  const refs = docs.map((d) => d.fileRef);
  if (new Set(refs).size !== refs.length) {
    fail("VALIDATION_FAILED", { field: "fileRef" });
  }
  return docs;
}

export function createVerificationService({
  accountPort = null, auditPort = null, kycPort = null,
  filePort = null, now = () => Date.now(),
  submitLimitPerHour = 10, decisionLimitPerHour = 120,
} = {}) {
  const cases = new Map();       // id -> case record
  const grants = new Map();      // grantId -> grant record (hashed token)
  const idempotency = new Map(); // actorId:key -> {hash, caseId}
  const buckets = new Map();     // actorId:kind -> timestamps[]

  function rateLimit(actor, kind, limit) {
    const key = `${actor.accountId}:${kind}`;
    const cutoff = now() - 60 * 60 * 1000;
    const hits = (buckets.get(key) ?? []).filter((t) => t > cutoff);
    if (hits.length >= limit) fail("RATE_LIMITED");
    hits.push(now()); buckets.set(key, hits);
  }

  async function audit(event) {
    if (!auditPort || typeof auditPort.record !== "function") {
      fail("AUDIT_NOT_CONFIGURED");
    }
    try { await auditPort.record(event); }
    catch { fail("AUDIT_UNAVAILABLE"); }
  }

  async function requireActiveAccount(accountId) {
    if (!accountPort
        || typeof accountPort.getAccountStatus !== "function") {
      fail("ACCOUNT_CHECK_NOT_CONFIGURED");
    }
    let status;
    try { status = await accountPort.getAccountStatus(accountId); }
    catch { fail("ACCOUNT_CHECK_NOT_CONFIGURED"); }
    if (status !== "active") fail("ACCOUNT_CLOSED");
  }

  function expireIfStale(record) {
    if (ACTIVE.includes(record.status)
        && now() - record.updatedAt > CASE_TTL_MS) {
      record.status = "expired"; record.version += 1;
      record.updatedAt = now();
      return true;
    }
    return false;
  }

  // Visibility: owner, or reviewer of the same tenant, or platform
  // admin. Everyone else gets CASE_NOT_FOUND — existence is not leaked
  // across tenants or to other applicants.
  function visibleCase(actor, caseId) {
    const record = cases.get(caseId);
    if (!record) fail("CASE_NOT_FOUND");
    expireIfStale(record);
    const owner = record.applicantId === actor.accountId
      && record.tenantId === actor.tenantId;
    const reviewer = isReviewer(actor)
      && (record.tenantId === actor.tenantId || isPlatform(actor));
    if (!owner && !reviewer) fail("CASE_NOT_FOUND");
    return { record, owner, reviewer };
  }

  function documentView(doc) {
    // No fileRef, no full checksum: nothing here is a usable link.
    return { id: doc.id, documentType: doc.documentType,
      contentType: doc.contentType, sizeBytes: doc.sizeBytes,
      capturedVia: doc.capturedVia,
      checksumPrefix: doc.checksumSha256.slice(0, 12),
      superseded: doc.superseded };
  }

  function caseView(record, { reviewer }) {
    const last = record.decisions.at(-1) ?? null;
    return {
      id: record.id, subjectType: record.subjectType,
      status: record.status, policyVersion: record.policyVersion,
      version: record.version, submissionCount: record.submissionCount,
      requiredDocuments: [...REQUIRED_DOCUMENTS[record.subjectType]],
      documents: record.documents.filter((d) => !d.superseded)
        .map(documentView),
      // Applicant sees the reason in both languages, never reviewer id.
      lastDecision: last ? {
        decision: last.decision, decidedAt: last.decidedAt,
        reasonCode: last.reasonCode,
        reason: last.reasonCode ? REASON_CODES[last.reasonCode] : null,
        reasonDetail: last.reasonDetail,
        ...(reviewer ? { decidedBy: last.decidedBy } : {}),
      } : null,
      decisionCount: record.decisions.length,
      providerSignal: record.providerSignal
        ? { result: record.providerSignal.result,
            checkedAt: record.providerSignal.checkedAt } : null,
      kycProviderConfigured: Boolean(kycPort),
      createdAt: record.createdAt, updatedAt: record.updatedAt,
    };
  }

  async function submitCase(actor, input = {}) {
    requireActor(actor);
    rateLimit(actor, "submit", submitLimitPerHour);
    const { subjectType, subjectId, documents,
            idempotencyKey = null } = input;
    if (!SUBJECT_TYPES.includes(subjectType)) {
      fail("VALIDATION_FAILED", { field: "subjectType" });
    }
    if (!isId(subjectId)) fail("VALIDATION_FAILED", { field: "subjectId" });
    // Self, or tenant/platform admin on behalf (institution, staff).
    // An approved case for one subject type grants no other role.
    if (subjectId !== actor.accountId
        && !actor.roles.includes("tenant_admin") && !isPlatform(actor)) {
      fail("FORBIDDEN");
    }
    const docs = validateDocumentSet(documents, subjectType);
    const payloadHash = sha256(JSON.stringify({
      subjectType, subjectId,
      docs: docs.map((d) => [d.documentType, d.checksumSha256]),
    }));
    if (idempotencyKey !== null) {
      if (!isId(idempotencyKey)) {
        fail("VALIDATION_FAILED", { field: "idempotencyKey" });
      }
      const prior = idempotency.get(`${actor.accountId}:${idempotencyKey}`);
      if (prior) {
        if (prior.hash !== payloadHash) fail("IDEMPOTENCY_CONFLICT");
        const existing = cases.get(prior.caseId);
        return caseView(existing, { reviewer: false });
      }
    }
    for (const record of cases.values()) {
      expireIfStale(record);
      if (record.tenantId === actor.tenantId
          && record.subjectType === subjectType
          && record.subjectId === subjectId
          && ACTIVE.includes(record.status)) {
        fail("DUPLICATE_ACTIVE_CASE", { caseId: record.id });
      }
    }
    await requireActiveAccount(
      subjectType === "institution" ? actor.accountId : subjectId);
    const record = {
      id: randomUUID(), tenantId: actor.tenantId,
      applicantId: actor.accountId, subjectType, subjectId,
      status: "submitted", policyVersion: POLICY_VERSION, version: 1,
      submissionCount: 1, documents: docs, decisions: [],
      providerSignal: null, createdAt: now(), updatedAt: now(),
    };
    await audit({ type: "verification.submitted", caseId: record.id,
      tenantId: record.tenantId, actorId: actor.accountId,
      subjectType, at: now() });
    cases.set(record.id, record);
    if (idempotencyKey !== null) {
      idempotency.set(`${actor.accountId}:${idempotencyKey}`,
        { hash: payloadHash, caseId: record.id });
    }
    return caseView(record, { reviewer: false });
  }

  function getCase(actor, caseId) {
    requireActor(actor);
    const { record, reviewer } = visibleCase(actor, caseId);
    return caseView(record, { reviewer: reviewer && !(
      record.applicantId === actor.accountId) });
  }

  function listQueue(actor, { status = "submitted", limit = 20 } = {}) {
    requireActor(actor);
    if (!isReviewer(actor)) fail("FORBIDDEN");
    if (![...ACTIVE, "approved", "rejected"].includes(status)) {
      fail("VALIDATION_FAILED", { field: "status" });
    }
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
      fail("VALIDATION_FAILED", { field: "limit" });
    }
    const rows = [...cases.values()]
      .filter((r) => { expireIfStale(r); return r.status === status
        && (r.tenantId === actor.tenantId || isPlatform(actor)); })
      .sort((a, b) => a.createdAt - b.createdAt)
      .slice(0, limit)
      .map((r) => ({ id: r.id, subjectType: r.subjectType,
        status: r.status, submissionCount: r.submissionCount,
        documentCount: r.documents.filter((d) => !d.superseded).length,
        createdAt: r.createdAt }));
    return { cases: rows, count: rows.length,
      kycProviderConfigured: Boolean(kycPort) };
  }

  async function claimCase(actor, caseId, expectedVersion) {
    requireActor(actor);
    const { record } = visibleCase(actor, caseId);
    if (!isReviewer(actor)) fail("FORBIDDEN");
    if (record.applicantId === actor.accountId
        || record.subjectId === actor.accountId) {
      fail("SELF_REVIEW_FORBIDDEN");
    }
    if (record.status === "expired") fail("CASE_EXPIRED");
    if (!ACTIVE.includes(record.status)) fail("CASE_ALREADY_DECIDED");
    if (expectedVersion !== record.version) fail("VERSION_CONFLICT");
    await audit({ type: "verification.claimed", caseId: record.id,
      tenantId: record.tenantId, actorId: actor.accountId, at: now() });
    record.status = "under_review"; record.version += 1;
    record.updatedAt = now();
    return caseView(record, { reviewer: true });
  }

  async function decideCase(actor, caseId, input = {}) {
    requireActor(actor);
    rateLimit(actor, "decision", decisionLimitPerHour);
    const { record } = visibleCase(actor, caseId);
    if (!isReviewer(actor)) fail("FORBIDDEN");
    if (record.applicantId === actor.accountId
        || record.subjectId === actor.accountId) {
      fail("SELF_REVIEW_FORBIDDEN");
    }
    const { decision, reasonCode = null, reasonDetail = null,
            expectedVersion } = input;
    if (!["approve", "reject", "request_resubmission"]
        .includes(decision)) {
      fail("VALIDATION_FAILED", { field: "decision" });
    }
    if (decision !== "approve") {
      if (!reasonCode || !Object.hasOwn(REASON_CODES, reasonCode)) {
        fail("REASON_REQUIRED");
      }
      if (reasonCode === "other"
          && (typeof reasonDetail !== "string"
              || reasonDetail.trim().length < 10)) {
        fail("REASON_REQUIRED");
      }
    }
    if (reasonDetail !== null && (typeof reasonDetail !== "string"
        || reasonDetail.length > 1000
        || /(password|secret|token)\s*[:=]/i.test(reasonDetail))) {
      fail("VALIDATION_FAILED", { field: "reasonDetail" });
    }
    if (record.status === "expired") fail("CASE_EXPIRED");
    if (!ACTIVE.includes(record.status)) fail("CASE_ALREADY_DECIDED");
    // Two reviewers at once: only the version holder decides.
    if (expectedVersion !== record.version) fail("VERSION_CONFLICT");
    // Dangling case of a deleted/closed account never gets approved;
    // it is withdrawn honestly instead.
    try {
      await requireActiveAccount(record.subjectType === "institution"
        ? record.applicantId : record.subjectId);
    } catch (e) {
      if (e.code === "ACCOUNT_CLOSED") {
        await audit({ type: "verification.withdrawn_account_closed",
          caseId: record.id, tenantId: record.tenantId,
          actorId: actor.accountId, at: now() });
        record.status = "withdrawn"; record.version += 1;
        record.updatedAt = now();
      }
      throw e;
    }
    const entry = { id: randomUUID(), decision,
      reasonCode: decision === "approve" ? null : reasonCode,
      reasonDetail: decision === "approve" ? null : reasonDetail,
      decidedBy: actor.accountId, decidedAt: now(),
      submissionCount: record.submissionCount };
    await audit({ type: `verification.${decision}`, caseId: record.id,
      tenantId: record.tenantId, actorId: actor.accountId,
      reasonCode: entry.reasonCode, at: now() });
    record.decisions.push(entry); // append-only; history preserved
    record.status = decision === "approve" ? "approved" : "rejected";
    record.version += 1; record.updatedAt = now();
    return caseView(record, { reviewer: true });
  }

  async function resubmitCase(actor, caseId, input = {}) {
    requireActor(actor);
    rateLimit(actor, "submit", submitLimitPerHour);
    const { record, owner } = visibleCase(actor, caseId);
    if (!owner) fail("FORBIDDEN");
    if (record.status === "approved") fail("CASE_LOCKED");
    if (record.status !== "rejected") fail("CASE_NOT_RESUBMITTABLE");
    if (input.expectedVersion !== record.version) {
      fail("VERSION_CONFLICT");
    }
    const docs = validateDocumentSet(input.documents,
      record.subjectType);
    await requireActiveAccount(record.subjectType === "institution"
      ? record.applicantId : record.subjectId);
    await audit({ type: "verification.resubmitted", caseId: record.id,
      tenantId: record.tenantId, actorId: actor.accountId, at: now() });
    for (const doc of record.documents) doc.superseded = true;
    record.documents.push(...docs);
    record.status = "submitted"; record.submissionCount += 1;
    record.providerSignal = null;
    record.version += 1; record.updatedAt = now();
    return caseView(record, { reviewer: false });
  }

  // Automated KYC: blocked honestly without a real provider. With one,
  // the signal is recorded for the reviewer; it never approves alone.
  async function requestProviderCheck(actor, caseId) {
    requireActor(actor);
    const { record } = visibleCase(actor, caseId);
    if (!isReviewer(actor)) fail("FORBIDDEN");
    if (!ACTIVE.includes(record.status)) fail("CASE_ALREADY_DECIDED");
    if (!kycPort || typeof kycPort.check !== "function") {
      fail("KYC_PROVIDER_NOT_CONFIGURED");
    }
    let signal;
    try {
      signal = await kycPort.check({ caseId: record.id,
        subjectType: record.subjectType,
        documentTypes: record.documents.filter((d) => !d.superseded)
          .map((d) => d.documentType) });
    } catch { fail("KYC_PROVIDER_UNAVAILABLE"); }
    if (!signal || !["match", "no_match", "inconclusive"]
        .includes(signal.result)) {
      fail("KYC_PROVIDER_UNAVAILABLE");
    }
    await audit({ type: "verification.provider_checked",
      caseId: record.id, tenantId: record.tenantId,
      actorId: actor.accountId, result: signal.result, at: now() });
    record.providerSignal = { result: signal.result, checkedAt: now() };
    record.updatedAt = now();
    return caseView(record, { reviewer: true });
  }

  // Short-lived, single-use, actor-bound document access. The raw
  // fileRef is never returned; bytes come only through filePort.
  async function issueDocumentAccess(actor, caseId, documentId) {
    requireActor(actor);
    const { record, owner, reviewer } = visibleCase(actor, caseId);
    if (!owner && !reviewer) fail("CASE_NOT_FOUND");
    const doc = record.documents.find((d) => d.id === documentId
      && !d.superseded);
    if (!doc) fail("DOCUMENT_NOT_FOUND");
    if (!filePort || typeof filePort.serve !== "function") {
      fail("FILE_ACCESS_NOT_CONFIGURED");
    }
    const token = randomBytes(32).toString("hex");
    const grant = { id: randomUUID(), caseId: record.id,
      documentId: doc.id, actorId: actor.accountId,
      tokenHash: sha256(token), expiresAt: now() + GRANT_TTL_MS,
      used: false };
    await audit({ type: "verification.document_access_issued",
      caseId: record.id, tenantId: record.tenantId,
      actorId: actor.accountId, documentId: doc.id, at: now() });
    grants.set(grant.id, grant);
    return { grantId: grant.id, token, expiresAt: grant.expiresAt };
  }

  async function redeemDocumentAccess(actor, grantId, token) {
    requireActor(actor);
    const grant = grants.get(grantId);
    if (!grant || grant.actorId !== actor.accountId || grant.used
        || now() > grant.expiresAt
        || typeof token !== "string"
        || sha256(token) !== grant.tokenHash) {
      fail("DOCUMENT_NOT_FOUND");
    }
    const { record } = visibleCase(actor, grant.caseId);
    const doc = record.documents.find((d) => d.id === grant.documentId
      && !d.superseded);
    if (!doc) fail("DOCUMENT_NOT_FOUND");
    if (!filePort || typeof filePort.serve !== "function") {
      fail("FILE_ACCESS_NOT_CONFIGURED");
    }
    grant.used = true;
    const served = await filePort.serve(
      { documentRef: doc.fileRef, grantId: grant.id });
    return { documentId: doc.id, contentType: doc.contentType, served };
  }

  function counts(actor) {
    requireActor(actor);
    if (!isReviewer(actor)) fail("FORBIDDEN");
    const rows = [...cases.values()].filter((r) =>
      r.tenantId === actor.tenantId || isPlatform(actor));
    const by = (s) => rows.filter((r) => r.status === s).length;
    return { total: rows.length, submitted: by("submitted"),
      underReview: by("under_review"), approved: by("approved"),
      rejected: by("rejected"), withdrawn: by("withdrawn"),
      expired: by("expired"),
      decisions: rows.reduce((n, r) => n + r.decisions.length, 0),
      kycProviderConfigured: Boolean(kycPort) };
  }

  return { submitCase, getCase, listQueue, claimCase, decideCase,
    resubmitCase, requestProviderCheck, issueDocumentAccess,
    redeemDocumentAccess, counts };
}
