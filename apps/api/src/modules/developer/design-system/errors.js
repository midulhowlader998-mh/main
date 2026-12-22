// ধাপ ৭০১–৭০৫ ডিজাইন ব্যবস্থা: প্রতিটি ত্রুটির বাংলা ও ইংরেজি বার্তা।
export class DesignSystemError extends Error {
  constructor(code, status = 400, details = undefined) {
    super(code); this.name = "DesignSystemError";
    this.code = code; this.status = status;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, status = 400, details) => {
  throw new DesignSystemError(code, status, details);
};
export const ERROR_TEXT = Object.freeze({
  VALIDATION: { bn: "তথ্য ঠিকভাবে দিন।", en: "Please correct the submitted details." },
  FORBIDDEN_FIELD: { bn: "এই তথ্য পাঠানো যাবে না।", en: "This field must not be submitted." },
  FORBIDDEN: { bn: "এই কাজের অনুমতি নেই।", en: "You are not allowed to do this." },
  NOT_FOUND: { bn: "ডিজাইন সংস্করণটি পাওয়া যায়নি।", en: "The design version was not found." },
  DECLARATIVE_ONLY: { bn: "ডিজাইনে শুধু ঘোষণামূলক টোকেন ও উপাদান চলবে; কোড, স্ক্রিপ্ট বা কাঁচা HTML/CSS চলবে না।", en: "Design is declarative tokens and components only; code, scripts or raw HTML/CSS are not allowed." },
  INVALID_TOKEN: { bn: "টোকেনের নাম বা মান ঠিক নয়।", en: "A token name or value is not valid." },
  INVALID_COMPONENT: { bn: "উপাদানের ঘোষণা ঠিক নয়।", en: "A component declaration is not valid." },
  CONTRAST_FAILED: { bn: "রঙের বৈপরীত্য যথেষ্ট নয়; পড়া কঠিন হবে বলে সংরক্ষণ বা প্রকাশ আটকানো হয়েছে।", en: "Colour contrast is not sufficient; saving or publishing is blocked because text would be hard to read." },
  GATE_FAILED: { bn: "প্রকাশ-গেটের শর্ত পূরণ হয়নি।", en: "The publish gate conditions are not met." },
  VERSION_EXISTS: { bn: "এই সংস্করণ আগেই আছে; সংস্করণ বদলানো যায় না।", en: "This version already exists; versions are immutable." },
  VERSION_NOT_NEWER: { bn: "নতুন সংস্করণ আগের সব সংস্করণের চেয়ে বড় হতে হবে।", en: "A new version must be greater than every previous version." },
  INVALID_STATE: { bn: "বর্তমান অবস্থায় এই কাজ করা যাবে না।", en: "This cannot be done in the current state." },
  SELF_REVIEW: { bn: "নিজের তৈরি সংস্করণ নিজে পর্যালোচনা করা যাবে না।", en: "You cannot review a version you created." },
  REASON_REQUIRED: { bn: "কারণ লিখতে হবে।", en: "A reason is required." },
  NO_PUBLISHED_VERSION: { bn: "এখনো কোনো প্রকাশিত ডিজাইন সংস্করণ নেই।", en: "There is no published design version yet." },
  OVERRIDE_NOT_ALLOWED: { bn: "প্রতিষ্ঠান শুধু অনুমোদিত ব্র্যান্ড টোকেন বদলাতে পারে; কাঠামো, ব্যবধান বা লেখার রং নয়।", en: "A tenant may change only the approved brand tokens, not structure, spacing or text colours." },
  STALE_BASE: { bn: "ডিজাইনের নতুন সংস্করণ প্রকাশিত হয়েছে; নতুন ভিত্তিতে আবার চেষ্টা করুন।", en: "A newer design version has been published; retry on the new base." },
  REVISION_CONFLICT: { bn: "একই সঙ্গে অন্য কেউ বদলেছেন; সর্বশেষ রূপ দেখে আবার চেষ্টা করুন।", en: "Someone else changed this at the same time; reload and retry." },
  IDEMPOTENCY_CONFLICT: { bn: "একই অনুরোধ-চাবিতে ভিন্ন তথ্য এসেছে।", en: "The same request key arrived with different details." },
  LIMIT_REACHED: { bn: "সীমা পূর্ণ হয়েছে।", en: "The limit has been reached." },
  MODULE_DISABLED: { bn: "ডিজাইনের নতুন লেখা বন্ধ আছে; প্রত্যাহার ও মূল রূপে ফেরা তবু চলবে।", en: "New design writes are disabled; withdrawal and resetting to default still work." },
});
export const errorMessages = (code) =>
  ERROR_TEXT[code] ?? { bn: "ডিজাইনের কাজটি করা যায়নি।", en: "The design action could not be completed." };
