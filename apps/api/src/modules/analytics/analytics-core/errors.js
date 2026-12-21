// Analytics-core errors (steps 521-525): stable code + HTTP status +
// bn/en message. Messages never carry subject references, other
// tenants' existence, suppressed counts or internal detail.
export const ERROR_HTTP = Object.freeze({
  UNAUTHENTICATED: 401, FORBIDDEN: 403, VALIDATION_FAILED: 400,
  NOT_FOUND: 404, METHOD_NOT_ALLOWED: 405, CONFLICT: 409,
  CAPACITY_EXCEEDED: 503, SERVICE_UNAVAILABLE: 503, INTERNAL: 500,
});
const MESSAGES = {
  UNAUTHENTICATED: ["প্রবেশ করুন", "sign in required"],
  FORBIDDEN: ["এই সংখ্যা দেখার অনুমতি নেই", "not allowed to view these numbers"],
  VALIDATION_FAILED: ["তথ্য ঠিক নয়", "invalid input"],
  NOT_FOUND: ["পাওয়া যায়নি", "not found"],
  METHOD_NOT_ALLOWED: ["পদ্ধতি অনুমোদিত নয়", "method not allowed"],
  CONFLICT: ["একই পরিচয়ে ভিন্ন তথ্য এসেছে", "same identifier with different data"],
  CAPACITY_EXCEEDED: ["সংরক্ষণের সীমা পূর্ণ, কিছু মোছা হয়নি",
    "storage limit reached; nothing was deleted"],
  SERVICE_UNAVAILABLE: ["প্রতিবেদন এখন করা যাচ্ছে না, পরে আবার করুন",
    "reporting is unavailable right now; please try again later"],
  INTERNAL: ["ভেতরের ত্রুটি", "internal error"],
};
export class AnalyticsCoreError extends Error {
  constructor(code, details) {
    super(MESSAGES[code]?.[1] ?? code);
    this.name = "AnalyticsCoreError"; this.code = code;
    this.statusCode = ERROR_HTTP[code] ?? 500;
    if (details) this.details = details;
  }
}
export function fail(code, details) { throw new AnalyticsCoreError(code, details); }
export function errorMessages(code) {
  const [bn, en] = MESSAGES[code] ?? MESSAGES.INTERNAL;
  return { bn, en };
}
