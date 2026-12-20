/**
 * Wave 17 Dev1 — PostgreSQL persistence wiring for the server.
 *
 * When DATABASE_URL is set (server.js passes { env: process.env }),
 * createWiredApp({ database }) builds ONE packages/db adapter and:
 *
 *  - identity + tenant get their PostgreSQL repositories. Those two
 *    modules are async over a repository port, so every mutation is
 *    a real SQL write — genuinely durable (POSTGRES_DURABLE_MODULES).
 *  - 26 modules whose PG adapter can hydrate a whole-store snapshot
 *    at boot (POSTGRES_SNAPSHOT_MODULES) are hydrated from the DB
 *    and injected as the wired service/store/registry. Wave 18
 *    Dev3 made the money/content batch (POSTGRES_WRITE_THROUGH_
 *    MODULES: payments/fees/shop/freelance/earning/books/courses/
 *    creator) genuinely write-through: mutating methods resolve
 *    only after the diff is persisted (snapshot-write-through.js).
 *    Wave 19 Dev2 extended write-through to the remaining 18
 *    snapshot modules (remaining-snapshot-write-through.js), so
 *    all 26 snapshot modules persist runtime mutations before
 *    success.
 *  - 11 modules whose PG adapter hydrates one tenant at a time
 *    (POSTGRES_TENANT_MODULES: audit/billing/chat/exam/files/
 *    institution/language/learning/notifications/support/wallet).
 *    Wave 19 Dev3 merged-hydrates every tenant (enumerated from
 *    tenant_tenants on this service connection) into the single
 *    wired service instance and wraps it write-through, so their
 *    runtime mutations persist before success too
 *    (tenant-persistence.js + tenant-write-through.js). No wired
 *    module stays purely in-memory in database mode
 *    (POSTGRES_IN_MEMORY_MODULES is empty). Readiness still stays
 *    partial: caller-declared persistent:true is the only green
 *    path, and live-PostgreSQL proof is an operator/deployment
 *    gate, not something boot can claim.
 *
 * Honest readiness follows from that split: /health/ready gains a
 * live `database` check (SELECT 1 round-trip per readiness call,
 * never a cached boot result) and the `persistence` check reports
 * mode "postgres-partial" with the exact durable / snapshot /
 * in-memory module lists and ok:false. DATABASE_URL alone must
 * never flip readiness green while writes can still be lost on
 * restart; only the existing caller-declared `persistent: true`
 * (every module injected durable) does that.
 *
 * Fail fast, never fall back: a configured-but-unreachable DB, a
 * missing `pg` driver, an invalid DATABASE_URL, or a hydrate query
 * failing (migrations not applied) aborts boot with the module
 * named. Silently serving in-memory state after the operator asked
 * for Postgres would lose data while looking configured.
 *
 * Wave 22: rate limiting auto-wires to the shared PostgreSQL store
 * (rateLimitStore() below) when database mode is on, rate limiting
 * is enabled and the caller injected no store of their own. The
 * platform migration (scope "platform", applied last) must have
 * created rate_limit_buckets with grants for the connecting login;
 * missing table/privileges abort boot instead of silently
 * multiplying limits per process.
 *
 * Caller-injected deps win per module: if the caller already
 * supplied e.g. coursesDeps.service, that module is not hydrated
 * over and is reported under callerInjected, not snapshotHydrated.
 *
 * The adapter is owned by this wiring: app.close() closes it (pool
 * end), including when an adapter/pool was injected for tests.
 */
import { randomUUID } from "node:crypto";
import { PostgresIdentityRepository } from "../modules/identity/postgres-repository.ts";
import { PostgresTenantRepository } from "../modules/tenant/postgres-repository.ts";
import { PostgresRbacStore } from "../modules/rbac/postgres-store.js";
import { PostgresCoursesStore } from "../modules/courses/postgres-store.js";
import { PostgresBooksStore } from "../modules/books/postgres-store.js";
import { PostgresPaymentsStore } from "../modules/payments/postgres-store.js";
import { PaymentsService } from "../modules/payments/service.js";
import { PostgresCommunityStore } from "../modules/community/postgres-store.ts";
import { CommunityService } from "../modules/community/service.ts";
import { PostgresSiteBuilderStore } from "../modules/site-builder/postgres-store.js";
import { PostgresMiniAppsStore } from "../modules/miniapps/postgres-store.js";
import { PostgresDeveloperStore } from "../modules/developer/postgres-store.js";
import { PostgresSearchStore } from "../modules/search/postgres-store.js";
import { PostgresReputationStore } from "../modules/reputation/postgres-store.js";
import { PostgresAttendanceStore } from "../modules/attendance/postgres-store.js";
import { PostgresFeesStore } from "../modules/fees/postgres-store.js";
import { PostgresAdmissionStore } from "../modules/admission/postgres-store.js";
import { PostgresShopStore } from "../modules/shop/postgres-store.js";
import { ShopService } from "../modules/shop/service.js";
import { PostgresFreelanceStore } from "../modules/freelance/postgres-store.js";
import { FreelanceService } from "../modules/freelance/service.js";
import { PostgresCreatorStore } from "../modules/creator/postgres-store.js";
import { PostgresPortfolioStore } from "../modules/portfolio/postgres-store.js";
import { PostgresJobsStore } from "../modules/jobs/postgres-store.js";
import { PostgresBookingStore } from "../modules/booking/postgres-store.js";
import { PostgresAiStore } from "../modules/ai/postgres-store.js";
import { PostgresEarningStore } from "../modules/earning/postgres-store.ts";
import { PostgresDomainsStore } from "../modules/domains/postgres-store.js";
import { PostgresSsoStore } from "../modules/sso/postgres-store.js";
import { PostgresAdsStore } from "../modules/ads/postgres-store.js";
import { PostgresAutomationStore } from "../modules/automation/postgres-store.js";
import { PostgresAnalyticsStore } from "../modules/analytics/postgres-store.js";
import {
  attachPaymentsWriteThrough, attachFeesWriteThrough,
  attachShopWriteThrough, attachFreelanceWriteThrough,
  attachEarningWriteThrough, attachCreatorWriteThrough,
  attachBooksWriteThrough, attachCoursesWriteThrough,
  MONEY_CONTENT_WRITE_THROUGH_MODULES,
} from "./money-content-write-through.js";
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
} from "./remaining-snapshot-write-through.js";
import { RbacService } from "../modules/rbac/service.js";
import {
  hydrateTenantModules, listTenantIds,
} from "./tenant-persistence.js";
import { createPostgresRateLimitStore } from "./rate-limit.js";
import { TENANT_WRITE_THROUGH_MODULES } from "./tenant-write-through.js";

/** Async repository port: every mutation is SQL. Durable today. */
export const POSTGRES_DURABLE_MODULES = Object.freeze(["identity", "tenant"]);

/**
 * Whole-store snapshot hydrate at boot; every runtime mutation is
 * write-through (Wave 18 + Wave 19 Dev2, see header). Sorted; 26.
 */
export const POSTGRES_SNAPSHOT_MODULES = Object.freeze([
  "admission", "ads", "ai", "analytics", "attendance", "automation",
  "booking", "books", "community", "courses", "creator", "developer",
  "domains", "earning", "fees", "freelance", "jobs", "miniapps",
  "payments", "portfolio", "rbac", "reputation", "search", "shop",
  "site-builder", "sso",
]);

/**
 * PG adapter hydrates per tenant; Wave 19 Dev3 merged-hydrates all
 * tenants into the single wired service and writes through.
 * Sorted; 11 modules.
 */
export const POSTGRES_TENANT_MODULES = TENANT_WRITE_THROUGH_MODULES;

/** Snapshot-hydrated (or tenant-merged) AND every runtime mutation
 * persisted before the caller sees success: Wave 18 money/content
 * batch + Wave 19 Dev2 remaining snapshot batch (all 26 snapshot
 * modules) + Wave 19 tenant batch. Sorted; 37 modules. */
export const POSTGRES_WRITE_THROUGH_MODULES = Object.freeze([
  ...MONEY_CONTENT_WRITE_THROUGH_MODULES,
  ...REMAINING_WRITE_THROUGH_MODULES,
  ...TENANT_WRITE_THROUGH_MODULES,
].sort());

/** Modules with no PostgreSQL backing in database mode: none. */
export const POSTGRES_IN_MEMORY_MODULES = Object.freeze([]);

/** Hydrate a snapshot service and wrap it write-through with the
 * same adapter instance (Wave 19 Dev2 remaining batch). */
async function hydrateWrapped(StoreClass, db, attach, ...args) {
  const pg = new StoreClass(db);
  return attach(await pg.hydrate(...args), pg);
}

function omit(obj, keys) {
  const out = { ...(obj ?? {}) };
  for (const k of keys) delete out[k];
  return out;
}

/**
 * Build the Postgres deps for createWiredApp, or null when no
 * database is configured (no DATABASE_URL and nothing injected) —
 * the in-memory default path is then byte-for-byte the old one.
 *
 * @param {object} [options]
 * @param {object} [options.env] env carrying DATABASE_URL /
 *   DATABASE_SSL_MODE (server.js passes process.env).
 * @param {object} [options.pool] pg-compatible pool (tests inject a
 *   recording fake; production lets packages/db lazily import `pg`).
 * @param {object} [options.adapter] prebuilt packages/db adapter.
 * @param {object} [options.deps] the caller's *Deps map, so options
 *   (paymentVerifier, credentialSecret, …) survive hydration and
 *   caller-injected services are respected.
 * @param {Function} [options.now] createWiredApp's clock (() => Date).
 * @param {string} [options.rootDomain] tenant root domain (domains).
 */
export async function createPostgresWiring({
  env = process.env, pool = null, adapter = null,
  deps = {}, now = null, rootDomain = null,
} = {}) {
  if (!adapter && !pool && !env?.DATABASE_URL) return null;

  // Dynamic import: packages/db lives outside apps/api, and the
  // in-memory path must not depend on it being present.
  const { createPostgresAdapter } = await import(
    "../../../../packages/db/src/index.js");
  const db = adapter ?? createPostgresAdapter(pool ? { pool } : { env });

  const isoNow = now ? () => now().toISOString() : undefined;
  const msNow = now ? () => now().getTime() : undefined;
  const dateNow = now ? () => now() : undefined;
  const withNow = (opts, fn) => ({ ...(fn ? { now: fn } : {}), ...opts });

  const out = {};
  const snapshotHydrated = [];
  const callerInjected = [];

  // Hydrate one module unless the caller injected its service/store.
  // Sequential on purpose: deterministic failure attribution (the
  // error names the module whose migrations are missing) and no
  // thundering herd on a small pool at boot.
  async function hydrate(module, depsKey, injected, build) {
    if (injected) {
      callerInjected.push(module);
      return;
    }
    try {
      out[depsKey] = { ...(deps[depsKey] ?? {}), ...(await build()) };
    } catch (err) {
      throw new Error(
        `postgres wiring: hydrating "${module}" failed ` +
        `(${err?.code ?? "no code"}: ${err?.message ?? err}). ` +
        `Are the ${module} migrations applied? Refusing to boot ` +
        `with a silently empty in-memory ${module}.`,
        { cause: err });
    }
    snapshotHydrated.push(module);
  }

  try {
    // Boot gate: a real SELECT 1 round-trip. healthCheck never
    // throws and never invents ok; anything but ok aborts boot.
    const health = await db.healthCheck();
    if (!health.ok) {
      throw new Error(
        `postgres wiring: DATABASE_URL is set but the database is ` +
        `not reachable (${health.code}: ${health.error}). Refusing ` +
        `to fall back to in-memory persistence.`);
    }

    // Durable async repositories (caller repo still wins).
    if (deps.identityDeps?.repo) callerInjected.push("identity");
    else out.identityDeps = { repo: new PostgresIdentityRepository(db) };
    if (deps.tenantDeps?.repo) callerInjected.push("tenant");
    else {
      const repo = new PostgresTenantRepository(db);
      out.tenantDeps = {
        repo,
        // Kill switch (Wave 22): replay persisted flags at boot and
        // append every flip to tenant_kill_switch_history.
        killSwitch: await repo.hydrateKillSwitch(),
        onKillSwitchChange: (record) => repo.setKillSwitchFlag(record),
      };
    }

    await hydrate("rbac", "rbacDeps",
      deps.rbacDeps?.service ?? deps.rbacDeps?.store, async () => {
        const pg = new PostgresRbacStore(db);
        const store = await pg.hydrate();
        const service = attachRbacWriteThrough(new RbacService({
          store,
          ...(msNow ? { now: msNow } : {}),
          ...omit(deps.rbacDeps, ["service", "store"]),
        }), pg);
        return { service, store };
      });
    await hydrate("courses", "coursesDeps", deps.coursesDeps?.service, async () => {
      const pg = new PostgresCoursesStore(db);
      const service = await pg.hydrate({
        serviceOptions: withNow(omit(deps.coursesDeps, ["service"]), isoNow),
      });
      return { service: attachCoursesWriteThrough(service, pg) };
    });
    await hydrate("books", "booksDeps", deps.booksDeps?.service, async () => {
      const pg = new PostgresBooksStore(db);
      const service = await pg.hydrate({
        serviceOptions: withNow(omit(deps.booksDeps, ["service"]), msNow),
      });
      return { service: attachBooksWriteThrough(service, pg) };
    });
    await hydrate("payments", "paymentsDeps", deps.paymentsDeps?.service, async () => {
      const pg = new PostgresPaymentsStore(db);
      const { service } = await pg.hydrate(new PaymentsService(
        withNow(omit(deps.paymentsDeps, ["service", "providers"]), isoNow)));
      for (const provider of deps.paymentsDeps?.providers ?? []) {
        const view = service.registerProvider(provider);
        await pg.upsertProvider(view);
      }
      return {
        service: attachPaymentsWriteThrough(service, pg),
        providers: [],
      };
    });
    await hydrate("community", "communityDeps", deps.communityDeps?.service, async () => {
      const pg = new PostgresCommunityStore(db);
      const store = await pg.hydrate();
      return {
        service: attachCommunityWriteThrough(new CommunityService({
          ...withNow(omit(deps.communityDeps, ["service"]), msNow), store,
          killSwitch: deps.communityDeps?.killSwitch ??
            await pg.hydrateKillSwitch(),
        }), pg),
      };
    });
    await hydrate("site-builder", "siteBuilderDeps",
      deps.siteBuilderDeps?.service ?? deps.siteBuilderDeps?.store, async () => {
        const pg = new PostgresSiteBuilderStore(db);
        const store = await pg.hydrate({
          storeOptions: {
            ...(isoNow ? { now: isoNow } : {}),
            ...(deps.siteBuilderDeps?.killSwitch
              ? { killSwitch: deps.siteBuilderDeps.killSwitch } : {}),
            ...(deps.siteBuilderDeps?.limits
              ? { limits: deps.siteBuilderDeps.limits } : {}),
          },
        });
        return { store: attachSiteBuilderWriteThrough(store, pg) };
      });
    await hydrate("miniapps", "miniappsDeps",
      deps.miniappsDeps?.registry ?? deps.miniappsDeps?.service ??
        deps.miniappsDeps?.installs, async () => {
        const pg = new PostgresMiniAppsStore(db);
        const { registry, installs } = await pg.hydrate({
          registryOptions: {
            ...(isoNow ? { now: isoNow } : {}),
            ...(deps.miniappsDeps?.platformVersion
              ? { platformVersion: deps.miniappsDeps.platformVersion } : {}),
          },
          installOptions: isoNow ? { now: isoNow } : {},
        });
        return {
          registry: attachMiniAppsRegistryWriteThrough(registry, pg),
          installs: attachMiniAppsInstallsWriteThrough(installs, pg),
        };
      });
    await hydrate("developer", "developerDeps",
      deps.developerDeps?.registry ?? deps.developerDeps?.service, async () => {
        const pg = new PostgresDeveloperStore(db);
        const registry = await pg.hydrate({
          registryOptions: isoNow ? { now: isoNow } : {},
        });
        return { registry: attachDeveloperWriteThrough(registry, pg) };
      });
    await hydrate("search", "searchDeps", deps.searchDeps?.service, async () => ({
      service: await hydrateWrapped(PostgresSearchStore, db, attachSearchWriteThrough, {
        serviceOptions: {
          ...(msNow ? { now: msNow } : {}),
          ...(deps.searchDeps?.weights ? { weights: deps.searchDeps.weights } : {}),
          ...(deps.searchDeps?.enabled !== undefined
            ? { enabled: deps.searchDeps.enabled } : {}),
        },
      }),
    }));
    await hydrate("reputation", "reputationDeps", deps.reputationDeps?.service, async () => ({
      service: await hydrateWrapped(PostgresReputationStore, db, attachReputationWriteThrough, {
        serviceOptions: {
          ...(msNow ? { now: msNow } : {}),
          ...(deps.reputationDeps?.credentialSecret
            ? { credentialSecret: deps.reputationDeps.credentialSecret } : {}),
          ...(deps.reputationDeps?.limits ? { limits: deps.reputationDeps.limits } : {}),
          ...(deps.reputationDeps?.halfLifeDays
            ? { halfLifeDays: deps.reputationDeps.halfLifeDays } : {}),
        },
      }),
    }));
    await hydrate("attendance", "attendanceDeps", deps.attendanceDeps?.service, async () => ({
      service: await hydrateWrapped(PostgresAttendanceStore, db, attachAttendanceWriteThrough, {
        serviceOptions: withNow(omit(deps.attendanceDeps, ["service"]), isoNow),
      }),
    }));
    await hydrate("fees", "feesDeps", deps.feesDeps?.service, async () => {
      const pg = new PostgresFeesStore(db);
      const service = await pg.hydrate({
        serviceOptions: withNow(omit(deps.feesDeps, ["service"]), isoNow),
      });
      return { service: attachFeesWriteThrough(service, pg) };
    });
    await hydrate("admission", "admissionDeps", deps.admissionDeps?.service, async () => ({
      service: await hydrateWrapped(PostgresAdmissionStore, db, attachAdmissionWriteThrough, {
        serviceOptions: withNow(omit(deps.admissionDeps, ["service"]), isoNow),
      }),
    }));
    await hydrate("shop", "shopDeps", deps.shopDeps?.service, async () => {
      const pg = new PostgresShopStore(db);
      const service = await pg.hydrate(new ShopService(
        withNow(omit(deps.shopDeps, ["service", "verifyPayment"]), isoNow)));
      return { service: attachShopWriteThrough(service, pg) };
    });
    await hydrate("freelance", "freelanceDeps", deps.freelanceDeps?.service, async () => {
      const pg = new PostgresFreelanceStore(db);
      const service = await pg.hydrate(new FreelanceService(
        withNow(omit(deps.freelanceDeps, ["service", "verifyEscrow"]), isoNow)));
      return { service: attachFreelanceWriteThrough(service, pg) };
    });
    await hydrate("creator", "creatorDeps", deps.creatorDeps?.service, async () => {
      const pg = new PostgresCreatorStore(db);
      const service = await pg.hydrate(null, {
        // Same non-enumerable idGen the marketplace wiring uses.
        idGen: (prefix) => `${prefix}_${randomUUID()}`,
        ...withNow(omit(deps.creatorDeps, ["service", "entitlementFor"]), isoNow),
      });
      return { service: attachCreatorWriteThrough(service, pg) };
    });
    await hydrate("portfolio", "portfolioDeps", deps.portfolioDeps?.service, async () => ({
      service: await hydrateWrapped(PostgresPortfolioStore, db, attachPortfolioWriteThrough, null,
        withNow(omit(deps.portfolioDeps, ["service", "institutionFor"]), isoNow)),
    }));
    await hydrate("jobs", "jobsDeps", deps.jobsDeps?.service, async () => ({
      service: await hydrateWrapped(PostgresJobsStore, db, attachJobsWriteThrough, null,
        withNow(omit(deps.jobsDeps, ["service"]), isoNow)),
    }));
    await hydrate("booking", "bookingDeps", deps.bookingDeps?.service, async () => ({
      service: await hydrateWrapped(PostgresBookingStore, db, attachBookingWriteThrough, null, {
        paymentVerifier: null, refundProcessor: null,
        ...withNow(omit(deps.bookingDeps, ["service"]), isoNow),
      }),
    }));
    // AI: ledger + model router hydrate; provider stays host-injected
    // (never persisted, never invented). Caller ledger/router/models
    // win; a DB router with no active model is null, honestly.
    await hydrate("ai", "aiDeps",
      deps.aiDeps?.service ?? deps.aiDeps?.ledger, async () => {
        const pg = new PostgresAiStore(db);
        const ledger = await pg.hydrateLedger({
          defaultBudgetMicro: deps.aiDeps?.defaultBudgetMicro ?? 0,
        });
        const router = deps.aiDeps?.router ?? deps.aiDeps?.models
          ? undefined // caller catalogue wins; ai-wiring builds it
          : await pg.hydrateRouter();
        return {
          ledger: attachAiLedgerWriteThrough(ledger, pg),
          ...(router ? { router } : {}),
          // Kill switch (Wave 22): replay persisted flags; the toggle
          // route appends flips via onKillSwitchChange.
          killSwitch: deps.aiDeps?.killSwitch ??
            await pg.hydrateKillSwitch(),
          onKillSwitchChange: (record) => pg.setKillSwitchFlag(record),
        };
      });
    await hydrate("earning", "earningDeps", deps.earningDeps?.service, async () => {
      const pg = new PostgresEarningStore(db);
      const service = await pg.hydrate({
        ...(deps.earningDeps?.store ? { store: deps.earningDeps.store } : {}),
        ...(deps.earningDeps?.config ? { config: deps.earningDeps.config } : {}),
        ...(msNow ? { now: msNow } : {}),
        ...(deps.earningDeps?.newId ? { newId: deps.earningDeps.newId } : {}),
      });
      return { service: attachEarningWriteThrough(service, pg) };
    });
    await hydrate("domains", "domainsDeps", deps.domainsDeps?.service, async () => ({
      service: await hydrateWrapped(PostgresDomainsStore, db, attachDomainsWriteThrough, {
        serviceOptions: {
          ...(rootDomain ? { rootDomain } : {}),
          ...withNow(omit(deps.domainsDeps, ["service"]), dateNow),
        },
      }),
    }));
    await hydrate("sso", "ssoDeps", deps.ssoDeps?.service, async () => ({
      service: await hydrateWrapped(PostgresSsoStore, db, attachSsoWriteThrough, {
        serviceOptions: withNow(
          omit(deps.ssoDeps, ["service", "reauthWindowMs"]), msNow),
      }),
    }));
    await hydrate("ads", "adsDeps", deps.adsDeps?.service, async () => ({
      service: await hydrateWrapped(PostgresAdsStore, db, attachAdsWriteThrough, {
        serviceOptions: withNow(
          omit(deps.adsDeps, ["service", "botDetector", "knownAdvertisers"]), isoNow),
      }),
    }));
    await hydrate("automation", "automationDeps", deps.automationDeps?.service, async () => ({
      service: await hydrateWrapped(PostgresAutomationStore, db, attachAutomationWriteThrough, {
        serviceOptions: withNow(
          omit(deps.automationDeps, ["service", "paymentVerifier"]),
          dateNow ?? (() => new Date())),
      }),
    }));
    await hydrate("analytics", "analyticsDeps", deps.analyticsDeps?.service, async () => ({
      service: await hydrateWrapped(PostgresAnalyticsStore, db, attachAnalyticsWriteThrough, {
        serviceOptions: withNow(omit(deps.analyticsDeps, ["service"]), msNow),
      }),
    }));

    // Wave 19 Dev3: tenant-scoped modules. Enumerate tenants once
    // (service connection; see tenant-persistence.js), then
    // merged-hydrate + write-through each of the 11. A failure
    // names the module via the same hydrate() helper; enumeration
    // failure aborts boot like any other hydrate failure.
    let tenantIds;
    try {
      tenantIds = await listTenantIds(db);
    } catch (err) {
      throw new Error(
        `postgres wiring: listing tenants for tenant-scoped hydrate ` +
        `failed (${err?.code ?? "no code"}: ${err?.message ?? err}). ` +
        `Are the tenant migrations applied and is this the service ` +
        `(BYPASSRLS) connection? Refusing to boot with silently ` +
        `empty tenant-scoped modules.`,
        { cause: err });
    }
    await hydrateTenantModules(db, tenantIds, deps, hydrate, now);
  } catch (err) {
    // Boot is aborting; do not leak the pool.
    await db.close().catch(() => {});
    throw err;
  }

  const describe = typeof db.describe === "function" ? db.describe() : null;
  let rateLimitStorePromise = null;
  return {
    /**
     * Wave 22: shared rate-limit store over this same adapter, so
     * DATABASE_URL mode counts limits across instances instead of
     * per process. Fail-closed honest: the platform migration
     * (packages/db/migrations, scope "platform") creates
     * rate_limit_buckets + grants; if the table is missing or this
     * connection cannot SELECT/INSERT/UPDATE it, this rejects and
     * boot aborts naming the migration — never a silent fall back
     * to per-process counters that would multiply every limit.
     * Probed once, then cached; per-hit failures still fail
     * closed at request time (503 RATE_LIMIT_UNAVAILABLE).
     */
    rateLimitStore() {
      rateLimitStorePromise ??= (async () => {
        const { rows } = await db.query(
          "SELECT to_regclass($1) AS reg", ["public.rate_limit_buckets"]);
        if (!rows[0]?.reg) {
          throw new Error(
            "postgres wiring: rate_limit_buckets table is missing. " +
            "Apply the platform migration last (packages/db/migrations, " +
            "scope \"platform\") after all module migrations, or disable " +
            "rate limiting explicitly. Refusing to fall back to " +
            "per-process rate-limit counters in database mode.");
        }
        const priv = await db.query(
          "SELECT has_table_privilege(current_user, $1, 'SELECT') AS can_select, " +
            "has_table_privilege(current_user, $1, 'INSERT') AS can_insert, " +
            "has_table_privilege(current_user, $1, 'UPDATE') AS can_update",
          ["public.rate_limit_buckets"]);
        const p = priv.rows[0] ?? {};
        if (p.can_select !== true || p.can_insert !== true || p.can_update !== true) {
          throw new Error(
            "postgres wiring: this database connection lacks " +
            "SELECT/INSERT/UPDATE on rate_limit_buckets (platform " +
            "migration grants main_app/main_service; the connecting " +
            "login must be a member). Refusing to boot with rate " +
            "limiting that would fail every request.");
        }
        return createPostgresRateLimitStore(db);
      })();
      return rateLimitStorePromise;
    },
    adapter: db,
    /** Redacted config summary (host/db/ssl), null for injected pool. */
    describe,
    /** *Deps overrides to merge under the caller's deps. */
    deps: out,
    durable: [...POSTGRES_DURABLE_MODULES]
      .filter((m) => !callerInjected.includes(m)),
    snapshotHydrated: snapshotHydrated.sort(),
    writeThrough: snapshotHydrated
      .filter((m) => POSTGRES_WRITE_THROUGH_MODULES.includes(m)).sort(),
    callerInjected: callerInjected.sort(),
    inMemory: [...POSTGRES_IN_MEMORY_MODULES],
    /**
     * Live readiness check: a fresh SELECT 1 per call. A DB that
     * dies after boot turns readiness red; a boot-time ok is never
     * cached and replayed.
     */
    async databaseCheck() {
      const health = await db.healthCheck();
      return {
        configured: true,
        ...(describe ? { host: describe.host, database: describe.database,
          sslMode: describe.sslMode } : {}),
        ...(health.ok
          ? { latencyMs: health.latencyMs }
          : { code: health.code, error: health.error }),
        ok: health.ok,
      };
    },
    close: () => db.close(),
  };
}
