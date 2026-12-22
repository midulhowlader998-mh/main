// ধাপ ৮০১–৮০৫ পাইলট প্রস্তুতি: প্রতিটি ত্রুটির বাংলা ও ইংরেজি বার্তা।
export class PilotReadinessError extends Error {
  constructor(code, status = 400, details = undefined) {
    super(code); this.name = "PilotReadinessError";
    this.code = code; this.status = status;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, status = 400, details) => {
  throw new PilotReadinessError(code, status, details);
};
export const ERROR_TEXT = Object.freeze({
  VALIDATION: { bn: "তথ্য ঠিকভাবে দিন।", en: "Please correct the submitted details." },
  FORBIDDEN_FIELD: { bn: "এই তথ্য পাঠানো যাবে না।", en: "This field must not be submitted." },
  FORBIDDEN: { bn: "এই কাজের অনুমতি নেই।", en: "You are not allowed to do this." },
  NOT_FOUND: { bn: "পাইলট দলটি পাওয়া যায়নি।", en: "The pilot cohort was not found." },
  COHORT_EXISTS: { bn: "এই পরিচয়ে দল আগেই আছে।", en: "A cohort with this id already exists." },
  INVALID_STATE: { bn: "বর্তমান অবস্থায় এই কাজ করা যাবে না।", en: "This cannot be done in the current state." },
  REASON_REQUIRED: { bn: "কারণ লিখতে হবে।", en: "A reason is required." },
  REVISION_CONFLICT: { bn: "একই সঙ্গে অন্য কেউ বদলেছেন; সর্বশেষ রূপ দেখে আবার চেষ্টা করুন।", en: "Someone else changed this at the same time; reload and retry." },
  IDEMPOTENCY_CONFLICT: { bn: "একই অনুরোধ-চাবিতে ভিন্ন তথ্য এসেছে।", en: "The same request key arrived with different details." },
  LIMIT_REACHED: { bn: "সীমা পূর্ণ হয়েছে।", en: "The limit has been reached." },
  GATE_FAILED: { bn: "প্রস্তুতির সব বাধ্যতামূলক শর্ত প্রমাণসহ পূর্ণ হয়নি; দল খোলা যাবে না।", en: "Not every mandatory readiness condition is proven; the cohort cannot open." },
  UNKNOWN_CHECKLIST_ITEM: { bn: "এই প্রস্তুতি-শর্তটি নেই।", en: "This readiness condition does not exist." },
  EVIDENCE_REQUIRED: { bn: "শর্ত পূর্ণ বলতে প্রমাণের সূত্র দিতে হবে।", en: "Claiming a condition is met requires an evidence reference." },
  MEMBER_EXISTS: { bn: "এই সদস্য এই দলে আগেই আছেন।", en: "This member is already in this cohort." },
  MEMBER_IN_OTHER_COHORT: { bn: "এই ব্যক্তি অন্য সক্রিয় পাইলট দলে আছেন; আগে সেখান থেকে প্রত্যাহার বা অপসারণ লাগবে।", en: "This person is in another active pilot cohort; withdrawal or removal there must come first." },
  TOKEN_INVALID: { bn: "আমন্ত্রণ-টোকেনটি চলবে না।", en: "The invitation token is not valid." },
  TOKEN_EXPIRED: { bn: "আমন্ত্রণের মেয়াদ শেষ; নতুন আমন্ত্রণ লাগবে।", en: "The invitation has expired; a new invitation is needed." },
  CONSENT_VERSION_STALE: { bn: "এটি চলতি সম্মতিপত্রের সংস্করণ নয়; সর্বশেষটি পড়ে আবার চেষ্টা করুন।", en: "This is not the current consent version; read the latest and retry." },
  MODULE_DISABLED: { bn: "পাইলট প্রস্তুতির নতুন লেখা বন্ধ আছে; প্রত্যাহার, অস্বীকার ও দল বন্ধ তবু চলবে।", en: "New pilot-readiness writes are disabled; withdrawal, declining and closing still work." },
});
export const errorMessages = (code) =>
  ERROR_TEXT[code] ?? { bn: "পাইলট প্রস্তুতির কাজটি করা যায়নি।", en: "The pilot readiness action could not be completed." };
