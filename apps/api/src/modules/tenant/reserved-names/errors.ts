/**
 * Reserved-names errors (steps 46-50). Messages in Bangla and English
 * with the same meaning; the reserved message never names the matched
 * word, so an ops-added (brand-protection) target is not leaked.
 */
export type ReservedNamesErrorCode =
  | "VALIDATION_ERROR"
  | "NAME_RESERVED"
  | "RESERVED_LIST_UNAVAILABLE"
  | "RESERVED_RATE_LIMITED"
  | "PERMISSION_DENIED"
  | "ACTOR_REQUIRED"
  | "REASON_REQUIRED"
  | "STATIC_NAME_NOT_REMOVABLE"
  | "DYNAMIC_NAME_NOT_FOUND";

const CATALOG: Record<
  ReservedNamesErrorCode,
  { status: number; en: string; bn: string }
> = {
  VALIDATION_ERROR: {
    status: 400,
    en: "The request data is invalid.",
    bn: "অনুরোধের তথ্য সঠিক নয়।",
  },
  NAME_RESERVED: {
    status: 422,
    en: "This name is reserved or too similar to a reserved name.",
    bn: "এই নাম সংরক্ষিত, অথবা সংরক্ষিত নামের খুব কাছাকাছি।",
  },
  RESERVED_LIST_UNAVAILABLE: {
    status: 503,
    en: "Name checking is temporarily unavailable. No name was approved.",
    bn: "নাম যাচাই সাময়িকভাবে বন্ধ আছে। কোনো নাম অনুমোদিত হয়নি।",
  },
  RESERVED_RATE_LIMITED: {
    status: 429,
    en: "Too many name checks. Try again later.",
    bn: "নাম যাচাইয়ের চেষ্টা বেশি হয়ে গেছে। পরে আবার চেষ্টা করুন।",
  },
  PERMISSION_DENIED: {
    status: 403,
    en: "You do not have permission for this action.",
    bn: "এই কাজের অনুমতি আপনার নেই।",
  },
  ACTOR_REQUIRED: {
    status: 400,
    en: "Changing the reserved list requires an actor.",
    bn: "সংরক্ষিত তালিকা বদলাতে অভিনেতা আবশ্যক।",
  },
  REASON_REQUIRED: {
    status: 400,
    en: "Changing the reserved list requires a reason.",
    bn: "সংরক্ষিত তালিকা বদলাতে কারণ আবশ্যক।",
  },
  STATIC_NAME_NOT_REMOVABLE: {
    status: 422,
    en: "A built-in reserved name cannot be removed.",
    bn: "ব্যবস্থার নিজস্ব সংরক্ষিত নাম সরানো যায় না।",
  },
  DYNAMIC_NAME_NOT_FOUND: {
    status: 404,
    en: "This name is not on the ops-added reserved list.",
    bn: "এই নাম ops-যোগ করা সংরক্ষিত তালিকায় নেই।",
  },
};

export class ReservedNamesError extends Error {
  readonly code: ReservedNamesErrorCode;
  readonly status: number;
  readonly messageBn: string;
  readonly details: Record<string, unknown> | undefined;

  constructor(
    code: ReservedNamesErrorCode,
    details?: Record<string, unknown>,
  ) {
    const entry = CATALOG[code];
    super(entry.en);
    this.name = "ReservedNamesError";
    this.code = code;
    this.status = entry.status;
    this.messageBn = entry.bn;
    this.details = details;
  }

  toBody(requestId: string): {
    error: {
      code: ReservedNamesErrorCode;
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

export function reservedMessage(): { en: string; bn: string } {
  const entry = CATALOG.NAME_RESERVED;
  return { en: entry.en, bn: entry.bn };
}
