/**
 * Retry policy: exponential backoff with bounded jitter.
 * Deterministic when `random` is injected (tests). A failure is retried
 * only when it is plausibly transient; permanent errors (bad address,
 * 4xx other than 408/429) fail immediately instead of burning quota.
 */
export function createRetryPolicy({
  maxAttempts = 5,
  baseMs = 1000,
  factor = 2,
  maxMs = 15 * 60 * 1000,
  jitterRatio = 0.2,
} = {}) {
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1)
    throw new Error("maxAttempts must be an integer >= 1");
  if (!(baseMs > 0) || !(factor >= 1) || !(maxMs >= baseMs))
    throw new Error("invalid backoff parameters");
  if (!(jitterRatio >= 0 && jitterRatio <= 1))
    throw new Error("jitterRatio must be between 0 and 1");

  return Object.freeze({
    maxAttempts,
    /** Delay before retry number `attempt` (1 = first retry). */
    delayFor(attempt, random = Math.random) {
      if (!Number.isInteger(attempt) || attempt < 1)
        throw new Error("attempt must be an integer >= 1");
      const raw = Math.min(maxMs, baseMs * factor ** (attempt - 1));
      const jitter = raw * jitterRatio * (random() * 2 - 1);
      return Math.max(0, Math.round(raw + jitter));
    },
    isRetryable(err) {
      if (!err) return false;
      if (typeof err.retryable === "boolean") return err.retryable;
      const status = err.statusCode ?? err.status;
      if (Number.isInteger(status))
        return status === 408 || status === 429 || status >= 500;
      const code = String(err.code ?? "");
      if (["ETIMEDOUT", "ECONNRESET", "ECONNREFUSED", "ENOTFOUND",
           "EAI_AGAIN", "PROVIDER_TIMEOUT", "PROVIDER_BAD_RESPONSE"].includes(code))
        return true;
      if (["INVALID_DESTINATION", "NO_PROVIDER", "TEMPLATE_NOT_FOUND",
           "MISSING_TEMPLATE_VAR"].includes(code))
        return false;
      return false; // unknown errors are not retried blindly
    },
  });
}
