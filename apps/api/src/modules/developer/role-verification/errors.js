// ধাপ ৭৪১–৭৪৫ ভূমিকা যাচাই: সব ত্রুটি, যাচাই-কারণ ও অবস্থার বার্তা
// বাংলা ও ইংরেজি দুই ভাষায়। অন্যের অনুমতির অস্তিত্ব বা গোপন মান
// ফাঁস হয় না।
export class RoleVerificationError extends Error {
  constructor(code, status = 400, details = undefined) {
    super(ERROR_TEXT[code]?.en ?? "Role verification request could not be completed.");
    this.name = "RoleVerificationError"; this.code = code; this.status = status;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, status = 400, details) => {
  throw new RoleVerificationError(code, status, details);
};
export const ERROR_TEXT = Object.freeze({
  VALIDATION: { bn: "তথ্য ঠিকভাবে দিন।", en: "Please correct the submitted details." },
  FORBIDDEN_FIELD: { bn: "এই তথ্য পাঠানো যাবে না।", en: "This field must not be submitted." },
  FORBIDDEN: { bn: "এই কাজের অনুমতি নেই।", en: "You are not allowed to do this." },
  NOT_FOUND: { bn: "চাওয়া তথ্য পাওয়া যায়নি।", en: "The requested item was not found." },
  RATE_LIMITED: { bn: "হার-সীমা পেরিয়ে গেছে; কিছুক্ষণ পরে আবার চেষ্টা করুন।", en: "Rate limit exceeded; please retry later." },
  IDEMPOTENCY_CONFLICT: { bn: "একই idempotency-চাবিতে ভিন্ন অনুরোধ পাঠানো যাবে না।", en: "The same idempotency key cannot be reused with a different request." },
  GRANT_EXISTS: { bn: "এই ভূমিকা ও পরিধির জন্য অপেক্ষমাণ বা সক্রিয় অনুমতি ইতিমধ্যে আছে।", en: "A pending or active grant for this role and scope already exists." },
  GRANT_NOT_PENDING: { bn: "শুধু অপেক্ষমাণ আবেদনেই সিদ্ধান্ত দেওয়া যায়।", en: "Only a pending request can be decided." },
  GRANT_NOT_ACTIVE: { bn: "শুধু সক্রিয় অনুমতিই প্রত্যাহার করা যায়।", en: "Only an active grant can be revoked." },
  FOUR_EYES: { bn: "চার-চোখ নিয়ম: আবেদনকারী বা যাঁর জন্য অনুমতি, তিনি নিজে সিদ্ধান্ত দিতে পারেন না।", en: "Four-eyes rule: the requester and the subject cannot decide this grant." },
  GRANT_AUTHORITY_UNBOUND: { bn: "অনুমোদনের কর্তৃপক্ষ যাচাইয়ের পোর্ট যুক্ত নেই; সিদ্ধান্ত দেওয়া হয় না এবং কোনো অনুমতি সক্রিয় বলে ধরা হয় না।", en: "The approving-authority verification port is not connected; no decision is made and no grant counts as active." },
  AUTHORITY_NOT_VERIFIED: { bn: "অনুমোদনকারীর কর্তৃত্ব যাচাই হয়নি; সিদ্ধান্ত বাতিল।", en: "The approver's authority was not verified; the decision is refused." },
  MODULE_DISABLED: { bn: "ভূমিকা যাচাইয়ের লেখা বন্ধ আছে; রেকর্ড ছাড়া অনুমতি দেওয়া হয় না।", en: "Role-verification writes are disabled; no grant is given without a record." },
});
export const errorMessages = (code) =>
  ERROR_TEXT[code] ?? { bn: "ভূমিকা যাচাইয়ের অনুরোধ সম্পন্ন করা যায়নি।", en: "Role verification request could not be completed." };

// যাচাইয়ের রায়: যেকোনো সন্দেহে অনুমতি নেই (fail-closed)।
export const VERIFY_TEXT = Object.freeze({
  granted: { bn: "সক্রিয়, মেয়াদোত্তীর্ণ নয় এমন অনুমতি আছে।", en: "An active, unexpired grant exists." },
  no_grant: { bn: "এই ভূমিকার কোনো অনুমতি নেই।", en: "No grant exists for this role." },
  pending: { bn: "আবেদন অপেক্ষমাণ; অনুমোদন ছাড়া অনুমতি নয়।", en: "The request is pending; no grant without approval." },
  rejected: { bn: "আবেদন প্রত্যাখ্যাত হয়েছে।", en: "The request was rejected." },
  revoked: { bn: "অনুমতি প্রত্যাহার করা হয়েছে।", en: "The grant was revoked." },
  expired: { bn: "অনুমতির মেয়াদ শেষ; নতুন আবেদন লাগবে।", en: "The grant has expired; a new request is required." },
  scope_mismatch: { bn: "অনুমতি এই পরিধির জন্য নয়।", en: "The grant does not cover this scope." },
  authority_unbound: { bn: "কর্তৃপক্ষ যাচাইয়ের পোর্ট যুক্ত নেই; কোনো অনুমতিই সক্রিয় ধরা হয় না।", en: "The authority port is not connected; no grant counts as active." },
});
export const verifyMessages = (reason) =>
  VERIFY_TEXT[reason] ?? VERIFY_TEXT.no_grant;

export const STATUS_TEXT = Object.freeze({
  pending: { bn: "অপেক্ষমাণ", en: "Pending" },
  active: { bn: "সক্রিয়", en: "Active" },
  rejected: { bn: "প্রত্যাখ্যাত", en: "Rejected" },
  revoked: { bn: "প্রত্যাহৃত", en: "Revoked" },
  expired: { bn: "মেয়াদ শেষ", en: "Expired" },
});
export const statusMessages = (s) => STATUS_TEXT[s] ?? STATUS_TEXT.pending;

export const GRANT_ROLE_TEXT = Object.freeze({
  reviewer: { bn: "পর্যালোচক", en: "Reviewer" },
  senior_reviewer: { bn: "জ্যেষ্ঠ পর্যালোচক", en: "Senior reviewer" },
  security_reviewer: { bn: "নিরাপত্তা পর্যালোচক", en: "Security reviewer" },
  qa_reviewer: { bn: "QA পর্যালোচক", en: "QA reviewer" },
  moderator: { bn: "মডারেটর", en: "Moderator" },
});
export const grantRoleMessages = (r) =>
  GRANT_ROLE_TEXT[r] ?? { bn: r, en: r };

export const SCOPE_TEXT = Object.freeze({
  all: { bn: "সব পরিধি", en: "All scopes" },
  theme: { bn: "থিম", en: "Theme" },
  plugin: { bn: "প্লাগইন", en: "Plugin" },
  vendor_application: { bn: "বিক্রেতা-আবেদন", en: "Vendor application" },
});
export const scopeMessages = (s) => SCOPE_TEXT[s] ?? SCOPE_TEXT.all;
