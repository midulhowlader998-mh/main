// ধাপ ৬৬৬–৬৭০ ডেভেলপার বিশ্লেষণ: সব ত্রুটি-বার্তা বাংলা ও ইংরেজি
// দুই ভাষায়। অন্য ডেভেলপারের অস্তিত্ব বা পোর্টের ভিতরের বিবরণ
// বার্তায় ফাঁস হয় না।
export class DeveloperAnalyticsError extends Error {
  constructor(code, status = 400, details = undefined) {
    super(ERROR_TEXT[code]?.en
      ?? "Developer analytics request could not be completed.");
    this.name = "DeveloperAnalyticsError";
    this.code = code; this.status = status;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, status = 400, details) => {
  throw new DeveloperAnalyticsError(code, status, details);
};
export const ERROR_TEXT = Object.freeze({
  VALIDATION: { bn: "তথ্য ঠিকভাবে দিন।",
    en: "Please correct the submitted details." },
  FORBIDDEN_FIELD: { bn: "এই তথ্য পাঠানো যাবে না।",
    en: "This field must not be submitted." },
  FORBIDDEN: { bn: "এই কাজের অনুমতি নেই।",
    en: "You are not allowed to do this." },
  NOT_FOUND: { bn: "চাওয়া তথ্য পাওয়া যায়নি।",
    en: "The requested item was not found." },
  INVALID_RANGE: { bn: "তারিখের পরিসর ঠিকভাবে দিন।",
    en: "Please give a valid date range." },
  RANGE_TOO_LARGE: { bn: "তারিখের পরিসর অনুমোদিত সীমার বেশি।",
    en: "The date range exceeds the allowed limit." },
  EVENT_CONFLICT: { bn: "একই ঘটনা-চিহ্নে ভিন্ন তথ্য বসানো যায় না।",
    en: "Different data cannot be placed under the same event reference." },
  SOURCE_UNBOUND: { bn: "এই উৎসের সেবা এখনো যুক্ত নয়, তাই কোনো সংখ্যা দেখানো হয়নি।",
    en: "This source is not connected yet, so no numbers were shown." },
  SOURCE_INVALID: { bn: "উৎস থেকে আসা তথ্য যাচাই করা যায়নি, তাই কিছুই নেওয়া হয়নি।",
    en: "Source data could not be verified, so nothing was accepted." },
  RATE_LIMITED: { bn: "হার-সীমা পেরিয়ে গেছে; কিছুক্ষণ পরে আবার চেষ্টা করুন।",
    en: "Rate limit exceeded; please retry later." },
  MODULE_DISABLED: { bn: "বিশ্লেষণের নতুন লেখা বন্ধ আছে; আগের হিসাব পড়া যাবে।",
    en: "New analytics writes are disabled; existing figures can still be read." },
});
export const errorMessages = (code) =>
  ERROR_TEXT[code] ?? { bn: "ডেভেলপার বিশ্লেষণের অনুরোধ সম্পন্ন করা যায়নি।",
    en: "Developer analytics request could not be completed." };
