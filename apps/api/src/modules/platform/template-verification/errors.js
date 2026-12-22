// ধাপ ৯৭১–৯৭৫ ছাঁচ যাচাই: প্রতিটি ত্রুটির বাংলা ও ইংরেজি বার্তা।
// কোনো বার্তায় সময়ের প্রতিশ্রুতি নেই।
export class TemplateVerificationError extends Error {
  constructor(code, status = 400, details = undefined) {
    super(code); this.name = "TemplateVerificationError";
    this.code = code; this.status = status;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, status = 400, details) => {
  throw new TemplateVerificationError(code, status, details);
};
export const ERROR_TEXT = Object.freeze({
  VALIDATION: { bn: "তথ্য ঠিকভাবে দিন।", en: "Please correct the submitted details." },
  FORBIDDEN_FIELD: { bn: "এই তথ্য পাঠানো যাবে না।", en: "This field must not be submitted." },
  FORBIDDEN: { bn: "এই কাজের অনুমতি নেই; কর্মী-অনুমতি বাঁধা না থাকলে কর্মী কাজ চলে না।", en: "You are not allowed to do this; staff actions need a bound staff grant." },
  NOT_FOUND: { bn: "ছাঁচের জমা বা প্রতিবেদনটি পাওয়া যায়নি।", en: "The template submission or report was not found." },
  INVALID_STATE: { bn: "বর্তমান অবস্থায় এই কাজ করা যাবে না।", en: "This cannot be done in the current state." },
  LICENCE_REQUIRED: { bn: "প্রতিটি সম্পদের অনুমতিপত্রের তথ্য লাগবে।", en: "Licence details for every asset are required." },
  SCAN_UNBOUND: { bn: "যাচাইয়ের ব্যবস্থা সংযুক্ত নয়, তাই ছাঁচটি অযাচাইকৃত; অনুমোদন করা যায়নি।", en: "Verification is not connected, so the template is unverified and could not be approved." },
  VALIDATION_NOT_PASSED: { bn: "স্বয়ংক্রিয় যাচাই পাস না করলে ছাঁচ অনুমোদন করা যাবে না।", en: "A template cannot be approved unless automated verification has passed." },
  REVIEW_CHECKS_REQUIRED: { bn: "অনুমোদনের আগে মৌলিকত্ব, অনুমতিপত্র, নিরাপত্তা ও মোবাইল যাচাই সম্পন্ন বলে চিহ্নিত করতে হবে।", en: "Originality, licence, security and mobile checks must be marked complete before approval." },
  SELF_REVIEW_FORBIDDEN: { bn: "নিজের জমা দেওয়া ছাঁচের সিদ্ধান্ত নিজে দেওয়া যাবে না।", en: "You cannot decide on a template you submitted yourself." },
  VERSION_CONFLICT: { bn: "একই নাম ও সংস্করণে ভিন্ন প্যাকেজ আগেই জমা হয়েছে; নতুন সংস্করণ দিন।", en: "A different package was already submitted under this name and version; use a new version." },
  SUBMISSION_CONFLICT: { bn: "একই অনুরোধ-চাবি ভিন্ন বিবরণ নিয়ে আগেই ব্যবহৃত হয়েছে।", en: "The same request key was already used with different details." },
  REVISION_CONFLICT: { bn: "একই সঙ্গে অন্য কেউ বদলেছেন; সর্বশেষ রূপ দেখে আবার চেষ্টা করুন।", en: "Someone else changed this at the same time; reload and retry." },
  LIMIT_REACHED: { bn: "সীমা পূর্ণ হয়েছে।", en: "The limit has been reached." },
  MODULE_DISABLED: { bn: "ছাঁচ জমা, যাচাই ও অনুমোদন বন্ধ আছে; প্রত্যাখ্যান ও প্রত্যাহার তবু চলবে।", en: "Template submission, verification and approval are disabled; rejection and revoking still work." },
  REASON_REQUIRED: { bn: "কারণ লিখতে হবে।", en: "A reason is required." },
});
export const errorMessages = (code) =>
  ERROR_TEXT[code] ?? { bn: "ছাঁচ যাচাইয়ের কাজটি করা যায়নি।", en: "The template verification action could not be completed." };
