/**
 * Identity module errors. Codes come from developer-docs volume 01,
 * chapters 1-2 (Identity and Account; Authentication and Session).
 * Every error carries a machine code plus Bangla and English messages,
 * per architecture doc 04 (API contracts).
 */
export type IdentityErrorCode =
  | "VALIDATION_ERROR"
  | "IDENTITY_DUPLICATE"
  | "PROFILE_FIELD_FORBIDDEN"
  | "VERIFICATION_REJECTED"
  | "AGE_NOT_ELIGIBLE"
  | "HANDLE_RESERVED"
  | "HANDLE_TAKEN"
  | "MERGE_CONFLICT"
  | "CLOSURE_BLOCKED"
  | "AUTH_INVALID"
  | "PASSKEY_FAILED"
  | "MFA_REQUIRED"
  | "BACKUP_CODE_USED"
  | "SESSION_REVOKED"
  | "OAUTH_LINK_CONFLICT"
  | "RECOVERY_INVALID"
  | "VERIFICATION_INVALID"
  | "LOGIN_LOCKED"
  | "ACCOUNT_NOT_FOUND"
  | "ACCOUNT_CLOSED"
  | "MODULE_DISABLED"
  | "PERMISSION_DENIED"
  // Terms admin (Wave 26): registry refusals keep their exact
  // TERMS_* reason in details.reason; these codes carry the status.
  | "TERMS_NOT_FOUND"
  | "TERMS_CONFLICT"
  | "TERMS_CONTENT_REJECTED";

const CATALOG: Record<
  IdentityErrorCode,
  { status: number; en: string; bn: string }
> = {
  VALIDATION_ERROR: {
    status: 400,
    en: "The request data is invalid.",
    bn: "অনুরোধের তথ্য সঠিক নয়।",
  },
  // Internal signal only (design 7.2): the repository throws this when a
  // primary email or verified contact already exists, and the service
  // always converts it into the same acceptance a fresh registration
  // gets. It must never reach the requester — that would reveal that
  // the contact has an account. There is deliberately no CONTACT_IN_USE
  // code any more: adding a contact always creates an unverified claim
  // with the same answer, so existence cannot be probed through it.
  IDENTITY_DUPLICATE: {
    status: 409,
    en: "An account already exists for this contact. Sign in instead.",
    bn: "এই যোগাযোগ দিয়ে ইতিমধ্যে অ্যাকাউন্ট আছে। লগইন করুন।",
  },
  PROFILE_FIELD_FORBIDDEN: {
    status: 403,
    en: "This profile field cannot be changed here.",
    bn: "এই প্রোফাইল ক্ষেত্রটি এখান থেকে বদলানো যাবে না।",
  },
  VERIFICATION_REJECTED: {
    status: 422,
    en: "Verification evidence was not accepted. Submit clearer evidence.",
    bn: "যাচাইয়ের প্রমাণ গ্রহণ করা হয়নি। স্পষ্ট প্রমাণ আবার জমা দিন।",
  },
  AGE_NOT_ELIGIBLE: {
    status: 422,
    en: "This platform is for ages 18 to 60.",
    bn: "এই প্ল্যাটফর্ম ১৮ থেকে ৬০ বছর বয়সীদের জন্য।",
  },
  HANDLE_RESERVED: {
    status: 422,
    en: "This handle is reserved or too similar to a reserved name.",
    bn: "এই হ্যান্ডল সংরক্ষিত, অথবা সংরক্ষিত নামের খুব কাছাকাছি।",
  },
  HANDLE_TAKEN: {
    status: 409,
    en: "This handle is already taken.",
    bn: "এই হ্যান্ডল ইতিমধ্যে নেওয়া হয়েছে।",
  },
  MERGE_CONFLICT: {
    status: 409,
    en: "These accounts cannot be merged without proof from both sides.",
    bn: "দুই পক্ষের মালিকানা প্রমাণ ছাড়া অ্যাকাউন্ট একীকরণ হবে না।",
  },
  CLOSURE_BLOCKED: {
    status: 409,
    en: "Account closure is blocked. Resolve the listed items first.",
    bn: "অ্যাকাউন্ট বন্ধ আটকে আছে। তালিকাভুক্ত বিষয়গুলো আগে মিটিয়ে নিন।",
  },
  AUTH_INVALID: {
    status: 401,
    en: "Email or password is incorrect.",
    bn: "ইমেইল বা পাসওয়ার্ড সঠিক নয়।",
  },
  PASSKEY_FAILED: {
    status: 401,
    en: "Passkey verification failed. Use another sign-in method.",
    bn: "পাসকি যাচাই ব্যর্থ হয়েছে। অন্য লগইন পদ্ধতি ব্যবহার করুন।",
  },
  MFA_REQUIRED: {
    status: 401,
    en: "A second verification step is required.",
    bn: "দ্বিতীয় ধাপের যাচাই আবশ্যক।",
  },
  BACKUP_CODE_USED: {
    status: 401,
    en: "This backup code is invalid or already used.",
    bn: "এই ব্যাকআপ কোড সঠিক নয় অথবা ইতিমধ্যে ব্যবহৃত।",
  },
  SESSION_REVOKED: {
    status: 401,
    en: "This session is no longer valid. Sign in again.",
    bn: "এই সেশন আর বৈধ নয়। আবার লগইন করুন।",
  },
  OAUTH_LINK_CONFLICT: {
    status: 409,
    en: "This external identity is linked to another account.",
    bn: "এই বাইরের পরিচয় অন্য অ্যাকাউন্টে যুক্ত আছে।",
  },
  RECOVERY_INVALID: {
    status: 400,
    en: "This recovery link is invalid, expired, or already used.",
    bn: "এই পুনরুদ্ধার লিংক সঠিক নয়, মেয়াদ শেষ, অথবা ব্যবহৃত।",
  },
  // One generic failure for every verification-token problem (unknown,
  // expired, already used, superseded, closed account) so the response
  // never reveals which state the token is in (design 2.3).
  VERIFICATION_INVALID: {
    status: 400,
    en: "This verification link is invalid, expired, or already used.",
    bn: "এই যাচাই লিংক সঠিক নয়, মেয়াদ শেষ, অথবা ইতিমধ্যে ব্যবহৃত।",
  },
  LOGIN_LOCKED: {
    status: 429,
    en: "Too many failed attempts. Try again later.",
    bn: "অনেকবার ব্যর্থ চেষ্টা হয়েছে। পরে আবার চেষ্টা করুন।",
  },
  ACCOUNT_NOT_FOUND: {
    status: 404,
    en: "Account not found.",
    bn: "অ্যাকাউন্ট পাওয়া যায়নি।",
  },
  ACCOUNT_CLOSED: {
    status: 403,
    en: "This account is closed.",
    bn: "এই অ্যাকাউন্ট বন্ধ করা হয়েছে।",
  },
  // Kill switch (Wave 23): a frozen identity mutation answers 503,
  // never a fake success. Login/authenticate/logout are never gated
  // by it, so this code cannot mean "you are locked out".
  MODULE_DISABLED: {
    status: 503,
    en: "This service is temporarily disabled.",
    bn: "এই সেবা সাময়িকভাবে বন্ধ আছে।",
  },
  PERMISSION_DENIED: {
    status: 403,
    en: "You do not have permission for this action.",
    bn: "এই কাজের অনুমতি আপনার নেই।",
  },
  TERMS_NOT_FOUND: {
    status: 404,
    en: "That terms version is not registered.",
    bn: "এই শর্তাবলির সংস্করণ নিবন্ধিত নয়।",
  },
  TERMS_CONFLICT: {
    status: 409,
    en: "That terms version change conflicts with the current registry state.",
    bn: "শর্তাবলির এই পরিবর্তন বর্তমান অবস্থার সঙ্গে সাংঘর্ষিক।",
  },
  TERMS_CONTENT_REJECTED: {
    status: 422,
    en: "The terms content does not verify against its pinned hash.",
    bn: "শর্তাবলির লেখা নির্ধারিত হ্যাশের সঙ্গে মেলেনি।",
  },
};

export class IdentityError extends Error {
  readonly code: IdentityErrorCode;
  readonly status: number;
  readonly messageBn: string;
  readonly details: Record<string, unknown> | undefined;

  constructor(code: IdentityErrorCode, details?: Record<string, unknown>) {
    const entry = CATALOG[code];
    super(entry.en);
    this.name = "IdentityError";
    this.code = code;
    this.status = entry.status;
    this.messageBn = entry.bn;
    this.details = details;
  }

  toBody(requestId: string): {
    error: {
      code: IdentityErrorCode;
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
