// Ads-structure errors (steps 516-520): stable code + HTTP status +
// bn/en message. Messages never carry tenant/viewer ids, token values,
// budget internals of another tenant, or whether a record exists in
// another tenant (cross-tenant reads are plain NOT_FOUND).
export const ERROR_HTTP = Object.freeze({
  UNAUTHENTICATED: 401, FORBIDDEN: 403, VALIDATION_FAILED: 400,
  CHILD_TARGETING_FORBIDDEN: 400, SENSITIVE_TARGETING_FORBIDDEN: 400,
  PROHIBITED_CATEGORY: 400, NOT_FOUND: 404, METHOD_NOT_ALLOWED: 405,
  STATE_CONFLICT: 409, IDEMPOTENCY_CONFLICT: 409,
  PAYMENT_NOT_BOUND: 503, SERVICE_UNAVAILABLE: 503, INTERNAL: 500,
});
const MESSAGES = {
  UNAUTHENTICATED: ["প্রবেশ করুন", "sign in required"],
  FORBIDDEN: ["এই কাজের অনুমতি নেই", "not allowed for this role"],
  VALIDATION_FAILED: ["তথ্য ঠিক নয়", "invalid input"],
  CHILD_TARGETING_FORBIDDEN: [
    "শিশুদের লক্ষ্য করে বিজ্ঞাপন দেওয়া যাবে না",
    "advertising targeted at children is not allowed"],
  SENSITIVE_TARGETING_FORBIDDEN: [
    "এই ধরনের লক্ষ্য নির্ধারণ অনুমোদিত নয়",
    "this kind of targeting is not allowed"],
  PROHIBITED_CATEGORY: ["এই বিভাগের বিজ্ঞাপন অনুমোদিত নয়",
    "advertising in this category is not allowed"],
  NOT_FOUND: ["পাওয়া যায়নি", "not found"],
  METHOD_NOT_ALLOWED: ["পদ্ধতি অনুমোদিত নয়", "method not allowed"],
  STATE_CONFLICT: ["এই অবস্থায় এই কাজ করা যাবে না",
    "this action is not available in the current state"],
  IDEMPOTENCY_CONFLICT: ["একই চাবিতে ভিন্ন তথ্য এসেছে",
    "the same key arrived with different data"],
  PAYMENT_NOT_BOUND: [
    "অর্থ সংগ্রহের ব্যবস্থা এখনো যুক্ত হয়নি; প্রচার চালু করা যাচ্ছে না",
    "payment collection is not connected yet; the campaign cannot start"],
  SERVICE_UNAVAILABLE: ["এখন করা যাচ্ছে না, পরে আবার করুন",
    "unavailable right now; please try again later"],
  INTERNAL: ["ভেতরের ত্রুটি", "internal error"],
};
export class AdsStructureError extends Error {
  constructor(code, details) {
    super(MESSAGES[code]?.[1] ?? code);
    this.name = "AdsStructureError"; this.code = code;
    this.statusCode = ERROR_HTTP[code] ?? 500;
    if (details) this.details = details;
  }
}
export function fail(code, details) { throw new AdsStructureError(code, details); }
export function errorMessages(code) {
  const [bn, en] = MESSAGES[code] ?? MESSAGES.INTERNAL;
  return { bn, en };
}
