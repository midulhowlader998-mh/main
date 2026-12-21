import type { AccountStatus } from "../types.ts";

/**
 * Passkey (WebAuthn) domain types, config and repository port
 * (design: docs/architecture/steps-0016-0020-passkey-design.md).
 *
 * Rules encoded here:
 * - The private key and any biometric data never reach the server:
 *   only the COSE public key, credential id and metadata are stored.
 *   There is deliberately no field anywhere in this module that could
 *   hold a private key or biometric sample.
 * - Challenges are stored only as SHA-256 hashes and spent through the
 *   atomic consumeChallenge port method; there is no update path that
 *   revives or re-spends a challenge.
 * - Credential ids are globally unique: a credential can belong to
 *   exactly one account, and registering an existing id (own or
 *   another account's, live or revoked) fails with the same generic
 *   error so ownership never leaks.
 */

export type PasskeyChallengePurpose = "registration" | "authentication";

/** COSE algorithm identifiers this module verifies (design 2.6). */
export type PasskeyCoseAlg = -7 | -8; // ES256, EdDSA (Ed25519)

export interface PasskeyCredential {
  /** Row id (ours); the only id list views ever show. */
  id: string;
  accountId: string;
  /** WebAuthn credential id, base64url. Globally unique. */
  credentialId: string;
  /** Per-account random user handle, base64url; never PII, never the account id. */
  userHandle: string;
  /** COSE_Key bytes exactly as attested, base64url. Public key only. */
  publicKeyCose: string;
  coseAlg: PasskeyCoseAlg;
  signCount: number;
  transports: string[];
  /** Authenticator model id as attested; recorded, never trusted (no MDS). */
  aaguid: string;
  backupEligible: boolean;
  backupState: boolean;
  label: string; // sanitized, max 120 chars, same rule as deviceLabel
  createdAt: string;
  lastUsedAt: string | undefined;
  revokedAt: string | undefined;
  cloneSuspectedAt: string | undefined;
}

export interface WebAuthnChallenge {
  id: string;
  /** SHA-256 hex of the raw challenge bytes; the value itself is never stored. */
  challengeHash: string;
  purpose: PasskeyChallengePurpose;
  /** Registration challenges are bound to the account; authentication is null. */
  accountId: string | null;
  /**
   * User handle issued in registration options, carried on the
   * challenge so finishRegistration stores exactly the handle the
   * authenticator received; null for authentication challenges.
   */
  userHandle: string | null;
  createdAt: string;
  expiresAt: string;
  usedAt: string | undefined;
}

/** What the account owner may see. Key material is structurally absent. */
export interface PasskeyView {
  id: string;
  label: string;
  createdAt: string;
  lastUsedAt: string | null;
  transports: string[];
  /** True when the credential is synced/backed up (backup state flag). */
  backedUp: boolean;
  /** True when a counter regression was seen; owner should revoke. */
  cloneSuspected: boolean;
}

export type PasskeyEventOutcome =
  | "passkey_registered"
  | "passkey_registration_failed"
  | "passkey_authenticated"
  | "passkey_authentication_failed"
  | "passkey_revoked"
  | "passkey_revoke_failed"
  | "passkey_clone_suspected";

/**
 * Audit hook payload (design 2.8): outcome, account, row id and the
 * sanitized label only — never challenge, credential id, public key,
 * origin, email or IP. `reason` is an internal failure class for the
 * audit trail; it must never reach the requester (routes strip it).
 */
export interface PasskeyEvent {
  outcome: PasskeyEventOutcome;
  accountId: string | null;
  passkeyId?: string;
  label?: string;
  reason?: string;
}

/** Account facts the passkey core needs, resolved by the host. */
export interface PasskeyAccountInfo {
  status: AccountStatus;
  emailVerified: boolean;
  handle: string;
}

export interface PasskeyConfig {
  /** Relying-party id: the registrable domain, never derived from Host. */
  rpId: string;
  rpName: string;
  /** Exact allowed origins, e.g. "https://example.com". */
  origins: readonly string[];
  /** Challenge lifetime. Default 5 minutes, 1-15 minutes. */
  challengeTtlMs: number;
  /** Live credentials kept per account. Default 10, 1-100. */
  maxCredentialsPerAccount: number;
  /** Step-up stamp freshness for register/revoke. Default 10, 1-60 minutes. */
  stepUpMaxAgeMs: number;
}

export const DEFAULT_PASSKEY_LIMITS = {
  challengeTtlMs: 5 * 60 * 1000,
  maxCredentialsPerAccount: 10,
  stepUpMaxAgeMs: 10 * 60 * 1000,
} as const;

// Dotted domain, or the single label "localhost" for local development.
const RP_ID_RE =
  /^(localhost|[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+)$/;

/**
 * Validate passkey config at construction (design 2.1): a broken value
 * fails here, never mid-ceremony. Origins must be https (http only for
 * localhost development), carry no path/query/fragment/userinfo, and
 * their host must be the rpId or a subdomain of it.
 */
export function validatePasskeyConfig(
  input: Partial<PasskeyConfig> & Pick<PasskeyConfig, "rpId" | "rpName" | "origins">,
): PasskeyConfig {
  const config: PasskeyConfig = { ...DEFAULT_PASSKEY_LIMITS, ...input };
  if (typeof config.rpId !== "string" || config.rpId.length < 1 ||
      config.rpId.length > 253 || !RP_ID_RE.test(config.rpId)) {
    throw new TypeError(
      `rpId must be a lowercase domain, got ${JSON.stringify(config.rpId)}`);
  }
  if (typeof config.rpName !== "string" || config.rpName.trim() === "" ||
      config.rpName.length > 120) {
    throw new TypeError("rpName must be a non-empty string of at most 120 characters");
  }
  if (!Array.isArray(config.origins) || config.origins.length === 0) {
    throw new TypeError("origins must be a non-empty list of exact origins");
  }
  for (const origin of config.origins) {
    let url: URL;
    try {
      url = new URL(origin);
    } catch {
      throw new TypeError(`origin is not a URL: ${JSON.stringify(origin)}`);
    }
    const isLocalhost = url.hostname === "localhost";
    if (url.protocol !== "https:" && !(isLocalhost && url.protocol === "http:")) {
      throw new TypeError(`origin must be https (http only for localhost): ${origin}`);
    }
    if (url.username !== "" || url.password !== "" ||
        (url.pathname !== "" && url.pathname !== "/") ||
        url.search !== "" || url.hash !== "") {
      throw new TypeError(`origin must have no userinfo/path/query/fragment: ${origin}`);
    }
    if (url.origin !== origin) {
      throw new TypeError(`origin must be in exact origin form: ${origin}`);
    }
    if (!isLocalhost && url.hostname !== config.rpId &&
        !url.hostname.endsWith(`.${config.rpId}`)) {
      throw new TypeError(
        `origin host must be rpId or its subdomain: ${origin} vs rpId ${config.rpId}`);
    }
    if (isLocalhost && config.rpId !== "localhost") {
      throw new TypeError(
        `localhost origin requires rpId "localhost", got ${config.rpId}`);
    }
  }
  if (!Number.isInteger(config.challengeTtlMs) ||
      config.challengeTtlMs < 60_000 || config.challengeTtlMs > 15 * 60_000) {
    throw new TypeError(
      `challengeTtlMs must be an integer 1-15 minutes, got ${config.challengeTtlMs}`);
  }
  if (!Number.isInteger(config.maxCredentialsPerAccount) ||
      config.maxCredentialsPerAccount < 1 || config.maxCredentialsPerAccount > 100) {
    throw new TypeError(
      `maxCredentialsPerAccount must be an integer 1-100, got ${config.maxCredentialsPerAccount}`);
  }
  if (!Number.isInteger(config.stepUpMaxAgeMs) ||
      config.stepUpMaxAgeMs < 60_000 || config.stepUpMaxAgeMs > 60 * 60_000) {
    throw new TypeError(
      `stepUpMaxAgeMs must be an integer 1-60 minutes, got ${config.stepUpMaxAgeMs}`);
  }
  return Object.freeze({ ...config, origins: Object.freeze([...config.origins]) });
}

/**
 * Read passkey config from environment values (design 2.1/7.1):
 * all three absent -> null (passkey honestly off); partial or invalid
 * -> throws, so a half-configured deployment fails at boot instead of
 * silently running without (or with a wrong) relying party.
 */
export function parsePasskeyConfig(
  env: Record<string, string | undefined>,
): PasskeyConfig | null {
  const rpId = env.WEBAUTHN_RP_ID?.trim();
  const rpName = env.WEBAUTHN_RP_NAME?.trim();
  const originsRaw = env.WEBAUTHN_ORIGINS?.trim();
  if (!rpId && !rpName && !originsRaw) return null;
  if (!rpId || !rpName || !originsRaw) {
    throw new TypeError(
      "WEBAUTHN_RP_ID, WEBAUTHN_RP_NAME and WEBAUTHN_ORIGINS must be set together");
  }
  return validatePasskeyConfig({
    rpId,
    rpName,
    origins: originsRaw.split(",").map((s) => s.trim()).filter(Boolean),
  });
}

export type RevokeCredentialResult = "revoked" | "already_revoked" | "not_found";

/**
 * Hard cap on stored challenges in BOTH adapters (design 2.2): the
 * public authentication-options endpoint creates rows, so an unbounded
 * store would be a fill path. Expired rows go first, then the oldest.
 */
export const MAX_STORED_CHALLENGES = 10_000;

/**
 * Repository port. Atomicity contract (design 2.10), same discipline
 * as the identity repository: conditional single-statement updates,
 * never read-then-write where a race could break the rule; the
 * in-memory and PostgreSQL adapters must mean exactly the same thing.
 *
 * - consumeChallenge: one UPDATE ... SET used_at = $now WHERE
 *   challenge_hash = $hash AND used_at IS NULL AND expires_at > $now
 *   RETURNING *; the row decides the single winner. A challenge whose
 *   hash matches is spent even when the ceremony then fails.
 * - insertCredential: duplicate check, live-cap check and insert are
 *   one atomic step (account row lock in PostgreSQL), so parallel
 *   finishes cannot exceed maxLivePerAccount and a duplicate
 *   credential_id throws IDENTITY_DUPLICATE in both adapters. The
 *   service converts duplicates to the generic PASSKEY_FAILED so
 *   ownership of an existing credential never leaks; the cap throws
 *   VALIDATION_ERROR limit_reached, the same signal as the pre-check.
 *   maxLivePerAccount must be an integer >= 1 in both adapters —
 *   anything else (missing, NaN, fractional, < 1) throws TypeError,
 *   so a bad cap argument can never silently mean "no cap".
 *   PostgreSQL is stricter in one place: a missing account row throws
 *   ACCOUNT_NOT_FOUND (the in-memory adapter has no account table to
 *   check against).
 * - reserveUserHandle: the first candidate wins atomically; every
 *   later call returns the stored handle, so overlapping first
 *   registrations issue exactly one handle per account.
 * - revokeCredential: conditional UPDATE on the owner's row only;
 *   "not_found" covers both missing and another account's row, which
 *   must stay indistinguishable.
 * - recordAuthentication: conditional UPDATE that stamps last_used_at
 *   and raises sign_count only while the stored count is still below
 *   the presented one (or both are zero); false means the counter did
 *   not advance — a replay/clone signal the service treats as failure.
 * - insertChallenge also deletes a bounded number of expired
 *   challenges and evicts beyond MAX_STORED_CHALLENGES in the same
 *   call, so the table cannot grow without bound from the public
 *   options endpoint; PostgreSQL serialises inserts on a
 *   transaction-scoped advisory lock so the cap is exact under
 *   concurrency, matching the in-memory adapter.
 */
export interface PasskeyRepository {
  insertChallenge(challenge: WebAuthnChallenge, nowIso: string): Promise<void>;
  consumeChallenge(
    challengeHash: string, nowIso: string,
  ): Promise<WebAuthnChallenge | null>;
  insertCredential(
    credential: PasskeyCredential, maxLivePerAccount: number,
  ): Promise<void>;
  reserveUserHandle(accountId: string, candidate: string): Promise<string>;
  findCredentialByCredentialId(
    credentialId: string,
  ): Promise<PasskeyCredential | null>;
  listCredentialsByAccount(accountId: string): Promise<PasskeyCredential[]>;
  findUserHandleByAccount(accountId: string): Promise<string | null>;
  countLiveCredentials(accountId: string): Promise<number>;
  revokeCredential(
    accountId: string, credentialRowId: string, nowIso: string,
  ): Promise<RevokeCredentialResult>;
  recordAuthentication(
    credentialRowId: string, presentedSignCount: number, nowIso: string,
  ): Promise<boolean>;
  markCloneSuspected(credentialRowId: string, nowIso: string): Promise<void>;
}

export interface PasskeyDeps {
  repo: PasskeyRepository;
  config: PasskeyConfig;
  /** Host-resolved account facts; null when the account does not exist. */
  accountLookup: (accountId: string) => Promise<PasskeyAccountInfo | null>;
  /**
   * Kill-switch gate for mutations (registration). The host passes the
   * identity module flag check; authentication and revoke are never
   * gated (design 2.3). Absent: no gate.
   */
  assertMutationsEnabled?: () => void;
  /** Audit hook (design 2.8); failure never changes the answer. */
  onPasskeyEvent?: (event: PasskeyEvent) => void | Promise<void>;
  onPasskeyEventError?: (error: unknown, event: PasskeyEvent) => void;
  now?: () => Date;
  newId?: () => string;
}
