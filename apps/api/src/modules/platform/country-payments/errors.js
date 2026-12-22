// ধাপ ৭৮১–৭৮৫ দেশভিত্তিক পেমেন্ট: সব ত্রুটি-বার্তা বাংলা ও
// ইংরেজি দুই ভাষায়। অন্য ভাড়াটের config/চেষ্টার অস্তিত্ব
// বার্তায় ফাঁস হয় না (একই NOT_FOUND)।
export class CountryPaymentsError extends Error {
  constructor(code, status = 400, details = undefined) {
    super(ERROR_TEXT[code]?.en
      ?? "Country payment request could not be completed.");
    this.name = "CountryPaymentsError"; this.code = code;
    this.status = status;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, status = 400, details) => {
  throw new CountryPaymentsError(code, status, details);
};
export const ERROR_TEXT = Object.freeze({
  VALIDATION: { bn: "তথ্য ঠিকভাবে দিন।",
    en: "Please correct the submitted details." },
  FORBIDDEN_FIELD: { bn: "এই তথ্য পাঠানো যাবে না।",
    en: "This field must not be submitted." },
  FORBIDDEN: { bn: "এই কাজের অনুমতি নেই।",
    en: "You are not allowed to do this." },
  NOT_FOUND: { bn: "চাওয়া পেমেন্ট মাধ্যম বা চেষ্টা পাওয়া যায়নি।",
    en: "The requested payment method or attempt was not found." },
  INVALID_STATE: { bn: "বর্তমান অবস্থায় এই কাজ করা যাবে না।",
    en: "This cannot be done in the current state." },
  VERSION_CONFLICT: { bn: "মাধ্যমটি মাঝে বদলে গেছে; নতুন সংস্করণ দেখে আবার চেষ্টা করুন।",
    en: "The method changed in the meantime; review the current version and retry." },
  LICENCE_PORT_UNBOUND: { bn: "লাইসেন্স যাচাইয়ের সেবা এখনো যুক্ত নয়, তাই মাধ্যম চালু করা যায়নি।",
    en: "Licence verification is not connected yet, so the method was not enabled." },
  LICENCE_NOT_VERIFIED: { bn: "এই দেশ ও প্রদানকারীর লাইসেন্স যাচাই হয়নি, তাই মাধ্যম চালু করা যায়নি।",
    en: "The licence for this country and provider is not verified, so the method was not enabled." },
  MODULE_DISABLED: { bn: "দেশভিত্তিক পেমেন্টের নতুন লেখা বন্ধ আছে; মাধ্যম বন্ধ করা ও পাঠ তবু চলবে।",
    en: "New country payment writes are disabled; disabling a method and reading still work." },
});
export const errorMessages = (code) =>
  ERROR_TEXT[code] ?? { bn: "দেশভিত্তিক পেমেন্টের অনুরোধ সম্পন্ন করা যায়নি।",
    en: "Country payment request could not be completed." };
