/**
 * Balance module errors (steps 96-100).
 *
 * Machine-readable code + bn/en message + HTTP status, matching the
 * repo error contract. Error details NEVER carry amounts: a mismatch
 * or not-found response must not become an oracle for someone else's
 * money (design doc, threat table).
 */

export type BalanceErrorCode =
  | "BALANCE_NOT_FOUND"
  | "BALANCE_MISMATCH"
  | "BALANCE_UNSTABLE"
  | "BALANCE_DISABLED"
  | "BALANCE_RECOMPUTE_TOO_LARGE"
  | "FORBIDDEN"
  | "VALIDATION_FAILED";

const MESSAGES: Record<BalanceErrorCode, { bn: string; en: string; status: number }> = {
  BALANCE_NOT_FOUND: {
    bn: "ওয়ালেট পাওয়া যায়নি।",
    en: "Wallet not found.",
    status: 404,
  },
  BALANCE_MISMATCH: {
    bn: "খাতার হিসাব মিলছে না, তাই ব্যালেন্স দেখানো হচ্ছে না। মিলানোর প্রক্রিয়া শুরু করতে হবে।",
    en: "The ledger does not reconcile, so no balance is shown. A reconciliation process is required.",
    status: 409,
  },
  BALANCE_UNSTABLE: {
    bn: "ব্যালেন্স পড়ার সময় লেনদেন চলছিল; একটু পরে আবার চেষ্টা করুন।",
    en: "Transactions were in flight while the balance was read; please retry shortly.",
    status: 409,
  },
  BALANCE_DISABLED: {
    bn: "ব্যালেন্স সেবা বন্ধ আছে।",
    en: "Balance service is disabled (kill-switch).",
    status: 503,
  },
  BALANCE_RECOMPUTE_TOO_LARGE: {
    bn: "খতিয়ান এত বড় যে এই পথে পুনঃহিসাব করা যাচ্ছে না; আংশিক মান দেখানো হবে না।",
    en: "The ledger is too large to recompute on this path; no partial balance is shown.",
    status: 413,
  },
  FORBIDDEN: { bn: "অনুমতি নেই।", en: "Forbidden.", status: 403 },
  VALIDATION_FAILED: { bn: "তথ্য যাচাই ব্যর্থ।", en: "Validation failed.", status: 400 },
};

export class BalanceError extends Error {
  readonly code: BalanceErrorCode;
  readonly status: number;
  readonly messageBn: string;
  readonly details: Record<string, unknown> | undefined;

  constructor(code: BalanceErrorCode, details?: Record<string, unknown>) {
    const meta = MESSAGES[code];
    super(meta.en);
    this.name = "BalanceError";
    this.code = code;
    this.status = meta.status;
    this.messageBn = meta.bn;
    this.details = details;
  }
}

export function balanceErrorBody(err: BalanceError, requestId: string): Record<string, unknown> {
  return {
    error: {
      code: err.code,
      message: { bn: err.messageBn, en: err.message },
      ...(err.details ? { details: err.details } : {}),
    },
    requestId,
  };
}
