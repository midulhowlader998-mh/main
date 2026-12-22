// ধাপ ৬৫১–৬৫৫ অটোমেশন বাজার: সব ত্রুটি বাংলা ও ইংরেজি দুই ভাষায়।
// অপ্রকাশিত বা বয়স-অনুপযুক্ত ছাঁচের অস্তিত্ব বার্তায় ফাঁস হয় না
// (সব ক্ষেত্রে একই NOT_FOUND)।
export class AutomationMarketError extends Error {
  constructor(code, status = 400, details = undefined) {
    super(ERROR_TEXT[code]?.en ?? "Automation market request could not be completed.");
    this.name = "AutomationMarketError"; this.code = code; this.status = status;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, status = 400, details) => {
  throw new AutomationMarketError(code, status, details);
};
export const ERROR_TEXT = Object.freeze({
  VALIDATION: { bn: "তথ্য ঠিকভাবে দিন।", en: "Please correct the submitted details." },
  INVALID_TEMPLATE: { bn: "ছাঁচটি অনুমোদিত trigger/action তালিকার বাইরে, তাই নেওয়া হয়নি।", en: "The template is outside the allowed trigger/action list, so it was not accepted." },
  FORBIDDEN_FIELD: { bn: "এই তথ্য পাঠানো যাবে না।", en: "This field must not be submitted." },
  FORBIDDEN: { bn: "এই কাজের অনুমতি নেই।", en: "You are not allowed to do this." },
  NOT_FOUND: { bn: "চাওয়া অটোমেশন ছাঁচ পাওয়া যায়নি।", en: "The requested automation template was not found." },
  SLUG_CONFLICT: { bn: "এই ঠিকানা-নাম (স্লাগ) ব্যবহার করা যাবে না।", en: "This slug cannot be used." },
  INVALID_STATE: { bn: "বর্তমান অবস্থায় এই কাজ করা যাবে না।", en: "This cannot be done in the current state." },
  APPROVAL_REQUIRED: { bn: "অনুমোদনের প্রমাণ ছাড়া ছাঁচ প্রকাশ করা যাবে না।", en: "A template cannot be published without approval evidence." },
  CONSENT_REQUIRED: { bn: "অনুমতির সারাংশ পড়ে সম্মতি না দিলে ইনস্টল বা চালু হবে না।", en: "Install or run requires consent after reading the permission summary." },
  PERMISSION_MISMATCH: { bn: "সম্মতি দেওয়া অনুমতি চাওয়া অনুমতির সঙ্গে মেলেনি; সারাংশ আবার পড়ুন।", en: "Consented permissions do not match the requested permissions; read the summary again." },
  ENTITLEMENT_PENDING: { bn: "কেনার অধিকার যাচাই অপেক্ষমাণ, তাই ইনস্টল হয়নি।", en: "Ownership check is pending, so nothing was installed." },
  NOT_OWNED: { bn: "এই ছাঁচ কেনা হয়নি, তাই ইনস্টল হয়নি।", en: "This template is not purchased, so nothing was installed." },
  INSTALL_UNBOUND: { bn: "ইনস্টলের সেবা এখনো যুক্ত নয়, তাই কিছুই ইনস্টল হয়নি।", en: "The install service is not connected yet, so nothing was installed." },
  NOT_INSTALLED: { bn: "এই ছাঁচ ইনস্টল করা নেই, তাই চালু করা যাবে না।", en: "This template is not installed, so it cannot run." },
  RUNTIME_UNBOUND: { bn: "চালানোর সেবা এখনো যুক্ত নয়, তাই কিছুই চলেনি।", en: "The runtime service is not connected yet, so nothing ran." },
  REVIEW_NOT_VERIFIED: { bn: "যাচাইকৃত ইনস্টল ছাড়া পর্যালোচনা দেওয়া যায় না।", en: "Only a verified install can leave a review." },
  SELF_REVIEW: { bn: "নিজের ছাঁচে নিজে পর্যালোচনা দেওয়া যায় না।", en: "You cannot review your own template." },
  RATE_LIMITED: { bn: "হার-সীমা পেরিয়ে গেছে; কিছুক্ষণ পরে আবার চেষ্টা করুন।", en: "Rate limit exceeded; please retry later." },
  MODULE_DISABLED: { bn: "অটোমেশন বাজারের নতুন লেখা বন্ধ আছে; বিরতি, আনইনস্টল ও প্রত্যাহার তবু চলবে।", en: "New automation market writes are disabled; pause, uninstall and withdrawal still work." },
});
export const errorMessages = (code) =>
  ERROR_TEXT[code] ?? { bn: "অটোমেশন বাজারের অনুরোধ সম্পন্ন করা যায়নি।", en: "Automation market request could not be completed." };
