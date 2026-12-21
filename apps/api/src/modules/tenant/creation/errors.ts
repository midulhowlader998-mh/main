/**
 * Tenant-creation errors (steps 36-40). Slug/kind/quota failures reuse
 * TenantError from ../errors.ts so existing clients see one catalog;
 * only creation-specific failures live here.
 */
export type CreationErrorCode =
  | "ACCOUNT_NOT_ELIGIBLE"
  | "IDEMPOTENCY_CONFLICT"
  | "CREATION_RATE_LIMITED"
  | "CREATION_FAILED"
  | "CREATION_NOT_FOUND";

const CATALOG: Record<CreationErrorCode, { status: number; en: string; bn: string }> = {
  ACCOUNT_NOT_ELIGIBLE: {
    status: 403,
    en: "This account cannot create a tenant.",
    bn: "এই অ্যাকাউন্ট প্রতিষ্ঠান তৈরি করতে পারবে না।",
  },
  IDEMPOTENCY_CONFLICT: {
    status: 409,
    en: "This idempotency key was already used with different data.",
    bn: "এই idempotency key আগেই ভিন্ন তথ্যে ব্যবহৃত হয়েছে।",
  },
  CREATION_RATE_LIMITED: {
    status: 429,
    en: "Too many creation attempts. Try again later.",
    bn: "তৈরির চেষ্টা বেশি হয়ে গেছে। পরে আবার চেষ্টা করুন।",
  },
  CREATION_FAILED: {
    status: 500,
    en: "Tenant creation failed and was rolled back or recorded honestly.",
    bn: "প্রতিষ্ঠান তৈরি ব্যর্থ হয়েছে; পেছানো হয়েছে বা সৎভাবে লিপিবদ্ধ আছে।",
  },
  CREATION_NOT_FOUND: {
    status: 404,
    en: "No creation record for this key.",
    bn: "এই key-এর জন্য কোনো তৈরির রেকর্ড নেই।",
  },
};

export class CreationError extends Error {
  readonly code: CreationErrorCode;
  readonly status: number;
  readonly messageBn: string;
  readonly details: Record<string, unknown> | undefined;

  constructor(code: CreationErrorCode, details?: Record<string, unknown>) {
    const entry = CATALOG[code];
    super(entry.en);
    this.name = "CreationError";
    this.code = code;
    this.status = entry.status;
    this.messageBn = entry.bn;
    this.details = details;
  }

  toBody(requestId: string): {
    error: {
      code: CreationErrorCode;
      message: { en: string; bn: string };
      details: Record<string, unknown> | undefined;
    };
    requestId: string;
  } {
    return {
      error: {
        code: this.code,
        message: { en: this.message, bn: this.messageBn },
        details: this.details,
      },
      requestId,
    };
  }
}
