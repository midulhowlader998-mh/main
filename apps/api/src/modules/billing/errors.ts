/**
 * Billing module errors. Codes named in developer docs vol.01 ch.6 are
 * used exactly; every error carries bn/en messages (architecture 04).
 */

export type BillingErrorCode =
  | "PRICE_NOT_FOUND"
  | "CHECKOUT_INVALID"
  | "GATEWAY_UNAVAILABLE"
  | "WEBHOOK_SIGNATURE_INVALID"
  | "SUBSCRIPTION_STATE_INVALID"
  | "INVOICE_NOT_FOUND"
  | "REFUND_NOT_ALLOWED"
  | "SPLIT_MISMATCH"
  | "PAYMENT_NOT_FOUND"
  | "PAYMENT_AMOUNT_MISMATCH"
  | "BILLING_DISABLED"
  | "IDEMPOTENCY_CONFLICT"
  | "IDEMPOTENCY_KEY_REQUIRED"
  | "INVALID_AMOUNT"
  | "INVALID_CURRENCY"
  | "FORBIDDEN"
  | "VALIDATION_FAILED";

const MESSAGES: Record<BillingErrorCode, { bn: string; en: string; status: number }> = {
  PRICE_NOT_FOUND: { bn: "দাম পাওয়া যায়নি।", en: "Price not found.", status: 404 },
  CHECKOUT_INVALID: {
    bn: "চেকআউট সেশন বৈধ নয় বা মেয়াদ শেষ। নতুন সেশন শুরু করুন।",
    en: "Checkout session is invalid or expired. Start a new session.",
    status: 409,
  },
  GATEWAY_UNAVAILABLE: {
    bn: "পেমেন্ট গেটওয়ে এখন অনুপলব্ধ। কোনো অর্থ কাটা হয়নি।",
    en: "Payment gateway is unavailable. No money was taken.",
    status: 503,
  },
  WEBHOOK_SIGNATURE_INVALID: {
    bn: "ওয়েবহুক স্বাক্ষর যাচাই ব্যর্থ; ঘটনা গ্রহণ হয়নি।",
    en: "Webhook signature verification failed; event not accepted.",
    status: 400,
  },
  SUBSCRIPTION_STATE_INVALID: {
    bn: "সাবস্ক্রিপশনের বর্তমান অবস্থায় এই কাজ করা যায় না।",
    en: "Subscription state does not allow this operation.",
    status: 409,
  },
  INVOICE_NOT_FOUND: { bn: "চালান পাওয়া যায়নি।", en: "Invoice not found.", status: 404 },
  REFUND_NOT_ALLOWED: {
    bn: "এই ফেরত অনুমোদিত নয়। ফেরত মূল মাধ্যমেই যায়।",
    en: "Refund not allowed. Refunds go to the original payment method only.",
    status: 409,
  },
  SPLIT_MISMATCH: {
    bn: "ভাগের যোগফল মোট অঙ্কের সঙ্গে মিলছে না।",
    en: "Split shares do not add up to the total.",
    status: 409,
  },
  PAYMENT_NOT_FOUND: { bn: "পেমেন্ট পাওয়া যায়নি।", en: "Payment not found.", status: 404 },
  PAYMENT_AMOUNT_MISMATCH: {
    bn: "গেটওয়ের অঙ্ক চেকআউটের অঙ্কের সঙ্গে মিলছে না; সুবিধা খোলা হয়নি।",
    en: "Gateway amount does not match the checkout amount; nothing was unlocked.",
    status: 409,
  },
  BILLING_DISABLED: { bn: "বিলিং সেবা বন্ধ আছে।", en: "Billing service is disabled (kill-switch).", status: 503 },
  IDEMPOTENCY_CONFLICT: {
    bn: "একই পুনরাবৃত্তি-চাবি ভিন্ন অনুরোধে ব্যবহার হয়েছে।",
    en: "Idempotency key was already used with a different request.",
    status: 409,
  },
  IDEMPOTENCY_KEY_REQUIRED: {
    bn: "অর্থের কাজে পুনরাবৃত্তি-চাবি আবশ্যক।",
    en: "An idempotency key is required for money operations.",
    status: 400,
  },
  INVALID_AMOUNT: {
    bn: "অঙ্ক ক্ষুদ্রতম এককে ধনাত্মক পূর্ণসংখ্যা হতে হবে।",
    en: "Amount must be a positive integer in minor units.",
    status: 400,
  },
  INVALID_CURRENCY: { bn: "মুদ্রা সঠিক নয়।", en: "Invalid currency.", status: 400 },
  FORBIDDEN: { bn: "অনুমতি নেই।", en: "Forbidden.", status: 403 },
  VALIDATION_FAILED: { bn: "তথ্য যাচাই ব্যর্থ।", en: "Validation failed.", status: 400 },
};

export class BillingError extends Error {
  readonly code: BillingErrorCode;
  readonly status: number;
  readonly messageBn: string;
  readonly details: Record<string, unknown> | undefined;

  constructor(code: BillingErrorCode, details?: Record<string, unknown>) {
    const meta = MESSAGES[code];
    super(meta.en);
    this.name = "BillingError";
    this.code = code;
    this.status = meta.status;
    this.messageBn = meta.bn;
    this.details = details;
  }
}

export function billingErrorBody(err: BillingError, requestId: string): Record<string, unknown> {
  return {
    error: {
      code: err.code,
      message: { bn: err.messageBn, en: err.message },
      ...(err.details ? { details: err.details } : {}),
    },
    requestId,
  };
}
