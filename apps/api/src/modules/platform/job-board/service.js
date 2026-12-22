// ধাপ ৯১৬–৯২০ চাকরির বোর্ড মূল প্রবাহ। স্মৃতিভিত্তিক রেফারেন্স সেবা:
// উৎপাদনে Map-এর জায়গায় টেবিল বসবে, অবস্থা-যন্ত্র ও অনুমতির নিয়মই
// চুক্তি। যাচাইকৃত নিয়োগকর্তা বিজ্ঞপ্তি লেখে, পর্যালোচনা পেরিয়ে
// প্রকাশ হয়, আবেদনকারী সিভি-সূত্রসহ আবেদন করে, নিয়োগকর্তা অবস্থা
// বদলায়, আবেদনকারী শুধু নিজের অবস্থা দেখে, মেয়াদ/পদ-পূরণে বন্ধ হয়।
// সৎ সীমা: publish পোর্ট অসংযুক্ত/অস্বীকার/ব্যর্থ/অমিল হলে প্রকাশ
// publish_pending — জনসমক্ষে নয়; আবেদন-বিজ্ঞপ্তি পোর্ট অসংযুক্ত হলে
// আবেদন জমা থাকে কিন্তু notification not_sent — পৌঁছেছে বলে দাবি
// হয় না; সিভি-মালিকানা পোর্ট নিশ্চিত না করলে সিভি-সূত্র নিয়োগকর্তার
// কাছে যায় না; নথি-যাচাই পোর্ট নিশ্চিত না করলে নিয়োগকর্তা verified
// হয় না। আবেদনকারীর ফোন/ইমেইল/জাতীয় পরিচয়/জন্মতারিখ/আর্থিক তথ্যের
// ক্ষেত্রই নেই। ফি/জামানত/অগ্রিম চাওয়া ও শিশু-শ্রমের ভাষা সার্ভারেই
// আটকায় এবং নিয়োগকর্তার হিসাব পর্যালোচনায় যায়। ভুয়া বিজ্ঞপ্তি বা
// আবেদনকারী সংখ্যার ক্ষেত্র নেই — সংখ্যা আসল রেকর্ড গুনেই আসে,
// প্রকাশ্য রূপে আবেদনকারী সংখ্যা দেখানোই হয় না।
import { createHash } from "node:crypto";
import { fail } from "./errors.js";

// ভূমিকা শুধু সদস্যপদ থেকে (খণ্ড: নিয়োগকর্তা, আবেদনকারী, অতিথি
// দর্শক, মডারেটর)। কর্মী ভূমিকা staffGrant থাকলেও denied।
// মডারেটর পর্যালোচনা-সারি (যাচাই, বিজ্ঞপ্তি, রিপোর্ট) দেখেন, কিন্তু
// আবেদনকারীর আবেদন-তালিকা, cover note বা সিভি-সূত্র দেখেন না।
export const JOB_ROLES = Object.freeze([
  "employer", "applicant", "viewer", "moderator",
]);
export const POSTING_STATES = Object.freeze([
  "draft", "in_review", "publish_pending", "published",
  "closed", "withdrawn",
]);
export const APPLICATION_STATES = Object.freeze([
  "submitted", "in_review", "shortlisted", "rejected", "withdrawn",
]);
export const VERIFICATION_STATES = Object.freeze([
  "none", "pending", "verified", "rejected", "under_review",
]);
export const REPORT_STATES = Object.freeze([
  "pending", "dismissed", "actioned",
]);
export const EMPLOYMENT_TYPES = Object.freeze([
  "full_time", "part_time", "contract", "freelance",
]);
export const WORK_MODES = Object.freeze([
  "remote", "hybrid", "onsite",
]);
export const REPORT_CATEGORIES = Object.freeze([
  "fee_demand", "fake_employer", "personal_data_demand",
  "child_labour", "misleading", "spam", "other",
]);
export const CLOSE_REASONS = Object.freeze([
  "filled", "expired", "other",
]);

const FORBIDDEN_BODY = ["tenantId", "tenant_id", "actorId", "actor_id",
  "applicantId", "applicant_id", "employerId", "reporterId",
  "reviewerId", "role", "staffGrant", "isAdmin", "superAdmin",
  "status", "state", "reviewStatus", "verificationStatus", "verified",
  "isVerified", "published", "publicVisible", "publicationRef",
  "verificationRef", "notificationRef", "notificationStatus",
  "cvCheckStatus", "cvShared", "ageVerified", "adultVerified",
  "contentHash", "hash", "createdBy", "publishedBy", "reviewedBy",
  "onBehalfOf", "auditChain", "writesEnabled", "killSwitch",
  "publishPortBound", "applicationPortBound", "verificationPortBound",
  "cvPortBound", "applicationCount", "applicantCount", "applications",
  "viewCount", "visitorCount", "customerCount", "customers",
  "revenue", "pilot", "fee", "applicationFee", "registrationFee",
  "deposit", "salary", "email", "phone", "personalEmail",
  "personalPhone", "nationalId", "nid", "passport", "dateOfBirth",
  "birthDate", "age", "bankAccount", "cardNumber", "otp",
  "homeAddress"];
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const REF_RE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{2,255}$/;
const MARKUP_RE = /<[^>]*>|javascript:|data:text\/html|on\w+\s*=|https?:\/\/|www\./i;
const SECRET_RE = /(password\s*[:=]|passwd\s*[:=]|api[_-]?key\s*[:=]|bearer\s+[A-Za-z0-9]|private[_-]?key|-----BEGIN|token\s*[:=])/i;
// আবেদনকারীর কাছ থেকে টাকা চাওয়ার ভাষা (বাংলা ও ইংরেজি)।
const FEE_RE = /(আবেদন\s*ফি|রেজিস্ট্রেশন\s*ফি|জামানত|অগ্রিম\s*(টাকা|পেমেন্ট|জমা)|টাকা\s*পাঠান|ফি\s*(দিতে|দিন|জমা)|application\s*fee|registration\s*fee|security\s*deposit|upfront\s*(payment|fee)|pay\s*(to\s*apply|upfront|first)|send\s*money|bkash|nagad|বিকাশে\s*(টাকা|পাঠান)|নগদে\s*(টাকা|পাঠান))/i;
// আর্থিক/পরিচয়-নথির তথ্য চাওয়ার ভাষা।
const PERSONAL_RE = /(জাতীয়\s*পরিচয়পত্রের\s*কপি|পরিচয়পত্রের\s*কপি|পাসপোর্টের\s*কপি|ব্যাংক\s*(হিসাব|অ্যাকাউন্ট)\s*(নম্বর|নাম্বার)|কার্ড\s*নম্বর|nid\s*copy|national\s*id\s*copy|passport\s*copy|bank\s*account\s*number|card\s*number|otp\s*(দিন|পাঠান|share|send))/i;
// শিশু/অপ্রাপ্তবয়স্ক শ্রমের ভাষা।
const CHILD_RE = /(শিশু\s*(শ্রম|শ্রমিক|কর্মী)|কিশোর\s*(শ্রমিক|কর্মী)|অপ্রাপ্তবয়স্ক\s*(শ্রমিক|কর্মী)|১৮\s*বছরের\s*কম|child\s*(labour|labor|worker)|minor\s*(worker|labour|labor)|under\s*18|below\s*18|age\s*(1[0-7])\b)/i;
const isText = (v, min, max) =>
  typeof v === "string" && v.trim().length >= min && v.length <= max
  && !/[\u0000-\u001f]/.test(v);
const digest = (v) => createHash("sha256")
  .update(JSON.stringify(v)).digest("hex");
const shortId = (prefix, parts) =>
  `${prefix}-${digest(parts).slice(0, 16)}`;

export class JobBoardService {
  // verificationPort: async ({tenantId, documentFileId}) =>
  // {verified:true, verificationRef, tenantId, documentFileId} —
  // নিয়োগকর্তার নথি আসল যাচাই-ব্যবস্থায় মিলেছে কিনা তার একমাত্র পথ;
  // মডারেটরের অনুমোদন একা verified করে না।
  // publishPort: async ({tenantId, postingId, revision, contentHash})
  // => {published:true, publicationRef, postingId, revision,
  // contentHash} — প্রকাশের একমাত্র পথ।
  // cvPort: async ({applicantTenantId, applicantId, cvProfileId}) =>
  // {owned:true, consent:true, cvProfileId} — সিভি আবেদনকারীর নিজের
  // ও নিয়োগকর্তার কাছে পাঠানোর সম্মতি আছে কিনা তার একমাত্র পথ।
  // applicationPort: async ({kind, postingId, applicationId}) =>
  // {notified:true, notificationRef, applicationId} — আবেদন/অবস্থা
  // বদলের বিজ্ঞপ্তির একমাত্র পথ; অসংযুক্ত হলে not_sent।
  constructor({ writesEnabled = true, killSwitch = null,
    publishPort = null, applicationPort = null,
    verificationPort = null, cvPort = null, portTimeoutMs = 5000,
    maxPostingsPerTenant = 200, maxApplicationsPerPosting = 1000,
    maxApplicationsPerApplicant = 50, maxReportsPerPosting = 200,
    maxSkillTags = 20, maxAuditRows = 5000 } = {}) {
    this.writesEnabled = writesEnabled;
    this.killSwitch = killSwitch;
    this.publishPort = publishPort;
    this.applicationPort = applicationPort;
    this.verificationPort = verificationPort;
    this.cvPort = cvPort;
    this.portTimeoutMs = portTimeoutMs;
    this.maxPostingsPerTenant = maxPostingsPerTenant;
    this.maxApplicationsPerPosting = maxApplicationsPerPosting;
    this.maxApplicationsPerApplicant = maxApplicationsPerApplicant;
    this.maxReportsPerPosting = maxReportsPerPosting;
    this.maxSkillTags = maxSkillTags;
    this.maxAuditRows = maxAuditRows;
    this.verifications = new Map(); // tenantId -> record
    this.postings = new Map(); // postingId -> record
    this.applications = new Map(); // applicationId -> record
    this.reports = new Map(); // reportId -> record
    this.audit = []; this.auditDropped = 0; this.seq = 0;
  }
  #actor(actor) {
    if (!actor || !ID_RE.test(actor.tenantId ?? "")
      || !ID_RE.test(actor.actorId ?? "")
      || !JOB_ROLES.includes(actor.role)) fail("FORBIDDEN", 403);
    return actor;
  }
  #role(actor, ...roles) {
    this.#actor(actor);
    if (!roles.includes(actor.role)) fail("FORBIDDEN", 403);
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
      try { return this.killSwitch.isEnabled("job_board") === false; }
      catch { return true; }
    }
    return false;
  }
  #writable() { if (this.#frozen()) fail("MODULE_DISABLED", 503); }
  isFrozen() { return this.#frozen(); }
  publishPortBound() { return typeof this.publishPort === "function"; }
  applicationPortBound() {
    return typeof this.applicationPort === "function";
  }
  verificationPortBound() {
    return typeof this.verificationPort === "function";
  }
  cvPortBound() { return typeof this.cvPort === "function"; }
  #audit(actor, action, targetId, outcome = "ok") {
    // অডিটে শুধু কাজ ও চিহ্ন; cover note, সিভি-সূত্র, নথি-সূত্র বা
    // ব্যক্তিগত তথ্য নয়।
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
    if (SECRET_RE.test(value)) fail("SECRET_IN_CONTENT", 422);
    return value.trim();
  }
  // বিজ্ঞপ্তির লেখা পুরো যাচাই: ফি/ব্যক্তিগত-তথ্য/শিশু-শ্রমের ভাষা
  // থাকলে আটকে নিয়োগকর্তার হিসাব পর্যালোচনায় পাঠানো হয়।
  #guardPostingText(actor, texts) {
    const joined = texts.join("\n");
    let code = null;
    if (FEE_RE.test(joined)) code = "FEE_FORBIDDEN";
    else if (PERSONAL_RE.test(joined)) code = "PERSONAL_DATA_FORBIDDEN";
    else if (CHILD_RE.test(joined)) code = "CHILD_LABOUR_FORBIDDEN";
    if (code) {
      const ver = this.verifications.get(actor.tenantId);
      if (ver && ver.status !== "under_review") {
        ver.previousStatus = ver.status;
        ver.status = "under_review";
        ver.flagReason = code;
        ver.revision++;
      }
      this.#audit(actor, "job_board.posting_blocked",
        actor.tenantId, code);
      fail(code, 422);
    }
  }
  #verificationOf(tenantId) {
    return this.verifications.get(tenantId) ?? null;
  }
  #requireVerifiedEmployer(actor) {
    const ver = this.#verificationOf(actor.tenantId);
    if (ver?.status === "under_review")
      fail("EMPLOYER_UNDER_REVIEW", 422);
    if (!ver || ver.status !== "verified")
      fail("EMPLOYER_NOT_VERIFIED", 422);
    return ver;
  }
  #posting(postingId) {
    const rec = typeof postingId === "string"
      ? this.postings.get(postingId) : undefined;
    return rec ?? null;
  }
  // ব্যবস্থাপনার পথে অন্য ভাড়াটের বিজ্ঞপ্তি অস্তিত্বহীন।
  #ownPosting(actor, postingId) {
    const rec = this.#posting(postingId);
    if (!rec || rec.tenantId !== actor.tenantId)
      fail("NOT_FOUND", 404);
    return rec;
  }
  #publicPosting(postingId) {
    const rec = this.#posting(postingId);
    if (!rec || rec.status !== "published"
      || rec.publishedSnapshot === null) fail("NOT_FOUND", 404);
    return rec;
  }
  #expected(rec, body) {
    if (body.expectedRevision !== undefined
      && body.expectedRevision !== rec.revision)
      fail("REVISION_CONFLICT", 409);
  }
  async #callPort(port, payload) {
    let timer;
    try {
      return await Promise.race([
        Promise.resolve().then(() => port(payload)),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error("timeout")),
            this.portTimeoutMs);
        }),
      ]);
    } catch { return null; } finally { clearTimeout(timer); }
  }

  #verificationView(rec) {
    if (!rec) return { status: "none", auditChain: false };
    return { tenantId: rec.tenantId, status: rec.status,
      employerNameBn: rec.employerNameBn,
      employerNameEn: rec.employerNameEn,
      documentFileId: rec.documentFileId,
      verificationStatus: rec.verificationStatus,
      verificationRef: rec.verificationRef,
      reviewedBy: rec.reviewedBy, flagReason: rec.flagReason,
      revision: rec.revision,
      verificationPortBound: this.verificationPortBound(),
      auditChain: false };
  }
  #postingContent(body, base = null) {
    const pick = (k) => body[k] !== undefined ? body[k] : base?.[k];
    const skillTags = pick("skillTags");
    if (!Array.isArray(skillTags) || skillTags.length < 1
      || skillTags.length > this.maxSkillTags) fail("VALIDATION");
    const tags = skillTags.map((t) => this.#plain(t, 1, 60)
      .toLowerCase());
    if (new Set(tags).size !== tags.length) fail("VALIDATION");
    const employmentType = pick("employmentType");
    if (!EMPLOYMENT_TYPES.includes(employmentType)) fail("VALIDATION");
    const workMode = pick("workMode");
    if (!WORK_MODES.includes(workMode)) fail("VALIDATION");
    const minimumAgeYears = pick("minimumAgeYears");
    if (!Number.isInteger(minimumAgeYears)) fail("VALIDATION");
    if (minimumAgeYears < 18) fail("CHILD_LABOUR_FORBIDDEN", 422);
    if (minimumAgeYears > 60) fail("VALIDATION");
    return {
      titleBn: this.#plain(pick("titleBn"), 3, 200),
      titleEn: this.#plain(pick("titleEn"), 3, 200),
      descriptionBn: this.#plain(pick("descriptionBn"), 10, 5000),
      descriptionEn: this.#plain(pick("descriptionEn"), 10, 5000),
      skillTags: tags,
      locationLabelBn: this.#plain(pick("locationLabelBn"), 2, 200),
      locationLabelEn: this.#plain(pick("locationLabelEn"), 2, 200),
      closesLabelBn: this.#plain(pick("closesLabelBn"), 3, 200),
      closesLabelEn: this.#plain(pick("closesLabelEn"), 3, 200),
      employmentType, workMode, minimumAgeYears,
    };
  }
  #guardContent(actor, content) {
    this.#guardPostingText(actor, [content.titleBn, content.titleEn,
      content.descriptionBn, content.descriptionEn,
      content.locationLabelBn, content.locationLabelEn,
      content.closesLabelBn, content.closesLabelEn,
      ...content.skillTags]);
  }
  #publicSnapshot(rec) {
    // প্রকাশ্য রূপে আবেদনকারী সংখ্যা, ভাড়াটে-চিহ্ন বা ব্যক্তিগত
    // তথ্য নেই; নিয়োগকর্তার নাম যাচাই-রেকর্ড থেকে আসে।
    const ver = this.#verificationOf(rec.tenantId);
    return { postingId: rec.postingId,
      publishedRevision: rec.contentRevision,
      employerNameBn: ver?.employerNameBn ?? null,
      employerNameEn: ver?.employerNameEn ?? null,
      employerVerified: ver?.status === "verified",
      ...structuredClone(rec.content) };
  }
  #postingView(rec) {
    const apps = [...this.applications.values()]
      .filter((a) => a.postingId === rec.postingId);
    return { postingId: rec.postingId, status: rec.status,
      reviewStatus: rec.reviewStatus,
      ...structuredClone(rec.content),
      createdBy: rec.createdBy, lastEditedBy: rec.lastEditedBy,
      reviewedBy: rec.reviewedBy, closeReason: rec.closeReason,
      revision: rec.revision, contentRevision: rec.contentRevision,
      publishedRevision: rec.publishedRevision,
      pendingRevision: rec.pendingRevision,
      publicationStatus: rec.publicationStatus,
      publicationRef: rec.publicationRef,
      hasUnpublishedChanges: rec.publishedRevision !== null
        && rec.publishedRevision !== rec.contentRevision,
      // সংখ্যা আসল রেকর্ড গুনে; শুধু নিজের নিয়োগকর্তার দৃশ্যে।
      applicationCount: apps.length,
      activeApplicationCount: apps.filter(
        (a) => a.status !== "withdrawn").length,
      publishPortBound: this.publishPortBound(),
      applicationPortBound: this.applicationPortBound(),
      auditChain: false };
  }
  #applicationView(rec, viewer) {
    // প্রত্যাহারের পর নিয়োগকর্তার কাছে ব্যক্তিগত তথ্য থাকে না;
    // আবেদনকারী নিজের রেকর্ড পুরোটাই দেখেন।
    const redacted = viewer === "employer"
      && rec.status === "withdrawn";
    return { applicationId: rec.applicationId,
      postingId: rec.postingId, status: rec.status,
      coverNote: redacted ? null : rec.coverNote,
      cvProfileId: redacted || rec.cvCheckStatus !== "cv_confirmed"
        ? null : rec.cvProfileId,
      cvCheckStatus: rec.cvCheckStatus,
      adultDeclaration: rec.adultDeclaration,
      ageVerified: false,
      notificationStatus: rec.notificationStatus,
      notificationRef: rec.notificationRef,
      statusNotificationStatus: rec.statusNotificationStatus,
      revision: rec.revision, auditChain: false };
  }

  // ---- নিয়োগকর্তা যাচাই ----
  submitEmployerVerification(actor, body = {}) {
    this.#role(actor, "employer");
    this.#body(body, ["employerNameBn", "employerNameEn",
      "documentFileId"]);
    this.#writable();
    const employerNameBn = this.#plain(body.employerNameBn, 2, 200);
    const employerNameEn = this.#plain(body.employerNameEn, 2, 200);
    if (typeof body.documentFileId !== "string"
      || !REF_RE.test(body.documentFileId)
      || MARKUP_RE.test(body.documentFileId)) fail("VALIDATION");
    const existing = this.#verificationOf(actor.tenantId);
    if (existing?.status === "under_review")
      fail("EMPLOYER_UNDER_REVIEW", 422);
    if (existing && existing.documentFileId === body.documentFileId
      && existing.employerNameBn === employerNameBn
      && existing.employerNameEn === employerNameEn)
      return { ...this.#verificationView(existing),
        alreadySubmitted: true };
    const rec = { tenantId: actor.tenantId, employerNameBn,
      employerNameEn, documentFileId: body.documentFileId,
      status: "pending", previousStatus: null, flagReason: null,
      verificationStatus: "pending_review",
      verificationRef: null, reviewedBy: null,
      revision: (existing?.revision ?? 0) + 1 };
    this.verifications.set(actor.tenantId, rec);
    this.#audit(actor, "job_board.verification_submitted",
      actor.tenantId);
    return { ...this.#verificationView(rec),
      alreadySubmitted: false };
  }
  getEmployerVerification(actor) {
    this.#role(actor, "employer");
    return this.#verificationView(
      this.#verificationOf(actor.tenantId));
  }
  listVerificationQueue(actor) {
    this.#role(actor, "moderator");
    const rows = [...this.verifications.values()]
      .filter((v) => ["pending", "under_review"].includes(v.status))
      .sort((a, b) => a.tenantId.localeCompare(b.tenantId))
      .map((v) => this.#verificationView(v));
    return { verifications: rows, total: rows.length,
      verificationPortBound: this.verificationPortBound(),
      auditChain: false };
  }
  // মডারেটরের সিদ্ধান্ত: approve তবু নথি-পোর্ট নিশ্চিত না করলে
  // pending থাকে (verified নয়)। reject ও under_review কড়া করা
  // বন্ধ-অবস্থাতেও চলে; clear_flag শিথিল করা, তাই বন্ধে চলে না।
  async reviewEmployerVerification(actor, body = {}) {
    this.#role(actor, "moderator");
    this.#body(body, ["employerTenantId", "decision", "reason"]);
    if (!ID_RE.test(body.employerTenantId ?? "")) fail("VALIDATION");
    if (!["approve", "reject", "clear_flag"]
      .includes(body.decision)) fail("VALIDATION");
    if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED");
    const rec = this.#verificationOf(body.employerTenantId);
    if (!rec) fail("NOT_FOUND", 404);
    if (body.decision === "reject") {
      if (rec.status === "rejected")
        return { ...this.#verificationView(rec),
          alreadyReviewed: true };
      rec.status = "rejected";
      rec.verificationStatus = "rejected";
      rec.verificationRef = null;
      rec.reviewedBy = actor.actorId; rec.revision++;
      this.#audit(actor, "job_board.verification_rejected",
        rec.tenantId);
      return { ...this.#verificationView(rec),
        alreadyReviewed: false };
    }
    this.#writable();
    if (body.decision === "clear_flag") {
      if (rec.status !== "under_review")
        fail("INVALID_STATE", 409);
      rec.status = rec.previousStatus ?? "pending";
      rec.previousStatus = null; rec.flagReason = null;
      rec.reviewedBy = actor.actorId; rec.revision++;
      this.#audit(actor, "job_board.verification_flag_cleared",
        rec.tenantId);
      return { ...this.#verificationView(rec),
        alreadyReviewed: false };
    }
    if (rec.status === "under_review")
      fail("EMPLOYER_UNDER_REVIEW", 422);
    if (rec.status === "verified")
      return { ...this.#verificationView(rec),
        alreadyReviewed: true };
    if (rec.status !== "pending") fail("INVALID_STATE", 409);
    let verdict = { ok: false, reason: "port_unbound" };
    let verificationRef = null;
    if (this.verificationPortBound()) {
      const result = await this.#callPort(this.verificationPort, {
        tenantId: rec.tenantId, documentFileId: rec.documentFileId });
      if (!result || result.verified !== true) {
        verdict = { ok: false, reason: result
          ? "port_declined" : "port_failed" };
      } else if ((result.tenantId !== undefined
          && result.tenantId !== rec.tenantId)
        || (result.documentFileId !== undefined
          && result.documentFileId !== rec.documentFileId)
        || typeof result.verificationRef !== "string"
        || result.verificationRef.trim().length < 3) {
        verdict = { ok: false, reason: "port_mismatch" };
      } else {
        verdict = { ok: true, reason: "verified" };
        verificationRef = result.verificationRef.slice(0, 255);
      }
    }
    rec.reviewedBy = actor.actorId; rec.revision++;
    if (verdict.ok) {
      rec.status = "verified";
      rec.verificationStatus = "verified";
      rec.verificationRef = verificationRef;
    } else {
      rec.status = "pending";
      rec.verificationStatus = `pending_${verdict.reason}`;
      rec.verificationRef = null;
    }
    this.#audit(actor, verdict.ok
      ? "job_board.verification_verified"
      : "job_board.verification_pending",
    rec.tenantId, verdict.ok ? "ok" : "pending");
    return { ...this.#verificationView(rec),
      alreadyReviewed: false };
  }

  // ---- বিজ্ঞপ্তি ----
  createPosting(actor, body = {}) {
    this.#role(actor, "employer");
    this.#body(body, ["titleBn", "titleEn", "descriptionBn",
      "descriptionEn", "skillTags", "locationLabelBn",
      "locationLabelEn", "closesLabelBn", "closesLabelEn",
      "employmentType", "workMode", "minimumAgeYears",
      "idempotencyKey"]);
    this.#writable();
    if (!ID_RE.test(body.idempotencyKey ?? "")) fail("VALIDATION");
    const content = this.#postingContent(body);
    this.#guardContent(actor, content);
    this.#requireVerifiedEmployer(actor);
    const postingId = shortId("job",
      [actor.tenantId, body.idempotencyKey]);
    const existing = this.#posting(postingId);
    if (existing) {
      if (existing.tenantId !== actor.tenantId
        || digest(existing.content) !== digest(content))
        fail("VALIDATION");
      return { ...this.#postingView(existing),
        alreadyExists: true };
    }
    const own = [...this.postings.values()]
      .filter((p) => p.tenantId === actor.tenantId);
    if (own.length >= this.maxPostingsPerTenant)
      fail("LIMIT_REACHED", 409);
    const duplicate = own.find((p) =>
      ["draft", "in_review", "publish_pending", "published"]
        .includes(p.status)
      && digest(p.content) === digest(content));
    if (duplicate) fail("DUPLICATE_POSTING", 409);
    const rec = { postingId, tenantId: actor.tenantId, content,
      status: "draft", reviewStatus: "none",
      createdBy: actor.actorId, lastEditedBy: actor.actorId,
      reviewedBy: null, closeReason: null,
      revision: 1, contentRevision: 1,
      publishedRevision: null, pendingRevision: null,
      publicationStatus: "not_published", publicationRef: null,
      publishedSnapshot: null };
    this.postings.set(postingId, rec);
    this.#audit(actor, "job_board.posting_created", postingId);
    return { ...this.#postingView(rec), alreadyExists: false };
  }
  listMyPostings(actor) {
    this.#role(actor, "employer");
    const rows = [...this.postings.values()]
      .filter((p) => p.tenantId === actor.tenantId)
      .sort((a, b) => a.postingId.localeCompare(b.postingId))
      .map((p) => this.#postingView(p));
    return { postings: rows, total: rows.length,
      published: rows.filter((p) => p.status === "published")
        .length,
      closed: rows.filter((p) => p.status === "closed").length,
      publishPortBound: this.publishPortBound(),
      auditChain: false };
  }
  getPosting(actor, postingId) {
    this.#actor(actor);
    const rec = this.#posting(postingId);
    if (rec && actor.role === "employer"
      && rec.tenantId === actor.tenantId)
      return this.#postingView(rec);
    if (rec && actor.role === "moderator"
      && ["in_review", "publish_pending", "published"]
        .includes(rec.status)) {
      const view = this.#postingView(rec);
      delete view.applicationCount;
      delete view.activeApplicationCount;
      return view;
    }
    // অন্য ভাড়াটে/খসড়া: প্রকাশ্য রূপ ছাড়া অস্তিত্বহীন।
    const pub = this.#publicPosting(postingId);
    return { ...structuredClone(pub.publishedSnapshot),
      status: "published", publicVisible: true, auditChain: false };
  }
  // প্রকাশ্য খোঁজা ও ছাঁকনি: শুধু প্রকাশিত snapshot; খালি ফল সৎ ০।
  searchPublic(filters = {}) {
    const { query = "", skill = "", location = "",
      employmentType = "", workMode = "" } = filters ?? {};
    for (const v of [query, skill, location])
      if (typeof v !== "string" || v.length > 200)
        fail("VALIDATION");
    if (employmentType
      && !EMPLOYMENT_TYPES.includes(employmentType))
      fail("VALIDATION");
    if (workMode && !WORK_MODES.includes(workMode))
      fail("VALIDATION");
    const q = query.trim().toLowerCase();
    const sk = skill.trim().toLowerCase();
    const loc = location.trim().toLowerCase();
    const rows = [...this.postings.values()]
      .filter((p) => p.status === "published"
        && p.publishedSnapshot !== null)
      .map((p) => structuredClone(p.publishedSnapshot))
      .filter((s) => !q || [s.titleBn, s.titleEn,
        s.descriptionBn, s.descriptionEn, ...s.skillTags]
        .join(" ").toLowerCase().includes(q))
      .filter((s) => !sk || s.skillTags.includes(sk))
      .filter((s) => !loc || [s.locationLabelBn, s.locationLabelEn]
        .join(" ").toLowerCase().includes(loc))
      .filter((s) => !employmentType
        || s.employmentType === employmentType)
      .filter((s) => !workMode || s.workMode === workMode)
      .sort((a, b) => a.postingId.localeCompare(b.postingId));
    return { postings: rows, total: rows.length,
      auditChain: false };
  }
  updatePosting(actor, postingId, body = {}) {
    this.#role(actor, "employer");
    this.#body(body, ["titleBn", "titleEn", "descriptionBn",
      "descriptionEn", "skillTags", "locationLabelBn",
      "locationLabelEn", "closesLabelBn", "closesLabelEn",
      "employmentType", "workMode", "minimumAgeYears",
      "expectedRevision"]);
    this.#writable();
    const rec = this.#ownPosting(actor, postingId);
    if (["closed", "withdrawn"].includes(rec.status))
      fail("INVALID_STATE", 409);
    this.#expected(rec, body);
    const content = this.#postingContent(body, rec.content);
    this.#guardContent(actor, content);
    this.#requireVerifiedEmployer(actor);
    if (digest(content) === digest(rec.content))
      return { ...this.#postingView(rec), alreadySaved: true };
    const duplicate = [...this.postings.values()].find((p) =>
      p.postingId !== rec.postingId
      && p.tenantId === actor.tenantId
      && ["draft", "in_review", "publish_pending", "published"]
        .includes(p.status)
      && digest(p.content) === digest(content));
    if (duplicate) fail("DUPLICATE_POSTING", 409);
    rec.content = content;
    rec.revision++; rec.contentRevision++;
    rec.lastEditedBy = actor.actorId;
    // খসড়া বদলালে আগের পর্যালোচনা/pending দাবি নতুন লেখার নয়;
    // প্রকাশিত থাকলে দর্শক পুরোনো snapshot-ই দেখে।
    if (rec.reviewStatus !== "none") {
      rec.reviewStatus = "none";
      if (rec.status === "in_review")
        rec.status = rec.publishedRevision !== null
          ? "published" : "draft";
    }
    if (rec.pendingRevision !== null
      && rec.pendingRevision !== rec.contentRevision) {
      rec.pendingRevision = null;
      rec.publicationStatus = rec.publishedRevision !== null
        ? "published" : "not_published";
      if (rec.status === "publish_pending") rec.status = "draft";
    }
    this.#audit(actor, "job_board.posting_updated", rec.postingId);
    return { ...this.#postingView(rec), alreadySaved: false };
  }
  submitPosting(actor, postingId, body = {}) {
    this.#role(actor, "employer");
    this.#body(body, ["expectedRevision"]);
    this.#writable();
    const rec = this.#ownPosting(actor, postingId);
    if (["closed", "withdrawn"].includes(rec.status))
      fail("INVALID_STATE", 409);
    this.#expected(rec, body);
    // সংরক্ষিত লেখা আবার পুরো যাচাই (ফি/শিশু-শ্রম নিয়মসহ)।
    const content = this.#postingContent(rec.content);
    this.#guardContent(actor, content);
    this.#requireVerifiedEmployer(actor);
    if (rec.reviewStatus === "in_review")
      return { ...this.#postingView(rec), alreadySubmitted: true };
    rec.reviewStatus = "in_review";
    if (rec.publishedRevision === null) rec.status = "in_review";
    rec.revision++;
    this.#audit(actor, "job_board.posting_submitted", rec.postingId);
    return { ...this.#postingView(rec), alreadySubmitted: false };
  }
  listReviewQueue(actor) {
    this.#role(actor, "moderator");
    const rows = [...this.postings.values()]
      .filter((p) => p.reviewStatus === "in_review")
      .sort((a, b) => a.postingId.localeCompare(b.postingId))
      .map((p) => {
        const view = this.#postingView(p);
        delete view.applicationCount;
        delete view.activeApplicationCount;
        return view;
      });
    return { postings: rows, total: rows.length, auditChain: false };
  }
  reviewPosting(actor, postingId, body = {}) {
    this.#role(actor, "moderator");
    this.#body(body, ["decision", "reason"]);
    if (!["approve", "reject"].includes(body.decision))
      fail("VALIDATION");
    if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED");
    const rec = this.#posting(postingId);
    if (!rec || rec.reviewStatus !== "in_review")
      fail("NOT_FOUND", 404);
    if (body.decision === "approve") this.#writable();
    rec.reviewedBy = actor.actorId; rec.revision++;
    if (body.decision === "approve") {
      rec.reviewStatus = "approved";
    } else {
      rec.reviewStatus = "changes_requested";
      rec.pendingRevision = null;
      if (rec.status === "in_review")
        rec.status = rec.publishedRevision !== null
          ? "published" : "draft";
    }
    this.#audit(actor, body.decision === "approve"
      ? "job_board.posting_approved"
      : "job_board.posting_changes_requested", rec.postingId);
    const view = this.#postingView(rec);
    delete view.applicationCount;
    delete view.activeApplicationCount;
    return view;
  }
  async publishPosting(actor, postingId, body = {}) {
    this.#role(actor, "employer");
    this.#body(body, ["expectedRevision"]);
    this.#writable();
    const rec = this.#ownPosting(actor, postingId);
    if (["closed", "withdrawn"].includes(rec.status))
      fail("INVALID_STATE", 409);
    if (rec.publishedRevision === rec.contentRevision
      && rec.pendingRevision === null)
      return { ...this.#postingView(rec), alreadyPublished: true };
    if (rec.reviewStatus !== "approved"
      && rec.pendingRevision !== rec.contentRevision)
      fail("INVALID_STATE", 409);
    this.#expected(rec, body);
    const content = this.#postingContent(rec.content);
    this.#guardContent(actor, content);
    this.#requireVerifiedEmployer(actor);
    const revision = rec.contentRevision;
    const startRevision = rec.revision;
    const snapshot = this.#publicSnapshot(rec);
    const contentHash = digest(snapshot);
    let verdict = { ok: false, reason: "port_unbound" };
    let publicationRef = null;
    if (this.publishPortBound()) {
      const result = await this.#callPort(this.publishPort, {
        tenantId: rec.tenantId, postingId: rec.postingId,
        revision, contentHash });
      if (!result || result.published !== true) {
        verdict = { ok: false, reason: result
          ? "port_declined" : "port_failed" };
      } else if ((result.postingId !== undefined
          && result.postingId !== rec.postingId)
        || (result.revision !== undefined
          && result.revision !== revision)
        || (result.contentHash !== undefined
          && result.contentHash !== contentHash)
        || typeof result.publicationRef !== "string"
        || result.publicationRef.trim().length < 3) {
        verdict = { ok: false, reason: "port_mismatch" };
      } else {
        verdict = { ok: true, reason: "published" };
        publicationRef = result.publicationRef.slice(0, 255);
      }
    }
    if (rec.revision !== startRevision
      || ["closed", "withdrawn"].includes(rec.status))
      verdict = { ok: false, reason: "revision_changed" };
    rec.revision++;
    if (verdict.ok) {
      rec.publishedRevision = revision;
      rec.publishedSnapshot = snapshot;
      rec.pendingRevision = null;
      rec.status = "published";
      rec.reviewStatus = "none";
      rec.publicationStatus = "published";
      rec.publicationRef = publicationRef;
    } else {
      rec.pendingRevision = revision;
      rec.publicationStatus = `pending_${verdict.reason}`;
      rec.status = rec.publishedRevision !== null
        ? "published" : "publish_pending";
      if (rec.publishedRevision === null) rec.publicationRef = null;
    }
    this.#audit(actor, verdict.ok
      ? "job_board.posting_published"
      : "job_board.posting_publish_pending",
    rec.postingId, verdict.ok ? "ok" : "pending");
    return { ...this.#postingView(rec), alreadyPublished: false };
  }
  // বন্ধ করা (পদ পূরণ/মেয়াদ শেষ) ও প্রত্যাহার বন্ধ-অবস্থাতেও চলে;
  // মোছার পদ্ধতি নেই, ইতিহাস অক্ষত। তারিখ/সময় ধরা হয় না বলে
  // মেয়াদ-শেষ নিজে থেকে ঘটে না — নিয়োগকর্তা/মডারেটর বন্ধ করেন।
  closePosting(actor, postingId, body = {}) {
    this.#role(actor, "employer", "moderator");
    this.#body(body, ["closeReason", "reason"]);
    if (!CLOSE_REASONS.includes(body.closeReason))
      fail("VALIDATION");
    if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED");
    const rec = actor.role === "employer"
      ? this.#ownPosting(actor, postingId)
      : this.#posting(postingId);
    if (!rec) fail("NOT_FOUND", 404);
    if (rec.status === "closed")
      return { ...this.#postingView(rec), alreadyClosed: true };
    if (rec.status !== "published"
      && rec.status !== "publish_pending")
      fail("INVALID_STATE", 409);
    rec.status = "closed";
    rec.closeReason = body.closeReason;
    rec.reviewStatus = "none";
    rec.pendingRevision = null;
    rec.publicationStatus = "closed";
    rec.revision++;
    this.#audit(actor, "job_board.posting_closed", rec.postingId);
    return { ...this.#postingView(rec), alreadyClosed: false };
  }
  withdrawPosting(actor, postingId, body = {}) {
    this.#role(actor, "employer", "moderator");
    this.#body(body, ["reason"]);
    if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED");
    const rec = actor.role === "employer"
      ? this.#ownPosting(actor, postingId)
      : this.#posting(postingId);
    if (!rec) fail("NOT_FOUND", 404);
    if (rec.status === "withdrawn")
      return { ...this.#postingView(rec), alreadyWithdrawn: true };
    rec.status = "withdrawn";
    rec.reviewStatus = "none";
    rec.pendingRevision = null;
    rec.publicationStatus = "withdrawn";
    rec.publicationRef = null;
    rec.revision++;
    this.#audit(actor, "job_board.posting_withdrawn", rec.postingId);
    return { ...this.#postingView(rec), alreadyWithdrawn: false };
  }

  // ---- আবেদন ----
  async #notify(kind, rec) {
    if (!this.applicationPortBound())
      return { status: "not_sent", ref: null };
    const result = await this.#callPort(this.applicationPort, {
      kind, postingId: rec.postingId,
      applicationId: rec.applicationId });
    if (result && result.notified === true
      && (result.applicationId === undefined
        || result.applicationId === rec.applicationId)
      && typeof result.notificationRef === "string"
      && result.notificationRef.trim().length >= 3)
      return { status: "notified",
        ref: result.notificationRef.slice(0, 255) };
    return { status: result ? "pending_port_declined"
      : "pending_port_failed", ref: null };
  }
  async apply(actor, postingId, body = {}, sourceRef = null) {
    this.#role(actor, "applicant");
    this.#body(body, ["coverNote", "cvProfileId", "adultDeclaration",
      "idempotencyKey", "honeypot"]);
    this.#writable();
    const posting = this.#posting(postingId);
    if (!posting || posting.publishedSnapshot === null
      || ["draft", "in_review", "publish_pending"]
        .includes(posting.status)) fail("NOT_FOUND", 404);
    if (posting.status !== "published") fail("POSTING_CLOSED", 409);
    if (body.honeypot !== undefined && body.honeypot !== "")
      fail("SPAM_REJECTED", 422);
    if (body.adultDeclaration !== true)
      fail("ADULT_DECLARATION_REQUIRED", 422);
    const coverNote = this.#plain(body.coverNote, 10, 3000);
    if (FEE_RE.test(coverNote) || PERSONAL_RE.test(coverNote))
      fail("PERSONAL_DATA_FORBIDDEN", 422);
    if (typeof body.cvProfileId !== "string"
      || !REF_RE.test(body.cvProfileId)
      || MARKUP_RE.test(body.cvProfileId)) fail("VALIDATION");
    if (!ID_RE.test(body.idempotencyKey ?? "")) fail("VALIDATION");
    const applicationId = shortId("app",
      [posting.postingId, actor.tenantId, actor.actorId]);
    const existing = this.applications.get(applicationId);
    if (existing && existing.status !== "withdrawn") {
      // একই ব্যক্তির দ্বৈত আবেদন: একই রেকর্ড, দ্বিতীয়টি নয়।
      return { ...this.#applicationView(existing, "applicant"),
        alreadyApplied: true };
    }
    const mine = [...this.applications.values()].filter((a) =>
      a.applicantTenantId === actor.tenantId
      && a.applicantId === actor.actorId
      && a.status !== "withdrawn");
    if (!existing && mine.length >= this.maxApplicationsPerApplicant)
      fail("LIMIT_REACHED", 409);
    const forPosting = [...this.applications.values()]
      .filter((a) => a.postingId === posting.postingId);
    if (!existing
      && forPosting.length >= this.maxApplicationsPerPosting)
      fail("LIMIT_REACHED", 409);
    if (sourceRef !== null && forPosting.filter(
      (a) => a.sourceRef === sourceRef).length >= 20)
      fail("SPAM_REJECTED", 422);
    const rec = existing ?? { applicationId,
      postingId: posting.postingId,
      employerTenantId: posting.tenantId,
      applicantTenantId: actor.tenantId,
      applicantId: actor.actorId, revision: 0 };
    rec.coverNote = coverNote;
    rec.cvProfileId = body.cvProfileId;
    rec.adultDeclaration = true;
    rec.status = "submitted";
    rec.cvCheckStatus = "pending_port_unbound";
    rec.notificationStatus = "not_sent";
    rec.notificationRef = null;
    rec.statusNotificationStatus = "not_sent";
    rec.sourceRef = typeof sourceRef === "string"
      ? sourceRef.slice(0, 128) : null;
    rec.revision++;
    this.applications.set(applicationId, rec);
    // সিভি-মালিকানা ও সম্মতি পোর্ট নিশ্চিত না করলে সিভি-সূত্র
    // নিয়োগকর্তার কাছে যায় না (অন্যের সিভি ফাঁসের পথ বন্ধ)।
    if (this.cvPortBound()) {
      const result = await this.#callPort(this.cvPort, {
        applicantTenantId: actor.tenantId,
        applicantId: actor.actorId, cvProfileId: rec.cvProfileId });
      if (result && result.owned === true
        && result.consent === true
        && (result.cvProfileId === undefined
          || result.cvProfileId === rec.cvProfileId)) {
        rec.cvCheckStatus = "cv_confirmed";
      } else {
        rec.cvCheckStatus = result ? "pending_port_declined"
          : "pending_port_failed";
      }
    }
    const note = await this.#notify("application_submitted", rec);
    rec.notificationStatus = note.status;
    rec.notificationRef = note.ref;
    this.#audit(actor, "job_board.application_submitted",
      rec.applicationId,
      note.status === "notified" ? "ok" : "pending");
    return { ...this.#applicationView(rec, "applicant"),
      alreadyApplied: false };
  }
  listMyApplications(actor) {
    this.#role(actor, "applicant");
    const rows = [...this.applications.values()]
      .filter((a) => a.applicantTenantId === actor.tenantId
        && a.applicantId === actor.actorId)
      .sort((a, b) => a.applicationId
        .localeCompare(b.applicationId))
      .map((a) => {
        const posting = this.#posting(a.postingId);
        return { ...this.#applicationView(a, "applicant"),
          postingTitleBn: posting?.content.titleBn ?? null,
          postingTitleEn: posting?.content.titleEn ?? null,
          postingStatus: posting?.status ?? null };
      });
    return { applications: rows, total: rows.length,
      applicationPortBound: this.applicationPortBound(),
      auditChain: false };
  }
  getMyApplication(actor, applicationId) {
    this.#role(actor, "applicant");
    const rec = this.applications.get(applicationId);
    if (!rec || rec.applicantTenantId !== actor.tenantId
      || rec.applicantId !== actor.actorId) fail("NOT_FOUND", 404);
    return this.#applicationView(rec, "applicant");
  }
  // নিয়োগকর্তার আবেদন-তালিকা: শুধু নিজের ভাড়াটের বিজ্ঞপ্তির;
  // অন্যের বিজ্ঞপ্তি/আবেদন আইডি বদলেও NOT_FOUND। মডারেটর এখানে
  // ঢুকতে পারেন না — আবেদনকারীর তথ্য তাঁর কাছে যায় না।
  listPostingApplications(actor, postingId) {
    this.#role(actor, "employer");
    const posting = this.#ownPosting(actor, postingId);
    const rows = [...this.applications.values()]
      .filter((a) => a.postingId === posting.postingId)
      .sort((a, b) => a.applicationId
        .localeCompare(b.applicationId))
      .map((a) => this.#applicationView(a, "employer"));
    return { postingId: posting.postingId, applications: rows,
      total: rows.length,
      activeTotal: rows.filter((a) => a.status !== "withdrawn")
        .length,
      auditChain: false };
  }
  async updateApplicationStatus(actor, applicationId, body = {}) {
    this.#role(actor, "employer");
    this.#body(body, ["nextStatus", "expectedRevision"]);
    this.#writable();
    if (!["in_review", "shortlisted", "rejected"]
      .includes(body.nextStatus)) fail("VALIDATION");
    const rec = this.applications.get(applicationId);
    if (!rec || rec.employerTenantId !== actor.tenantId)
      fail("NOT_FOUND", 404);
    this.#expected(rec, body);
    if (rec.status === "withdrawn" || rec.status === "rejected")
      fail("INVALID_STATE", 409);
    if (rec.status === body.nextStatus)
      return { ...this.#applicationView(rec, "employer"),
        alreadyCurrent: true };
    rec.status = body.nextStatus;
    rec.revision++;
    const note = await this.#notify("application_status_changed",
      rec);
    rec.statusNotificationStatus = note.status;
    if (note.ref) rec.notificationRef = note.ref;
    this.#audit(actor, "job_board.application_status_changed",
      rec.applicationId,
      note.status === "notified" ? "ok" : "pending");
    return { ...this.#applicationView(rec, "employer"),
      alreadyCurrent: false };
  }
  // আবেদন প্রত্যাহার বন্ধ-অবস্থাতেও চলে; এরপর নিয়োগকর্তার কাছে
  // cover note ও সিভি-সূত্র আর থাকে না।
  withdrawApplication(actor, applicationId, body = {}) {
    this.#role(actor, "applicant");
    this.#body(body, ["reason"]);
    if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED");
    const rec = this.applications.get(applicationId);
    if (!rec || rec.applicantTenantId !== actor.tenantId
      || rec.applicantId !== actor.actorId) fail("NOT_FOUND", 404);
    if (rec.status === "withdrawn")
      return { ...this.#applicationView(rec, "applicant"),
        alreadyWithdrawn: true };
    rec.status = "withdrawn";
    rec.revision++;
    this.#audit(actor, "job_board.application_withdrawn",
      rec.applicationId);
    return { ...this.#applicationView(rec, "applicant"),
      alreadyWithdrawn: false };
  }

  // ---- রিপোর্ট ও মডারেশন ----
  reportPosting(actor, postingId, body = {}) {
    this.#role(actor, "applicant", "viewer", "employer");
    this.#body(body, ["reasonCategory", "reason", "idempotencyKey"]);
    // রিপোর্ট নিরাপত্তার পথ: বন্ধ-অবস্থাতেও চলে।
    const posting = this.#publicPosting(postingId);
    if (actor.role === "employer"
      && posting.tenantId === actor.tenantId) fail("VALIDATION");
    if (!REPORT_CATEGORIES.includes(body.reasonCategory))
      fail("VALIDATION");
    const reason = this.#plain(body.reason, 3, 1000);
    if (!ID_RE.test(body.idempotencyKey ?? "")) fail("VALIDATION");
    const reportId = shortId("rep",
      [posting.postingId, actor.tenantId, actor.actorId]);
    const existing = this.reports.get(reportId);
    if (existing && existing.status === "pending")
      return { reportId, postingId: posting.postingId,
        status: existing.status, alreadyReported: true,
        auditChain: false };
    const forPosting = [...this.reports.values()]
      .filter((r) => r.postingId === posting.postingId);
    if (!existing && forPosting.length >= this.maxReportsPerPosting)
      fail("LIMIT_REACHED", 409);
    const rec = existing ?? { reportId,
      postingId: posting.postingId,
      employerTenantId: posting.tenantId,
      reporterTenantId: actor.tenantId,
      reporterId: actor.actorId, revision: 0 };
    rec.reasonCategory = body.reasonCategory;
    rec.reason = reason;
    rec.status = "pending";
    rec.reviewedBy = null;
    rec.revision++;
    this.reports.set(reportId, rec);
    this.#audit(actor, "job_board.posting_reported", reportId);
    return { reportId, postingId: posting.postingId,
      status: rec.status, alreadyReported: false,
      auditChain: false };
  }
  listReports(actor) {
    this.#role(actor, "moderator");
    const rows = [...this.reports.values()]
      .sort((a, b) => a.reportId.localeCompare(b.reportId))
      .map((r) => ({ reportId: r.reportId, postingId: r.postingId,
        reasonCategory: r.reasonCategory, reason: r.reason,
        status: r.status, reviewedBy: r.reviewedBy,
        revision: r.revision }));
    return { reports: rows, total: rows.length,
      pending: rows.filter((r) => r.status === "pending").length,
      auditChain: false };
  }
  reviewReport(actor, reportId, body = {}) {
    this.#role(actor, "moderator");
    this.#body(body, ["decision", "reason"]);
    if (!["dismiss", "withdraw_posting", "close_posting"]
      .includes(body.decision)) fail("VALIDATION");
    if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED");
    const rec = this.reports.get(reportId);
    if (!rec) fail("NOT_FOUND", 404);
    if (rec.status !== "pending")
      return { reportId, status: rec.status,
        alreadyReviewed: true, auditChain: false };
    const posting = this.#posting(rec.postingId);
    if (body.decision === "withdraw_posting" && posting
      && posting.status !== "withdrawn") {
      posting.status = "withdrawn";
      posting.reviewStatus = "none";
      posting.pendingRevision = null;
      posting.publicationStatus = "withdrawn";
      posting.publicationRef = null;
      posting.revision++;
      const ver = this.#verificationOf(posting.tenantId);
      if (ver && ver.status !== "under_review") {
        ver.previousStatus = ver.status;
        ver.status = "under_review";
        ver.flagReason = rec.reasonCategory;
        ver.revision++;
      }
    }
    if (body.decision === "close_posting" && posting
      && posting.status === "published") {
      posting.status = "closed";
      posting.closeReason = "other";
      posting.publicationStatus = "closed";
      posting.revision++;
    }
    rec.status = body.decision === "dismiss"
      ? "dismissed" : "actioned";
    rec.reviewedBy = actor.actorId;
    rec.revision++;
    this.#audit(actor, "job_board.report_reviewed", reportId);
    return { reportId, postingId: rec.postingId,
      status: rec.status, postingStatus: posting?.status ?? null,
      alreadyReviewed: false, auditChain: false };
  }

  screenData(actor) {
    this.#actor(actor);
    const publicPostings = this.searchPublic({}).postings;
    return { role: actor.role, actorId: actor.actorId,
      publicPostings,
      myPostings: actor.role === "employer"
        ? this.listMyPostings(actor).postings : [],
      verification: actor.role === "employer"
        ? this.getEmployerVerification(actor) : null,
      myApplications: actor.role === "applicant"
        ? this.listMyApplications(actor).applications : [],
      reviewQueue: actor.role === "moderator"
        ? this.listReviewQueue(actor).postings : [],
      verificationQueue: actor.role === "moderator"
        ? this.listVerificationQueue(actor).verifications : [],
      reports: actor.role === "moderator"
        ? this.listReports(actor).reports : [],
      writesFrozen: this.#frozen(),
      publishPortBound: this.publishPortBound(),
      applicationPortBound: this.applicationPortBound(),
      verificationPortBound: this.verificationPortBound(),
      cvPortBound: this.cvPortBound(),
      auditChain: false };
  }
  auditTrail(actor) {
    this.#role(actor, "employer", "moderator");
    // অডিট সারি সবসময় নিজের ভাড়াটেরই — মডারেটরও অন্য
    // ভাড়াটের অডিট দেখেন না (merge অডিট-ফাঁস সংশোধন)।
    const own = this.audit.filter(
      (e) => e.tenantId === actor.tenantId);
    return { entries: structuredClone(own), total: own.length,
      auditDropped: this.auditDropped, auditChain: false };
  }
  stats(actor) {
    this.#role(actor, "employer", "moderator");
    const postings = [...this.postings.values()].filter((p) =>
      p.tenantId === actor.tenantId);
    const byStatus = {};
    for (const s of POSTING_STATES) byStatus[s] = 0;
    for (const p of postings) byStatus[p.status]++;
    const ids = new Set(postings.map((p) => p.postingId));
    const apps = [...this.applications.values()]
      .filter((a) => ids.has(a.postingId));
    return { postings: postings.length, byStatus,
      published: byStatus.published, closed: byStatus.closed,
      publishPending: byStatus.publish_pending,
      applications: apps.length,
      activeApplications: apps.filter(
        (a) => a.status !== "withdrawn").length,
      reportsPending: [...this.reports.values()].filter((r) =>
        r.status === "pending"
        && r.employerTenantId === actor.tenantId).length,
      publishPortBound: this.publishPortBound(),
      applicationPortBound: this.applicationPortBound(),
      verificationPortBound: this.verificationPortBound(),
      cvPortBound: this.cvPortBound(),
      writesFrozen: this.#frozen(), auditChain: false,
      customers: 0, revenue: 0, pilot: 0 };
  }
}
