// Refund errors (steps 121-125): stable code + HTTP status + bn/en
// message. Messages never carry provider secrets or raw payloads.
export const ERROR_HTTP = Object.freeze({
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  VALIDATION_FAILED: 400,
  CARD_DATA_FORBIDDEN: 400,
  SECRET_DATA_FORBIDDEN: 400,
  IDEMPOTENCY_KEY_REQUIRED: 400,
  REASON_REQUIRED: 400,
  INVOICE_NOT_FOUND: 404,
  REFUND_NOT_FOUND: 404,
  NOT_FOUND: 404,
  METHOD_NOT_ALLOWED: 405,
  INVOICE_NOT_REFUNDABLE: 409,
  REFUND_STATE_INVALID: 409,
  IDEMPOTENCY_CONFLICT: 409,
  REFUND_EXCEEDS_PAID: 422,
  INVOICE_INVALID: 422,
  PROVIDER_NOT_CONFIGURED: 503,
  PROVIDER_DISABLED: 503,
  PROVIDER_UNAVAILABLE: 502,
  PROVIDER_BAD_RESPONSE: 502,
  SETTLEMENT_PENDING: 502,
  RATE_LIMITED: 429,
  INVALID_PROVIDER: 400,
  INTERNAL: 500,
});

const MESSAGES = {
  UNAUTHENTICATED: ["প্রবেশ করুন", "sign in required"],
  FORBIDDEN: ["এই কাজের অনুমতি নেই", "not allowed for this role"],
  VALIDATION_FAILED: ["তথ্য ঠিক নয়", "invalid input"],
  CARD_DATA_FORBIDDEN: ["কার্ডের তথ্য এখানে দেওয়া যায় না", "card data must never be sent here"],
  SECRET_DATA_FORBIDDEN: ["গোপন তথ্য এখানে পাঠানো যাবে না", "secret fields must never be sent here"],
  IDEMPOTENCY_KEY_REQUIRED: ["idempotency চাবি দরকার", "idempotency key required"],
  REASON_REQUIRED: ["কারণ লিখুন", "a reason is required"],
  INVOICE_NOT_FOUND: ["চালান পাওয়া যায়নি", "invoice not found"],
  REFUND_NOT_FOUND: ["ফেরত আবেদন পাওয়া যায়নি", "refund not found"],
  NOT_FOUND: ["পাওয়া যায়নি", "not found"],
  METHOD_NOT_ALLOWED: ["পদ্ধতি অনুমোদিত নয়", "method not allowed"],
  INVOICE_NOT_REFUNDABLE: ["এই চালানে ফেরত হয় না", "this invoice cannot be refunded"],
  REFUND_STATE_INVALID: ["ফেরতের বর্তমান অবস্থায় এই কাজ হয় না", "refund state does not allow this"],
  IDEMPOTENCY_CONFLICT: ["একই চাবিতে ভিন্ন অনুরোধ", "same idempotency key with a different request"],
  REFUND_EXCEEDS_PAID: ["ফেরতের মোট পরিশোধিত অঙ্ক ছাড়িয়ে যায়", "total refunds would exceed the paid amount"],
  INVOICE_INVALID: ["চালানের পরিশোধিত অঙ্ক/মুদ্রা ঠিক নয়", "invoice paid amount/currency invalid"],
  PROVIDER_NOT_CONFIGURED: ["ফেরত সরবরাহকারী এখনো চালু হয়নি", "refund provider is not configured yet"],
  PROVIDER_DISABLED: ["ফেরত সরবরাহকারী বন্ধ আছে", "refund provider is disabled"],
  PROVIDER_UNAVAILABLE: ["সরবরাহকারীর উত্তর পাওয়া যায়নি, আবার চেষ্টা করুন", "provider did not answer; retry"],
  PROVIDER_BAD_RESPONSE: ["সরবরাহকারীর উত্তর বোঝা যায়নি", "provider returned an unusable response"],
  SETTLEMENT_PENDING: ["ফেরত মীমাংসা বাকি আছে", "refund settlement is still pending"],
  RATE_LIMITED: ["অনেকবার চেষ্টা হয়েছে, পরে আবার করুন", "too many attempts; try again later"],
  INVALID_PROVIDER: ["সরবরাহকারী নিবন্ধন ঠিক নয়", "invalid provider registration"],
  INTERNAL: ["ভেতরের ত্রুটি", "internal error"],
};

export function errorMessage(code, locale = "bn") {
  const m = MESSAGES[code] ?? MESSAGES.INTERNAL;
  return locale === "en" ? m[1] : m[0];
}
export function errorMessages(code) {
  return { bn: errorMessage(code, "bn"), en: errorMessage(code, "en") };
}

export class RefundError extends Error {
  constructor(code, details = undefined) {
    super(errorMessage(code, "en"));
    this.name = "RefundError";
    this.code = code;
    this.statusCode = ERROR_HTTP[code] ?? 500;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, details) => { throw new RefundError(code, details); };
