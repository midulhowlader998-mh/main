import { randomUUID } from "node:crypto";
import { fail } from "./errors.js";
import { KillSwitch } from "./kill-switch.js";
import {
  ageYears, assertCapacity, assertDocumentKey, assertEnum, assertId, assertText,
  normalizeAnswers, normalizeDocumentSpecs, normalizeEligibility, normalizeGuardian,
  normalizeIdList, normalizeSections, optChecksum, optDateOfBirth, optEmail,
  optInstitutionType, optIsoDate, optPositiveInt, optScore, optText,
} from "./validation.js";

/**
 * Admission: cycle (intake) + application + document + review + seat.
 *
 * Honest by construction:
 * - A seat is allocated only by an explicit staff decision (`approve`) or a
 *   recorded waitlist promotion, and only while allocated seats
 *   (offered + accepted + enrolled) are strictly below capacity. Approving
 *   into a full cycle waitlists — it never over-offers and never claims a
 *   seat that does not exist. Capacity cannot be cut below seats already
 *   allocated.
 * - An offer requires every required document to be `verified` by staff.
 *   Uploading a document proves nothing: it lands as `submitted`, and only
 *   a staff decision moves it to `verified` / `rejected` (reason required).
 * - Submission requires every required document at least `submitted`;
 *   a rejected/missing document blocks submission and re-submission alike.
 * - Offers expire (`offerValidityDays`); expiry is reflected lazily on any
 *   read/mutation, frees the seat, and promotes the head of the waitlist
 *   (FIFO, or merit score when the cycle says so) — audited, never silent.
 * - Nobody reviews their own application, and only cycle staff (creator,
 *   listed reviewer, or admin) review, verify documents, or change seats.
 *   Applicants act only on their own application.
 * - `enrolled` records that staff/applicant completed enrolment after an
 *   accepted offer. This module collects no fee and verifies no payment;
 *   the parent must gate enrolment on its own payment/identity checks.
 *
 * actorId / applicantId / isAdmin are inputs from the parent's auth layer,
 * not proof of identity; the parent must authenticate and only then pass them.
 */
export const CYCLE_STATUSES = Object.freeze(["draft", "open", "closed", "archived"]);
export const APPLICATION_STATUSES = Object.freeze([
  "draft", "submitted", "under_review", "documents_required",
  "waitlisted", "offered", "accepted", "enrolled",
  "rejected", "declined", "withdrawn", "expired",
]);
export const DOCUMENT_STATUSES = Object.freeze(["pending", "submitted", "verified", "rejected"]);
export const RANKINGS = Object.freeze(["fifo", "merit"]);
export { INSTITUTION_TYPES } from "./validation.js";
/** Statuses holding a seat against capacity. */
export const SEAT_HOLDING_STATUSES = Object.freeze(["offered", "accepted", "enrolled"]);
const TERMINAL = new Set(["rejected", "declined", "withdrawn", "expired"]);
const REVIEWABLE = new Set(["submitted", "under_review", "documents_required", "waitlisted"]);

export class AdmissionService {
  constructor({ now = () => new Date().toISOString(), idGen = (p) => `${p}_${randomUUID()}`,
                killSwitch = {} } = {}) {
    this.now = now;
    this.idGen = idGen;
    this.killSwitch = killSwitch instanceof KillSwitch ? killSwitch : new KillSwitch({ now, ...killSwitch });
    this.cycles = new Map();        // id -> cycle
    this.applications = new Map();  // id -> application
    this.documents = new Map();     // id -> document (one slot per application+key)
    this.reviews = [];              // append-only decision history
    this.audit = [];
    this.idempotency = new Map();   // applicantId|cycleId|key -> {fingerprint, applicationId}
    this.rate = new Map();          // actorId -> [timestamps ms] (new write paths)
  }

  _audit(action, entityId, detail = {}) {
    this.audit.push({ id: this.idGen("aud"), action, entityId, detail, at: this.now() });
  }
  listAudit() { return structuredClone(this.audit); }
  listReviews(applicationId) {
    this._application(applicationId);
    return structuredClone(this.reviews.filter((r) => r.applicationId === applicationId));
  }

  /* ---------------- helpers ---------------- */
  _cycle(id) {
    const c = this.cycles.get(id);
    if (!c) fail("CYCLE_NOT_FOUND", `admission cycle not found: ${id}`);
    return c;
  }
  _application(id) {
    const a = this.applications.get(id);
    if (!a) fail("APPLICATION_NOT_FOUND", `application not found: ${id}`);
    return a;
  }
  _isStaff(cycle, actorId, isAdmin) {
    return Boolean(isAdmin) || actorId === cycle.createdBy || cycle.reviewerIds.includes(actorId);
  }
  _assertStaff(cycle, actorId, isAdmin) {
    assertId(actorId, "actorId");
    if (!this._isStaff(cycle, actorId, isAdmin))
      fail("FORBIDDEN", "only cycle staff (creator, listed reviewer, or admin) may do this");
  }
  _assertApplicant(app, applicantId) {
    assertId(applicantId, "applicantId");
    if (applicantId !== app.applicantId)
      fail("FORBIDDEN", "an applicant may act only on their own application");
  }
  _assertNotSelfReview(app, actorId) {
    if (actorId === app.applicantId) fail("SELF_REVIEW_FORBIDDEN", "nobody may review their own application");
  }
  _applicationsOf(cycleId) {
    return [...this.applications.values()].filter((a) => a.cycleId === cycleId);
  }
  _documentsOf(applicationId) {
    return [...this.documents.values()]
      .filter((d) => d.applicationId === applicationId)
      .sort((a, b) => a.key.localeCompare(b.key));
  }
  _allocated(cycleId) {
    return this._applicationsOf(cycleId).filter((a) => SEAT_HOLDING_STATUSES.includes(a.status)).length;
  }
  _waitlist(cycle) {
    const list = this._applicationsOf(cycle.id).filter((a) => a.status === "waitlisted");
    const byTime = (a, b) =>
      String(a.waitlistedAt).localeCompare(String(b.waitlistedAt)) ||
      String(a.submittedAt).localeCompare(String(b.submittedAt)) ||
      a.id.localeCompare(b.id);
    if (cycle.ranking === "merit")
      list.sort((a, b) => (b.score ?? -1) - (a.score ?? -1) || byTime(a, b));
    else list.sort(byTime);
    return list;
  }
  _requiredDocs(cycle, app) {
    const specs = new Map(cycle.requiredDocuments.filter((s) => s.required).map((s) => [s.key, s]));
    return this._documentsOf(app.id).filter((d) => specs.has(d.key));
  }
  _assertDocumentsSubmitted(cycle, app) {
    const bad = this._requiredDocs(cycle, app).filter((d) => d.status === "pending" || d.status === "rejected");
    if (bad.length)
      fail("DOCUMENTS_INCOMPLETE", "every required document must be submitted before submission",
        { documents: bad.map((d) => ({ key: d.key, status: d.status })) });
  }
  _assertDocumentsVerified(cycle, app) {
    const bad = this._requiredDocs(cycle, app).filter((d) => d.status !== "verified");
    if (bad.length)
      fail("DOCUMENTS_NOT_VERIFIED", "every required document must be verified before a seat is offered",
        { documents: bad.map((d) => ({ key: d.key, status: d.status })) });
  }
  _recordReview(app, { actorId, decision, score = null, note = null, reason = null }) {
    const rec = { id: this.idGen("rev"), applicationId: app.id, cycleId: app.cycleId,
      actorId, decision, score, note, reason, at: this.now() };
    this.reviews.push(rec);
    return rec;
  }
  _touch(app) { app.updatedAt = this.now(); }
  _rate(actorId) {
    const nowMs = Date.parse(this.now());
    const hits = (this.rate.get(actorId) ?? []).filter((t) => nowMs - t < 60000);
    if (hits.length >= 120) fail("RATE_LIMITED", "too many requests; try again in a minute");
    hits.push(nowMs); this.rate.set(actorId, hits);
  }
  _isMinor(app) {
    if (app.isMinor) return true;
    return Boolean(app.dateOfBirth) && ageYears(app.dateOfBirth, this.now()) < 18;
  }
  _assertGuardianConsent(app) {
    if (!this._isMinor(app)) return;
    if (!app.guardian || !app.guardianConsentAt ||
        app.guardianConsentBy !== app.guardian.guardianId)
      fail("GUARDIAN_CONSENT_REQUIRED",
        "a minor applicant needs a declared guardian whose own consent is recorded",
        { hasGuardian: Boolean(app.guardian) });
  }
  _assertEligible(cycle, app) {
    const { minAgeYears, maxAgeYears } = cycle.eligibility ?? {};
    if (minAgeYears == null && maxAgeYears == null) return;
    if (!app.dateOfBirth)
      fail("ELIGIBILITY_UNVERIFIED",
        "this cycle has age eligibility; dateOfBirth is required to verify it");
    const age = ageYears(app.dateOfBirth, this.now());
    if ((minAgeYears != null && age < minAgeYears) ||
        (maxAgeYears != null && age > maxAgeYears))
      fail("NOT_ELIGIBLE", "applicant age is outside this cycle's eligibility",
        { age, minAgeYears, maxAgeYears });
  }
  _sectionOf(cycle, sectionId) {
    return (cycle.sections ?? []).find((x) => x.sectionId === sectionId) ?? null;
  }
  _sectionAllocated(cycleId, sectionId, exceptId = null) {
    return this._applicationsOf(cycleId).filter((a) =>
      a.id !== exceptId && a.sectionId === sectionId &&
      SEAT_HOLDING_STATUSES.includes(a.status)).length;
  }
  /** Preferred section is honoured at offer time only if it has room;
   *  a full preferred section never blocks the cycle seat itself. */
  _tryPreferredSection(cycle, app) {
    if (app.sectionId || !app.preferredSectionId) return;
    const section = this._sectionOf(cycle, app.preferredSectionId);
    if (section && this._sectionAllocated(cycle.id, section.sectionId, app.id) < section.capacity)
      app.sectionId = section.sectionId;
  }
  _releaseSection(app) { app.sectionId = null; }

  /** Offer expiry is time truth: reflect it even while the module is disabled.
   *  The freed seat promotes the waitlist head only if `seats` is enabled. */
  _refreshCycle(cycle) {
    const nowMs = Date.parse(this.now());
    let freed = false;
    for (const app of this._applicationsOf(cycle.id)) {
      if (app.status === "offered" && app.offerExpiresAt && nowMs > Date.parse(app.offerExpiresAt)) {
        app.status = "expired"; this._releaseSection(app); this._touch(app); freed = true;
        this._audit("application.offer_expired", app.id, { cycleId: cycle.id, applicantId: app.applicantId });
      }
    }
    if (freed) this._promoteWaitlist(cycle);
  }
  /** Fill free seats from the waitlist head(s). Never over capacity, never
   *  promotes an applicant whose required documents are not all verified
   *  (such an entry keeps its place and blocks promotion past it in FIFO;
   *  in merit order it is likewise head-of-line — staff must resolve it). */
  _promoteWaitlist(cycle) {
    if (!this.killSwitch.isEnabled("seats")) return [];
    if (cycle.status === "archived") return [];
    const promoted = [];
    while (this._allocated(cycle.id) < cycle.capacity) {
      const [head] = this._waitlist(cycle);
      if (!head) break;
      const unverified = this._requiredDocs(cycle, head).some((d) => d.status !== "verified");
      if (unverified) break;
      head.status = "offered";
      this._tryPreferredSection(cycle, head);
      head.offeredAt = this.now();
      head.offerExpiresAt = new Date(Date.parse(this.now()) + cycle.offerValidityDays * 86400000).toISOString();
      head.waitlistedAt = null;
      this._touch(head);
      this._recordReview(head, { actorId: "system:waitlist-promotion", decision: "promoted_from_waitlist" });
      this._audit("application.promoted", head.id, { cycleId: cycle.id, applicantId: head.applicantId });
      promoted.push(head.id);
    }
    return promoted;
  }
  _publicCycle(cycle) {
    this._refreshCycle(cycle);
    const apps = this._applicationsOf(cycle.id);
    const allocated = this._allocated(cycle.id);
    return { ...structuredClone(cycle),
      seats: { capacity: cycle.capacity, allocated, available: Math.max(0, cycle.capacity - allocated),
        offered: apps.filter((a) => a.status === "offered").length,
        accepted: apps.filter((a) => a.status === "accepted").length,
        enrolled: apps.filter((a) => a.status === "enrolled").length,
        waitlisted: apps.filter((a) => a.status === "waitlisted").length } };
  }
  _publicApplication(app) {
    const cycle = this._cycle(app.cycleId);
    this._refreshCycle(cycle);
    const waitlist = app.status === "waitlisted" ? this._waitlist(cycle) : [];
    return { ...structuredClone(app),
      documents: this._documentsOf(app.id).map((d) => structuredClone(d)),
      waitlistPosition: app.status === "waitlisted" ? waitlist.findIndex((a) => a.id === app.id) + 1 : null };
  }

  /* ---------------- cycles ---------------- */
  createCycle({ actorId, institutionId, title, program = null, session = null,
                capacity, opensAt = null, closesAt = null, offerValidityDays = 7,
                ranking = "fifo", requiredDocuments = [], reviewerIds = [],
                institutionType = null, classId = null, sections = [],
                eligibility = null } = {}) {
    this.killSwitch.assertEnabled("cycles");
    assertId(actorId, "actorId");
    const opens = optIsoDate(opensAt, "opensAt");
    const closes = optIsoDate(closesAt, "closesAt");
    if (opens && closes && Date.parse(closes) <= Date.parse(opens))
      fail("VALIDATION_FAILED", "closesAt must be after opensAt");
    const parsedSections = normalizeSections(sections);
    const parsedCapacity = assertCapacity(capacity);
    if (parsedSections.reduce((n, x) => n + x.capacity, 0) > parsedCapacity)
      fail("VALIDATION_FAILED", "section capacities together exceed cycle capacity",
        { field: "sections" });
    const cycle = {
      id: this.idGen("cyc"), institutionId: assertId(institutionId, "institutionId"),
      institutionType: optInstitutionType(institutionType),
      classId: classId === null || classId === undefined ? null : assertId(classId, "classId"),
      sections: parsedSections, eligibility: normalizeEligibility(eligibility),
      title: assertText(title, "title", 200),
      program: optText(program, "program", 200), session: optText(session, "session", 100),
      status: "draft", capacity: parsedCapacity,
      opensAt: opens, closesAt: closes,
      offerValidityDays: optPositiveInt(offerValidityDays, "offerValidityDays", 365) ?? 7,
      ranking: assertEnum(ranking, RANKINGS, "ranking"),
      requiredDocuments: normalizeDocumentSpecs(requiredDocuments),
      reviewerIds: normalizeIdList(reviewerIds, "reviewerIds"),
      createdBy: actorId, createdAt: this.now(), updatedAt: this.now(),
      openedAt: null, closedAt: null,
    };
    this.cycles.set(cycle.id, cycle);
    this._audit("cycle.created", cycle.id, { institutionId: cycle.institutionId, capacity: cycle.capacity });
    return this._publicCycle(cycle);
  }
  getCycle(cycleId) { return this._publicCycle(this._cycle(cycleId)); }
  listCycles({ institutionId = null, status = null } = {}) {
    return [...this.cycles.values()]
      .filter((c) => (institutionId === null || c.institutionId === institutionId) &&
                     (status === null || c.status === assertEnum(status, CYCLE_STATUSES, "status")))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
      .map((c) => this._publicCycle(c));
  }
  updateCycle(cycleId, patch = {}, { actorId, isAdmin = false } = {}) {
    this.killSwitch.assertEnabled("cycles");
    const cycle = this._cycle(cycleId);
    this._assertStaff(cycle, actorId, isAdmin);
    this._refreshCycle(cycle);
    if (cycle.status === "archived") fail("CYCLE_ARCHIVED", "an archived cycle cannot be changed");
    const allowed = ["title", "program", "session", "opensAt", "closesAt", "offerValidityDays", "ranking", "reviewerIds",
      "institutionType", "classId", "sections", "eligibility"];
    for (const k of Object.keys(patch))
      if (!allowed.includes(k)) fail("VALIDATION_FAILED", `field is not editable here: ${k} (capacity/documents have their own rules)`, { field: k });
    // Meaning is frozen once anyone has applied: ranking/window changes would
    // silently rewrite the terms applicants applied under.
    const hasApplications = this._applicationsOf(cycle.id).some((a) => a.status !== "draft");
    if (hasApplications && ("ranking" in patch || "opensAt" in patch || "closesAt" in patch ||
        "sections" in patch || "eligibility" in patch))
      fail("CYCLE_LOCKED", "ranking, window, sections and eligibility are frozen once applications are submitted");
    if ("title" in patch) cycle.title = assertText(patch.title, "title", 200);
    if ("program" in patch) cycle.program = optText(patch.program, "program", 200);
    if ("session" in patch) cycle.session = optText(patch.session, "session", 100);
    if ("opensAt" in patch) cycle.opensAt = optIsoDate(patch.opensAt, "opensAt");
    if ("closesAt" in patch) cycle.closesAt = optIsoDate(patch.closesAt, "closesAt");
    if (cycle.opensAt && cycle.closesAt && Date.parse(cycle.closesAt) <= Date.parse(cycle.opensAt))
      fail("VALIDATION_FAILED", "closesAt must be after opensAt");
    if ("offerValidityDays" in patch)
      cycle.offerValidityDays = optPositiveInt(patch.offerValidityDays, "offerValidityDays", 365) ?? cycle.offerValidityDays;
    if ("ranking" in patch) cycle.ranking = assertEnum(patch.ranking, RANKINGS, "ranking");
    if ("reviewerIds" in patch) cycle.reviewerIds = normalizeIdList(patch.reviewerIds, "reviewerIds");
    if ("institutionType" in patch) cycle.institutionType = optInstitutionType(patch.institutionType);
    if ("classId" in patch)
      cycle.classId = patch.classId === null ? null : assertId(patch.classId, "classId");
    if ("sections" in patch) {
      const next = normalizeSections(patch.sections);
      if (next.reduce((n, x) => n + x.capacity, 0) > cycle.capacity)
        fail("VALIDATION_FAILED", "section capacities together exceed cycle capacity",
          { field: "sections" });
      cycle.sections = next;
    }
    if ("eligibility" in patch) cycle.eligibility = normalizeEligibility(patch.eligibility);
    cycle.updatedAt = this.now();
    this._audit("cycle.updated", cycle.id, { fields: Object.keys(patch) });
    return this._publicCycle(cycle);
  }
  openCycle(cycleId, { actorId, isAdmin = false } = {}) {
    this.killSwitch.assertEnabled("cycles");
    const cycle = this._cycle(cycleId);
    this._assertStaff(cycle, actorId, isAdmin);
    if (cycle.status === "open") return this._publicCycle(cycle);
    if (cycle.status !== "draft") fail("INVALID_STATE", `a ${cycle.status} cycle cannot be opened`, { status: cycle.status });
    cycle.status = "open"; cycle.openedAt = this.now(); cycle.updatedAt = this.now();
    this._audit("cycle.opened", cycle.id, {});
    return this._publicCycle(cycle);
  }
  closeCycle(cycleId, { actorId, isAdmin = false } = {}) {
    this.killSwitch.assertEnabled("cycles");
    const cycle = this._cycle(cycleId);
    this._assertStaff(cycle, actorId, isAdmin);
    this._refreshCycle(cycle);
    if (cycle.status === "closed") return this._publicCycle(cycle);
    if (cycle.status !== "open") fail("INVALID_STATE", `a ${cycle.status} cycle cannot be closed`, { status: cycle.status });
    // Closing stops new applications only; review, offers and enrolment of
    // existing applicants continue until the cycle is archived.
    cycle.status = "closed"; cycle.closedAt = this.now(); cycle.updatedAt = this.now();
    this._audit("cycle.closed", cycle.id, {});
    return this._publicCycle(cycle);
  }
  archiveCycle(cycleId, { actorId, isAdmin = false } = {}) {
    this.killSwitch.assertEnabled("cycles");
    const cycle = this._cycle(cycleId);
    this._assertStaff(cycle, actorId, isAdmin);
    this._refreshCycle(cycle);
    if (cycle.status === "archived") return this._publicCycle(cycle);
    if (cycle.status === "open") fail("INVALID_STATE", "close the cycle before archiving it");
    const live = this._applicationsOf(cycle.id).filter((a) => !TERMINAL.has(a.status) && a.status !== "enrolled" && a.status !== "draft");
    if (live.length)
      fail("CYCLE_HAS_LIVE_APPLICATIONS", "resolve live applications before archiving",
        { count: live.length, statuses: [...new Set(live.map((a) => a.status))] });
    cycle.status = "archived"; cycle.updatedAt = this.now();
    this._audit("cycle.archived", cycle.id, {});
    return this._publicCycle(cycle);
  }
  /** Seat capacity: never below seats already allocated. An increase
   *  immediately promotes the waitlist, in order, into the new seats. */
  setCapacity(cycleId, capacity, { actorId, isAdmin = false } = {}) {
    this.killSwitch.assertEnabled("seats");
    const cycle = this._cycle(cycleId);
    this._assertStaff(cycle, actorId, isAdmin);
    this._refreshCycle(cycle);
    if (cycle.status === "archived") fail("CYCLE_ARCHIVED", "an archived cycle cannot be changed");
    const next = assertCapacity(capacity);
    const allocated = this._allocated(cycle.id);
    const sectionSum = (cycle.sections ?? []).reduce((n, x) => n + x.capacity, 0);
    if (next < allocated || next < sectionSum)
      fail("CAPACITY_BELOW_ALLOCATED",
        `capacity ${next} is below ${Math.max(allocated, sectionSum)} seats already allocated/promised to sections`,
        { capacity: next, allocated, sectionSum });
    const previous = cycle.capacity;
    cycle.capacity = next; cycle.updatedAt = this.now();
    this._audit("cycle.capacity_changed", cycle.id, { from: previous, to: next });
    const promoted = next > previous ? this._promoteWaitlist(cycle) : [];
    return { ...this._publicCycle(cycle), promotedApplicationIds: promoted };
  }

  /* ---------------- applications ---------------- */
  _assertWindowOpen(cycle) {
    if (cycle.status !== "open")
      fail("CYCLE_NOT_OPEN", `cycle is ${cycle.status}; applications are not being accepted`, { status: cycle.status });
    const nowMs = Date.parse(this.now());
    if (cycle.opensAt && nowMs < Date.parse(cycle.opensAt)) fail("APPLICATION_WINDOW_NOT_OPEN", "the application window has not opened yet");
    if (cycle.closesAt && nowMs > Date.parse(cycle.closesAt)) fail("APPLICATION_WINDOW_CLOSED", "the application window has closed");
  }
  createApplication(cycleId, { applicantId, fullName, contactEmail = null, contactPhone = null,
                                previousInstitution = null, statement = null, answers = {},
                                dateOfBirth = null, isMinor = false, guardian = null,
                                preferredSectionId = null, idempotencyKey = null } = {}) {
    this.killSwitch.assertEnabled("applications");
    const cycle = this._cycle(cycleId);
    assertId(applicantId, "applicantId");
    this._rate(applicantId);
    this._refreshCycle(cycle);
    this._assertWindowOpen(cycle);
    const parsedGuardian = normalizeGuardian(guardian);
    const parsedDob = optDateOfBirth(dateOfBirth, this.now());
    const parsedPreferred = preferredSectionId === null || preferredSectionId === undefined
      ? null : assertId(preferredSectionId, "preferredSectionId");
    if (parsedPreferred && !this._sectionOf(cycle, parsedPreferred))
      fail("VALIDATION_FAILED", "preferredSectionId is not a section of this cycle",
        { field: "preferredSectionId" });
    let idemSlot = null, fingerprint = null;
    if (idempotencyKey !== null && idempotencyKey !== undefined) {
      assertId(idempotencyKey, "idempotencyKey");
      fingerprint = JSON.stringify({ fullName, contactEmail, contactPhone,
        previousInstitution, statement, answers, dateOfBirth: parsedDob,
        isMinor: Boolean(isMinor), guardian: parsedGuardian,
        preferredSectionId: parsedPreferred });
      idemSlot = `${applicantId}|${cycle.id}|${idempotencyKey}`;
      const prior = this.idempotency.get(idemSlot);
      if (prior) {
        if (prior.fingerprint !== fingerprint)
          fail("IDEMPOTENCY_CONFLICT",
            "idempotencyKey was already used with different application data");
        return { ...this._publicApplication(this._application(prior.applicationId)),
          duplicate: true };
      }
    }
    const live = this._applicationsOf(cycle.id).find(
      (a) => a.applicantId === applicantId && !TERMINAL.has(a.status));
    if (live) fail("APPLICATION_ALREADY_EXISTS", "applicant already has a live application in this cycle",
      { applicationId: live.id, status: live.status });
    const app = {
      id: this.idGen("app"), cycleId: cycle.id, applicantId,
      fullName: assertText(fullName, "fullName", 200),
      contactEmail: optEmail(contactEmail), contactPhone: optText(contactPhone, "contactPhone", 50),
      previousInstitution: optText(previousInstitution, "previousInstitution", 300),
      statement: optText(statement, "statement", 10000), answers: normalizeAnswers(answers),
      dateOfBirth: parsedDob, isMinor: Boolean(isMinor),
      guardian: parsedGuardian, guardianConsentAt: null, guardianConsentBy: null,
      preferredSectionId: parsedPreferred, sectionId: null,
      status: "draft", score: null, assignedReviewerId: null,
      submittedAt: null, waitlistedAt: null, offeredAt: null, offerExpiresAt: null,
      acceptedAt: null, enrolledAt: null, decidedAt: null, decisionReason: null,
      createdAt: this.now(), updatedAt: this.now(),
    };
    this.applications.set(app.id, app);
    for (const spec of cycle.requiredDocuments) {
      const doc = { id: this.idGen("doc"), applicationId: app.id, cycleId: cycle.id,
        key: spec.key, label: spec.label, required: spec.required, status: "pending",
        fileRef: null, fileName: null, mimeType: null, sizeBytes: null, checksumSha256: null,
        version: 0, submittedAt: null, verifiedBy: null, verifiedAt: null,
        rejectedBy: null, rejectedAt: null, rejectionReason: null,
        createdAt: this.now(), updatedAt: this.now() };
      this.documents.set(doc.id, doc);
    }
    if (idemSlot) this.idempotency.set(idemSlot, { fingerprint, applicationId: app.id });
    this._audit("application.created", app.id, { cycleId: cycle.id, applicantId });
    return this._publicApplication(app);
  }
  getApplication(applicationId, { applicantId = null, actorId = null, isAdmin = false } = {}) {
    const app = this._application(applicationId);
    const cycle = this._cycle(app.cycleId);
    const isOwner = applicantId !== null && applicantId === app.applicantId;
    const isStaff = actorId !== null && this._isStaff(cycle, actorId, isAdmin);
    if (!isOwner && !isStaff && !isAdmin)
      fail("FORBIDDEN", "an application is visible only to its applicant and cycle staff");
    return this._publicApplication(app);
  }
  listApplications(cycleId, { actorId, isAdmin = false, status = null } = {}) {
    const cycle = this._cycle(cycleId);
    this._assertStaff(cycle, actorId, isAdmin);
    this._refreshCycle(cycle);
    if (status !== null) assertEnum(status, APPLICATION_STATUSES, "status");
    return this._applicationsOf(cycle.id)
      .filter((a) => status === null || a.status === status)
      .sort((a, b) => String(a.submittedAt ?? a.createdAt).localeCompare(String(b.submittedAt ?? b.createdAt)) || a.id.localeCompare(b.id))
      .map((a) => this._publicApplication(a));
  }
  updateApplication(applicationId, patch = {}, { applicantId } = {}) {
    this.killSwitch.assertEnabled("applications");
    const app = this._application(applicationId);
    this._assertApplicant(app, applicantId);
    this._refreshCycle(this._cycle(app.cycleId));
    if (!["draft", "documents_required"].includes(app.status))
      fail("INVALID_STATE", `a ${app.status} application cannot be edited by the applicant`, { status: app.status });
    const allowed = ["fullName", "contactEmail", "contactPhone", "previousInstitution", "statement", "answers",
      "dateOfBirth", "isMinor", "guardian", "preferredSectionId"];
    for (const k of Object.keys(patch))
      if (!allowed.includes(k)) fail("VALIDATION_FAILED", `field is not editable: ${k}`, { field: k });
    if ("fullName" in patch) app.fullName = assertText(patch.fullName, "fullName", 200);
    if ("contactEmail" in patch) app.contactEmail = optEmail(patch.contactEmail);
    if ("contactPhone" in patch) app.contactPhone = optText(patch.contactPhone, "contactPhone", 50);
    if ("previousInstitution" in patch) app.previousInstitution = optText(patch.previousInstitution, "previousInstitution", 300);
    if ("statement" in patch) app.statement = optText(patch.statement, "statement", 10000);
    if ("answers" in patch) app.answers = normalizeAnswers(patch.answers);
    if ("dateOfBirth" in patch) app.dateOfBirth = optDateOfBirth(patch.dateOfBirth, this.now());
    if ("isMinor" in patch) app.isMinor = Boolean(patch.isMinor);
    if ("guardian" in patch) {
      const next = normalizeGuardian(patch.guardian);
      if (JSON.stringify(next) !== JSON.stringify(app.guardian ?? null)) {
        app.guardian = next;
        app.guardianConsentAt = null; app.guardianConsentBy = null; // consent was the old guardian's
      }
    }
    if ("preferredSectionId" in patch) {
      const cycle = this._cycle(app.cycleId);
      app.preferredSectionId = patch.preferredSectionId === null
        ? null : assertId(patch.preferredSectionId, "preferredSectionId");
      if (app.preferredSectionId && !this._sectionOf(cycle, app.preferredSectionId))
        fail("VALIDATION_FAILED", "preferredSectionId is not a section of this cycle",
          { field: "preferredSectionId" });
    }
    this._touch(app);
    this._audit("application.updated", app.id, { fields: Object.keys(patch) });
    return this._publicApplication(app);
  }
  submitApplication(applicationId, { applicantId } = {}) {
    this.killSwitch.assertEnabled("applications");
    const app = this._application(applicationId);
    this._assertApplicant(app, applicantId);
    const cycle = this._cycle(app.cycleId);
    this._refreshCycle(cycle);
    if (app.status === "submitted" || app.status === "under_review") return this._publicApplication(app);
    if (!["draft", "documents_required"].includes(app.status))
      fail("INVALID_STATE", `a ${app.status} application cannot be submitted`, { status: app.status });
    this._assertWindowOpen(cycle);
    this._assertGuardianConsent(app);
    this._assertEligible(cycle, app);
    this._assertDocumentsSubmitted(cycle, app);
    const resubmission = app.status === "documents_required";
    app.status = "submitted";
    if (!resubmission || !app.submittedAt) app.submittedAt = this.now();
    this._touch(app);
    this._audit(resubmission ? "application.resubmitted" : "application.submitted", app.id, { cycleId: cycle.id });
    return this._publicApplication(app);
  }
  withdrawApplication(applicationId, { applicantId, reason = null } = {}) {
    this.killSwitch.assertEnabled("applications");
    const app = this._application(applicationId);
    this._assertApplicant(app, applicantId);
    const cycle = this._cycle(app.cycleId);
    this._refreshCycle(cycle);
    if (app.status === "withdrawn") return this._publicApplication(app);
    if (TERMINAL.has(app.status) || app.status === "enrolled")
      fail("INVALID_STATE", `a ${app.status} application cannot be withdrawn here`, { status: app.status });
    const heldSeat = SEAT_HOLDING_STATUSES.includes(app.status);
    app.status = "withdrawn"; this._releaseSection(app); app.decidedAt = this.now();
    app.decisionReason = optText(reason, "reason", 1000); app.waitlistedAt = null;
    this._touch(app);
    this._audit("application.withdrawn", app.id, { cycleId: cycle.id, heldSeat });
    if (heldSeat) this._promoteWaitlist(cycle);
    return this._publicApplication(app);
  }

  /* ---------------- documents ---------------- */
  uploadDocument(applicationId, key, { applicantId, fileRef, fileName = null, mimeType = null,
                                       sizeBytes = null, checksumSha256 = null } = {}) {
    this.killSwitch.assertEnabled("documents");
    const app = this._application(applicationId);
    this._assertApplicant(app, applicantId);
    const cycle = this._cycle(app.cycleId);
    this._refreshCycle(cycle);
    assertDocumentKey(key);
    if (TERMINAL.has(app.status) || app.status === "enrolled")
      fail("INVALID_STATE", `documents cannot change on a ${app.status} application`, { status: app.status });
    const ref = assertText(fileRef, "fileRef", 1000);
    const checksum = optChecksum(checksumSha256);
    let doc = this._documentsOf(app.id).find((d) => d.key === key);
    if (!doc) {
      // Extra (non-required) documents are allowed and labelled as such;
      // they never satisfy a required slot under a different key.
      doc = { id: this.idGen("doc"), applicationId: app.id, cycleId: cycle.id, key,
        label: key, required: false, status: "pending", fileRef: null, fileName: null,
        mimeType: null, sizeBytes: null, checksumSha256: null, version: 0,
        submittedAt: null, verifiedBy: null, verifiedAt: null, rejectedBy: null,
        rejectedAt: null, rejectionReason: null, createdAt: this.now(), updatedAt: this.now() };
      this.documents.set(doc.id, doc);
    }
    if (doc.status === "verified")
      fail("DOCUMENT_ALREADY_VERIFIED", "a verified document cannot be replaced; ask staff to reject it first if it is wrong");
    if (doc.status === "submitted" && doc.fileRef === ref && doc.checksumSha256 === checksum)
      return structuredClone(doc); // idempotent re-upload of the same file
    doc.fileRef = ref;
    doc.fileName = optText(fileName, "fileName", 300);
    doc.mimeType = optText(mimeType, "mimeType", 100);
    doc.sizeBytes = optPositiveInt(sizeBytes, "sizeBytes", 1024 * 1024 * 1024);
    doc.checksumSha256 = checksum;
    doc.status = "submitted"; doc.version += 1; doc.submittedAt = this.now();
    doc.verifiedBy = null; doc.verifiedAt = null;
    doc.rejectedBy = null; doc.rejectedAt = null; doc.rejectionReason = null;
    doc.updatedAt = this.now();
    this._audit("document.submitted", doc.id, { applicationId: app.id, key, version: doc.version });
    return structuredClone(doc);
  }
  listDocuments(applicationId, { applicantId = null, actorId = null, isAdmin = false } = {}) {
    return this.getApplication(applicationId, { applicantId, actorId, isAdmin }).documents;
  }
  verifyDocument(applicationId, key, { actorId, isAdmin = false } = {}) {
    this.killSwitch.assertEnabled("documents");
    const app = this._application(applicationId);
    const cycle = this._cycle(app.cycleId);
    this._assertStaff(cycle, actorId, isAdmin);
    this._assertNotSelfReview(app, actorId);
    this._refreshCycle(cycle);
    const doc = this._documentsOf(app.id).find((d) => d.key === assertDocumentKey(key));
    if (!doc) fail("DOCUMENT_NOT_FOUND", `no document slot ${key} on this application`);
    if (doc.status === "verified") return structuredClone(doc);
    if (doc.status !== "submitted")
      fail("INVALID_STATE", `a ${doc.status} document cannot be verified — nothing has been submitted`, { status: doc.status });
    doc.status = "verified"; doc.verifiedBy = actorId; doc.verifiedAt = this.now();
    doc.rejectedBy = null; doc.rejectedAt = null; doc.rejectionReason = null;
    doc.updatedAt = this.now();
    this._audit("document.verified", doc.id, { applicationId: app.id, key, by: actorId });
    // A waitlist head blocked only by this document can now be promoted
    // if a seat is free (e.g. promotion was previously head-of-line blocked).
    if (app.status === "waitlisted") this._promoteWaitlist(cycle);
    return structuredClone(doc);
  }
  rejectDocument(applicationId, key, { actorId, isAdmin = false, reason } = {}) {
    this.killSwitch.assertEnabled("documents");
    const app = this._application(applicationId);
    const cycle = this._cycle(app.cycleId);
    this._assertStaff(cycle, actorId, isAdmin);
    this._assertNotSelfReview(app, actorId);
    this._refreshCycle(cycle);
    if (SEAT_HOLDING_STATUSES.includes(app.status))
      fail("INVALID_STATE", `documents of a ${app.status} application cannot be rejected; revoke the offer first`, { status: app.status });
    const doc = this._documentsOf(app.id).find((d) => d.key === assertDocumentKey(key));
    if (!doc) fail("DOCUMENT_NOT_FOUND", `no document slot ${key} on this application`);
    if (doc.status === "pending")
      fail("INVALID_STATE", "a pending document cannot be rejected — nothing has been submitted");
    const rejectionReason = assertText(reason, "reason", 1000);
    doc.status = "rejected"; doc.rejectedBy = actorId; doc.rejectedAt = this.now();
    doc.rejectionReason = rejectionReason;
    doc.verifiedBy = null; doc.verifiedAt = null; doc.updatedAt = this.now();
    this._audit("document.rejected", doc.id, { applicationId: app.id, key, by: actorId });
    return structuredClone(doc);
  }

  /* ---------------- review & seats ---------------- */
  assignReviewer(applicationId, reviewerId, { actorId, isAdmin = false } = {}) {
    this.killSwitch.assertEnabled("review");
    const app = this._application(applicationId);
    const cycle = this._cycle(app.cycleId);
    this._assertStaff(cycle, actorId, isAdmin);
    assertId(reviewerId, "reviewerId");
    if (reviewerId === app.applicantId) fail("SELF_REVIEW_FORBIDDEN", "nobody may review their own application");
    if (!this._isStaff(cycle, reviewerId, false))
      fail("FORBIDDEN", "assignee must be cycle staff (creator or listed reviewer)");
    this._refreshCycle(cycle);
    if (!REVIEWABLE.has(app.status) && app.status !== "draft")
      fail("INVALID_STATE", `a ${app.status} application cannot be assigned for review`, { status: app.status });
    app.assignedReviewerId = reviewerId; this._touch(app);
    this._audit("application.reviewer_assigned", app.id, { reviewerId });
    return this._publicApplication(app);
  }
  startReview(applicationId, { actorId, isAdmin = false } = {}) {
    this.killSwitch.assertEnabled("review");
    const app = this._application(applicationId);
    const cycle = this._cycle(app.cycleId);
    this._assertStaff(cycle, actorId, isAdmin);
    this._assertNotSelfReview(app, actorId);
    this._refreshCycle(cycle);
    if (app.status === "under_review") return this._publicApplication(app);
    if (app.status !== "submitted")
      fail("INVALID_STATE", `a ${app.status} application cannot enter review`, { status: app.status });
    app.status = "under_review";
    if (!app.assignedReviewerId) app.assignedReviewerId = actorId;
    this._touch(app);
    this._recordReview(app, { actorId, decision: "review_started" });
    this._audit("application.review_started", app.id, { by: actorId });
    return this._publicApplication(app);
  }
  requestDocuments(applicationId, { actorId, isAdmin = false, note = null } = {}) {
    this.killSwitch.assertEnabled("review");
    const app = this._application(applicationId);
    const cycle = this._cycle(app.cycleId);
    this._assertStaff(cycle, actorId, isAdmin);
    this._assertNotSelfReview(app, actorId);
    this._refreshCycle(cycle);
    if (!["submitted", "under_review"].includes(app.status))
      fail("INVALID_STATE", `documents cannot be requested on a ${app.status} application`, { status: app.status });
    app.status = "documents_required"; this._touch(app);
    this._recordReview(app, { actorId, decision: "documents_requested", note: optText(note, "note", 2000) });
    this._audit("application.documents_requested", app.id, { by: actorId });
    return this._publicApplication(app);
  }
  /** Approve: offer a seat if one is free (and no waitlist is ahead of this
   *  applicant), otherwise waitlist. Requires all required documents verified. */
  approveApplication(applicationId, { actorId, isAdmin = false, score = null, note = null } = {}) {
    this.killSwitch.assertEnabled("review");
    const app = this._application(applicationId);
    const cycle = this._cycle(app.cycleId);
    this._assertStaff(cycle, actorId, isAdmin);
    this._assertNotSelfReview(app, actorId);
    this._refreshCycle(cycle);
    if (app.status === "offered" || app.status === "accepted" || app.status === "enrolled")
      return this._publicApplication(app);
    if (!REVIEWABLE.has(app.status))
      fail("INVALID_STATE", `a ${app.status} application cannot be approved`, { status: app.status });
    if (cycle.status === "archived") fail("CYCLE_ARCHIVED", "an archived cycle makes no offers");
    this._assertGuardianConsent(app);
    this._assertEligible(cycle, app);
    this._assertDocumentsVerified(cycle, app);
    const parsedScore = optScore(score);
    if (cycle.ranking === "merit" && parsedScore === null && app.score === null)
      fail("SCORE_REQUIRED", "a merit-ranked cycle requires a score to approve/waitlist");
    const queueAhead = this._waitlist(cycle).filter((a) => a.id !== app.id).length;
    const seatFree = this._allocated(cycle.id) < cycle.capacity;
    const canOffer = seatFree && queueAhead === 0;
    if (canOffer) this.killSwitch.assertEnabled("seats"); // offering allocates a seat
    if (parsedScore !== null) app.score = parsedScore;
    app.decidedAt = this.now(); app.decisionReason = null;
    if (canOffer) {
      app.status = "offered"; this._tryPreferredSection(cycle, app);
      app.offeredAt = this.now(); app.waitlistedAt = null;
      app.offerExpiresAt = new Date(Date.parse(this.now()) + cycle.offerValidityDays * 86400000).toISOString();
    } else {
      if (app.status !== "waitlisted") app.waitlistedAt = this.now();
      app.status = "waitlisted"; app.offeredAt = null; app.offerExpiresAt = null;
    }
    this._touch(app);
    this._recordReview(app, { actorId, decision: canOffer ? "approved_offered" : "approved_waitlisted",
      score: app.score, note: optText(note, "note", 2000) });
    this._audit(canOffer ? "application.offered" : "application.waitlisted", app.id,
      { cycleId: cycle.id, by: actorId, seatFree, queueAhead });
    return this._publicApplication(app);
  }
  rejectApplication(applicationId, { actorId, isAdmin = false, reason, score = null } = {}) {
    this.killSwitch.assertEnabled("review");
    const app = this._application(applicationId);
    const cycle = this._cycle(app.cycleId);
    this._assertStaff(cycle, actorId, isAdmin);
    this._assertNotSelfReview(app, actorId);
    this._refreshCycle(cycle);
    if (app.status === "rejected") return this._publicApplication(app);
    if (!REVIEWABLE.has(app.status) && app.status !== "draft")
      fail("INVALID_STATE", `a ${app.status} application cannot be rejected (revoke an offer instead)`, { status: app.status });
    const decisionReason = assertText(reason, "reason", 1000);
    const parsedScore = optScore(score);
    app.status = "rejected"; this._releaseSection(app); app.decidedAt = this.now();
    app.decisionReason = decisionReason;
    app.waitlistedAt = null;
    if (parsedScore !== null) app.score = parsedScore;
    this._touch(app);
    this._recordReview(app, { actorId, decision: "rejected", score: app.score, reason: app.decisionReason });
    this._audit("application.rejected", app.id, { cycleId: cycle.id, by: actorId });
    return this._publicApplication(app);
  }
  /** Explicit promotion attempt (also runs automatically when a seat frees). */
  promoteWaitlist(cycleId, { actorId, isAdmin = false } = {}) {
    this.killSwitch.assertEnabled("seats");
    const cycle = this._cycle(cycleId);
    this._assertStaff(cycle, actorId, isAdmin);
    this._refreshCycle(cycle);
    const promoted = this._promoteWaitlist(cycle);
    return { cycleId: cycle.id, promotedApplicationIds: promoted, seats: this._publicCycle(cycle).seats };
  }
  acceptOffer(applicationId, { applicantId } = {}) {
    this.killSwitch.assertEnabled("applications");
    const app = this._application(applicationId);
    this._assertApplicant(app, applicantId);
    const cycle = this._cycle(app.cycleId);
    const wasOffered = app.status === "offered";
    this._refreshCycle(cycle); // may expire this very offer
    if (app.status === "accepted" || app.status === "enrolled") return this._publicApplication(app);
    if (wasOffered && app.status === "expired") fail("OFFER_EXPIRED", "the offer expired before it was accepted");
    if (app.status !== "offered")
      fail("INVALID_STATE", `a ${app.status} application has no offer to accept`, { status: app.status });
    app.status = "accepted"; app.acceptedAt = this.now(); this._touch(app);
    this._audit("application.offer_accepted", app.id, { cycleId: cycle.id });
    return this._publicApplication(app);
  }
  declineOffer(applicationId, { applicantId, reason = null } = {}) {
    this.killSwitch.assertEnabled("applications");
    const app = this._application(applicationId);
    this._assertApplicant(app, applicantId);
    const cycle = this._cycle(app.cycleId);
    this._refreshCycle(cycle);
    if (app.status === "declined") return this._publicApplication(app);
    if (!["offered", "accepted"].includes(app.status))
      fail("INVALID_STATE", `a ${app.status} application has no offer to decline`, { status: app.status });
    app.status = "declined"; this._releaseSection(app); app.decidedAt = this.now();
    app.decisionReason = optText(reason, "reason", 1000); this._touch(app);
    this._audit("application.offer_declined", app.id, { cycleId: cycle.id });
    this._promoteWaitlist(cycle);
    return this._publicApplication(app);
  }
  revokeOffer(applicationId, { actorId, isAdmin = false, reason } = {}) {
    this.killSwitch.assertEnabled("review");
    const app = this._application(applicationId);
    const cycle = this._cycle(app.cycleId);
    this._assertStaff(cycle, actorId, isAdmin);
    this._assertNotSelfReview(app, actorId);
    this._refreshCycle(cycle);
    if (!["offered", "accepted"].includes(app.status))
      fail("INVALID_STATE", `a ${app.status} application has no offer to revoke`, { status: app.status });
    const decisionReason = assertText(reason, "reason", 1000);
    app.status = "rejected"; this._releaseSection(app); app.decidedAt = this.now();
    app.decisionReason = decisionReason; this._touch(app);
    this._recordReview(app, { actorId, decision: "offer_revoked", reason: app.decisionReason });
    this._audit("application.offer_revoked", app.id, { cycleId: cycle.id, by: actorId });
    this._promoteWaitlist(cycle);
    return this._publicApplication(app);
  }
  /** Enrolment after an accepted offer. Records the transition only — any
   *  fee/identity gate is the parent's to enforce before calling this. */
  enrolApplication(applicationId, { applicantId = null, actorId = null, isAdmin = false } = {}) {
    this.killSwitch.assertEnabled("applications");
    const app = this._application(applicationId);
    const cycle = this._cycle(app.cycleId);
    const isOwner = applicantId !== null && applicantId === app.applicantId;
    const isStaff = actorId !== null && this._isStaff(cycle, actorId, isAdmin);
    if (!isOwner && !isStaff && !isAdmin)
      fail("FORBIDDEN", "only the applicant or cycle staff may complete enrolment");
    this._refreshCycle(cycle);
    if (app.status === "enrolled") return this._publicApplication(app);
    if (app.status !== "accepted")
      fail("INVALID_STATE", `a ${app.status} application cannot enrol; an accepted offer is required`, { status: app.status });
    this._assertDocumentsVerified(cycle, app);
    if ((cycle.sections ?? []).length && !app.sectionId)
      fail("SECTION_NOT_ASSIGNED",
        "this cycle allocates class sections; staff must assign a section before enrolment");
    app.status = "enrolled"; app.enrolledAt = this.now(); this._touch(app);
    this._audit("application.enrolled", app.id, { cycleId: cycle.id, by: isOwner ? applicantId : actorId });
    return this._publicApplication(app);
  }

  /* ---------------- guardian, sections, decisions (246-250) ---------------- */
  /** Consent is recorded only by the declared guardian's own call.
   *  guardianId comes from the host's authenticated session, never body. */
  recordGuardianConsent(applicationId, { guardianId } = {}) {
    this.killSwitch.assertEnabled("applications");
    const app = this._application(applicationId);
    assertId(guardianId, "guardianId");
    this._rate(guardianId);
    this._refreshCycle(this._cycle(app.cycleId));
    if (!app.guardian || app.guardian.guardianId !== guardianId)
      fail("FORBIDDEN", "only the declared guardian may record consent for this application");
    if (!["draft", "documents_required"].includes(app.status))
      fail("INVALID_STATE", `consent cannot change on a ${app.status} application`,
        { status: app.status });
    if (app.guardianConsentAt) return this._publicApplication(app);
    app.guardianConsentAt = this.now(); app.guardianConsentBy = guardianId;
    this._touch(app);
    this._audit("application.guardian_consent", app.id, { cycleId: app.cycleId });
    return this._publicApplication(app);
  }
  /** Guardian status view: own child only, no documents/answers/contact. */
  guardianView(applicationId, { guardianId } = {}) {
    const app = this._application(applicationId);
    assertId(guardianId, "guardianId");
    const cycle = this._cycle(app.cycleId);
    this._refreshCycle(cycle);
    if (!app.guardian || app.guardian.guardianId !== guardianId)
      fail("APPLICATION_NOT_FOUND", "application not found");
    const pub = this._publicApplication(app);
    return {
      applicationId: app.id, cycleId: cycle.id, cycleTitle: cycle.title,
      institutionType: cycle.institutionType ?? null, program: cycle.program,
      classId: cycle.classId ?? null, applicantName: app.fullName,
      status: pub.status, waitlistPosition: pub.waitlistPosition,
      sectionId: app.sectionId ?? null, decisionReason: app.decisionReason,
      offerExpiresAt: app.offerExpiresAt, submittedAt: app.submittedAt,
      guardianConsentAt: app.guardianConsentAt,
      documents: pub.documents.map((d) => ({ key: d.key, label: d.label, status: d.status })),
    };
  }
  /** Staff assigns/changes the class section of a seat-holding applicant.
   *  Section capacity is a hard ceiling; a change needs a reason and is
   *  written to the decision history. */
  assignSection(applicationId, sectionId, { actorId, isAdmin = false, reason = null } = {}) {
    this.killSwitch.assertEnabled("seats");
    const app = this._application(applicationId);
    const cycle = this._cycle(app.cycleId);
    this._assertStaff(cycle, actorId, isAdmin);
    this._assertNotSelfReview(app, actorId);
    this._rate(actorId);
    this._refreshCycle(cycle);
    if (!SEAT_HOLDING_STATUSES.includes(app.status))
      fail("INVALID_STATE", `a ${app.status} application holds no seat to allocate to a section`,
        { status: app.status });
    const section = this._sectionOf(cycle, assertId(sectionId, "sectionId"));
    if (!section)
      fail("VALIDATION_FAILED", "sectionId is not a section of this cycle",
        { field: "sectionId" });
    if (app.sectionId === section.sectionId) return this._publicApplication(app);
    const changeReason = app.sectionId ? assertText(reason, "reason", 1000) : optText(reason, "reason", 1000);
    if (this._sectionAllocated(cycle.id, section.sectionId, app.id) >= section.capacity)
      fail("SECTION_FULL", "this section has no free seat",
        { sectionId: section.sectionId, capacity: section.capacity });
    const from = app.sectionId ?? null;
    app.sectionId = section.sectionId; this._touch(app);
    this._recordReview(app, { actorId,
      decision: from ? "section_changed" : "section_assigned",
      note: `${from ?? "-"} -> ${section.sectionId}`, reason: changeReason });
    this._audit(from ? "application.section_changed" : "application.section_assigned",
      app.id, { cycleId: cycle.id, from, to: section.sectionId, by: actorId });
    return this._publicApplication(app);
  }
  /** Decision history of a cycle (staff only), from the append-only reviews. */
  listDecisions(cycleId, { actorId, isAdmin = false } = {}) {
    const cycle = this._cycle(cycleId);
    this._assertStaff(cycle, actorId, isAdmin);
    this._refreshCycle(cycle);
    return structuredClone(this.reviews.filter((r) => r.cycleId === cycle.id));
  }
  /** Current seat allocations (staff only): who holds a seat, in which
   *  section, and who waits — counted from recorded applications. */
  listSeatAllocations(cycleId, { actorId, isAdmin = false } = {}) {
    const cycle = this._cycle(cycleId);
    this._assertStaff(cycle, actorId, isAdmin);
    this._refreshCycle(cycle);
    const waitlist = this._waitlist(cycle);
    const rows = this._applicationsOf(cycle.id)
      .filter((a) => SEAT_HOLDING_STATUSES.includes(a.status) || a.status === "waitlisted")
      .map((a) => ({ applicationId: a.id, applicantId: a.applicantId, status: a.status,
        sectionId: a.sectionId ?? null,
        waitlistPosition: a.status === "waitlisted"
          ? waitlist.findIndex((w) => w.id === a.id) + 1 : null }));
    return { cycleId: cycle.id, seats: this._publicCycle(cycle).seats,
      sections: (cycle.sections ?? []).map((x) => ({ ...x,
        allocated: this._sectionAllocated(cycle.id, x.sectionId),
        available: x.capacity - this._sectionAllocated(cycle.id, x.sectionId) })),
      allocations: rows };
  }

  /* ---------------- reporting ---------------- */
  summary(cycleId) {
    const cycle = this._cycle(cycleId);
    this._refreshCycle(cycle);
    const apps = this._applicationsOf(cycle.id);
    const byStatus = Object.fromEntries(APPLICATION_STATUSES.map((s) => [s, 0]));
    for (const a of apps) byStatus[a.status] += 1;
    const docs = [...this.documents.values()].filter((d) => d.cycleId === cycle.id);
    const documentsByStatus = Object.fromEntries(DOCUMENT_STATUSES.map((s) => [s, 0]));
    for (const d of docs) documentsByStatus[d.status] += 1;
    const seatHolding = apps.filter((a) => SEAT_HOLDING_STATUSES.includes(a.status));
    return {
      cycleId: cycle.id, institutionId: cycle.institutionId, status: cycle.status,
      institutionType: cycle.institutionType ?? null,
      ranking: cycle.ranking, applications: apps.length, byStatus,
      seats: this._publicCycle(cycle).seats, documentsByStatus,
      decisions: this.reviews.filter((r) => r.cycleId === cycle.id).length,
      seatAllocations: {
        assignedToSection: seatHolding.filter((a) => a.sectionId).length,
        seatHoldingWithoutSection: seatHolding.filter((a) => !a.sectionId).length,
        bySection: Object.fromEntries((cycle.sections ?? []).map((x) =>
          [x.sectionId, this._sectionAllocated(cycle.id, x.sectionId)])),
      },
      source: "recorded_applications_only",
    };
  }
}
