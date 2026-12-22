// ধাপ ৭১৬–৭২০ অ্যাক্সেসিবিলিটি যাচাই: প্রতিটি ত্রুটির বাংলা ও ইংরেজি বার্তা।
export class AccessibilityChecksError extends Error {
  constructor(code, status = 400, details = undefined) {
    super(code); this.name = "AccessibilityChecksError";
    this.code = code; this.status = status;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, status = 400, details) => {
  throw new AccessibilityChecksError(code, status, details);
};
export const ERROR_TEXT = Object.freeze({
  VALIDATION: { bn: "তথ্য ঠিকভাবে দিন।", en: "Please correct the submitted details." },
  FORBIDDEN_FIELD: { bn: "এই তথ্য পাঠানো যাবে না।", en: "This field must not be submitted." },
  FORBIDDEN: { bn: "এই কাজের অনুমতি নেই।", en: "You are not allowed to do this." },
  NOT_FOUND: { bn: "প্রতিবেদন বা কাজটি পাওয়া যায়নি।", en: "The report or task was not found." },
  DECLARATIVE_ONLY: { bn: "শুধু ঘোষণামূলক উপাদান-বিবরণ চলবে; কোড, স্ক্রিপ্ট বা কাঁচা HTML/CSS চলবে না।", en: "Only a declarative element description is allowed; code, scripts or raw HTML/CSS are not allowed." },
  INVALID_ELEMENT: { bn: "উপাদানের ঘোষণা ঠিক নয়।", en: "An element declaration is not valid." },
  LABEL_SECRET: { bn: "লেবেলে গোপন তথ্য রাখা যাবে না; স্ক্রিন রিডারে তা পড়া হবে।", en: "A label must not contain secret information; a screen reader would read it aloud." },
  NO_REPORT: { bn: "এই বিষয়ের কোনো অ্যাক্সেসিবিলিটি প্রতিবেদন নেই; প্রকাশ আটকানো হয়েছে।", en: "There is no accessibility report for this subject; publishing is blocked." },
  GATE_FAILED: { bn: "সর্বশেষ প্রতিবেদনে critical সমস্যা আছে; ঠিক করে আবার অডিট চালান, প্রকাশ আটকানো হয়েছে।", en: "The latest report has critical findings; fix them and re-run the audit, publishing is blocked." },
  INVALID_STATE: { bn: "বর্তমান অবস্থায় এই কাজ করা যাবে না।", en: "This cannot be done in the current state." },
  SELF_WAIVE: { bn: "নিজের তৈরি প্রতিবেদনের কাজে নিজে ছাড় দেওয়া যাবে না।", en: "You cannot waive a task from a report you created." },
  WAIVE_CRITICAL: { bn: "critical সমস্যায় ছাড় দেওয়া যায় না; ঠিক করতেই হবে।", en: "A critical finding cannot be waived; it must be fixed." },
  REASON_REQUIRED: { bn: "কারণ লিখতে হবে।", en: "A reason is required." },
  REVISION_CONFLICT: { bn: "একই সঙ্গে অন্য কেউ বদলেছেন; সর্বশেষ রূপ দেখে আবার চেষ্টা করুন।", en: "Someone else changed this at the same time; reload and retry." },
  IDEMPOTENCY_CONFLICT: { bn: "একই অনুরোধ-চাবিতে ভিন্ন তথ্য এসেছে।", en: "The same request key arrived with different details." },
  LIMIT_REACHED: { bn: "সীমা পূর্ণ হয়েছে।", en: "The limit has been reached." },
  MODULE_DISABLED: { bn: "নতুন অডিট ও ছাড় বন্ধ আছে; গেট পড়া, কাজ সমাধান ও নিজের পছন্দ তবু চলবে।", en: "New audits and waivers are disabled; reading the gate, resolving tasks and your own preferences still work." },
});
export const errorMessages = (code) =>
  ERROR_TEXT[code] ?? { bn: "অ্যাক্সেসিবিলিটির কাজটি করা যায়নি।", en: "The accessibility action could not be completed." };
