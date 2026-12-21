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
 * Wave 23: opt-in boot platform migration + runtime role selection
 * (postgres-boot.js). DATABASE_APPLY_PLATFORM_MIGRATION=1 applies
 * the platform scope before hydration (counted log, failure aborts
 * boot); DATABASE_RUNTIME_ROLES=on probes main_app/main_service and
 * runs all wiring work under SET LOCAL ROLE main_service, exposing
 * the main_app tenant path as pg.withAppTenant. Both default off;
 * readiness gains a databaseRoles check that stays ok:false until
 * platform is applied AND roles are on and probed.
 *
 * Wave 24: pilot app-path routing (chat/exam/notifications).
 * Wave 25: every non-money tenant module joins it — audit, files,
 * institution, language, learning, support were audited store by
 * store: tenant SQL always goes through withTenant with a
 * tenant_id filter, while platform rows (tenant_id NULL audit
 * entries), pre-context reads (learning certificate serial),
 * kill-switch ops and audit's purge/legal-hold (UPDATE/DELETE
 * revoked from main_app; routed whole-method to the service
 * store, see tenant-persistence.js) stay on main_service, as
 * their migrations require. With roles on, the tenant
 * reads/writes of POSTGRES_APP_PATH_MODULES (then 9 of 39) run under
 * main_app + app.tenant_id via createTenantModuleAdapter
 * (per-tenant hydrate + write-through). Roles off = the old
 * behaviour byte-for-byte (app-path modules on the login/service
 * path, readiness says so). The other wired modules stay
 * service-path for the counted reasons in
 * POSTGRES_SERVICE_PATH_REASONS / docs/db/APP-PATH-MODULES.md —
 * money tenant modules (billing/wallet) deliberately wait for
 * live-PostgreSQL proof, which still does not exist.
 *
 * Wave 28: the five cleanest snapshot modules from the Wave 27
 * write audit (admission, analytics, attendance, automation,
 * domains) join the app path — 14 of 39. Their stores already
 * split exactly on the tenant module adapter's surface: tenant
 * writes through db.withTenant(record tenant/institution/scope)
 * under FORCE RLS, while whole-store boot hydrate, kill-switch
 * writes, tenantless audit rows, domains reserved names and
 * tenantless slug tombstones are plain query/transaction and so
 * stay on main_service. Hydrate therefore still loads every
 * tenant cross-tenant at boot (service path); only runtime
 * tenant writes move under main_app + app.tenant_id. A tenant
 * write whose derived context is missing is refused by the
 * adapter before any statement (fail closed, never downgraded
 * to the service connection). The other two Wave 27 category-A
 * modules (miniapps, search) stay service-path this wave for
 * the counted reasons below; money still waits for live proof.
 *
 * Wave 29: miniapps + search join the app path — 16 of 39.
 * Miniapps install/consent writes were already withTenant; the
 * blocker was audit: registry audit entries are publisher/
 * platform events, so insertAudit now writes them tenant_id
 * NULL on the plain (service) connection and a tenant-carrying
 * entry through withTenant, per the 0002 contract; the consent
 * append inside saveInstall is the install audit trail and
 * rides the tenant transaction. Search's blocker was the
 * tenantless document: only a published tenant-visibility
 * document write is app-path (the one shape its SELECT policy
 * makes visible to its tenant); tenantless, public/private/
 * shared and draft/archived documents, visibility/tenant
 * boundary transitions, owner purge and kill switch stay on
 * the service path, counted in docs/db/APP-PATH-MODULES.md.
 * Payments + rbac stores were split on the same surface this
 * wave (tenant writes withTenant, platform/webhook/audit
 * plain) but are NOT routed: withTenant there still runs under
 * main_service + app.tenant_id until live-PostgreSQL proof
 * (tools/pg-proof.mjs store-split step) and, for payments, the
 * money sequencing behind it.
 *
 * Wave 30: books + fees join the app path — 18 of 39. Both were
 * Wave 27 category B (shape-ready, money-adjacent); they are the
 * two whose tenant writes move no gateway money: books routes
 * only tenant-owned book/chapter writes under main_app (public
 * catalogue, entitlements — the paid gate — progress/bookmarks/
 * saves and the kill switch stay plain/service, and books
 * migration 0004 makes the user-scoped tables deny-all for
 * main_app so that boundary is a database rule, not routing
 * only), and fees routes its tenant records (plans/invoices/
 * collections/idempotency/tenant audit; no gateway is configured
 * here, collections are recorded/verified records behind DB
 * triggers) while kill-switch history (deny-all) and hydrate
 * stay service. Payments/rbac remain unrouted behind the live
 * pg-proof gate, billing/wallet behind money sequencing.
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
import {
  TermsRegistry, createDefaultTermsRegistry,
} from "./terms-registry.js";
import {
  APP_ROLE, SERVICE_ROLE, applyPlatformMigrations, assessPlatformState,
  createRoleScopedAdapter, createTenantModuleAdapter,
  databaseRolesReadiness, postgresBootConfig, probeRuntimeRoles,
} from "./postgres-boot.js";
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

/**
 * Wave 24 pilot + Wave 25 expansion + Wave 28 snapshot batch:
 * modules whose tenant writes route through the app path
 * (main_app + app.tenant_id) when DATABASE_RUNTIME_ROLES=on —
 * every non-money tenant module (9) plus the five cleanest
 * Wave 27 category-A snapshot modules (admission, analytics,
 * attendance, automation, domains). Audited split in each store:
 * every tenant operation goes through db.withTenant(tenantId)
 * with a tenant_id/institution_id/scope_id SQL scope; platform
 * ops use plain db.query/db.transaction and stay on
 * main_service (kill switches, tenant_id-NULL platform audit
 * rows, learning's pre-context certificate-serial read, snapshot
 * whole-store hydrate, domains reserved names + tenantless slug
 * tombstones — deny-all/read-only for main_app in their
 * migrations). Audit additionally routes purgePrefix/
 * setLegalHold whole-method to the service store
 * (routeServiceMethods): UPDATE/DELETE on audit tables are
 * revoked from main_app on purpose (append-only), and the purge
 * transaction must stay atomic. Learning tenant ids must be
 * UUIDs (its RLS policy is uuid-shaped; a non-uuid tenant matches
 * no rows and its inserts fail on the uuid column either way).
 * Domains slug claims are ON CONFLICT (slug) DO UPDATE against a
 * global unique: a slug owned by another tenant is RLS-invisible
 * under main_app, so a racing claim must fail closed (unique/RLS
 * refusal, mapped SLUG_TAKEN), never take the row over — proven
 * in the fake-pool test, still owed on live PostgreSQL.
 * Wave 29 adds miniapps (install/consent + tenant audit) and
 * search (published tenant-visibility documents only; every
 * other document shape is counted service work, see header).
 * Wave 30 adds books (tenant book/chapters only; public
 * catalogue + user-scoped tables + kill switch service, user
 * tables deny-all for main_app since books 0004; tenant ids
 * must be UUIDs like learning) and fees (tenant plans/
 * invoices/collections/idempotency/audit; kill-switch history
 * deny-all service).
 * Sorted; 18 of 39 wired modules.
 */
export const POSTGRES_APP_PATH_MODULES = Object.freeze([
  "admission", "analytics", "attendance", "audit", "automation",
  "books", "chat", "domains", "exam", "fees", "files",
  "institution", "language", "learning", "miniapps",
  "notifications", "search", "support",
]);

/**
 * Counted reasons the other 21 wired modules still run on the
 * service path (main_service / login role). One entry per module;
 * docs/db/APP-PATH-MODULES.md is the readable version. Categories:
 * global-registry (identity/tenant are cross-tenant by design),
 * snapshot-hydrate (whole-store boot hydrate is cross-tenant;
 * the Wave 27 audit classified every snapshot module — the five
 * cleanest category-A modules routed in Wave 28, miniapps/search
 * in Wave 29, books/fees in Wave 30, payments/rbac stores split
 * in Wave 29 but not routed, the rest have no tenant dimension),
 * money-deferred (billing/wallet: routable in shape, deliberately
 * after live-PostgreSQL proof of the app path).
 */
export const POSTGRES_SERVICE_PATH_REASONS = Object.freeze({
  // Durable async repositories (2): global by design.
  identity: "global-registry: accounts/sessions span tenants; login is pre-tenant-context",
  tenant: "global-registry: the tenant registry itself; enumeration/membership is cross-tenant",
  // Snapshot modules still service-path (17 of 26; admission,
  // analytics, attendance, automation, domains routed Wave 28,
  // miniapps + search Wave 29, books + fees Wave 30).
  ads: "snapshot-hydrate: whole-store boot hydrate; advertiser/platform rows mixed with tenant rows",
  ai: "snapshot-hydrate: whole-store boot hydrate; ledger/router are platform-scoped",
  booking: "snapshot-hydrate: whole-store boot hydrate; per-module write audit pending",
  community: "snapshot-hydrate: whole-store boot hydrate; shared/global groups cross tenants",
  courses: "snapshot-hydrate: whole-store boot hydrate; public catalogue rows are tenantless",
  creator: "snapshot-hydrate: whole-store boot hydrate; creator/platform rows mixed with tenant rows",
  developer: "snapshot-hydrate: whole-store boot hydrate; registry is platform-scoped",
  earning: "snapshot-hydrate: whole-store boot hydrate; money-adjacent, deferred with wallet/billing",
  freelance: "snapshot-hydrate: whole-store boot hydrate; marketplace rows cross tenants",
  jobs: "snapshot-hydrate: whole-store boot hydrate; public listings cross tenants",
  payments: "snapshot-hydrate: store split Wave 29 (tenant payment/refund/settlement withTenant, provider/webhook/audit/kill-switch + NULL-tenant rows plain) but not routed; money-deferred behind live app-path proof",
  portfolio: "snapshot-hydrate: whole-store boot hydrate; public portfolio rows cross tenants",
  rbac: "snapshot-hydrate: store split Wave 29 (tenant assignment/custom-role/audit withTenant, platform assignment/audit + hydrate plain) but not routed; routing flip after live pg-proof store-split step",
  reputation: "snapshot-hydrate: whole-store boot hydrate; scores cross tenants by design",
  shop: "snapshot-hydrate: whole-store boot hydrate; public catalogue rows are tenantless",
  "site-builder": "snapshot-hydrate: whole-store boot hydrate; per-module write audit pending",
  sso: "snapshot-hydrate: whole-store boot hydrate; IdP config is platform/pre-tenant",
  // Tenant modules not routed (2): the money pair.
  billing: "money-deferred: webhook events are tenantless deny-all; money path after live app-path proof",
  wallet: "money-deferred: ledger/escrow/payout after live app-path proof; settlement sweeps are cross-tenant service work",
});

/** Service-path module names, sorted; 21 of 39 wired modules. */
export const POSTGRES_SERVICE_PATH_MODULES = Object.freeze(
  Object.keys(POSTGRES_SERVICE_PATH_REASONS).sort());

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
  servicePool = null, serviceAdapter = null,
  deps = {}, now = null, rootDomain = null, logger = null,
  platformMigrationsDir = null, bootDeps = {},
} = {}) {
  // Wave 23 boot opt-ins (postgres-boot.js): strict flag parsing —
  // an unparseable value, a service URL/pool without roles on, or
  // flags set with no database at all abort instead of being
  // silently ignored.
  const boot = postgresBootConfig(env ?? {});
  if ((servicePool || serviceAdapter) && !boot.runtimeRoles) {
    throw new Error(
      "postgres wiring: a service pool/adapter was injected but " +
      "DATABASE_RUNTIME_ROLES is off; it would never be used. " +
      "Refusing to silently ignore it.");
  }
  if (boot.serviceUrl && (servicePool || serviceAdapter)) {
    throw new Error(
      "postgres wiring: DATABASE_SERVICE_URL and an injected " +
      "service pool/adapter are both set; pick one service login.");
  }
  if (!adapter && !pool && !env?.DATABASE_URL) {
    if (boot.applyPlatformMigration || boot.runtimeRoles || boot.serviceUrl) {
      throw new Error(
        "postgres wiring: DATABASE_APPLY_PLATFORM_MIGRATION / " +
        "DATABASE_RUNTIME_ROLES / DATABASE_SERVICE_URL is set but " +
        "DATABASE_URL is not; there is no database to apply roles " +
        "to. Refusing to boot in-memory pretending otherwise.");
    }
    return null;
  }

  // Dynamic import: packages/db lives outside apps/api, and the
  // in-memory path must not depend on it being present.
  const { createPostgresAdapter } = await import(
    "../../../../packages/db/src/index.js");
  const db = adapter ?? createPostgresAdapter(pool ? { pool } : { env });
  // Separate service login/pool (recommended production shape): the
  // app login then never needs main_service membership.
  const serviceDb = serviceAdapter ??
    (servicePool ? createPostgresAdapter({ pool: servicePool })
      : boot.serviceUrl
        ? createPostgresAdapter({
            env: { ...env, DATABASE_URL: boot.serviceUrl } })
        : null);
  // Runtime role selection: all wiring work is cross-tenant service
  // work, so it runs under main_service; the app path is exposed
  // separately and never silently substituted.
  const workDb = boot.runtimeRoles
    ? createRoleScopedAdapter(serviceDb ?? db, SERVICE_ROLE) : db;
  const appDb = boot.runtimeRoles
    ? createRoleScopedAdapter(db, APP_ROLE) : null;
  // Wave 24/25/28 app-path routing: app-path modules (tenant +
  // Wave 28 snapshot batch) get the tenant module adapter
  // (tenant ops -> main_app, platform ops -> main_service);
  // everything else keeps workDb. Roles off -> null, so
  // tenant-persistence and snapshot hydrate use workDb exactly
  // as before.
  const dbForModule = appDb
    ? (module) => POSTGRES_APP_PATH_MODULES.includes(module)
      ? createTenantModuleAdapter({
          module, serviceAdapter: workDb, appAdapter: appDb })
      : workDb
    : null;
  // Wave 28: snapshot app-path modules get the same adapter.
  // Their hydrate + platform writes are plain query/transaction
  // (service path, cross-tenant by design); their tenant writes
  // are withTenant (app path). Roles off -> workDb for all,
  // exactly the old behaviour.
  const dbFor = (module) => dbForModule?.(module) ?? workDb;
  let platformMigration = null;
  let rolesProbed = false;
  const closePools = async () => {
    await db.close().catch(() => {});
    if (serviceDb && serviceDb !== db) {
      await serviceDb.close().catch(() => {});
    }
  };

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
    if (serviceDb) {
      const serviceHealth = await serviceDb.healthCheck();
      if (!serviceHealth.ok) {
        throw new Error(
          `postgres wiring: DATABASE_SERVICE_URL is set but the ` +
          `service database connection is not reachable ` +
          `(${serviceHealth.code}: ${serviceHealth.error}). ` +
          `Refusing to fall back to the app login for service work.`);
      }
    }

    // Wave 23: opt-in platform migration BEFORE hydration (grants
    // must cover the tables hydration reads; module migrations are
    // the operator's prior step). Failure aborts boot — see
    // postgres-boot.js. Default off: assess read-only instead.
    if (boot.applyPlatformMigration) {
      platformMigration = await applyPlatformMigrations({
        adapter: db,
        logger,
        ...(platformMigrationsDir
          ? { migrationsDir: platformMigrationsDir } : {}),
        ...bootDeps,
      });
    }
    if (boot.runtimeRoles) {
      await probeRuntimeRoles({
        appAdapter: db, serviceAdapter: serviceDb ?? db,
      });
      rolesProbed = true;
      logger?.log?.(
        `postgres boot: runtime roles on — service path ` +
        `SET LOCAL ROLE ${SERVICE_ROLE} (BYPASSRLS), app path ` +
        `SET LOCAL ROLE ${APP_ROLE} (NOBYPASSRLS) + app.tenant_id; ` +
        `app-path modules [${POSTGRES_APP_PATH_MODULES.join(", ")}] ` +
        `(${POSTGRES_SERVICE_PATH_MODULES.length} modules stay service-path); ` +
        `${serviceDb ? "separate service login" : "single login, member of both roles"}`);
    }

    // Durable async repositories (caller repo still wins).
    if (deps.identityDeps?.repo) callerInjected.push("identity");
    else {
      const repo = new PostgresIdentityRepository(workDb);
      // Wave 23: identity kill switch + terms registry hydrate from
      // migration 0005 tables and write through on every flip /
      // acceptance. Caller-injected killSwitch/termsRegistry win.
      let termsRegistry = deps.identityDeps?.termsRegistry;
      if (!termsRegistry) {
        const snapshot = await repo.loadTermsSnapshot();
        if (snapshot.versions.length) {
          termsRegistry = new TermsRegistry();
          termsRegistry.restore(snapshot);
        } else {
          // No rows: migration 0005 seeds v1, so an empty table
          // means it is not applied yet. Boot never writes — fall
          // back to the default registry in memory; acceptance
          // appends then fail honestly (FK) via the error path
          // until the migration lands, never fake persistence.
          termsRegistry = createDefaultTermsRegistry();
        }
      }
      out.identityDeps = {
        repo,
        killSwitch: deps.identityDeps?.killSwitch ??
          await repo.hydrateKillSwitch(),
        onKillSwitchChange: (record) => repo.setKillSwitchFlag(record),
        termsRegistry,
        onTermsAcceptance: (record) => repo.insertTermsAcceptance(record),
        // Wave 26: admin register/effective writes every version
        // row back in one transaction before success is reported;
        // failure rolls the in-memory registry back (service).
        onTermsVersionsChange: (versions) => repo.syncTermsVersions(versions),
      };
    }
    if (deps.tenantDeps?.repo) callerInjected.push("tenant");
    else {
      const repo = new PostgresTenantRepository(workDb);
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
        const pg = new PostgresRbacStore(workDb);
        const store = await pg.hydrate(undefined, {
          ...(deps.rbacDeps?.auditLogMaxEntries
            ? { auditLimit: deps.rbacDeps.auditLogMaxEntries } : {}),
        });
        const service = attachRbacWriteThrough(new RbacService({
          store,
          ...(msNow ? { now: msNow } : {}),
          ...omit(deps.rbacDeps, ["service", "store"]),
        }), pg);
        return { service, store };
      });
    await hydrate("courses", "coursesDeps", deps.coursesDeps?.service, async () => {
      const pg = new PostgresCoursesStore(workDb);
      const service = await pg.hydrate({
        serviceOptions: withNow(omit(deps.coursesDeps, ["service"]), isoNow),
      });
      return { service: attachCoursesWriteThrough(service, pg) };
    });
    await hydrate("books", "booksDeps", deps.booksDeps?.service, async () => {
      const pg = new PostgresBooksStore(dbFor("books"));
      const service = await pg.hydrate({
        serviceOptions: withNow(omit(deps.booksDeps, ["service"]), msNow),
      });
      return { service: attachBooksWriteThrough(service, pg) };
    });
    await hydrate("payments", "paymentsDeps", deps.paymentsDeps?.service, async () => {
      const pg = new PostgresPaymentsStore(workDb);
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
      const pg = new PostgresCommunityStore(workDb);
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
        const pg = new PostgresSiteBuilderStore(workDb);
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
        const pg = new PostgresMiniAppsStore(dbFor("miniapps"));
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
        const pg = new PostgresDeveloperStore(workDb);
        const registry = await pg.hydrate({
          registryOptions: isoNow ? { now: isoNow } : {},
        });
        return { registry: attachDeveloperWriteThrough(registry, pg) };
      });
    await hydrate("search", "searchDeps", deps.searchDeps?.service, async () => ({
      service: await hydrateWrapped(PostgresSearchStore, dbFor("search"), attachSearchWriteThrough, {
        serviceOptions: {
          ...(msNow ? { now: msNow } : {}),
          ...(deps.searchDeps?.weights ? { weights: deps.searchDeps.weights } : {}),
          ...(deps.searchDeps?.enabled !== undefined
            ? { enabled: deps.searchDeps.enabled } : {}),
        },
      }),
    }));
    await hydrate("reputation", "reputationDeps", deps.reputationDeps?.service, async () => ({
      service: await hydrateWrapped(PostgresReputationStore, workDb, attachReputationWriteThrough, {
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
      service: await hydrateWrapped(PostgresAttendanceStore, dbFor("attendance"), attachAttendanceWriteThrough, {
        serviceOptions: withNow(omit(deps.attendanceDeps, ["service"]), isoNow),
      }),
    }));
    await hydrate("fees", "feesDeps", deps.feesDeps?.service, async () => {
      const pg = new PostgresFeesStore(dbFor("fees"));
      const service = await pg.hydrate({
        serviceOptions: withNow(omit(deps.feesDeps, ["service"]), isoNow),
      });
      return { service: attachFeesWriteThrough(service, pg) };
    });
    await hydrate("admission", "admissionDeps", deps.admissionDeps?.service, async () => ({
      service: await hydrateWrapped(PostgresAdmissionStore, dbFor("admission"), attachAdmissionWriteThrough, {
        serviceOptions: withNow(omit(deps.admissionDeps, ["service"]), isoNow),
      }),
    }));
    await hydrate("shop", "shopDeps", deps.shopDeps?.service, async () => {
      const pg = new PostgresShopStore(workDb);
      const service = await pg.hydrate(new ShopService(
        withNow(omit(deps.shopDeps, ["service", "verifyPayment"]), isoNow)));
      return { service: attachShopWriteThrough(service, pg) };
    });
    await hydrate("freelance", "freelanceDeps", deps.freelanceDeps?.service, async () => {
      const pg = new PostgresFreelanceStore(workDb);
      const service = await pg.hydrate(new FreelanceService(
        withNow(omit(deps.freelanceDeps, ["service", "verifyEscrow"]), isoNow)));
      return { service: attachFreelanceWriteThrough(service, pg) };
    });
    await hydrate("creator", "creatorDeps", deps.creatorDeps?.service, async () => {
      const pg = new PostgresCreatorStore(workDb);
      const service = await pg.hydrate(null, {
        // Same non-enumerable idGen the marketplace wiring uses.
        idGen: (prefix) => `${prefix}_${randomUUID()}`,
        ...withNow(omit(deps.creatorDeps, ["service", "entitlementFor"]), isoNow),
      });
      return { service: attachCreatorWriteThrough(service, pg) };
    });
    await hydrate("portfolio", "portfolioDeps", deps.portfolioDeps?.service, async () => ({
      service: await hydrateWrapped(PostgresPortfolioStore, workDb, attachPortfolioWriteThrough, null,
        withNow(omit(deps.portfolioDeps, ["service", "institutionFor"]), isoNow)),
    }));
    await hydrate("jobs", "jobsDeps", deps.jobsDeps?.service, async () => ({
      service: await hydrateWrapped(PostgresJobsStore, workDb, attachJobsWriteThrough, null,
        withNow(omit(deps.jobsDeps, ["service"]), isoNow)),
    }));
    await hydrate("booking", "bookingDeps", deps.bookingDeps?.service, async () => ({
      service: await hydrateWrapped(PostgresBookingStore, workDb, attachBookingWriteThrough, null, {
        paymentVerifier: null, refundProcessor: null,
        ...withNow(omit(deps.bookingDeps, ["service"]), isoNow),
      }),
    }));
    // AI: ledger + model router hydrate; provider stays host-injected
    // (never persisted, never invented). Caller ledger/router/models
    // win; a DB router with no active model is null, honestly.
    await hydrate("ai", "aiDeps",
      deps.aiDeps?.service ?? deps.aiDeps?.ledger, async () => {
        const pg = new PostgresAiStore(workDb);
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
      const pg = new PostgresEarningStore(workDb);
      const service = await pg.hydrate({
        ...(deps.earningDeps?.store ? { store: deps.earningDeps.store } : {}),
        ...(deps.earningDeps?.config ? { config: deps.earningDeps.config } : {}),
        ...(msNow ? { now: msNow } : {}),
        ...(deps.earningDeps?.newId ? { newId: deps.earningDeps.newId } : {}),
      });
      return { service: attachEarningWriteThrough(service, pg) };
    });
    await hydrate("domains", "domainsDeps", deps.domainsDeps?.service, async () => ({
      service: await hydrateWrapped(PostgresDomainsStore, dbFor("domains"), attachDomainsWriteThrough, {
        serviceOptions: {
          ...(rootDomain ? { rootDomain } : {}),
          ...withNow(omit(deps.domainsDeps, ["service"]), dateNow),
        },
      }),
    }));
    await hydrate("sso", "ssoDeps", deps.ssoDeps?.service, async () => ({
      service: await hydrateWrapped(PostgresSsoStore, workDb, attachSsoWriteThrough, {
        serviceOptions: withNow(
          omit(deps.ssoDeps, ["service", "reauthWindowMs"]), msNow),
      }),
    }));
    await hydrate("ads", "adsDeps", deps.adsDeps?.service, async () => ({
      service: await hydrateWrapped(PostgresAdsStore, workDb, attachAdsWriteThrough, {
        serviceOptions: withNow(
          omit(deps.adsDeps, ["service", "botDetector", "knownAdvertisers"]), isoNow),
      }),
    }));
    await hydrate("automation", "automationDeps", deps.automationDeps?.service, async () => ({
      service: await hydrateWrapped(PostgresAutomationStore, dbFor("automation"), attachAutomationWriteThrough, {
        serviceOptions: withNow(
          omit(deps.automationDeps, ["service", "paymentVerifier"]),
          dateNow ?? (() => new Date())),
      }),
    }));
    await hydrate("analytics", "analyticsDeps", deps.analyticsDeps?.service, async () => ({
      service: await hydrateWrapped(PostgresAnalyticsStore, dbFor("analytics"), attachAnalyticsWriteThrough, {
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
      tenantIds = await listTenantIds(workDb);
    } catch (err) {
      throw new Error(
        `postgres wiring: listing tenants for tenant-scoped hydrate ` +
        `failed (${err?.code ?? "no code"}: ${err?.message ?? err}). ` +
        `Are the tenant migrations applied and is this the service ` +
        `(BYPASSRLS) connection? Refusing to boot with silently ` +
        `empty tenant-scoped modules.`,
        { cause: err });
    }
    await hydrateTenantModules(workDb, tenantIds, deps, hydrate, now,
      { dbForModule });
  } catch (err) {
    // Boot is aborting; do not leak the pools.
    await closePools();
    throw err;
  }

  const describe = typeof db.describe === "function" ? db.describe() : null;
  // Actually-routed app-path modules: roles on and not
  // caller-injected (a caller service is not ours to route).
  // Everything else wired is service-path, including app-path
  // modules when roles are off.
  const appPathModules = boot.runtimeRoles
    ? POSTGRES_APP_PATH_MODULES.filter(
        (m) => !callerInjected.includes(m))
    : [];
  const servicePathModules = [
    ...POSTGRES_SERVICE_PATH_MODULES,
    ...POSTGRES_APP_PATH_MODULES.filter(
      (m) => !appPathModules.includes(m)),
  ].sort();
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
        const { rows } = await workDb.query(
          "SELECT to_regclass($1) AS reg", ["public.rate_limit_buckets"]);
        if (!rows[0]?.reg) {
          throw new Error(
            "postgres wiring: rate_limit_buckets table is missing. " +
            "Apply the platform migration last (packages/db/migrations, " +
            "scope \"platform\") after all module migrations, or disable " +
            "rate limiting explicitly. Refusing to fall back to " +
            "per-process rate-limit counters in database mode.");
        }
        const priv = await workDb.query(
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
        return createPostgresRateLimitStore(workDb);
      })();
      return rateLimitStorePromise;
    },
    adapter: db,
    /** Service-path adapter (role-scoped when roles are on). */
    serviceAdapter: workDb,
    /** App-path adapter (main_app), null when roles are off. */
    appAdapter: appDb,
    /** App-path modules actually routed via main_app (Wave 24/25/28/29/30). */
    appPathModules,
    /** Wired modules still on the service path, counted. */
    servicePathModules,
    /** Counted platform apply report, null when not opted in. */
    platformMigration,
    /** Boot opt-in state (flags only, no URLs/secrets). */
    boot: {
      applyPlatformMigration: boot.applyPlatformMigration,
      runtimeRoles: boot.runtimeRoles,
      separateServiceLogin: Boolean(serviceDb),
      rolesProbed,
    },
    /**
     * Tenant-scoped app path: SET LOCAL ROLE main_app +
     * app.tenant_id in one transaction, so RLS scopes every row.
     * Refuses honestly when runtime roles are off instead of
     * running tenant queries as the login role.
     */
    withAppTenant(tenantId, fn) {
      if (!appDb) {
        throw new Error(
          "postgres wiring: withAppTenant needs " +
          "DATABASE_RUNTIME_ROLES=on (main_app path); refusing to " +
          "run tenant work as the login role");
      }
      return appDb.withTenant(tenantId, fn);
    },
    /**
     * Live platform/roles readiness: re-assessed per call, ok only
     * when the platform migration is tracked applied, both roles
     * have exact attributes, and runtime role selection is on and
     * was probed at boot. Never forced green by config alone.
     */
    async rolesCheck() {
      const fresh = await assessPlatformState(db);
      return databaseRolesReadiness({
        config: boot, assessed: fresh, probed: rolesProbed,
        separateServiceLogin: Boolean(serviceDb),
        appPathModules, servicePathModules,
      });
    },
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
      const serviceHealth = serviceDb
        ? await serviceDb.healthCheck() : null;
      return {
        configured: true,
        ...(describe ? { host: describe.host, database: describe.database,
          sslMode: describe.sslMode } : {}),
        ...(health.ok
          ? { latencyMs: health.latencyMs }
          : { code: health.code, error: health.error }),
        // Boot state, labelled as such; the live platform/roles
        // verdict is rolesCheck() (databaseRoles readiness).
        platformMigrationAppliedAtBoot:
          platformMigration?.appliedNow.length ?? null,
        runtimeRoles: boot.runtimeRoles,
        appPathModules,
        servicePathModuleCount: servicePathModules.length,
        ...(serviceHealth
          ? { serviceConnection: serviceHealth.ok
              ? { ok: true, latencyMs: serviceHealth.latencyMs }
              : { ok: false, code: serviceHealth.code,
                  error: serviceHealth.error } }
          : {}),
        ok: health.ok && (serviceHealth?.ok ?? true),
      };
    },
    close: closePools,
  };
}
