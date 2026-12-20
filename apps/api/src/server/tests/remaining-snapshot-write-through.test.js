/**
 * Wave 19 Dev2: write-through persistence for the remaining 18
 * snapshot modules (admission, ads, ai ledger, analytics,
 * attendance, automation, booking, community, developer, domains,
 * jobs, miniapps, portfolio, rbac, reputation, search,
 * site-builder, sso). Proven against recording stub postgres-stores
 * (no live PostgreSQL here; the stubs record exactly which adapter
 * write methods the diff dispatched, with which records), plus one
 * fake-pool wiring test proving every snapshot module is wrapped.
 *
 * What must stay true (same contract as Wave 18):
 *  - a mutation resolves only after its diff is persisted;
 *  - a persistence failure rolls memory back and throws
 *    PERSISTENCE_FAILED (503), never fake success;
 *  - reads stay synchronous and write nothing;
 *  - secrets (SSO codes/tokens/client secrets, domain verification
 *    tokens, ad viewer/ip keys) never reach the persistence layer
 *    in plaintext.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  attachAdmissionWriteThrough, attachAdsWriteThrough,
  attachAiLedgerWriteThrough, attachAnalyticsWriteThrough,
  attachAttendanceWriteThrough, attachAutomationWriteThrough,
  attachBookingWriteThrough, attachCommunityWriteThrough,
  attachDeveloperWriteThrough, attachDomainsWriteThrough,
  attachJobsWriteThrough, attachMiniAppsRegistryWriteThrough,
  attachMiniAppsInstallsWriteThrough, attachPortfolioWriteThrough,
  attachRbacWriteThrough, attachReputationWriteThrough,
  attachSearchWriteThrough, attachSiteBuilderWriteThrough,
  attachSsoWriteThrough, REMAINING_WRITE_THROUGH_MODULES,
} from "../remaining-snapshot-write-through.js";
import { PersistenceWriteError } from "../snapshot-write-through.js";
import { AdmissionService } from "../../modules/admission/index.js";
import { AdsService } from "../../modules/ads/index.js";
import { AiService, CostLedger, createRouter } from "../../modules/ai/index.js";
import { AnalyticsService } from "../../modules/analytics/index.js";
import { AttendanceService } from "../../modules/attendance/index.js";
import { AutomationService } from "../../modules/automation/index.js";
import { BookingService } from "../../modules/booking/index.js";
import { CommunityService } from "../../modules/community/index.ts";
import { DeveloperRegistry } from "../../modules/developer/index.js";
import { DomainsService } from "../../modules/domains/index.js";
import { JobsService } from "../../modules/jobs/index.js";
import {
  MiniAppRegistry, InstallService,
} from "../../modules/miniapps/index.js";
import { PortfolioService } from "../../modules/portfolio/index.js";
import { RbacService } from "../../modules/rbac/index.js";
import { ReputationService } from "../../modules/reputation/index.js";
import { SearchService } from "../../modules/search/index.js";
import { SiteBuilderStore } from "../../modules/site-builder/index.js";
import {
  SsoService, pkceChallenge, randomToken,
} from "../../modules/sso/index.js";

/** Recording stub adapter: every method succeeds unless named in
 * failOn. transferOwnership/consume* return truthy like the real
 * conditional writes. */
function stubPg({ failOn = null } = {}) {
  const calls = [];
  const pg = new Proxy({}, {
    get: (_t, prop) => async (...args) => {
      calls.push({ method: prop, args });
      if (prop === failOn) throw new Error(`simulated DB failure in ${prop}`);
      return true;
    },
  });
  return { pg, calls, methods: () => calls.map((c) => c.method) };
}
let seq = 0;
const idGen = (p) => `${p}_${++seq}`;
const NOW = "2026-12-20T10:00:00.000Z";

test("batch list is exactly the 18 remaining snapshot modules", () => {
  assert.deepEqual([...REMAINING_WRITE_THROUGH_MODULES], [
    "admission", "ads", "ai", "analytics", "attendance",
    "automation", "booking", "community", "developer", "domains",
    "jobs", "miniapps", "portfolio", "rbac", "reputation", "search",
    "site-builder", "sso",
  ]);
});

test("admission: cycle/application/document/review persist with institution scope", async () => {
  const { pg, calls, methods } = stubPg();
  const svc = attachAdmissionWriteThrough(
    new AdmissionService({ now: () => NOW, idGen }), pg);
  const cycle = await svc.createCycle({
    actorId: "admin1", institutionId: "inst1", title: "Class 6 Admission",
    capacity: 2, reviewerIds: ["rev1"],
    requiredDocuments: [{ key: "transcript", label: "Transcript" }],
  });
  await svc.openCycle(cycle.id, { actorId: "admin1" });
  const app = await svc.createApplication(cycle.id, {
    applicantId: "a1", fullName: "Applicant One",
    contactEmail: "a1@example.com",
  });
  await svc.uploadDocument(app.id, "transcript",
    { applicantId: "a1", fileRef: "files/a1/transcript.pdf" });
  await svc.submitApplication(app.id, { applicantId: "a1" });
  await svc.verifyDocument(app.id, "transcript", { actorId: "rev1" });
  await svc.approveApplication(app.id, { actorId: "rev1", score: 90 });
  for (const m of ["upsertCycle", "upsertApplication", "upsertDocument",
    "insertReview", "insertAudit"]) {
    assert.ok(methods().includes(m), `${m} not called`);
  }
  const appWrite = calls.find((c) => c.method === "upsertApplication");
  assert.equal(appWrite.args[1], "inst1", "RLS institution scope missing");
  const before = calls.length;
  assert.equal(svc.getCycle(cycle.id).status, "open"); // sync read
  assert.equal(calls.length, before);
});

test("admission: persistence failure rolls back cycle + audit", async () => {
  const { pg } = stubPg({ failOn: "upsertCycle" });
  const svc = attachAdmissionWriteThrough(
    new AdmissionService({ now: () => NOW, idGen }), pg);
  await assert.rejects(
    svc.createCycle({
      actorId: "admin1", institutionId: "inst1", title: "T", capacity: 1,
    }),
    (e) => e instanceof PersistenceWriteError && e.status === 503);
  assert.equal(svc.cycles.size, 0);
  assert.equal(svc.audit.length, 0);
});

test("ads: advertiser/campaign/ad/event persist; raw viewer key never persisted", async () => {
  const { pg, calls, methods } = stubPg();
  const svc = attachAdsWriteThrough(
    new AdsService({ now: () => NOW, idGen }), pg);
  const adv = await svc.createAdvertiser({ ownerId: "owner1", name: "Acme" });
  const camp = await svc.createCampaign({
    advertiserId: adv.id, actorId: "owner1", name: "Course launch",
    pricingModel: "cpc", bidMinor: 500, currency: "BDT",
    totalBudgetMinor: 100_000,
    targeting: { categories: ["education"], languages: ["bn"] },
  });
  const ad = await svc.createAd({
    campaignId: camp.id, actorId: "owner1", headline: "Learn English",
    destinationUrl: "https://example.com/course",
  });
  await svc.submitForReview({ campaignId: camp.id, actorId: "owner1" });
  await svc.reviewCampaign(
    { campaignId: camp.id, reviewerId: "ops1", decision: "approve" });
  await svc.reviewAd({ adId: ad.id, reviewerId: "ops1", decision: "approve" });
  await svc.activateCampaign({ campaignId: camp.id, actorId: "owner1" });
  await svc.recordImpression({
    eventId: "imp-event-1-xxxx", adId: ad.id,
    viewerKey: "viewer-secret-key-1",
    context: { category: "education", language: "bn" },
  });
  for (const m of ["upsertAdvertiser", "upsertCampaign", "upsertAd",
    "insertEvent", "insertAudit"]) {
    assert.ok(methods().includes(m), `${m} not called`);
  }
  assert.equal(
    JSON.stringify(calls).includes("viewer-secret-key"), false,
    "raw viewer key reached the persistence layer");
  await svc.killSwitch.set("serving", false, { by: "ops1", reason: "incident" });
  assert.ok(methods().includes("setKillSwitchFlag"));
});

test("attendance: routine/slot/member/session/record persist with scope; slot delete", async () => {
  const { pg, calls, methods } = stubPg();
  const svc = attachAttendanceWriteThrough(
    new AttendanceService({ now: () => "2026-12-16T09:00:00.000Z", idGen }), pg);
  const routine = await svc.createRoutine({
    actorId: "admin1", scopeId: "inst1", groupId: "class6a",
    title: "Term routine", startsOn: "2026-12-01", endsOn: "2026-12-31",
  });
  const slot = await svc.addSlot(routine.id, {
    actorId: "admin1", weekday: 3, startMinute: 540, endMinute: 600,
    title: "Math", teacherId: "teacher1",
  });
  const extra = await svc.addSlot(routine.id, {
    actorId: "admin1", weekday: 4, startMinute: 540, endMinute: 600,
    title: "Science", teacherId: "teacher2",
  });
  await svc.removeSlot(extra.id, { actorId: "admin1" });
  assert.ok(methods().includes("deleteSlot"));
  await svc.publishRoutine(routine.id, { actorId: "admin1" });
  await svc.addMember({
    actorId: "admin1", isAdmin: true, scopeId: "inst1",
    groupId: "class6a", personId: "stu1", joinedOn: "2026-12-01",
  });
  const session = await svc.createSessionFromSlot(
    slot.id, { actorId: "teacher1", date: "2026-12-16" });
  await svc.mark(session.id,
    { actorId: "teacher1", personId: "stu1", status: "present" });
  for (const m of ["upsertRoutine", "upsertSlot", "upsertMember",
    "upsertSession", "upsertRecord", "insertAudit"]) {
    assert.ok(methods().includes(m), `${m} not called`);
  }
  const recordWrite = calls.find((c) => c.method === "upsertRecord");
  assert.equal(recordWrite.args[1], "inst1", "RLS scope missing");
});

test("booking: offering/slot/booking persist; idempotency key lands on booking row", async () => {
  const { pg, calls, methods } = stubPg();
  const svc = attachBookingWriteThrough(new BookingService({
    now: () => "2026-01-01T10:00:00.000Z", idGen,
    paymentVerifier: async ({ amountMinor, currency, clientId, offeringId }) =>
      ({ status: "succeeded", amountMinor, currency, clientId, offeringId }),
  }), pg);
  const offering = await svc.createOffering({
    actorId: "host1", slug: "tutoring-wt", title: "1:1 Tutoring",
    durationMinutes: 60, priceMinor: 100000, currency: "BDT",
  });
  await svc.publishOffering(offering.id, { actorId: "host1" });
  const slot = await svc.createSlot(offering.id,
    { actorId: "host1", startAt: "2026-01-06T10:00:00.000Z" });
  const slotWrite = calls.find((c) => c.method === "upsertSlot");
  assert.equal(slotWrite.args[1], "host1", "denormalised hostId missing");
  const booking = await svc.book(slot.id,
    { clientId: "client1", idempotencyKey: "book-key-1" });
  const bookingWrite = calls.find((c) => c.method === "upsertBooking");
  assert.equal(bookingWrite.args[1].idempotencyKey, "book-key-1");
  await svc.confirmPayment(booking.id,
    { paymentId: "pay_1", clientId: "client1" });
  assert.ok(methods().filter((m) => m === "upsertBooking").length >= 2);
  assert.ok(methods().includes("insertAudit"));
});

test("jobs: employer/job/application/saved persist; unsave deletes", async () => {
  const { pg, methods } = stubPg();
  const svc = attachJobsWriteThrough(
    new JobsService({ now: () => "2026-01-01T10:00:00.000Z", idGen }), pg);
  const employer = await svc.registerEmployer({
    ownerId: "owner1", name: "Dhaka Soft Ltd", slug: "dhaka-soft-wt",
    websiteUrl: "https://dhakasoft.example.com",
    description: "We build education software for institutions in Bangladesh.",
    industry: "software", country: "BD",
    contactEmail: "hr@dhakasoft.example.com",
  });
  await svc.submitVerification({
    employerId: employer.id, actorId: "owner1",
    evidenceRefs: ["files/trade-licence.pdf"],
  });
  await svc.reviewVerification({
    employerId: employer.id, actorId: "ops1", isOps: true, decision: "approve",
  });
  const job = await svc.createJob({
    employerId: employer.id, actorId: "owner1",
    title: "Remote React Developer",
    description: "Build and maintain our learning platform frontend with React and TypeScript, fully remote.",
    category: "web-development", employmentType: "full-time",
    experienceLevel: "mid", skills: ["React"], languages: ["bn", "en"],
    eligibleCountries: ["BD"], salaryMinMinor: 8_000_000,
    salaryMaxMinor: 12_000_000, salaryCurrency: "BDT",
    salaryPeriod: "monthly", openings: 2,
    applicationDeadline: "2026-02-01T00:00:00.000Z",
  });
  await svc.publishJob({ jobId: job.id, actorId: "owner1" });
  await svc.saveJob({ jobId: job.id, actorId: "seeker1" });
  await svc.unsaveJob({ jobId: job.id, actorId: "seeker1" });
  const application = await svc.applyToJob({
    jobId: job.id, applicantId: "seeker1",
    coverLetter: "I have three years of React experience and love remote async work.",
    resumeRef: "files/resume-seeker1.pdf",
  });
  assert.ok(application.id);
  for (const m of ["upsertEmployer", "upsertJob", "upsertApplication",
    "insertSavedJob", "deleteSavedJob", "insertAudit"]) {
    assert.ok(methods().includes(m), `${m} not called`);
  }
});

test("portfolio: portfolio/project/skill persist; removeSkill deletes; publish snapshot", async () => {
  const { pg, methods } = stubPg();
  const svc = attachPortfolioWriteThrough(
    new PortfolioService({ now: () => "2026-01-01T10:00:00.000Z", idGen }), pg);
  const portfolio = await svc.createPortfolio({
    ownerId: "user1", slug: "ayesha-dev-wt", displayName: "Ayesha Rahman",
    headline: "Frontend developer",
    bio: "I build accessible web apps for education platforms in Bangladesh.",
    contactEmail: "ayesha@example.com",
  });
  const project = await svc.createProject({
    portfolioId: portfolio.id, actorId: "user1", title: "Course Player",
    summary: "Accessible video course player",
    description: "Built with React and captions.",
    skills: ["React"], startDate: "2025-01-01", current: true,
  });
  await svc.publishProject({ projectId: project.id, actorId: "user1" });
  const skill = await svc.addSkill({
    portfolioId: portfolio.id, actorId: "user1", name: "react",
    level: "advanced", yearsExperience: 3,
  });
  await svc.removeSkill({ skillId: skill.id, actorId: "user1" });
  await svc.publishSite({ portfolioId: portfolio.id, actorId: "user1" });
  for (const m of ["upsertPortfolio", "upsertProject", "upsertSkill",
    "deleteSkill", "insertAudit"]) {
    assert.ok(methods().includes(m), `${m} not called`);
  }
});

test("analytics: ingest/opt-out/erase persist; duplicate ingest writes nothing", async () => {
  const { pg, calls, methods } = stubPg();
  const NOW_MS = Date.UTC(2026, 0, 15, 12);
  const svc = attachAnalyticsWriteThrough(
    new AnalyticsService({ now: () => NOW_MS }), pg);
  const event = {
    tenantId: "tenant-a", name: "course_started", subjectId: "user-1",
    occurredAt: new Date(NOW_MS - 86_400_000).toISOString(),
    idempotencyKey: "idem-wt-1-abcdefgh",
  };
  const stored = await svc.ingest(event);
  assert.equal(stored.status, "stored");
  const before = calls.length;
  const duplicate = await svc.ingest(event);
  assert.equal(duplicate.status, "duplicate");
  assert.equal(calls.length, before, "duplicate delivery wrote to PG");
  await svc.optOut("tenant-a", "user-2");
  await svc.optIn("tenant-a", "user-2");
  await svc.eraseSubject("tenant-a", "user-1");
  assert.deepEqual(methods(),
    ["insertEvent", "setOptOut", "setOptOut", "eraseIdentity"]);
  assert.equal(calls[1].args[2], true);
  assert.equal(calls[2].args[2], false);
  assert.equal(svc.count("tenant-a"), 0);
});

test("analytics: persistence failure rolls back event + seq", async () => {
  const { pg } = stubPg({ failOn: "insertEvent" });
  const NOW_MS = Date.UTC(2026, 0, 15, 12);
  const svc = attachAnalyticsWriteThrough(
    new AnalyticsService({ now: () => NOW_MS }), pg);
  await assert.rejects(svc.ingest({
    tenantId: "tenant-a", name: "course_started", subjectId: "user-1",
    occurredAt: new Date(NOW_MS - 86_400_000).toISOString(),
    idempotencyKey: "idem-wt-2-abcdefgh",
  }), (e) => e.code === "PERSISTENCE_FAILED");
  assert.equal(svc.count("tenant-a"), 0);
});

test("automation: workflow/run/quota persist; executeRun diff flushed", async () => {
  const { pg, methods } = stubPg();
  let n = 0;
  const svc = attachAutomationWriteThrough(new AutomationService({
    now: () => new Date("2026-12-20T10:00:00Z"),
    idGen: () => `id-${++n}`, sleep: async () => {},
  }), pg);
  const wf = await svc.createWorkflow({
    tenantId: "tenant-1", actorId: "user-1",
    definition: {
      name: "Welcome flow",
      trigger: { type: "manual", config: {} },
      steps: [
        { id: "shape", action: "transform",
          config: { mapping: { greeting: "Hello {{trigger.name}}" } },
          next: "note" },
        { id: "note", action: "log",
          config: { message: "done {{steps.shape.output.greeting}}" } },
      ],
    },
  });
  await svc.setWorkflowStatus({
    tenantId: "tenant-1", actorId: "user-1", workflowId: wf.id,
    status: "enabled",
  });
  const { run } = await svc.triggerRun({
    tenantId: "tenant-1", actorId: "user-1", workflowId: wf.id,
    payload: { name: "Rahim" }, idempotencyKey: "run-key-1",
  });
  await svc.executeRun("tenant-1", run.id);
  assert.equal(svc.getRun("tenant-1", run.id).status, "succeeded");
  await svc.setQuota("tenant-1", { runsPerPeriod: 100 });
  await svc.setKillSwitch("executions", false,
    { by: "ops1", reason: "incident" });
  for (const m of ["upsertWorkflow", "saveRun", "saveQuotaUsage",
    "setKillSwitchFlag", "insertAudit"]) {
    assert.ok(methods().includes(m), `${m} not called`);
  }
});

test("domains: slug/custom domain persist; verification token plaintext never persisted", async () => {
  const { pg, calls, methods } = stubPg();
  let txtValue = null;
  const svc = attachDomainsWriteThrough(new DomainsService({
    rootDomain: "main.example",
    now: () => new Date("2026-12-20T00:00:00Z"),
    verifyCooldownMs: 0,
    dnsResolver: async () => [txtValue],
  }), pg);
  const claim = await svc.claimSlug({ tenantId: "t1", slug: "green-school" });
  assert.equal(claim.slug, "green-school");
  const added = await svc.addCustomDomain(
    { tenantId: "t1", domain: "school.example.com", actorId: "admin1" });
  txtValue = added.txtRecord.value;
  assert.ok(txtValue);
  const verified = await svc.verifyCustomDomain(
    { tenantId: "t1", domain: "school.example.com", actorId: "admin1" });
  assert.equal(verified.outcome, "txt_matched");
  for (const m of ["upsertSlug", "upsertCustomDomain", "insertAudit"]) {
    assert.ok(methods().includes(m), `${m} not called`);
  }
  assert.equal(JSON.stringify(calls).includes(txtValue), false,
    "plaintext verification token reached the persistence layer");
  await svc.releaseSlug({ tenantId: "t1", slug: "green-school" });
  assert.ok(methods().filter((m) => m === "upsertSlug").length >= 2);
});

test("sso: client/consent/code/token persist as hashes; refresh rotates; replay revokes family", async () => {
  const { pg, calls, methods } = stubPg();
  const svc = attachSsoWriteThrough(new SsoService({
    now: () => Date.parse("2026-12-20T00:00:00Z"),
  }), pg);
  const REDIRECT = "https://app.example.com/auth/callback";
  const { client, clientSecret } = await svc.registerClient("owner1", {
    name: "Example App", redirectUris: [REDIRECT],
    allowedScopes: ["openid", "profile", "offline_access"],
  });
  const verifier = randomToken(32);
  const params = {
    userId: "user1", clientId: client.clientId, redirectUri: REDIRECT,
    responseType: "code", scope: "openid offline_access",
    state: "state-123", codeChallenge: pkceChallenge(verifier),
    codeChallengeMethod: "S256",
  };
  const prompt = await svc.authorizeRequest(params);
  assert.equal(prompt.status, "consent_required");
  const approved = await svc.approveConsent(params);
  const tokens = await svc.token({
    grantType: "authorization_code", code: approved.code,
    clientId: client.clientId, clientSecret, redirectUri: REDIRECT,
    codeVerifier: verifier,
  });
  assert.ok(tokens.refresh_token);
  for (const m of ["upsertClient", "upsertConsent", "insertCode",
    "consumeCode", "insertToken", "insertAudit"]) {
    assert.ok(methods().includes(m), `${m} not called`);
  }
  const persisted = JSON.stringify(calls);
  for (const secret of [clientSecret, approved.code,
    tokens.access_token, tokens.refresh_token]) {
    assert.equal(persisted.includes(secret), false,
      "plaintext credential reached the persistence layer");
  }
  const refreshed = await svc.token({
    grantType: "refresh_token", refreshToken: tokens.refresh_token,
    clientId: client.clientId, clientSecret,
  });
  assert.ok(refreshed.access_token);
  assert.ok(methods().includes("rotateToken"));
  // Replay of the spent code: domain error, but the family revoke
  // it deliberately records must still persist.
  await assert.rejects(svc.token({
    grantType: "authorization_code", code: approved.code,
    clientId: client.clientId, clientSecret, redirectUri: REDIRECT,
    codeVerifier: verifier,
  }), (e) => e.code === "CODE_REPLAYED");
  assert.ok(methods().includes("revokeToken"),
    "code-replay family revoke was not persisted");
});

test("rbac: bootstrap/assign/revoke/custom role persist; kill-switch via audit replay", async () => {
  const { pg, methods } = stubPg();
  const svc = attachRbacWriteThrough(new RbacService({
    now: () => Date.parse("2026-12-20T00:00:00Z"),
  }), pg);
  await svc.bootstrapPlatformSuperAdmin("root", { reason: "initial setup" });
  await svc.bootstrapTenantOwner("tenant-1", "owner1",
    { reason: "tenant created" });
  const assignment = await svc.assignRole("owner1", {
    userId: "user2", roleCode: "tenant_member", tenantId: "tenant-1",
    reason: "joined",
  });
  await svc.revokeRole("owner1", assignment.id, { reason: "left" });
  await svc.createCustomRole("owner1", {
    tenantId: "tenant-1", code: "tenant_reporter", name: "Reporter",
    permissions: ["tenant.resource.read"],
  });
  await svc.setKillSwitch("root", "roleAssignment", false,
    { reason: "incident" });
  for (const m of ["insertAssignment", "revokeAssignment",
    "upsertCustomRole", "appendAudit"]) {
    assert.ok(methods().includes(m), `${m} not called`);
  }
  assert.equal(svc.killSwitch.isEnabled("roleAssignment"), false);
  // A fresh service over the same store (restart) replays the
  // kill_switch_changed audit event into its flags at wrap time.
  const restarted = attachRbacWriteThrough(new RbacService({
    now: () => Date.parse("2026-12-20T00:00:00Z"),
    store: svc.__writeThrough.raw.store,
  }), pg);
  assert.equal(restarted.killSwitch.isEnabled("roleAssignment"), false);
  assert.equal(restarted.can("owner1", "tenant.resource.read",
    { tenantId: "tenant-1" }), true); // sync read still works
});

test("reputation: event/dispute/privacy/badges/enabled persist", async () => {
  const { pg, methods } = stubPg();
  let n = 0;
  const svc = attachReputationWriteThrough(new ReputationService({
    credentialSecret: "test-secret-0123456789abcdef0123456789",
    now: () => Date.parse("2026-12-20T00:00:00Z"),
  }), pg);
  const { entry } = await svc.recordEvent({
    actorId: "a1", subjectId: "s1", type: "review", context: "commerce",
    rating: 5, referenceId: `order-${++n}`,
    idempotencyKey: `idem-rep-${++n}-abcdefgh`,
  });
  const dispute = await svc.openDispute(entry.id,
    { openedBy: "s1", reason: "not my order" });
  assert.ok(dispute.id);
  await svc.setPrivacy("s1", { visibility: "public" }, { by: "s1" });
  await svc.setEnabled(false, { by: "ops1", reason: "incident" });
  await svc.setEnabled(true, { by: "ops1" });
  for (const m of ["appendEvent", "insertDispute", "savePrivacy",
    "setEnabled"]) {
    assert.ok(methods().includes(m), `${m} not called`);
  }
  assert.equal(svc.status().enabled, true);
});

test("search: index/remove/kill-switch persist; rollback restores index", async () => {
  const { pg, methods } = stubPg();
  const svc = attachSearchWriteThrough(
    new SearchService({ now: () => Date.parse("2026-12-20T00:00:00Z") }), pg);
  await svc.indexDocument({
    id: "d1", type: "course", title: "Bangla Grammar Basics",
    body: "Learn Bangla grammar step by step", ownerId: "u1",
    visibility: "public", publishedAt: "2026-12-01T00:00:00Z",
  });
  assert.equal(svc.search("bangla grammar").total, 1); // sync read
  await svc.indexDocument({
    id: "d1", type: "course", title: "English Grammar Basics",
    body: "Learn English grammar step by step", ownerId: "u1",
    visibility: "public", publishedAt: "2026-12-01T00:00:00Z",
  });
  assert.equal(methods().filter((m) => m === "upsertDocument").length, 2);
  await svc.removeDocument("d1");
  assert.ok(methods().includes("deleteDocument"));
  await svc.setKillSwitch(true, { tenantId: "t1" });
  await svc.setKillSwitch(false, { tenantId: "t1" });
  assert.equal(methods().filter((m) => m === "setKillSwitch").length, 2);

  const failing = stubPg({ failOn: "upsertDocument" });
  const svc2 = attachSearchWriteThrough(
    new SearchService({ now: () => Date.parse("2026-12-20T00:00:00Z") }),
    failing.pg);
  await assert.rejects(svc2.indexDocument({
    id: "d9", type: "course", title: "Bangla Grammar",
    body: "grammar", ownerId: "u1", visibility: "public",
  }), (e) => e.code === "PERSISTENCE_FAILED");
  assert.equal(svc2.stats().documents, 0, "rolled-back doc still indexed");
});

test("site-builder: createSite persists site/pages/menu after homepage FK; publish persists", async () => {
  const { pg, calls, methods } = stubPg();
  const store = attachSiteBuilderWriteThrough(new SiteBuilderStore(), pg);
  const site = await store.createSite({
    ownerId: "owner1", slug: "my-site-wt", name: "My Site",
    templateKind: "blog",
  });
  const order = methods();
  assert.ok(order.includes("upsertSite") && order.includes("upsertPage")
    && order.includes("setHomepagePage") && order.includes("insertAudit"),
    order.join(","));
  // FK order: site (homepage null) -> pages -> setHomepagePage.
  assert.ok(order.indexOf("upsertSite") < order.indexOf("upsertPage"));
  assert.ok(order.indexOf("setHomepagePage") > order.indexOf("upsertPage"));
  const firstSite = calls.find((c) => c.method === "upsertSite");
  assert.equal(firstSite.args[0].homepagePageId, null);
  const home = store.listPages(site.id).find((p) => p.slug === "home");
  await store.transitionPage("owner1", site.id, "home", "publish");
  const published = await store.publishSite("owner1", site.id);
  assert.equal(published.status, "published");
  assert.equal(home.id, published.homepagePageId);
  const entry = await store.createEntry("owner1", site.id, {
    typeSlug: "post", title: "Hello world", fields: { body: "Text" },
  });
  assert.ok(entry.id);
  assert.ok(methods().includes("upsertEntry"));
});

test("developer: register/create/review/publish/version/yank dispatch conditional writes", async () => {
  const { pg, methods } = stubPg();
  const registry = attachDeveloperWriteThrough(
    new DeveloperRegistry({ now: () => new Date("2026-12-20T00:00:00Z") }), pg);
  await registry.registerDeveloper(
    { id: "dev1", name: "Dev One", email: "dev1@example.com" });
  await registry.createListing("dev1", {
    kind: "plugin", slug: "quiz-maker-wt", name: "Quiz Maker",
    version: "1.0.0", entry: "dist/index.js",
    permissions: ["content.read"],
  });
  await registry.review("quiz-maker-wt", "1.0.0",
    { reviewerId: "ops1", decision: "approved" });
  await registry.publish("dev1", "quiz-maker-wt", "1.0.0");
  await registry.submitVersion("dev1", "quiz-maker-wt", {
    kind: "plugin", slug: "quiz-maker-wt", name: "Quiz Maker",
    version: "1.1.0", entry: "dist/index.js",
    permissions: ["content.read"],
  });
  await registry.review("quiz-maker-wt", "1.1.0",
    { reviewerId: "ops1", decision: "approved" });
  await registry.publish("dev1", "quiz-maker-wt", "1.1.0");
  await registry.yank("quiz-maker-wt", "1.1.0",
    { by: "ops1", reason: "security" });
  for (const m of ["insertDeveloper", "createListing", "reviewVersion",
    "publishVersion", "insertVersion", "yankVersion"]) {
    assert.ok(methods().includes(m), `${m} not called`);
  }
  assert.equal(registry.getListing("quiz-maker-wt").currentVersion, "1.0.0");
});

test("miniapps: registry lifecycle + install/uninstall + kill switches persist", async () => {
  const { pg, methods } = stubPg();
  const registry = attachMiniAppsRegistryWriteThrough(
    new MiniAppRegistry(), pg);
  const manifest = {
    slug: "study-timer-wt", name: "Study Timer",
    description: "Pomodoro timer for study sessions",
    version: "1.0.0", entryUrl: "https://apps.example.com/study-timer/",
    category: "education",
    scopes: ["user.profile.read", "storage.read", "storage.write"],
    optionalScopes: ["notifications.send"],
  };
  await registry.createApp("pub1", manifest);
  await registry.submitForReview("pub1", manifest.slug, "1.0.0");
  await registry.startReview(manifest.slug, "1.0.0", { reviewerId: "ops1" });
  await registry.review(manifest.slug, "1.0.0",
    { reviewerId: "ops1", decision: "approved" });
  await registry.publish("pub1", manifest.slug, "1.0.0");
  for (const m of ["createApp", "submitForReview", "startReview",
    "reviewVersion", "publishVersion", "insertAudit"]) {
    assert.ok(methods().includes(m), `${m} not called`);
  }
  const installs = attachMiniAppsInstallsWriteThrough(
    new InstallService(registry.__writeThrough.raw), pg);
  const installed = await installs.installForUser({
    tenantId: "tenant-1", userId: "user1", slug: manifest.slug,
    grantedOptionalScopes: ["notifications.send"],
  });
  assert.ok(installed.installedAt);
  await installs.uninstallForUser(
    { tenantId: "tenant-1", userId: "user1", slug: manifest.slug });
  assert.equal(methods().filter((m) => m === "saveInstall").length, 2);
  await registry.killApp(manifest.slug, { actorId: "ops1", reason: "abuse" });
  await registry.reviveApp(manifest.slug, { actorId: "ops1", reason: "fixed" });
  await registry.setPlatformKillSwitch(
    { actorId: "ops1", reason: "incident", killed: true });
  await registry.setPlatformKillSwitch(
    { actorId: "ops1", reason: "over", killed: false });
  for (const m of ["killApp", "reviveApp", "setPlatformKillSwitch"]) {
    assert.ok(methods().includes(m), `${m} not called`);
  }
});

test("community: group/post/reaction/transfer/invite persist; transfer is one adapter call", async () => {
  const { pg, calls, methods } = stubPg();
  let n = 0;
  const svc = attachCommunityWriteThrough(new CommunityService({
    now: () => Date.UTC(2026, 11, 20), newId: () => `id-${++n}`,
  }), pg);
  const group = await svc.createGroup("owner-1", {
    name: "Freelancers Bangladesh", description: "Freelance community",
  });
  await svc.joinGroup("member-1", group.id);
  const post = await svc.createPost("member-1", group.id, "Hello everyone");
  await svc.react("owner-1", "post", post.id, "like");
  await svc.react("owner-1", "post", post.id, "like"); // toggle off
  assert.ok(methods().includes("deleteReaction"));
  await svc.transferOwnership("owner-1", group.id, "member-1");
  const transfers = calls.filter((c) => c.method === "transferOwnership");
  assert.equal(transfers.length, 1);
  assert.deepEqual(transfers[0].args.slice(0, 3),
    [group.id, "owner-1", "member-1"]);
  const privateGroup = await svc.createGroup("member-1", {
    name: "Private circle", description: "Invite only",
    privacy: "private", joinPolicy: "invite_only",
  });
  const invite = await svc.createInvite("member-1", privateGroup.id);
  await svc.joinGroup("guest-1", privateGroup.id, invite.code);
  assert.ok(methods().includes("consumeInvite"),
    "invite use must be the atomic conditional consume");
  for (const m of ["saveGroup", "saveMembership", "savePost",
    "setReaction", "saveInvite", "appendAudit"]) {
    assert.ok(methods().includes(m), `${m} not called`);
  }
});

test("ai ledger: reserve/settle/release persist exact amounts; AiService awaits ledger", async () => {
  const { pg, calls, methods } = stubPg();
  const ledger = attachAiLedgerWriteThrough(
    new CostLedger({ defaultBudgetMicro: 100000 }), pg);
  await ledger.setBudget("user1", 5000);
  const reservation = await ledger.reserve("user1", 400);
  await ledger.settle(reservation, 250);
  assert.deepEqual(methods(), ["setBudget", "reserve", "settle"]);
  assert.equal(calls[1].args[0].estimatedMicro, 400);
  assert.equal(calls[2].args[1], 250, "actual settle amount must persist");
  assert.equal(ledger.usage("user1").spentMicro, 250); // sync read

  const svc = new AiService({
    provider: { complete: async () => ({ text: "ok", usageTokens: 500 }) },
    router: createRouter([{
      id: "model-a", tasks: ["chat"], costPer1kMicro: 100,
      quality: 80, contextTokens: 8000,
    }]),
    ledger,
  });
  const result = await svc.complete(
    { userId: "user2", task: "chat", prompt: "hello", estTokens: 1000 });
  assert.equal(result.text, "ok");
  assert.equal(methods().filter((m) => m === "reserve").length, 2);
  assert.equal(methods().filter((m) => m === "settle").length, 2);

  const failing = stubPg({ failOn: "reserve" });
  const ledger2 = attachAiLedgerWriteThrough(
    new CostLedger({ defaultBudgetMicro: 100000 }), failing.pg);
  await assert.rejects(ledger2.reserve("user9", 100),
    (e) => e.code === "PERSISTENCE_FAILED");
  assert.equal(ledger2.usage("user9").reservedMicro, 0);
});

test("postgres wiring: all 26 snapshot modules wrapped write-through (fake pool)", async () => {
  const { createPostgresWiring, POSTGRES_SNAPSHOT_MODULES,
    POSTGRES_WRITE_THROUGH_MODULES } = await import("../postgres-wiring.js");
  async function query(text) {
    const sql = text.trim();
    if (sql === "SELECT 1 AS ok") return { rows: [{ ok: 1 }], rowCount: 1 };
    if (/AS seq\b/.test(sql)) return { rows: [{ seq: 0 }], rowCount: 1 };
    if (/count\(\*\)/i.test(sql)) return { rows: [{ n: 0, count: 0 }], rowCount: 1 };
    if (/^(INSERT|UPDATE|DELETE)\b/i.test(sql)) {
      return { rows: [{}], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  }
  const pool = {
    query,
    async connect() { return { query, release: () => {} }; },
    async end() {},
  };
  const pg = await createPostgresWiring({ pool, deps: {} });
  try {
    for (const m of REMAINING_WRITE_THROUGH_MODULES) {
      assert.ok(pg.writeThrough.includes(m), `${m} not write-through`);
      assert.ok(POSTGRES_SNAPSHOT_MODULES.includes(m), m);
    }
    assert.equal(POSTGRES_SNAPSHOT_MODULES.length, 26);
    // 26 snapshot + 11 tenant-scoped, all write-through.
    assert.equal(POSTGRES_WRITE_THROUGH_MODULES.length, 37);
    assert.equal(pg.writeThrough.length, 37);
    assert.deepEqual(pg.inMemory, []);
    const wrapped = [
      ["admissionDeps", "service"], ["adsDeps", "service"],
      ["analyticsDeps", "service"], ["attendanceDeps", "service"],
      ["automationDeps", "service"], ["bookingDeps", "service"],
      ["communityDeps", "service"], ["developerDeps", "registry"],
      ["domainsDeps", "service"], ["jobsDeps", "service"],
      ["miniappsDeps", "registry"], ["miniappsDeps", "installs"],
      ["portfolioDeps", "service"], ["rbacDeps", "service"],
      ["reputationDeps", "service"], ["searchDeps", "service"],
      ["siteBuilderDeps", "store"], ["ssoDeps", "service"],
      ["aiDeps", "ledger"],
    ];
    for (const [key, prop] of wrapped) {
      assert.ok(pg.deps[key][prop].__writeThrough,
        `${key}.${prop} not wrapped`);
    }
    assert.equal(pg.deps.rbacDeps.service.__writeThrough.module, "rbac");
    assert.equal(pg.deps.aiDeps.ledger.__writeThrough.module, "ai");
  } finally {
    await pg.close();
  }
});
