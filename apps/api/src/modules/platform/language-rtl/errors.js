// ধাপ ৭৭১–৭৭৫ ভাষা RTL: প্রতিটি ত্রুটির বাংলা ও ইংরেজি বার্তা।
export class LanguageRtlError extends Error {
  constructor(code, status = 400, details = undefined) {
    super(code); this.name = "LanguageRtlError";
    this.code = code; this.status = status;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, status = 400, details) => {
  throw new LanguageRtlError(code, status, details);
};
export const ERROR_TEXT = Object.freeze({
  VALIDATION: { bn: "তথ্য ঠিকভাবে দিন।", en: "Please correct the submitted details." },
  FORBIDDEN_FIELD: { bn: "এই তথ্য পাঠানো যাবে না।", en: "This field must not be submitted." },
  FORBIDDEN: { bn: "এই কাজের অনুমতি নেই।", en: "You are not allowed to do this." },
  NOT_FOUND: { bn: "ভাষা বা অনুবাদটি পাওয়া যায়নি।", en: "The locale or translation was not found." },
  LOCALE_NOT_LIVE: { bn: "এই ভাষা এখনো চালু হয়নি; চালু বলে দেখানো হবে না।", en: "This locale is not live yet; it will not be shown as launched." },
  LOCALE_NOT_ALLOWED: { bn: "আপনার প্রতিষ্ঠানে এই ভাষা অনুমোদিত নয়।", en: "This locale is not allowed for your tenant." },
  LOCALE_NOT_READY: { bn: "সব মূল লেখা মানুষের পর্যালোচনা পায়নি; ভাষা চালু করা যাবে না।", en: "Not every core string has human review; the locale cannot go live." },
  LOCALE_LOCKED: { bn: "বাংলা ও ইংরেজি মূল ভিত্তি; এগুলো বন্ধ করা যাবে না।", en: "Bangla and English are the base locales and cannot be suspended." },
  INVALID_STATE: { bn: "বর্তমান অবস্থায় এই কাজ করা যাবে না।", en: "This cannot be done in the current state." },
  SELF_REVIEW: { bn: "নিজের জমা দেওয়া অনুবাদ নিজে পর্যালোচনা করা যাবে না।", en: "You cannot review a translation you submitted." },
  REASON_REQUIRED: { bn: "কারণ লিখতে হবে।", en: "A reason is required." },
  PLAIN_TEXT_ONLY: { bn: "অনুবাদে শুধু সাধারণ লেখা চলবে; কোড, মার্কআপ বা দিক-নিয়ন্ত্রণ চিহ্ন নয়।", en: "Translations are plain text only; no code, markup or direction-control marks." },
  PLACEHOLDER_MISMATCH: { bn: "অনুবাদে মূল লেখার স্থানধারকগুলো হুবহু থাকতে হবে।", en: "The translation must keep exactly the placeholders of the source text." },
  TRANSLATION_LOCKED: { bn: "পর্যালোচিত অনুবাদ সরাসরি বদলানো যাবে না; আগে প্রত্যাহার করতে হবে।", en: "A reviewed translation cannot be overwritten directly; withdraw it first." },
  REVISION_CONFLICT: { bn: "একই সঙ্গে অন্য কেউ বদলেছেন; সর্বশেষ রূপ দেখে আবার চেষ্টা করুন।", en: "Someone else changed this at the same time; reload and retry." },
  MODULE_DISABLED: { bn: "ভাষার নতুন লেখা বন্ধ আছে; প্রত্যাহার ও মূল পছন্দে ফেরা তবু চলবে।", en: "New language writes are disabled; withdrawal and resetting preferences still work." },
});
export const errorMessages = (code) =>
  ERROR_TEXT[code] ?? { bn: "ভাষার কাজটি করা যায়নি।", en: "The language action could not be completed." };
