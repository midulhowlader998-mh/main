import { IdentityError } from "./errors.ts";
import type { IdentityService } from "./service.ts";
import {
  parseDeviceLabel,
  parseKeepCurrent,
  parsePresentedSessionToken,
  parseRememberMe,
} from "./validation.ts";
import type { DeliveryState } from "./types.ts";

/**
 * Framework-agnostic route table (architecture doc 04: /api/v1 prefix,
 * declared permission on every endpoint, machine error code + bn/en
 * message + request id). The HTTP layer wires these handlers, resolves
 * the session cookie via IdentityService.authenticate, and passes the
 * authenticated accountId in ctx. Session cookie must be httpOnly and
 * host-bound; CSRF protection is enforced by the HTTP layer on writes.
 *
 * Registration contract (design steps 0001-0005, sections 2.5/2.7/2.9,
 * hardened by the Security return cycle in section 7):
 * - Register and resend answer 202 with one acceptance shape for new and
 *   duplicate contacts alike: { accepted, emailVerified,
 *   verificationDelivery } plus, on register only, the terms consent
 *   summary { version, placeholder, consentKind, contentHash } naming
 *   placeholder consent as "placeholder-consent" (SEC-36; it describes
 *   the public version consented to, identical fresh or duplicate).
 *   No accountId/handle ever leaves these routes,
 *   so the response cannot reveal whether an email/phone already exists.
 *   Even if the core mistakenly throws IDENTITY_DUPLICATE/CONTACT_IN_USE,
 *   the register route converts it to the acceptance shape and the
 *   addContact route to a generic validation error — those codes and any
 *   field detail never leave this module (section 7.2).
 * - Verify answers { verified: true }; every failure is the single
 *   VERIFICATION_INVALID error (bn+en) with no details attached.
 * - Login failures carry no details ever: AUTH_INVALID is bare, and
 *   ACCOUNT_CLOSED / LOGIN_LOCKED pass only when the core itself raises
 *   them (after the password matched, per section 7.5), stripped of
 *   lockedUntil or any other detail. A VALIDATION_ERROR from the core on
 *   the login path (malformed email shape, empty or over-long password)
 *   is converted here to the same bare AUTH_INVALID, so every credential
 *   failure has one shape (login design, steps 0006-0010, section 2.1)
 *   even if the core's own conversion regresses.
 * - Login remember-me (login design section 2.3): only the literal
 *   boolean true in the body is forwarded as rememberMe; every other
 *   value forwards false. On success the result carries
 *   sessionCookieMaxAgeSeconds matching the session's expiresAt, so the
 *   cookie Max-Age and the stored session expiry state one lifetime.
 * - Login trusted device (login design section 7.1): the presented
 *   trusted-device token reaches the core ONLY from ctx (the server
 *   layer read it from the __Host-device cookie); a token sent in the
 *   request body is ignored, never forwarded. On success the core's
 *   freshly issued trustedDeviceToken and trustedDeviceMaxAgeSeconds
 *   travel back on the RouteResult for the server to set as that
 *   cookie — never in the body, whose four fields stay fixed (mfaRequired discriminant, SEC-35). When
 *   the core issues none, neither field is fabricated here.
 * - Every route declares a rate-limit policy (buckets + limits). This
 *   module only DECLARES it; enforcement is the HTTP/server layer's job
 *   (Coordinator), which must answer 429 with a generic message that does
 *   not say which bucket tripped. Declared is not enforced — see README.
 * Session contract (session design, steps 0011-0015, sections
 * 2.2/2.3/2.6): GET /auth/session answers the current session's view;
 * POST /auth/session/refresh rotates the token (same session, same
 * expiry — the new token travels only in the cookie, Max-Age is the
 * remaining lifetime floored, and the presented token reaches the
 * core ONLY from ctx.sessionToken, which the server layer read from
 * the session cookie for this handler alone; a token in the body is
 * ignored, never forwarded); GET /auth/sessions lists live sessions
 * only with the presented one marked current; DELETE
 * /auth/sessions/:id and POST /auth/sessions/revoke-all clear the
 * session cookie exactly when the current session dies, and
 * keepCurrent keeps it only as the literal boolean true. Session
 * views carry exactly id/deviceLabel/createdAt/expiresAt/
 * lastRotatedAt/current/revoked — token, hash, tenant id and IP
 * never leave, even if the core returns them. Every session failure
 * (revoked, expired, missing, another account's, closed account,
 * malformed id/token) leaves as the same bare SESSION_REVOKED with
 * no details, and a failed refresh carries NO cookie-clearing
 * instruction: the losing side of a parallel refresh must not kill
 * the winner's fresh cookie in the shared jar (section 2.2).
 * Recovery-consume and closure also clear the trusted-device cookie
 * (their server-side records die there); ordinary logout and
 * session revocation do not — that cookie is a lock exemption, not
 * a session (section 2.6).
 * - Register/resend/recovery/login deliberately declare NO email bucket
 *   (section 7.6, P2-5): an email-keyed bucket can be filled by an
 *   attacker from any IP to lock the victim out of their own address, so
 *   the IP bucket is the brake there; mail volume is bounded by the
 *   queue's same-email coalescing, not by blocking the mailbox owner.
 */
export interface RouteContext {
  params: Record<string, string>;
  body: Record<string, unknown>;
  /** Set by the HTTP layer after session authentication, when required. */
  accountId: string | undefined;
  /** Verified session id (never the raw token), set by the HTTP layer. */
  sessionId?: string | null;
  /**
   * Trusted-device token presented with the request, read by the HTTP
   * layer from the __Host-device cookie ONLY (login design section
   * 7.1). It is never taken from the request body: a body-supplied
   * token is ignored by the login route. Null/absent means no cookie
   * was presented.
   */
  trustedDeviceToken?: string | null;
  /**
   * Raw session token presented with the request, read by the HTTP
   * layer from the session cookie ONLY and set ONLY for the refresh
   * handler (session design section 2.2) — every other handler gets
   * null/absent, so no other route can act on the raw credential.
   * It is never taken from the request body: a body-supplied token
   * is ignored by the refresh route. Null/absent means no cookie
   * was presented.
   */
  sessionToken?: string | null;
  /**
   * Platform grants of the authenticated account, resolved by the
   * host from RBAC (kill-switch routes). Never read from
   * body/headers: the host overwrites this from its own
   * session/RBAC state on every request.
   */
  platformPermissions?: readonly string[];
  requestId: string;
}

export interface RouteResult {
  status: number;
  body: unknown;
  /** When set, the HTTP layer stores this as the httpOnly session cookie. */
  setSessionToken?: string;
  /**
   * Max-Age (seconds) for the session cookie, set together with
   * setSessionToken on login. The HTTP layer must use exactly this value
   * so the cookie lifetime matches the session's stored expiresAt
   * (login design section 2.3); it must not invent its own lifetime.
   */
  sessionCookieMaxAgeSeconds?: number;
  /**
   * When set, the HTTP layer stores this as the __Host-device cookie
   * (HttpOnly, Secure, SameSite=Lax, Path=/, no Domain; login design
   * section 7.1). It is the core's freshly issued trusted-device token,
   * forwarded verbatim; it never appears in the response body.
   */
  setTrustedDeviceToken?: string;
  /**
   * Max-Age (seconds) for the __Host-device cookie, set together with
   * setTrustedDeviceToken on login, forwarded verbatim from the core
   * so the cookie lifetime matches the trusted-device record's expiry.
   * The HTTP layer must use exactly this value.
   */
  trustedDeviceMaxAgeSeconds?: number;
  clearSessionCookie?: boolean;
  /**
   * When true, the HTTP layer clears the __Host-device cookie too.
   * Set only by recovery-consume and closure, where the trusted-
   * device records die server-side (session design section 2.6);
   * never on logout or session revocation, where the device cookie
   * must survive as the next login's lock exemption.
   */
  clearTrustedDeviceCookie?: boolean;
}

/**
 * Rate-limit declaration for one route. `ip` buckets key on the client IP
 * (server layer resolves it, honouring only trusted proxies); `email`
 * buckets key on the normalized email in the body; `account` buckets key
 * on the authenticated accountId; `token` buckets key on a hash of the
 * presented token (never the raw token). Limits are defaults from config
 * below and can be overridden per route via identityRoutes options.
 */
export interface RateLimitBucket {
  key: "ip" | "email" | "account" | "token";
  limit: number;
  windowMs: number;
}

export interface RateLimitPolicy {
  buckets: RateLimitBucket[];
  /** Status the server layer answers when any bucket trips. */
  onLimitStatus: 429;
}

export interface IdentityRoute {
  method: "GET" | "POST" | "PATCH" | "DELETE";
  path: string;
  permission:
    | "public" | "authenticated"
    | "platform.audit.read" | "platform.kill_switch.toggle"
    | "platform.terms.manage";
  rateLimit: RateLimitPolicy;
  handler: (ctx: RouteContext) => Promise<RouteResult>;
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

function policy(...buckets: RateLimitBucket[]): RateLimitPolicy {
  return { buckets, onLimitStatus: 429 };
}

/**
 * Default declared limits, keyed "METHOD path". Server enforces these.
 *
 * No email bucket on register/resend/recovery/login (design 7.6, P2-5):
 * the old email bucket (5/hour) could be filled by an attacker from any
 * IP, after which the victim's own registration, resend, recovery or
 * login was refused — the bucket punished the mailbox owner, not the
 * attacker. The IP bucket is the brake on those routes (tightened for
 * resend/recovery); repeated mail to one mailbox is bounded by the mail
 * queue coalescing same-email jobs (design 7.4), and login guessing by
 * the core's progressive lockout. Residual risk, recorded honestly: a
 * distributed attacker is bounded per-IP only, so mail-bombing and
 * credential stuffing across many IPs need the server-layer defences
 * (shared counters, queue coalescing) — declaration alone is not proof.
 */
export const DEFAULT_IDENTITY_RATE_LIMITS: Readonly<Record<string, RateLimitPolicy>> = {
  "POST /api/v1/identity/accounts": policy(
    { key: "ip", limit: 10, windowMs: HOUR },
  ),
  "POST /api/v1/auth/register": policy(
    { key: "ip", limit: 10, windowMs: HOUR },
  ),
  "POST /api/v1/auth/verify-email": policy(
    { key: "ip", limit: 30, windowMs: HOUR },
    { key: "token", limit: 10, windowMs: HOUR },
  ),
  "POST /api/v1/auth/verify-email/resend": policy(
    { key: "ip", limit: 5, windowMs: HOUR },
  ),
  "GET /api/v1/identity/handles/:handle": policy(
    { key: "ip", limit: 60, windowMs: MINUTE },
  ),
  "GET /api/v1/identity/profiles/:handle": policy(
    { key: "ip", limit: 120, windowMs: MINUTE },
  ),
  "POST /api/v1/auth/login": policy(
    { key: "ip", limit: 30, windowMs: 15 * MINUTE },
  ),
  // MFA completion is a factor-guessing target: IP bucket here,
  // challenge attempt cap + TOTP lockout in the core (SEC-35).
  "POST /api/v1/auth/login/mfa": policy(
    { key: "ip", limit: 30, windowMs: 15 * MINUTE },
  ),
  "GET /api/v1/identity/terms": policy(
    { key: "ip", limit: 120, windowMs: MINUTE },
  ),
  "GET /api/v1/identity/terms/me": policy(
    { key: "ip", limit: 60, windowMs: MINUTE },
    { key: "account", limit: 60, windowMs: MINUTE },
  ),
  "POST /api/v1/identity/terms/accept": policy(
    { key: "ip", limit: 30, windowMs: HOUR },
    { key: "account", limit: 20, windowMs: HOUR },
  ),
  // Terms admin (Wave 26): operator-only, tight buckets like the
  // kill-switch toggle — publishing terms is rare and sensitive.
  "GET /api/v1/identity/terms/versions": policy(
    { key: "ip", limit: 60, windowMs: MINUTE },
    { key: "account", limit: 60, windowMs: MINUTE },
  ),
  "POST /api/v1/identity/terms/versions": policy(
    { key: "ip", limit: 30, windowMs: HOUR },
    { key: "account", limit: 20, windowMs: HOUR },
  ),
  "POST /api/v1/identity/terms/versions/:version/effective": policy(
    { key: "ip", limit: 30, windowMs: HOUR },
    { key: "account", limit: 20, windowMs: HOUR },
  ),
  "GET /api/v1/identity/kill-switch": policy(
    { key: "ip", limit: 60, windowMs: MINUTE },
    { key: "account", limit: 60, windowMs: MINUTE },
  ),
  "POST /api/v1/identity/kill-switch": policy(
    { key: "ip", limit: 30, windowMs: HOUR },
    { key: "account", limit: 20, windowMs: HOUR },
  ),
  "POST /api/v1/auth/logout": policy(
    { key: "ip", limit: 60, windowMs: MINUTE },
    { key: "account", limit: 60, windowMs: MINUTE },
  ),
  "POST /api/v1/auth/recovery": policy(
    { key: "ip", limit: 5, windowMs: HOUR },
  ),
  "POST /api/v1/auth/recovery/consume": policy(
    { key: "ip", limit: 30, windowMs: HOUR },
    { key: "token", limit: 10, windowMs: HOUR },
  ),
  "GET /api/v1/identity/profile": policy(
    { key: "ip", limit: 120, windowMs: MINUTE },
    { key: "account", limit: 120, windowMs: MINUTE },
  ),
  "PATCH /api/v1/identity/profile": policy(
    { key: "ip", limit: 60, windowMs: MINUTE },
    { key: "account", limit: 60, windowMs: MINUTE },
  ),
  "POST /api/v1/identity/contacts": policy(
    { key: "ip", limit: 30, windowMs: HOUR },
    { key: "account", limit: 20, windowMs: HOUR },
  ),
  "POST /api/v1/identity/verifications": policy(
    { key: "ip", limit: 30, windowMs: HOUR },
    { key: "account", limit: 20, windowMs: HOUR },
  ),
  "GET /api/v1/auth/session": policy(
    { key: "ip", limit: 60, windowMs: MINUTE },
    { key: "account", limit: 60, windowMs: MINUTE },
  ),
  // Refresh declares ip + account buckets (session design 2.2): the
  // web client refreshes at most once per page life, so 30/minute is
  // generous for tabs yet bounds token-rotation abuse.
  "POST /api/v1/auth/session/refresh": policy(
    { key: "ip", limit: 30, windowMs: MINUTE },
    { key: "account", limit: 30, windowMs: MINUTE },
  ),
  "GET /api/v1/auth/sessions": policy(
    { key: "ip", limit: 60, windowMs: MINUTE },
    { key: "account", limit: 60, windowMs: MINUTE },
  ),
  // Revoke-all is stricter than logout (session design 2.6): it is
  // the stolen-token panic button, pressed rarely, so hourly buckets.
  "POST /api/v1/auth/sessions/revoke-all": policy(
    { key: "ip", limit: 20, windowMs: HOUR },
    { key: "account", limit: 10, windowMs: HOUR },
  ),
  "DELETE /api/v1/auth/sessions/:id": policy(
    { key: "ip", limit: 60, windowMs: MINUTE },
    { key: "account", limit: 60, windowMs: MINUTE },
  ),
  // MFA/step-up proofs are guessing targets: tight account+ip buckets
  // on top of the core's MFA lockout (SEC-30).
  "GET /api/v1/auth/mfa": policy(
    { key: "ip", limit: 60, windowMs: MINUTE },
    { key: "account", limit: 60, windowMs: MINUTE },
  ),
  "POST /api/v1/auth/mfa/enroll": policy(
    { key: "ip", limit: 20, windowMs: HOUR },
    { key: "account", limit: 10, windowMs: HOUR },
  ),
  "POST /api/v1/auth/mfa/confirm": policy(
    { key: "ip", limit: 30, windowMs: HOUR },
    { key: "account", limit: 15, windowMs: HOUR },
  ),
  "POST /api/v1/auth/mfa/disable": policy(
    { key: "ip", limit: 20, windowMs: HOUR },
    { key: "account", limit: 10, windowMs: HOUR },
  ),
  "POST /api/v1/auth/step-up": policy(
    { key: "ip", limit: 30, windowMs: 15 * MINUTE },
    { key: "account", limit: 20, windowMs: 15 * MINUTE },
  ),
  "POST /api/v1/auth/backup-codes": policy(
    { key: "ip", limit: 20, windowMs: HOUR },
    { key: "account", limit: 10, windowMs: HOUR },
  ),
  "GET /api/v1/identity/export": policy(
    { key: "ip", limit: 20, windowMs: HOUR },
    { key: "account", limit: 10, windowMs: HOUR },
  ),
  "POST /api/v1/identity/closure": policy(
    { key: "ip", limit: 20, windowMs: HOUR },
    { key: "account", limit: 10, windowMs: HOUR },
  ),
};

export interface IdentityRoutesOptions {
  /** Per-route policy overrides, keyed "METHOD path" (config, design 2.7). */
  rateLimits?: Record<string, RateLimitPolicy>;
}

/**
 * The registration surface Developer 1's core provides (design 2.9/4).
 * Declared structurally here so route tests can run against a fake
 * service; the real IdentityService must satisfy exactly this shape.
 */
export interface RegistrationService {
  register(input: {
    email: unknown;
    phone?: unknown;
    handle: unknown;
    displayName: unknown;
    password: unknown;
    dateOfBirth: unknown;
    locale?: unknown;
    termsAccepted: unknown;
    termsVersion: unknown;
  }): Promise<{
    verificationDelivery: DeliveryState;
    terms: RegisterAcceptanceBody["terms"];
  }>;
  verifyEmail(token: unknown): Promise<{ verified: true }>;
  resendVerification(
    email: unknown,
  ): Promise<{ verificationDelivery: DeliveryState }>;
}

/**
 * The login surface the core provides (login design sections 2.1-2.3
 * and the Security return cycle in section 7.1). Declared structurally
 * here, like RegistrationService, so route tests run against a fake
 * and the exact core signature stays one reconciled call site: the
 * fourth argument is an options object whose rememberMe is a strict
 * boolean the route has already parsed (only literal true remembers)
 * and whose trustedDeviceToken is the token the server layer read
 * from the __Host-device cookie — undefined when no cookie (or no
 * string cookie value) was presented, and never a body-supplied
 * value. The result's expiresAt is the session's stored expiry; a
 * core that also reports the granted lifetime
 * (sessionCookieMaxAgeSeconds, or sessionTtlMs in milliseconds) has
 * that value honoured verbatim, otherwise the route derives the
 * cookie Max-Age from expiresAt. The result's trustedDeviceToken and
 * trustedDeviceMaxAgeSeconds are the freshly issued trusted-device
 * token and its cookie Max-Age (section 7.1), forwarded verbatim to
 * the RouteResult; a core that issues none leaves both absent and the
 * route fabricates neither.
 */
export interface LoginService {
  login(
    email: unknown,
    password: unknown,
    deviceLabel: string,
    options: {
      rememberMe: boolean; trustedDeviceToken?: string;
      totpCode?: unknown; backupCode?: unknown;
    },
  ): Promise<
    | {
        mfaRequired?: false;
        accountId: string;
        emailVerified: boolean;
        sessionToken: string;
        expiresAt: string;
        sessionCookieMaxAgeSeconds?: unknown;
        sessionTtlMs?: unknown;
        trustedDeviceToken?: unknown;
        trustedDeviceMaxAgeSeconds?: unknown;
      }
    | {
        mfaRequired: true;
        challengeToken: string;
        challengeExpiresAt: string;
        methods: readonly string[];
      }
  >;
}

/**
 * Cookie Max-Age matching the session expiry (login design section 2.3):
 * the core's own granted lifetime when it reports a positive finite one,
 * else the whole seconds remaining until expiresAt (rounded up, never
 * negative), so cookie and stored session state the same lifetime. An
 * unparseable expiresAt with no core lifetime is a contract breach, not
 * a lifetime to fabricate.
 */
function sessionCookieMaxAgeSeconds(result: {
  expiresAt: string;
  sessionCookieMaxAgeSeconds?: unknown;
  sessionTtlMs?: unknown;
}): number {
  const reported = result.sessionCookieMaxAgeSeconds;
  if (typeof reported === "number" && Number.isFinite(reported) && reported > 0) {
    return Math.floor(reported);
  }
  const ttlMs = result.sessionTtlMs;
  if (typeof ttlMs === "number" && Number.isFinite(ttlMs) && ttlMs > 0) {
    return Math.floor(ttlMs / 1000);
  }
  const expiresMs = Date.parse(result.expiresAt);
  if (Number.isNaN(expiresMs)) {
    throw new Error(
      "identity service contract breach: login result has no usable expiresAt",
    );
  }
  return Math.max(0, Math.ceil((expiresMs - Date.now()) / 1000));
}


/**
 * The session surface the core provides (session design sections
 * 2.2/2.3/2.5/2.6). Declared structurally here, like LoginService, so
 * route tests run against a fake and the exact core signature stays
 * one reconciled call site:
 * - refreshSession(accountId, sessionId, presentedToken) rotates the
 *   token of that one session: same sessionId, same expiresAt (the
 *   absolute expiry never moves), fresh sessionToken for the cookie
 *   only, lastRotatedAt stamped. The presented token is the raw
 *   cookie value the server layer put in ctx — never a body value.
 *   A core that reports sessionCookieMaxAgeSeconds (the remaining
 *   lifetime at rotation) has it honoured; otherwise the route
 *   derives it from expiresAt, floored (section 2.2).
 * - listSessions(accountId, { currentSessionId, includeEnded })
 *   returns session views; the route asks for live sessions only
 *   (includeEnded: false) and re-derives `current` from the
 *   presented session id, so a core mistake cannot mark another
 *   device as this one.
 * - revokeSession(accountId, sessionId) revokes one of the account's
 *   own sessions; a missing or another account's id is the same
 *   SESSION_REVOKED (section 2.5).
 * - revokeAllSessions(accountId, exceptSessionId?) revokes every
 *   live session except the named one (absent = all of them) and
 *   reports how many died, as a bare count or { revokedCount }.
 *   This is the core's actual signature (service.ts): the excepted
 *   id travels as the second argument itself, never wrapped in an
 *   options object the core would compare against session ids and
 *   never match — that mismatch would silently kill the session
 *   keepCurrent promised to keep.
 */
export interface SessionService {
  refreshSession(
    accountId: string,
    sessionId: string,
    presentedToken: string,
  ): Promise<{
    sessionId: string;
    sessionToken: string;
    expiresAt: string;
    lastRotatedAt: string;
    sessionCookieMaxAgeSeconds?: unknown;
  }>;
  listSessions(
    accountId: string,
    options: { currentSessionId: string; includeEnded: boolean },
  ): Promise<unknown>;
  revokeSession(accountId: string, sessionId: string, reason?: string): Promise<unknown>;
  revokeAllSessions(
    accountId: string,
    exceptSessionId?: string,
  ): Promise<number | { revokedCount: number }>;
}

/** The one session view shape that may leave this module (2.3). */
export interface SessionViewBody {
  id: string;
  deviceLabel: string;
  createdAt: string;
  expiresAt: string;
  lastRotatedAt: string;
  current: boolean;
  revoked: boolean;
}

function contractBreach(what: string): Error {
  return new Error(`identity service contract breach: ${what}`);
}

/**
 * Copy exactly the seven view fields out of a core session record
 * (session design 2.3): token, token hash, tenant id, IP and any
 * other field the core might attach are dropped here, so they can
 * never reach the device list. `current` is recomputed from the
 * presented session id, never trusted from the record. A record
 * without usable id/label/dates is a contract breach, not a view to
 * fabricate; a missing lastRotatedAt (a pre-rotation record) shows
 * createdAt, the honest value (section 2.3).
 */
function sessionViewBody(raw: unknown, currentSessionId: string): SessionViewBody {
  const record = (raw ?? {}) as Record<string, unknown>;
  const { id, deviceLabel, createdAt, expiresAt } = record;
  if (
    typeof id !== "string" || id.length === 0 ||
    typeof deviceLabel !== "string" ||
    typeof createdAt !== "string" || Number.isNaN(Date.parse(createdAt)) ||
    typeof expiresAt !== "string" || Number.isNaN(Date.parse(expiresAt))
  ) {
    throw contractBreach("session view has no usable id/deviceLabel/createdAt/expiresAt");
  }
  const rotated = record.lastRotatedAt;
  return {
    id,
    deviceLabel,
    createdAt,
    expiresAt,
    lastRotatedAt:
      typeof rotated === "string" && !Number.isNaN(Date.parse(rotated))
        ? rotated
        : createdAt,
    current: id === currentSessionId,
    revoked: record.revoked === true,
  };
}

/**
 * Live session views for the device list (section 2.3): the core is
 * asked for live sessions only, and the route still drops revoked or
 * expired records a core mistake might return, so the list never
 * shows a dead device as signed in. Order is newest first
 * (createdAt descending, id descending on a tie) — enforced here,
 * not trusted from the core, so the order is definite either way.
 */
function liveSessionViews(raw: unknown, currentSessionId: string): SessionViewBody[] {
  if (!Array.isArray(raw)) {
    throw contractBreach("listSessions did not return an array");
  }
  const nowMs = Date.now();
  return raw
    .map((entry) => sessionViewBody(entry, currentSessionId))
    .filter((view) => !view.revoked && Date.parse(view.expiresAt) > nowMs)
    .sort((a, b) =>
      b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
}

/**
 * Cookie Max-Age for a rotated token (session design 2.2): the core's
 * reported remaining lifetime when it is a usable whole number of
 * seconds, else the whole seconds remaining until expiresAt FLOORED
 * — the cookie must never outlive the session, unlike login where
 * the granted lifetime is stated. Under one second remaining there
 * is no cookie to issue: the refresh fails as SESSION_REVOKED and
 * no zero Max-Age cookie is ever set.
 */
function refreshCookieMaxAgeSeconds(result: {
  expiresAt: string;
  sessionCookieMaxAgeSeconds?: unknown;
}): number {
  const expiresMs = Date.parse(result.expiresAt);
  if (Number.isNaN(expiresMs)) {
    throw contractBreach("refresh result has no usable expiresAt");
  }
  const remaining = Math.floor((expiresMs - Date.now()) / 1000);
  if (remaining < 1) throw new IdentityError("SESSION_REVOKED");
  const reported = result.sessionCookieMaxAgeSeconds;
  if (typeof reported === "number" && Number.isFinite(reported)) {
    const floored = Math.floor(reported);
    // A core-reported lifetime is honoured only up to the remaining
    // lifetime: a mistaken larger value must not let the cookie
    // outlive the session it names (section 2.2).
    if (floored >= 1) return Math.min(floored, remaining);
  }
  return remaining;
}

/** Revoked count from revokeAllSessions, bare or wrapped (2.6). */
function revokedCountOf(result: number | { revokedCount: number }): number {
  const count =
    typeof result === "number"
      ? result
      : (result as { revokedCount?: unknown } | null)?.revokedCount;
  if (typeof count !== "number" || !Number.isInteger(count) || count < 0) {
    throw contractBreach("revokeAllSessions did not report a revoked count");
  }
  return count;
}

/** The one acceptance shape: identical for new and duplicate contacts. */
export interface AcceptanceBody {
  accepted: true;
  emailVerified: false;
  verificationDelivery: DeliveryState;
}

/** Register acceptance: same shape plus the named terms consent (SEC-36). */
export interface RegisterAcceptanceBody extends AcceptanceBody {
  terms: {
    version: string;
    placeholder: boolean;
    consentKind: "placeholder-consent" | "terms-consent";
    contentHash: string | null;
  };
}

/**
 * Every DeliveryState the service may report (types.ts). "accepted" is the
 * existence-safe answer resend/recovery give when a mailer is configured:
 * the send outcome is withheld so known and unknown emails answer alike.
 * It must pass through unchanged — rejecting it here would turn every
 * resend/recovery request into a contract breach once a mailer exists.
 */
const DELIVERY_STATES: ReadonlySet<string> = new Set([
  "queued",
  "not_configured",
  "failed",
  "accepted",
]);

function deliveryState(value: unknown): DeliveryState {
  if (typeof value !== "string" || !DELIVERY_STATES.has(value)) {
    throw new Error(
      "identity service contract breach: missing verificationDelivery state",
    );
  }
  return value as DeliveryState;
}

/**
 * Build the acceptance body from a service result, copying ONLY the honest
 * delivery state. Any accountId/handle/email the service might return is
 * dropped here, so new-vs-duplicate can never differ in shape (design 2.5).
 * A missing/invalid delivery state is an internal contract breach, not
 * something to paper over with a fabricated "not_configured".
 */
function acceptanceBody(result: unknown): AcceptanceBody {
  const record = (result ?? {}) as Record<string, unknown>;
  return {
    accepted: true,
    emailVerified: false,
    verificationDelivery: deliveryState(
      record.verificationDelivery ?? record.delivery,
    ),
  };
}

/**
 * Register body: acceptance shape plus the terms consent summary,
 * copied field-by-field and cross-checked (SEC-36) so a placeholder
 * can never leave this route labelled as terms-consent, and a real
 * version must carry its content hash. A missing/inconsistent
 * summary is a contract breach, never papered over.
 */
function registerAcceptanceBody(result: unknown): RegisterAcceptanceBody {
  const record = (result ?? {}) as Record<string, unknown>;
  const terms = (record.terms ?? {}) as Record<string, unknown>;
  const placeholder = terms.placeholder;
  const consentKind = terms.consentKind;
  const contentHash = terms.contentHash ?? null;
  if (typeof terms.version !== "string" || !terms.version ||
      typeof placeholder !== "boolean" ||
      consentKind !== (placeholder ? "placeholder-consent" : "terms-consent") ||
      (placeholder && contentHash !== null) ||
      (!placeholder &&
        (typeof contentHash !== "string" ||
          !/^sha256:[0-9a-f]{64}$/.test(contentHash)))) {
    throw new Error(
      "identity service contract breach: missing/inconsistent terms consent summary",
    );
  }
  return {
    ...acceptanceBody(result),
    terms: {
      version: terms.version, placeholder,
      consentKind: consentKind as RegisterAcceptanceBody["terms"]["consentKind"],
      contentHash: contentHash as string | null,
    },
  };
}

function requireAccount(ctx: RouteContext): string {
  if (!ctx.accountId) throw new IdentityError("SESSION_REVOKED");
  return ctx.accountId;
}

/** Machine code of a thrown error, whether IdentityError or a plain shape. */
function errorCode(error: unknown): string | undefined {
  if (error instanceof IdentityError) return error.code;
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" ? code : undefined;
}

/**
 * Re-throw one of `codes` as a bare IdentityError — same code, same bn+en
 * catalog messages, NO details. Anything else propagates unchanged. This is
 * the route-side guarantee for design 7.5/7.3: AUTH_INVALID never carries
 * detail, LOGIN_LOCKED never carries lockedUntil, ACCOUNT_CLOSED passes
 * only because the core raised it (the route invents neither), and token
 * failures reveal nothing beyond their single generic code. Stripping here
 * holds even if the core attaches details by mistake.
 */
function stripErrorDetails(error: unknown, codes: ReadonlySet<string>): never {
  const code = errorCode(error);
  if (code !== undefined && codes.has(code)) {
    throw new IdentityError(code as IdentityError["code"]);
  }
  throw error;
}

const LOGIN_ERROR_CODES: ReadonlySet<string> = new Set([
  "AUTH_INVALID",
  "ACCOUNT_CLOSED",
  "LOGIN_LOCKED",
]);

/**
 * Codes that mean "this session does not work" on a session route
 * (session design 2.1): revoked, expired, missing, another account's,
 * closed or vanished account, malformed id/token — one generic bare
 * SESSION_REVOKED leaves, with no detail saying which. Anything else
 * (a store failure, a contract breach) propagates honestly instead
 * of masquerading as a dead session.
 */
const SESSION_DEAD_CODES: ReadonlySet<string> = new Set([
  "SESSION_REVOKED",
  "ACCOUNT_CLOSED",
  "ACCOUNT_NOT_FOUND",
  "VALIDATION_ERROR",
]);

async function sessionCall<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (error) {
    const code = errorCode(error);
    if (code !== undefined && SESSION_DEAD_CODES.has(code)) {
      throw new IdentityError("SESSION_REVOKED");
    }
    throw error;
  }
}

/**
 * The presented session id an authenticated session route needs.
 * Account without session id (or the reverse) is not a state these
 * routes can answer for — in particular revoke-all must never guess
 * which session to keep — so it is the same bare SESSION_REVOKED.
 */
function requireSession(ctx: RouteContext): { accountId: string; sessionId: string } {
  const accountId = requireAccount(ctx);
  if (typeof ctx.sessionId !== "string" || ctx.sessionId.length === 0) {
    throw new IdentityError("SESSION_REVOKED");
  }
  return { accountId, sessionId: ctx.sessionId };
}

/** Codes that must never leave register/addContact (design 7.2, P1-1). */
function isDuplicateCode(error: unknown): boolean {
  const code = errorCode(error);
  return code === "IDENTITY_DUPLICATE" || code === "CONTACT_IN_USE";
}

export function identityRoutes(
  service: IdentityService,
  options: IdentityRoutesOptions = {},
): IdentityRoute[] {
  const registration = service as IdentityService & RegistrationService;
  const sessionService = service as unknown as SessionService;
  const limit = (method: string, path: string): RateLimitPolicy => {
    const key = `${method} ${path}`;
    const declared = options.rateLimits?.[key] ?? DEFAULT_IDENTITY_RATE_LIMITS[key];
    if (!declared) throw new Error(`no rate-limit policy declared for ${key}`);
    // Copy so callers cannot mutate the shared defaults.
    return {
      onLimitStatus: 429,
      buckets: declared.buckets.map((bucket) => ({ ...bucket })),
    };
  };
  const route = (
    method: IdentityRoute["method"],
    path: string,
    permission: IdentityRoute["permission"],
    handler: IdentityRoute["handler"],
  ): IdentityRoute => ({
    method,
    path,
    permission,
    rateLimit: limit(method, path),
    handler,
  });

  const register: IdentityRoute["handler"] = async (ctx) => {
    try {
      return {
        status: 202,
        body: registerAcceptanceBody(
          await registration.register({
            email: ctx.body.email,
            phone: ctx.body.phone,
            handle: ctx.body.handle,
            displayName: ctx.body.displayName,
            password: ctx.body.password,
            dateOfBirth: ctx.body.dateOfBirth,
            locale: ctx.body.locale,
            termsAccepted: ctx.body.termsAccepted,
            termsVersion: ctx.body.termsVersion,
          }),
        ),
      };
    } catch (error) {
      // Defence in depth (design 7.2): the core must already answer a
      // duplicate email/phone with the acceptance shape, but if it ever
      // throws IDENTITY_DUPLICATE/CONTACT_IN_USE the code and its field
      // detail still never leave this route. The fallback delivery state
      // is "accepted" — the request was accepted, the send outcome is
      // withheld; it claims neither queued, failed nor not_configured.
      if (isDuplicateCode(error)) {
        return {
          status: 202,
          body: {
            accepted: true,
            emailVerified: false,
            verificationDelivery: "accepted",
            terms: service.termsConsentSummary(
              typeof ctx.body.termsVersion === "string"
                ? ctx.body.termsVersion.trim()
                : service.getCurrentTerms().version),
          } satisfies RegisterAcceptanceBody,
        };
      }
      throw error;
    }
  };

  return [
    route("POST", "/api/v1/identity/accounts", "public", register),
    // Alias clients expect next to /auth/login; same handler, same rules.
    route("POST", "/api/v1/auth/register", "public", register),
    route("POST", "/api/v1/auth/verify-email", "public", async (ctx) => {
      // Success shape is exactly { verified: true }; every failure is the
      // single VERIFICATION_INVALID (bn+en) with details stripped, so
      // unknown, expired, used and superseded tokens are indistinguishable
      // and the losing side of a concurrent consume looks the same (7.3).
      try {
        await registration.verifyEmail(ctx.body.token);
      } catch (error) {
        stripErrorDetails(error, new Set(["VERIFICATION_INVALID"]));
      }
      return { status: 200, body: { verified: true } };
    }),
    route("POST", "/api/v1/auth/verify-email/resend", "public", async (ctx) => ({
      // Same acceptance shape whether the email exists or not (design 2.5).
      status: 202,
      body: acceptanceBody(await registration.resendVerification(ctx.body.email)),
    })),
    route("GET", "/api/v1/identity/handles/:handle", "public", async (ctx) => ({
      status: 200,
      body: await service.checkHandleAvailable(ctx.params.handle),
    })),
    route("GET", "/api/v1/identity/profiles/:handle", "public", async (ctx) => ({
      status: 200,
      body: await service.getPublicProfile(ctx.params.handle),
    })),
    route("POST", "/api/v1/auth/login", "public", async (ctx) => {
      // Error shape (design 7.5; login design 2.1): AUTH_INVALID bare;
      // ACCOUNT_CLOSED and LOGIN_LOCKED reach the caller only when the
      // core raises them (password already matched), and always without
      // lockedUntil or any other detail — stripped here even if the core
      // attaches some. A core VALIDATION_ERROR (malformed email, empty or
      // over-long password) becomes the same bare AUTH_INVALID at this
      // layer too, so no credential failure leaves in a second shape and
      // no field detail leaks; anything else is an internal error and
      // propagates honestly instead of masquerading as bad credentials.
      // rememberMe is strict (login design 2.3): only literal boolean
      // true remembers; deviceLabel passes only as a string. The
      // trusted-device token comes ONLY from ctx — the server layer
      // read it from the __Host-device cookie (section 7.1); a token
      // in the request body is ignored, never forwarded, so a caller
      // cannot present one outside the cookie the browser holds. A
      // non-string ctx value (null, absent, anything else) forwards
      // undefined: no presented device, no lock exemption to judge.
      let result: Awaited<ReturnType<LoginService["login"]>>;
      try {
        result = await (service as unknown as LoginService).login(
          ctx.body.email,
          ctx.body.password,
          parseDeviceLabel(ctx.body.deviceLabel),
          {
            rememberMe: parseRememberMe(ctx.body.rememberMe),
            trustedDeviceToken:
              typeof ctx.trustedDeviceToken === "string"
                ? ctx.trustedDeviceToken
                : undefined,
            // Inline second factor (SEC-35), only when present:
            // absent fields stay absent so a plain password login
            // on an MFA account answers the challenge shape below.
            ...(ctx.body.totpCode !== undefined
              ? { totpCode: ctx.body.totpCode } : {}),
            ...(ctx.body.backupCode !== undefined
              ? { backupCode: ctx.body.backupCode } : {}),
          },
        );
      } catch (error) {
        if (errorCode(error) === "VALIDATION_ERROR") {
          throw new IdentityError("AUTH_INVALID");
        }
        stripErrorDetails(error, LOGIN_ERROR_CODES);
      }
      // SEC-35 challenge: password matched, MFA active, NO session.
      // 200 with mfaRequired + challenge fields and NO cookie —
      // the client posts a factor to /auth/login/mfa next. A client
      // that ignores mfaRequired holds no session and no accountId.
      if (result.mfaRequired === true) {
        return {
          status: 200,
          body: {
            mfaRequired: true,
            challengeToken: result.challengeToken,
            challengeExpiresAt: result.challengeExpiresAt,
            methods: [...result.methods],
          },
        };
      }
      return {
        status: 200,
        body: {
          mfaRequired: false,
          accountId: result.accountId,
          // Explicit, so a pending-verification login is never shown as
          // verified (design 2.4); anything but literal true is false.
          emailVerified: result.emailVerified === true,
          expiresAt: result.expiresAt,
        },
        // The token travels only in the httpOnly cookie, never the body;
        // its Max-Age states the same lifetime as expiresAt (2.3).
        setSessionToken: result.sessionToken,
        sessionCookieMaxAgeSeconds: sessionCookieMaxAgeSeconds(result),
        // The freshly issued trusted-device token and its Max-Age
        // (section 7.1) travel only on the result, for the server to
        // set as the __Host-device cookie — never in the body, whose
        // three fields above stay fixed. Forwarded verbatim when the
        // core issued them; when it issued none (or an unusable
        // value), neither field is fabricated here.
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
    // Second login step (SEC-35): challenge token + exactly one
    // factor. Success answers the same body/cookies as login;
    // failure is the same bare AUTH_INVALID (LOGIN_LOCKED only
    // after the password step already proved the password).
    route("POST", "/api/v1/auth/login/mfa", "public", async (ctx) => {
      let result: Awaited<ReturnType<IdentityService["completeMfaLogin"]>>;
      try {
        result = await service.completeMfaLogin(ctx.body.challengeToken, {
          ...(ctx.body.totpCode !== undefined
            ? { totpCode: ctx.body.totpCode } : {}),
          ...(ctx.body.backupCode !== undefined
            ? { backupCode: ctx.body.backupCode } : {}),
        });
      } catch (error) {
        stripErrorDetails(error, LOGIN_ERROR_CODES);
      }
      return {
        status: 200,
        body: {
          mfaRequired: false,
          accountId: result.accountId,
          emailVerified: result.emailVerified === true,
          expiresAt: result.expiresAt,
        },
        setSessionToken: result.sessionToken,
        sessionCookieMaxAgeSeconds: sessionCookieMaxAgeSeconds(result),
        setTrustedDeviceToken: result.trustedDeviceToken,
        trustedDeviceMaxAgeSeconds: result.trustedDeviceMaxAgeSeconds,
      };
    }),
    // Terms registry (Wave 23): current version is public so a
    // registering client consents to what the server actually
    // issued; placeholder:true means no approved legal text yet.
    route("GET", "/api/v1/identity/terms", "public", async () => ({
      status: 200,
      body: service.getCurrentTerms(),
    })),
    route("GET", "/api/v1/identity/terms/me", "authenticated", async (ctx) => ({
      status: 200,
      body: await service.getTermsStatus(requireAccount(ctx)),
    })),
    route("POST", "/api/v1/identity/terms/accept", "authenticated", async (ctx) => ({
      status: 200,
      body: await service.acceptTerms(
        requireAccount(ctx), ctx.body.termsVersion ?? ctx.body.version),
    })),
    // Terms admin (Wave 26): list/status is audit-readable;
    // register/effective need platform.terms.manage. Handlers
    // re-check ctx.platformPermissions (host-derived from RBAC,
    // never the body), same discipline as kill-switch below. The
    // service/registry enforce SEC-36: real versions only
    // (contentRef + hash), content verified when supplied,
    // placeholder immutable, hash mismatch refuses.
    route("GET", "/api/v1/identity/terms/versions", "platform.audit.read",
      async (ctx) => {
        if (!(ctx.platformPermissions ?? []).includes("platform.audit.read")) {
          throw new IdentityError("PERMISSION_DENIED", {
            permission: "platform.audit.read",
          });
        }
        return { status: 200, body: service.listTermsVersions() };
      }),
    route("POST", "/api/v1/identity/terms/versions", "platform.terms.manage",
      async (ctx) => {
        if (!(ctx.platformPermissions ?? []).includes("platform.terms.manage")) {
          throw new IdentityError("PERMISSION_DENIED", {
            permission: "platform.terms.manage",
          });
        }
        requireAccount(ctx);
        return {
          status: 201,
          body: await service.registerTermsVersion({
            version: ctx.body.version,
            contentRef: ctx.body.contentRef,
            contentHash: ctx.body.contentHash,
            content: ctx.body.content,
            effectiveFrom: ctx.body.effectiveFrom,
            placeholder: ctx.body.placeholder,
          }),
        };
      }),
    route("POST", "/api/v1/identity/terms/versions/:version/effective",
      "platform.terms.manage", async (ctx) => {
        if (!(ctx.platformPermissions ?? []).includes("platform.terms.manage")) {
          throw new IdentityError("PERMISSION_DENIED", {
            permission: "platform.terms.manage",
          });
        }
        requireAccount(ctx);
        return {
          status: 200,
          body: await service.makeTermsVersionEffective(ctx.params.version, {
            content: ctx.body.content,
            acceptPreviousUntil: ctx.body.acceptPreviousUntil,
            effectiveFrom: ctx.body.effectiveFrom,
          }),
        };
      }),
    // Kill switch (Wave 23): platform toggle, same gates as every
    // other module (GET platform.audit.read, POST
    // platform.kill_switch.toggle). The handler re-checks
    // ctx.platformPermissions, which the host derives from RBAC,
    // never from the body. Login/auth are never gated by it.
    route("GET", "/api/v1/identity/kill-switch", "platform.audit.read", async (ctx) => {
      if (!(ctx.platformPermissions ?? []).includes("platform.audit.read")) {
        throw new IdentityError("PERMISSION_DENIED", {
          permission: "platform.audit.read",
        });
      }
      return { status: 200, body: service.killSwitch.snapshot() };
    }),
    route("POST", "/api/v1/identity/kill-switch", "platform.kill_switch.toggle", async (ctx) => {
      if (!(ctx.platformPermissions ?? []).includes("platform.kill_switch.toggle")) {
        throw new IdentityError("PERMISSION_DENIED", {
          permission: "platform.kill_switch.toggle",
        });
      }
      if (typeof ctx.body.enabled !== "boolean") {
        throw new IdentityError("VALIDATION_ERROR", { field: "enabled" });
      }
      const before = service.killSwitch.snapshot();
      const record = service.killSwitch.set(
        ctx.body.flag as never,
        ctx.body.enabled,
        {
          by: requireAccount(ctx),
          reason: typeof ctx.body.reason === "string" ? ctx.body.reason : null,
        },
      );
      try {
        await service.onKillSwitchChange?.(record);
      } catch (err) {
        // Durability failed: roll the flag back rather than report
        // a toggle a restart would silently undo.
        service.killSwitch.flags = { ...before.flags };
        service.killSwitch.history = before.history;
        throw err;
      }
      return { status: 200, body: record };
    }),
    route("POST", "/api/v1/auth/logout", "authenticated", async (ctx) => {
      // Logout revokes THIS session server-side (not just the cookie):
      // the same token presented again must fail authentication.
      // Only the session cookie clears: the trusted-device cookie
      // deliberately survives as the next login's lock exemption
      // (session design 2.6) — clearTrustedDeviceCookie is NOT set
      // here, unlike recovery-consume and closure.
      if (!ctx.sessionId) throw new IdentityError("SESSION_REVOKED");
      await service.revokeSession(requireAccount(ctx), ctx.sessionId, "logout");
      return { status: 200, body: { loggedOut: true }, clearSessionCookie: true };
    }),
    route("POST", "/api/v1/auth/recovery", "public", async (ctx) => {
      const result = await service.requestRecovery(ctx.body.email);
      // Pick only the acceptance fields; nothing account-shaped leaks.
      // deliveryState validates against the same allowlist as resend, so
      // "accepted" (mailer configured, outcome withheld) passes unchanged
      // and an unknown state is a contract breach, never leaked raw.
      return {
        status: 202,
        body: { accepted: true, delivery: deliveryState(result.delivery) },
      };
    }),
    route("POST", "/api/v1/auth/recovery/consume", "public", async (ctx) => {
      // Same discipline as verify (design 7.3): failure is the single
      // RECOVERY_INVALID with no details, winner and loser alike.
      let body: Awaited<ReturnType<IdentityService["consumeRecovery"]>>;
      try {
        body = await service.consumeRecovery(ctx.body.token, ctx.body.newPassword);
      } catch (error) {
        stripErrorDetails(error, new Set(["RECOVERY_INVALID"]));
      }
      // Recovery kills every session AND every trusted-device record
      // server-side, so both cookies are cleared (session design
      // 2.6): leaving __Host-device behind would keep a dead token
      // in the browser. Ordinary logout below clears only the
      // session cookie — the device cookie is the next login's lock
      // exemption, not a session.
      return {
        status: 200,
        body,
        clearSessionCookie: true,
        clearTrustedDeviceCookie: true,
      };
    }),
    route("GET", "/api/v1/identity/profile", "authenticated", async (ctx) => ({
      status: 200,
      body: await service.getPrivateProfile(requireAccount(ctx)),
    })),
    route("PATCH", "/api/v1/identity/profile", "authenticated", async (ctx) => ({
      status: 200,
      body: await service.updateProfile(requireAccount(ctx), ctx.body),
    })),
    route("POST", "/api/v1/identity/contacts", "authenticated", async (ctx) => {
      // Strict kind (design 7.2, P3): anything but "email"/"phone" is an
      // honest VALIDATION_ERROR, never silently treated as email.
      if (ctx.body.kind !== "email" && ctx.body.kind !== "phone") {
        throw new IdentityError("VALIDATION_ERROR", { field: "kind" });
      }
      const kind = ctx.body.kind;
      let contact: Awaited<ReturnType<IdentityService["addContact"]>>;
      try {
        contact = await service.addContact(requireAccount(ctx), kind, ctx.body.value);
      } catch (error) {
        // Design 7.2: an unverified contact is only a claim, so the core
        // must never answer CONTACT_IN_USE/IDENTITY_DUPLICATE here — that
        // would let any signed-in user probe whose email/phone exists.
        // If it ever does, the route converts it to a generic validation
        // error; it cannot fabricate the claim's id, so no fake success.
        if (isDuplicateCode(error)) {
          throw new IdentityError("VALIDATION_ERROR", { field: "value" });
        }
        throw error;
      }
      // Exactly four fields: claim expiry / internal cancellation marks
      // and accountId never leave this route (design 7.2).
      return {
        status: 201,
        body: { id: contact.id, kind: contact.kind, value: contact.value, verified: contact.verified },
      };
    }),
    route("POST", "/api/v1/identity/verifications", "authenticated", async (ctx) => {
      const level =
        ctx.body.level === "document" || ctx.body.level === "enhanced"
          ? ctx.body.level
          : "contact";
      return {
        status: 202,
        body: await service.requestVerification(requireAccount(ctx), level, ctx.body.evidenceRef),
      };
    }),
    // Current session's own view (session design 2.3): exactly
    // id/deviceLabel/createdAt/expiresAt/lastRotatedAt/current.
    // Derived from the live list so `current` is the presented
    // session by construction; token, hash, tenant id and IP are
    // dropped by sessionViewBody even if the core returns them. A
    // presented session absent from the live list is dead, whatever
    // the authentication step believed a moment ago.
    route("GET", "/api/v1/auth/session", "authenticated", async (ctx) => {
      const { accountId, sessionId } = requireSession(ctx);
      const views = liveSessionViews(
        await sessionCall(() =>
          sessionService.listSessions(accountId, {
            currentSessionId: sessionId,
            includeEnded: false,
          }),
        ),
        sessionId,
      );
      const current = views.find((view) => view.current);
      if (!current) throw new IdentityError("SESSION_REVOKED");
      const { revoked: _revoked, ...session } = current;
      return { status: 200, body: { session } };
    }),
    // Token rotation (session design 2.2): same session, same
    // absolute expiry, new token only in the cookie. The presented
    // token comes ONLY from ctx.sessionToken (the server layer read
    // the session cookie for this handler alone); a token in the
    // body is ignored, never forwarded — the body is not read at
    // all here. A malformed/absent ctx token is the same bare
    // SESSION_REVOKED as a dead one, and a failed refresh throws
    // with NO cookie-clearing instruction, so the losing side of a
    // parallel refresh cannot kill the winner's fresh cookie.
    route("POST", "/api/v1/auth/session/refresh", "authenticated", async (ctx) => {
      const { accountId, sessionId } = requireSession(ctx);
      const presentedToken = parsePresentedSessionToken(ctx.sessionToken);
      if (presentedToken === null) throw new IdentityError("SESSION_REVOKED");
      if (typeof sessionService.refreshSession !== "function") {
        // Core rotation not wired yet: an honest internal failure,
        // never a fabricated rotation or a dead-session disguise.
        throw contractBreach("core provides no refreshSession");
      }
      const result = await sessionCall(() =>
        sessionService.refreshSession(accountId, sessionId, presentedToken),
      );
      if (
        result.sessionId !== sessionId ||
        typeof result.sessionToken !== "string" ||
        result.sessionToken.length === 0 ||
        typeof result.lastRotatedAt !== "string" ||
        Number.isNaN(Date.parse(result.lastRotatedAt))
      ) {
        throw contractBreach(
          "refresh result has no usable sessionId/sessionToken/lastRotatedAt",
        );
      }
      return {
        status: 200,
        // Exactly three fields; the new token never enters the body.
        body: {
          sessionId: result.sessionId,
          expiresAt: result.expiresAt,
          lastRotatedAt: result.lastRotatedAt,
        },
        setSessionToken: result.sessionToken,
        sessionCookieMaxAgeSeconds: refreshCookieMaxAgeSeconds(result),
      };
    }),
    // Device list (session design 2.3): live sessions only, the
    // presented one marked current, seven view fields and nothing
    // else. The core is asked for live-only and the route still
    // drops revoked/expired records itself, so a core mistake
    // cannot show a dead device as signed in.
    route("GET", "/api/v1/auth/sessions", "authenticated", async (ctx) => {
      const { accountId, sessionId } = requireSession(ctx);
      const sessions = liveSessionViews(
        await sessionCall(() =>
          sessionService.listSessions(accountId, {
            currentSessionId: sessionId,
            includeEnded: false,
          }),
        ),
        sessionId,
      );
      return { status: 200, body: { sessions } };
    }),
    // Revoke every session (session design 2.6): keepCurrent keeps
    // the presented session only as the literal boolean true; every
    // other value revokes all, current included, and then the
    // session cookie clears. When the current session survives no
    // cookie instruction is sent at all. The trusted-device cookie
    // is never touched here — revocation is not recovery/closure.
    route("POST", "/api/v1/auth/sessions/revoke-all", "authenticated", async (ctx) => {
      const { accountId, sessionId } = requireSession(ctx);
      const keepCurrent = parseKeepCurrent(ctx.body.keepCurrent);
      const revokedCount = revokedCountOf(
        await sessionCall(() =>
          sessionService.revokeAllSessions(
            accountId,
            keepCurrent ? sessionId : undefined,
          ),
        ),
      );
      return {
        status: 200,
        body: { revokedCount, keptCurrent: keepCurrent },
        ...(keepCurrent ? {} : { clearSessionCookie: true }),
      };
    }),
    // Revoke one session (session design 2.6): revoking the
    // presented session itself answers current:true and clears the
    // session cookie; another device answers current:false and the
    // cookie is untouched (no instruction sent). A missing or
    // another account's id is the same bare SESSION_REVOKED.
    route("DELETE", "/api/v1/auth/sessions/:id", "authenticated", async (ctx) => {
      const { accountId, sessionId } = requireSession(ctx);
      const targetId = ctx.params.id ?? "";
      if (targetId.length === 0) throw new IdentityError("SESSION_REVOKED");
      await sessionCall(() => sessionService.revokeSession(accountId, targetId));
      const current = targetId === sessionId;
      return {
        status: 200,
        body: { revoked: true, current },
        ...(current ? { clearSessionCookie: true } : {}),
      };
    }),
    route("GET", "/api/v1/auth/mfa", "authenticated", async (ctx) => ({
      status: 200,
      body: await service.getMfaStatus(requireAccount(ctx)),
    })),
    route("POST", "/api/v1/auth/mfa/enroll", "authenticated", async (ctx) => ({
      status: 201,
      body: await service.beginMfaEnrollment(requireAccount(ctx), ctx.body.password),
    })),
    route("POST", "/api/v1/auth/mfa/confirm", "authenticated", async (ctx) => {
      const { accountId, sessionId } = requireSession(ctx);
      return {
        status: 200,
        body: await service.confirmMfaEnrollment(accountId, ctx.body.code, sessionId),
      };
    }),
    route("POST", "/api/v1/auth/mfa/disable", "authenticated", async (ctx) => ({
      status: 200,
      body: await service.disableMfa(
        requireAccount(ctx), ctx.body.password, ctx.body.code),
    })),
    // Step-up stamps THIS session (SEC-03): proof fields only, the
    // resulting timestamp is server state money routes read back.
    route("POST", "/api/v1/auth/step-up", "authenticated", async (ctx) => {
      const { accountId, sessionId } = requireSession(ctx);
      return {
        status: 200,
        body: await service.stepUp(accountId, sessionId, {
          password: ctx.body.password,
          totpCode: ctx.body.totpCode,
          backupCode: ctx.body.backupCode,
        }),
      };
    }),
    route("POST", "/api/v1/auth/backup-codes", "authenticated", async (ctx) => ({
      status: 201,
      // SEC-35: password + factor when MFA is active (totpCode or
      // backupCode in the body); password only without MFA.
      body: {
        codes: await service.issueBackupCodes(
          requireAccount(ctx), ctx.body.password, {
            ...(ctx.body.totpCode !== undefined
              ? { totpCode: ctx.body.totpCode } : {}),
            ...(ctx.body.backupCode !== undefined
              ? { backupCode: ctx.body.backupCode } : {}),
          }),
      },
    })),
    route("GET", "/api/v1/identity/export", "authenticated", async (ctx) => ({
      status: 200,
      body: await service.exportAccountData(requireAccount(ctx)),
    })),
    route("POST", "/api/v1/identity/closure", "authenticated", async (ctx) => ({
      status: 200,
      body: await service.requestClosure(requireAccount(ctx)),
      // Closure kills sessions and trusted-device records alike, so
      // both cookies clear here too (session design 2.6).
      clearSessionCookie: true,
      clearTrustedDeviceCookie: true,
    })),
  ];
}
