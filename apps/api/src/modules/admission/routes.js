/**
 * HTTP route table for the admission module (Wave 12 Dev2).
 *
 * Shape matches the server registry: [{ method, path, permission,
 * handler(ctx) -> { status, body } }]. ctx.accountId / ctx.tenantId /
 * ctx.tenantRole / ctx.permissions come only from the verified
 * session + tenant membership + RBAC effective permissions (the
 * wiring layer overwrites tenantRole/permissions per request); body
 * fields naming an institution/applicant/actor/isAdmin are never
 * read — handlers allowlist what they forward, force applicantId /
 * actorId to ctx.accountId and institutionId to the session-bound
 * tenant on cycle creation.
 *
 * Two audiences, deliberately different gates:
 *  - Applicants are NOT tenant members yet, so applying is
 *    "authenticated" and own-application only (the service refuses
 *    acting on someone else's application). Open cycles are an
 *    authenticated catalog (sanitized: no reviewer ids; applying
 *    needs an account anyway, and public routes carry no session
 *    for the staff view); draft/closed/archived cycles are
 *    invisible outside the bound tenant's staff.
 *  - Staff work inside the bound tenant: tenant.admission.manage
 *    (owner/admin) creates/opens/closes cycles and sets capacity;
 *    tenant.admission.review (manager+, delegatable reviewer role)
 *    reviews, verifies documents and makes offers. Every staff
 *    route proves the cycle's institutionId IS the bound tenant —
 *    another tenant's cycle/application is the same 404 as a
 *    missing one — and the service additionally requires cycle
 *    staff (creator, listed reviewer, or admin) and refuses
 *    self-review. isAdmin is derived from owner/admin membership
 *    of the bound tenant, never from the request.
 *
 * Enrolment records the transition only; this module collects no
 * fee and verifies no identity/payment (see README) — the parent
 * must gate it on its own checks. The global audit log and
 * kill-switch are not routed.
 */
import { AdmissionError, fail } from "./errors.js";

const STATUS_BY_CODE = {
  VALIDATION_FAILED: 400, ACTOR_REQUIRED: 400, REASON_REQUIRED: 400,
  SCORE_REQUIRED: 400, UNKNOWN_FLAG: 400,
  FORBIDDEN: 403, SELF_REVIEW_FORBIDDEN: 403,
  CYCLE_NOT_FOUND: 404, APPLICATION_NOT_FOUND: 404, DOCUMENT_NOT_FOUND: 404,
  APPLICATION_ALREADY_EXISTS: 409, CAPACITY_BELOW_ALLOCATED: 409,
  CYCLE_HAS_LIVE_APPLICATIONS: 409,
  INVALID_STATE: 422, CYCLE_NOT_OPEN: 422, CYCLE_ARCHIVED: 422,
  GUARDIAN_CONSENT_REQUIRED: 422, NOT_ELIGIBLE: 422,
  ELIGIBILITY_UNVERIFIED: 422, SECTION_NOT_ASSIGNED: 422,
  SECTION_FULL: 409, IDEMPOTENCY_CONFLICT: 409, RATE_LIMITED: 429,
  CYCLE_LOCKED: 422, APPLICATION_WINDOW_NOT_OPEN: 422,
  APPLICATION_WINDOW_CLOSED: 422, DOCUMENTS_INCOMPLETE: 422,
  DOCUMENTS_NOT_VERIFIED: 422, DOCUMENT_ALREADY_VERIFIED: 422,
  OFFER_EXPIRED: 422,
  MODULE_DISABLED: 503,
};

const BN_BY_STATUS = {
  400: "তথ্য ঠিকভাবে দেওয়া হয়নি",
  403: "এই কাজের অনুমতি আপনার নেই",
  404: "খুঁজে পাওয়া যায়নি",
  409: "একই তথ্য আগেই আছে বা অবস্থা বদলে গেছে",
  422: "বর্তমান অবস্থায় এই কাজ করা যাবে না",
  429: "অনেক বেশি অনুরোধ; একটু পরে আবার চেষ্টা করুন",
  503: "এই সেবা সাময়িকভাবে বন্ধ আছে",
};

/** Translate an AdmissionError into the server error shape. */
export function admissionHttpError(err) {
  if (err instanceof AdmissionError) {
    const status = STATUS_BY_CODE[err.code] ?? 400;
    const out = new Error(err.message);
    out.status = status;
    out.code = err.code;
    out.messageBn = BN_BY_STATUS[status] ?? BN_BY_STATUS[400];
    if (err.details !== undefined) out.details = err.details;
    return out;
  }
  return err;
}

const pick = (obj, keys) => {
  const out = {};
  for (const k of keys) if (obj && obj[k] !== undefined) out[k] = obj[k];
  return out;
};

/** Public cycle view: no staff ids. */
function publicCycle(cycle) {
  const { reviewerIds: _reviewers, createdBy: _creator, ...rest } = cycle;
  return rest;
}

export function createAdmissionRoutes(svc) {
  const wrap = (status, fn) => async (ctx) => {
    try {
      return { status, body: await fn(ctx) };
    } catch (err) {
      throw admissionHttpError(err);
    }
  };
  const isAdmin = (ctx) =>
    ["owner", "admin"].includes(ctx.tenantRole) ||
    (ctx.permissions ?? []).includes("tenant.admission.manage");
  const staff = (ctx) => ({ actorId: ctx.accountId, isAdmin: isAdmin(ctx) });
  const applicant = (ctx) => ({ applicantId: ctx.accountId });

  // Staff scope proof: the cycle must belong to the bound tenant.
  const tenantCycle = (ctx, cycleId) => {
    const cycle = svc.getCycle(cycleId);
    if (!ctx.tenantId || cycle.institutionId !== ctx.tenantId) {
      fail("CYCLE_NOT_FOUND", "admission cycle not found");
    }
    return cycle;
  };
  // Internal scope probe for an application (never returned on a
  // mismatch): resolve its cycle, then prove the institution.
  const tenantApplication = (ctx, applicationId) => {
    const app = svc.getApplication(applicationId,
      { applicantId: ctx.accountId, actorId: ctx.accountId, isAdmin: true });
    tenantCycle(ctx, app.cycleId);
    return app;
  };
  const isBoundStaff = (ctx, cycle) =>
    Boolean(ctx.tenantId) && cycle.institutionId === ctx.tenantId &&
    (isAdmin(ctx) || cycle.createdBy === ctx.accountId ||
      (cycle.reviewerIds ?? []).includes(ctx.accountId));

  return [
    // ---- cycles: staff manage, authenticated catalog of open cycles ----
    { method: "POST", path: "/api/v1/admission/cycles", permission: "tenant.admission.manage",
      handler: wrap(201, (ctx) => svc.createCycle({
        actorId: ctx.accountId, institutionId: ctx.tenantId,
        ...pick(ctx.body, ["title", "program", "session", "capacity", "opensAt",
          "closesAt", "offerValidityDays", "ranking", "requiredDocuments", "reviewerIds",
          "institutionType", "classId", "sections", "eligibility"]),
      })) },
    { method: "GET", path: "/api/v1/admission/cycles", permission: "authenticated",
      handler: wrap(200, (ctx) => {
        const institutionId = ctx.query?.institutionId || ctx.tenantId || null;
        if (!institutionId) {
          fail("VALIDATION_FAILED", "institutionId query parameter is required");
        }
        const boundStaff = ctx.tenantId === institutionId &&
          (ctx.permissions ?? []).includes("tenant.admission.read");
        const cycles = svc.listCycles({
          institutionId,
          status: boundStaff ? (ctx.query?.status || null) : "open",
        });
        return { cycles: boundStaff ? cycles : cycles.map(publicCycle) };
      }) },
    { method: "GET", path: "/api/v1/admission/cycles/:id", permission: "authenticated",
      handler: wrap(200, (ctx) => {
        const cycle = svc.getCycle(ctx.params.id);
        if (isBoundStaff(ctx, cycle) ||
            (ctx.tenantId === cycle.institutionId &&
              (ctx.permissions ?? []).includes("tenant.admission.read"))) {
          return cycle;
        }
        if (cycle.status !== "open") fail("CYCLE_NOT_FOUND", "admission cycle not found");
        return publicCycle(cycle);
      }) },
    { method: "PATCH", path: "/api/v1/admission/cycles/:id", permission: "tenant.admission.manage",
      handler: wrap(200, (ctx) => {
        tenantCycle(ctx, ctx.params.id);
        return svc.updateCycle(ctx.params.id,
          pick(ctx.body, ["title", "program", "session", "opensAt", "closesAt",
            "offerValidityDays", "ranking", "reviewerIds",
            "institutionType", "classId", "sections", "eligibility"]),
          staff(ctx));
      }) },
    { method: "POST", path: "/api/v1/admission/cycles/:id/open", permission: "tenant.admission.manage",
      handler: wrap(200, (ctx) => {
        tenantCycle(ctx, ctx.params.id);
        return svc.openCycle(ctx.params.id, staff(ctx));
      }) },
    { method: "POST", path: "/api/v1/admission/cycles/:id/close", permission: "tenant.admission.manage",
      handler: wrap(200, (ctx) => {
        tenantCycle(ctx, ctx.params.id);
        return svc.closeCycle(ctx.params.id, staff(ctx));
      }) },
    { method: "POST", path: "/api/v1/admission/cycles/:id/archive",
      permission: "tenant.admission.manage",
      handler: wrap(200, (ctx) => {
        tenantCycle(ctx, ctx.params.id);
        return svc.archiveCycle(ctx.params.id, staff(ctx));
      }) },
    { method: "POST", path: "/api/v1/admission/cycles/:id/capacity",
      permission: "tenant.admission.manage",
      handler: wrap(200, (ctx) => {
        tenantCycle(ctx, ctx.params.id);
        return svc.setCapacity(ctx.params.id, ctx.body?.capacity, staff(ctx));
      }) },
    { method: "POST", path: "/api/v1/admission/cycles/:id/promote-waitlist",
      permission: "tenant.admission.review",
      handler: wrap(200, (ctx) => {
        tenantCycle(ctx, ctx.params.id);
        return svc.promoteWaitlist(ctx.params.id, staff(ctx));
      }) },
    { method: "GET", path: "/api/v1/admission/cycles/:id/applications",
      permission: "tenant.admission.review",
      handler: wrap(200, (ctx) => {
        tenantCycle(ctx, ctx.params.id);
        return { applications: svc.listApplications(ctx.params.id,
          { ...staff(ctx), status: ctx.query?.status || null }) };
      }) },
    { method: "GET", path: "/api/v1/admission/cycles/:id/summary",
      permission: "tenant.admission.review",
      handler: wrap(200, (ctx) => {
        const cycle = tenantCycle(ctx, ctx.params.id);
        if (!isBoundStaff(ctx, cycle)) {
          fail("FORBIDDEN", "only cycle staff may view the admission summary");
        }
        return svc.summary(ctx.params.id);
      }) },

    // ---- applications: applicant (own) ----
    { method: "POST", path: "/api/v1/admission/cycles/:id/applications",
      permission: "authenticated",
      handler: wrap(201, (ctx) => svc.createApplication(ctx.params.id, {
        applicantId: ctx.accountId,
        ...pick(ctx.body, ["fullName", "contactEmail", "contactPhone",
          "previousInstitution", "statement", "answers", "dateOfBirth",
          "isMinor", "guardian", "preferredSectionId", "idempotencyKey"]),
      })) },
    { method: "GET", path: "/api/v1/admission/applications/:id", permission: "authenticated",
      handler: wrap(200, (ctx) => {
        // Own application, or bound-tenant staff (creator/reviewer/
        // admin of that cycle's institution). The probe resolves
        // the cycle; a staff claim for another tenant gains nothing.
        const probe = svc.getApplication(ctx.params.id,
          { applicantId: ctx.accountId, actorId: ctx.accountId, isAdmin: true });
        const cycle = svc.getCycle(probe.cycleId);
        if (probe.applicantId === ctx.accountId) return probe;
        if (isBoundStaff(ctx, cycle)) return probe;
        fail("APPLICATION_NOT_FOUND", "application not found");
      }) },
    { method: "PATCH", path: "/api/v1/admission/applications/:id", permission: "authenticated",
      handler: wrap(200, (ctx) => svc.updateApplication(ctx.params.id,
        pick(ctx.body, ["fullName", "contactEmail", "contactPhone",
          "previousInstitution", "statement", "answers", "dateOfBirth",
          "isMinor", "guardian", "preferredSectionId"]),
        applicant(ctx))) },
    { method: "POST", path: "/api/v1/admission/applications/:id/submit",
      permission: "authenticated",
      handler: wrap(200, (ctx) => svc.submitApplication(ctx.params.id, applicant(ctx))) },
    { method: "POST", path: "/api/v1/admission/applications/:id/withdraw",
      permission: "authenticated",
      handler: wrap(200, (ctx) => svc.withdrawApplication(ctx.params.id,
        { ...applicant(ctx), ...pick(ctx.body, ["reason"]) })) },
    { method: "POST", path: "/api/v1/admission/applications/:id/accept-offer",
      permission: "authenticated",
      handler: wrap(200, (ctx) => svc.acceptOffer(ctx.params.id, applicant(ctx))) },
    { method: "POST", path: "/api/v1/admission/applications/:id/decline-offer",
      permission: "authenticated",
      handler: wrap(200, (ctx) => svc.declineOffer(ctx.params.id,
        { ...applicant(ctx), ...pick(ctx.body, ["reason"]) })) },
    { method: "POST", path: "/api/v1/admission/applications/:id/enrol",
      permission: "authenticated",
      handler: wrap(200, (ctx) => {
        const probe = svc.getApplication(ctx.params.id,
          { applicantId: ctx.accountId, actorId: ctx.accountId, isAdmin: true });
        const cycle = svc.getCycle(probe.cycleId);
        const boundStaff = isBoundStaff(ctx, cycle);
        if (probe.applicantId !== ctx.accountId && !boundStaff) {
          fail("APPLICATION_NOT_FOUND", "application not found");
        }
        return svc.enrolApplication(ctx.params.id, {
          applicantId: ctx.accountId, actorId: ctx.accountId,
          isAdmin: boundStaff && isAdmin(ctx),
        });
      }) },
    { method: "POST", path: "/api/v1/admission/applications/:id/documents/:key",
      permission: "authenticated",
      handler: wrap(200, (ctx) => svc.uploadDocument(ctx.params.id, ctx.params.key, {
        applicantId: ctx.accountId,
        ...pick(ctx.body, ["fileRef", "fileName", "mimeType", "sizeBytes", "checksumSha256"]),
      })) },
    { method: "GET", path: "/api/v1/admission/applications/:id/documents",
      permission: "authenticated",
      handler: wrap(200, (ctx) => {
        const probe = svc.getApplication(ctx.params.id,
          { applicantId: ctx.accountId, actorId: ctx.accountId, isAdmin: true });
        const cycle = svc.getCycle(probe.cycleId);
        if (probe.applicantId !== ctx.accountId && !isBoundStaff(ctx, cycle)) {
          fail("APPLICATION_NOT_FOUND", "application not found");
        }
        return { documents: probe.documents };
      }) },

    // ---- review (staff of the bound tenant) ----
    { method: "POST", path: "/api/v1/admission/applications/:id/documents/:key/verify",
      permission: "tenant.admission.review",
      handler: wrap(200, (ctx) => {
        tenantApplication(ctx, ctx.params.id);
        return svc.verifyDocument(ctx.params.id, ctx.params.key, staff(ctx));
      }) },
    { method: "POST", path: "/api/v1/admission/applications/:id/documents/:key/reject",
      permission: "tenant.admission.review",
      handler: wrap(200, (ctx) => {
        tenantApplication(ctx, ctx.params.id);
        return svc.rejectDocument(ctx.params.id, ctx.params.key,
          { ...staff(ctx), ...pick(ctx.body, ["reason"]) });
      }) },
    { method: "POST", path: "/api/v1/admission/applications/:id/assign-reviewer",
      permission: "tenant.admission.review",
      handler: wrap(200, (ctx) => {
        tenantApplication(ctx, ctx.params.id);
        return svc.assignReviewer(ctx.params.id, ctx.body?.reviewerId, staff(ctx));
      }) },
    { method: "POST", path: "/api/v1/admission/applications/:id/start-review",
      permission: "tenant.admission.review",
      handler: wrap(200, (ctx) => {
        tenantApplication(ctx, ctx.params.id);
        return svc.startReview(ctx.params.id, staff(ctx));
      }) },
    { method: "POST", path: "/api/v1/admission/applications/:id/request-documents",
      permission: "tenant.admission.review",
      handler: wrap(200, (ctx) => {
        tenantApplication(ctx, ctx.params.id);
        return svc.requestDocuments(ctx.params.id,
          { ...staff(ctx), ...pick(ctx.body, ["note"]) });
      }) },
    { method: "POST", path: "/api/v1/admission/applications/:id/approve",
      permission: "tenant.admission.review",
      handler: wrap(200, (ctx) => {
        tenantApplication(ctx, ctx.params.id);
        return svc.approveApplication(ctx.params.id,
          { ...staff(ctx), ...pick(ctx.body, ["score", "note"]) });
      }) },
    { method: "POST", path: "/api/v1/admission/applications/:id/reject",
      permission: "tenant.admission.review",
      handler: wrap(200, (ctx) => {
        tenantApplication(ctx, ctx.params.id);
        return svc.rejectApplication(ctx.params.id,
          { ...staff(ctx), ...pick(ctx.body, ["reason", "score"]) });
      }) },
    { method: "POST", path: "/api/v1/admission/applications/:id/revoke-offer",
      permission: "tenant.admission.review",
      handler: wrap(200, (ctx) => {
        tenantApplication(ctx, ctx.params.id);
        return svc.revokeOffer(ctx.params.id,
          { ...staff(ctx), ...pick(ctx.body, ["reason"]) });
      }) },
    { method: "GET", path: "/api/v1/admission/applications/:id/reviews",
      permission: "tenant.admission.review",
      handler: wrap(200, (ctx) => {
        const app = tenantApplication(ctx, ctx.params.id);
        const cycle = svc.getCycle(app.cycleId);
        if (!isBoundStaff(ctx, cycle)) {
          fail("FORBIDDEN", "only cycle staff may view review history");
        }
        return { reviews: svc.listReviews(ctx.params.id) };
      }) },

    // ---- guardian, sections, decisions (steps 246-250) ----
    // Guardian identity is the session account; a body guardianId is
    // never read, so consent cannot be forged by naming someone else.
    { method: "POST", path: "/api/v1/admission/applications/:id/guardian-consent",
      permission: "authenticated",
      handler: wrap(200, (ctx) => svc.recordGuardianConsent(ctx.params.id,
        { guardianId: ctx.accountId })) },
    { method: "GET", path: "/api/v1/admission/applications/:id/guardian-view",
      permission: "authenticated",
      handler: wrap(200, (ctx) => svc.guardianView(ctx.params.id,
        { guardianId: ctx.accountId })) },
    { method: "POST", path: "/api/v1/admission/applications/:id/assign-section",
      permission: "tenant.admission.review",
      handler: wrap(200, (ctx) => {
        tenantApplication(ctx, ctx.params.id);
        return svc.assignSection(ctx.params.id, ctx.body?.sectionId,
          { ...staff(ctx), ...pick(ctx.body, ["reason"]) });
      }) },
    { method: "GET", path: "/api/v1/admission/cycles/:id/decisions",
      permission: "tenant.admission.review",
      handler: wrap(200, (ctx) => {
        const cycle = tenantCycle(ctx, ctx.params.id);
        if (!isBoundStaff(ctx, cycle)) {
          fail("FORBIDDEN", "only cycle staff may view admission decisions");
        }
        return { decisions: svc.listDecisions(ctx.params.id, staff(ctx)) };
      }) },
    { method: "GET", path: "/api/v1/admission/cycles/:id/seat-allocations",
      permission: "tenant.admission.review",
      handler: wrap(200, (ctx) => {
        const cycle = tenantCycle(ctx, ctx.params.id);
        if (!isBoundStaff(ctx, cycle)) {
          fail("FORBIDDEN", "only cycle staff may view seat allocations");
        }
        return svc.listSeatAllocations(ctx.params.id, staff(ctx));
      }) },
  ];
}
