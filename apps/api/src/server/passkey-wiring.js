/**
 * Steps 16-20 passkey (WebAuthn) shared wiring — the coordinator
 * layer from docs/architecture/steps-0016-0020-passkey-design.md
 * section 7. The passkey core (modules/identity/passkey) registers
 * no routes itself; this module constructs it and mounts its six
 * routes on the server. Topic module internals are not edited here.
 *
 * Config (design 7.1): WEBAUTHN_RP_ID / WEBAUTHN_RP_NAME /
 * WEBAUTHN_ORIGINS from the environment (server.js passes
 * passkey: { env }), or identityDeps.passkey { config | env } from
 * the caller. All three absent = passkey honestly off: the routes
 * stay mounted (so the route table and OpenAPI tell the truth) and
 * answer 503 MODULE_DISABLED with details.reason "not_configured" —
 * never fabricated options. Partial or invalid config throws at
 * boot (parsePasskeyConfig), never a silent half-configured RP.
 * The RP id is never derived from the Host header (design 2.1).
 * Configured RP origins join the server's CORS allowlist: they are
 * the exact web origins allowed to run ceremonies, and the app
 * layer's Origin/CSRF check must let them through to the handlers
 * below, which re-check the Origin header exactly (design 7.3).
 *
 * Storage: PostgreSQL adapter (migration identity 0007) only when
 * the identity repository itself came from postgres wiring — the
 * same no-split-databases rule as steps 21-40 — else the in-memory
 * repository, unless the caller injects identityDeps.passkey.repo.
 * In-memory credentials/challenges die with the process; readiness
 * persistence already says so, and persistent:true with a
 * configured passkey but no durable repo refuses to boot.
 *
 * Session issuance (design 7.4): a proven passkey authentication
 * goes through identity.issueSessionForVerifiedAccount — the same
 * issueSession path as password login (failure counts cleared,
 * session cap/pruning, fresh trusted-device token, login audit
 * event, step-up stamp at issue). No separate TOTP is demanded
 * (UV is mandatory in the core, design 2.4) and a password lock
 * does not block passkey entry. A session cookie presented with
 * the login is revoked on success, exactly like password login
 * (fixation defence, login design 2.6).
 *
 * Error honesty: every passkey failure leaves as the bare generic
 * PASSKEY_FAILED (401) — the core's internal reason rides only the
 * audit event and is stripped here (design 2.4/7.3). The owner's
 * own-state signals keep their shape: MFA_REQUIRED
 * (step_up_required) and VALIDATION_ERROR limit_reached.
 *
 * Audit (design 2.8/7.2): the onPasskeyEvent hook binds to the
 * audit module under the same condition as login audit (caller
 * injects auditDeps service + chain tenantId); a caller-supplied
 * identityDeps.passkey.onPasskeyEvent wins. Unbound, no audit
 * storage is claimed — app.passkey.auditBound says so.
 *
 * Real device/browser WebAuthn, a real RP domain and live
 * PostgreSQL application of migration 0007 are NOT proven by this
 * wiring (design section 6); tests use the core's software
 * test-authenticator over real HTTP in in-memory mode.
 */
import { HttpError } from "./errors.js";
import {
  PasskeyService, InMemoryPasskeyRepository, PostgresPasskeyRepository,
  parsePasskeyConfig, validatePasskeyConfig,
} from "../modules/identity/passkey/index.ts";

const HOUR_MS = 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;

/**
 * Declared per-route buckets, enforced by the wiring's declared
 * limiter on top of the server's global/strict-auth/account
 * buckets (every POST /api/v1/auth/* already sits in the strict
 * auth IP bucket). Host-chosen numbers, like steps 31-35: the
 * design assigns the duty (register options ip+account hourly,
 * login options an IP bucket like login) but no figures.
 */
export const PASSKEY_RATE_LIMITS = Object.freeze({
  "POST /api/v1/auth/passkey/register/options": { buckets: [
    { key: "ip", limit: 30, windowMs: HOUR_MS },
    { key: "account", limit: 20, windowMs: HOUR_MS },
  ] },
  "POST /api/v1/auth/passkey/register/verify": { buckets: [
    { key: "ip", limit: 30, windowMs: HOUR_MS },
    { key: "account", limit: 20, windowMs: HOUR_MS },
  ] },
  // Public challenge minting: IP bucket only, like login — no
  // email/account bucket an attacker could fill against a victim.
  "POST /api/v1/auth/passkey/login/options": { buckets: [
    { key: "ip", limit: 30, windowMs: 15 * MINUTE_MS },
  ] },
  "POST /api/v1/auth/passkey/login/verify": { buckets: [
    { key: "ip", limit: 30, windowMs: 15 * MINUTE_MS },
  ] },
  "GET /api/v1/auth/passkeys": { buckets: [
    { key: "ip", limit: 120, windowMs: MINUTE_MS },
    { key: "account", limit: 120, windowMs: MINUTE_MS },
  ] },
  "DELETE /api/v1/auth/passkeys/:id": { buckets: [
    { key: "ip", limit: 60, windowMs: HOUR_MS },
    { key: "account", limit: 60, windowMs: HOUR_MS },
  ] },
});

const PASSKEY_AUDIT_OUTCOMES = Object.freeze({
  passkey_registered: "success",
  passkey_authenticated: "success",
  passkey_revoked: "success",
  passkey_registration_failed: "failure",
  passkey_authentication_failed: "failure",
  passkey_revoke_failed: "failure",
  passkey_clone_suspected: "denied",
});

/**
 * Map the passkey audit hook onto the audit module's append(),
 * under the same condition as the login-audit binding (per-tenant
 * chain, designated tenantId). The event carries outcome, account,
 * row id, sanitized label and the internal reason class only —
 * never challenge, credential id, public key, origin or email —
 * and none is added here. Append failures throw: the core routes
 * them to onPasskeyEventError and the answer is unchanged.
 */
export function createPasskeyAuditHook({ service, tenantId } = {}) {
  if (!service || typeof service.append !== "function") {
    throw new TypeError("createPasskeyAuditHook requires an audit service with append()");
  }
  if (typeof tenantId !== "string" || tenantId === "") {
    throw new TypeError("createPasskeyAuditHook requires the audit chain tenantId");
  }
  return (event) => {
    const outcome = PASSKEY_AUDIT_OUTCOMES[event?.outcome];
    if (!outcome) {
      throw new Error(`unknown passkey event outcome: ${event?.outcome}`);
    }
    const accountId = typeof event.accountId === "string" && event.accountId !== ""
      ? event.accountId : null;
    return service.append({
      tenantId,
      actorId: accountId ?? "unknown",
      actorType: accountId ? "user" : "system",
      action: "identity.passkey",
      resourceType: "passkey",
      resourceId: typeof event.passkeyId === "string" ? event.passkeyId : accountId,
      outcome,
      metadata: {
        passkeyOutcome: event.outcome,
        ...(typeof event.reason === "string" ? { reason: event.reason } : {}),
        ...(typeof event.label === "string" ? { label: event.label } : {}),
      },
    });
  };
}

/**
 * Resolve passkey config: caller config object wins, then caller
 * env, then the top-level { env } bundle (server.js). Returns null
 * when honestly unconfigured; partial/invalid throws (boot fails
 * loud, design 7.1).
 */
export function resolvePasskeyConfig({ options = {}, envBundle = null } = {}) {
  if (options.config !== undefined && options.config !== null) {
    return validatePasskeyConfig(options.config);
  }
  if (options.env !== undefined && options.env !== null) {
    return parsePasskeyConfig(options.env);
  }
  if (envBundle !== null && envBundle !== undefined) {
    if (typeof envBundle !== "object" || typeof envBundle.env !== "object" ||
        envBundle.env === null) {
      throw new TypeError("passkey must be { env } (see mail/database bundles)");
    }
    return parsePasskeyConfig(envBundle.env);
  }
  return null;
}

/**
 * Construct the passkey service (or the honest unconfigured state).
 * `db` is the postgres service adapter, passed only when the
 * identity repository itself came from postgres wiring.
 */
export function buildPasskey({
  identity, identityRepo, db = null, options = {}, envBundle = null,
  audit = null, persistent = false, now = null, logger = null,
} = {}) {
  const config = resolvePasskeyConfig({ options, envBundle });
  if (!config) {
    return Object.freeze({
      configured: false, config: null, service: null, repo: null,
      repoMode: null, auditBound: false,
    });
  }
  const callerHook = typeof options.onPasskeyEvent === "function";
  const auditBound = !callerHook && audit !== null;
  let repo = options.repo ?? null;
  let repoMode = repo !== null ? "injected" : null;
  if (!repo && db) {
    repo = new PostgresPasskeyRepository(db);
    repoMode = "postgres";
  }
  if (!repo) { repo = new InMemoryPasskeyRepository(); repoMode = "in-memory"; }
  const repoDurable = repoMode !== "in-memory";
  if (persistent && !repoDurable) {
    throw new TypeError(
      "persistent: true with a configured passkey requires a durable " +
      "identityDeps.passkey.repo (or database mode) — in-memory " +
      "credentials must never be declared durable",
    );
  }
  const service = new PasskeyService({
    repo,
    config,
    // Host-resolved account facts from the identity repository the
    // wiring already holds (design 7.2): status, emailVerified and
    // the handle shown to the device — never the email.
    accountLookup: async (accountId) => {
      const account = await identityRepo.findAccountById(accountId);
      if (!account) return null;
      return {
        status: account.status,
        emailVerified: account.emailVerified === true,
        handle: account.handle,
      };
    },
    // Identity kill-switch `module` flag gates registration only;
    // authentication and revoke are never gated (design 2.3).
    assertMutationsEnabled: () => identity.killSwitch.assertEnabled("module"),
    ...(callerHook
      ? { onPasskeyEvent: options.onPasskeyEvent }
      : auditBound
        ? { onPasskeyEvent: createPasskeyAuditHook(audit) }
        : {}),
    onPasskeyEventError: typeof options.onPasskeyEventError === "function"
      ? options.onPasskeyEventError
      : (error, event) =>
          logger?.error?.("passkey audit append failed", error, event),
    ...(now ? { now } : {}),
  });
  return Object.freeze({
    configured: true, config, service, repo, repoMode, auditBound,
  });
}

const notConfigured = () => new HttpError(
  503, "MODULE_DISABLED",
  "passkey sign-in is not configured on this server " +
    "(WEBAUTHN_RP_ID/WEBAUTHN_RP_NAME/WEBAUTHN_ORIGINS unset); " +
    "use another sign-in method",
  "এই সার্ভারে পাসকি প্রবেশ চালু করা হয়নি; অন্য লগইন পদ্ধতি ব্যবহার করুন",
  { reason: "not_configured" },
);

const passkeyFailed = () => new HttpError(
  401, "PASSKEY_FAILED",
  "Passkey verification failed. Use another sign-in method.",
  "পাসকি যাচাই ব্যর্থ হয়েছে। অন্য লগইন পদ্ধতি ব্যবহার করুন",
);

/**
 * Strip internal detail from core errors before they leave
 * (design 7.3): PASSKEY_FAILED is always bare; the owner's own
 * step-up / limit signals keep exactly their documented detail;
 * everything else with a machine code passes bare. Non-identity
 * errors (bugs, DB failures) propagate honestly as 500s.
 */
function stripPasskeyError(err) {
  if (!err || typeof err !== "object" || typeof err.code !== "string" ||
      !Number.isInteger(err.status)) {
    throw err;
  }
  if (err.code === "PASSKEY_FAILED") throw passkeyFailed();
  if (err.code === "MFA_REQUIRED") {
    throw new HttpError(401, "MFA_REQUIRED", err.message, err.messageBn,
      { reason: "step_up_required" });
  }
  if (err.code === "VALIDATION_ERROR" &&
      err.details?.reason === "limit_reached") {
    throw new HttpError(err.status, err.code, err.message, err.messageBn,
      { field: "passkey", reason: "limit_reached" });
  }
  throw new HttpError(err.status, err.code, err.message, err.messageBn);
}

/**
 * The six routes (design 7.3). Authenticated writes get the app
 * layer's CSRF token + Origin check automatically (cookie auth);
 * the two public login routes re-check the Origin header exactly
 * against the configured RP origins here (server layer), on top of
 * the core's clientDataJSON origin check at verify time.
 *
 * presentedSessionToken(ctx) / revokePresentedSession(token) are
 * the wiring's login-fixation pair, shared with password login.
 */
export function createPasskeyRoutes({
  passkey, identity, enforceDeclaredRateLimit,
  presentedSessionToken, revokePresentedSession,
} = {}) {
  const route = (method, path, permission, handler) => ({
    method,
    path,
    permission,
    rateLimit: PASSKEY_RATE_LIMITS[`${method} ${path}`],
    handler: async (ctx) => {
      await enforceDeclaredRateLimit(
        { method, path, rateLimit: PASSKEY_RATE_LIMITS[`${method} ${path}`] },
        ctx);
      if (!passkey.configured) throw notConfigured();
      return handler(ctx);
    },
  });

  // Public ceremony endpoints: the browser Origin must be one of
  // the configured RP origins, exactly. A missing Origin fails the
  // check — WebAuthn ceremonies run in a browser context that
  // always sends it on POST, and challenge minting must not be
  // drivable cross-site or header-less.
  const assertCeremonyOrigin = (ctx) => {
    const origin = ctx.headers?.origin;
    if (typeof origin !== "string" ||
        !passkey.config.origins.includes(origin)) {
      throw new HttpError(
        403, "CSRF_FORBIDDEN",
        "passkey ceremony origin is not an allowed relying-party origin",
        "পাসকি অনুষ্ঠানের উৎপত্তি অনুমোদিত নয়",
        { reason: "origin_mismatch" });
    }
  };

  return [
    route("POST", "/api/v1/auth/passkey/register/options",
      "authenticated", async (ctx) => {
        try {
          const options = await passkey.service.beginRegistration(
            ctx.accountId, ctx.stepUpVerifiedAt ?? null);
          return { status: 200, body: options };
        } catch (err) { stripPasskeyError(err); }
      }),
    route("POST", "/api/v1/auth/passkey/register/verify",
      "authenticated", async (ctx) => {
        try {
          const view = await passkey.service.finishRegistration(
            ctx.accountId, ctx.stepUpVerifiedAt ?? null,
            ctx.body?.credential, ctx.body?.label);
          return { status: 200, body: { passkey: view } };
        } catch (err) { stripPasskeyError(err); }
      }),
    route("POST", "/api/v1/auth/passkey/login/options",
      "public", async (ctx) => {
        assertCeremonyOrigin(ctx);
        const options = await passkey.service.beginAuthentication();
        return { status: 200, body: options };
      }),
    route("POST", "/api/v1/auth/passkey/login/verify",
      "public", async (ctx) => {
        assertCeremonyOrigin(ctx);
        // Read the presented cookie in the server layer, like
        // password login: public-route ctx.sessionToken is null by
        // design so handlers never act on an unverified cookie.
        const presented = presentedSessionToken(ctx);
        let result;
        try {
          const proven = await passkey.service.finishAuthentication(
            ctx.body?.credential);
          // Existing session path only (design 7.4): failure counts
          // cleared, cap/pruning, trusted device, login audit.
          // rememberMe is strict — only literal boolean true.
          result = await identity.issueSessionForVerifiedAccount(
            proven.accountId,
            typeof ctx.body?.deviceLabel === "string"
              ? ctx.body.deviceLabel : "unknown",
            ctx.body?.rememberMe === true);
        } catch (err) {
          // One generic failure for the whole public verify
          // (design 7.3): unknown/revoked credential, closed
          // account, bad signature, spent challenge — the answer
          // never says which. Non-identity errors stay honest 500s.
          if (err && typeof err === "object" &&
              typeof err.code === "string" &&
              Number.isInteger(err.status) && err.status < 500) {
            throw passkeyFailed();
          }
          throw err;
        }
        if (presented && result.sessionToken &&
            presented !== result.sessionToken) {
          await revokePresentedSession(presented);
        }
        return {
          status: 200,
          // Same shape as password login; tokens only in cookies.
          body: {
            mfaRequired: false,
            accountId: result.accountId,
            emailVerified: result.emailVerified === true,
            expiresAt: result.expiresAt,
          },
          setSessionToken: result.sessionToken,
          sessionCookieMaxAgeSeconds: result.sessionCookieMaxAgeSeconds,
          ...(typeof result.trustedDeviceToken === "string" &&
              result.trustedDeviceToken.length > 0
            ? { setTrustedDeviceToken: result.trustedDeviceToken }
            : {}),
          ...(typeof result.trustedDeviceMaxAgeSeconds === "number" &&
              Number.isFinite(result.trustedDeviceMaxAgeSeconds) &&
              result.trustedDeviceMaxAgeSeconds > 0
            ? { trustedDeviceMaxAgeSeconds: result.trustedDeviceMaxAgeSeconds }
            : {}),
        };
      }),
    route("GET", "/api/v1/auth/passkeys",
      "authenticated", async (ctx) => {
        try {
          const passkeys = await passkey.service.listPasskeys(ctx.accountId);
          return { status: 200, body: { passkeys } };
        } catch (err) { stripPasskeyError(err); }
      }),
    route("DELETE", "/api/v1/auth/passkeys/:id",
      "authenticated", async (ctx) => {
        try {
          const result = await passkey.service.revokePasskey(
            ctx.accountId, ctx.stepUpVerifiedAt ?? null, ctx.params.id);
          return { status: 200, body: result };
        } catch (err) { stripPasskeyError(err); }
      }),
  ];
}
