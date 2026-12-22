// ধাপ ৭১১–৭১৫ মোবাইল নিয়ম: প্রতিটি ত্রুটির বাংলা ও ইংরেজি বার্তা।
export class MobileRulesError extends Error {
  constructor(code, message, status = 400, details = undefined) {
    super(message); this.name = "MobileRulesError"; this.code = code; this.status = status;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, message, status = 400, details) => {
  throw new MobileRulesError(code, message, status, details);
};
export const ERROR_TEXT = Object.freeze({
  VALIDATION: { bn: "তথ্য ঠিকভাবে দিন।", en: "Please correct the submitted details." },
  FORBIDDEN_FIELD: { bn: "এই তথ্য পাঠানো যাবে না।", en: "This field must not be submitted." },
  FORBIDDEN: { bn: "এই কাজের অনুমতি নেই।", en: "You are not allowed to do this." },
  NOT_FOUND: { bn: "মোবাইল নিয়মের তথ্য পাওয়া যায়নি।", en: "The mobile-rules item was not found." },
  INVALID_RULES: { bn: "মোবাইল নিয়মের ঘোষণা ঠিক নয়।", en: "The mobile rules declaration is not valid." },
  INVALID_DESCRIPTOR: { bn: "পর্দার ঘোষণা ঠিক নয়; মাপ ছাড়া যাচাই পাস হয় না।", en: "The screen declaration is not valid; a check cannot pass without measurements." },
  DUPLICATE_PROFILE: { bn: "এই নিয়ম-প্রোফাইল আগেই আছে।", en: "This rules profile already exists." },
  INVALID_STATE: { bn: "বর্তমান অবস্থায় এই কাজ করা যাবে না।", en: "This cannot be done in the current state." },
  SELF_REVIEW: { bn: "নিজের প্রোফাইল নিজে পর্যালোচনা করা যাবে না।", en: "You cannot review your own profile." },
  REASON_REQUIRED: { bn: "কারণ লিখতে হবে।", en: "A reason is required." },
  NOT_PUBLISHED: { bn: "শুধু পর্যালোচনায় অনুমোদিত ও প্রকাশিত প্রোফাইলেই যাচাই চলবে।", en: "Checks run only against a reviewed, approved and published profile." },
  SENSITIVE_DRAFT: { bn: "সংবেদনশীল তথ্য অফলাইন খসড়ায় রাখা যাবে না।", en: "Sensitive data must not be kept in an offline draft." },
  DRAFT_TOO_LARGE: { bn: "খসড়া অনুমোদিত মাপের চেয়ে বড়।", en: "The draft is larger than the allowed size." },
  OFFLINE_DISABLED: { bn: "এই প্রোফাইলে অফলাইন খসড়া বন্ধ আছে।", en: "Offline drafts are disabled in this profile." },
  REVISION_CONFLICT: { bn: "খসড়া এর মধ্যে বদলে গেছে; নতুন সংস্করণ দেখে আবার চেষ্টা করুন।", en: "The draft changed in the meantime; review the new revision and retry." },
  SYNC_UNBOUND: { bn: "খসড়া মেলানোর সেবা এখনো যুক্ত নয়, তাই খসড়া সংরক্ষিতই আছে, মেলানো হয়নি।", en: "Draft sync is not connected yet, so the draft stays saved and was not synced." },
  SYNC_DENIED: { bn: "খসড়া মেলানো যাচাই হয়নি।", en: "Draft sync was not verified." },
  IDEMPOTENCY_CONFLICT: { bn: "একই অনুরোধ-চাবিতে ভিন্ন তথ্য এসেছে।", en: "The same request key arrived with different details." },
  LIMIT_REACHED: { bn: "সীমা পূর্ণ হয়েছে।", en: "The limit has been reached." },
  MODULE_DISABLED: { bn: "মোবাইল নিয়মের নতুন লেখা বন্ধ আছে; খসড়া ফেলা, মুছে ফেলা ও সংরক্ষণাগারে পাঠানো তবু চলবে।", en: "New mobile-rules writes are disabled; discarding, purging and archiving still work." },
});
export const errorMessages = (code) =>
  ERROR_TEXT[code] ?? { bn: "মোবাইল নিয়মের কাজটি করা যায়নি।", en: "The mobile-rules action could not be completed." };
