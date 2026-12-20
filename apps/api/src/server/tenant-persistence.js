/**
 * Wave 19 Dev3 — merged multi-tenant hydrate for the 11
 * tenant-scoped modules (see tenant-write-through.js for the
 * design). postgres-wiring calls hydrateTenantModules() once at
 * boot with the enumerated tenant ids; each module's adapter
 * hydrates every tenant into ONE store/service, which is then
 * wrapped write-through and injected as that module's service.
 *
 * Caller-injected services (and wallet/billing stores, learning
 * repo — the shapes wiring.js treats as caller-durable) win whole:
 * the module is reported callerInjected and not hydrated over.
 * Caller config options (providers, gateways, directory, clock,
 * killSwitch, store, …) are honored in construction; a caller
 * killSwitch keeps its flags (toggles still write through).
 *
 * Wave 24/25: `dbForModule(module)` optionally supplies a
 * per-module adapter (postgres-wiring passes the tenant module
 * adapter for the app-path modules — every non-money tenant
 * module since Wave 25 — when runtime roles are on, so their
 * per-tenant hydrate reads and write-through mutations run under
 * main_app + app.tenant_id while platform ops (kill switches,
 * tenant_id-NULL platform audit rows, pre-context reads) stay on
 * main_service). Modules without an override get `db` exactly as
 * before. Audit is the one split the adapter cannot express:
 * purgePrefix/setLegalHold arrive through withTenant like tenant
 * ops but need UPDATE/DELETE revoked from main_app, so when the
 * audit adapter is the tenant module adapter (tenantPath set)
 * those two methods dispatch whole to a second store on `db`
 * (the service path) via routeServiceMethods — the purge
 * transaction stays atomic on main_service. Roles off, `dbFor`
 * returns `db` with no tenantPath and audit keeps the single
 * store it always had.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { PostgresWalletStore } from "../modules/wallet/postgres-store.ts";
import { WalletService } from "../modules/wallet/service.ts";
import { InMemoryWalletStore } from "../modules/wallet/store.ts";
import { PostgresBillingStore } from "../modules/billing/postgres-store.ts";
import { BillingService } from "../modules/billing/service.ts";
import { InMemoryBillingStore } from "../modules/billing/store.ts";
import { PostgresLearningStore } from "../modules/learning/postgres-store.ts";
import { LearningService } from "../modules/learning/service.ts";
import { createInMemoryRepository } from "../modules/learning/repository.ts";
import { PostgresChatStore } from "../modules/chat/postgres-store.js";
import { ChatService } from "../modules/chat/service.js";
import { MemoryStore as ChatStore } from "../modules/chat/store.js";
import { PostgresSupportStore } from "../modules/support/postgres-store.js";
import { SupportService } from "../modules/support/service.js";
import { SupportStore } from "../modules/support/store.js";
import { PostgresNotificationsStore } from "../modules/notifications/postgres-store.js";
import { NotificationService } from "../modules/notifications/service.js";
import { MemoryStore as NotificationStore } from "../modules/notifications/store.js";
import { PostgresInstitutionStore } from "../modules/institution/postgres-store.js";
import { InstitutionService } from "../modules/institution/service.js";
import { KillSwitch as InstitutionKillSwitch } from "../modules/institution/kill-switch.js";
import { PostgresExamStore } from "../modules/exam/postgres-store.js";
import { ExamService } from "../modules/exam/service.js";
import { ExamStore } from "../modules/exam/store.js";
import { PostgresFilesStore } from "../modules/files/postgres-store.js";
import { FilesService } from "../modules/files/service.js";
import { Store as FilesStore } from "../modules/files/store.js";
import { Quota as FilesQuota } from "../modules/files/quota.js";
import { PostgresAuditStore } from "../modules/audit/postgres-store.js";
import { AuditService } from "../modules/audit/service.js";
import { AuditStore } from "../modules/audit/store.js";
import { PostgresLanguageStore } from "../modules/language/postgres-store.js";
import { LanguageService } from "../modules/language/service.js";
import { MemoryStore as LanguageStore } from "../modules/language/store.js";
import {
  attachWalletWriteThrough, attachBillingWriteThrough,
  attachLearningWriteThrough, attachChatWriteThrough,
  attachSupportWriteThrough, attachNotificationsWriteThrough,
  attachInstitutionWriteThrough, attachExamWriteThrough,
  attachFilesWriteThrough, attachAuditWriteThrough,
  attachLanguageWriteThrough,
} from "./tenant-write-through.js";
import { routeServiceMethods } from "./postgres-boot.js";

function omit(obj, keys) {
  const out = { ...(obj ?? {}) };
  for (const k of keys) delete out[k];
  return out;
}

/**
 * Enumerate tenants for boot hydrate. Runs on the service
 * (BYPASSRLS) connection, like every snapshot hydrate: tenant_tenants
 * is FORCE RLS, so on the app role this would silently return no
 * tenants and hydrate nothing — the operator contract in
 * postgres-wiring.js is that DATABASE_URL is the service role.
 */
export async function listTenantIds(db) {
  const { rows } = await db.query(
    "SELECT id FROM tenant_tenants ORDER BY created_at, id");
  return rows.map((r) => r.id);
}

/**
 * Hydrate + wrap the 11 modules. `hydrate(module, depsKey, injected,
 * build)` is postgres-wiring's helper (caller-injected reporting +
 * failure attribution); `deps` is the caller's *Deps map; `now` is
 * createWiredApp's clock (() => Date) or null.
 */
export async function hydrateTenantModules(
  db, tenantIds, deps, hydrate, now, { dbForModule = null } = {}) {
  const dbFor = (module) => dbForModule?.(module) ?? db;
  const dateNow = now ?? undefined;
  const msNow = now ? () => now().getTime() : undefined;
  const isoNow = now ? () => now().toISOString() : undefined;
  const withNow = (opts, fn) => ({ ...(fn ? { now: fn } : {}), ...opts });
  const eachTenant = async (fn) => {
    for (const tenantId of tenantIds) await fn(tenantId);
  };

  await hydrate("wallet", "walletDeps",
    deps.walletDeps?.service ?? deps.walletDeps?.store, async () => {
      const pg = new PostgresWalletStore(dbFor("wallet"));
      const store = new InMemoryWalletStore();
      await eachTenant((t) => pg.hydrate(t, store));
      const config = omit(deps.walletDeps, ["service", "store", "actorContext"]);
      const service = new WalletService(
        { provider: null, ...(dateNow ? { now: dateNow } : {}), ...config },
        store);
      return { service: attachWalletWriteThrough(service, pg) };
    });

  await hydrate("billing", "billingDeps",
    deps.billingDeps?.service ?? deps.billingDeps?.store, async () => {
      const pg = new PostgresBillingStore(dbFor("billing"));
      const store = new InMemoryBillingStore();
      await eachTenant((t) => pg.hydrate(t, store));
      // Webhook events are gateway-scoped, not per-tenant.
      store.webhookEvents = await pg.listWebhookEvents();
      const config = omit(deps.billingDeps, ["service", "store"]);
      const service = new BillingService(
        { gateways: {}, ...(dateNow ? { now: dateNow } : {}), ...config },
        store);
      return { service: attachBillingWriteThrough(service, pg) };
    });

  await hydrate("learning", "learningDeps",
    deps.learningDeps?.service ?? deps.learningDeps?.repo, async () => {
      const pg = new PostgresLearningStore(dbFor("learning"));
      const repo = createInMemoryRepository();
      // pg.hydrate replaces repo.events/nextEventSeq per tenant;
      // merge them across tenants instead of keeping only the last.
      const events = [];
      await eachTenant(async (t) => {
        await pg.hydrate(t, repo);
        events.push(...repo.events);
      });
      repo.events = events.sort((a, b) => a.seq - b.seq);
      repo.nextEventSeq =
        repo.events.reduce((m, e) => Math.max(m, e.seq), 0) + 1;
      const service = new LearningService(repo, {
        ...(dateNow ? { now: dateNow } : {}),
        ...(deps.learningDeps?.options ?? {}),
      });
      return { service: attachLearningWriteThrough(service, pg) };
    });

  await hydrate("chat", "chatDeps", deps.chatDeps?.service, async () => {
    const pg = new PostgresChatStore(dbFor("chat"));
    const config = omit(deps.chatDeps, ["service"]);
    const store = config.store ?? new ChatStore();
    await eachTenant((t) => pg.hydrate(t, store));
    const service = new ChatService({
      ...(dateNow ? { clock: dateNow } : {}),
      ...config,
      store,
      killSwitch: config.killSwitch ?? await pg.loadKillSwitch(),
    });
    return { service: attachChatWriteThrough(service, pg) };
  });

  await hydrate("support", "supportDeps", deps.supportDeps?.service, async () => {
    const pg = new PostgresSupportStore(dbFor("support"));
    const config = omit(deps.supportDeps, ["service"]);
    const store = config.store ?? new SupportStore();
    await eachTenant((t) => pg.hydrate(t, store));
    // Platform (tenantless) audit entries hydrate alongside.
    const globalAudit = await pg.listAudit(null, 100000);
    const service = new SupportService({
      ...(msNow ? { now: msNow } : {}),
      ...config,
      store,
      killSwitch: config.killSwitch ?? await pg.hydrateKillSwitch(),
    });
    service.globalAudit.push(...globalAudit);
    return { service: attachSupportWriteThrough(service, pg) };
  });

  await hydrate("notifications", "notificationsDeps",
    deps.notificationsDeps?.service, async () => {
      const pg = new PostgresNotificationsStore(dbFor("notifications"));
      const config = omit(deps.notificationsDeps, ["service"]);
      const store = config.store ?? new NotificationStore();
      await eachTenant((t) => pg.hydrate(t, store));
      const service = new NotificationService({
        ...(dateNow ? { clock: dateNow } : {}),
        ...config,
        store,
      });
      service.killSwitch = config.killSwitch ?? await pg.loadKillSwitch();
      return { service: attachNotificationsWriteThrough(service, pg) };
    });

  await hydrate("institution", "institutionDeps",
    deps.institutionDeps?.service, async () => {
      const pg = new PostgresInstitutionStore(dbFor("institution"));
      const config = omit(deps.institutionDeps, ["service"]);
      const service = new InstitutionService({
        ...(isoNow ? { now: isoNow } : {}),
        // Random ids: the default per-process sequence would collide
        // with hydrated rows (global PKs) after a restart.
        idGen: (prefix) => `${prefix}_${randomUUID()}`,
        ...config,
        killSwitch: config.killSwitch ?? new InstitutionKillSwitch({
          flags: await pg.loadKillSwitch(),
          now: config.now ?? isoNow,
        }),
      });
      await eachTenant(async (tenantId) => {
        const snapshot = await pg.loadSnapshot(tenantId);
        if (snapshot.institution) {
          service.institutions.set(tenantId, snapshot.institution);
        }
        for (const c of snapshot.classes) service.classes.set(c.id, c);
        for (const s of snapshot.sections) service.sections.set(s.id, s);
        for (const s of snapshot.subjects) service.subjects.set(s.id, s);
        for (const l of snapshot.classSubjects) {
          service.classSubjects.set(l.id, l);
        }
        for (const t of snapshot.terms) service.terms.set(t.id, t);
        service.audit.push(...snapshot.audit);
      });
      return { service: attachInstitutionWriteThrough(service, pg) };
    });

  await hydrate("exam", "examDeps", deps.examDeps?.service, async () => {
    const pg = new PostgresExamStore(dbFor("exam"));
    const config = omit(deps.examDeps, ["service"]);
    const store = config.store ?? new ExamStore({
      idgen: (prefix) => `${prefix}_${randomUUID()}`,
    });
    await eachTenant((t) => pg.hydrate(t, store));
    const service = new ExamService({
      ...(isoNow ? { now: isoNow } : {}),
      ...config,
      store,
      killSwitch: config.killSwitch ?? await pg.hydrateKillSwitch(),
    });
    return { service: attachExamWriteThrough(service, pg) };
  });

  await hydrate("files", "filesDeps", deps.filesDeps?.service, async () => {
    const pg = new PostgresFilesStore(dbFor("files"));
    const config = omit(deps.filesDeps, [
      "service", "confirmUploadReceived", "verifyScannerSignature",
      "deliverBytes", "deleteBytes",
    ]);
    const store = config.store ?? new FilesStore();
    const quota = config.quota ?? new FilesQuota();
    await eachTenant(async (t) => {
      await pg.hydrate(t, store);
      await pg.hydrateQuota(t, quota);
    });
    const service = new FilesService({
      // Same ephemeral-secret default as infra-wiring when the host
      // supplied none; signed links then die with the process, as
      // documented there, while revocations/redemptions persist.
      signingSecret: config.signingSecret ??
        randomBytes(32).toString("base64url"),
      scannerConfigured: Boolean(deps.filesDeps?.verifyScannerSignature),
      ...(msNow ? { now: msNow } : {}),
      ...omit(config, ["store", "quota", "killSwitch"]),
      store,
      quota,
      killSwitch: config.killSwitch ?? await pg.loadKillSwitch(),
    });
    await eachTenant((t) => pg.hydrateSignedLinks(t, service.links));
    return { service: attachFilesWriteThrough(service, pg) };
  });

  await hydrate("audit", "auditDeps", deps.auditDeps?.service, async () => {
    const auditDb = dbFor("audit");
    const pg = auditDb.tenantPath
      ? routeServiceMethods(
          new PostgresAuditStore(auditDb),
          new PostgresAuditStore(db),
          ["purgePrefix", "setLegalHold"])
      : new PostgresAuditStore(auditDb);
    // tenantId/onError in auditDeps are the login-chain binding,
    // not AuditService options.
    const config = omit(deps.auditDeps, ["service", "tenantId", "onError"]);
    const store = config.store ?? new AuditStore();
    await eachTenant((t) => pg.hydrate(t, store));
    const service = new AuditService({
      ...(msNow ? { now: msNow } : {}),
      ...config,
      store,
      killSwitch: config.killSwitch ?? await pg.hydrateKillSwitch(),
    });
    return { service: attachAuditWriteThrough(service, pg) };
  });

  await hydrate("language", "languageDeps",
    deps.languageDeps?.service, async () => {
      const pg = new PostgresLanguageStore(dbFor("language"));
      const config = omit(deps.languageDeps, ["service"]);
      const store = config.store ?? new LanguageStore();
      const service = new LanguageService({
        ...(dateNow ? { clock: dateNow } : {}),
        ...config,
        store,
        killSwitch: config.killSwitch ?? await pg.loadKillSwitch(),
      });
      await eachTenant((t) => pg.hydrate(t, service));
      return { service: attachLanguageWriteThrough(service, pg) };
    });
}
