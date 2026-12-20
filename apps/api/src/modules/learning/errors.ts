/**
 * Learning module errors.
 *
 * Every failure carries a stable machine code plus a human message in Bangla
 * and English (architecture rule: errors are machine-readable and bilingual).
 * HTTP status lives here so the route layer never invents its own mapping.
 */

export type LearningErrorCode =
  | "VALIDATION"
  | "UNAUTHENTICATED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "CONFLICT"
  | "INVALID_TRANSITION"
  | "PAYMENT_REQUIRED"
  | "PREREQUISITE_NOT_MET"
  | "ATTEMPT_LIMIT"
  | "MODULE_DISABLED"
  | "METHOD_NOT_ALLOWED";

const STATUS: Record<LearningErrorCode, number> = {
  VALIDATION: 400,
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  INVALID_TRANSITION: 409,
  PAYMENT_REQUIRED: 402,
  PREREQUISITE_NOT_MET: 422,
  ATTEMPT_LIMIT: 422,
  MODULE_DISABLED: 503,
  METHOD_NOT_ALLOWED: 405,
};

const MESSAGES: Record<LearningErrorCode, { bn: string; en: string }> = {
  VALIDATION: { bn: "তথ্য ঠিকভাবে দেওয়া হয়নি।", en: "The submitted data is invalid." },
  UNAUTHENTICATED: { bn: "আগে লগইন করুন।", en: "Please sign in first." },
  FORBIDDEN: { bn: "এই কাজের অনুমতি আপনার নেই।", en: "You do not have permission for this action." },
  NOT_FOUND: { bn: "খুঁজে পাওয়া যায়নি।", en: "Not found." },
  CONFLICT: { bn: "একই তথ্য আগেই আছে বা বদলে গেছে।", en: "The record already exists or has changed." },
  INVALID_TRANSITION: { bn: "এই অবস্থা থেকে ওই অবস্থায় যাওয়া যায় না।", en: "That state change is not allowed from the current state." },
  PAYMENT_REQUIRED: { bn: "এই কোর্সে ভর্তির আগে পরিশোধ যাচাই দরকার।", en: "Verified payment is required before enrolling in this course." },
  PREREQUISITE_NOT_MET: { bn: "আগের প্রয়োজনীয় কোর্স শেষ করা হয়নি।", en: "A prerequisite course has not been completed." },
  ATTEMPT_LIMIT: { bn: "চেষ্টার সীমা শেষ।", en: "The attempt limit has been reached." },
  MODULE_DISABLED: { bn: "শেখা মডিউল সাময়িকভাবে বন্ধ আছে।", en: "The learning module is temporarily disabled." },
  METHOD_NOT_ALLOWED: { bn: "এই পদ্ধতিতে অনুরোধ করা যায় না।", en: "This method is not allowed for this route." },
};

export class LearningError extends Error {
  readonly code: LearningErrorCode;
  readonly status: number;
  readonly messageBn: string;
  readonly messageEn: string;
  readonly field: string | null;

  constructor(code: LearningErrorCode, detailEn?: string, field?: string) {
    const base = MESSAGES[code];
    super(detailEn ?? base.en);
    this.name = "LearningError";
    this.code = code;
    this.status = STATUS[code];
    this.messageBn = base.bn;
    this.messageEn = detailEn ?? base.en;
    this.field = field ?? null;
  }

  toJSON(): { code: string; messageBn: string; messageEn: string; field: string | null } {
    return { code: this.code, messageBn: this.messageBn, messageEn: this.messageEn, field: this.field };
  }
}

export function validation(detailEn: string, field: string): LearningError {
  return new LearningError("VALIDATION", detailEn, field);
}

export function notFound(what: string): LearningError {
  // Deliberately identical for "does not exist" and "belongs to another
  // tenant": cross-tenant probing must not learn that a record exists.
  return new LearningError("NOT_FOUND", `${what} not found.`);
}

export function forbidden(detailEn = "You do not have permission for this action."): LearningError {
  return new LearningError("FORBIDDEN", detailEn);
}
