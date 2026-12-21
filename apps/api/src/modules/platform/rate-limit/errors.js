// Rate-limit errors (steps 141-145): stable code + HTTP status + bn/en
// message. Messages never carry bucket keys, IPs, account/tenant ids,
// rule internals or which dimension tripped (no structure leak).
export const ERROR_HTTP = Object.freeze({
  UNAUTHENTICATED: 401, FORBIDDEN: 403, VALIDATION_FAILED: 400,
  NOT_FOUND: 404, METHOD_NOT_ALLOWED: 405, VERSION_CONFLICT: 409,
  RATE_LIMITED: 429, RATE_LIMIT_UNAVAILABLE: 503, INTERNAL: 500,
});
const MESSAGES = {
  UNAUTHENTICATED: ["প্রবেশ করুন", "sign in required"],
  FORBIDDEN: ["এই কাজের অনুমতি নেই", "not allowed for this role"],
  VALIDATION_FAILED: ["তথ্য ঠিক নয়", "invalid input"],
  NOT_FOUND: ["পাওয়া যায়নি", "not found"],
  METHOD_NOT_ALLOWED: ["পদ্ধতি অনুমোদিত নয়", "method not allowed"],
  VERSION_CONFLICT: ["নিয়ম এর মধ্যে বদলে গেছে, আবার দেখুন",
    "the rule changed in the meantime; reload and retry"],
  RATE_LIMITED: ["অনেকবার চেষ্টা হয়েছে, কিছুক্ষণ পরে আবার করুন",
    "too many attempts; please wait and try again"],
  RATE_LIMIT_UNAVAILABLE: ["হার-সীমা যাচাই এখন করা যাচ্ছে না, পরে আবার করুন",
    "rate-limit check is unavailable right now; please try again later"],
  INTERNAL: ["ভেতরের ত্রুটি", "internal error"],
};
export class RateLimitError extends Error {
  constructor(code, details) {
    super(MESSAGES[code]?.[1] ?? code);
    this.name = "RateLimitError"; this.code = code;
    this.statusCode = ERROR_HTTP[code] ?? 500;
    if (details) this.details = details;
  }
}
export function fail(code, details) { throw new RateLimitError(code, details); }
export function errorMessages(code) {
  const [bn, en] = MESSAGES[code] ?? MESSAGES.INTERNAL;
  return { bn, en };
}
