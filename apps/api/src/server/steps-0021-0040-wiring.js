/**
 * Steps 21-25 / 31-35 / 36-40 shared wiring (coordinator layer).
 *
 * The three topic layers were finished code-level but nothing mounted
 * them: password recovery still ran the identity core's sequential
 * consume, the permission matrix had no routes (and the old
 * GET /rbac/matrix served the platform grid to any signed-in caller),
 * and POST /api/v1/tenants still ran the non-atomic
 * TenantService.createTenant. This module is the documented host
 * side of those layers — construction sites and store adapters only;
 * topic module internals are not edited here.
 *
 * Password recovery (21-25): PasswordRecoveryService needs a store
 * port whose completeRecoveryReset is ONE atomic step. Two adapters:
 *  - PostgreSQL (database mode): one transaction over the identity
 *    tables + migration 0008 (password history, recovery audit
 *    outbox). The completed-reset audit row is written inside that
 *    transaction; every other outcome's audit event is inserted by
 *    the audit sink below. Requires identity migration 0008 applied
 *    — without it consume fails honestly (500, token unspent because
 *    the transaction rolls back), never a fake success.
 *  - Repository (in-memory / caller-injected repo): the same steps
 *    serialised behind one mutex over the identity repository port,
 *    with password history and the audit window held in this process
 *    (bounded, counted). Honest limit: the repository port has no
 *    rollback, so a mid-completion throw after the token spend
 *    cannot un-spend it — the in-memory repository's steps do not
 *    throw for a validated account, but this adapter does not claim
 *    transactional atomicity the port cannot give. Durable history /
 *    audit in this mode needs the caller to inject
 *    identityDeps.passwordRecovery.store.
 * Mail: enqueueRecoveryMail delegates to identity.requestRecovery,
 * which only queues the intent (candidate -> delivered promotion and
 * the unknown-email no-send stay inside identity's mail job). The
 * guard in the recovery layer runs BEFORE that enqueue, so a
 * suppressed request queues nothing and the live link survives.
 * configured mirrors whether identity actually has a mailer.
 *
 * Permission matrix (31-35): PermissionMatrixService + the
 * effective-permission cache over the wired RbacService. The cache
 * backs the dotted-permission checker (fingerprint + matrix version
 * re-checked on every serve, so a revocation can never be served
 * stale); denial reasons still come from rbac.explain. Audit events
 * from both rbac and the matrix feed cache invalidation. The
 * PostgreSQL matrix store (migration 0006) is NOT integrated: the
 * matrix service is synchronous with an in-process version map and
 * exposes no store port, so cross-instance version sharing stays
 * blocked on a service-level port — wiring a side-channel
 * bumpAndRecord after each cell edit would let the two version
 * counters diverge and could report failure after the edit landed.
 *
 * Tenant creation (36-40): TenantCreationService over the tenant
 * repository, with MemoryTenantCreationStore in repository mode and
 * PostgresTenantCreationStore (service-path adapter: the
 * account-scoped creation tables are fail-closed for the app role)
 * in database mode. accountEligible is identity.hasAccount (exists
 * and not closed; the reason never reaches the caller). The tenant
 * kill switch is the same instance TenantService reads, so the
 * existing kill-switch route governs creation too.
 */
import { randomUUID } from "node:crypto";
import { PasswordRecoveryService } from
  "../modules/identity/password-recovery/index.ts";
import {
  PermissionMatrixService, EffectivePermissionCache,
  createPermissionMatrixRoutes,
} from "../modules/rbac/permission-matrix/index.js";
import {
  TenantCreationService, MemoryTenantCreationStore,
  PostgresTenantCreationStore, tenantCreationRoutes,
} from "../modules/tenant/creation/index.ts";

export { createPermissionMatrixRoutes, tenantCreationRoutes };

const isoOrUndefined = (value) => value === null || value === undefined
  ? undefined
  : value instanceof Date ? value.toISOString()
    : new Date(value).toISOString();

/** Bounded in-process audit window for repository-mode recovery. */
export class RecoveryAuditWindow {
  constructor(maxEntries = 10_000) {
    if (!Number.isInteger(maxEntries) || maxEntries < 1) {
      throw new TypeError("recovery audit window size must be a positive integer");
    }
    this.maxEntries = maxEntries;
    this.events = [];
    this.dropped = 0;
  }
  record(event) {
    this.events.push({ ...event });
    const overflow = this.events.length - this.maxEntries;
    if (overflow > 0) {
      this.events.splice(0, overflow);
      this.dropped += overflow;
    }
  }
  snapshot() {
    return {
      retained: this.events.length,
      maxEntries: this.maxEntries,
      dropped: this.dropped,
      durable: false,
    };
  }
}

/**
 * Repository-mode recovery store. History is newest-first hashes
 * EXCLUDING the current password hash (the service checks current +
 * history up to its configured depth, so at most depth-1 = 4 rows
 * are ever read; the map trims to that).
 */
export function createRepositoryRecoveryStore({ repo, identity = null } = {}) {
  if (!repo || typeof repo.findRecoveryTokenByHash !== "function" ||
      typeof repo.findAccountById !== "function" ||
      typeof repo.consumeRecoveryToken !== "function") {
    throw new TypeError(
      "createRepositoryRecoveryStore needs the identity repository port");
  }
  const history = new Map(); // accountId -> [hash, ...] newest first
  let queue = Promise.resolve();
  const serialised = (fn) => {
    const run = queue.then(fn, fn);
    queue = run.then(() => {}, () => {});
    return run;
  };
  return {
    mode: "repository",
    async findRecoveryTokenByHash(tokenHash) {
      const token = await repo.findRecoveryTokenByHash(tokenHash);
      if (!token) return undefined;
      return {
        accountId: token.accountId,
        tokenHash: token.tokenHash,
        state: token.state,
        expiresAt: token.expiresAt,
        usedAt: token.usedAt,
        invalidatedAt: token.invalidatedAt,
      };
    },
    async findAccountForRecovery(accountId) {
      const account = await repo.findAccountById(accountId);
      if (!account) return undefined;
      return {
        accountId: account.id,
        email: account.email,
        handle: account.handle,
        status: account.status,
        recentPasswordHashes: [
          account.passwordHash,
          ...(history.get(accountId) ?? []),
        ],
      };
    },
    completeRecoveryReset(input) {
      return serialised(async () => {
        const { tokenHash, accountId, newPasswordHash,
          passwordHistoryDepth, nowIso } = input;
        // Re-verify binding + account state inside the serialised
        // section (design 2.4): state may have moved since the
        // service read it.
        const token = await repo.findRecoveryTokenByHash(tokenHash);
        if (!token || token.accountId !== accountId) {
          return { completed: false, revokedSessionCount: 0 };
        }
        const account = await repo.findAccountById(accountId);
        if (!account || account.status === "closed") {
          return { completed: false, revokedSessionCount: 0 };
        }
        const consumed = await repo.consumeRecoveryToken(tokenHash, nowIso);
        if (!consumed || consumed.accountId !== accountId) {
          return { completed: false, revokedSessionCount: 0 };
        }
        const oldHash = account.passwordHash;
        await repo.updatePasswordHash(accountId, newPasswordHash, nowIso);
        const prior = (history.get(accountId) ?? [])
          .filter((hash) => hash !== oldHash);
        history.set(accountId,
          [oldHash, ...prior].slice(0, Math.max(0, passwordHistoryDepth - 1)));
        await repo.invalidateRecoveryTokens(accountId, nowIso);
        // Session-event hook fires through the identity service when
        // available (reason "recovery"); the count is the repo's.
        const revokedSessionCount = identity &&
            typeof identity.revokeAllSessions === "function"
          ? await identity.revokeAllSessions(accountId, null, "recovery")
          : await repo.revokeAllSessions(accountId, nowIso, null);
        await repo.revokeAllTrustedDevices(accountId, nowIso);
        await repo.invalidateMfaChallenges(accountId, nowIso);
        await repo.clearLoginFailures(accountId, nowIso);
        await repo.markEmailVerified(accountId, nowIso);
        return { completed: true, revokedSessionCount };
      });
    },
  };
}

/**
 * PostgreSQL recovery store: completeRecoveryReset is one
 * transaction (token spend is the conditional UPDATE gate; the
 * account row lock serialises against candidate promotion and
 * trusted-device pruning, which take the same lock).
 */
export function createPostgresRecoveryStore(db) {
  if (!db || typeof db.query !== "function" ||
      typeof db.transaction !== "function") {
    throw new TypeError(
      "createPostgresRecoveryStore needs a packages/db adapter " +
      "({ query, transaction })");
  }
  return {
    mode: "postgres",
    async findRecoveryTokenByHash(tokenHash) {
      const { rows } = await db.query(
        "SELECT account_id, token_hash, state, expires_at, used_at, " +
          "invalidated_at FROM identity_recovery_tokens WHERE token_hash = $1",
        [tokenHash]);
      if (!rows.length) return undefined;
      const r = rows[0];
      return {
        accountId: r.account_id,
        tokenHash: r.token_hash,
        state: r.state,
        expiresAt: isoOrUndefined(r.expires_at),
        usedAt: isoOrUndefined(r.used_at),
        invalidatedAt: isoOrUndefined(r.invalidated_at),
      };
    },
    async findAccountForRecovery(accountId) {
      const { rows } = await db.query(
        "SELECT id, email, handle, status, password_hash " +
          "FROM identity_accounts WHERE id = $1",
        [accountId]);
      if (!rows.length) return undefined;
      const account = rows[0];
      // Current hash first, then newest history: the service checks
      // at most its depth (<= 5) including current.
      const history = await db.query(
        "SELECT password_hash FROM identity_password_history " +
          "WHERE account_id = $1 ORDER BY seq DESC LIMIT 4",
        [accountId]);
      return {
        accountId: account.id,
        email: account.email,
        handle: account.handle,
        status: account.status,
        recentPasswordHashes: [
          account.password_hash,
          ...history.rows.map((r) => r.password_hash),
        ],
      };
    },
    async completeRecoveryReset(input) {
      const { tokenHash, accountId, newPasswordHash,
        passwordHistoryDepth, nowIso } = input;
      return db.transaction(async (tx) => {
        const { rows: accounts } = await tx.query(
          "SELECT id, status, password_hash FROM identity_accounts " +
            "WHERE id = $1 FOR UPDATE",
          [accountId]);
        if (!accounts.length || accounts[0].status === "closed") {
          return { completed: false, revokedSessionCount: 0 };
        }
        const oldHash = accounts[0].password_hash;
        const spent = await tx.query(
          "UPDATE identity_recovery_tokens SET used_at = $3 " +
            "WHERE token_hash = $1 AND account_id = $2 " +
            "AND used_at IS NULL AND invalidated_at IS NULL " +
            "AND expires_at > $3 RETURNING id",
          [tokenHash, accountId, nowIso]);
        if (!spent.rows.length) {
          return { completed: false, revokedSessionCount: 0 };
        }
        await tx.query(
          "INSERT INTO identity_password_history " +
            "(id, account_id, password_hash) VALUES ($1, $2, $3) " +
            "ON CONFLICT (account_id, password_hash) DO NOTHING",
          [randomUUID(), accountId, oldHash]);
        await tx.query(
          "UPDATE identity_accounts SET password_hash = $2, " +
            "email_verified = true, " +
            "status = CASE WHEN status = 'pending_verification' " +
            "THEN 'active' ELSE status END, " +
            "verification_level = CASE WHEN verification_level = 'none' " +
            "THEN 'contact' ELSE verification_level END, " +
            "failed_login_attempts = 0, locked_until = NULL, " +
            "lockout_level = 0, last_failed_login_at = NULL, " +
            "updated_at = $3 WHERE id = $1",
          [accountId, newPasswordHash, nowIso]);
        // Keep depth-1 history rows (current hash is the depth-th
        // checked value); depth 1 keeps none.
        await tx.query(
          "DELETE FROM identity_password_history WHERE account_id = $1 " +
            "AND seq NOT IN (SELECT seq FROM identity_password_history " +
            "WHERE account_id = $1 ORDER BY seq DESC LIMIT $2)",
          [accountId, Math.max(0, passwordHistoryDepth - 1)]);
        await tx.query(
          "UPDATE identity_recovery_tokens SET invalidated_at = $2 " +
            "WHERE account_id = $1 AND used_at IS NULL " +
            "AND invalidated_at IS NULL",
          [accountId, nowIso]);
        const revoked = await tx.query(
          "UPDATE identity_sessions " +
            "SET revoked_at = GREATEST($2::timestamptz, created_at) " +
            "WHERE account_id = $1 AND revoked_at IS NULL RETURNING id",
          [accountId, nowIso]);
        await tx.query(
          "UPDATE identity_trusted_devices " +
            "SET revoked_at = GREATEST($2::timestamptz, created_at) " +
            "WHERE account_id = $1 AND revoked_at IS NULL",
          [accountId, nowIso]);
        await tx.query(
          "UPDATE identity_mfa_challenges SET invalidated_at = $2 " +
            "WHERE account_id = $1 AND used_at IS NULL " +
            "AND invalidated_at IS NULL",
          [accountId, nowIso]);
        // Audit outbox row in the same transaction (design 2.4):
        // a completed reset always states its revoked-session count.
        await tx.query(
          "INSERT INTO identity_recovery_events " +
            "(id, account_id, outcome, revoked_session_count) " +
            "VALUES ($1, $2, 'completed', $3)",
          [randomUUID(), accountId, revoked.rows.length]);
        return { completed: true, revokedSessionCount: revoked.rows.length };
      });
    },
    /** Durable audit sink for every non-completed outcome. */
    async recordAuditEvent(event) {
      await db.query(
        "INSERT INTO identity_recovery_events " +
          "(id, account_id, outcome, email_hash, ip_hash) " +
          "VALUES ($1, $2, $3, $4, $5)",
        [randomUUID(), event.accountId ?? null, event.outcome,
          event.emailHash ?? null, event.ipHash ?? null]);
    },
  };
}

/**
 * Build the wired password-recovery service.
 *
 * deps (identityDeps.passwordRecovery, all optional):
 *   store           caller store port (wins over both adapters)
 *   mailProvider    caller RecoveryMailProvider (wins)
 *   config          partial PasswordRecoveryConfig
 *   auditHashSecret stable host secret (>= 32 chars)
 *   onAuditEvent    extra sink, called for every outcome
 *   onAuditEventError
 * Host inputs: identity, identityRepo, db (database mode only),
 * mailerConfigured (identity actually has a mailer),
 * sendPasswordChangedNotice (null when no provider can send it —
 * the notice then honestly reports "failed"), now, logger.
 */
export function buildPasswordRecovery({
  identity, identityRepo, db = null, mailerConfigured = false,
  sendPasswordChangedNotice = null, options = {}, now = null,
  logger = null,
} = {}) {
  if (!identity || typeof identity.requestRecovery !== "function") {
    throw new TypeError("buildPasswordRecovery needs the identity service");
  }
  const store = options.store ??
    (db ? createPostgresRecoveryStore(db)
      : createRepositoryRecoveryStore({ repo: identityRepo, identity }));
  const auditWindow = store.mode === "postgres"
    ? null : new RecoveryAuditWindow();
  const mailProvider = options.mailProvider ?? {
    configured: mailerConfigured === true,
    // Queue intent only: identity's mail job creates the candidate
    // token, mails it, and promotes on provider acceptance; unknown
    // or closed accounts queue a job that sends nothing.
    enqueueRecoveryMail: async (email) => {
      await identity.requestRecovery(email);
    },
    enqueuePasswordChangedNotice: async (email) => {
      if (typeof sendPasswordChangedNotice !== "function") {
        throw new Error(
          "no password-changed notice sender is wired for this mailer");
      }
      await sendPasswordChangedNotice(email);
    },
  };
  const service = new PasswordRecoveryService({
    store,
    mailProvider,
    ...(options.config ? { config: options.config } : {}),
    ...(options.auditHashSecret !== undefined
      ? { auditHashSecret: options.auditHashSecret } : {}),
    isEnabled: () => identity.killSwitch?.isEnabled("recovery") ?? true,
    onAuditEvent: async (event) => {
      // Durable first: PostgreSQL events table (completed already
      // landed in the completion transaction), else the bounded
      // in-process window. A sink failure surfaces through
      // onAuditEventError and never changes the answer.
      if (store.mode === "postgres" && event.outcome !== "completed" &&
          typeof store.recordAuditEvent === "function") {
        await store.recordAuditEvent(event);
      } else if (auditWindow) {
        auditWindow.record(event);
      }
      if (typeof options.onAuditEvent === "function") {
        await options.onAuditEvent(event);
      }
    },
    onAuditEventError: options.onAuditEventError ??
      ((error, event) =>
        logger?.error?.(`recovery audit sink failed (${event.outcome})`, error)),
    ...(now ? { now } : {}),
  });
  return {
    service,
    store,
    audit: auditWindow
      ? { mode: "in-process-window", snapshot: () => auditWindow.snapshot() }
      : { mode: "postgres", snapshot: () => ({ durable: true }) },
  };
}

/**
 * Permission matrix + effective-permission cache over the wired
 * RbacService, with audit-driven invalidation bound both ways.
 * options (rbacDeps.permissionMatrix): onAudit (extra sink; a throw
 * fails the matrix change/export closed, per the service contract),
 * auditLogMaxEntries, cacheTtlMs, cacheMaxEntries.
 */
export function buildPermissionMatrix({ rbac, options = {}, now = null } = {}) {
  if (!rbac?.store || typeof rbac.effectivePermissions !== "function") {
    throw new TypeError("buildPermissionMatrix needs the wired RbacService");
  }
  const nowMs = now ? () => now().getTime() : undefined;
  let cache = null;
  const service = new PermissionMatrixService({
    rbac,
    ...(nowMs ? { now: nowMs } : {}),
    ...(options.auditLogMaxEntries !== undefined
      ? { auditLogMaxEntries: options.auditLogMaxEntries } : {}),
    onAudit: (event) => {
      cache?.handleAuditEvent(event);
      if (typeof options.onAudit === "function") options.onAudit(event);
    },
  });
  cache = new EffectivePermissionCache({
    rbac,
    matrixService: service,
    ...(nowMs ? { now: nowMs } : {}),
    ...(options.cacheTtlMs !== undefined ? { ttlMs: options.cacheTtlMs } : {}),
    ...(options.cacheMaxEntries !== undefined
      ? { maxEntries: options.cacheMaxEntries } : {}),
  });
  // RBAC audit stream -> cache invalidation, chaining any sink the
  // caller / postgres wiring already installed. The rbac hook is a
  // fail-closed gate that runs BEFORE the mutation commits; dropping
  // cache entries early is safe (the fingerprint re-check is the
  // correctness mechanism), and if the prior sink throws the
  // mutation aborts with the cache untouched.
  const priorOnAudit = typeof rbac.onAudit === "function" ? rbac.onAudit : null;
  rbac.onAudit = (event) => {
    if (priorOnAudit) priorOnAudit(event);
    cache.handleAuditEvent(event);
  };
  return { service, cache, handle: createPermissionMatrixRoutes(service) };
}

/**
 * Dotted-permission checker backed by the effective-permission
 * cache for catalog scopes (platform.* / tenant.*). A cache hit can
 * only grant what the fingerprint+version check just proved fresh;
 * every denial (and every non-catalog scope) falls through to
 * rbac.explain so the 403 reason stays exact. A cache failure also
 * falls through to explain — the authoritative check — never to a
 * grant.
 */
export function matrixCachePermissionChecker({ rbac, cache, logger = null }) {
  return async ({ accountId, permission, tenantId }) => {
    const scope = permission.startsWith("platform.") ? "platform"
      : permission.startsWith("tenant.") ? "tenant" : null;
    if (scope && accountId) {
      try {
        const { permissions } = cache.get(accountId, {
          scope,
          tenantId: scope === "tenant" ? tenantId ?? null : null,
        });
        if (permissions.includes(permission)) {
          return { allowed: true, reason: "granted" };
        }
      } catch (err) {
        logger?.error?.(
          `permission cache failed for ${permission}; ` +
          "falling back to the authoritative check", err);
      }
    }
    const decision = rbac.explain(accountId, permission,
      { tenantId: tenantId ?? null });
    return { allowed: decision?.allowed === true, reason: decision?.reason };
  };
}

/**
 * Tenant creation service. options (tenantDeps.creation): store
 * (caller store port wins), config, accountEligible (wins over the
 * identity default), onCreationEvent. Tenant config/plan limits the
 * caller gave TenantService are reused so the two services cannot
 * disagree about quotas.
 */
export function buildTenantCreation({
  tenant, tenantRepo, identity, db = null, tenantConfig = {},
  planLimits = undefined, options = {}, now = null,
} = {}) {
  if (!tenant?.killSwitch || !tenantRepo) {
    throw new TypeError(
      "buildTenantCreation needs the tenant service and repository");
  }
  const store = options.store ??
    (db ? new PostgresTenantCreationStore(db)
      : new MemoryTenantCreationStore(tenantRepo));
  const config = {
    ...(tenantConfig.maxTenantsPerAccount !== undefined
      ? { maxTenantsPerAccount: tenantConfig.maxTenantsPerAccount } : {}),
    ...(tenantConfig.defaultMaxMembers !== undefined
      ? { defaultMaxMembers: tenantConfig.defaultMaxMembers } : {}),
    ...(tenantConfig.maxMembersCeiling !== undefined
      ? { maxMembersCeiling: tenantConfig.maxMembersCeiling } : {}),
    ...(options.config ?? {}),
  };
  const service = new TenantCreationService({
    repo: tenantRepo,
    store,
    accountEligible: options.accountEligible ??
      ((accountId) => identity.hasAccount(accountId)),
    ...(planLimits ? { planLimits } : {}),
    killSwitch: tenant.killSwitch,
    ...(options.onCreationEvent
      ? { onCreationEvent: options.onCreationEvent } : {}),
    ...(Object.keys(config).length ? { config } : {}),
    ...(now ? { now } : {}),
  });
  return { service, store, routes: tenantCreationRoutes(service) };
}
