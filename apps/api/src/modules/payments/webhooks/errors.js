// Webhook-verification errors (steps 116-120): stable code + HTTP status
// + bn/en message. Messages never carry provider secrets or raw bodies.
export const ERROR_HTTP = Object.freeze({
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  VALIDATION_FAILED: 400,
  RAW_BODY_REQUIRED: 400,
  SIGNATURE_INVALID: 400,
  TIMESTAMP_STALE: 400,
  MALFORMED_BODY: 400,
  PAYLOAD_TOO_LARGE: 413,
  PROVIDER_NOT_CONFIGURED: 404,
  PROVIDER_DISABLED: 503,
  WEBHOOK_NOT_CONFIGURED: 503,
  EVENT_NOT_FOUND: 404,
  NOT_FOUND: 404,
  METHOD_NOT_ALLOWED: 405,
  EVENT_CONFLICT: 409,
  RATE_LIMITED: 429,
  SETTLEMENT_PENDING: 502,
  INVALID_PROVIDER: 400,
  INTERNAL: 500,
});

const MESSAGES = {
  UNAUTHENTICATED: ["প্রবেশ করুন", "sign in required"],
  FORBIDDEN: ["এই কাজের অনুমতি নেই", "not allowed for this role"],
  VALIDATION_FAILED: ["তথ্য ঠিক নয়", "invalid input"],
  RAW_BODY_REQUIRED: ["কাঁচা দেহ দরকার", "raw request body is required"],
  SIGNATURE_INVALID: ["স্বাক্ষর মেলেনি", "webhook signature does not match"],
  TIMESTAMP_STALE: ["ঘটনার সময় পুরোনো", "webhook timestamp outside tolerance"],
  MALFORMED_BODY: ["ঘটনার দেহ বোঝা যায়নি", "webhook body is malformed"],
  PAYLOAD_TOO_LARGE: ["ঘটনার দেহ অনেক বড়", "webhook body is too large"],
  PROVIDER_NOT_CONFIGURED: ["সরবরাহকারী পাওয়া যায়নি", "payment provider is not configured"],
  PROVIDER_DISABLED: ["সরবরাহকারী বন্ধ আছে", "payment provider is disabled"],
  WEBHOOK_NOT_CONFIGURED: ["ওয়েবহুক এখনো চালু হয়নি", "webhook verification is not configured yet"],
  EVENT_NOT_FOUND: ["ঘটনা পাওয়া যায়নি", "webhook event not found"],
  NOT_FOUND: ["পাওয়া যায়নি", "not found"],
  METHOD_NOT_ALLOWED: ["পদ্ধতি অনুমোদিত নয়", "method not allowed"],
  EVENT_CONFLICT: ["একই পরিচয়ে ভিন্ন ঘটনা", "same event id with a different body"],
  RATE_LIMITED: ["অনেকবার চেষ্টা হয়েছে, পরে আবার করুন", "too many attempts; try again later"],
  SETTLEMENT_PENDING: ["পরিশোধ মীমাংসা বাকি আছে", "settlement is still pending"],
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

export class WebhookError extends Error {
  constructor(code, details = undefined) {
    super(errorMessage(code, "en"));
    this.name = "WebhookError";
    this.code = code;
    this.statusCode = ERROR_HTTP[code] ?? 500;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, details) => { throw new WebhookError(code, details); };
