/**
 * Subdomain layer errors (steps 41-45). Codes are stable API truth;
 * messages.js carries the same meaning in Bangla and English so the
 * settings screen and the API never tell two stories.
 */
export class SubdomainError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = "SubdomainError";
    this.code = code;
    this.details = details;
  }
}

export const fail = (code, message, details) => {
  throw new SubdomainError(code, message, details);
};

/** HTTP status per code, for the Coordinator's route wiring. */
export const SUBDOMAIN_ERROR_STATUS = Object.freeze({
  VALIDATION_ERROR: 400,
  SUBDOMAIN_FORBIDDEN: 403,
  TENANT_HOST_MISMATCH: 403,
  SLUG_NOT_YOURS: 404,
  TENANT_HAS_SLUG: 409,
  SLUG_TAKEN: 409,
  SLUG_REUSE_BANNED: 409,
  NAME_RESERVED: 409,
  IDEMPOTENCY_CONFLICT: 409,
  RENAME_LIMIT_EXCEEDED: 429,
  SUBDOMAIN_RATE_LIMITED: 429,
  RESERVED_CHECK_UNAVAILABLE: 503,
  SUBDOMAIN_DISABLED: 503,
  SUBDOMAIN_FAILED: 500,
});
