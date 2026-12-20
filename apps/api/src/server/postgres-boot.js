/**
 * Wave 23 Dev2 — boot-time platform migration + runtime DB roles
 * (SEC-13 tail). Until now the platform migration
 * (packages/db/migrations, scope "platform": main_app/main_service
 * roles, grants, rate_limit_buckets) existed but the boot path never
 * applied it and the runtime connection never selected a role: every
 * query ran as whatever login DATABASE_URL carried, so RLS isolation
 * depended on that login's attributes (an owner/superuser login
 * silently bypasses every policy).
 *
 * Two independent opt-ins, both DEFAULT OFF, both fail-closed honest:
 *
 *  DATABASE_APPLY_PLATFORM_MIGRATION=1
 *    At boot, after the SELECT 1 gate and BEFORE hydration, apply the
 *    platform scope through the packages/db migration runner
 *    (advisory lock, checksum drift blocks, tracking row per
 *    migration). Module migrations must already be applied — the
 *    platform file grants on their tables and is documented "apply
 *    last"; boot does NOT apply module scopes (that stays an
 *    operator/CLI step, never a surprise at process start). The
 *    result is counted (appliedNow/alreadyApplied/pending) and
 *    logged; any failure aborts boot. The connecting login needs
 *    CREATE ROLE ... BYPASSRLS for main_service (superuser or the
 *    provider admin role); managed PostgreSQL that refuses fails
 *    boot naming the migration instead of pretending isolation.
 *
 *  DATABASE_RUNTIME_ROLES=on
 *    Runtime queries select a role per transaction with
 *    SET LOCAL ROLE (pool-safe: the role resets at COMMIT/ROLLBACK,
 *    never leaks to the next checkout):
 *     - service path (main_service, BYPASSRLS): everything the
 *       current wiring does — cross-tenant hydrate, write-through,
 *       identity/tenant repositories, rate-limit buckets. This is
 *       the existing service connection, now named and enforced.
 *     - app path (main_app, NOBYPASSRLS): exposed as
 *       pg.appAdapter / pg.withAppTenant(tenantId, fn), which sets
 *       SET LOCAL ROLE main_app AND app.tenant_id in one
 *       transaction so RLS policies scope every row. Wave 24:
 *       app-path tenant-scoped modules (Wave 24 pilot chat/exam/
 *       notifications; Wave 25 + audit/files/institution/language/
 *       learning/support — every non-money tenant module) route
 *       their tenant reads/writes through it via
 *       createTenantModuleAdapter below. Wave 28 routes the five
 *       cleanest snapshot modules the same way (admission/
 *       analytics/attendance/automation/domains: tenant writes
 *       withTenant, hydrate/kill-switch/tenantless platform
 *       writes plain); every other module stays
 *       on the service path for a counted reason
 *       (docs/db/APP-PATH-MODULES.md) and readiness names both
 *       lists instead of claiming all tenant queries run under
 *       main_app.
 *    Boot probes before hydration: both roles exist with exactly
 *    the expected attributes (NOLOGIN, NOSUPERUSER, main_app
 *    NOBYPASSRLS, main_service BYPASSRLS) and this login can
 *    SET LOCAL ROLE to each (membership). Any mismatch aborts boot.
 *    DATABASE_SERVICE_URL (optional, only with roles on) gives the
 *    service path its own login/pool so the app login never needs
 *    main_service membership — the recommended production shape;
 *    with one DATABASE_URL the same login must be a member of both
 *    roles, which readiness reports as single-login.
 *
 * Flags set without a database, a service URL without roles on, or
 * an unparseable flag value abort boot: operator intent must never
 * be silently ignored. With both flags off the boot path is the old
 * one plus a read-only assessment (roles/platform state) that
 * readiness reports honestly — databaseRoles stays ok:false until
 * the platform migration is applied AND runtime roles are on and
 * probed. Nothing here claims live-PostgreSQL proof: the fake-pool
 * tests prove statement shapes and boot logic; tools/pg-proof.mjs
 * against a disposable live server is still the operator gate.
 */
import { fileURLToPath } from "node:url";
import { join } from "node:path";

export const APP_ROLE = "main_app";
export const SERVICE_ROLE = "main_service";
export const PLATFORM_SCOPE = "platform";

/** packages/db/migrations, resolved from this file (repo layout). */
export const DEFAULT_PLATFORM_MIGRATIONS_DIR = fileURLToPath(
  new URL("../../../../packages/db/migrations", import.meta.url));

const TRUE_VALUES = new Set(["1", "true", "yes", "on"]);
const FALSE_VALUES = new Set(["0", "false", "no", "off", ""]);

/**
 * Strict env boolean: unset/empty = false (default off), a known
 * true/false spelling parses, anything else throws naming the
 * variable — a typo like DATABASE_RUNTIME_ROLES=onn must not
 * silently mean off while the operator believes roles are enforced.
 */
export function parseBootFlag(env, name) {
  const raw = env?.[name];
  if (raw === undefined || raw === null) return false;
  const value = String(raw).trim().toLowerCase();
  if (TRUE_VALUES.has(value)) return true;
  if (FALSE_VALUES.has(value)) return false;
  throw new Error(
    `postgres boot: ${name}=${JSON.stringify(String(raw))} is not a ` +
    `recognised boolean (use 1/true/yes/on or 0/false/no/off). ` +
    `Refusing to guess whether you meant it on.`);
}

/** The two opt-ins + service URL, validated as a set. */
export function postgresBootConfig(env = {}) {
  const applyPlatformMigration =
    parseBootFlag(env, "DATABASE_APPLY_PLATFORM_MIGRATION");
  const runtimeRoles = parseBootFlag(env, "DATABASE_RUNTIME_ROLES");
  const serviceUrl = typeof env?.DATABASE_SERVICE_URL === "string" &&
      env.DATABASE_SERVICE_URL.trim() !== ""
    ? env.DATABASE_SERVICE_URL.trim() : null;
  if (serviceUrl && !runtimeRoles) {
    throw new Error(
      "postgres boot: DATABASE_SERVICE_URL is set but " +
      "DATABASE_RUNTIME_ROLES is off; the service login would never " +
      "be used. Set DATABASE_RUNTIME_ROLES=on or unset the URL. " +
      "Refusing to silently ignore it.");
  }
  return Object.freeze({ applyPlatformMigration, runtimeRoles, serviceUrl });
}

/**
 * Apply the platform scope (opt-in only; caller checks the flag).
 * Returns the counted report; throws (boot abort) on any failure,
 * with the runner's partial report preserved on err.report.
 * `loadMigrations`/`runMigrations`/`migrationsDir` are test seams.
 */
export async function applyPlatformMigrations({
  adapter, migrationsDir = DEFAULT_PLATFORM_MIGRATIONS_DIR,
  loadMigrations = null, runMigrations = null, logger = null,
} = {}) {
  if (!loadMigrations || !runMigrations) {
    const db = await import("../../../../packages/db/src/index.js");
    loadMigrations ??= db.loadMigrations;
    runMigrations ??= db.runMigrations;
  }
  let report;
  try {
    const migrations = await loadMigrations(migrationsDir);
    if (migrations.length === 0) {
      throw new Error(
        `no platform migrations found in ${migrationsDir}`);
    }
    report = await runMigrations({
      adapter, migrations, scope: PLATFORM_SCOPE,
    });
  } catch (err) {
    throw new Error(
      `postgres boot: applying the platform migration at boot ` +
      `failed (${err?.code ?? "no code"}: ${err?.message ?? err}). ` +
      `Module migrations must be applied first and the login must ` +
      `be able to CREATE ROLE ... BYPASSRLS. Refusing to boot ` +
      `without the roles/grants you asked to apply.`,
      { cause: err });
  }
  const counted = {
    scope: PLATFORM_SCOPE,
    status: report.status,
    migrations: report.appliedNow.length + report.alreadyApplied.length,
    appliedNow: report.appliedNow,
    alreadyApplied: report.alreadyApplied,
    pending: report.pending,
  };
  logger?.log?.(
    `postgres boot: platform migration ${counted.status} — ` +
    `${counted.appliedNow.length} applied now ` +
    `[${counted.appliedNow.join(", ")}], ` +
    `${counted.alreadyApplied.length} already applied, ` +
    `${counted.pending.length} pending ` +
    `(${counted.migrations} total in scope "${PLATFORM_SCOPE}")`);
  return counted;
}

const ROLE_ATTRS_SQL =
  "SELECT rolname, rolcanlogin, rolsuper, rolbypassrls " +
  "FROM pg_roles WHERE rolname IN ($1, $2)";

/**
 * Read-only assessment of roles + platform tracking state. Never
 * throws on missing objects (that IS the state being reported);
 * a query failure is reported as state "unknown" with the code.
 */
export async function assessPlatformState(adapter) {
  try {
    const { rows } = await adapter.query(ROLE_ATTRS_SQL,
      [APP_ROLE, SERVICE_ROLE]);
    const byName = new Map(rows.map((r) => [r.rolname, r]));
    const describe = (name, expectBypass) => {
      const r = byName.get(name);
      if (!r) return { name, exists: false, ok: false };
      const attrs = {
        canLogin: r.rolcanlogin === true,
        superuser: r.rolsuper === true,
        bypassRls: r.rolbypassrls === true,
      };
      return {
        name, exists: true, ...attrs,
        ok: !attrs.canLogin && !attrs.superuser &&
          attrs.bypassRls === expectBypass,
      };
    };
    const app = describe(APP_ROLE, false);
    const service = describe(SERVICE_ROLE, true);
    let platformApplied = null; // null = cannot tell (no tracking table)
    const reg = await adapter.query(
      "SELECT to_regclass($1) AS reg", ["public.schema_migrations"]);
    if (reg.rows[0]?.reg) {
      const tracked = await adapter.query(
        "SELECT id FROM schema_migrations WHERE id LIKE $1",
        [`${PLATFORM_SCOPE}/%`]);
      platformApplied = tracked.rows.map((r) => r.id).sort();
    }
    return {
      state: app.ok && service.ok ? "roles_present" : "roles_missing_or_wrong",
      app, service,
      platformApplied,
      ok: app.ok && service.ok &&
        Array.isArray(platformApplied) && platformApplied.length > 0,
    };
  } catch (err) {
    return {
      state: "unknown", ok: false,
      code: err?.code ?? "PLATFORM_ASSESS_FAILED",
      error: String(err?.message ?? err),
      app: { name: APP_ROLE, exists: false, ok: false },
      service: { name: SERVICE_ROLE, exists: false, ok: false },
      platformApplied: null,
    };
  }
}

/**
 * Enforce-mode probe (roles on): attributes exact + this login can
 * actually SET LOCAL ROLE to each role, verified by current_user
 * inside a transaction that is rolled back by construction
 * (SET LOCAL never outlives it). Throws naming the exact mismatch.
 */
export async function probeRuntimeRoles({ appAdapter, serviceAdapter }) {
  const assessed = await assessPlatformState(serviceAdapter ?? appAdapter);
  const problems = [];
  for (const [role, expectBypass] of [[assessed.app, false],
      [assessed.service, true]]) {
    if (!role.exists) problems.push(`${role.name} does not exist`);
    else {
      if (role.canLogin) problems.push(`${role.name} can LOGIN (must be NOLOGIN group role)`);
      if (role.superuser) problems.push(`${role.name} is SUPERUSER (voids RLS)`);
      if (role.bypassRls !== expectBypass) {
        problems.push(
          `${role.name} BYPASSRLS=${role.bypassRls}, expected ${expectBypass}`);
      }
    }
  }
  if (problems.length) {
    throw new Error(
      `postgres boot: DATABASE_RUNTIME_ROLES=on but the database ` +
      `roles are not in the required state: ${problems.join("; ")}. ` +
      `Apply the platform migration (scope "${PLATFORM_SCOPE}", ` +
      `after module migrations) or set ` +
      `DATABASE_APPLY_PLATFORM_MIGRATION=1. Refusing to boot ` +
      `claiming role isolation that does not exist.`);
  }
  const probes = [
    [APP_ROLE, appAdapter], [SERVICE_ROLE, serviceAdapter ?? appAdapter],
  ];
  for (const [role, adapter] of probes) {
    let seen = null;
    try {
      await adapter.withClient((client) => client.transaction(async (tx) => {
        await tx.query(`SET LOCAL ROLE ${role}`);
        const { rows } = await tx.query(
          "SELECT current_user AS role");
        seen = rows[0]?.role ?? null;
      }));
    } catch (err) {
      throw new Error(
        `postgres boot: cannot SET LOCAL ROLE ${role} ` +
        `(${err?.code ?? "no code"}: ${err?.message ?? err}). Grant ` +
        `membership to this login (GRANT ${role} TO <login>;) — ` +
        `the app login needs ${APP_ROLE}, the service login needs ` +
        `${SERVICE_ROLE}. Refusing to boot with unenforceable roles.`,
        { cause: err });
    }
    if (seen !== role) {
      throw new Error(
        `postgres boot: SET LOCAL ROLE ${role} left current_user=` +
        `${JSON.stringify(seen)}; refusing to boot with unenforceable roles.`);
    }
  }
  return { app: assessed.app, service: assessed.service,
    platformApplied: assessed.platformApplied };
}

const ROLE_IDENT = /^[a-z_][a-z0-9_]*$/;

/**
 * Adapter wrapper selecting `role` for every statement via
 * SET LOCAL ROLE inside a transaction. query() becomes a
 * one-statement transaction (the price of pool-safe role
 * selection); transaction()/withTenant() set the role once for the
 * whole unit of work, withTenant also setting app.tenant_id.
 * execSql is refused: multi-statement trusted SQL is migration
 * work and belongs on the raw migrator connection, never under a
 * runtime role. close()/describe() delegate to the base adapter —
 * closing a role wrapper closes the underlying pool, so the wiring
 * owns closing exactly once.
 */
export function createRoleScopedAdapter(base, role) {
  if (!base?.withClient || !base?.query) {
    throw new TypeError("createRoleScopedAdapter needs a packages/db adapter");
  }
  if (!ROLE_IDENT.test(role)) {
    throw new TypeError(`invalid role name: ${JSON.stringify(role)}`);
  }
  const setRole = (tx) => tx.query(`SET LOCAL ROLE ${role}`);
  const wrapTx = (tx) => ({
    query: (text, params = []) => tx.query(text, params),
    execSql: async () => {
      throw new Error(
        `execSql is refused under runtime role ${role}; ` +
        `migrations run on the raw migrator connection`);
    },
    transaction: async () => {
      throw new Error(
        "nested transactions are not supported; use savepoints explicitly via query()");
    },
    withTenant: async (tenantId, fn) => {
      if (typeof tenantId !== "string" || tenantId.trim() === "") {
        throw new Error("tenantId must be a non-empty string; refusing to run unscoped");
      }
      await tx.query("SELECT set_config('app.tenant_id', $1, true)",
        [tenantId]);
      return fn(wrapTx(tx));
    },
    release: () => {},
  });
  const runInTx = (fn, tenantId = null) =>
    base.withClient((client) => client.transaction(async (tx) => {
      await setRole(tx);
      if (tenantId !== null) {
        await tx.query("SELECT set_config('app.tenant_id', $1, true)",
          [tenantId]);
      }
      return fn(wrapTx(tx));
    }));
  const assertTenant = (tenantId) => {
    if (typeof tenantId !== "string" || tenantId.trim() === "") {
      throw new Error("tenantId must be a non-empty string; refusing to run unscoped");
    }
  };
  return Object.freeze({
    role,
    describe: () => base.describe?.() ?? null,
    query: (text, params = []) => runInTx((tx) => tx.query(text, params)),
    transaction: (fn) => runInTx(fn),
    withTenant: async (tenantId, fn) => {
      assertTenant(tenantId);
      return runInTx(fn, tenantId);
    },
    withClient: (fn) => runInTx(fn),
    connect: async () => {
      // A checked-out role client is one open transaction: SET LOCAL
      // ROLE applies until release() commits it. Callers needing
      // rollback semantics use transaction() instead.
      const client = await base.connect();
      try {
        await client.query("BEGIN");
        await client.query(`SET LOCAL ROLE ${role}`);
      } catch (err) {
        await client.query("ROLLBACK").catch(() => {});
        client.release();
        throw err;
      }
      let released = false;
      return {
        query: (text, params = []) => client.query(text, params),
        execSql: async () => {
          throw new Error(
            `execSql is refused under runtime role ${role}; ` +
            `migrations run on the raw migrator connection`);
        },
        transaction: async () => {
          throw new Error(
            "role client already holds a transaction; use query() or adapter.transaction()");
        },
        withTenant: async (tenantId, fn) => {
          assertTenant(tenantId);
          await client.query(
            "SELECT set_config('app.tenant_id', $1, true)", [tenantId]);
          return fn(client);
        },
        release: () => {
          if (released) return;
          released = true;
          client.query("COMMIT").catch(() => {})
            .finally(() => client.release());
        },
      };
    },
    async healthCheck() {
      const started = Date.now();
      try {
        const { rows } = await runInTx((tx) => tx.query("SELECT 1 AS ok"));
        if (rows[0]?.ok !== 1) {
          return { ok: false, code: "DB_HEALTH_UNEXPECTED",
            error: "SELECT 1 under role returned an unexpected result" };
        }
        return { ok: true, latencyMs: Date.now() - started, role };
      } catch (err) {
        return { ok: false, code: err.code ?? "DB_HEALTH_FAILED",
          error: err.message, role };
      }
    },
    close: () => base.close(),
  });
}

/**
 * Wave 24/25/28 — tenant module adapter: the per-module routing
 * decision between the app path and the service path. Wave 28
 * applies it to snapshot modules too, whose whole-store hydrate
 * is plain query (service path, cross-tenant) while runtime
 * tenant writes are withTenant (app path).
 *
 * App-path modules (chosen in postgres-wiring.js
 * POSTGRES_APP_PATH_MODULES; Wave 25 audited every non-money
 * tenant module) have exactly two kinds of SQL in their
 * postgres-store:
 *  - tenant operations, always through db.withTenant(tenantId, fn)
 *    with a tenant_id filter in SQL (hydrate reads and every
 *    write-through mutation), and
 *  - platform operations through plain db.query (kill-switch
 *    load/flip, platform audit rows with tenant_id NULL,
 *    pre-context reads like learning's certificate-serial lookup),
 *    which their migrations make deny-all or read-only for
 *    main_app — those MUST stay on the BYPASSRLS service path.
 *    Audit is the one module whose service-only operations
 *    (retention purge, legal-hold set/release: UPDATE/DELETE are
 *    revoked from main_app) also arrive through withTenant, so
 *    tenant-persistence additionally routes those two store
 *    methods to a service-path store via routeServiceMethods
 *    below — the whole purge transaction stays atomic on
 *    main_service, never split statement-by-statement.
 *
 * So withTenant() routes to the app adapter (SET LOCAL ROLE
 * main_app + app.tenant_id, RLS binds every row) and refuses an
 * empty tenant context before any statement is issued, while
 * query()/transaction() — the platform surface — route to the
 * service adapter. The boundary is only sound for a module whose
 * store really splits SQL that way; postgres-wiring therefore
 * applies this adapter to the audited app-path list only, and the
 * fake-pool tests assert every app-path tenant-table statement was
 * issued under main_app with the right tenant context and every
 * kill-switch statement under main_service. A module whose store
 * issues tenant SQL through plain query() must NOT be added here.
 *
 * withClient/connect are refused: a checked-out client would blur
 * which role a statement runs under. close() is a no-op — the
 * wiring owns both underlying pools and closes them exactly once.
 */
export function createTenantModuleAdapter({
  module, serviceAdapter, appAdapter,
} = {}) {
  if (!module || typeof module !== "string") {
    throw new TypeError("createTenantModuleAdapter needs a module name");
  }
  if (!serviceAdapter?.query || !serviceAdapter?.transaction) {
    throw new TypeError(
      `tenant module adapter (${module}) needs a service adapter`);
  }
  if (!appAdapter?.withTenant) {
    throw new TypeError(
      `tenant module adapter (${module}) needs an app adapter ` +
      `(DATABASE_RUNTIME_ROLES=on); refusing to fake the app path ` +
      `on the service connection`);
  }
  return Object.freeze({
    module,
    tenantPath: APP_ROLE,
    platformPath: SERVICE_ROLE,
    describe: () => serviceAdapter.describe?.() ?? null,
    /** Platform/global surface only (kill switches) — service path. */
    query: (text, params = []) => serviceAdapter.query(text, params),
    transaction: (fn) => serviceAdapter.transaction(fn),
    /**
     * Tenant surface — app path. No tenant context, no statement:
     * refused here, before the pool is touched, never downgraded
     * to the service connection.
     */
    async withTenant(tenantId, fn) {
      if (typeof tenantId !== "string" || tenantId.trim() === "") {
        throw new Error(
          `tenant module adapter (${module}): tenantId must be a ` +
          `non-empty string; refusing to run ${module} tenant work ` +
          `without tenant context on either path`);
      }
      return appAdapter.withTenant(tenantId, fn);
    },
    withClient: async () => {
      throw new Error(
        `tenant module adapter (${module}): withClient is refused; ` +
        `use withTenant (app path) or query/transaction (service ` +
        `platform path) so the role is never ambiguous`);
    },
    connect: async () => {
      throw new Error(
        `tenant module adapter (${module}): connect is refused; ` +
        `use withTenant (app path) or query/transaction (service ` +
        `platform path) so the role is never ambiguous`);
    },
    healthCheck: () => serviceAdapter.healthCheck(),
    close: async () => {},
  });
}

/**
 * Wave 25 — method-level service routing for a tenant store whose
 * service-only operations share the withTenant surface with its
 * tenant operations (audit: purgePrefix + setLegalHold need
 * UPDATE/DELETE that the platform migration revokes from
 * main_app, while append/read are exactly what main_app is for).
 * The adapter above cannot tell those calls apart — both arrive
 * as withTenant(tenantId, fn) — and splitting a purge
 * transaction across connections would break its atomicity
 * (advisory lock + hold check + DELETE + anchor must commit
 * together). So tenant-persistence builds the store twice (app
 * adapter + service adapter) and this proxy dispatches the named
 * methods, whole, to the service store; everything else goes to
 * the app store. Roles off never constructs the proxy: the single
 * store on the login/service connection is the old behaviour.
 */
export function routeServiceMethods(appStore, serviceStore, methods) {
  if (!appStore || !serviceStore || !Array.isArray(methods) ||
      methods.length === 0) {
    throw new TypeError(
      "routeServiceMethods needs appStore, serviceStore and a " +
      "non-empty methods list");
  }
  const serviceMethods = new Set(methods);
  for (const method of serviceMethods) {
    if (typeof serviceStore[method] !== "function" ||
        typeof appStore[method] !== "function") {
      throw new TypeError(
        `routeServiceMethods: ${method} must exist on both stores`);
    }
  }
  return new Proxy(appStore, {
    get(target, prop) {
      const owner = serviceMethods.has(prop) ? serviceStore : target;
      const value = Reflect.get(owner, prop, owner);
      return typeof value === "function" ? value.bind(owner) : value;
    },
  });
}

/**
 * The honest readiness shape for platform/roles state. ok only when
 * the platform migration is applied (tracked), both roles have the
 * exact attributes, AND runtime role selection is on and was probed
 * at boot. Anything less names what is missing; green is never
 * forced by configuration alone.
 */
export function databaseRolesReadiness({ config, assessed, probed,
  separateServiceLogin = Boolean(config.serviceUrl),
  appPathModules = [], servicePathModules = [] }) {
  const reasons = [];
  if (!assessed?.ok) {
    if (assessed?.state === "unknown") {
      reasons.push(`platform state could not be read (${assessed.code})`);
    } else {
      if (!assessed?.app?.ok) reasons.push(`${APP_ROLE} missing or wrong attributes`);
      if (!assessed?.service?.ok) reasons.push(`${SERVICE_ROLE} missing or wrong attributes`);
      if (!Array.isArray(assessed?.platformApplied) ||
          assessed.platformApplied.length === 0) {
        reasons.push("platform migration not tracked as applied");
      }
    }
  }
  if (!config.runtimeRoles) {
    reasons.push(
      "DATABASE_RUNTIME_ROLES is off: queries run as the login " +
      "role, RLS depends on that login's attributes");
  } else if (!probed) {
    reasons.push("runtime roles on but boot probe did not pass");
  }
  const ok = reasons.length === 0;
  return {
    ok,
    platformMigration: {
      scope: PLATFORM_SCOPE,
      applyAtBoot: config.applyPlatformMigration,
      applied: assessed?.platformApplied ?? null,
    },
    runtimeRoles: {
      enabled: config.runtimeRoles,
      probed: Boolean(probed),
      serviceRole: SERVICE_ROLE,
      appRole: APP_ROLE,
      separateServiceLogin,
      // Wave 24/25/28 counted routing: app-path modules actually routed
      // (caller-injected ones excluded by the wiring), the rest
      // named as service-path. Roles off routes nothing.
      appPathModules: config.runtimeRoles ? [...appPathModules] : [],
      servicePathModules: [...servicePathModules],
      appPath: !config.runtimeRoles
        ? "not available (roles off); every module runs on the " +
          "login/service path"
        : appPathModules.length
          ? `app-path modules [${appPathModules.join(", ")}] tenant ` +
            `reads/writes via ${APP_ROLE} + app.tenant_id ` +
            `(platform/pre-context/purge/hydrate/kill-switch ops stay ${SERVICE_ROLE}); ` +
            `${servicePathModules.length} modules still on the ` +
            `service path (docs/db/APP-PATH-MODULES.md)`
          : "available via withAppTenant; no module routed " +
            "(app-path modules caller-injected or absent)",
    },
    roles: assessed
      ? { app: assessed.app, service: assessed.service } : null,
    ...(ok ? {} : { reason: reasons.join("; ") }),
  };
}

/** Join helper kept for callers building the migrations path. */
export const platformMigrationsDir = (rootDir) =>
  join(rootDir, "packages", "db", "migrations");
