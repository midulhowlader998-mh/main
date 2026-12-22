// ধাপ ৮৪৭–৮৫০ নথি মিলন মূল প্রবাহ। স্মৃতিভিত্তিক রেফারেন্স সেবা:
// উৎপাদনে Map-এর জায়গায় টেবিল বসবে, অবস্থা-যন্ত্র ও অনুমতির নিয়মই
// চুক্তি। মূল নীতি: কোড, পর্দা ও লিখিত নথির অমিল খুঁজে একটিকে সত্য
// ধরে বাকি ঠিক করা। দাবি সংগ্রহ → সত্য-পোর্টে (কোড/API তালিকা/পর্দা
// তালিকা) মিলানো → অমিল লেখা → সংশোধন → পুনঃযাচাই। পোর্ট অসংযুক্ত
// বা ব্যর্থ হলে দাবি unknown/unverified — ভুয়া মিল কখনো নয়। নথি
// মিলেছে মানে প্রতিটি দাবি যাচাই হয়েছে; নমুনা দেখে পুরো নথিকে
// সঠিক বলা যায় না। পুরোনো নথি/ইতিহাস মোছার পথ নেই। নথিতে গোপন
// মান পেলে তা ত্রুটি (অমিল) হিসেবে লেখা হয়, মান সংরক্ষণ/ফেরত নয়।
import { createHash } from "node:crypto";
import { fail } from "./errors.js";

// ভূমিকা ভাড়াটে-সদস্যপদ থেকে (member/tenant_admin = মডিউলের
// দায়িত্বপ্রাপ্ত); কর্মী ভূমিকা (doc_keeper/qa/super_admin) শুধু
// staffGrant === true বাঁধা থাকলেই কার্যকর, নইলে denied।
export const RECON_ROLES = Object.freeze([
  "member", "tenant_admin", "doc_keeper", "qa", "super_admin",
]);
export const STAFF_ROLES = Object.freeze(
  ["doc_keeper", "qa", "super_admin"]);
export const DOC_STATES = Object.freeze(
  ["open", "blocked", "reconciled", "withdrawn"]);
export const CLAIM_KINDS = Object.freeze([
  "api_route", "screen", "table", "feature", "limit", "behavior",
  "link", "bilingual_meaning",
]);
export const CLAIM_STATES = Object.freeze(
  ["unverified", "unknown", "matched", "mismatch"]);
export const MISMATCH_CATEGORIES = Object.freeze([
  "stale_api_description", "broken_link", "bn_en_meaning_mismatch",
  "screen_mismatch", "schema_mismatch", "claim_mismatch",
  "secret_in_doc",
]);
export const TRUTH_SOURCES = Object.freeze(
  ["code", "screen", "document"]);
const CATEGORY_BY_KIND = {
  api_route: "stale_api_description", link: "broken_link",
  bilingual_meaning: "bn_en_meaning_mismatch",
  screen: "screen_mismatch", table: "schema_mismatch",
};

const FORBIDDEN_BODY = ["tenantId", "tenant_id", "actorId", "actor_id",
  "role", "staffGrant", "isAdmin", "superAdmin", "status", "state",
  "matched", "verified", "reconciled", "contentHash", "hash",
  "verifiedBy", "checkedBy", "collectedBy", "correctedBy",
  "reverifiedBy", "createdBy", "onBehalfOf", "auditChain",
  "writesEnabled", "killSwitch", "truthPortBound", "actualRef",
  "verificationRef", "secretValue", "waived", "waiver"];
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const KEY_RE = /^[a-z0-9][a-z0-9-]{2,63}$/;
const VERSION_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const REF_RE = /^[^\s<>]{2,255}$/;
const MARKUP_RE = /<[^>]*>|javascript:|on\w+\s*=/i;
const SECRET_RE = /(password\s*[:=]|passwd\s*[:=]|api[_-]?key\s*[:=]|secret\s*[:=]|bearer\s+[A-Za-z0-9._-]{8,}|private[_-]?key|-----BEGIN|token\s*[:=]|ghp_[A-Za-z0-9]{10,}|sk-[A-Za-z0-9]{16,})/i;
const isText = (v, min, max) =>
  typeof v === "string" && v.trim().length >= min && v.length <= max
  && !/[\u0000-\u001f]/.test(v);
const digest = (v) => createHash("sha256")
  .update(JSON.stringify(v)).digest("hex");
const REDACTED_BN = "[গোপন মান সরানো হয়েছে — মূল লেখা সংরক্ষণ করা হয়নি]";
const REDACTED_EN = "[secret value removed — original text was not stored]";

export class DocumentReconciliationService {
  // truthPort: async ({tenantId, docKey, claimId, kind, expectedRef})
  //   => {found:boolean, actualRef, verificationRef, source}
  // আসল কোড/API তালিকা/পর্দা তালিকায় দাবির সত্য যাচাইয়ের একমাত্র
  // পথ। অসংযুক্ত (null) হলে সব দাবি unknown/port_unbound থাকে এবং
  // কোনো নথি মিলেছে বলা যায় না।
  constructor({ writesEnabled = true, killSwitch = null,
    truthPort = null, truthPortTimeoutMs = 5000,
    maxDocsPerTenant = 1000, maxClaimsPerDoc = 500,
    maxAuditRows = 5000 } = {}) {
    this.writesEnabled = writesEnabled;
    this.killSwitch = killSwitch;
    this.truthPort = truthPort;
    this.truthPortTimeoutMs = truthPortTimeoutMs;
    this.maxDocsPerTenant = maxDocsPerTenant;
    this.maxClaimsPerDoc = maxClaimsPerDoc;
    this.maxAuditRows = maxAuditRows;
    this.docs = new Map(); // `${tenantId}\0${docKey}` -> record
    this.audit = []; this.auditDropped = 0; this.seq = 0;
  }
  #actor(actor) {
    if (!actor || !ID_RE.test(actor.tenantId ?? "")
      || !ID_RE.test(actor.actorId ?? "")
      || !RECON_ROLES.includes(actor.role)) fail("FORBIDDEN", 403);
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
      try {
        return this.killSwitch.isEnabled("document_reconciliation")
          === false;
      } catch { return true; }
    }
    return false;
  }
  #writable() { if (this.#frozen()) fail("MODULE_DISABLED", 503); }
  isFrozen() { return this.#frozen(); }
  truthPortBound() { return typeof this.truthPort === "function"; }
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
  #noSecret(...values) {
    if (values.some((v) => typeof v === "string" && SECRET_RE.test(v)))
      fail("SECRET_IN_DOC", 422);
  }
  #doc(actor, docKey) {
    // অন্য ভাড়াটের রেকর্ড এই ভাড়াটের কাছে নেই বলেই উত্তর।
    const rec = typeof docKey === "string"
      ? this.docs.get(`${actor.tenantId}\0${docKey}`) : undefined;
    if (!rec) fail("NOT_FOUND", 404);
    return rec;
  }
  #counts(rec) {
    const by = { unverified: 0, unknown: 0, matched: 0, mismatch: 0 };
    for (const c of rec.claims) by[c.status]++;
    const openMismatches = rec.mismatches
      .filter((m) => m.status !== "closed").length;
    return { totalClaims: rec.claims.length, ...by,
      openMismatches, totalMismatches: rec.mismatches.length };
  }
  // মিলন সবসময় চলতি দাবি থেকে আবার হিসাব হয়; সংরক্ষিত
  // "reconciled" লেখা নিজে প্রমাণ নয়। প্রতিটি দাবি matched এবং
  // কোনো খোলা অমিল না থাকলেই কেবল যোগ্য — নমুনা যথেষ্ট নয়।
  #evaluate(rec) {
    const counts = this.#counts(rec);
    const unverifiedClaims = rec.claims
      .filter((c) => c.status !== "matched")
      .map((c) => ({ claimId: c.claimId, kind: c.kind,
        status: c.status, reason: c.verificationReason }));
    const eligible = counts.totalClaims > 0
      && counts.matched === counts.totalClaims
      && counts.openMismatches === 0;
    return { eligible, counts, unverifiedClaims,
      truthPortBound: this.truthPortBound() };
  }
  #view(actor, rec) {
    const evaluation = this.#evaluate(rec);
    const reconciled = rec.status === "reconciled"
      && evaluation.eligible;
    return {
      docKey: rec.docKey, status: rec.status,
      titleBn: rec.titleBn, titleEn: rec.titleEn,
      moduleRef: rec.moduleRef, sourceRef: rec.sourceRef,
      docVersion: rec.docVersion, createdBy: rec.createdBy,
      revision: rec.revision,
      claims: structuredClone(rec.claims),
      mismatches: structuredClone(rec.mismatches),
      history: structuredClone(rec.history),
      evaluation, counts: evaluation.counts,
      unverifiedClaims: evaluation.unverifiedClaims,
      reconciled, fullyVerified: reconciled,
      sampleIsNotProof: true,
      reconcileRecord: rec.reconcileRecord
        ? structuredClone(rec.reconcileRecord) : null,
      blockReason: rec.blockReason,
      canReconcile: this.#isStaff(actor)
        && ["qa", "super_admin"].includes(actor.role)
        && evaluation.eligible && !this.#frozen()
        && rec.status !== "reconciled" && rec.status !== "withdrawn",
      auditChain: false,
    };
  }
  #history(rec, actor, action, detail = {}) {
    rec.history.push({ seq: rec.history.length + 1,
      actorId: actor.actorId, action, ...detail });
  }

  // ---- নথি তালিকাভুক্তি ----
  registerDoc(actor, body = {}) {
    this.#role(actor, "tenant_admin", "doc_keeper", "super_admin");
    this.#body(body, ["docKey", "titleBn", "titleEn", "moduleRef",
      "sourceRef", "docVersion"]);
    this.#writable();
    if (!KEY_RE.test(body.docKey ?? "")) fail("VALIDATION");
    const def = {
      titleBn: this.#plain(body.titleBn, 3, 200),
      titleEn: this.#plain(body.titleEn, 3, 200),
      moduleRef: this.#plain(body.moduleRef, 2, 128),
      sourceRef: this.#plain(body.sourceRef, 2, 255),
    };
    if (!VERSION_RE.test(body.docVersion ?? "")) fail("VALIDATION");
    this.#noSecret(...Object.values(def));
    const key = `${actor.tenantId}\0${body.docKey}`;
    const existing = this.docs.get(key);
    if (existing) {
      const same = digest({ ...def, docVersion: body.docVersion })
        === digest({ titleBn: existing.titleBn,
          titleEn: existing.titleEn, moduleRef: existing.moduleRef,
          sourceRef: existing.sourceRef,
          docVersion: existing.docVersion });
      if (!same) fail("DOC_EXISTS", 409);
      return { ...this.#view(actor, existing), alreadyExists: true };
    }
    const own = [...this.docs.values()]
      .filter((d) => d.tenantId === actor.tenantId).length;
    if (own >= this.maxDocsPerTenant) fail("LIMIT_REACHED", 409);
    const rec = { tenantId: actor.tenantId, docKey: body.docKey,
      ...def, docVersion: body.docVersion, status: "open",
      createdBy: actor.actorId, revision: 1, claims: [],
      mismatches: [], history: [], reconcileRecord: null,
      blockReason: null, claimSeq: 0, mismatchSeq: 0 };
    this.#history(rec, actor, "doc.registered");
    this.docs.set(key, rec);
    this.#audit(actor, "document_reconciliation.doc_registered",
      rec.docKey);
    return { ...this.#view(actor, rec), alreadyExists: false };
  }
  listDocs(actor) {
    this.#actor(actor);
    const docs = [...this.docs.values()]
      .filter((d) => d.tenantId === actor.tenantId)
      .sort((a, b) => a.docKey.localeCompare(b.docKey))
      .map((d) => this.#view(actor, d));
    return { docs, total: docs.length,
      reconciled: docs.filter((d) => d.reconciled).length,
      notReconciled: docs.filter((d) => !d.reconciled).length,
      auditChain: false };
  }
  getDoc(actor, docKey) {
    this.#actor(actor);
    return this.#view(actor, this.#doc(actor, docKey));
  }
  report(actor, docKey) {
    this.#actor(actor);
    const rec = this.#doc(actor, docKey);
    const view = this.#view(actor, rec);
    return { docKey: rec.docKey, status: rec.status,
      counts: view.counts, reconciled: view.reconciled,
      unverifiedClaims: view.unverifiedClaims,
      openMismatches: rec.mismatches
        .filter((m) => m.status !== "closed")
        .map((m) => ({ mismatchId: m.mismatchId,
          claimId: m.claimId, category: m.category,
          status: m.status })),
      truthPortBound: this.truthPortBound(), auditChain: false };
  }

  // ---- দাবি সংগ্রহ ----
  addClaim(actor, docKey, body = {}) {
    this.#role(actor, "tenant_admin", "doc_keeper", "super_admin");
    this.#body(body, ["claimKey", "kind", "statementBn",
      "statementEn", "expectedRef", "sourceLocation"]);
    this.#writable();
    const rec = this.#doc(actor, docKey);
    if (rec.status === "withdrawn") fail("INVALID_STATE", 409);
    if (!KEY_RE.test(body.claimKey ?? "")
      || !CLAIM_KINDS.includes(body.kind)) fail("VALIDATION");
    if (!isText(body.statementBn, 5, 1000)
      || !isText(body.statementEn, 5, 1000)
      || !REF_RE.test(body.expectedRef ?? "")
      || !isText(body.sourceLocation, 2, 255)) fail("VALIDATION");
    if (MARKUP_RE.test(body.statementBn)
      || MARKUP_RE.test(body.statementEn))
      fail("PLAIN_TEXT_ONLY", 422);
    // গোপন মান: দাবি ত্রুটিসহ লেখা হয়, কিন্তু মানসহ মূল লেখা
    // সংরক্ষণ বা ফেরত দেওয়া হয় না — শুধু সরানো-চিহ্ন থাকে।
    const secretFound = [body.statementBn, body.statementEn,
      body.expectedRef, body.sourceLocation]
      .some((v) => SECRET_RE.test(v));
    const statementBn = secretFound ? REDACTED_BN
      : body.statementBn.trim();
    const statementEn = secretFound ? REDACTED_EN
      : body.statementEn.trim();
    const expectedRef = secretFound ? "redacted" : body.expectedRef;
    const sourceLocation = secretFound ? "redacted"
      : body.sourceLocation.trim();
    const hash = digest({ kind: body.kind, statementBn, statementEn,
      expectedRef, sourceLocation });
    const prior = rec.claims.find((c) => c.claimKey === body.claimKey);
    if (prior) {
      if (prior.contentHash !== hash) fail("CLAIM_CONFLICT", 409);
      return { doc: this.#view(actor, rec),
        claim: structuredClone(prior), alreadyCollected: true };
    }
    if (rec.claims.length >= this.maxClaimsPerDoc)
      fail("LIMIT_REACHED", 409);
    const claim = {
      claimId: `cl-${++rec.claimSeq}`, claimKey: body.claimKey,
      kind: body.kind, statementBn, statementEn, expectedRef,
      sourceLocation, contentHash: hash,
      collectedBy: actor.actorId,
      status: secretFound ? "mismatch" : "unverified",
      verificationReason: secretFound
        ? "secret_in_doc" : "not_checked",
      verificationRef: null, verifiedBy: null,
    };
    rec.claims.push(claim);
    let mismatch = null;
    if (secretFound) {
      mismatch = this.#openMismatch(rec, claim, {
        category: "secret_in_doc", finding: "secret_present",
        expectedRef: "redacted", actualRef: null });
      rec.status = "blocked"; rec.blockReason = "secret_in_doc";
    }
    if (rec.status === "reconciled") {
      // নতুন দাবি এলে পুরনো মিলন আর পুরো নথির প্রমাণ নয়।
      rec.status = "open"; rec.reconcileRecord = null;
      this.#history(rec, actor, "doc.reconciliation_invalidated",
        { claimId: claim.claimId });
    }
    rec.revision++;
    this.#history(rec, actor, "claim.collected",
      { claimId: claim.claimId, kind: claim.kind,
        secretFound });
    this.#audit(actor, secretFound
      ? "document_reconciliation.secret_found"
      : "document_reconciliation.claim_collected",
      `${rec.docKey}/${claim.claimId}`,
      secretFound ? "blocked" : "ok");
    return { doc: this.#view(actor, rec),
      claim: structuredClone(claim),
      mismatch: mismatch ? structuredClone(mismatch) : null,
      secretFound, alreadyCollected: false };
  }
  listClaims(actor, docKey) {
    this.#actor(actor);
    const rec = this.#doc(actor, docKey);
    const counts = this.#counts(rec);
    return { docKey: rec.docKey,
      claims: structuredClone(rec.claims), counts,
      auditChain: false };
  }
  #openMismatch(rec, claim, { category, finding, expectedRef,
    actualRef }) {
    const existing = rec.mismatches.find((m) =>
      m.claimId === claim.claimId && m.category === category
      && m.status !== "closed");
    if (existing) {
      existing.finding = finding;
      existing.expectedRef = expectedRef;
      existing.actualRef = actualRef;
      return existing;
    }
    const mismatch = {
      mismatchId: `mm-${++rec.mismatchSeq}`,
      claimId: claim.claimId, category, finding,
      expectedRef, actualRef, status: "open",
      truthSource: null, correctionBn: null, correctionEn: null,
      correctedBy: null, reverifiedBy: null, attempts: [],
    };
    rec.mismatches.push(mismatch);
    return mismatch;
  }
  listMismatches(actor, docKey) {
    this.#actor(actor);
    const rec = this.#doc(actor, docKey);
    return { docKey: rec.docKey,
      mismatches: structuredClone(rec.mismatches),
      total: rec.mismatches.length,
      open: rec.mismatches.filter((m) => m.status !== "closed")
        .length,
      auditChain: false };
  }

  // ---- সত্য-পোর্টে যাচাই ----
  async #checkViaPort(rec, claim) {
    if (!this.truthPortBound())
      return { outcome: "unknown", reason: "port_unbound",
        actualRef: null, verificationRef: null };
    let timer;
    try {
      const result = await Promise.race([
        Promise.resolve().then(() => this.truthPort({
          tenantId: rec.tenantId, docKey: rec.docKey,
          claimId: claim.claimId, kind: claim.kind,
          expectedRef: claim.expectedRef })),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error("timeout")),
            this.truthPortTimeoutMs);
        }),
      ]);
      if (!result || typeof result.found !== "boolean"
        || typeof result.verificationRef !== "string"
        || result.verificationRef.trim().length < 3
        || (result.claimId !== undefined
          && result.claimId !== claim.claimId)
        || (result.expectedRef !== undefined
          && result.expectedRef !== claim.expectedRef))
        return { outcome: "unknown", reason: "port_mismatch",
          actualRef: null, verificationRef: null };
      const verificationRef = result.verificationRef.slice(0, 255);
      if (!result.found)
        return { outcome: "mismatch", reason: "not_found_in_truth",
          finding: "missing", actualRef: null, verificationRef };
      if (typeof result.actualRef !== "string"
        || !REF_RE.test(result.actualRef)
        || SECRET_RE.test(result.actualRef))
        return { outcome: "unknown", reason: "port_mismatch",
          actualRef: null, verificationRef: null };
      if (result.actualRef !== claim.expectedRef)
        return { outcome: "mismatch", reason: "differs_from_truth",
          finding: "differs", actualRef: result.actualRef,
          verificationRef };
      return { outcome: "matched", reason: "port_verified",
        actualRef: result.actualRef, verificationRef };
    } catch {
      return { outcome: "unknown", reason: "port_failed",
        actualRef: null, verificationRef: null };
    } finally { clearTimeout(timer); }
  }
  async #verifyClaim(actor, rec, claim) {
    const verdict = await this.#checkViaPort(rec, claim);
    claim.verificationReason = verdict.reason;
    claim.verificationRef = verdict.verificationRef;
    claim.verifiedBy = actor.actorId;
    let mismatch = null;
    if (verdict.outcome === "matched") {
      claim.status = "matched";
    } else if (verdict.outcome === "mismatch") {
      claim.status = "mismatch";
      mismatch = this.#openMismatch(rec, claim, {
        category: CATEGORY_BY_KIND[claim.kind] ?? "claim_mismatch",
        finding: verdict.finding, expectedRef: claim.expectedRef,
        actualRef: verdict.actualRef });
      if (rec.status === "reconciled") {
        rec.status = "blocked"; rec.reconcileRecord = null;
        rec.blockReason = "mismatch_found";
        this.#history(rec, actor,
          "doc.reconciliation_invalidated",
          { claimId: claim.claimId });
      }
    } else {
      // পোর্ট অসংযুক্ত/ব্যর্থ/অসঙ্গত: সৎভাবে unknown, মিল নয়।
      claim.status = "unknown";
    }
    this.#history(rec, actor, `claim.${claim.status}`,
      { claimId: claim.claimId, reason: verdict.reason });
    this.#audit(actor,
      `document_reconciliation.claim_${claim.status}`,
      `${rec.docKey}/${claim.claimId}`,
      claim.status === "matched" ? "ok" : "blocked");
    return { claim, mismatch, verdict };
  }
  async verifyClaim(actor, docKey, claimId, body = {}) {
    this.#staff(actor, "doc_keeper", "qa", "super_admin");
    this.#body(body, []);
    this.#writable();
    const rec = this.#doc(actor, docKey);
    if (rec.status === "withdrawn") fail("INVALID_STATE", 409);
    const claim = rec.claims.find((c) => c.claimId === claimId);
    if (!claim) fail("NOT_FOUND", 404);
    if (claim.collectedBy === actor.actorId)
      fail("SELF_VERIFICATION", 403);
    if (claim.verificationReason === "secret_in_doc"
      && claim.status === "mismatch")
      fail("SECRET_IN_DOC", 422);
    const { mismatch } = await this.#verifyClaim(actor, rec, claim);
    rec.revision++;
    return { doc: this.#view(actor, rec),
      claim: structuredClone(claim),
      mismatch: mismatch ? structuredClone(mismatch) : null };
  }
  // সব দাবি একে একে যাচাই; নিজের সংগ্রহ করা দাবি বাদ পড়ে সৎভাবে
  // গণনায় থাকে — বাদ পড়া দাবি যাচাই হয়েছে বলে ধরা হয় না।
  async verifyAll(actor, docKey, body = {}) {
    this.#staff(actor, "doc_keeper", "qa", "super_admin");
    this.#body(body, []);
    this.#writable();
    const rec = this.#doc(actor, docKey);
    if (rec.status === "withdrawn") fail("INVALID_STATE", 409);
    if (rec.claims.length === 0) fail("NO_CLAIMS", 422);
    const results = [];
    for (const claim of rec.claims) {
      if (claim.collectedBy === actor.actorId) {
        results.push({ claimId: claim.claimId,
          outcome: "skipped_self_verification",
          status: claim.status });
        continue;
      }
      if (claim.verificationReason === "secret_in_doc"
        && claim.status === "mismatch") {
        results.push({ claimId: claim.claimId,
          outcome: "secret_in_doc", status: claim.status });
        continue;
      }
      const { verdict } = await this.#verifyClaim(actor, rec, claim);
      results.push({ claimId: claim.claimId,
        outcome: verdict.outcome, status: claim.status,
        reason: verdict.reason });
    }
    rec.revision++;
    return { doc: this.#view(actor, rec), results,
      counts: this.#counts(rec) };
  }

  // ---- সংশোধন ও পুনঃযাচাই ----
  correctMismatch(actor, docKey, mismatchId, body = {}) {
    this.#role(actor, "tenant_admin", "doc_keeper", "super_admin");
    this.#body(body, ["truthSource", "correctionBn", "correctionEn",
      "correctedExpectedRef", "correctedStatementBn",
      "correctedStatementEn", "expectedRevision"]);
    this.#writable();
    const rec = this.#doc(actor, docKey);
    if (rec.status === "withdrawn") fail("INVALID_STATE", 409);
    const mismatch = rec.mismatches
      .find((m) => m.mismatchId === mismatchId);
    if (!mismatch) fail("NOT_FOUND", 404);
    if (mismatch.status === "closed") fail("INVALID_STATE", 409);
    if (!TRUTH_SOURCES.includes(body.truthSource))
      fail("TRUTH_SOURCE_REQUIRED", 422);
    const correctionBn = this.#plain(body.correctionBn, 5, 1000);
    const correctionEn = this.#plain(body.correctionEn, 5, 1000);
    this.#noSecret(correctionBn, correctionEn,
      body.correctedExpectedRef ?? "",
      body.correctedStatementBn ?? "",
      body.correctedStatementEn ?? "");
    if (body.expectedRevision !== undefined
      && body.expectedRevision !== rec.revision)
      fail("REVISION_CONFLICT", 409);
    const claim = rec.claims
      .find((c) => c.claimId === mismatch.claimId);
    const previousExpectedRef = claim.expectedRef;
    if (mismatch.category === "secret_in_doc") {
      // গোপন মান সরিয়ে পরিষ্কার লেখা দিতে হবে; পুরনো মান ফেরে না।
      if (!isText(body.correctedStatementBn, 5, 1000)
        || !isText(body.correctedStatementEn, 5, 1000)
        || !REF_RE.test(body.correctedExpectedRef ?? ""))
        fail("VALIDATION");
      claim.statementBn = body.correctedStatementBn.trim();
      claim.statementEn = body.correctedStatementEn.trim();
      claim.expectedRef = body.correctedExpectedRef;
      claim.contentHash = digest({ kind: claim.kind,
        statementBn: claim.statementBn,
        statementEn: claim.statementEn,
        expectedRef: claim.expectedRef,
        sourceLocation: claim.sourceLocation });
    } else if (body.truthSource !== "document") {
      // কোড/পর্দা সত্য: নথির দাবি আসল রূপে ঠিক করা হয়।
      const next = body.correctedExpectedRef ?? mismatch.actualRef;
      if (!REF_RE.test(next ?? "")) fail("VALIDATION");
      claim.expectedRef = next;
      if (body.correctedStatementBn !== undefined)
        claim.statementBn = this.#plain(
          body.correctedStatementBn, 5, 1000);
      if (body.correctedStatementEn !== undefined)
        claim.statementEn = this.#plain(
          body.correctedStatementEn, 5, 1000);
    }
    // নথি সত্য হলে দাবি বদলায় না; কোড/পর্দা ঠিক হয়েছে কিনা
    // পুনঃযাচাইয়েই প্রমাণ হবে, সংশোধনের দাবিতে নয়।
    mismatch.truthSource = body.truthSource;
    mismatch.correctionBn = correctionBn;
    mismatch.correctionEn = correctionEn;
    mismatch.correctedBy = actor.actorId;
    mismatch.status = "corrected_pending_reverify";
    mismatch.attempts.push({ correctedBy: actor.actorId,
      truthSource: body.truthSource, previousExpectedRef,
      nextExpectedRef: claim.expectedRef, outcome: "pending" });
    claim.status = "unverified";
    claim.verificationReason = "corrected_pending_reverify";
    claim.verificationRef = null;
    rec.revision++;
    this.#history(rec, actor, "mismatch.corrected",
      { mismatchId, truthSource: body.truthSource });
    this.#audit(actor, "document_reconciliation.mismatch_corrected",
      `${rec.docKey}/${mismatchId}`);
    return { doc: this.#view(actor, rec),
      mismatch: structuredClone(mismatch),
      claim: structuredClone(claim) };
  }
  async reverifyMismatch(actor, docKey, mismatchId, body = {}) {
    this.#staff(actor, "doc_keeper", "qa", "super_admin");
    this.#body(body, []);
    this.#writable();
    const rec = this.#doc(actor, docKey);
    if (rec.status === "withdrawn") fail("INVALID_STATE", 409);
    const mismatch = rec.mismatches
      .find((m) => m.mismatchId === mismatchId);
    if (!mismatch) fail("NOT_FOUND", 404);
    if (mismatch.status !== "corrected_pending_reverify")
      fail("INVALID_STATE", 409);
    const claim = rec.claims
      .find((c) => c.claimId === mismatch.claimId);
    if (mismatch.correctedBy === actor.actorId
      || claim.collectedBy === actor.actorId)
      fail("SELF_VERIFICATION", 403);
    const attempt = mismatch.attempts[mismatch.attempts.length - 1];
    if (mismatch.category === "secret_in_doc") {
      // পরিষ্কার লেখা আবার স্ক্যান হয়; গোপন মান না থাকলেই ত্রুটি
      // বন্ধ, কিন্তু দাবি তখনো অযাচাইকৃত — সত্য-পোর্টে যাচাই বাকি।
      const clean = ![claim.statementBn, claim.statementEn,
        claim.expectedRef].some((v) => SECRET_RE.test(v));
      if (!clean) fail("SECRET_IN_DOC", 422);
      mismatch.status = "closed";
      mismatch.reverifiedBy = actor.actorId;
      if (attempt) attempt.outcome = "secret_removed";
      claim.status = "unverified";
      claim.verificationReason = "secret_removed_unverified";
      if (rec.blockReason === "secret_in_doc"
        && !rec.mismatches.some((m) =>
          m.category === "secret_in_doc" && m.status !== "closed")) {
        rec.status = "open"; rec.blockReason = null;
      }
      rec.revision++;
      this.#history(rec, actor, "mismatch.reverified",
        { mismatchId, outcome: "secret_removed" });
      this.#audit(actor,
        "document_reconciliation.mismatch_reverified",
        `${rec.docKey}/${mismatchId}`);
      return { doc: this.#view(actor, rec),
        mismatch: structuredClone(mismatch),
        claim: structuredClone(claim), outcome: "secret_removed" };
    }
    const verdict = await this.#checkViaPort(rec, claim);
    claim.verificationReason = verdict.reason;
    claim.verificationRef = verdict.verificationRef;
    claim.verifiedBy = actor.actorId;
    if (verdict.outcome === "matched") {
      claim.status = "matched";
      mismatch.status = "closed";
      mismatch.reverifiedBy = actor.actorId;
      if (attempt) attempt.outcome = "matched";
    } else if (verdict.outcome === "mismatch") {
      // সংশোধন টেকেনি: অমিল আবার খোলা, চেষ্টা ইতিহাসে থাকে।
      claim.status = "mismatch";
      mismatch.status = "open";
      mismatch.finding = verdict.finding;
      mismatch.expectedRef = claim.expectedRef;
      mismatch.actualRef = verdict.actualRef;
      if (attempt) attempt.outcome = "still_mismatch";
    } else {
      claim.status = "unknown";
      if (attempt) attempt.outcome = "unknown";
      // unknown হলে অমিল corrected_pending_reverify-ই থাকে।
    }
    rec.revision++;
    this.#history(rec, actor, "mismatch.reverified",
      { mismatchId, outcome: verdict.outcome });
    this.#audit(actor,
      "document_reconciliation.mismatch_reverified",
      `${rec.docKey}/${mismatchId}`,
      verdict.outcome === "matched" ? "ok" : "blocked");
    return { doc: this.#view(actor, rec),
      mismatch: structuredClone(mismatch),
      claim: structuredClone(claim), outcome: verdict.outcome };
  }

  // ---- মিলন ঘোষণা, আটকানো, প্রত্যাহার ----
  reconcileDoc(actor, docKey, body = {}) {
    this.#staff(actor, "qa", "super_admin");
    this.#body(body, ["expectedRevision"]);
    this.#writable();
    const rec = this.#doc(actor, docKey);
    if (rec.status === "withdrawn") fail("INVALID_STATE", 409);
    if (body.expectedRevision !== undefined
      && body.expectedRevision !== rec.revision)
      fail("REVISION_CONFLICT", 409);
    if (rec.claims.length === 0) fail("NO_CLAIMS", 422);
    if (rec.claims.some((c) => c.collectedBy === actor.actorId)
      || rec.mismatches.some((m) => m.correctedBy === actor.actorId
        && m.status === "closed"))
      fail("SELF_VERIFICATION", 403);
    const evaluation = this.#evaluate(rec);
    if (!evaluation.eligible) {
      this.#audit(actor,
        "document_reconciliation.reconcile_blocked", rec.docKey,
        "blocked");
      fail("RECONCILIATION_INCOMPLETE", 422, {
        counts: evaluation.counts,
        unverifiedClaims: evaluation.unverifiedClaims });
    }
    if (rec.status === "reconciled")
      return { ...this.#view(actor, rec), alreadyReconciled: true };
    rec.status = "reconciled"; rec.blockReason = null;
    rec.reconcileRecord = { reconciledBy: actor.actorId,
      totalClaims: evaluation.counts.totalClaims,
      matchedClaims: evaluation.counts.matched,
      docVersion: rec.docVersion };
    rec.revision++;
    this.#history(rec, actor, "doc.reconciled",
      { totalClaims: evaluation.counts.totalClaims });
    this.#audit(actor, "document_reconciliation.doc_reconciled",
      rec.docKey);
    return { ...this.#view(actor, rec), alreadyReconciled: false };
  }
  // আটকানো/প্রত্যাহার/মিলন ফেরত নেওয়া বন্ধ অবস্থাতেও চলে;
  // ইতিহাস মোছা বা শিথিল করার পথ নেই।
  blockDoc(actor, docKey, body = {}) {
    this.#staff(actor, "doc_keeper", "qa", "super_admin");
    this.#body(body, ["reason"]);
    if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED");
    this.#noSecret(body.reason);
    const rec = this.#doc(actor, docKey);
    if (rec.status === "withdrawn") fail("INVALID_STATE", 409);
    rec.status = "blocked"; rec.reconcileRecord = null;
    rec.blockReason = body.reason.trim(); rec.revision++;
    this.#history(rec, actor, "doc.blocked");
    this.#audit(actor, "document_reconciliation.doc_blocked",
      rec.docKey);
    return this.#view(actor, rec);
  }
  revokeReconciliation(actor, docKey, body = {}) {
    this.#staff(actor, "qa", "super_admin");
    this.#body(body, ["reason"]);
    if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED");
    this.#noSecret(body.reason);
    const rec = this.#doc(actor, docKey);
    if (rec.status !== "reconciled") fail("INVALID_STATE", 409);
    rec.status = "blocked"; rec.reconcileRecord = null;
    rec.blockReason = body.reason.trim(); rec.revision++;
    this.#history(rec, actor, "doc.reconciliation_revoked");
    this.#audit(actor,
      "document_reconciliation.reconciliation_revoked", rec.docKey);
    return this.#view(actor, rec);
  }
  withdrawDoc(actor, docKey, body = {}) {
    this.#actor(actor);
    this.#body(body, ["reason"]);
    if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED");
    this.#noSecret(body.reason);
    const rec = this.#doc(actor, docKey);
    const allowed = this.#isStaff(actor)
      || (actor.role === "tenant_admin"
        && rec.createdBy === actor.actorId);
    if (!allowed) fail("FORBIDDEN", 403);
    if (rec.status === "withdrawn")
      return { ...this.#view(actor, rec), alreadyWithdrawn: true };
    // প্রত্যাহার মানে মোছা নয়: দাবি, অমিল ও ইতিহাস থেকে যায়।
    rec.status = "withdrawn"; rec.reconcileRecord = null;
    rec.blockReason = body.reason.trim(); rec.revision++;
    this.#history(rec, actor, "doc.withdrawn");
    this.#audit(actor, "document_reconciliation.doc_withdrawn",
      rec.docKey);
    return { ...this.#view(actor, rec), alreadyWithdrawn: false };
  }

  screenData(actor, docKey = null) {
    this.#actor(actor);
    const list = this.listDocs(actor);
    const doc = docKey ? this.getDoc(actor, docKey)
      : (list.docs[0] ?? null);
    return { role: actor.role, actorId: actor.actorId,
      isStaff: this.#isStaff(actor), docs: list.docs, doc,
      writesFrozen: this.#frozen(),
      truthPortBound: this.truthPortBound(), auditChain: false };
  }
  auditTrail(actor) {
    this.#staff(actor, "super_admin");
    return { entries: structuredClone(this.audit),
      total: this.audit.length, auditDropped: this.auditDropped,
      auditChain: false };
  }
  stats(actor) {
    this.#staff(actor, "super_admin");
    const own = [...this.docs.values()]
      .filter((d) => d.tenantId === actor.tenantId);
    const byStatus = {};
    for (const s of DOC_STATES) byStatus[s] = 0;
    for (const d of own) byStatus[d.status]++;
    const claims = own.flatMap((d) => d.claims);
    const mismatches = own.flatMap((d) => d.mismatches);
    return { docs: own.length, byStatus,
      reconciled: own.filter((d) => d.status === "reconciled"
        && this.#evaluate(d).eligible).length,
      claims: claims.length,
      matchedClaims: claims.filter((c) => c.status === "matched")
        .length,
      unverifiedClaims: claims
        .filter((c) => c.status !== "matched").length,
      openMismatches: mismatches
        .filter((m) => m.status !== "closed").length,
      truthPortBound: this.truthPortBound(),
      writesFrozen: this.#frozen(), auditChain: false,
      customers: 0, revenue: 0, pilot: 0 };
  }
}
