/**
 * Payout module errors (steps 126-130).
 *
 * Machine-readable code + bn/en message + HTTP status, matching the
 * repo error contract. Error details NEVER carry amounts, destination
 * details or provider payloads: a rejection must not become an oracle
 * for someone else's money or recipient.
 */

export type PayoutErrorCode =
  | "PAYOUT_NOT_FOUND"
  | "BATCH_NOT_FOUND"
  | "FORBIDDEN"
  | "VALIDATION_FAILED"
  | "STEP_UP_REQUIRED"
  | "INSUFFICIENT_BALANCE"
  | "INSUFFICIENT_AFTER_REFUND"
  | "DESTINATION_NOT_VERIFIED"
  | "DESTINATION_CHANGED"
  | "ACCOUNT_NOT_ACTIVE"
  | "LEDGER_MISMATCH"
  | "IDEMPOTENCY_CONFLICT"
  | "IDEMPOTENCY_KEY_REQUIRED"
  | "INVALID_STATE"
  | "SAME_APPROVER"
  | "APPROVER_CANNOT_DISPATCH"
  | "PROVIDER_NOT_CONFIGURED"
  | "PROVIDER_DISABLED"
  | "PROVIDER_CURRENCY_UNSUPPORTED"
  | "RECONCILE_REQUIRED"
  | "RECONCILE_NOT_SUPPORTED"
  | "SETTLEMENT_PENDING"
  | "RATE_LIMITED"
  | "PAYOUT_DISABLED"
  | "SENSITIVE_DATA_FORBIDDEN";

const MESSAGES: Record<PayoutErrorCode, { bn: string; en: string; status: number }> = {
  PAYOUT_NOT_FOUND: { bn: "পেআউট আবেদন পাওয়া যায়নি।", en: "Payout request not found.", status: 404 },
  BATCH_NOT_FOUND: { bn: "পেআউট ব্যাচ পাওয়া যায়নি।", en: "Payout batch not found.", status: 404 },
  FORBIDDEN: { bn: "অনুমতি নেই।", en: "Forbidden.", status: 403 },
  VALIDATION_FAILED: { bn: "তথ্য যাচাই ব্যর্থ।", en: "Validation failed.", status: 400 },
  STEP_UP_REQUIRED: {
    bn: "নিরাপত্তার জন্য আবার পরিচয় যাচাই করুন।",
    en: "Please re-verify your identity for this sensitive action.",
    status: 403,
  },
  INSUFFICIENT_BALANCE: {
    bn: "ব্যবহারযোগ্য ব্যালেন্স এই অঙ্কের জন্য যথেষ্ট নয়।",
    en: "The available balance does not cover this amount.",
    status: 422,
  },
  INSUFFICIENT_AFTER_REFUND: {
    bn: "ফেরতের কারণে আয় কমে গেছে; এই পেআউট এখন পাঠানো যাবে না।",
    en: "Earnings fell after a refund; this payout cannot proceed now.",
    status: 409,
  },
  DESTINATION_NOT_VERIFIED: {
    bn: "প্রাপকের তথ্য যাচাই করা নেই।",
    en: "The payout destination is not verified.",
    status: 422,
  },
  DESTINATION_CHANGED: {
    bn: "প্রাপকের তথ্য বদলেছে; ফের যাচাই ও দ্বিতীয় অনুমোদন লাগবে।",
    en: "The destination changed; re-verification and a second approval are required.",
    status: 409,
  },
  ACCOUNT_NOT_ACTIVE: {
    bn: "আয়ের হিসাব সক্রিয় নয়, তাই পেআউট আবেদন করা যাবে না।",
    en: "The earnings account is not active, so no payout can be requested.",
    status: 409,
  },
  LEDGER_MISMATCH: {
    bn: "খাতার হিসাব মিলছে না, তাই পেআউট এগোনো যাবে না।",
    en: "The ledger does not reconcile, so the payout cannot proceed.",
    status: 409,
  },
  IDEMPOTENCY_CONFLICT: {
    bn: "একই চাবিতে ভিন্ন অনুরোধ এসেছে।",
    en: "The same idempotency key was used with a different request.",
    status: 409,
  },
  IDEMPOTENCY_KEY_REQUIRED: {
    bn: "idempotency চাবি দরকার।",
    en: "An idempotency key is required.",
    status: 400,
  },
  INVALID_STATE: {
    bn: "এই অবস্থায় এই কাজ করা যাবে না।",
    en: "This action is not allowed in the current state.",
    status: 409,
  },
  SAME_APPROVER: {
    bn: "একই অ্যাডমিন দুইবার অনুমোদন দিতে পারবেন না।",
    en: "The same admin cannot approve twice.",
    status: 409,
  },
  APPROVER_CANNOT_DISPATCH: {
    bn: "যিনি অনুমোদন দিয়েছেন তিনি পাঠাতে পারবেন না; অন্য অ্যাডমিন লাগবে।",
    en: "The approver cannot dispatch; a different admin is required.",
    status: 403,
  },
  PROVIDER_NOT_CONFIGURED: {
    bn: "লাইসেন্সপ্রাপ্ত পেআউট সরবরাহকারী এখনো যুক্ত হয়নি; পেআউট আটকে আছে।",
    en: "No licensed payout provider is connected yet; the payout is blocked, not paid.",
    status: 503,
  },
  PROVIDER_DISABLED: {
    bn: "পেআউট সরবরাহকারী বন্ধ আছে; পেআউট আটকে আছে।",
    en: "The payout provider is disabled; the payout is blocked, not paid.",
    status: 503,
  },
  PROVIDER_CURRENCY_UNSUPPORTED: {
    bn: "সরবরাহকারী এই মুদ্রায় পেআউট দেয় না।",
    en: "The provider does not pay out in this currency.",
    status: 422,
  },
  RECONCILE_REQUIRED: {
    bn: "সরবরাহকারীর ফলাফল অজানা; আগে মিলিয়ে দেখতে হবে, আবার পাঠানো যাবে না।",
    en: "The provider outcome is unknown; reconcile first, do not re-send blindly.",
    status: 409,
  },
  RECONCILE_NOT_SUPPORTED: {
    bn: "সরবরাহকারীর কাছে অবস্থা যাচাইয়ের পথ নেই; পেআউট আটকে আছে।",
    en: "The provider offers no status check; the payout stays blocked.",
    status: 503,
  },
  SETTLEMENT_PENDING: {
    bn: "সরবরাহকারী পাঠিয়েছে, কিন্তু খতিয়ানে এন্ট্রি বাকি আছে।",
    en: "The provider sent the money, but the ledger settlement entry is still pending.",
    status: 502,
  },
  RATE_LIMITED: {
    bn: "অনেকবার চেষ্টা হয়েছে; পরে আবার করুন।",
    en: "Too many attempts; please try again later.",
    status: 429,
  },
  PAYOUT_DISABLED: { bn: "পেআউট সেবা বন্ধ আছে।", en: "Payout service is disabled (kill-switch).", status: 503 },
  SENSITIVE_DATA_FORBIDDEN: {
    bn: "কাঁচা ব্যাংক, কার্ড বা গোপন তথ্য এখানে পাঠানো যাবে না।",
    en: "Raw bank, card or secret data must never be sent here.",
    status: 400,
  },
};

export class PayoutError extends Error {
  readonly code: PayoutErrorCode;
  readonly status: number;
  readonly messageBn: string;
  readonly details: Record<string, unknown> | undefined;

  constructor(code: PayoutErrorCode, details?: Record<string, unknown>) {
    const meta = MESSAGES[code];
    super(meta.en);
    this.name = "PayoutError";
    this.code = code;
    this.status = meta.status;
    this.messageBn = meta.bn;
    this.details = details;
  }
}

export function payoutErrorBody(err: PayoutError, requestId: string): Record<string, unknown> {
  return {
    error: {
      code: err.code,
      message: { bn: err.messageBn, en: err.message },
      ...(err.details ? { details: err.details } : {}),
    },
    requestId,
  };
}
