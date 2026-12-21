// Payment-adapter errors (steps 111-115): stable code + HTTP status +
// bn/en message. Messages never carry provider secrets or raw payloads.
export const ERROR_HTTP = Object.freeze({
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  VALIDATION_FAILED: 400,
  CARD_DATA_FORBIDDEN: 400,
  SECRET_DATA_FORBIDDEN: 400,
  IDEMPOTENCY_KEY_REQUIRED: 400,
  RETURN_URL_NOT_ALLOWED: 400,
  INVOICE_NOT_FOUND: 404,
  ATTEMPT_NOT_FOUND: 404,
  NOT_FOUND: 404,
  METHOD_NOT_ALLOWED: 405,
  INVOICE_ALREADY_PAID: 409,
  INVOICE_NOT_PAYABLE: 409,
  ACTIVE_ATTEMPT_EXISTS: 409,
  IDEMPOTENCY_CONFLICT: 409,
  PROVIDER_CURRENCY_UNSUPPORTED: 422,
  INVOICE_INVALID: 422,
  PROVIDER_NOT_CONFIGURED: 503,
  PROVIDER_DISABLED: 503,
  PROVIDER_UNAVAILABLE: 502,
  PROVIDER_BAD_RESPONSE: 502,
  VERIFY_UNAVAILABLE: 502,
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
  RETURN_URL_NOT_ALLOWED: ["ফেরত-ঠিকানা অনুমোদিত নয়", "return URL not allowed"],
  INVOICE_NOT_FOUND: ["চালান পাওয়া যায়নি", "invoice not found"],
  ATTEMPT_NOT_FOUND: ["পরিশোধ প্রচেষ্টা পাওয়া যায়নি", "payment attempt not found"],
  NOT_FOUND: ["পাওয়া যায়নি", "not found"],
  METHOD_NOT_ALLOWED: ["পদ্ধতি অনুমোদিত নয়", "method not allowed"],
  INVOICE_ALREADY_PAID: ["চালান ইতিমধ্যে পরিশোধিত", "invoice already paid"],
  INVOICE_NOT_PAYABLE: ["চালান পরিশোধযোগ্য নয়", "invoice is not payable"],
  ACTIVE_ATTEMPT_EXISTS: ["এই চালানের পরিশোধ চলছে", "a payment for this invoice is already in progress"],
  IDEMPOTENCY_CONFLICT: ["একই চাবিতে ভিন্ন অনুরোধ", "same idempotency key with a different request"],
  PROVIDER_CURRENCY_UNSUPPORTED: ["এই মুদ্রা সরবরাহকারী নেয় না", "provider does not support this currency"],
  INVOICE_INVALID: ["চালানের অঙ্ক/মুদ্রা ঠিক নয়", "invoice amount/currency invalid"],
  PROVIDER_NOT_CONFIGURED: ["পরিশোধ সরবরাহকারী এখনো চালু হয়নি", "payment provider is not configured yet"],
  PROVIDER_DISABLED: ["পরিশোধ সরবরাহকারী বন্ধ আছে", "payment provider is disabled"],
  PROVIDER_UNAVAILABLE: ["সরবরাহকারীর উত্তর পাওয়া যায়নি, আবার চেষ্টা করুন", "provider did not answer; retry verification"],
  PROVIDER_BAD_RESPONSE: ["সরবরাহকারীর উত্তর বোঝা যায়নি", "provider returned an unusable response"],
  VERIFY_UNAVAILABLE: ["যাচাই এখন করা যাচ্ছে না", "verification is not available for this attempt"],
  SETTLEMENT_PENDING: ["পরিশোধ মীমাংসা বাকি আছে", "settlement is still pending"],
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

export class PaymentAdapterError extends Error {
  constructor(code, details = undefined) {
    super(errorMessage(code, "en"));
    this.name = "PaymentAdapterError";
    this.code = code;
    this.statusCode = ERROR_HTTP[code] ?? 500;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, details) => { throw new PaymentAdapterError(code, details); };
