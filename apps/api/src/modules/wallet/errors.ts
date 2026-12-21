/**
 * Wallet module errors.
 *
 * Every failure carries a machine-readable code (architecture 04: error
 * code + human message in Bangla and English) and an HTTP status the
 * shared server layer can return verbatim. Codes named in the developer
 * docs (volume 01, chapter 5) are used exactly as written there.
 */

export type WalletErrorCode =
  | "WALLET_NOT_ACTIVE"
  | "WALLET_NOT_FOUND"
  | "WALLET_FROZEN"
  | "WALLET_DISABLED"
  | "BALANCE_MISMATCH"
  | "INSUFFICIENT_FUNDS"
  | "TOPUP_FAILED"
  | "TRANSFER_BLOCKED"
  | "ESCROW_CONFLICT"
  | "PAYOUT_REJECTED"
  | "POINTS_INSUFFICIENT"
  | "LIMIT_EXCEEDED"
  | "KYC_TIER_INSUFFICIENT"
  | "IDEMPOTENCY_CONFLICT"
  | "IDEMPOTENCY_KEY_REQUIRED"
  | "INVALID_AMOUNT"
  | "INVALID_CURRENCY"
  | "CURRENCY_MISMATCH"
  | "TENANT_MISMATCH"
  | "FORBIDDEN"
  | "VALIDATION_FAILED"
  | "STEP_UP_REQUIRED"
  | "DESTINATION_NOT_VERIFIED"
  | "LEDGER_UNBALANCED"
  | "LEDGER_TX_NOT_FOUND"
  | "LEDGER_REVERSAL_NOT_ALLOWED";

const MESSAGES: Record<WalletErrorCode, { bn: string; en: string; status: number }> = {
  WALLET_NOT_ACTIVE: {
    bn: "ওয়ালেট সক্রিয় নয়। লাইসেন্সধারী প্রোভাইডার যুক্ত না হওয়া পর্যন্ত অর্থ চলাচল হবে না।",
    en: "Wallet is not active. No money moves until a licensed provider is connected.",
    status: 409,
  },
  WALLET_NOT_FOUND: { bn: "ওয়ালেট পাওয়া যায়নি।", en: "Wallet not found.", status: 404 },
  WALLET_FROZEN: {
    bn: "ওয়ালেট স্থগিত আছে। কারণ ও আপিলের পথ বিবরণে দেওয়া আছে।",
    en: "Wallet is frozen. The reason and appeal path are in the wallet details.",
    status: 409,
  },
  WALLET_DISABLED: {
    bn: "ওয়ালেট সেবা বন্ধ আছে।",
    en: "Wallet service is disabled (kill-switch).",
    status: 503,
  },
  BALANCE_MISMATCH: {
    bn: "খাতার হিসাব মিলছে না। মিলানোর প্রক্রিয়া শুরু করতে হবে।",
    en: "Ledger balance does not reconcile. A reconciliation process is required.",
    status: 409,
  },
  INSUFFICIENT_FUNDS: {
    bn: "উপলব্ধ ব্যালেন্স যথেষ্ট নয়।",
    en: "Insufficient available balance.",
    status: 409,
  },
  TOPUP_FAILED: {
    bn: "অর্থ যোগ নিশ্চিত হয়নি, তাই ব্যালেন্স বাড়েনি।",
    en: "Top-up was not confirmed, so the balance did not increase.",
    status: 409,
  },
  TRANSFER_BLOCKED: {
    bn: "স্থানান্তর আটকানো হয়েছে।",
    en: "Transfer blocked.",
    status: 409,
  },
  ESCROW_CONFLICT: {
    bn: "এসক্রো অবস্থা এই কাজের অনুমতি দেয় না।",
    en: "Escrow state does not allow this operation.",
    status: 409,
  },
  PAYOUT_REJECTED: {
    bn: "উত্তোলন গ্রহণ করা হয়নি।",
    en: "Payout rejected.",
    status: 409,
  },
  POINTS_INSUFFICIENT: {
    bn: "পয়েন্ট যথেষ্ট নয়। পয়েন্ট অর্থ নয়।",
    en: "Insufficient points. Points are not money.",
    status: 409,
  },
  LIMIT_EXCEEDED: { bn: "সীমা অতিক্রম হয়েছে।", en: "Limit exceeded.", status: 409 },
  KYC_TIER_INSUFFICIENT: {
    bn: "যাচাই স্তর যথেষ্ট নয়; প্রয়োজনীয় ধাপ শেষ করুন।",
    en: "Verification tier is insufficient; complete the required step.",
    status: 403,
  },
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
  CURRENCY_MISMATCH: { bn: "মুদ্রা মিলছে না।", en: "Currency mismatch.", status: 400 },
  TENANT_MISMATCH: {
    bn: "এই তথ্য আপনার প্রতিষ্ঠানের নয়।",
    en: "This record does not belong to your tenant.",
    status: 403,
  },
  FORBIDDEN: { bn: "অনুমতি নেই।", en: "Forbidden.", status: 403 },
  VALIDATION_FAILED: { bn: "তথ্য যাচাই ব্যর্থ।", en: "Validation failed.", status: 400 },
  STEP_UP_REQUIRED: {
    bn: "এই কাজে নতুন করে পরিচয় যাচাই আবশ্যক।",
    en: "Step-up verification is required for this operation.",
    status: 403,
  },
  DESTINATION_NOT_VERIFIED: {
    bn: "প্রাপক মাধ্যমের মালিকানা যাচাই হয়নি।",
    en: "Payout destination ownership is not verified.",
    status: 403,
  },
  LEDGER_UNBALANCED: {
    bn: "খাতার প্রবেশ মিলছে না; লেনদেন লেখা হয়নি।",
    en: "Ledger entries do not balance; nothing was written.",
    status: 500,
  },
  LEDGER_TX_NOT_FOUND: {
    bn: "খতিয়ানের লেনদেন পাওয়া যায়নি।",
    en: "Ledger transaction not found.",
    status: 404,
  },
  LEDGER_REVERSAL_NOT_ALLOWED: {
    bn: "এই লেনদেনের সংশোধনী নথি করা যাবে না।",
    en: "This transaction cannot be reversed.",
    status: 409,
  },
};

export class WalletError extends Error {
  readonly code: WalletErrorCode;
  readonly status: number;
  readonly messageBn: string;
  readonly details: Record<string, unknown> | undefined;

  constructor(code: WalletErrorCode, details?: Record<string, unknown>) {
    const meta = MESSAGES[code];
    super(meta.en);
    this.name = "WalletError";
    this.code = code;
    this.status = meta.status;
    this.messageBn = meta.bn;
    this.details = details;
  }
}

export function walletErrorBody(err: WalletError, requestId: string): Record<string, unknown> {
  return {
    error: {
      code: err.code,
      message: { bn: err.messageBn, en: err.message },
      ...(err.details ? { details: err.details } : {}),
    },
    requestId,
  };
}
