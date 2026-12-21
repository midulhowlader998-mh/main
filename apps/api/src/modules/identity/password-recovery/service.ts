import { randomBytes } from "node:crypto";
import { IdentityError } from "../errors.ts";
import { hashPassword, hashToken, tokenHashEquals, verifyPassword } from "../secrets.ts";
import { normalizeEmail, validatePassword } from "../validation.ts";
import { RecoveryGuard, guardKey } from "./guard.ts";
import {
  DEFAULT_PASSWORD_RECOVERY_CONFIG,
  validatePasswordRecoveryConfig,
  type PasswordRecoveryConfig,
  type PasswordRecoveryDeps,
  type RecoveryAuditEvent,
  type RecoveryConsumeResult,
  type RecoveryRequestResult,
} from "./types.ts";

/**
 * Canonical recovery-token shape: 32 random bytes as unpadded
 * base64url is exactly 43 characters, and re-encoding the decoded
 * bytes must reproduce the presented string byte for byte. The
 * last character carries only 4 significant bits, so without the
 * re-encode check several spellings would decode to the same
 * token; with it, exactly one spelling is accepted. Anything else
 * is refused before hashing, with the same RECOVERY_INVALID as
 * every other token problem.
 */
export function isCanonicalRecoveryToken(raw: unknown): raw is string {
  if (typeof raw !== "string" || raw.length !== 43) return false;
  if (!/^[A-Za-z0-9_-]{43}$/.test(raw)) return false;
  const decoded = Buffer.from(raw, "base64url");
  return decoded.length === 32 && decoded.toString("base64url") === raw;
}

function usableIp(raw: unknown): string | undefined {
  if (typeof raw !== "string" || raw.length < 1 || raw.length > 64) {
    return undefined;
  }
  // Canonicalize common spellings so one client cannot split its
  // bucket across representations (::ffff:a.b.c.d vs a.b.c.d,
  // case, zone id). Full canonicalization is the server layer's
  // job; this covers the cheap variants.
  let ip = raw.trim().toLowerCase();
  if (ip.startsWith("::ffff:")) ip = ip.slice("::ffff:".length);
  const zone = ip.indexOf("%");
  if (zone >= 0) ip = ip.slice(0, zone);
  const v4 = ip.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) {
    const octets = v4.slice(1).map((o) => Number(o));
    if (octets.some((o) => o > 255)) return undefined;
    ip = octets.join(".");
  }
  return ip.length >= 1 ? ip : undefined;
}

export class PasswordRecoveryService {
  private readonly deps: PasswordRecoveryDeps;
  private readonly config: PasswordRecoveryConfig;
  private readonly guard: RecoveryGuard;
  private readonly now: () => Date;
  private readonly hashSecret: string;

  constructor(deps: PasswordRecoveryDeps) {
    this.deps = deps;
    this.config = validatePasswordRecoveryConfig({
      ...DEFAULT_PASSWORD_RECOVERY_CONFIG,
      ...deps.config,
    });
    this.guard = new RecoveryGuard(this.config.maxGuardEntries);
    this.now = deps.now ?? (() => new Date());
    // HMAC secret for email/IP guard keys and audit hashes: a
    // leaked audit table must not be reversible by scanning the
    // IPv4 space or testing guessed emails (QA-3). Hosts inject a
    // stable secret for cross-instance correlation; absent one, an
    // ephemeral per-process secret still protects the hashes.
    if (deps.auditHashSecret !== undefined &&
        (typeof deps.auditHashSecret !== "string" || deps.auditHashSecret.length < 32)) {
      throw new TypeError("auditHashSecret must be at least 32 characters");
    }
    this.hashSecret = deps.auditHashSecret ?? randomBytes(32).toString("hex");
  }

  private assertEnabled(): void {
    if (this.deps.isEnabled && !this.deps.isEnabled()) {
      throw new IdentityError("MODULE_DISABLED");
    }
  }

  private providerConfigured(): boolean {
    try {
      return Boolean(this.deps.mailProvider?.configured);
    } catch {
      return false; // a broken provider reads as not configured
    }
  }

  private async audit(event: RecoveryAuditEvent): Promise<void> {
    if (!this.deps.onAuditEvent) return;
    // Flood bound (Security P2-3): repeatable failure outcomes are
    // emitted at most 60 per hour per IP-hash (or globally when no
    // IP is known), so malformed-token/email floods cannot fill
    // the audit store or slow every answer through the hook.
    // Completed resets and reuse refusals are never sampled away.
    const floodable = event.outcome === "consume_failed" ||
      event.outcome === "request_suppressed" ||
      event.outcome === "mail_not_configured" ||
      event.outcome === "mail_enqueue_failed";
    if (floodable) {
      const key = guardKey(
        `recovery-audit-${event.outcome}`,
        event.ipHash ?? "global",
        this.hashSecret,
      );
      if (!this.guard.tryAcquire(key, this.now().getTime(), 60, 60 * 60 * 1000)) {
        return;
      }
    }
    try {
      await this.deps.onAuditEvent(event);
    } catch (error) {
      // The answer is already decided; a broken audit hook must
      // never change it, and must never vanish silently either.
      // Even a throwing error handler must not escape (QA-4): a
      // completed reset is never reported as a failure because
      // observability broke.
      try {
        this.deps.onAuditEventError?.(error, event);
      } catch { /* observability failure stays contained */ }
    }
  }

  /**
   * Request a recovery mail. Known, unknown, malformed, closed and
   * guard-suppressed emails all receive the identical acceptance
   * shape; the only disclosed fact is whether a mail provider is
   * configured at all. Suppression queues nothing and touches no
   * token, so the previously delivered link stays alive.
   */
  async requestRecovery(
    emailRaw: unknown,
    ipRaw?: unknown,
  ): Promise<RecoveryRequestResult> {
    this.assertEnabled();
    const provider = this.deps.mailProvider;
    const ip = usableIp(ipRaw);
    const ipHash = ip ? guardKey("recovery-ip", ip, this.hashSecret) : undefined;
    if (!provider || !this.providerConfigured()) {
      await this.audit({ outcome: "mail_not_configured", ipHash });
      return { accepted: true, delivery: "not_configured" };
    }
    let email: string | undefined;
    try {
      email = normalizeEmail(emailRaw);
    } catch {
      email = undefined; // malformed: same answer, no mail, no oracle
    }
    const nowMs = this.now().getTime();
    const emailHash = email
      ? guardKey("recovery-email", email, this.hashSecret)
      : undefined;
    // Both buckets in one step (QA-1): a suppressed request spends
    // nothing from either bucket, and a malformed email spends
    // nothing at all — otherwise an attacker could burn the
    // owner's email quota from a full IP bucket without one mail
    // being sent, locking the owner out of a fresh link.
    // No IP supplied: one shared bucket, so a wiring omission
    // fails safe (tight) instead of removing the IP brake entirely
    // (Security P3-2). Hosts must pass the client IP.
    const ipBucketKey = ipHash ??
      guardKey("recovery-ip", "absent", this.hashSecret);
    // Enqueue-failure brake (Security recheck P2): repeated
    // provider failures for one mailbox stop being retried, so
    // the quota refund below cannot become unlimited attempts.
    const failureKey = emailHash
      ? guardKey("recovery-enqueue-failure", emailHash, this.hashSecret)
      : undefined;
    if (failureKey && !this.guard.peek(
      failureKey, nowMs, 5, this.config.requestWindowMs)) {
      await this.audit({ outcome: "request_suppressed", emailHash, ipHash });
      return { accepted: true, delivery: "accepted" };
    }
    const allowed = email !== undefined && emailHash !== undefined &&
      this.guard.tryAcquireAll([
        {
          key: ipBucketKey,
          limit: this.config.maxRequestsPerIp,
          windowMs: this.config.requestWindowMs,
        },
        {
          key: emailHash,
          limit: this.config.maxRequestsPerEmail,
          windowMs: this.config.requestWindowMs,
          minGapMs: this.config.minRequestGapMs,
        },
      ], nowMs);
    if (!email || !allowed) {
      await this.audit({ outcome: "request_suppressed", emailHash, ipHash });
      return { accepted: true, delivery: "accepted" };
    }
    try {
      await provider.enqueueRecoveryMail(email);
    } catch {
      // Withheld from the requester (it would be an oracle), but
      // audited honestly: accepted never claims the mail was sent.
      // The failed enqueue gives the EMAIL quota back (QA-5): a
      // provider outage must not leave the owner suppressed after
      // it heals. The IP hit stays and the failure brake above
      // caps retries per mailbox, so refund cannot be turned into
      // unlimited attempts from one IP or many (Security P2).
      if (emailHash) this.guard.release(emailHash, nowMs);
      if (failureKey) {
        this.guard.tryAcquire(failureKey, nowMs, 5, this.config.requestWindowMs);
      }
      await this.audit({ outcome: "mail_enqueue_failed", emailHash, ipHash });
      return { accepted: true, delivery: "accepted" };
    }
    await this.audit({ outcome: "requested", emailHash, ipHash });
    return { accepted: true, delivery: "accepted" };
  }

  /**
   * Consume a recovery token and set a new password. Every token
   * problem — malformed shape, unknown, expired, used, invalidated,
   * another account's, closed account, guard-suppressed, race
   * loser — is the same detail-free RECOVERY_INVALID. A weak or
   * reused new password is refused WITHOUT spending the token, so
   * the owner can retry on the same link. The completion itself is
   * one atomic store step: all of it, or none of it.
   */
  async consumeRecovery(
    tokenRaw: unknown,
    newPasswordRaw: unknown,
    ipRaw?: unknown,
  ): Promise<RecoveryConsumeResult> {
    this.assertEnabled();
    const ip = usableIp(ipRaw);
    const ipHash = ip ? guardKey("recovery-consume-ip", ip, this.hashSecret) : undefined;
    const fail = async (accountId?: string): Promise<never> => {
      await this.audit({ outcome: "consume_failed", accountId, ipHash });
      throw new IdentityError("RECOVERY_INVALID");
    };
    if (!isCanonicalRecoveryToken(tokenRaw)) return fail();
    const tokenHash = hashToken(tokenRaw);
    const now = this.now();
    const nowMs = now.getTime();
    // One step for both buckets (QA-1): an IP-suppressed attempt
    // must not spend the token bucket the owner needs.
    const allowed = this.guard.tryAcquireAll([
      {
        key: guardKey("recovery-consume-token", tokenHash),
        limit: this.config.maxConsumeAttemptsPerToken,
        windowMs: this.config.consumeWindowMs,
      },
      {
        key: ipHash ?? guardKey("recovery-consume-ip", "absent", this.hashSecret),
        limit: this.config.maxConsumeAttemptsPerIp,
        windowMs: this.config.consumeWindowMs,
      },
    ], nowMs);
    if (!allowed) return fail();

    const record = await this.deps.store.findRecoveryTokenByHash(tokenHash);
    if (!record || !tokenHashEquals(record.tokenHash, tokenHash)) return fail();
    if (
      record.usedAt !== undefined ||
      record.invalidatedAt !== undefined ||
      !(new Date(record.expiresAt).getTime() > nowMs)
    ) {
      return fail(record.accountId);
    }
    const account = await this.deps.store.findAccountForRecovery(record.accountId);
    if (!account || account.status === "closed" || account.accountId !== record.accountId) {
      return fail(record.accountId);
    }
    // Password policy first, token spend last: a refused password
    // never burns a live link.
    const password = validatePassword(newPasswordRaw, {
      emailLocal: account.email.slice(0, account.email.indexOf("@")),
      handle: account.handle,
    });
    const recent = account.recentPasswordHashes
      .slice(0, this.config.passwordHistoryDepth);
    // Fail closed on a malformed stored hash (QA-6): silently
    // skipping it would let a reused password through exactly
    // when the stored data is already broken.
    const hashShape = /^scrypt\$(1024|2048|4096|8192|16384|32768|65536|131072|262144|524288|1048576)\$([1-9]|[12][0-9]|3[0-2])\$([1-9]|1[0-6])\$[A-Za-z0-9+/]{22}==\$[A-Za-z0-9+/]{86}==$/;
    if (recent.length === 0 || recent.some((h) => typeof h !== "string" || !hashShape.test(h))) {
      // Adapter contract breach: reuse cannot be checked, so fail
      // closed rather than silently allowing the old password.
      throw new Error("recovery account view carries no password hash");
    }
    for (const oldHash of recent) {
      if (await verifyPassword(password, oldHash)) {
        await this.audit({
          outcome: "password_reused", accountId: account.accountId, ipHash,
        });
        throw new IdentityError("VALIDATION_ERROR", {
          field: "password", reason: "password_reused",
        });
      }
    }
    const newPasswordHash = await hashPassword(password);
    const result = await this.deps.store.completeRecoveryReset({
      tokenHash,
      accountId: account.accountId,
      newPasswordHash,
      passwordHistoryDepth: this.config.passwordHistoryDepth,
      nowIso: now.toISOString(),
    });
    if (!result || typeof result !== "object" || !result.completed) {
      return fail(account.accountId);
    }
    // Adapter contract: a count, never negative or fractional. The
    // reset already happened, so sanitize rather than report a
    // completed reset as a failure (Security P2-5).
    const revokedSessionCount = Number.isFinite(result.revokedSessionCount)
      ? Math.max(0, Math.floor(result.revokedSessionCount))
      : 0;

    await this.audit({
      outcome: "completed",
      accountId: account.accountId,
      ipHash,
      revokedSessionCount,
    });
    // The reset stands whatever the notice does; its state is
    // reported honestly and a failure is audited, never hidden.
    const provider = this.deps.mailProvider;
    let notice: RecoveryConsumeResult["notice"];
    if (!provider || !this.providerConfigured()) {
      notice = "not_configured";
    } else {
      try {
        await provider.enqueuePasswordChangedNotice(account.email);
        notice = "accepted";
      } catch {
        notice = "failed";
        await this.audit({
          outcome: "notification_failed", accountId: account.accountId, ipHash,
        });
      }
    }
    return {
      accountId: account.accountId,
      revokedSessionCount,
      notice,
    };
  }
}
