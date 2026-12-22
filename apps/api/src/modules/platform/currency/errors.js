// ধাপ ৭৭৬–৭৮০ মুদ্রা: সব ত্রুটি-বার্তা বাংলা ও ইংরেজি দুই ভাষায়।
// অন্য ভাড়াটের নথির অস্তিত্ব বার্তায় ফাঁস হয় না (একই NOT_FOUND)।
export class CurrencyError extends Error {
  constructor(code, status = 400, details = undefined) {
    super(ERROR_TEXT[code]?.en ?? "Currency request could not be completed.");
    this.name = "CurrencyError"; this.code = code; this.status = status;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, status = 400, details) => {
  throw new CurrencyError(code, status, details);
};
export const ERROR_TEXT = Object.freeze({
  VALIDATION: { bn: "তথ্য ঠিকভাবে দিন।", en: "Please correct the submitted details." },
  FORBIDDEN_FIELD: { bn: "এই তথ্য পাঠানো যাবে না।", en: "This field must not be submitted." },
  FORBIDDEN: { bn: "এই কাজের অনুমতি নেই।", en: "You are not allowed to do this." },
  NOT_FOUND: { bn: "চাওয়া মুদ্রার নথি পাওয়া যায়নি।", en: "The requested currency record was not found." },
  UNKNOWN_CURRENCY: { bn: "এই মুদ্রা নিবন্ধনে নেই; অনুমানে হিসাব করা হয়নি।", en: "This currency is not in the registry; nothing was calculated by guessing." },
  CURRENCY_NOT_ENABLED: { bn: "এই মুদ্রা এই প্রতিষ্ঠানে চালু নেই।", en: "This currency is not enabled for this tenant." },
  CURRENCY_MISMATCH: { bn: "ভিন্ন মুদ্রার পরিমাণ সরাসরি যোগ বা বিয়োগ করা যায় না।", en: "Amounts in different currencies cannot be added or subtracted directly." },
  ROUNDING_REQUIRED: { bn: "গোলকরণের নিয়ম স্পষ্টভাবে বেছে দিতে হবে।", en: "A rounding mode must be chosen explicitly." },
  AMOUNT_OVERFLOW: { bn: "পরিমাণ নিরাপদ সীমার বাইরে; হিসাব থামানো হয়েছে।", en: "The amount is beyond the safe limit; calculation was stopped." },
  VERSION_CONFLICT: { bn: "মাঝে সেটিংস বদলেছে; নতুন করে পড়ে আবার চেষ্টা করুন।", en: "Settings changed meanwhile; reload and try again." },
  IDEMPOTENCY_CONFLICT: { bn: "একই চাবি ভিন্ন অনুরোধে ব্যবহার করা যাবে না।", en: "The same key cannot be used for a different request." },
  MODULE_DISABLED: { bn: "মুদ্রার নতুন লেখা বন্ধ আছে; পাঠ ও প্রদর্শন তবু চলবে।", en: "New currency writes are disabled; reading and formatting still work." },
});
export const errorMessages = (code) =>
  ERROR_TEXT[code] ?? { bn: "মুদ্রার অনুরোধ সম্পন্ন করা যায়নি।",
    en: "Currency request could not be completed." };
