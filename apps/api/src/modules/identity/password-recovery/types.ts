/**
 * Password-recovery hardening layer (steps 21-25 design).
 *
 * The existing identity core already issues hash-only single-use
 * tokens, answers recovery requests without revealing whether the
 * account exists, queues mail, and revokes sessions/trusted devices
 * on reset. This layer closes the remaining gaps without touching
 * that code: a mail-flood/link-kill guard whose suppression never
 * changes the answer and never kills the live link, malformed-email
 * answers identical to unknown-email answers, canonical token-shape
 * checks before hashing, password-reuse refusal against current +
 * recent history (token unspent), one atomic completion port
 * (all-or-nothing instead of a sequential chain), a sanitized audit
 * hook for every outcome, and an honest mail-provider interface
 * (no provider -> "not_configured", never a fake "sent").
 */

export interface PasswordRecoveryConfig {
  /** Recovery mails queued per email-hash inside the window. */
  maxRequestsPerEmail: number;
  /** Recovery mails queued per IP-hash inside the window. */
  maxRequestsPerIp: number;
  /** Window for both request buckets. */
  requestWindowMs: number;
  /** Minimum gap between two queued mails to the same email-hash. */
  minRequestGapMs: number;
  /** Consume attempts allowed per token-hash inside the window. */
  maxConsumeAttemptsPerToken: number;
  /** Consume attempts allowed per IP-hash inside the window. */
  maxConsumeAttemptsPerIp: number;
  /** Window for both consume buckets. */
  consumeWindowMs: number;
  /**
   * Recent password hashes checked for reuse, current password
   * included in the count the caller supplies. Bounded: each check
   * is one scrypt verify, so this is also a cost bound.
   */
  passwordHistoryDepth: number;
  /** Hard cap on guard entries held in memory (flood bound). */
  maxGuardEntries: number;
}

export const DEFAULT_PASSWORD_RECOVERY_CONFIG: PasswordRecoveryConfig = {
  maxRequestsPerEmail: 3,
  maxRequestsPerIp: 5,
  requestWindowMs: 60 * 60 * 1000,
  minRequestGapMs: 60 * 1000,
  maxConsumeAttemptsPerToken: 10,
  maxConsumeAttemptsPerIp: 30,
  consumeWindowMs: 60 * 60 * 1000,
  passwordHistoryDepth: 5,
  maxGuardEntries: 100_000,
};

const CONFIG_BOUNDS: Record<keyof PasswordRecoveryConfig, [number, number]> = {
  maxRequestsPerEmail: [1, 100],
  maxRequestsPerIp: [1, 1000],
  requestWindowMs: [1000, 7 * 24 * 60 * 60 * 1000],
  minRequestGapMs: [0, 24 * 60 * 60 * 1000],
  maxConsumeAttemptsPerToken: [1, 1000],
  maxConsumeAttemptsPerIp: [1, 10_000],
  consumeWindowMs: [1000, 7 * 24 * 60 * 60 * 1000],
  passwordHistoryDepth: [1, 5],
  maxGuardEntries: [100, 1_000_000],
};

/**
 * A broken limit must fail at construction, never mid-request:
 * NaN, infinity, zero, negative or absurd values are refused here
 * (the same lesson as the session cap validation in the core).
 */
export function validatePasswordRecoveryConfig(
  config: PasswordRecoveryConfig,
): PasswordRecoveryConfig {
  for (const key of Object.keys(config)) {
    if (!Object.hasOwn(CONFIG_BOUNDS, key)) {
      throw new TypeError(`unknown password recovery config key: ${key}`);
    }
  }
  for (const key of Object.keys(CONFIG_BOUNDS) as (keyof PasswordRecoveryConfig)[]) {
    const [min, max] = CONFIG_BOUNDS[key];
    const value = config[key];
    if (!Number.isInteger(value) || value < min || value > max) {
      throw new TypeError(
        `${key} must be an integer ${min}-${max}, got ${String(value)}`,
      );
    }
  }
  if (config.minRequestGapMs > config.requestWindowMs) {
    throw new TypeError("minRequestGapMs must not exceed requestWindowMs");
  }
  return config;
}

/**
 * Mail provider port. `configured: false` is the honest blocked
 * state: nothing is queued and the requester is told
 * "not_configured", never that mail was sent. When configured, the
 * send outcome is still withheld from the requester ("accepted"
 * means accepted, not sent) so known and unknown emails answer
 * identically.
 */
export interface RecoveryMailProvider {
  readonly configured: boolean;
  /**
   * Queue one recovery mail job (intent only, never a token).
   * Must be a non-blocking queue push: the request answer waits
   * for this call, and a slow provider would widen the timing gap
   * between malformed and well-formed addresses.
   */
  enqueueRecoveryMail(email: string): Promise<void>;
  /** Queue the "your password was changed" notice after a reset. */
  enqueuePasswordChangedNotice(email: string): Promise<void>;
}

/** Account facts the consume path needs, loaded by token hash. */
export interface RecoveryAccountView {
  accountId: string;
  email: string;
  handle: string;
  status: "pending_verification" | "active" | "closed";
  /** Current password hash plus recent history hashes, newest first. */
  recentPasswordHashes: readonly string[];
}

export interface RecoveryTokenView {
  accountId: string;
  tokenHash: string;
  state: "candidate" | "delivered";
  expiresAt: string;
  usedAt: string | undefined;
  invalidatedAt: string | undefined;
}

/**
 * Everything a completed reset must change, in ONE atomic step.
 * The coordinator's adapter (PostgreSQL transaction, or the memory
 * repository's no-await compare-and-set discipline) MUST apply all
 * of it or none of it:
 * - re-verify inside the transaction that the token belongs to
 *   `accountId` and the account is not closed (state may have
 *   changed since the service read it; a mismatch completes
 *   nothing and returns `completed: false`);
 * - spend the token (conditional: live, unexpired, unspent) — the
 *   single winner of any race; losers get `completed: false`;
 * - replace the password hash, push the old hash into history and
 *   trim history to the configured depth;
 * - invalidate every other recovery token of the account;
 * - revoke every session and every trusted device;
 * - invalidate MFA challenges (MFA itself, backup codes and
 *   passkeys stay: mailbox control is not second-factor or
 *   passkey ownership, and revoking them would lock the owner
 *   out for an attacker's reset; their sessions still die);
 * - clear login failures/lock;
 * - mark the email verified (mailbox control was just proven);
 * - append the audit outbox row.
 * A throw means nothing was applied: the token stays unspent and
 * the password unchanged, so the owner can retry the same link.
 */
export interface CompleteRecoveryResetInput {
  tokenHash: string;
  accountId: string;
  newPasswordHash: string;
  passwordHistoryDepth: number;
  nowIso: string;
}

export interface CompleteRecoveryResetResult {
  completed: boolean;
  /** Sessions revoked by this reset; 0 when completed is false. */
  revokedSessionCount: number;
}

export interface PasswordRecoveryStore {
  findRecoveryTokenByHash(
    tokenHash: string,
  ): Promise<RecoveryTokenView | undefined>;
  findAccountForRecovery(
    accountId: string,
  ): Promise<RecoveryAccountView | undefined>;
  completeRecoveryReset(
    input: CompleteRecoveryResetInput,
  ): Promise<CompleteRecoveryResetResult>;
}

export type RecoveryAuditOutcome =
  | "requested"
  | "request_suppressed"
  | "mail_enqueue_failed"
  | "mail_not_configured"
  | "consume_failed"
  | "password_reused"
  | "completed"
  | "notification_failed";

/**
 * One sanitized audit event. Carries no token, no password, no
 * password hash, no raw email and no raw IP — only hashes of the
 * email/IP when known, and the account id when the attempt could
 * be attributed to an account. The hook existing is not itself an
 * audit record; durable storage is the coordinator's wiring.
 */
export interface RecoveryAuditEvent {
  outcome: RecoveryAuditOutcome;
  accountId?: string;
  emailHash?: string;
  ipHash?: string;
  revokedSessionCount?: number;
}

export interface PasswordRecoveryDeps {
  store: PasswordRecoveryStore;
  mailProvider?: RecoveryMailProvider;
  config?: Partial<PasswordRecoveryConfig>;
  /** Recovery freeze (kill switch): checked before any work. */
  isEnabled?: () => boolean;
  /**
   * Secret (>=32 chars) keying the HMAC email/IP guard keys and
   * audit hashes, so a leaked audit table cannot be reversed by
   * scanning addresses or testing guessed emails. Inject a stable
   * host secret for cross-instance correlation; absent, an
   * ephemeral per-process secret is generated.
   */
  auditHashSecret?: string;
  onAuditEvent?: (event: RecoveryAuditEvent) => void | Promise<void>;
  onAuditEventError?: (error: unknown, event: RecoveryAuditEvent) => void;
  now?: () => Date;
}

export interface RecoveryRequestResult {
  accepted: true;
  delivery: "accepted" | "not_configured";
}

export interface RecoveryConsumeResult {
  accountId: string;
  revokedSessionCount: number;
  /**
   * Honest notice state: "accepted" (queued with a configured
   * provider), "not_configured" (no provider; nothing sent), or
   * "failed" (provider threw; the reset still stands and the
   * failure is audited, never hidden).
   */
  notice: "accepted" | "not_configured" | "failed";
}
