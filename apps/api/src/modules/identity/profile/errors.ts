/**
 * Profile errors (steps 51-55). Validation/forbidden/closed reuse the
 * identity catalog codes so existing clients see one vocabulary; only
 * profile-specific failures live here. Every error carries bn+en.
 */
export type ProfileErrorCode =
  | "VALIDATION_ERROR"
  | "PROFILE_FIELD_FORBIDDEN"
  | "PROFILE_NOT_FOUND"
  | "PROFILE_VERSION_CONFLICT"
  | "PROFILE_NAME_CHANGE_LIMITED"
  | "PROFILE_RATE_LIMITED"
  | "ACCOUNT_CLOSED"
  | "PERMISSION_DENIED"
  | "MODULE_DISABLED"
  | "PROFILE_FAILED";

const CATALOG: Record<ProfileErrorCode, { status: number; en: string; bn: string }> = {
  VALIDATION_ERROR: {
    status: 400,
    en: "The request data is invalid.",
    bn: "অনুরোধের তথ্য সঠিক নয়।",
  },
  PROFILE_FIELD_FORBIDDEN: {
    status: 403,
    en: "This profile field cannot be changed here.",
    bn: "এই প্রোফাইল ক্ষেত্রটি এখান থেকে বদলানো যাবে না।",
  },
  PROFILE_NOT_FOUND: {
    status: 404,
    en: "No profile was found.",
    bn: "কোনো প্রোফাইল পাওয়া যায়নি।",
  },
  PROFILE_VERSION_CONFLICT: {
    status: 409,
    en: "This profile changed on another device. Reload and try again.",
    bn: "অন্য যন্ত্রে এই প্রোফাইল বদলেছে। আবার লোড করে চেষ্টা করুন।",
  },
  PROFILE_NAME_CHANGE_LIMITED: {
    status: 429,
    en: "The display name was changed too often. Try again later.",
    bn: "প্রদর্শন-নাম অনেকবার বদলানো হয়েছে। পরে আবার চেষ্টা করুন।",
  },
  PROFILE_RATE_LIMITED: {
    status: 429,
    en: "Too many profile updates. Try again later.",
    bn: "প্রোফাইল বদলের চেষ্টা বেশি হয়ে গেছে। পরে আবার চেষ্টা করুন।",
  },
  ACCOUNT_CLOSED: {
    status: 403,
    en: "This account is closed.",
    bn: "এই হিসাব বন্ধ।",
  },
  PERMISSION_DENIED: {
    status: 403,
    en: "You do not have permission for this.",
    bn: "এটি করার অনুমতি আপনার নেই।",
  },
  MODULE_DISABLED: {
    status: 503,
    en: "This feature is temporarily disabled.",
    bn: "এই সুবিধা সাময়িকভাবে বন্ধ আছে।",
  },
  PROFILE_FAILED: {
    status: 500,
    en: "The profile operation failed and nothing was changed.",
    bn: "প্রোফাইলের কাজ ব্যর্থ হয়েছে; কিছু বদলায়নি।",
  },
};

export class ProfileError extends Error {
  readonly code: ProfileErrorCode;
  readonly status: number;
  readonly messageBn: string;
  readonly details: Record<string, unknown> | undefined;

  constructor(code: ProfileErrorCode, details?: Record<string, unknown>) {
    const entry = CATALOG[code];
    super(entry.en);
    this.name = "ProfileError";
    this.code = code;
    this.status = entry.status;
    this.messageBn = entry.bn;
    this.details = details;
  }

  toBody(requestId: string): {
    error: {
      code: ProfileErrorCode;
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
