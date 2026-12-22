/**
 * Steps 666-690 — developer analytics / theme
 * templates / plugin templates / security scan /
 * license verification shared wiring (coordinator
 * merge; all five teams finished with no collision in
 * their own files, module tests 39+32+36+31+33 =
 * 171/171 counted by the coordinator).
 *
 * Spec paths translate to /api/v1: developer analytics
 * 9, theme templates 19, plugin templates 21, security
 * scan 13, license verification 14 — 76 operations,
 * each exactly once; catalog stays 49 (developer
 * already discovered, no phantom module name), router
 * 2536 -> 2612. Exact and parameter-pattern collisions
 * against the live surface were counted and are zero,
 * and internal collisions are zero too, so no family
 * needed a prefix. Internal literal segments
 * (analytics overview/apps/breakdown/export, theme
 * screen/categories/sites/admin, plugin templates/
 * installations/screen, security scans/appeals/rules/
 * submissions/screen, license declarations/
 * publish-gate/screen/conflicts) mount before
 * :slug/:id/:appSlug/:declarationId segments so a
 * literal is never captured as an id or slug. No
 * DELETE route exists in this cycle — every removal
 * is a state change (yank, disable, withdraw, revoke);
 * nothing is hard-deleted.
 *
 * Gates (existing catalog codes only, no new RBAC
 * code; gate necessary not sufficient, each module
 * re-checks its own table per request): all five
 * tenant surfaces use tenant.resource.read. Staff
 * grant absent = denied: no tenant user is an
 * analytics reviewer, system actor, theme/plugin/
 * license reviewer, security reviewer/operator or
 * super admin by claim — analytics event recording
 * and audit/stats, theme/plugin review and yank,
 * plugin writes/audit/stats, scan appeal decisions
 * and audit/stats, license conflict work and
 * audit/stats all refuse tenant users, so nothing
 * self-approves, self-publishes or self-verifies.
 *
 * Actor role derives from the session-bound tenant
 * membership, re-read per request (wiring.js):
 * privileged members (owner/admin/staff/teacher) act
 * as developer on the analytics, security-scan and
 * license surfaces, and path-derived on the template
 * surfaces — theme_developer/plugin_developer on the
 * template family, site_owner on the sites/
 * installations family (membership-gated, like the
 * earlier theme/plugin surfaces). Every other member
 * carries no role on these five surfaces and is
 * refused. Age band and age class come from the
 * child-safety store per request (adult/minor/unknown
 * and child/teen/adult/unknown); unknown age is never
 * proven adult and no adult, money or ops claim in
 * body or query reaches a module as authority (each
 * route factory overwrites tenant/actor from the host
 * context, and the modules reject claim fields).
 *
 * Ports: none of the five modules exposes an audit
 * sink port (each keeps an internal append-only
 * audit), so auditChain is false everywhere, honestly
 * declared.
 *
 * Honestly unbound by default (blocked, never fake
 * success): analytics usage/install/revenue source
 * ports (every source unavailable with null numbers
 * and no series, never zero; sync answers honest 503
 * SOURCE_UNBOUND; small groups under k=5 stay
 * suppressed with complementary suppression); theme
 * entitlement verifier and materialization port (a
 * paid template previews as entitlement pending and
 * apply answers honest 503 ENTITLEMENT_UNBOUND with
 * the assignment left empty; every assignment and
 * preview reports live:false); plugin handlers and
 * host API (invoke answers honest 503
 * HANDLER_UNBOUND, the installation stays enabled and
 * the failed call is ledgered, never a fake run);
 * security scanner port (rules only, scannerMode
 * "rules_only" declared, no antivirus/ML and no CVE
 * dependency check claimed; a critical finding blocks
 * the publish gate and a secret value never returns);
 * license verification port (a declaration stays
 * pending_verification, verify answers honest 503
 * VERIFICATION_PORT_UNBOUND and the publish gate
 * stays closed, never verified by claim). Every JSON
 * answer from this file carries portsBound.
 */
import { HttpError } from "./errors.js";
import {
  DeveloperAnalyticsService,
  createDeveloperAnalyticsRoutes,
  DEVELOPER_ANALYTICS_ROUTES,
} from "../modules/developer/developer-analytics/index.js";
import {
  ThemeTemplateService, createThemeTemplateRoutes,
  THEME_TEMPLATE_ROUTES,
} from "../modules/developer/theme-templates/index.js";
import {
  PluginTemplatesService,
  createPluginTemplatesRoutes,
  PLUGIN_TEMPLATES_ROUTES,
} from "../modules/developer/plugin-templates/index.js";
import {
  SecurityScanService, createSecurityScanRoutes,
  SECURITY_SCAN_ROUTES,
} from "../modules/developer/security-scan/index.js";
import {
  LicenseVerificationService,
  createLicenseVerificationRoutes,
  LICENSE_VERIFICATION_ROUTES,
} from "../modules/developer/license-verification/index.js";
import { migrationHttpError } from "./wiring-steps-0181-0185.js";

export { DEVELOPER_ANALYTICS_ROUTES, THEME_TEMPLATE_ROUTES,
  PLUGIN_TEMPLATES_ROUTES, SECURITY_SCAN_ROUTES,
  LICENSE_VERIFICATION_ROUTES };

function translate(spec) {
  const [method, specPath] = spec.split(" ");
  let livePath = specPath.startsWith("/api/")
    ? specPath.replace(/^\/api\//, "/api/v1/")
    : `/api/v1${specPath}`;
  livePath = livePath
    .replace(/\{([A-Za-z]+)\}/g, ":$1")
    .replace(/:([A-Za-z]+)/g, ":$1");
  return { method, specPath, livePath };
}

function permissionsFor(specs) {
  return Object.freeze(Object.fromEntries(specs.map((spec) => {
    const { method, livePath } = translate(spec);
    return [`${method} ${livePath}`, "tenant.resource.read"];
  })));
}

export const DEVELOPER_ANALYTICS_ROUTE_PERMISSIONS =
  permissionsFor(DEVELOPER_ANALYTICS_ROUTES);
export const THEME_TEMPLATE_ROUTE_PERMISSIONS =
  permissionsFor(THEME_TEMPLATE_ROUTES);
export const PLUGIN_TEMPLATES_ROUTE_PERMISSIONS =
  permissionsFor(PLUGIN_TEMPLATES_ROUTES);
export const SECURITY_SCAN_ROUTE_PERMISSIONS =
  permissionsFor(SECURITY_SCAN_ROUTES);
export const LICENSE_VERIFICATION_ROUTE_PERMISSIONS =
  permissionsFor(LICENSE_VERIFICATION_ROUTES);

function buildWiring({ deps, createService, createRoutes,
  specs, permissions, portsBound }) {
  const service = deps.service ?? createService(deps);
  const handle = createRoutes(service);
  const delegate = async (ctx, method, specPath) => {
    const path = specPath
      .replace(/\{([A-Za-z]+)\}/g,
        (_m, name) => encodeURIComponent(ctx.params?.[name] ?? ""))
      .replace(/:([A-Za-z]+)/g,
        (_m, name) => encodeURIComponent(ctx.params?.[name] ?? ""));
    const { role: _r, tenantId: _t, ownerId: _o, accountId: _a,
      actorId: _ai, adultVerified: _av, ageBand: _ab,
      ageClass: _ac, audience: _au, isBot: _ib, scopeId: _sc,
      guardianConsent: _gc, isPlatformAdmin: _ipa,
      isAdmin: _ia, isOps: _io, isReviewer: _ir,
      isAdult: _iad, isMinor: _im, ageRestricted: _ar,
      staffGrant: _sg, developerSlug: _ds,
      ...query } = ctx.query ?? {};
    const cleanQuery = { ...query,
      locale: ctx.query?.locale === "en" ? "en" : "bn" };
    if (!ctx?.accountId)
      throw new HttpError(401, "UNAUTHENTICATED",
        "authentication required", "প্রথমে লগইন করতে হবে");
    const actor = typeof deps.resolveActor === "function"
      ? await deps.resolveActor(ctx)
      : { accountId: ctx.accountId, tenantId: ctx.tenantId ?? null,
          role: "member", ageBand: "unknown", ageClass: "unknown",
          audience: "unknown", guardianConsent: false };
    if (!actor?.tenantId)
      throw new HttpError(403, "TENANT_REQUIRED",
        "bind a tenant context before using this section",
        "এই অংশ ব্যবহারের আগে প্রতিষ্ঠানের প্রসঙ্গ বেছে নিন",
        { reason: "tenant_required" });
    // Idempotency only via its header, client IP only
    // host-resolved; no other header reaches a module.
    const idempotencyKey = ctx.headers?.["idempotency-key"] ??
      ctx.headers?.["Idempotency-Key"];
    const ageBand = ["adult", "minor", "unknown"]
      .includes(actor.ageBand) ? actor.ageBand : "unknown";
    const ageClass = ["child", "teen", "adult", "unknown"]
      .includes(actor.ageClass) ? actor.ageClass : "unknown";
    const res = await handle({ method, path,
      body: { ...(ctx.body ?? {}) }, query: cleanQuery,
      headers: {
        ...(typeof idempotencyKey === "string"
          ? { "idempotency-key": idempotencyKey } : {}),
      },
      ip: typeof ctx.ip === "string" && ctx.ip ? ctx.ip : null,
      subject: { subjectId: ctx.accountId, ageBand },
      actor: { tenantId: actor.tenantId,
        accountId: ctx.accountId, actorId: ctx.accountId,
        role: actor.role ?? "member",
        // Staff grant is never bound here: reviewer/
        // security/system/super-admin power cannot be
        // claimed by a tenant user.
        staffGrant: false,
        audience: actor.audience === "adult" ? "adult" : "unknown",
        ageBand,
        ageClass,
        guardianConsent: actor.guardianConsent === true,
        accountSuspended: actor.accountSuspended === true,
        ...(typeof actor.developerSlug === "string" &&
            actor.developerSlug
          ? { developerSlug: actor.developerSlug } : {}),
        ...(typeof actor.scopeId === "string" && actor.scopeId
          ? { scopeId: actor.scopeId } : {}) } });
    if (res.status >= 400 && res.body?.error && !res.body?.data) {
      const err = res.body.error;
      if (err && typeof err === "object") {
        if (err.messages && !err.message)
          err.message = { ...err.messages };
        if (err.detail !== undefined && err.details === undefined)
          err.details = err.detail;
      }
      throw migrationHttpError(res);
    }
    const headers = res.headers ? { ...res.headers } : undefined;
    if (res.body && typeof res.body === "object" &&
        !("html" in res.body)) {
      const wrapped = "data" in res.body ? res.body
        : { data: res.body };
      return { status: res.status, headers,
        body: { ...wrapped, portsBound } };
    }
    return { status: res.status, headers, body: res.body };
  };
  // Static segments before :slug/:id segments, segment
  // by segment, stable within each class, so
  // theme-templates/sites (and screen/categories/admin)
  // is never captured as a slug.
  const literalFirst = (a, b) => {
    const A = translate(a).livePath.split("/");
    const B = translate(b).livePath.split("/");
    for (let i = 0; i < Math.min(A.length, B.length); i++) {
      const pa = A[i].startsWith(":");
      const pb = B[i].startsWith(":");
      if (pa !== pb) return pa ? 1 : -1;
    }
    return 0;
  };
  const ordered = [...specs].sort(literalFirst);
  const routes = ordered.map((spec) => {
    const { method, specPath, livePath } = translate(spec);
    return { method, path: livePath,
      permission: permissions[`${method} ${livePath}`],
      handler: (ctx) => delegate(ctx, method, specPath) };
  });
  return { routes, service, portsBound };
}

const optsOf = (deps) => {
  const { service: _s, resolveActor: _r, ...opts } = deps;
  return opts;
};

export function createDeveloperAnalyticsWiring(deps = {}) {
  const sourcePorts = deps.sourcePorts
    ?? deps.service?.sourcePorts ?? {};
  const boundSource = (name) =>
    typeof sourcePorts[name] === "function";
  return buildWiring({ deps,
    createService: (d) =>
      new DeveloperAnalyticsService(optsOf(d)),
    createRoutes: createDeveloperAnalyticsRoutes,
    specs: DEVELOPER_ANALYTICS_ROUTES,
    permissions: DEVELOPER_ANALYTICS_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      usageSource: boundSource("usage"),
      installSource: boundSource("install"),
      revenueSource: boundSource("revenue"),
      // Analytics-reviewer/system/super-admin grant
      // absent = denied; unbound sources stay
      // unavailable with null numbers, never zero, and
      // small groups under k=5 stay suppressed.
      analyticsReviewer: false,
      system: false,
      superAdmin: false,
      staffGrant: false,
      internalAudit: true,
      auditChain: false,
    }) });
}

export function createThemeTemplateWiring(deps = {}) {
  return buildWiring({ deps,
    createService: (d) => new ThemeTemplateService(optsOf(d)),
    createRoutes: createThemeTemplateRoutes,
    specs: THEME_TEMPLATE_ROUTES,
    permissions: THEME_TEMPLATE_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      entitlementVerifier: typeof (deps.entitlementVerifier
        ?? deps.service?.entitlementVerifier) === "function",
      // No materialization port exists in the module:
      // an applied assignment is a record only and
      // live stays false everywhere.
      materializationPort: false,
      // Reviewer/super-admin grant absent = denied;
      // paid entitlement stays pending and apply stays
      // honestly unbound.
      reviewer: false,
      superAdmin: false,
      internalAudit: true,
      auditChain: false,
    }) });
}

export function createPluginTemplatesWiring(deps = {}) {
  const handlers = deps.handlers ?? deps.service?.handlers ?? {};
  const hostApi = deps.hostApi ?? deps.service?.hostApi ?? {};
  const anyFn = (obj) => Boolean(obj) &&
    Object.values(obj).some((v) => typeof v === "function");
  return buildWiring({ deps,
    createService: (d) => new PluginTemplatesService(optsOf(d)),
    createRoutes: createPluginTemplatesRoutes,
    specs: PLUGIN_TEMPLATES_ROUTES,
    permissions: PLUGIN_TEMPLATES_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      handlers: anyFn(handlers),
      hostApi: anyFn(hostApi),
      // Reviewer/security-operator/super-admin grant
      // absent = denied; invoke stays honest
      // HANDLER_UNBOUND with no handler registered.
      reviewer: false,
      securityOperator: false,
      superAdmin: false,
      internalAudit: true,
      auditChain: false,
    }) });
}

export function createSecurityScanWiring(deps = {}) {
  const scanner = deps.scanner ?? deps.service?.scanner;
  const scannerBound = Boolean(scanner &&
    typeof scanner.scan === "function");
  return buildWiring({ deps,
    createService: (d) => new SecurityScanService(optsOf(d)),
    createRoutes: createSecurityScanRoutes,
    specs: SECURITY_SCAN_ROUTES,
    permissions: SECURITY_SCAN_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      scanner: scannerBound,
      scannerMode: scannerBound
        ? "rules_plus_scanner" : "rules_only",
      // No antivirus/ML and no CVE dependency check is
      // claimed; a critical finding blocks publish.
      antivirus: false,
      dependencyVulnerabilityCheck: false,
      // Security-reviewer/super-admin grant absent =
      // denied; appeal decisions refuse developers.
      securityReviewer: false,
      superAdmin: false,
      internalAudit: true,
      auditChain: false,
    }) });
}

export function createLicenseVerificationWiring(deps = {}) {
  const port = deps.verificationPort
    ?? deps.service?.verificationPort;
  return buildWiring({ deps,
    createService: (d) =>
      new LicenseVerificationService(optsOf(d)),
    createRoutes: createLicenseVerificationRoutes,
    specs: LICENSE_VERIFICATION_ROUTES,
    permissions: LICENSE_VERIFICATION_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      verificationPort: Boolean(port &&
        typeof port.verify === "function"),
      // Reviewer/super-admin grant absent = denied; a
      // declaration stays pending_verification and the
      // publish gate stays closed without the port.
      reviewer: false,
      superAdmin: false,
      internalAudit: true,
      auditChain: false,
    }) });
}
