// Fraud-prevention errors (steps 511-515): stable code + HTTP status +
// bn/en message. Messages never carry scores, weights, thresholds,
// signal values, subject/tenant ids or whether a record exists in
// another tenant (no probing / existence leak).
export const ERROR_HTTP = Object.freeze({
  UNAUTHENTICATED: 401, FORBIDDEN: 403, VALIDATION_FAILED: 400,
  NOT_FOUND: 404, METHOD_NOT_ALLOWED: 405, VERSION_CONFLICT: 409,
  STATE_CONFLICT: 409, SERVICE_UNAVAILABLE: 503, INTERNAL: 500,
});
const MESSAGES = {
  UNAUTHENTICATED: ["প্রবেশ করুন", "sign in required"],
  FORBIDDEN: ["এই কাজের অনুমতি নেই", "not allowed for this role"],
  VALIDATION_FAILED: ["তথ্য ঠিক নয়", "invalid input"],
  NOT_FOUND: ["পাওয়া যায়নি", "not found"],
  METHOD_NOT_ALLOWED: ["পদ্ধতি অনুমোদিত নয়", "method not allowed"],
  VERSION_CONFLICT: ["নিয়ম এর মধ্যে বদলে গেছে, আবার দেখুন",
    "the rules changed in the meantime; reload and retry"],
  STATE_CONFLICT: ["এই অবস্থায় এই কাজ করা যাবে না",
    "this action is not available in the current state"],
  SERVICE_UNAVAILABLE: ["যাচাই এখন করা যাচ্ছে না, পরে আবার করুন",
    "this check is unavailable right now; please try again later"],
  INTERNAL: ["ভেতরের ত্রুটি", "internal error"],
};
export class FraudPreventionError extends Error {
  constructor(code, details) {
    super(MESSAGES[code]?.[1] ?? code);
    this.name = "FraudPreventionError"; this.code = code;
    this.statusCode = ERROR_HTTP[code] ?? 500;
    if (details) this.details = details;
  }
}
export function fail(code, details) { throw new FraudPreventionError(code, details); }
export function errorMessages(code) {
  const [bn, en] = MESSAGES[code] ?? MESSAGES.INTERNAL;
  return { bn, en };
}
