/**
 * Wave 19 Dev2 — write-through persistence for the remaining
 * snapshot-hydrated modules (the 18 outside Wave 18's money/content
 * batch): admission, ads, ai (cost ledger), analytics, attendance,
 * automation, booking, community, developer, domains, jobs,
 * miniapps (registry + installs), portfolio, rbac, reputation,
 * search, site-builder, sso.
 *
 * Same contract as money-content-write-through.js, on the same
 * engine (snapshot-write-through.js): mutating methods are async
 * and resolve only after the diff is persisted through the module's
 * existing postgres-store write methods; a persistence failure
 * rolls memory back and throws PersistenceWriteError (503); reads
 * stay synchronous. Derived indexes (idempotency/slug/client-event
 * maps hydrate rebuilds) are captured for rollback, never written.
 *
 * Honest limits, per module where they bite:
 *  - Lazy time-derived transitions on reads (admission offer
 *    expiry, booking hold refresh, jobs expiry, rbac denial audit)
 *    are not persisted by the read itself; they re-derive from
 *    stored timestamps after a restart and flush on the next
 *    mutation's diff.
 *  - rbac has no kill-switch table in its adapter: the flag change
 *    persists as the kill_switch_changed audit event the service
 *    already emits, and attachRbacWriteThrough replays those audit
 *    events into the flags at wrap time so a restart restores them.
 *  - ai: only the cost ledger is runtime-mutated (budgets,
 *    reservations, spend). The model catalogue is operator data
 *    written through pg.upsertModel directly; AiService.complete
 *    awaits the ledger, so a reservation is durable before the
 *    provider is called and settle is durable before the caller
 *    sees the answer. A settle persistence failure after a real
 *    provider charge surfaces as 503, never fake success; the
 *    charge itself is reconciled by the provider's own records.
 *  - automation registerDefinition mutates the host-registered
 *    definition catalogue (operator config, like the AI model
 *    catalogue), not tenant runtime state, so it is not wrapped;
 *    definitions are re-registered by the host at boot.
 *  - developer/miniapps version transitions dispatch to the
 *    adapter's conditional transition methods (review/publish/
 *    yank/…), never a blind upsert, so a racing writer loses
 *    honestly in SQL exactly as in memory.
 */
import {
  attachWriteThrough, killSwitchCollection, PersistenceWriteError,
} from "./snapshot-write-through.js";

const upsert = (name, fn, extra = {}) => ({
  name, kind: "map",
  added: (...args) => fn(...args), changed: (...args) => fn(...args),
  ...extra,
});
const insertArray = (name, fn, extra = {}) => ({
  name, kind: "array", added: (...args) => fn(...args), ...extra,
});
const derivedMap = (name, extra = {}) => ({
  name, kind: "map", derived: true, ...extra,
});
/** Audit arrays whose entries carry no id: identity is the content. */
const contentKey = (r) => JSON.stringify(r);
const ksRecord = (pg) =>
  killSwitchCollection((record) => pg.setKillSwitchFlag(record));
const ksArgs = (pg) => killSwitchCollection((record) =>
  pg.setKillSwitchFlag(record.flag, record.value, {
    by: record.by, reason: record.reason, at: record.at,
  }));
/** Collection living under service.<path> (store/deps.store/…). */
const under = (path) => ({
  get: (s) => path.reduce((o, k) => o[k], s),
  set: (s, v) => {
    const parent = path.slice(0, -1).reduce((o, k) => o[k], s);
    parent[path[path.length - 1]] = v;
  },
});
const clone = (v) => structuredClone(v);

// ---------------------------------------------------------------- admission
export function attachAdmissionWriteThrough(service, pg) {
  const institutionOfCycle = (ctx, cycleId) =>
    ctx.service.cycles.get(cycleId)?.institutionId ??
    ctx.before.get("cycles")?.get(cycleId)?.institutionId;
  return attachWriteThrough(service, {
    module: "admission",
    mutating: [
      "createCycle", "updateCycle", "openCycle", "closeCycle",
      "archiveCycle", "setCapacity", "createApplication",
      "updateApplication", "submitApplication", "withdrawApplication",
      "uploadDocument", "verifyDocument", "rejectDocument",
      "assignReviewer", "startReview", "requestDocuments",
      "approveApplication", "rejectApplication", "promoteWaitlist",
      "acceptOffer", "declineOffer", "revokeOffer", "enrolApplication",
      // Steps 246-250: guardian consent + section assignment mutate
      // the application row (collections above persist it).
      "recordGuardianConsent", "assignSection",
    ],
    collections: [
      upsert("cycles", (r) => pg.upsertCycle(r)),
      {
        name: "applications", kind: "map",
        added: (r, ctx) =>
          pg.upsertApplication(r, institutionOfCycle(ctx, r.cycleId)),
        changed: (r, _before, ctx) =>
          pg.upsertApplication(r, institutionOfCycle(ctx, r.cycleId)),
      },
      {
        name: "documents", kind: "map",
        added: (r, ctx) =>
          pg.upsertDocument(r, institutionOfCycle(ctx, r.cycleId)),
        changed: (r, _before, ctx) =>
          pg.upsertDocument(r, institutionOfCycle(ctx, r.cycleId)),
      },
      insertArray("reviews", (r, ctx) =>
        pg.insertReview(r, institutionOfCycle(ctx, r.cycleId))),
      insertArray("audit", (entry, ctx) => {
        const cycle = ctx.service.cycles.get(entry.entityId) ??
          ctx.service.cycles.get(entry.detail?.cycleId);
        const app = ctx.service.applications.get(entry.entityId);
        const institutionId = cycle?.institutionId ??
          (app ? institutionOfCycle(ctx, app.cycleId) : null) ??
          entry.detail?.institutionId ?? null;
        return pg.insertAudit(entry, { institutionId });
      }),
      ksRecord(pg),
    ],
  });
}

// ---------------------------------------------------------------- ads
export function attachAdsWriteThrough(service, pg) {
  return attachWriteThrough(service, {
    module: "ads",
    mutating: [
      "createAdvertiser", "suspendAdvertiser", "reinstateAdvertiser",
      "createCampaign", "updateCampaign", "submitForReview",
      "activateCampaign", "pauseCampaign", "completeCampaign",
      "archiveCampaign", "suspendCampaign", "reinstateCampaign",
      "createAd", "updateAd", "submitAd", "pauseAd", "resumeAd",
      "archiveAd", "suspendAd", "reviewCampaign", "reviewAd",
      "recordImpression", "recordClick", "recordEvent",
    ],
    collections: [
      upsert("advertisers", (r) => pg.upsertAdvertiser(r)),
      upsert("campaigns", (r) => pg.upsertCampaign(r)),
      upsert("ads", (r) => pg.upsertAd(r)),
      // Events are append-only and carry hashes only (the adapter
      // refuses raw viewer/ip fields); a duplicate delivery adds no
      // record, so it writes nothing.
      insertArray("events", (r) => pg.insertEvent(r)),
      derivedMap("eventsByClientId"),
      insertArray("audit", (e) => pg.insertAudit(e)),
      ksRecord(pg),
    ],
  });
}

// ---------------------------------------------------------------- attendance
export function attachAttendanceWriteThrough(service, pg) {
  const scopeOfRoutine = (ctx, routineId) =>
    ctx.service.routines.get(routineId)?.scopeId ??
    ctx.before.get("routines")?.get(routineId)?.scopeId;
  const scopeOfSession = (ctx, sessionId) =>
    ctx.service.sessions.get(sessionId)?.scopeId ??
    ctx.before.get("sessions")?.get(sessionId)?.scopeId;
  return attachWriteThrough(service, {
    module: "attendance",
    mutating: [
      "createRoutine", "addSlot", "removeSlot", "publishRoutine",
      "archiveRoutine", "addMember", "endMembership",
      "createSessionFromSlot", "createAdHocSession",
      "addPersonToSession", "closeSession", "reopenSession", "mark",
      "selfCheckIn", "markUnmarkedAbsent", "applyApprovedLeave",
      "requestLeave", "decideLeave", "cancelLeave",
    ],
    collections: [
      upsert("routines", (r) => pg.upsertRoutine(r)),
      {
        name: "slots", kind: "map",
        added: (r, ctx) => pg.upsertSlot(r, scopeOfRoutine(ctx, r.routineId)),
        changed: (r, _b, ctx) =>
          pg.upsertSlot(r, scopeOfRoutine(ctx, r.routineId)),
        deleted: (r, ctx) => pg.deleteSlot(r.id, scopeOfRoutine(ctx, r.routineId)),
      },
      upsert("members", (r) => pg.upsertMember(r)),
      upsert("leaves", (r) => pg.upsertLeave(r)),
      upsert("sessions", (r) => pg.upsertSession(r)),
      {
        name: "records", kind: "map",
        added: (r, ctx) => pg.upsertRecord(r, scopeOfSession(ctx, r.sessionId)),
        changed: (r, _b, ctx) =>
          pg.upsertRecord(r, scopeOfSession(ctx, r.sessionId)),
      },
      insertArray("audit", (entry, ctx) => {
        const scopeId = ctx.service.routines.get(entry.entityId)?.scopeId ??
          ctx.service.sessions.get(entry.entityId)?.scopeId ??
          ctx.service.leaves.get(entry.entityId)?.scopeId ??
          entry.detail?.scopeId ?? null;
        return pg.insertAudit(entry, { scopeId });
      }),
      ksRecord(pg),
    ],
  });
}

// ---------------------------------------------------------------- booking
export function attachBookingWriteThrough(service, pg) {
  const hostOf = (ctx, offeringId) =>
    ctx.service.offerings.get(offeringId)?.hostId ??
    ctx.before.get("offerings")?.get(offeringId)?.hostId;
  return attachWriteThrough(service, {
    module: "booking",
    mutating: [
      "createOffering", "updateOffering", "publishOffering",
      "archiveOffering", "addAvailability", "removeAvailability",
      "addBlackout", "removeBlackout", "createSlot", "generateSlots",
      "closeSlot", "reopenSlot", "cancelSlot", "book",
      "confirmPayment", "cancelBooking", "processRefund",
      "rescheduleBooking", "markCompleted", "markNoShow",
    ],
    collections: [
      upsert("offerings", (r) => pg.upsertOffering(r)),
      derivedMap("slugIndex"),
      {
        name: "availability", kind: "map",
        added: (r) => pg.upsertAvailability(r),
        changed: (r) => pg.upsertAvailability(r),
        deleted: (r) => pg.deleteAvailability(r.id),
      },
      {
        name: "blackouts", kind: "map",
        added: (r) => pg.insertBlackout(r),
        deleted: (r) => pg.deleteBlackout(r.id),
      },
      {
        name: "slots", kind: "map",
        added: (r, ctx) => pg.upsertSlot(r, hostOf(ctx, r.offeringId)),
        changed: (r, _b, ctx) => pg.upsertSlot(r, hostOf(ctx, r.offeringId)),
      },
      {
        name: "bookings", kind: "map",
        added: (r, ctx) => {
          // The idempotency side map is key -> bookingId; the key
          // must land on the booking row or hydrate loses it.
          let idempotencyKey = null;
          for (const [key, bookingId] of ctx.service.idempotency) {
            if (bookingId === r.id) {
              // Map key is `${clientId}:${key}`; the column stores
              // the bare key (hydrate re-prefixes the client).
              idempotencyKey = key.slice(r.clientId.length + 1);
              break;
            }
          }
          return pg.upsertBooking(r, { idempotencyKey });
        },
        changed: (r) => pg.upsertBooking(r),
      },
      derivedMap("idempotency"),
      derivedMap("paymentUse"),
      derivedMap("refundUse"),
      insertArray("audit", (e) => pg.insertAudit(e)),
      ksArgs(pg),
    ],
  });
}

// ---------------------------------------------------------------- jobs
export function attachJobsWriteThrough(service, pg) {
  return attachWriteThrough(service, {
    module: "jobs",
    mutating: [
      "registerEmployer", "updateEmployer", "addEmployerMember",
      "removeEmployerMember", "transferOwnership",
      "submitVerification", "reviewVerification", "suspendEmployer",
      "unsuspendEmployer", "createJob", "updateJob", "publishJob",
      "pauseJob", "closeJob", "archiveJob", "expireJobs", "saveJob",
      "unsaveJob", "applyToJob", "transitionApplication",
      "withdrawApplication", "addApplicationNote", "reportTarget",
      "reviewReport",
    ],
    collections: [
      // Employer members and application notes are embedded sets the
      // adapter syncs atomically with their parent row.
      upsert("employers", (r) => pg.upsertEmployer(r)),
      upsert("jobs", (r) => pg.upsertJob(r)),
      upsert("applications", (r) => pg.upsertApplication(r)),
      upsert("reports", (r) => pg.upsertReport(r)),
      {
        name: "savedJobs", kind: "map",
        added: (r) => pg.insertSavedJob(r),
        deleted: (r) => pg.deleteSavedJob(r.userId, r.jobId),
      },
      insertArray("audit", (e) => pg.insertAudit(e)),
      ksArgs(pg),
    ],
  });
}

// ---------------------------------------------------------------- portfolio
export function attachPortfolioWriteThrough(service, pg) {
  return attachWriteThrough(service, {
    module: "portfolio",
    mutating: [
      "createPortfolio", "updatePortfolio", "setContactVisibility",
      "archivePortfolio", "unarchivePortfolio", "createProject",
      "updateProject", "publishProject", "unpublishProject",
      "archiveProject", "reorderProjects", "createCvEntry",
      "updateCvEntry", "publishCvEntry", "unpublishCvEntry",
      "archiveCvEntry", "addSkill", "updateSkill", "removeSkill",
      "verifyItem", "revokeVerification", "publishSite",
      "unpublishSite", "reportPortfolio", "withdrawReport",
      "resolveReport", "suspendPortfolio", "restorePortfolio",
    ],
    collections: [
      // upsertPortfolio also inserts the immutable publish snapshot
      // row when the record carries one (publishSite).
      upsert("portfolios", (r) => pg.upsertPortfolio(r)),
      upsert("projects", (r) => pg.upsertProject(r)),
      upsert("cvEntries", (r) => pg.upsertCvEntry(r)),
      {
        name: "skills", kind: "map",
        added: (r) => pg.upsertSkill(r),
        changed: (r) => pg.upsertSkill(r),
        deleted: (r) => pg.deleteSkill(r.id),
      },
      upsert("reports", (r) => pg.upsertReport(r)),
      {
        name: "idempotency", kind: "map",
        persistDiff: async (diff) => {
          for (const { key, record } of diff.added) {
            await pg.putIdempotency(key, record);
          }
          if (diff.changed.length || diff.deleted.length) {
            throw new Error("portfolio idempotency records are immutable");
          }
        },
      },
      insertArray("audit", (e) => pg.insertAudit(e)),
      ksArgs(pg),
    ],
  });
}

// ---------------------------------------------------------------- analytics
export function attachAnalyticsWriteThrough(service, pg) {
  const flattenEvents = (s) =>
    [...s.store.tenants.values()].flatMap((b) => b.events);
  const flattenOptOuts = (s) => [...s.store.tenants.entries()]
    .flatMap(([tenantId, b]) =>
      [...b.optOuts].map((identity) => ({ tenantId, identity })));
  return attachWriteThrough(service, {
    module: "analytics",
    mutating: [
      "ingest", "ingestBatch", "optOut", "optIn", "eraseSubject",
      "purgeExpired",
    ],
    collections: [
      {
        name: "events", kind: "array", get: flattenEvents,
        persistDiff: async (diff, ctx) => {
          for (const { record } of diff.added) await pg.insertEvent(record);
          if (diff.changed.length) {
            throw new Error("analytics events are immutable");
          }
          if (diff.deleted.length) {
            if (ctx.method === "eraseSubject") {
              const byIdentity = new Map();
              for (const { record } of diff.deleted) {
                byIdentity.set(`${record.tenantId}\0${record.identity}`,
                  [record.tenantId, record.identity]);
              }
              for (const [tenantId, identity] of byIdentity.values()) {
                await pg.eraseIdentity(tenantId, identity);
              }
            } else if (ctx.method === "purgeExpired") {
              // Deleted rows are exactly occurredAt < cutoff; purging
              // to max(deleted)+1ms deletes the same set in SQL.
              const byTenant = new Map();
              for (const { record } of diff.deleted) {
                const ms = Date.parse(record.occurredAt);
                byTenant.set(record.tenantId,
                  Math.max(byTenant.get(record.tenantId) ?? 0, ms + 1));
              }
              for (const [tenantId, cutoffMs] of byTenant) {
                await pg.purgeOlderThan(tenantId, cutoffMs);
              }
            } else {
              throw new Error(
                `analytics events deleted by ${ctx.method} have no persistence handler`);
            }
          }
        },
      },
      {
        name: "optOuts", kind: "array", get: flattenOptOuts,
        key: (r) => `${r.tenantId}\0${r.identity}`,
        added: (r) => pg.setOptOut(r.tenantId, r.identity, true),
        deleted: (r) => pg.setOptOut(r.tenantId, r.identity, false),
      },
      ksRecord(pg),
    ],
    captureState: (svc) => ({
      tenants: clone(svc.store.tenants), seq: svc.store.seq,
      killSwitch: svc.killSwitch.snapshot(),
    }),
    restoreState: (svc, state) => {
      svc.store.tenants = state.tenants;
      svc.store.seq = state.seq;
      svc.killSwitch.flags = { ...state.killSwitch.flags };
      svc.killSwitch.history = clone(state.killSwitch.history);
    },
  });
}

// ---------------------------------------------------------------- automation
export function attachAutomationWriteThrough(service, pg) {
  const store = (name) => under(["store", name]);
  return attachWriteThrough(service, {
    module: "automation",
    mutating: [
      "setKillSwitch", "setQuota", "createWorkflow", "updateWorkflow",
      "setWorkflowStatus", "triggerRun", "receiveWebhook",
      "executeRun", "cancelRun", "publishTemplate", "reviewTemplate",
      "installTemplate",
    ],
    collections: [
      upsert("workflows", (r) => pg.upsertWorkflow(r), store("workflows")),
      upsert("templates", (r) => pg.upsertTemplate(r), store("templates")),
      {
        name: "installs", kind: "map", ...store("installs"),
        added: (r) => pg.insertInstall(r),
      },
      {
        name: "runs", kind: "map", ...store("runs"),
        added: (r) => pg.saveRun(r, { insertOnly: true }),
        changed: (r) => pg.saveRun(r),
      },
      derivedMap("runByIdempotency", store("runByIdempotency")),
      {
        name: "quotaOverrides", kind: "map",
        get: (s) => s.quota.overrides,
        persistDiff: async (diff, ctx) => {
          for (const { key: tenantId, record: limits } of
            [...diff.added, ...diff.changed]) {
            await pg.saveQuotaUsage(tenantId, ctx.service.quota.periodKey(),
              ctx.service.quota.usageFor(tenantId), limits);
          }
          if (diff.deleted.length) {
            throw new Error("automation quota overrides are never deleted");
          }
        },
      },
      {
        name: "quotaUsage", kind: "map",
        get: (s) => s.quota.usage,
        persistDiff: async (diff, ctx) => {
          for (const { key, record } of [...diff.added, ...diff.changed]) {
            const at = key.lastIndexOf("|");
            const tenantId = key.slice(0, at);
            const period = key.slice(at + 1);
            await pg.saveQuotaUsage(tenantId, period, record,
              ctx.service.quota.overrides.get(tenantId) ?? {});
          }
          if (diff.deleted.length) {
            throw new Error("automation quota usage is never deleted");
          }
        },
      },
      insertArray("audit", (entry, ctx) => {
        const tenantId =
          ctx.service.store.templates.get(entry.entityId)?.authorTenantId ??
          ctx.service.store.workflows.get(entry.entityId)?.tenantId ?? null;
        return pg.insertAudit(entry, { tenantId });
      }, { ...store("audit"), key: contentKey }),
      ksRecord(pg),
    ],
    captureState: (svc) => ({
      workflows: clone(svc.store.workflows), runs: clone(svc.store.runs),
      runByIdempotency: clone(svc.store.runByIdempotency),
      templates: clone(svc.store.templates),
      installs: clone(svc.store.installs), audit: clone(svc.store.audit),
      usage: clone(svc.quota.usage), overrides: clone(svc.quota.overrides),
      killSwitch: svc.killSwitch.snapshot(),
    }),
    restoreState: (svc, state) => {
      svc.store.workflows = state.workflows;
      svc.store.runs = state.runs;
      svc.store.runByIdempotency = state.runByIdempotency;
      svc.store.templates = state.templates;
      svc.store.installs = state.installs;
      svc.store.audit = state.audit;
      svc.quota.usage = state.usage;
      svc.quota.overrides = state.overrides;
      svc.killSwitch.flags = { ...state.killSwitch.flags };
      svc.killSwitch.history = clone(state.killSwitch.history);
      // The engine holds the same store/quota/killSwitch objects, so
      // replacing their fields (not the objects) keeps it in sync.
      svc.engine.store = svc.store;
      svc.engine.quota = svc.quota;
      svc.engine.killSwitch = svc.killSwitch;
    },
  });
}

// ---------------------------------------------------------------- domains
export function attachDomainsWriteThrough(service, pg) {
  const store = (name) => under(["store", name]);
  return attachWriteThrough(service, {
    module: "domains",
    mutating: [
      "claimSlug", "releaseSlug", "renameSlug", "addReservedName",
      "banSlug", "liftSlugBan", "expireStalePending",
      "addCustomDomain", "reissueVerification", "verifyCustomDomain",
      "requestSsl", "refreshSsl", "markRoutingConfirmed",
      "markRoutingLost", "removeCustomDomain",
    ],
    collections: [
      // Slug/custom-domain records are tombstones, never deleted;
      // custom domains persist the token HASH only (the adapter
      // refuses plaintext token fields).
      upsert("slugs", (r) => pg.upsertSlug(r), store("slugs")),
      upsert("customDomains", (r) => pg.upsertCustomDomain(r),
        store("customDomains")),
      upsert("dynamicReserved", (r) => pg.upsertReservedName(r),
        store("dynamicReserved")),
      insertArray("audit", (e) => pg.insertAudit(e), store("audit")),
      ksRecord(pg),
    ],
    captureState: (svc) => ({
      slugs: clone(svc.store.slugs),
      customDomains: clone(svc.store.customDomains),
      dynamicReserved: clone(svc.store.dynamicReserved),
      audit: clone(svc.store.audit), seq: svc.seq,
      killSwitch: svc.killSwitch.snapshot(),
    }),
    restoreState: (svc, state) => {
      svc.store.slugs = state.slugs;
      svc.store.customDomains = state.customDomains;
      svc.store.dynamicReserved = state.dynamicReserved;
      svc.store.audit = state.audit;
      svc.seq = state.seq;
      svc.killSwitch.flags = { ...state.killSwitch.flags };
      svc.killSwitch.history = clone(state.killSwitch.history);
    },
  });
}

// ---------------------------------------------------------------- sso
export function attachSsoWriteThrough(service, pg) {
  const store = (name) => under(["store", name]);
  return attachWriteThrough(service, {
    module: "sso",
    mutating: [
      "registerClient", "updateClient", "rotateClientSecret",
      "disableClient", "enableClient", "authorizeRequest",
      "approveConsent", "denyConsent", "token", "revoke",
      "revokeConsent",
    ],
    collections: [
      // Records hold hashes only; the adapter refuses plaintext.
      upsert("clients", (r) => pg.upsertClient(r), store("clients")),
      {
        name: "consents", kind: "map", ...store("consents"),
        added: (r) => pg.upsertConsent(r),
        changed: (r) => pg.upsertConsent(r),
        deleted: (r) => pg.deleteConsent(r.userId, r.clientId),
      },
      {
        name: "codesByHash", kind: "map", ...store("codesByHash"),
        added: (r) => pg.insertCode(r),
        changed: async (r, before) => {
          if (!before.usedAt && r.usedAt) {
            // Burn-on-presentation: consumeCode only matches a live
            // code; a revoked/expired code stays blocked by those
            // fields after a restart, so a null there is honest.
            const consumed = await pg.consumeCode(r.codeHash, { at: r.usedAt });
            if (!consumed && !before.revokedAt &&
                Date.parse(before.expiresAt) > Date.parse(r.usedAt)) {
              throw new Error(
                "sso code consume matched no PostgreSQL row (state diverged)");
            }
          } else if (!before.revokedAt && r.revokedAt) {
            await pg.revokeCode(r.codeHash, r.revokeReason, { at: r.revokedAt });
          } else {
            throw new Error("sso authorization code mutated beyond use/revoke");
          }
        },
      },
      {
        name: "tokensByHash", kind: "map", ...store("tokensByHash"),
        added: (r) => pg.insertToken(r),
        changed: async (r, before) => {
          if (!before.replacedByHash && r.replacedByHash) {
            const rotated = await pg.rotateToken(
              r.tokenHash, r.replacedByHash, { at: r.revokedAt });
            if (!rotated) {
              throw new Error(
                "sso token rotation matched no PostgreSQL row (state diverged)");
            }
          } else if (!before.revokedAt && r.revokedAt) {
            await pg.revokeToken(r.tokenHash, r.revokeReason, { at: r.revokedAt });
          } else {
            throw new Error("sso token mutated beyond revoke/rotate");
          }
        },
      },
      insertArray("audit", (e) => pg.insertAudit(e),
        { ...store("audit"), key: contentKey }),
      ksRecord(pg),
    ],
    captureState: (svc) => ({
      clients: clone(svc.store.clients),
      codesByHash: clone(svc.store.codesByHash),
      tokensByHash: clone(svc.store.tokensByHash),
      consents: clone(svc.store.consents), audit: clone(svc.store.audit),
      killSwitch: svc.killSwitch.snapshot(),
    }),
    restoreState: (svc, state) => {
      svc.store.clients = state.clients;
      svc.store.codesByHash = state.codesByHash;
      svc.store.tokensByHash = state.tokensByHash;
      svc.store.consents = state.consents;
      svc.store.audit = state.audit;
      svc.killSwitch.flags = { ...state.killSwitch.flags };
      svc.killSwitch.history = clone(state.killSwitch.history);
    },
  });
}

// ---------------------------------------------------------------- rbac
export function attachRbacWriteThrough(service, pg) {
  // No kill-switch table in the rbac adapter: replay the persisted
  // kill_switch_changed audit events so flags survive a restart.
  // Wave 23: hydrate loads the latest event per flag separately
  // (store.killSwitchAuditEvents) so audit-cap rotation of the
  // retained window can never lose flag state; fall back to the
  // retained log for stores hydrated before that existed.
  const killSwitchEvents = service.store.killSwitchAuditEvents?.length
    ? service.store.killSwitchAuditEvents : service.store.auditLog;
  for (const event of killSwitchEvents) {
    if (event.type === "kill_switch_changed" &&
        event.detail?.flag in service.killSwitch.flags) {
      service.killSwitch.flags[event.detail.flag] = Boolean(event.detail.value);
    }
  }
  const store = (name) => under(["store", name]);
  return attachWriteThrough(service, {
    module: "rbac",
    mutating: [
      "bootstrapPlatformSuperAdmin", "bootstrapTenantOwner",
      "assignRole", "revokeRole", "syncTenantMembership",
      "createCustomRole", "updateCustomRole", "deleteCustomRole",
      "setKillSwitch",
    ],
    collections: [
      // Custom roles before assignments: insertAssignment resolves
      // the role row, so a role created in the same mutation (never
      // today, but cheap to order) must land first.
      {
        name: "customRoles", kind: "map", ...store("customRoles"),
        added: (r) => pg.upsertCustomRole(r),
        changed: (r) => pg.upsertCustomRole(r),
        deleted: (r) => pg.deleteCustomRole(r.tenantId, r.code),
      },
      {
        name: "assignments", kind: "map", ...store("assignments"),
        added: (r) => pg.insertAssignment(r),
        changed: async (r, before) => {
          if (!before.revokedAt && r.revokedAt) {
            const ok = await pg.revokeAssignment(
              r.id, r.revokedAt, r.revokeReason,
              { tenantId: r.tenantId ?? null });
            if (ok === false) {
              throw new Error(
                `rbac assignment ${r.id}: revoke matched no PostgreSQL row`);
            }
          } else {
            throw new Error("rbac assignment mutated beyond revocation");
          }
        },
      },
      // Wave 23 audit cap: rotation removes the oldest prefix from
      // MEMORY only; the append-only rbac_audit_log row stays (it
      // is the archive). A deleted diff entry is therefore legal
      // only up to the archived+dropped counter delta this mutation
      // produced — any other disappearance is a bug and fails.
      {
        name: "auditLog", kind: "array", ...store("auditLog"),
        key: contentKey,
        persistDiff: async (diff, ctx) => {
          const beforeStats = ctx.before.get("auditStats");
          const rotated =
            (service.store.auditArchivedCount - beforeStats.archived) +
            (service.store.auditDroppedCount - beforeStats.dropped);
          if (diff.deleted.length > rotated) {
            throw new Error(
              `rbac auditLog lost ${diff.deleted.length} entries but ` +
              `cap rotation accounted for ${rotated}; refusing to ` +
              `treat unaccounted audit loss as rotation`);
          }
          if (diff.changed.length) {
            throw new Error("rbac auditLog entries are append-only; mutation refused");
          }
          for (const { record } of diff.added) await pg.appendAudit(record);
        },
      },
      {
        name: "auditStats", kind: "value", derived: true,
        get: (svc) => ({
          archived: svc.store.auditArchivedCount,
          dropped: svc.store.auditDroppedCount,
          totalEmitted: svc.store.auditTotalEmitted,
          lastArchivedAt: svc.store.auditLastArchivedAt,
        }),
      },
      // Captured for rollback; durability is the audit event above.
      {
        name: "killSwitch", kind: "value", derived: true,
        get: (s) => s.killSwitch.snapshot(),
      },
    ],
    captureState: (svc) => ({
      assignments: clone(svc.store.assignments),
      customRoles: clone(svc.store.customRoles),
      auditLog: clone(svc.store.auditLog),
      auditStats: {
        archived: svc.store.auditArchivedCount,
        dropped: svc.store.auditDroppedCount,
        totalEmitted: svc.store.auditTotalEmitted,
        lastArchivedAt: svc.store.auditLastArchivedAt,
      },
      killSwitch: svc.killSwitch.snapshot(),
    }),
    restoreState: (svc, state) => {
      svc.store.assignments = state.assignments;
      svc.store.customRoles = state.customRoles;
      svc.store.auditLog = state.auditLog;
      svc.store.auditArchivedCount = state.auditStats.archived;
      svc.store.auditDroppedCount = state.auditStats.dropped;
      svc.store.auditTotalEmitted = state.auditStats.totalEmitted;
      svc.store.auditLastArchivedAt = state.auditStats.lastArchivedAt;
      svc.killSwitch.flags = { ...state.killSwitch.flags };
      svc.killSwitch.history = clone(state.killSwitch.history);
      svc.killSwitch.historyDropped = state.killSwitch.historyDropped ?? 0;
    },
  });
}

// ---------------------------------------------------------------- reputation
export function attachReputationWriteThrough(service, pg) {
  const snap = (field, key) => ({
    get: (s) => s.snapshot()[field], ...(key ? { key } : {}),
  });
  return attachWriteThrough(service, {
    module: "reputation",
    mutating: [
      "setEnabled", "recordEvent", "moderateEvent", "refreshBadges",
      "openDispute", "transitionDispute", "setPrivacy",
    ],
    collections: [
      insertArray("entries", (r) => pg.appendEvent(r), snap("entries")),
      {
        name: "disputes", kind: "array", ...snap("disputes"),
        added: (r) => pg.insertDispute(r),
        changed: (r, before) =>
          pg.updateDispute(r, { fromState: before.state }),
      },
      {
        name: "privacy", kind: "array",
        ...snap("privacy", (r) => r.subjectId),
        added: ({ subjectId, ...p }) => pg.savePrivacy(subjectId, p),
        changed: ({ subjectId, ...p }) => pg.savePrivacy(subjectId, p),
      },
      {
        // Badges persist as one subject's whole set.
        name: "badges", kind: "array",
        ...snap("badges", (r) => `${r.subjectId}\0${r.badgeId}`),
        persistDiff: async (diff, ctx) => {
          const subjects = new Set(
            [...diff.added, ...diff.changed, ...diff.deleted]
              .map(({ record }) => record.subjectId));
          const all = ctx.service.snapshot().badges;
          for (const subjectId of subjects) {
            await pg.saveBadges(subjectId, all
              .filter((b) => b.subjectId === subjectId)
              .map(({ subjectId: _s, ...badge }) => badge));
          }
        },
      },
      {
        name: "enabledState", kind: "value",
        get: (s) => {
          const { enabled, killReason } = s.snapshot();
          return { enabled, killReason };
        },
        changed: async (after) => {
          await pg.setEnabled(after.enabled, {
            by: after.killReason?.by ?? null,
            reason: after.killReason?.reason ?? null,
            ...(after.killReason?.at ? { at: after.killReason.at } : {}),
          });
        },
      },
    ],
    captureState: (svc) => svc.snapshot(),
    restoreState: (svc, snapshot) => svc.restoreSnapshot(snapshot),
  });
}

// ---------------------------------------------------------------- search
export function attachSearchWriteThrough(service, pg) {
  return attachWriteThrough(service, {
    module: "search",
    mutating: ["setKillSwitch", "indexDocument", "indexMany", "removeDocument"],
    collections: [
      {
        name: "documents", kind: "array",
        get: (s) => s.snapshotState().documents,
        added: (r) => pg.upsertDocument(r),
        // Wave 29: before decides steady-state tenant edit (app
        // path) vs visibility/tenant boundary crossing (service
        // path) in the store; deleted carries its shape likewise.
        changed: (r, before) => pg.upsertDocument(r, { before }),
        deleted: (r) => pg.deleteDocument(r.id, {
          tenantId: r.tenantId, visibility: r.visibility,
          status: r.status,
        }),
      },
      {
        name: "killSwitchState", kind: "value",
        get: (s) => {
          const { killed, killedTenants } = s.snapshotState();
          return { killed, killedTenants };
        },
        changed: async (after, before) => {
          if (after.killed !== before.killed) {
            await pg.setKillSwitch(after.killed, { tenantId: null });
          }
          const beforeSet = new Set(before.killedTenants);
          const afterSet = new Set(after.killedTenants);
          for (const t of afterSet) {
            if (!beforeSet.has(t)) await pg.setKillSwitch(true, { tenantId: t });
          }
          for (const t of beforeSet) {
            if (!afterSet.has(t)) await pg.setKillSwitch(false, { tenantId: t });
          }
        },
      },
    ],
    captureState: (svc) => svc.snapshotState(),
    restoreState: (svc, state) => svc.restoreState(state),
  });
}

// ---------------------------------------------------------------- site-builder
export function attachSiteBuilderWriteThrough(store, pg) {
  const del = (kind) => (r) => pg.deleteRecord(kind, r.id);
  return attachWriteThrough(store, {
    module: "site-builder",
    mutating: [
      "createSite", "updateSite", "addMember", "removeMember",
      "publishSite", "unpublishSite", "suspendSite", "liftSuspension",
      "attachDomain", "verifyDomain", "createContentType",
      "updateContentType", "deleteContentType", "createTaxonomy",
      "createTerm", "reparentTerm", "deleteTerm", "createEntry",
      "updateEntry", "restoreRevision", "transitionEntry",
      "publishDue", "deleteEntry", "createPage", "updatePage",
      "transitionPage", "deletePage", "upsertMenu", "importSite",
    ],
    collections: [
      {
        // Homepage FK: a site created/imported in this mutation
        // points at a page that does not exist in SQL yet, so the
        // site lands with homepage null and the homepage collection
        // below sets it after pages persist.
        name: "sites", kind: "map",
        added: (r) => pg.upsertSite({ ...r, homepagePageId: null }),
        changed: (r, before) => pg.upsertSite(
          r.homepagePageId === before.homepagePageId
            ? r : { ...r, homepagePageId: before.homepagePageId }),
      },
      {
        name: "taxonomies", kind: "map",
        added: (r) => pg.upsertTaxonomy(r),
        changed: (r) => pg.upsertTaxonomy(r),
        deleted: del("taxonomy"),
      },
      {
        name: "contentTypes", kind: "map",
        added: (r) => pg.upsertContentType(r),
        changed: (r) => pg.upsertContentType(r),
        deleted: del("contentType"),
      },
      {
        name: "terms", kind: "map",
        added: (r) => pg.upsertTerm(r),
        changed: (r) => pg.upsertTerm(r),
        deleted: del("term"),
      },
      {
        name: "pages", kind: "map",
        added: (r) => pg.upsertPage(r),
        changed: (r) => pg.upsertPage(r),
        deleted: del("page"),
      },
      {
        name: "menus", kind: "map",
        added: (r) => pg.upsertMenu(r),
        changed: (r) => pg.upsertMenu(r),
        deleted: del("menu"),
      },
      {
        name: "entries", kind: "map",
        added: (r) => pg.upsertEntry(r),
        changed: (r) => pg.upsertEntry(r),
        deleted: del("entry"),
      },
      {
        name: "homepage", kind: "value",
        get: (s) => Object.fromEntries(
          [...s.sites.values()].map((site) => [site.id, site.homepagePageId])),
        changed: async (after, before) => {
          for (const [siteId, pageId] of Object.entries(after)) {
            if (before[siteId] !== pageId) {
              await pg.setHomepagePage(siteId, pageId);
            }
          }
        },
      },
      insertArray("auditLog", (e) => pg.insertAudit(e)),
      ksRecord(pg),
    ],
    captureState: (svc) => ({
      sites: clone(svc.sites), contentTypes: clone(svc.contentTypes),
      taxonomies: clone(svc.taxonomies), terms: clone(svc.terms),
      entries: clone(svc.entries), pages: clone(svc.pages),
      menus: clone(svc.menus), auditLog: clone(svc.auditLog),
      seq: svc.seq, killSwitch: svc.killSwitch.snapshot(),
    }),
    restoreState: (svc, state) => {
      svc.sites = state.sites;
      svc.contentTypes = state.contentTypes;
      svc.taxonomies = state.taxonomies;
      svc.terms = state.terms;
      svc.entries = state.entries;
      svc.pages = state.pages;
      svc.menus = state.menus;
      svc.auditLog = state.auditLog;
      svc.seq = state.seq;
      svc.killSwitch.flags = { ...state.killSwitch.flags };
      svc.killSwitch.history = clone(state.killSwitch.history);
    },
  });
}

// ---------------------------------------------------------------- developer
export function attachDeveloperWriteThrough(registry, pg) {
  // Versions live in a nested Map; flatten for diffing (JSON eq
  // cannot see inside a Map).
  const flatten = (listing) => ({
    ...listing,
    versions: [...listing.versions.entries()]
      .map(([version, record]) => ({ version, record })),
  });
  return attachWriteThrough(registry, {
    module: "developer",
    mutating: [
      "registerDeveloper", "createListing", "submitVersion", "review",
      "publish", "yank", "rollback",
    ],
    collections: [
      {
        name: "developers", kind: "map",
        added: (r) => pg.insertDeveloper(r),
      },
      {
        name: "listings", kind: "map", clone: (r) => clone(flatten(r)),
        persistDiff: async (diff) => {
          for (const { record } of diff.added) {
            const first = record.versions[0];
            if (!first) throw new Error("developer listing has no version");
            await pg.createListing(record.ownerId, first.record);
          }
          for (const { record, before } of diff.changed) {
            const beforeVersions = new Map(
              before.versions.map((v) => [v.version, v.record]));
            let versionTransition = false;
            for (const { version, record: rec } of record.versions) {
              const prev = beforeVersions.get(version);
              if (!prev) {
                await pg.insertVersion(rec);
                versionTransition = true;
              } else if (prev.status !== rec.status) {
                versionTransition = true;
                if (rec.status === "approved" || rec.status === "rejected") {
                  await pg.reviewVersion(record.slug, version, rec.review);
                } else if (rec.status === "published") {
                  await pg.publishVersion(record.slug, version,
                    { actorId: record.ownerId });
                } else if (rec.status === "yanked") {
                  await pg.yankVersion(record.slug, version, rec.yank);
                } else {
                  throw new Error(
                    `developer version ${prev.status} -> ${rec.status} has no persistence handler`);
                }
              }
            }
            if (!versionTransition &&
                before.currentVersion !== record.currentVersion) {
              await pg.rollbackListing(record.slug, record.currentVersion,
                { actorId: record.ownerId });
            }
          }
          if (diff.deleted.length) {
            throw new Error("developer listings are never deleted");
          }
        },
      },
      ksRecord(pg),
    ],
    captureState: (svc) => ({
      developers: clone(svc.developers), listings: clone(svc.listings),
    }),
    restoreState: (svc, state) => {
      svc.developers = state.developers;
      svc.listings = state.listings;
    },
  });
}

// ---------------------------------------------------------------- miniapps
export function attachMiniAppsRegistryWriteThrough(registry, pg) {
  const flatten = (app) => ({
    ...app,
    versions: [...app.versions.entries()]
      .map(([version, record]) => ({ version, record })),
  });
  return attachWriteThrough(registry, {
    module: "miniapps",
    mutating: [
      "createApp", "submitVersion", "submitForReview", "startReview",
      "review", "publish", "yankVersion", "killApp", "reviveApp",
      "setPlatformKillSwitch",
    ],
    collections: [
      {
        name: "apps", kind: "map", clone: (r) => clone(flatten(r)),
        persistDiff: async (diff) => {
          for (const { record } of diff.added) {
            const first = record.versions[0];
            if (!first) throw new Error("mini-app has no version");
            await pg.createApp(record.publisherId, first.record,
              { at: record.createdAt });
            if (record.killed) await pg.killApp(record.slug, record.killed);
          }
          for (const { record, before } of diff.changed) {
            const beforeVersions = new Map(
              before.versions.map((v) => [v.version, v.record]));
            for (const { version, record: rec } of record.versions) {
              const prev = beforeVersions.get(version);
              if (!prev) {
                await pg.insertVersion(rec);
              } else if (prev.status !== rec.status) {
                if (rec.status === "submitted") {
                  await pg.submitForReview(record.slug, version);
                } else if (rec.status === "in_review") {
                  await pg.startReview(record.slug, version);
                } else if (rec.status === "approved" ||
                    rec.status === "rejected") {
                  await pg.reviewVersion(record.slug, version, rec.review);
                } else if (rec.status === "published") {
                  await pg.publishVersion(record.slug, version);
                } else if (rec.status === "yanked") {
                  await pg.yankVersion(record.slug, version, rec.yank);
                } else {
                  throw new Error(
                    `mini-app version ${prev.status} -> ${rec.status} has no persistence handler`);
                }
              }
            }
            if (!before.killed && record.killed) {
              await pg.killApp(record.slug, record.killed);
            } else if (before.killed && !record.killed) {
              await pg.reviveApp(record.slug);
            }
          }
          if (diff.deleted.length) {
            throw new Error("mini-apps are never deleted");
          }
        },
      },
      {
        name: "platformKilled", kind: "value",
        changed: async (after, before, ctx) => {
          if (after) {
            await pg.setPlatformKillSwitch({
              actorId: after.actorId, reason: after.reason,
              killed: true, at: after.at,
            });
          } else {
            // Revive actor/reason live in the audit entry the
            // service just appended.
            const entry = [...ctx.service.audit].reverse()
              .find((e) => e.action === "platform.revived");
            await pg.setPlatformKillSwitch({
              actorId: entry?.actorId ?? before?.actorId ?? "system",
              reason: entry?.reason ?? before?.reason ?? "revived",
              killed: false, ...(entry?.at ? { at: entry.at } : {}),
            });
          }
        },
      },
      insertArray("audit", (e) => pg.insertAudit(e), { key: contentKey }),
    ],
    captureState: (svc) => ({
      apps: clone(svc.apps), audit: clone(svc.audit),
      platformKilled: clone(svc.platformKilled),
    }),
    restoreState: (svc, state) => {
      svc.apps = state.apps;
      svc.audit = state.audit;
      svc.platformKilled = state.platformKilled;
    },
  });
}

export function attachMiniAppsInstallsWriteThrough(installs, pg) {
  const consentOf = (record, before) => {
    const history = record.consentHistory ?? [];
    const beforeLength = before?.consentHistory?.length ?? 0;
    return history.length > beforeLength ? history[history.length - 1] : null;
  };
  return attachWriteThrough(installs, {
    module: "miniapps-installs",
    mutating: [
      "installForUser", "installForTenant", "uninstallForUser",
      "uninstallForTenant", "upgradeInstall",
    ],
    collections: [
      {
        name: "installs", kind: "map",
        added: (r) => pg.saveInstall(r, { consent: consentOf(r, null) }),
        changed: (r, before) =>
          pg.saveInstall(r, { consent: consentOf(r, before) }),
      },
    ],
    captureState: (svc) => ({ installs: clone(svc.installs) }),
    restoreState: (svc, state) => { svc.installs = state.installs; },
  });
}

// ---------------------------------------------------------------- community
export function attachCommunityWriteThrough(service, pg) {
  const store = (name) => under(["deps", "store", name]);
  const save = (name, fn, extra = {}) => upsert(name, fn, { ...store(name), ...extra });
  return attachWriteThrough(service, {
    module: "community",
    mutating: [
      "createGroup", "updateGroup", "archiveGroup", "joinGroup",
      "leaveGroup", "decideJoinRequest", "createInvite",
      "revokeInvite", "setMemberRole", "transferOwnership",
      "removeMember", "banMember", "unbanMember", "createPost",
      "editPost", "removePost", "setPostPinned", "createComment",
      "editComment", "removeComment", "react", "askQuestion",
      "answerQuestion", "acceptAnswer", "vote", "reportContent",
      "moderate", "appealAction", "decideAppeal", "blockUser",
      "unblockUser",
    ],
    collections: [
      save("groups", (r) => pg.saveGroup(r)),
      {
        name: "memberships", kind: "map", ...store("memberships"),
        persistDiff: async (diff, ctx) => {
          // Ownership transfer must demote before promoting (the
          // one-owner index is immediate); the adapter does it in
          // one transaction. Detect the owner<->admin pair.
          const handled = new Set();
          if (ctx.method === "transferOwnership") {
            const demoted = diff.changed.find(
              ({ record, before }) =>
                before.role === "owner" && record.role === "admin");
            const promoted = diff.changed.find(
              ({ record, before }) =>
                before.role !== "owner" && record.role === "owner" &&
                record.groupId === demoted?.record.groupId);
            if (demoted && promoted) {
              const ok = await pg.transferOwnership(
                demoted.record.groupId, demoted.record.userId,
                promoted.record.userId, ctx.service.deps.now());
              if (!ok) {
                throw new Error(
                  "community ownership transfer matched no PostgreSQL rows");
              }
              handled.add(demoted.key);
              handled.add(promoted.key);
            }
          }
          for (const { key, record } of [...diff.added, ...diff.changed]) {
            if (!handled.has(key)) await pg.saveMembership(record);
          }
          for (const { record } of diff.deleted) {
            await pg.deleteMembership(record.groupId, record.userId);
          }
        },
      },
      {
        name: "invites", kind: "map", ...store("invites"),
        added: (r) => pg.saveInvite(r),
        changed: async (r, before, ctx) => {
          if (r.usedCount === before.usedCount + 1 &&
              r.revokedAt === before.revokedAt) {
            const consumed = await pg.consumeInvite(r.id, ctx.service.deps.now());
            if (!consumed) {
              throw new Error(
                "community invite consume matched no PostgreSQL row");
            }
          } else {
            await pg.saveInvite(r);
          }
        },
      },
      save("posts", (r) => pg.savePost(r)),
      save("comments", (r) => pg.saveComment(r)),
      {
        name: "reactions", kind: "map", ...store("reactions"),
        added: (r) => pg.setReaction(r),
        changed: (r) => pg.setReaction(r),
        deleted: (r) => pg.deleteReaction(r.targetType, r.targetId, r.userId),
      },
      save("questions", (r) => pg.saveQuestion(r)),
      save("answers", (r) => pg.saveAnswer(r)),
      {
        name: "votes", kind: "map", ...store("votes"),
        added: (r) => pg.setVote(r),
        changed: (r) => pg.setVote(r),
        deleted: (r) => pg.deleteVote(r.targetType, r.targetId, r.userId),
      },
      {
        name: "reports", kind: "map", ...store("reports"),
        added: (r) => pg.insertReport(r),
        changed: (r) => pg.saveReport(r),
      },
      save("moderationActions", (r) => pg.saveModerationAction(r)),
      {
        name: "contentSnapshots", kind: "map", ...store("contentSnapshots"),
        persistDiff: async (diff) => {
          for (const { key, record } of [...diff.added, ...diff.changed]) {
            await pg.saveContentSnapshot(key, record);
          }
          for (const { key } of diff.deleted) {
            await pg.deleteContentSnapshot(key);
          }
        },
      },
      save("appeals", (r) => pg.saveAppeal(r)),
      insertArray("warnings", (r) => pg.insertWarning(r), store("warnings")),
      {
        name: "blocks", kind: "array",
        get: (s) => [...s.deps.store.blocks].map((key) => {
          const at = key.indexOf(":");
          return { blockerId: key.slice(0, at), blockedId: key.slice(at + 1) };
        }),
        key: (r) => `${r.blockerId}:${r.blockedId}`,
        added: (r) => pg.setBlock(r.blockerId, r.blockedId, true),
        deleted: (r) => pg.setBlock(r.blockerId, r.blockedId, false),
      },
      {
        name: "suspensions", kind: "map", ...store("suspensions"),
        persistDiff: async (diff, ctx) => {
          for (const { key, record } of [...diff.added, ...diff.changed]) {
            await pg.setSuspension(key, record, ctx.service.deps.now());
          }
          for (const { key } of diff.deleted) {
            await pg.clearSuspension(key);
          }
        },
      },
      insertArray("audit", (e) => pg.appendAudit(e), store("audit")),
      ksRecord(pg),
    ],
    captureState: (svc) => clone(svc.deps.store),
    restoreState: (svc, state) => {
      Object.assign(svc.deps.store, state);
    },
  });
}

// ---------------------------------------------------------------- ai ledger
/**
 * The cost ledger's methods take exact arguments the diff cannot
 * reconstruct (settle's actualMicro vs the capped charge), so this
 * wraps the ledger directly with the same contract: serialized,
 * memory first, persist before resolving, rollback + 503 on a
 * persistence failure. AiService.complete awaits these methods.
 */
export function attachAiLedgerWriteThrough(ledger, pg) {
  let queue = Promise.resolve();
  const snapshot = () => ({
    budgets: clone(ledger.budgets), spent: clone(ledger.spent),
    reserved: clone(ledger.reserved), seq: ledger.seq,
  });
  const restore = (state) => {
    ledger.budgets = state.budgets;
    ledger.spent = state.spent;
    ledger.reserved = state.reserved;
    ledger.seq = state.seq;
  };
  function run(method, invoke, persist) {
    const task = queue.then(async () => {
      const before = snapshot();
      let result, domainError;
      try {
        result = invoke();
      } catch (err) {
        domainError = err;
      }
      if (!domainError) {
        try {
          await persist(result, before);
        } catch (err) {
          restore(before);
          throw new PersistenceWriteError("ai", method, err);
        }
      }
      if (domainError) throw domainError;
      return result;
    });
    queue = task.catch(() => {});
    return task;
  }
  const proxy = new Proxy(ledger, {
    get(target, prop) {
      if (prop === "__writeThrough") {
        return {
          module: "ai", raw: ledger,
          mutating: ["setBudget", "reserve", "settle", "release"],
          flush: () => queue,
        };
      }
      if (prop === "setBudget") {
        return (userId, micro) => run("setBudget",
          () => ledger.setBudget(userId, micro),
          () => pg.setBudget(userId, micro));
      }
      if (prop === "reserve") {
        return (userId, micro) => run("reserve",
          () => ledger.reserve(userId, micro),
          (id) => pg.reserve({
            id, userId, estimatedMicro: micro,
            defaultBudgetMicro: ledger.defaultBudgetMicro,
          }));
      }
      if (prop === "settle") {
        return (id, actualMicro) => run("settle",
          () => ledger.settle(id, actualMicro),
          () => pg.settle(id, actualMicro));
      }
      if (prop === "release") {
        return (id) => run("release",
          () => ledger.release(id),
          (_result, before) =>
            before.reserved.has(id) ? pg.release(id) : undefined);
      }
      const value = Reflect.get(target, prop, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
    set(target, prop, value) {
      return Reflect.set(target, prop, value, target);
    },
  });
  return proxy;
}

export const REMAINING_WRITE_THROUGH_MODULES = Object.freeze([
  "admission", "ads", "ai", "analytics", "attendance", "automation",
  "booking", "community", "developer", "domains", "jobs", "miniapps",
  "portfolio", "rbac", "reputation", "search", "site-builder", "sso",
]);
