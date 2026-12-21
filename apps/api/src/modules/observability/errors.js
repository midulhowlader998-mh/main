// Observability errors (steps 146-150): stable code + HTTP status +
// bn/en message. Messages never carry secrets or internal structure.
export const ERROR_HTTP = Object.freeze({
  UNAUTHENTICATED: 401, FORBIDDEN: 403, VALIDATION_FAILED: 400,
  METRIC_NOT_ALLOWED: 400, NOT_FOUND: 404, METHOD_NOT_ALLOWED: 405,
  RATE_LIMITED: 429, INTERNAL: 500,
});
const MESSAGES = {
  UNAUTHENTICATED: ["প্রবেশ করুন", "sign in required"],
  FORBIDDEN: ["এই কাজের অনুমতি নেই", "not allowed for this role"],
  VALIDATION_FAILED: ["তথ্য ঠিক নয়", "invalid input"],
  METRIC_NOT_ALLOWED: ["এই মাপ নেওয়া হয় না", "this metric is not collected"],
  NOT_FOUND: ["পাওয়া যায়নি", "not found"],
  METHOD_NOT_ALLOWED: ["পদ্ধতি অনুমোদিত নয়", "method not allowed"],
  RATE_LIMITED: ["অনেকবার চেষ্টা হয়েছে, পরে আবার করুন", "too many requests; try again later"],
  INTERNAL: ["ভেতরের ত্রুটি", "internal error"],
};
export class ObservabilityError extends Error {
  constructor(code, details) {
    super(MESSAGES[code]?.[1] ?? code);
    this.name = "ObservabilityError"; this.code = code;
    this.statusCode = ERROR_HTTP[code] ?? 500;
    if (details) this.details = details;
  }
}
export const fail = (code, details) => { throw new ObservabilityError(code, details); };
export function errorMessages(code) {
  const [bn, en] = MESSAGES[code] ?? MESSAGES.INTERNAL;
  return { bn, en };
}
