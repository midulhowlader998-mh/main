// ধাপ ৭৯৭–৮০০ প্রমাণের দরজা মূল প্রবাহ। স্মৃতিভিত্তিক রেফারেন্স সেবা:
// উৎপাদনে Map-এর জায়গায় টেবিল বসবে, অবস্থা-যন্ত্র ও অনুমতির নিয়মই
// চুক্তি। মূল নীতি: পৃষ্ঠা খোলা, কোড থাকা, পরীক্ষা পাস বা "success"
// লেখা প্রমাণ নয়। প্রতিটি দাবির পেছনে চলতি সংস্করণের, যাচাই-পোর্টে
// নিশ্চিত প্রমাণ লাগবে; পোর্ট অসংযুক্ত/ব্যর্থ হলে প্রমাণ unverified
// এবং দরজা fail-closed — ভুয়া verified কখনো নয়। যে বানিয়েছে বা
// প্রমাণ জমা দিয়েছে সে নিজে পাস দিতে পারে না (four-eyes)।
import { createHash } from "node:crypto";
import { fail } from "./errors.js";

// ভূমিকা ভাড়াটে-সদস্যপদ থেকে (member/tenant_admin); কর্মী ভূমিকা
// (verifier/qa/super_admin) শুধু staffGrant === true বাঁধা থাকলেই
// কার্যকর, নইলে denied। দেহ থেকে ভূমিকা/grant কখনো আসে না।
export const PROOF_ROLES = Object.freeze([
  "member", "tenant_admin", "verifier", "qa", "super_admin",
]);
export const STAFF_ROLES = Object.freeze(["verifier", "qa", "super_admin"]);
export const GATE_STATES = Object.freeze([
  "open", "blocked", "passed", "conditionally_passed", "withdrawn",
]);
export const EVIDENCE_TYPES = Object.freeze([
  "end_to_end_walk", "live_outcome", "automated_test", "screenshot",
  "log_extract", "count_report", "qa_review", "security_review",
]);
// এগুলো প্রমাণ হিসেবে জমাই নেওয়া হয় না — দাবির পুনরাবৃত্তি মাত্র।
export const NON_PROOF_TYPES = Object.freeze([
  "page_open", "code_exists", "success_message", "test_pass_claim",
]);
// প্রতিটি দরজায় অন্তত একটি আসল-ফলের প্রমাণ আবশ্যিক; শুধু পরীক্ষা
// পাস বা ছবি দিয়ে দরজা সংজ্ঞায়িতই হয় না।
export const OUTCOME_TYPES = Object.freeze(
  ["end_to_end_walk", "live_outcome"]);
export const EVIDENCE_STATES = Object.freeze(
  ["verified", "unverified", "lost", "revoked"]);

const FORBIDDEN_BODY = ["tenantId", "tenant_id", "actorId", "actor_id",
  "role", "staffGrant", "isAdmin", "superAdmin", "status", "state",
  "verified", "passed", "gateOk", "releaseAllowed", "contentHash",
  "hash", "verifierId", "passedBy", "checkedBy", "submittedBy",
  "createdBy", "onBehalfOf", "auditChain", "writesEnabled",
  "killSwitch", "evidencePortBound", "fullProofStillRequired",
  "unproven", "waived", "waiver"];
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const KEY_RE = /^[a-z0-9][a-z0-9-]{2,63}$/;
const VERSION_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const REF_RE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{2,255}$/;
const MARKUP_RE = /<[^>]*>|javascript:|on\w+\s*=|https?:\/\/|www\./i;
const PLACEHOLDER_RE = /\b(todo|tbd|placeholder|lorem ipsum|coming soon)\b|পরে লেখা হবে/i;
const SECRET_RE = /(password\s*[:=]|passwd\s*[:=]|api[_-]?key\s*[:=]|bearer\s+[A-Za-z0-9]|private[_-]?key|-----BEGIN|token\s*[:=])/i;
const isText = (v, min, max) =>
  typeof v === "string" && v.trim().length >= min && v.length <= max
  && !/[\u0000-\u001f]/.test(v);
const digest = (v) => createHash("sha256")
  .update(JSON.stringify(v)).digest("hex");

export class ProofGateService {
  // evidenceVerifierPort: async ({tenantId, gateKey, type,
  // evidenceRef, subjectVersion}) => {verified:true, evidenceRef,
  // subjectVersion, verificationRef} — আসল ব্যবস্থায় প্রমাণের অস্তিত্ব
  // নিশ্চিত করার একমাত্র পথ। অসংযুক্ত (null) হলে সব প্রমাণ
  // unverified/port_unbound থাকে এবং কোনো দরজা পাস হয় না।
  constructor({ writesEnabled = true, killSwitch = null,
    evidenceVerifierPort = null, evidencePortTimeoutMs = 5000,
    maxGatesPerTenant = 1000, maxEvidencePerGate = 200,
    maxAuditRows = 5000 } = {}) {
    this.writesEnabled = writesEnabled;
    this.killSwitch = killSwitch;
    this.evidenceVerifierPort = evidenceVerifierPort;
    this.evidencePortTimeoutMs = evidencePortTimeoutMs;
    this.maxGatesPerTenant = maxGatesPerTenant;
    this.maxEvidencePerGate = maxEvidencePerGate;
    this.maxAuditRows = maxAuditRows;
    this.gates = new Map(); // `${tenantId}\0${gateKey}` -> record
    this.audit = []; this.auditDropped = 0; this.seq = 0;
  }
  #actor(actor) {
    if (!actor || !ID_RE.test(actor.tenantId ?? "")
      || !ID_RE.test(actor.actorId ?? "")
      || !PROOF_ROLES.includes(actor.role)) fail("FORBIDDEN", 403);
    return actor;
  }
  #isStaff(actor) {
    return STAFF_ROLES.includes(actor.role)
      && actor.staffGrant === true;
  }
  #staff(actor, ...roles) {
    this.#actor(actor);
    if (!this.#isStaff(actor) || !roles.includes(actor.role))
      fail("FORBIDDEN", 403);
  }
  #role(actor, ...roles) {
    this.#actor(actor);
    const ok = roles.some((r) => STAFF_ROLES.includes(r)
      ? actor.role === r && this.#isStaff(actor)
      : actor.role === r);
    if (!ok) fail("FORBIDDEN", 403);
  }
  #body(body, allowed) {
    if (!body || typeof body !== "object" || Array.isArray(body))
      fail("VALIDATION");
    for (const f of Object.keys(body))
      if (FORBIDDEN_BODY.includes(f) || !allowed.includes(f))
        fail("FORBIDDEN_FIELD");
    return body;
  }
  #frozen() {
    if (!this.writesEnabled) return true;
    if (this.killSwitch) {
      try { return this.killSwitch.isEnabled("proof_gate") === false; }
      catch { return true; }
    }
    return false;
  }
  #writable() { if (this.#frozen()) fail("MODULE_DISABLED", 503); }
  isFrozen() { return this.#frozen(); }
  evidencePortBound() {
    return typeof this.evidenceVerifierPort === "function";
  }
  #audit(actor, action, targetId, outcome = "ok") {
    this.audit.push({ seq: ++this.seq, tenantId: actor.tenantId,
      actorId: actor.actorId, role: actor.role, action, targetId,
      outcome });
    if (this.audit.length > this.maxAuditRows) {
      const removed = this.audit.length - this.maxAuditRows;
      this.audit.splice(0, removed); this.auditDropped += removed;
    }
  }
  #plain(value, min, max) {
    if (!isText(value, min, max)) fail("VALIDATION");
    if (MARKUP_RE.test(value)) fail("PLAIN_TEXT_ONLY", 422);
    return value.trim();
  }
  #gate(actor, gateKey) {
    // অন্য ভাড়াটের রেকর্ড এই ভাড়াটের কাছে নেই বলেই উত্তর।
    const rec = typeof gateKey === "string"
      ? this.gates.get(`${actor.tenantId}\0${gateKey}`) : undefined;
    if (!rec) fail("NOT_FOUND", 404);
    return rec;
  }
  #requiredTypes(value) {
    if (!Array.isArray(value) || value.length === 0
      || value.length > EVIDENCE_TYPES.length
      || new Set(value).size !== value.length
      || value.some((t) => !EVIDENCE_TYPES.includes(t)))
      fail("DEFINITION_INSUFFICIENT", 422);
    if (!value.some((t) => OUTCOME_TYPES.includes(t)))
      fail("DEFINITION_INSUFFICIENT", 422);
    return [...value];
  }
  #definition(body) {
    // সংজ্ঞার কোনো অংশ ফাঁকা/অতি ছোট হলে সেটি অসম্পূর্ণ সংজ্ঞা;
    // মার্কআপ হলে আলাদা PLAIN_TEXT_ONLY।
    for (const [f, min] of [["titleBn",3],["titleEn",3],["workBn",10],
      ["workEn",10],["outcomeBn",10],["outcomeEn",10],
      ["observedWhereBn",3],["observedWhereEn",3]])
      if (!isText(body[f], min, 1000))
        fail("DEFINITION_INSUFFICIENT", 422);
    const def = {
      titleBn: this.#plain(body.titleBn, 3, 200),
      titleEn: this.#plain(body.titleEn, 3, 200),
      workBn: this.#plain(body.workBn, 10, 1000),
      workEn: this.#plain(body.workEn, 10, 1000),
      outcomeBn: this.#plain(body.outcomeBn, 10, 1000),
      outcomeEn: this.#plain(body.outcomeEn, 10, 1000),
      observedWhereBn: this.#plain(body.observedWhereBn, 3, 500),
      observedWhereEn: this.#plain(body.observedWhereEn, 3, 500),
    };
    for (const v of Object.values(def))
      if (PLACEHOLDER_RE.test(v)) fail("DEFINITION_INSUFFICIENT", 422);
    if (!VERSION_RE.test(body.subjectVersion ?? ""))
      fail("VALIDATION");
    return { ...def, subjectVersion: body.subjectVersion,
      requiredEvidenceTypes: this.#requiredTypes(
        body.requiredEvidenceTypes) };
  }
  // মূল্যায়ন সবসময় চলতি প্রমাণ থেকে আবার হিসাব হয়; সংরক্ষিত
  // "passed" লেখা নিজে প্রমাণ নয়।
  #evaluate(rec) {
    const verified = rec.evidence.filter((e) => e.status === "verified"
      && e.subjectVersion === rec.subjectVersion);
    const covered = [...new Set(verified.map((e) => e.type))];
    const missingTypes = rec.requiredEvidenceTypes
      .filter((t) => !covered.includes(t));
    const unverified = rec.evidence
      .filter((e) => e.status === "unverified")
      .map((e) => ({ evidenceId: e.evidenceId, type: e.type,
        reason: e.verificationReason }));
    const lost = rec.evidence.filter((e) => e.status === "lost")
      .map((e) => ({ evidenceId: e.evidenceId, type: e.type }));
    const unproven = [
      ...missingTypes.map((type) => ({ kind: "missing_type", type })),
      ...unverified.map((e) => ({ kind: "unverified_evidence", ...e })),
      ...lost.map((e) => ({ kind: "lost_evidence", ...e })),
    ];
    const eligible = missingTypes.length === 0
      && verified.length > 0;
    return { eligible, coveredTypes: covered, missingTypes,
      verifiedCount: verified.length,
      evidenceCount: rec.evidence.length, unproven,
      evidencePortBound: this.evidencePortBound() };
  }
  #view(actor, rec) {
    const evaluation = this.#evaluate(rec);
    const submitters = [...new Set(
      rec.evidence.map((e) => e.submittedBy))];
    const releaseAllowed = rec.status === "passed"
      && evaluation.eligible;
    return {
      gateKey: rec.gateKey, status: rec.status,
      titleBn: rec.titleBn, titleEn: rec.titleEn,
      workBn: rec.workBn, workEn: rec.workEn,
      outcomeBn: rec.outcomeBn, outcomeEn: rec.outcomeEn,
      observedWhereBn: rec.observedWhereBn,
      observedWhereEn: rec.observedWhereEn,
      subjectVersion: rec.subjectVersion,
      requiredEvidenceTypes: [...rec.requiredEvidenceTypes],
      createdBy: rec.createdBy, revision: rec.revision,
      evidence: structuredClone(rec.evidence),
      checks: structuredClone(rec.checks),
      evaluation, unproven: evaluation.unproven,
      // শর্তসাপেক্ষ পাস কখনো পূর্ণ পাস বা প্রকাশের প্রমাণ নয়।
      releaseAllowed,
      releaseProven: releaseAllowed,
      fullProofStillRequired: rec.status !== "passed"
        || !evaluation.eligible,
      conditional: rec.conditional
        ? structuredClone(rec.conditional) : null,
      passRecord: rec.passRecord
        ? structuredClone(rec.passRecord) : null,
      blockReason: rec.blockReason,
      canPass: this.#isStaff(actor)
        && ["verifier", "super_admin"].includes(actor.role)
        && evaluation.eligible && !this.#frozen()
        && rec.createdBy !== actor.actorId
        && !submitters.includes(actor.actorId)
        && rec.status !== "passed" && rec.status !== "withdrawn",
      auditChain: false,
    };
  }

  // ---- দাবি/দরজা তৈরি: সংজ্ঞা ছাড়া দরজা নয় ----
  createGate(actor, body = {}) {
    this.#role(actor, "tenant_admin", "qa", "super_admin");
    this.#body(body, ["gateKey", "titleBn", "titleEn", "workBn",
      "workEn", "outcomeBn", "outcomeEn", "observedWhereBn",
      "observedWhereEn", "subjectVersion", "requiredEvidenceTypes"]);
    this.#writable();
    if (!KEY_RE.test(body.gateKey ?? "")) fail("VALIDATION");
    const def = this.#definition(body);
    const key = `${actor.tenantId}\0${body.gateKey}`;
    const existing = this.gates.get(key);
    if (existing) {
      const same = digest({ ...def }) === digest({
        titleBn: existing.titleBn, titleEn: existing.titleEn,
        workBn: existing.workBn, workEn: existing.workEn,
        outcomeBn: existing.outcomeBn, outcomeEn: existing.outcomeEn,
        observedWhereBn: existing.observedWhereBn,
        observedWhereEn: existing.observedWhereEn,
        subjectVersion: existing.subjectVersion,
        requiredEvidenceTypes: existing.requiredEvidenceTypes });
      if (!same) fail("GATE_EXISTS", 409);
      return { ...this.#view(actor, existing), alreadyExists: true };
    }
    const own = [...this.gates.values()]
      .filter((g) => g.tenantId === actor.tenantId).length;
    if (own >= this.maxGatesPerTenant) fail("LIMIT_REACHED", 409);
    const rec = { tenantId: actor.tenantId, gateKey: body.gateKey,
      ...def, status: "open", createdBy: actor.actorId,
      revision: 1, evidence: [], checks: [], passRecord: null,
      conditional: null, blockReason: null, evidenceSeq: 0 };
    this.gates.set(key, rec);
    this.#audit(actor, "proof_gate.created", rec.gateKey);
    return { ...this.#view(actor, rec), alreadyExists: false };
  }
  listGates(actor) {
    this.#actor(actor);
    const gates = [...this.gates.values()]
      .filter((g) => g.tenantId === actor.tenantId)
      .sort((a, b) => a.gateKey.localeCompare(b.gateKey))
      .map((g) => this.#view(actor, g));
    return { gates, total: gates.length,
      passed: gates.filter((g) => g.status === "passed"
        && g.releaseAllowed).length,
      blockedOrOpen: gates.filter((g) => !g.releaseAllowed).length,
      auditChain: false };
  }
  getGate(actor, gateKey) {
    this.#actor(actor);
    return this.#view(actor, this.#gate(actor, gateKey));
  }
  unprovenReport(actor, gateKey) {
    this.#actor(actor);
    const rec = this.#gate(actor, gateKey);
    const view = this.#view(actor, rec);
    return { gateKey: rec.gateKey, status: rec.status,
      unproven: view.unproven, unprovenCount: view.unproven.length,
      missingTypes: view.evaluation.missingTypes,
      releaseAllowed: view.releaseAllowed,
      fullProofStillRequired: view.fullProofStillRequired,
      auditChain: false };
  }
  // প্রকাশ-প্রক্রিয়ার সংযোগবিন্দু: পাস + চলতি মূল্যায়ন দুটোই না
  // হলে প্রকাশ আটকায়। যৌথ সার্ভারে যুক্ত করা সমন্বয়কারীর কাজ।
  releaseCheck(actor, gateKey) {
    this.#actor(actor);
    const rec = this.#gate(actor, gateKey);
    const view = this.#view(actor, rec);
    return { gateKey: rec.gateKey, status: rec.status,
      releaseAllowed: view.releaseAllowed,
      reasons: view.releaseAllowed ? []
        : view.unproven.map((u) => u.kind),
      unprovenCount: view.unproven.length, auditChain: false };
  }

  // ---- প্রমাণ জমা: পোর্ট নিশ্চিত না করলে unverified ----
  async #verifyViaPort(rec, evidence) {
    if (!this.evidencePortBound())
      return { status: "unverified", reason: "port_unbound",
        verificationRef: null };
    let timer;
    try {
      const result = await Promise.race([
        Promise.resolve().then(() => this.evidenceVerifierPort({
          tenantId: rec.tenantId, gateKey: rec.gateKey,
          type: evidence.type, evidenceRef: evidence.evidenceRef,
          subjectVersion: evidence.subjectVersion })),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error("timeout")),
            this.evidencePortTimeoutMs);
        }),
      ]);
      if (!result || result.verified !== true)
        return { status: "unverified", reason: "port_declined",
          verificationRef: null };
      if ((result.evidenceRef !== undefined
          && result.evidenceRef !== evidence.evidenceRef)
        || (result.subjectVersion !== undefined
          && result.subjectVersion !== evidence.subjectVersion))
        return { status: "unverified", reason: "port_mismatch",
          verificationRef: null };
      if (typeof result.verificationRef !== "string"
        || result.verificationRef.trim().length < 3)
        return { status: "unverified", reason: "port_mismatch",
          verificationRef: null };
      return { status: "verified", reason: "port_verified",
        verificationRef: result.verificationRef.slice(0, 255) };
    } catch {
      return { status: "unverified", reason: "port_failed",
        verificationRef: null };
    } finally { clearTimeout(timer); }
  }
  async submitEvidence(actor, gateKey, body = {}) {
    this.#actor(actor);
    this.#body(body, ["type", "subjectVersion", "summaryBn",
      "summaryEn", "evidenceRef"]);
    this.#writable();
    const rec = this.#gate(actor, gateKey);
    if (rec.status === "withdrawn" || rec.status === "passed")
      fail("INVALID_STATE", 409);
    if (NON_PROOF_TYPES.includes(body.type))
      fail("EVIDENCE_INSUFFICIENT", 422);
    if (!EVIDENCE_TYPES.includes(body.type)) fail("VALIDATION");
    if (body.subjectVersion !== rec.subjectVersion)
      fail("STALE_EVIDENCE", 422);
    const summaryBn = this.#plain(body.summaryBn, 10, 1000);
    const summaryEn = this.#plain(body.summaryEn, 10, 1000);
    if (!REF_RE.test(body.evidenceRef ?? "")
      || MARKUP_RE.test(body.evidenceRef)) fail("VALIDATION");
    if (SECRET_RE.test(summaryBn) || SECRET_RE.test(summaryEn)
      || SECRET_RE.test(body.evidenceRef))
      fail("SECRET_IN_EVIDENCE", 422);
    if (PLACEHOLDER_RE.test(summaryBn)
      || PLACEHOLDER_RE.test(summaryEn))
      fail("EVIDENCE_INSUFFICIENT", 422);
    const hash = digest({ type: body.type,
      subjectVersion: body.subjectVersion, summaryBn, summaryEn,
      evidenceRef: body.evidenceRef });
    const prior = rec.evidence.find(
      (e) => e.evidenceRef === body.evidenceRef
        && e.status !== "lost" && e.status !== "revoked");
    if (prior) {
      if (prior.contentHash !== hash)
        fail("EVIDENCE_CONFLICT", 409);
      return { gate: this.#view(actor, rec),
        evidence: structuredClone(prior), alreadySubmitted: true };
    }
    if (rec.evidence.length >= this.maxEvidencePerGate)
      fail("LIMIT_REACHED", 409);
    const evidence = {
      evidenceId: `ev-${++rec.evidenceSeq}`, type: body.type,
      subjectVersion: body.subjectVersion, summaryBn, summaryEn,
      evidenceRef: body.evidenceRef, contentHash: hash,
      submittedBy: actor.actorId, status: "unverified",
      verificationReason: "not_checked", verificationRef: null,
    };
    const verdict = await this.#verifyViaPort(rec, evidence);
    evidence.status = verdict.status;
    evidence.verificationReason = verdict.reason;
    evidence.verificationRef = verdict.verificationRef;
    rec.evidence.push(evidence);
    if (rec.status === "conditionally_passed") {
      // শর্তসাপেক্ষ অবস্থায় নতুন প্রমাণ এলে পূর্ণ যাচাই আবার লাগবে;
      // পুরনো শর্তসাপেক্ষ রেকর্ড ইতিহাসে থাকে, চলতি অবস্থা খোলে।
      rec.status = "open"; rec.conditional = null;
    }
    rec.revision++;
    this.#audit(actor, `proof_gate.evidence_${evidence.status}`,
      `${rec.gateKey}/${evidence.evidenceId}`);
    return { gate: this.#view(actor, rec),
      evidence: structuredClone(evidence), alreadySubmitted: false };
  }
  listEvidence(actor, gateKey) {
    this.#actor(actor);
    const rec = this.#gate(actor, gateKey);
    return { gateKey: rec.gateKey,
      evidence: structuredClone(rec.evidence),
      total: rec.evidence.length,
      verified: rec.evidence
        .filter((e) => e.status === "verified").length,
      unverified: rec.evidence
        .filter((e) => e.status === "unverified").length,
      auditChain: false };
  }
  // প্রমাণ হারালে দরজা আবার খোলে — কড়া করার পথ, বন্ধ অবস্থাতেও চলে।
  markEvidenceLost(actor, gateKey, evidenceId, body = {}) {
    this.#actor(actor);
    this.#body(body, ["reason"]);
    if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED");
    const rec = this.#gate(actor, gateKey);
    const evidence = rec.evidence
      .find((e) => e.evidenceId === evidenceId);
    if (!evidence) fail("NOT_FOUND", 404);
    const allowed = this.#isStaff(actor)
      || evidence.submittedBy === actor.actorId
      || actor.role === "tenant_admin";
    if (!allowed) fail("FORBIDDEN", 403);
    if (evidence.status === "lost")
      return { gate: this.#view(actor, rec), alreadyLost: true };
    evidence.status = "lost";
    evidence.verificationReason = "evidence_lost";
    if (rec.status === "passed"
      || rec.status === "conditionally_passed") {
      rec.status = "blocked"; rec.conditional = null;
      rec.blockReason = "evidence_lost";
    }
    rec.revision++;
    this.#audit(actor, "proof_gate.evidence_lost",
      `${rec.gateKey}/${evidenceId}`);
    return { gate: this.#view(actor, rec), alreadyLost: false };
  }

  // ---- যাচাই, পাস, আটকানো ----
  checkGate(actor, gateKey, body = {}) {
    this.#staff(actor, "qa", "verifier", "super_admin");
    this.#body(body, []);
    const rec = this.#gate(actor, gateKey);
    if (rec.status === "withdrawn") fail("INVALID_STATE", 409);
    const evaluation = this.#evaluate(rec);
    const check = { seq: rec.checks.length + 1,
      checkedBy: actor.actorId, eligible: evaluation.eligible,
      missingTypes: evaluation.missingTypes,
      unprovenCount: evaluation.unproven.length,
      verifiedCount: evaluation.verifiedCount };
    rec.checks.push(check);
    // যাচাই নিজে পাস নয়; অযোগ্য হলে দরজা সৎভাবে blocked।
    if (!evaluation.eligible && rec.status !== "passed")
      rec.status = "blocked";
    if (evaluation.eligible && rec.status === "blocked") {
      rec.status = "open"; rec.blockReason = null;
    }
    rec.revision++;
    this.#audit(actor, evaluation.eligible
      ? "proof_gate.check_eligible" : "proof_gate.check_blocked",
      rec.gateKey, evaluation.eligible ? "ok" : "blocked");
    return { gate: this.#view(actor, rec), check: { ...check } };
  }
  #fourEyes(actor, rec) {
    if (rec.createdBy === actor.actorId
      || rec.evidence.some((e) => e.submittedBy === actor.actorId))
      fail("SELF_VERIFICATION", 403);
  }
  passGate(actor, gateKey, body = {}) {
    this.#staff(actor, "verifier", "super_admin");
    this.#body(body, ["expectedRevision"]);
    this.#writable();
    const rec = this.#gate(actor, gateKey);
    if (rec.status === "passed" && this.#evaluate(rec).eligible)
      return { ...this.#view(actor, rec), alreadyPassed: true };
    if (rec.status === "withdrawn") fail("INVALID_STATE", 409);
    if (body.expectedRevision !== undefined
      && body.expectedRevision !== rec.revision)
      fail("REVISION_CONFLICT", 409);
    this.#fourEyes(actor, rec);
    // পাসের মুহূর্তে আবার মূল্যায়ন: আগের যাচাইয়ের ওপর ভরসা নয়।
    const evaluation = this.#evaluate(rec);
    if (!evaluation.eligible) {
      rec.status = "blocked"; rec.revision++;
      this.#audit(actor, "proof_gate.pass_blocked", rec.gateKey,
        "blocked");
      fail("GATE_BLOCKED", 422, { unproven: evaluation.unproven,
        missingTypes: evaluation.missingTypes });
    }
    rec.status = "passed"; rec.conditional = null;
    rec.blockReason = null;
    rec.passRecord = { passedBy: actor.actorId,
      verifiedCount: evaluation.verifiedCount,
      coveredTypes: evaluation.coveredTypes,
      subjectVersion: rec.subjectVersion };
    rec.revision++;
    this.#audit(actor, "proof_gate.passed", rec.gateKey);
    return { ...this.#view(actor, rec), alreadyPassed: false };
  }
  // জরুরি শর্তসাপেক্ষ পাস: সৎ নথি, পূর্ণ প্রমাণ তবু বাকি, প্রকাশ নয়।
  conditionalPass(actor, gateKey, body = {}) {
    this.#staff(actor, "super_admin");
    this.#body(body, ["reason"]);
    this.#writable();
    if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED");
    const rec = this.#gate(actor, gateKey);
    if (rec.status === "withdrawn" || rec.status === "passed")
      fail("INVALID_STATE", 409);
    this.#fourEyes(actor, rec);
    const evaluation = this.#evaluate(rec);
    if (evaluation.eligible) fail("INVALID_STATE", 409);
    rec.status = "conditionally_passed";
    rec.conditional = { decidedBy: actor.actorId,
      reason: body.reason.trim(),
      unproven: structuredClone(evaluation.unproven),
      fullProofStillRequired: true, releaseProven: false };
    rec.revision++;
    this.#audit(actor, "proof_gate.conditionally_passed", rec.gateKey);
    return this.#view(actor, rec);
  }
  // আটকানো/প্রত্যাহার/কড়া করা বন্ধ অবস্থাতেও চলে; শিথিলের পথই নেই।
  blockGate(actor, gateKey, body = {}) {
    this.#staff(actor, "qa", "verifier", "super_admin");
    this.#body(body, ["reason"]);
    if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED");
    const rec = this.#gate(actor, gateKey);
    if (rec.status === "withdrawn") fail("INVALID_STATE", 409);
    rec.status = "blocked"; rec.conditional = null;
    rec.blockReason = body.reason.trim(); rec.revision++;
    this.#audit(actor, "proof_gate.blocked", rec.gateKey);
    return this.#view(actor, rec);
  }
  revokePass(actor, gateKey, body = {}) {
    this.#staff(actor, "verifier", "super_admin");
    this.#body(body, ["reason"]);
    if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED");
    const rec = this.#gate(actor, gateKey);
    if (rec.status !== "passed"
      && rec.status !== "conditionally_passed")
      fail("INVALID_STATE", 409);
    rec.status = "blocked"; rec.conditional = null;
    rec.blockReason = body.reason.trim(); rec.revision++;
    this.#audit(actor, "proof_gate.pass_revoked", rec.gateKey);
    return this.#view(actor, rec);
  }
  withdrawGate(actor, gateKey, body = {}) {
    this.#actor(actor);
    this.#body(body, ["reason"]);
    if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED");
    const rec = this.#gate(actor, gateKey);
    const allowed = this.#isStaff(actor)
      || (actor.role === "tenant_admin"
        && rec.createdBy === actor.actorId);
    if (!allowed) fail("FORBIDDEN", 403);
    if (rec.status === "withdrawn")
      return { ...this.#view(actor, rec), alreadyWithdrawn: true };
    rec.status = "withdrawn"; rec.conditional = null;
    rec.blockReason = body.reason.trim(); rec.revision++;
    this.#audit(actor, "proof_gate.withdrawn", rec.gateKey);
    return { ...this.#view(actor, rec), alreadyWithdrawn: false };
  }
  // কড়া করা: আবশ্যিক প্রমাণের ধরন শুধু যোগ হয়, কখনো বাদ নয়।
  // পাস করা দরজা কড়া হলে আবার মূল্যায়নে পড়ে blocked হতে পারে।
  tightenGate(actor, gateKey, body = {}) {
    this.#staff(actor, "qa", "verifier", "super_admin");
    this.#body(body, ["addRequiredEvidenceTypes",
      "expectedRevision"]);
    const rec = this.#gate(actor, gateKey);
    if (rec.status === "withdrawn") fail("INVALID_STATE", 409);
    if (body.expectedRevision !== undefined
      && body.expectedRevision !== rec.revision)
      fail("REVISION_CONFLICT", 409);
    const add = body.addRequiredEvidenceTypes;
    if (!Array.isArray(add) || add.length === 0
      || add.some((t) => !EVIDENCE_TYPES.includes(t)))
      fail("VALIDATION");
    const merged = [...new Set(
      [...rec.requiredEvidenceTypes, ...add])];
    if (merged.length === rec.requiredEvidenceTypes.length)
      return { ...this.#view(actor, rec), alreadyTight: true };
    rec.requiredEvidenceTypes = merged;
    if (rec.status === "passed"
      && !this.#evaluate(rec).eligible) {
      rec.status = "blocked"; rec.blockReason = "gate_tightened";
    }
    if (rec.status === "conditionally_passed") {
      rec.status = "blocked"; rec.conditional = null;
      rec.blockReason = "gate_tightened";
    }
    rec.revision++;
    this.#audit(actor, "proof_gate.tightened", rec.gateKey);
    return { ...this.#view(actor, rec), alreadyTight: false };
  }

  screenData(actor, gateKey = null) {
    this.#actor(actor);
    const list = this.listGates(actor);
    const gate = gateKey ? this.getGate(actor, gateKey)
      : (list.gates[0] ?? null);
    return { role: actor.role, actorId: actor.actorId,
      isStaff: this.#isStaff(actor), gates: list.gates, gate,
      writesFrozen: this.#frozen(),
      evidencePortBound: this.evidencePortBound(),
      auditChain: false };
  }
  auditTrail(actor) {
    this.#staff(actor, "super_admin");
    return { entries: structuredClone(this.audit),
      total: this.audit.length, auditDropped: this.auditDropped,
      auditChain: false };
  }
  stats(actor) {
    this.#staff(actor, "super_admin");
    const own = [...this.gates.values()]
      .filter((g) => g.tenantId === actor.tenantId);
    const byStatus = {};
    for (const s of GATE_STATES) byStatus[s] = 0;
    for (const g of own) byStatus[g.status]++;
    const evidence = own.flatMap((g) => g.evidence);
    return { gates: own.length, byStatus,
      releaseAllowed: own.filter((g) => g.status === "passed"
        && this.#evaluate(g).eligible).length,
      evidence: evidence.length,
      verifiedEvidence: evidence
        .filter((e) => e.status === "verified").length,
      unverifiedEvidence: evidence
        .filter((e) => e.status === "unverified").length,
      evidencePortBound: this.evidencePortBound(),
      writesFrozen: this.#frozen(), auditChain: false,
      customers: 0, revenue: 0, pilot: 0 };
  }
}
