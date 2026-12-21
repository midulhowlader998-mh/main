/**
 * Steps 51-55 profile host wiring (coordinator layer).
 *
 * The profile module (identity/profile/) passed QA + Security at
 * module level but nothing mounted it: the old identity profile
 * routes still served every field publicly, accepted avatarUrl in
 * the patch, and had no visibility/version/name-limit rules. This
 * module is the documented host side only — construction and port
 * adapters; topic module internals are not edited here.
 *
 * COORDINATOR MOUNTING (read before registering):
 *  - These routes REPLACE three old identity routes, same method +
 *    path: GET /api/v1/identity/profile, PATCH
 *    /api/v1/identity/profile, GET /api/v1/identity/profiles/:handle.
 *    Never mount both: the registry throws on duplicate method+path,
 *    and if the old table somehow registered first the old gaps stay
 *    live. Filter the identity route table with
 *    dropReplacedProfileRoutes() before registering, then register
 *    these routes (order inside the array matters: profile/preview
 *    precedes profiles/:handle).
 *  - Two paths are new: GET /api/v1/identity/profile/preview and
 *    GET /api/v1/identity/admin/profiles/:handle (permission
 *    platform.user.read; the app layer enforces the dotted gate and
 *    the handler re-checks it from deps.rbac / hasPlatformPermission,
 *    or from host-injected ctx.platformPermissions / ctx.permissions
 *    when no RBAC dep is given).
 *  - Answer-shape changes clients must absorb: the public view has
 *    no accountId and locale is private by default (was public);
 *    the owner view carries visibility/version/nameChanges and no
 *    email/phone/dateOfBirth (identity layer owns those — this layer
 *    never had them); PATCH requires expectedVersion and rejects
 *    avatarUrl and every non-allowlist field.
 *  - ctx.accountId / ctx.tenantId must come from the verified
 *    session only. The app layer does not authenticate public
 *    routes, so for members visibility on GET profiles/:handle the
 *    coordinator passes deps.resolveViewer(ctx) (session cookie ->
 *    { accountId, tenantId } | null); without it a signed-in viewer
 *    is anonymous here and members fields stay hidden (fail closed,
 *    never guessed). Body/query accountId/tenantId/isPlatformAdmin
 *    are never read.
 *  - Rate limits travel on each route as route.rateLimit. The
 *    handler enforces them itself (deps.enforceRateLimit if given,
 *    else deps.rateLimiter, else an in-process RateLimiter), so the
 *    buckets are real even before the coordinator wraps the routes;
 *    deps.rateLimit === false disables in-handler enforcement and
 *    leaves only the declaration — do not ship that. A limiter
 *    failure answers 503, never a silent pass.
 *  - Web screen mount is still the coordinator's: renderProfileCard
 *    / renderProfileEditForm / PROFILE_STRINGS are re-exported here
 *    for the web app; nothing in this file mounts them.
 *
 * deps contract (all optional except one store source):
 *   store        full ProfileStore port (wins)
 *   db           packages/db adapter ({ query, transaction }) ->
 *                PostgresProfileStore (migration 0009; the real path)
 *   identityRepo identity repository port -> repository adapter
 *                below (in-memory/dev mode; overlay state is
 *                in-process only, see its honest limit)
 *   identity     IdentityService (killSwitch source)
 *   killSwitch   { assertEnabled("module") } (wins over identity's)
 *   sharesTenant (viewerId, subjectId, tenantId) -> boolean; only
 *                literal true opens members fields
 *   tenant       TenantService-shaped { membershipRole } used to
 *                derive sharesTenant when the function is absent:
 *                both accounts must hold a role in that tenant
 *   avatarPort   { avatarFor(accountId) } (photo topic port, wins)
 *   photoUrl     (accountId) -> url string | { url } | null
 *   avatarService AvatarService-shaped { getAvatar(accountId) }
 *   rbac         { explain | can | effectivePermissions }
 *   hasPlatformPermission (accountId, code) -> boolean (wins)
 *   resolveViewer (ctx) -> { accountId, tenantId } | null
 *   enforceRateLimit (route, ctx) -> void (throws on limit)
 *   rateLimiter  { checkAsync | check } bucket counter
 *   rateLimit    false disables in-handler bucket enforcement
 *   config / now / newId / onProfileEvent: ProfileService options
 *
 * Fail-closed port rules: an absent sharesTenant hides members
 * fields; a throwing or truthy-like (anything but literal true)
 * answer hides them too. An absent photo port keeps the design's
 * legacy avatar_url fallback; a present port that throws or returns
 * a truthy non-URL yields avatarState "unavailable" with initials —
 * the raw value never reaches a screen. A malformed dep (present
 * but wrong shape) throws TypeError at construction instead of
 * silently degrading. Customers 0, revenue 0, pilot 0.
 */
import {
  ProfileService, PostgresProfileStore, profileRoutes,
} from "../modules/identity/profile/index.ts";
import { ProfileError } from "../modules/identity/profile/errors.ts";
import { HttpError } from "./errors.js";
import { RateLimiter } from "./rate-limit.js";

export {
  PROFILE_STRINGS, renderProfileCard, renderProfileEditForm,
} from "../modules/identity/profile/index.ts";

/** Old identity profile routes these routes replace (never both). */
export const PROFILE_REPLACED_ROUTE_KEYS = Object.freeze([
  "GET /api/v1/identity/profile",
  "PATCH /api/v1/identity/profile",
  "GET /api/v1/identity/profiles/:handle",
]);

/** Drop the replaced routes from a route table (e.g. identityRoutes). */
export function dropReplacedProfileRoutes(routes) {
  if (!Array.isArray(routes)) {
    throw new TypeError("dropReplacedProfileRoutes needs a routes array");
  }
  const replaced = new Set(PROFILE_REPLACED_ROUTE_KEYS);
  return routes.filter(
    (route) => !replaced.has(`${route?.method} ${route?.path}`));
}

const ACCOUNT_STATUSES = new Set(["pending_verification", "active", "closed"]);
const VERIFICATION_LEVELS = new Set(["none", "contact", "document", "enhanced"]);
const VISIBILITIES = new Set(["public", "members", "private"]);
const AUDIT_WINDOW_MAX = 10_000;

function requireFunction(value, name) {
  if (typeof value !== "function") {
    throw new TypeError(`createProfileWiring: deps.${name} must be a function`);
  }
  return value;
}

function accountView(account) {
  // Malformed account state fails closed (the service maps store
  // throws to a detail-free PROFILE_FAILED) instead of guessing a
  // status or verification level the identity layer never stated.
  if (!account || typeof account.id !== "string" || account.id === "" ||
      typeof account.handle !== "string" || account.handle === "" ||
      !ACCOUNT_STATUSES.has(account.status) ||
      !VERIFICATION_LEVELS.has(account.verificationLevel)) {
    throw new Error("identity repository returned a malformed account");
  }
  return {
    id: account.id,
    handle: account.handle,
    status: account.status,
    verificationLevel: account.verificationLevel,
  };
}

/**
 * Repository-mode ProfileStore over the identity repository port.
 * Base fields (displayName/bio/locale/avatarUrl) read and write
 * through the repository, so the identity layer and this layer see
 * one profile; visibility, version, name-change history, update
 * attempts and the audit window live in an in-process overlay
 * serialised behind one mutex (the repository port has no
 * transaction or extra columns to hold them).
 *
 * Honest limit: overlay state dies with the process and is not
 * shared across instances — after a restart an existing profile row
 * reads as version 1 with default visibility again. That is the
 * in-memory/dev mode only; PostgreSQL (migration 0009) is the real
 * path and the coordinator must use deps.db there.
 */
export function createRepositoryProfileStore(repo) {
  for (const method of ["findAccountById", "findAccountByHandle",
    "findProfile", "upsertProfile"]) {
    if (typeof repo?.[method] !== "function") {
      throw new TypeError(
        "createRepositoryProfileStore needs the identity repository port " +
        `(missing ${method})`);
    }
  }
  const overlay = new Map(); // accountId -> {visibility..., version, nameChangeAts, attempts}
  const audit = [];
  let queue = Promise.resolve();
  const serialised = (fn) => {
    const run = queue.then(fn, fn);
    queue = run.then(() => {}, () => {});
    return run;
  };
  const overlayFor = (accountId) => {
    let entry = overlay.get(accountId);
    if (!entry) {
      entry = {
        bioVisibility: "public",
        localeVisibility: "private",
        avatarVisibility: "public",
        version: null, // null = no overlay write yet; legacy row is 1
        nameChangeAts: [],
        attempts: [],
      };
      overlay.set(accountId, entry);
    }
    return entry;
  };
  async function snapshot(account) {
    const view = accountView(account);
    const row = await repo.findProfile(view.id);
    const entry = overlay.get(view.id);
    let profile = null;
    if (row !== undefined && row !== null) {
      if (typeof row.displayName !== "string" || typeof row.bio !== "string" ||
          (row.locale !== "bn" && row.locale !== "en")) {
        throw new Error("identity repository returned a malformed profile");
      }
      profile = {
        accountId: view.id,
        displayName: row.displayName,
        bio: row.bio,
        locale: row.locale,
        bioVisibility: entry?.bioVisibility ?? "public",
        localeVisibility: entry?.localeVisibility ?? "private",
        avatarVisibility: entry?.avatarVisibility ?? "public",
        version: entry?.version ?? 1,
        updatedAt: typeof row.updatedAt === "string" ? row.updatedAt : "",
        legacyAvatarUrl: row.avatarUrl ?? null,
      };
    } else if (entry?.version !== null && entry?.version !== undefined) {
      // Overlay says a profile was committed but the row is gone:
      // inconsistent host state, fail closed rather than invent one.
      throw new Error("profile overlay without a profile row");
    }
    return {
      account: view,
      profile,
      nameChangeAts: [...(entry?.nameChangeAts ?? [])],
    };
  }
  const recordAudit = (record) => {
    if (audit.some((row) => row.id === record.id)) {
      throw new ProfileError("PROFILE_FAILED", { reason: "id collision" });
    }
    audit.push({ ...record, changedFields: [...record.changedFields] });
    if (audit.length > AUDIT_WINDOW_MAX) {
      audit.splice(0, audit.length - AUDIT_WINDOW_MAX);
    }
  };
  return {
    mode: "repository",
    async findByAccountId(accountId) {
      const account = await repo.findAccountById(accountId);
      return account ? snapshot(account) : undefined;
    },
    async findByHandle(handle) {
      const account = await repo.findAccountByHandle(handle);
      return account ? snapshot(account) : undefined;
    },
    reserveAttempt(accountId, max, sinceMs, nowMs) {
      return serialised(() => {
        const entry = overlayFor(accountId);
        entry.attempts = entry.attempts.filter((at) => at >= sinceMs);
        if (entry.attempts.length >= max) return false;
        entry.attempts.push(nowMs);
        return true;
      });
    },
    commitUpdate(unit) {
      return serialised(async () => {
        const account = await repo.findAccountById(unit.accountId);
        if (!account) throw new ProfileError("PROFILE_NOT_FOUND");
        const view = accountView(account);
        if (view.status === "closed") {
          throw new ProfileError("ACCOUNT_CLOSED");
        }
        const before = await snapshot(account);
        const currentVersion = before.profile?.version ?? 0;
        if (currentVersion !== unit.expectedVersion) {
          throw new ProfileError("PROFILE_VERSION_CONFLICT", {
            currentVersion,
          });
        }
        const entry = overlayFor(unit.accountId);
        if (unit.nameChange) {
          const recent = entry.nameChangeAts
            .filter((at) => Date.parse(at) >= unit.nameLimit.sinceMs);
          if (recent.length >= unit.nameLimit.max) {
            throw new ProfileError("PROFILE_NAME_CHANGE_LIMITED");
          }
        }
        if (audit.some((row) => row.id === unit.audit.id)) {
          throw new ProfileError("PROFILE_FAILED", { reason: "id collision" });
        }
        for (const field of ["bioVisibility", "localeVisibility",
          "avatarVisibility"]) {
          if (!VISIBILITIES.has(unit.next[field])) {
            throw new ProfileError("PROFILE_FAILED");
          }
        }
        // Base fields through the repository; the legacy avatar
        // column is preserved untouched (photo topic owns it now).
        await repo.upsertProfile({
          accountId: unit.accountId,
          displayName: unit.next.displayName,
          bio: unit.next.bio,
          locale: unit.next.locale,
          avatarUrl: before.profile?.legacyAvatarUrl ?? null,
          updatedAt: unit.next.updatedAt,
        });
        entry.bioVisibility = unit.next.bioVisibility;
        entry.localeVisibility = unit.next.localeVisibility;
        entry.avatarVisibility = unit.next.avatarVisibility;
        entry.version = unit.next.version;
        if (unit.nameChange) entry.nameChangeAts.push(unit.nameChange.at);
        recordAudit(unit.audit);
        return snapshot(account);
      });
    },
    appendAudit(record) {
      return serialised(() => recordAudit(record));
    },
    async listAuditRecords(accountId) {
      return audit
        .filter((row) => row.accountId === accountId)
        .map((row) => ({ ...row, changedFields: [...row.changedFields] }));
    },
  };
}

function validateStore(store) {
  for (const method of ["findByAccountId", "findByHandle", "reserveAttempt",
    "commitUpdate", "appendAudit", "listAuditRecords"]) {
    if (typeof store?.[method] !== "function") {
      throw new TypeError(
        `createProfileWiring: deps.store must implement ProfileStore (missing ${method})`);
    }
  }
  return store;
}

/** sharesTenant port: only literal true opens members fields. */
function buildSharesTenant(deps) {
  if (deps.sharesTenant !== undefined) {
    const fn = requireFunction(deps.sharesTenant, "sharesTenant");
    return async (viewerId, subjectId, tenantId) => {
      try {
        return (await fn(viewerId, subjectId, tenantId)) === true;
      } catch {
        return false;
      }
    };
  }
  if (deps.tenant !== undefined) {
    if (typeof deps.tenant?.membershipRole !== "function") {
      throw new TypeError(
        "createProfileWiring: deps.tenant must provide membershipRole(tenantId, accountId)");
    }
    const tenant = deps.tenant;
    return async (viewerId, subjectId, tenantId) => {
      try {
        const [viewerRole, subjectRole] = await Promise.all([
          tenant.membershipRole(tenantId, viewerId),
          tenant.membershipRole(tenantId, subjectId),
        ]);
        return typeof viewerRole === "string" && viewerRole !== "" &&
          typeof subjectRole === "string" && subjectRole !== "";
      } catch {
        return false;
      }
    };
  }
  return undefined; // absent: service hides members fields
}

/**
 * Photo port adapter. Absent port -> undefined (design legacy
 * fallback). Present port: null/undefined answer = no photo
 * (initials, no legacy fallback); a string or { url } is validated
 * by the service; any other truthy value, or a throw, becomes
 * avatarState "unavailable" there — the raw value never leaks.
 */
function buildAvatarPort(deps) {
  if (deps.avatarPort !== undefined) {
    if (typeof deps.avatarPort?.avatarFor !== "function") {
      throw new TypeError(
        "createProfileWiring: deps.avatarPort must provide avatarFor(accountId)");
    }
    const port = deps.avatarPort;
    return { avatarFor: (accountId) => port.avatarFor(accountId) };
  }
  const photoFn = deps.photoUrl ?? deps.photoPort;
  if (photoFn !== undefined) {
    requireFunction(photoFn, "photoUrl");
    return {
      avatarFor: async (accountId) => {
        const result = await photoFn(accountId);
        if (result === null || result === undefined) return null;
        if (typeof result === "string") return { url: result };
        if (typeof result === "object" && "url" in result) {
          return { url: result.url };
        }
        return { url: result }; // truthy-like: service refuses it
      },
    };
  }
  if (deps.avatarService !== undefined) {
    if (typeof deps.avatarService?.getAvatar !== "function") {
      throw new TypeError(
        "createProfileWiring: deps.avatarService must provide getAvatar(accountId)");
    }
    const service = deps.avatarService;
    return {
      avatarFor: async (accountId) => {
        const result = await service.getAvatar(accountId);
        const avatar = result?.avatar;
        if (avatar === null || avatar === undefined) return null;
        const variants = Array.isArray(avatar.variants)
          ? avatar.variants.filter(
            (v) => typeof v?.url === "string" && v.url !== "")
          : [];
        if (!variants.length) {
          // A published photo with no usable URL (e.g. no public
          // base configured) is unavailable, not "no photo".
          return { url: undefined };
        }
        variants.sort((a, b) => (b.size ?? 0) - (a.size ?? 0));
        return { url: variants[0].url };
      },
    };
  }
  return undefined;
}

/** Admin re-check: authoritative dep wins; only literal true grants. */
function buildAdminCheck(deps) {
  if (deps.hasPlatformPermission !== undefined) {
    const fn = requireFunction(
      deps.hasPlatformPermission, "hasPlatformPermission");
    return async (accountId) => {
      try {
        return (await fn(accountId, "platform.user.read")) === true;
      } catch {
        return false;
      }
    };
  }
  if (deps.rbac !== undefined) {
    const rbac = deps.rbac;
    if (typeof rbac?.explain !== "function" &&
        typeof rbac?.can !== "function" &&
        typeof rbac?.effectivePermissions !== "function") {
      throw new TypeError(
        "createProfileWiring: deps.rbac must provide explain, can or effectivePermissions");
    }
    return async (accountId) => {
      try {
        if (typeof rbac.explain === "function") {
          const decision = await rbac.explain(
            accountId, "platform.user.read", { tenantId: null });
          return decision?.allowed === true;
        }
        if (typeof rbac.can === "function") {
          return (await rbac.can(
            accountId, "platform.user.read", { tenantId: null })) === true;
        }
        const granted = await rbac.effectivePermissions(
          accountId, { scope: "platform" });
        return Array.isArray(granted) && granted.includes("platform.user.read");
      } catch {
        return false;
      }
    };
  }
  return null; // fall back to host-injected ctx permission lists
}

const nonEmptyString = (value) =>
  typeof value === "string" && value !== "" ? value : undefined;

/**
 * Build the wired profile service + route table.
 * Returns { service, routes }; routes are
 * [{ method, path, permission, rateLimit, handler(ctx) }]
 * with handler(ctx) -> { status, body } (module errors throw with
 * status/code/messageBn for the server envelope, as identity
 * routes do).
 */
export function createProfileWiring(deps = {}) {
  if (!deps || typeof deps !== "object") {
    throw new TypeError("createProfileWiring needs a deps object");
  }
  const store = deps.store !== undefined
    ? validateStore(deps.store)
    : deps.db !== undefined
      ? new PostgresProfileStore(deps.db)
      : deps.identityRepo !== undefined
        ? createRepositoryProfileStore(deps.identityRepo)
        : (() => {
          throw new TypeError(
            "createProfileWiring needs one store source: deps.store, " +
            "deps.db (PostgreSQL) or deps.identityRepo");
        })();

  const killSwitch = deps.killSwitch ?? deps.identity?.killSwitch;
  if (killSwitch !== undefined &&
      typeof killSwitch?.assertEnabled !== "function") {
    throw new TypeError(
      "createProfileWiring: killSwitch must provide assertEnabled(flag)");
  }
  if (deps.resolveViewer !== undefined) {
    requireFunction(deps.resolveViewer, "resolveViewer");
  }
  if (deps.enforceRateLimit !== undefined) {
    requireFunction(deps.enforceRateLimit, "enforceRateLimit");
  }
  if (deps.rateLimiter !== undefined &&
      typeof deps.rateLimiter?.checkAsync !== "function" &&
      typeof deps.rateLimiter?.check !== "function") {
    throw new TypeError(
      "createProfileWiring: deps.rateLimiter must provide checkAsync or check");
  }

  const avatarPort = buildAvatarPort(deps);
  const sharesTenant = buildSharesTenant(deps);
  const service = new ProfileService({
    store,
    ...(avatarPort ? { avatarPort } : {}),
    ...(sharesTenant ? { sharesTenant } : {}),
    ...(killSwitch ? { killSwitch } : {}),
    ...(deps.onProfileEvent !== undefined
      ? { onProfileEvent: requireFunction(deps.onProfileEvent, "onProfileEvent") }
      : {}),
    ...(deps.config !== undefined ? { config: deps.config } : {}),
    ...(deps.now !== undefined
      ? { now: requireFunction(deps.now, "now") } : {}),
    ...(deps.newId !== undefined
      ? { newId: requireFunction(deps.newId, "newId") } : {}),
  });
  const isPlatformAdmin = buildAdminCheck(deps);
  const ownLimiter = deps.rateLimit === false || deps.enforceRateLimit ||
      deps.rateLimiter
    ? null
    : new RateLimiter({
      now: deps.now ? () => deps.now().getTime() : Date.now,
    });

  async function enforceBuckets(route, ctx, accountId) {
    if (deps.rateLimit === false) return;
    if (deps.enforceRateLimit) {
      await deps.enforceRateLimit(route, ctx);
      return;
    }
    const limiter = deps.rateLimiter ?? ownLimiter;
    for (const bucket of route.rateLimit?.buckets ?? []) {
      const value = bucket.key === "ip"
        ? (nonEmptyString(ctx.ip) ?? "unknown")
        : bucket.key === "account" ? accountId : undefined;
      if (!value) continue;
      let result;
      try {
        result = typeof limiter.checkAsync === "function"
          ? await limiter.checkAsync(
            `${route.method} ${route.path}:${bucket.key}:${value}`,
            { max: bucket.limit, windowMs: bucket.windowMs })
          : limiter.check(
            `${route.method} ${route.path}:${bucket.key}:${value}`,
            { max: bucket.limit, windowMs: bucket.windowMs });
      } catch {
        throw new HttpError(503, "RATE_LIMIT_UNAVAILABLE",
          "rate limiting is temporarily unavailable; try again later",
          "হার-সীমা যাচাই সাময়িকভাবে অনুপলব্ধ; কিছুক্ষণ পরে আবার চেষ্টা করুন");
      }
      if (!result || typeof result.allowed !== "boolean") {
        throw new HttpError(503, "RATE_LIMIT_UNAVAILABLE",
          "rate limiting is temporarily unavailable; try again later",
          "হার-সীমা যাচাই সাময়িকভাবে অনুপলব্ধ; কিছুক্ষণ পরে আবার চেষ্টা করুন");
      }
      if (!result.allowed) {
        const retryAfterSeconds = Math.max(
          1, Math.ceil((result.retryAfterMs ?? bucket.windowMs) / 1000));
        const err = new HttpError(429, "RATE_LIMITED",
          "too many requests; try again later",
          "অনেক বেশি অনুরোধ হয়েছে; কিছুক্ষণ পরে আবার চেষ্টা করুন",
          { retryAfterSeconds });
        err.headers = { "retry-after": String(retryAfterSeconds) };
        throw err;
      }
    }
  }

  /**
   * Session context only: ctx.accountId / ctx.tenantId as the app
   * layer verified them, filled from deps.resolveViewer when the
   * public route arrived unauthenticated. A resolver answer naming
   * a different account than the verified ctx is ignored whole.
   * Body/query identity claims are never read.
   */
  async function sessionContext(ctx) {
    let accountId = nonEmptyString(ctx?.accountId);
    let tenantId = nonEmptyString(ctx?.tenantId);
    if ((!accountId || !tenantId) && deps.resolveViewer) {
      try {
        const resolved = await deps.resolveViewer(ctx);
        const resolvedAccount = nonEmptyString(resolved?.accountId);
        if (resolvedAccount && (!accountId || resolvedAccount === accountId)) {
          accountId = accountId ?? resolvedAccount;
          tenantId = tenantId ?? nonEmptyString(resolved?.tenantId);
        }
      } catch {
        // Unresolvable session = anonymous/contextless, fail closed.
      }
    }
    return { accountId, tenantId };
  }

  const routes = profileRoutes(service).map((route) => ({
    method: route.method,
    path: route.path,
    permission: route.permission,
    rateLimit: route.rateLimit,
    handler: async (ctx = {}) => {
      const { accountId, tenantId } = await sessionContext(ctx);
      await enforceBuckets(route, ctx, accountId);
      let platformPermissions = [];
      if (route.permission === "platform.user.read" && accountId) {
        const granted = isPlatformAdmin
          ? await isPlatformAdmin(accountId)
          : (Array.isArray(ctx.platformPermissions) &&
              ctx.platformPermissions.includes("platform.user.read")) ||
            (Array.isArray(ctx.permissions) &&
              ctx.permissions.includes("platform.user.read"));
        platformPermissions = granted ? ["platform.user.read"] : [];
      }
      return route.handler({
        params: ctx.params ?? {},
        body: ctx.body,
        accountId,
        tenantId: tenantId ?? null,
        platformPermissions,
        requestId: ctx.requestId,
      });
    },
  }));

  return { service, routes };
}
