// ধাপ ৫৮১–৫৮৫ ডিরেক্টরি: সব ত্রুটি-বার্তা বাংলা ও ইংরেজি দুই ভাষায়।
// অপ্রকাশিত তালিকার অস্তিত্ব বার্তায় ফাঁস হয় না (একই NOT_FOUND)।
export class DirectoryError extends Error {
  constructor(code, status = 400, details = undefined) {
    super(ERROR_TEXT[code]?.en ?? "Directory request could not be completed.");
    this.name = "DirectoryError"; this.code = code; this.status = status;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, status = 400, details) => { throw new DirectoryError(code, status, details); };
export const ERROR_TEXT = Object.freeze({
  VALIDATION: { bn: "তথ্য ঠিকভাবে দিন।", en: "Please correct the submitted details." },
  FORBIDDEN_FIELD: { bn: "এই তথ্য পাঠানো যাবে না।", en: "This field must not be submitted." },
  FORBIDDEN: { bn: "এই কাজের অনুমতি নেই।", en: "You are not allowed to do this." },
  NOT_FOUND: { bn: "চাওয়া তালিকা পাওয়া যায়নি।", en: "The requested listing was not found." },
  SLUG_CONFLICT: { bn: "এই ঠিকানা-নাম (স্লাগ) ব্যবহার করা যাবে না।", en: "This slug cannot be used." },
  INVALID_STATE: { bn: "বর্তমান অবস্থায় এই কাজ করা যাবে না।", en: "This cannot be done in the current state." },
  APPROVAL_REQUIRED: { bn: "অনুমোদনের প্রমাণ ছাড়া তালিকা প্রকাশ করা যাবে না।", en: "A listing cannot be published without approval evidence." },
  INSTALL_UNBOUND: { bn: "বসানো যাচাইয়ের সেবা এখনো যুক্ত নয়, তাই পর্যালোচনা নেওয়া যায়নি।", en: "Install verification is not connected yet, so the review was not accepted." },
  REVIEW_NOT_VERIFIED: { bn: "যাচাইকৃত বসানো ছাড়া পর্যালোচনা দেওয়া যায় না।", en: "Only a verified install can leave a review." },
  SELF_REVIEW: { bn: "নিজের বস্তুতে নিজে পর্যালোচনা দেওয়া যায় না।", en: "You cannot review your own listing." },
  RATE_LIMITED: { bn: "হার-সীমা পেরিয়ে গেছে; কিছুক্ষণ পরে আবার চেষ্টা করুন।", en: "Rate limit exceeded; please retry later." },
  MODULE_DISABLED: { bn: "ডিরেক্টরির নতুন লেখা বন্ধ আছে; প্রত্যাহার তবু চলবে।", en: "New directory writes are disabled; withdrawal still works." },
});
export const errorMessages = (code) =>
  ERROR_TEXT[code] ?? { bn: "ডিরেক্টরি অনুরোধ সম্পন্ন করা যায়নি।", en: "Directory request could not be completed." };
