/**
 * Steps 41-45 subdomain host wiring (coordinator layer).
 *
 * The subdomain module (modules/domains/subdomain) passed QA +
 * Security at code level, but nothing mounted it: the live slug
 * routes in infra-wiring.js still call DomainsService
 * claimSlug/renameSlug/releaseSlug/checkSlug/suggestSlugs, which
 * trust the input tenantId and have no service-level authorization,
 * idempotency, rate budget or host binding. This module is the host
 * side of that layer — construction, route wrapping and the
 * request-host guard only; module internals are not edited here.
 *
 * COORDINATOR MOUNTING CONTRACT (read before mounting):
 * 1. Mount `routes` INSTEAD OF the old slug handlers on the same
 *    paths — never both. The router rejects duplicate
 *    method+path at registration, so the old handlers must be
 *    removed from infra-wiring.js first. Exact conflicts are in
 *    REPLACED_SLUG_ROUTES below. The ops ban routes
 *    (POST /api/v1/domains/slug/ban[/lift]) and the custom-domain
 *    routes stay on DomainsService; they are not replaced.
 *    GET /api/v1/domains/slug/settings is new: if mounted through
 *    infra-wiring's mount(), add
 *    "GET /api/v1/domains/slug/settings": "tenant.profile.read"
 *    to INFRA_ROUTE_PERMISSIONS or mount() throws on gate drift.
 * 2. No other live path may call DomainsService slug methods
 *    (claimSlug/renameSlug/releaseSlug/checkSlug/suggestSlugs/
 *    getTenantSlug) once this is mounted, or authorization and
 *    rate budgets are bypassable. Known wrapper:
 *    remaining-snapshot-write-through.js lists claimSlug/
 *    releaseSlug/renameSlug for snapshot persistence — in memory
 *    mode this layer writes the SAME DomainsStore slugs map, so
 *    snapshots still see the truth, but the wrapped methods must
 *    not stay reachable as a request path.
 * 3. Cache headers: every handler returns
 *    headers {"cache-control": "private, no-store", vary: "Host"}
 *    and thrown HttpErrors carry the same in err.headers (which
 *    app.js already applies). app.js does NOT apply result.headers
 *    on success today — the coordinator must merge result.headers
 *    into sendJson extraHeaders, for these routes and for every
 *    tenant-host page, or one tenant's page can be shared-cached
 *    under another host. Until then the header is declared, not
 *    applied; do not claim otherwise.
 * 4. Global host binding: call resolveHost(ctx) early for every
 *    request (not only slug routes). It classifies the Host header
 *    and throws TENANT_HOST_MISMATCH (403) when the session tenant
 *    differs from the host tenant. Root/system hosts never create
 *    a tenant context from a session alone. Session cookies stay
 *    host-only (__Host-, no Domain attribute) — this layer never
 *    directs a Domain cookie.
 * 5. PostgreSQL mode: pass `db` as the SERVICE-ROLE adapter
 *    (cross-tenant slug reads are required). On an RLS tenant
 *    connection the store fails closed, never leaks. Migration
 *    domains 0003 must be applied first; without it mutations fail
 *    honestly, never fake-succeed.
 *
 * Honest limits: no real domain, wildcard DNS or TLS exists in this
 * environment, so dnsState stays root_domain_not_configured /
 * wildcard_dns_unproven and servableViaDns stays false until the
 * owner proves DNS+TLS and the coordinator sets wildcardDnsProven.
 * The per-IP bucket below is in-process (multi-instance multiplies
 * it); the app-level slug bucket in rate-limit.js and the service
 * actor+tenant budgets sit alongside it. Customers 0, revenue 0,
 * pilot 0.
 */
import {
  SubdomainService, subdomainRoutes, SubdomainError,
  SUBDOMAIN_ERROR_STATUS, ERROR_MESSAGES,
  MemorySubdomainStore, PostgresSubdomainStore, createReservedChecker,
} from "../modules/domains/subdomain/index.js";
import { HttpError } from "./errors.js";

/** Old infra-wiring slug handlers these routes replace, 1:1. */
export const REPLACED_SLUG_ROUTES = Object.freeze([
  "GET /api/v1/domains/slug/check",
  "GET /api/v1/domains/slug/suggestions",
  "GET /api/v1/domains/slug",
  "POST /api/v1/domains/slug",
  "PATCH /api/v1/domains/slug",
  "DELETE /api/v1/domains/slug",
]);

const HOST_HEADERS = Object.freeze({
  "cache-control": "private, no-store",
  vary: "Host",
});

const DEFAULT_IP_LIMITS = Object.freeze({
  checkMax: 300, // availability/suggestions per IP per window
  checkWindowMs: 60 * 60 * 1000,
  mutationMax: 60, // claim/rename/release per IP per window
  mutationWindowMs: 60 * 60 * 1000,
  maxKeys: 10_000,
});

/**
 * Bounded in-process fixed-window per-IP bucket (the design's
 * host-IP defence against multi-account enumeration; the service
 * actor+tenant budgets are the primary limit). A full map of
 * unexpired keys denies new keys rather than growing without
 * bound. Honest limit: per-process, so N instances multiply it.
 */
export class IpBucket {
  constructor(limits, nowMs) {
    this.limits = limits;
    this.nowMs = nowMs;
    this.buckets = new Map(); // key -> {count, resetAt}
  }

  /** Returns {allowed, retryAfterSeconds}. */
  hit(kind, ip) {
    const max = kind === "check" ? this.limits.checkMax
      : this.limits.mutationMax;
    const windowMs = kind === "check" ? this.limits.checkWindowMs
      : this.limits.mutationWindowMs;
    const now = this.nowMs();
    const key = `${kind}:${typeof ip === "string" && ip ? ip : "unknown"}`;
    let entry = this.buckets.get(key);
    if (entry && entry.resetAt <= now) {
      this.buckets.delete(key);
      entry = undefined;
    }
    if (!entry) {
      if (this.buckets.size >= this.limits.maxKeys) {
        for (const [k, v] of this.buckets) {
          if (v.resetAt <= now) this.buckets.delete(k);
        }
      }
      if (this.buckets.size >= this.limits.maxKeys) {
        return { allowed: false, retryAfterSeconds: 60 };
      }
      entry = { count: 0, resetAt: now + windowMs };
      this.buckets.set(key, entry);
    }
    entry.count += 1;
    if (entry.count > max) {
      return {
        allowed: false,
        retryAfterSeconds: Math.max(1,
          Math.ceil((entry.resetAt - now) / 1000)),
      };
    }
    return { allowed: true, retryAfterSeconds: 0 };
  }
}

function lowerHeaders(headers) {
  const out = {};
  if (headers && typeof headers === "object") {
    for (const [k, v] of Object.entries(headers)) {
      out[String(k).toLowerCase()] = v;
    }
  }
  return out;
}

/** Map a SubdomainError to the server HttpError envelope shape. */
export function subdomainHttpError(err) {
  if (!(err instanceof SubdomainError)) return err;
  const status = SUBDOMAIN_ERROR_STATUS[err.code] ?? 500;
  const message = ERROR_MESSAGES[err.code] ??
    { en: "request could not be completed", bn: "অনুরোধটি সম্পন্ন করা যায়নি" };
  const details = {};
  if (typeof err.details?.field === "string") {
    details.field = err.details.field;
  }
  let retryAfterSeconds = null;
  if (Number.isFinite(err.details?.retryAfterMs)) {
    retryAfterSeconds = Math.max(1,
      Math.ceil(err.details.retryAfterMs / 1000));
    details.retryAfterSeconds = retryAfterSeconds;
  }
  const httpErr = new HttpError(status, err.code, message.en, message.bn,
    Object.keys(details).length ? details : undefined);
  httpErr.headers = {
    ...HOST_HEADERS,
    ...(retryAfterSeconds
      ? { "retry-after": String(retryAfterSeconds) } : {}),
  };
  return httpErr;
}

/**
 * Build the wired subdomain service + routes.
 *
 * deps:
 *   authorize       REQUIRED port ({actorAccountId, tenantId,
 *                   action}) -> exactly true. No port, construction
 *                   fails (fail closed, per design).
 *   reservedChecker optional 46-50 contract port; defaults to the
 *                   adapter over the existing reserved rules plus
 *                   ops-added dynamicReserved names from `domains`.
 *                   Explicit null is refused, not defaulted.
 *   domains         existing DomainsService, when available: its
 *                   store (shared slug truth), killSwitch and
 *                   rootDomain are reused unless overridden.
 *   store           explicit SubdomainStore (wins; ambiguous with
 *                   `db` -> TypeError).
 *   db              packages/db SERVICE-ROLE adapter ->
 *                   PostgresSubdomainStore (migration 0003 first).
 *   rootDomain      platform root (default domains.rootDomain).
 *   systemPanels    exact system panel labels (default []).
 *   trustForwardedHost  default false; only true behind a trusted
 *                   proxy that overwrites X-Forwarded-Host.
 *   allowLocalhostRoot / wildcardDnsProven  default false; the
 *                   latter only after real wildcard DNS+TLS proof.
 *   killSwitch      default domains.killSwitch.
 *   config          partial service config (budgets/caps).
 *   auditHook       onEvent sink; a throw is reported by the
 *                   service as auditHookDelivered:false, never a
 *                   fake success.
 *   ipRateLimit     false to disable, or partial limits object.
 *   hostEnforcement "strict" (default) refuses slug management on
 *                   invalid/unknown/gone/foreign hosts when a root
 *                   domain is configured; "mismatch-only" keeps
 *                   only the session/host mismatch refusal (for a
 *                   migration window — weaker, coordinator's call).
 *   now             clock, () -> Date.
 *
 * Returns { service, routes, resolveHost, hostHeaders, store,
 *           replacedRoutes } where routes are
 * {method, path, permission, handler(ctx) -> {status, body,
 * headers}} and domain failures throw HttpError (the server
 * convention app.js turns into the error envelope).
 */
export function createSubdomainWiring(deps = {}) {
  const {
    authorize,
    domains = null,
    rootDomain = domains?.rootDomain ?? null,
    systemPanels = [],
    trustForwardedHost = false,
    allowLocalhostRoot = false,
    wildcardDnsProven = false,
    killSwitch = domains?.killSwitch ?? null,
    config = {},
    auditHook = null,
    ipRateLimit = {},
    hostEnforcement = "strict",
    now = () => new Date(),
  } = deps;
  if (typeof authorize !== "function") {
    throw new TypeError(
      "createSubdomainWiring requires an authorize port (fail closed)");
  }
  if (deps.reservedChecker === null) {
    throw new TypeError(
      "reservedChecker must be a function or omitted (fail closed)");
  }
  if (deps.store && deps.db) {
    throw new TypeError(
      "createSubdomainWiring: pass store or db, not both");
  }
  if (auditHook !== null && typeof auditHook !== "function") {
    throw new TypeError("auditHook must be a function");
  }
  if (!["strict", "mismatch-only"].includes(hostEnforcement)) {
    throw new TypeError(`unknown hostEnforcement: ${hostEnforcement}`);
  }

  const reservedChecker = deps.reservedChecker ?? createReservedChecker(
    () => (domains?.store?.dynamicReserved
      ? [...domains.store.dynamicReserved.keys()] : []));
  const store = deps.store ?? (deps.db
    ? new PostgresSubdomainStore(deps.db)
    : new MemorySubdomainStore(domains?.store));

  const service = new SubdomainService({
    store,
    authorize,
    reservedChecker,
    killSwitch,
    rootDomain,
    allowLocalhostRoot: allowLocalhostRoot === true,
    systemPanels,
    trustForwardedHost: trustForwardedHost === true,
    wildcardDnsProven: wildcardDnsProven === true,
    config,
    now,
    onEvent: auditHook,
  });

  const ipBucket = ipRateLimit === false ? null
    : new IpBucket({ ...DEFAULT_IP_LIMITS, ...ipRateLimit },
      () => now().getTime());
  for (const [key, value] of Object.entries(ipBucket?.limits ?? {})) {
    if (!Number.isInteger(value) || value < 1) {
      throw new TypeError(`ipRateLimit.${key} must be a positive integer`);
    }
  }

  /**
   * Classify the request host and bind the session to it.
   * ctx: {headers, tenantId?, sessionTenantId?}. Throws HttpError
   * TENANT_HOST_MISMATCH on a session/host tenant mismatch; the
   * returned context carries kind/servable/tenantId/dnsState and
   * the cache/cookie directives. Root/system hosts return
   * tenantId null — a session alone never creates tenant context.
   */
  async function resolveHost(ctx = {}) {
    const headers = lowerHeaders(ctx.headers);
    try {
      return await service.resolveRequestHost(
        { host: headers.host, forwardedHost: headers["x-forwarded-host"] },
        { sessionTenantId: ctx.sessionTenantId ?? ctx.tenantId ?? null });
    } catch (err) {
      throw subdomainHttpError(err);
    }
  }

  const hostHeaders = () => ({ ...HOST_HEADERS });

  const bucketKind = (route) => {
    if (route.path.endsWith("/check") ||
        route.path.endsWith("/suggestions")) return "check";
    if (["POST", "PATCH", "DELETE"].includes(route.method)) {
      return "mutation";
    }
    return null;
  };

  const routes = subdomainRoutes(service).map((route) => ({
    method: route.method,
    path: route.path,
    permission: route.permission,
    handler: async (ctx = {}) => {
      // Host binding first: a forged/mismatched host never reaches
      // the service. not_configured/disabled contexts still allow
      // management (no root domain yet / resolution kill-switched);
      // the service's own authorization and budgets still apply,
      // and dnsState in the body stays honest.
      const hostContext = await resolveHost(ctx);
      if (hostEnforcement === "strict" &&
          ["invalid_host", "not_found", "gone"].includes(hostContext.kind)) {
        const err = hostContext.kind === "invalid_host"
          ? new HttpError(400, "INVALID_HOST",
            "the request host is not valid",
            "অনুরোধের হোস্ট ঠিকানা বৈধ নয়")
          : new HttpError(404, "HOST_NOT_FOUND",
            "this address does not exist",
            "এই ঠিকানাটি নেই");
        err.headers = { ...HOST_HEADERS };
        throw err;
      }
      const kind = bucketKind(route);
      if (kind && ipBucket) {
        const verdict = ipBucket.hit(kind, ctx.ip);
        if (!verdict.allowed) {
          const message = ERROR_MESSAGES.SUBDOMAIN_RATE_LIMITED;
          const err = new HttpError(429, "SUBDOMAIN_RATE_LIMITED",
            message.en, message.bn,
            { retryAfterSeconds: verdict.retryAfterSeconds });
          err.headers = {
            ...HOST_HEADERS,
            "retry-after": String(verdict.retryAfterSeconds),
          };
          throw err;
        }
      }
      try {
        const result = await route.handler({
          ...ctx,
          tenantId: ctx.tenantId ?? ctx.sessionTenantId ?? null,
          headers: lowerHeaders(ctx.headers),
        });
        // A reserved base never yields lookalike suggestions
        // (wallet -> wallet-school): impersonation-adjacent names
        // are not offered, even when a suffixed variant would
        // technically pass the claim gate. Authorization and the
        // check budget already ran inside the handler.
        if (route.path.endsWith("/suggestions") &&
            Array.isArray(result?.body?.suggestions) &&
            result.body.suggestions.length > 0) {
          const base = String(ctx.query?.base ?? "").trim().toLowerCase();
          const verdict = await reservedChecker(
            { name: base, context: "subdomain" }).catch(() => null);
          if (!verdict || verdict.reserved) {
            return { ...result, body: { suggestions: [] },
              headers: { ...HOST_HEADERS } };
          }
        }
        return { ...result, headers: { ...HOST_HEADERS } };
      } catch (err) {
        throw subdomainHttpError(err);
      }
    },
  }));

  return {
    service,
    routes,
    resolveHost,
    hostHeaders,
    store,
    replacedRoutes: REPLACED_SLUG_ROUTES,
  };
}
