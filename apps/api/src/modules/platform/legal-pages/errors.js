// ধাপ ৭৮৬–৭৯০ আইনি পৃষ্ঠা: প্রতিটি ত্রুটির বাংলা ও ইংরেজি বার্তা।
export class LegalPagesError extends Error {
  constructor(code, status = 400, details = undefined) {
    super(code); this.name = "LegalPagesError";
    this.code = code; this.status = status;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, status = 400, details) => {
  throw new LegalPagesError(code, status, details);
};
export const ERROR_TEXT = Object.freeze({
  VALIDATION: { bn: "তথ্য ঠিকভাবে দিন।", en: "Please correct the submitted details." },
  FORBIDDEN_FIELD: { bn: "এই তথ্য পাঠানো যাবে না।", en: "This field must not be submitted." },
  FORBIDDEN: { bn: "এই কাজের অনুমতি নেই।", en: "You are not allowed to do this." },
  NOT_FOUND: { bn: "আইনি পৃষ্ঠার সংস্করণটি পাওয়া যায়নি।", en: "The legal page version was not found." },
  UNKNOWN_PAGE: { bn: "এই আইনি পৃষ্ঠা নেই।", en: "This legal page does not exist." },
  PLAIN_TEXT_ONLY: { bn: "আইনি পৃষ্ঠায় শুধু সাধারণ লেখা চলবে; স্ক্রিপ্ট, HTML বা বাইরের লিংক চলবে না।", en: "Legal pages are plain text only; scripts, HTML or external links are not allowed." },
  GATE_FAILED: { bn: "প্রকাশ-গেটের শর্ত পূরণ হয়নি; বাংলা ও ইংরেজি দুই রূপই সম্পূর্ণ হতে হবে।", en: "The publish gate is not met; both Bangla and English must be complete." },
  VERSION_EXISTS: { bn: "এই সংস্করণ আগেই আছে; সংস্করণ বদলানো যায় না।", en: "This version already exists; versions are immutable." },
  VERSION_NOT_NEWER: { bn: "নতুন সংস্করণ ওই পৃষ্ঠার আগের সব সংস্করণের চেয়ে বড় হতে হবে।", en: "A new version must be greater than every previous version of that page." },
  INVALID_STATE: { bn: "বর্তমান অবস্থায় এই কাজ করা যাবে না।", en: "This cannot be done in the current state." },
  SELF_REVIEW: { bn: "নিজের তৈরি বা জমা দেওয়া সংস্করণ নিজে পর্যালোচনা করা যাবে না।", en: "You cannot review a version you created or submitted." },
  REASON_REQUIRED: { bn: "কারণ লিখতে হবে।", en: "A reason is required." },
  NO_PUBLISHED_PAGE: { bn: "এই পৃষ্ঠার এখনো কোনো প্রকাশিত সংস্করণ নেই; খসড়া প্রকাশিত নয়।", en: "This page has no published version yet; a draft is not published." },
  STALE_VERSION: { bn: "এটি চলতি প্রকাশিত সংস্করণ নয়; সর্বশেষ সংস্করণ পড়ে আবার চেষ্টা করুন।", en: "This is not the current published version; read the latest version and retry." },
  REVISION_CONFLICT: { bn: "একই সঙ্গে অন্য কেউ বদলেছেন; সর্বশেষ রূপ দেখে আবার চেষ্টা করুন।", en: "Someone else changed this at the same time; reload and retry." },
  IDEMPOTENCY_CONFLICT: { bn: "একই অনুরোধ-চাবিতে ভিন্ন তথ্য এসেছে।", en: "The same request key arrived with different details." },
  LIMIT_REACHED: { bn: "সীমা পূর্ণ হয়েছে।", en: "The limit has been reached." },
  MODULE_DISABLED: { bn: "আইনি পৃষ্ঠার নতুন লেখা বন্ধ আছে; প্রত্যাহার ও চলতি সংস্করণে সম্মতি তবু চলবে।", en: "New legal-page writes are disabled; withdrawal and accepting the current version still work." },
});
export const errorMessages = (code) =>
  ERROR_TEXT[code] ?? { bn: "আইনি পৃষ্ঠার কাজটি করা যায়নি।", en: "The legal page action could not be completed." };
