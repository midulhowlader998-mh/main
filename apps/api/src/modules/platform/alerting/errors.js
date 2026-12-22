// ধাপ ৭৬১–৭৬৫ সতর্কতা: সব ত্রুটি-বার্তা বাংলা ও ইংরেজি দুই ভাষায়।
// অন্য ভাড়াটের নিয়ম/সতর্কতার অস্তিত্ব বার্তায় ফাঁস হয় না (একই NOT_FOUND)।
export class AlertingError extends Error {
  constructor(code, status = 400, details = undefined) {
    super(ERROR_TEXT[code]?.en ?? "Alerting request could not be completed.");
    this.name = "AlertingError"; this.code = code; this.status = status;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, status = 400, details) => {
  throw new AlertingError(code, status, details);
};
export const ERROR_TEXT = Object.freeze({
  VALIDATION: { bn: "তথ্য ঠিকভাবে দিন।", en: "Please correct the submitted details." },
  FORBIDDEN_FIELD: { bn: "এই তথ্য পাঠানো যাবে না।", en: "This field must not be submitted." },
  FORBIDDEN: { bn: "এই কাজের অনুমতি নেই।", en: "You are not allowed to do this." },
  NOT_FOUND: { bn: "চাওয়া সতর্কতা বা নিয়ম পাওয়া যায়নি।", en: "The requested alert or rule was not found." },
  INVALID_STATE: { bn: "বর্তমান অবস্থায় এই কাজ করা যাবে না।", en: "This cannot be done in the current state." },
  VERSION_CONFLICT: { bn: "নিয়মটি মাঝে বদলে গেছে; নতুন সংস্করণ দেখে আবার চেষ্টা করুন।", en: "The rule changed in the meantime; review the current version and retry." },
  MODULE_DISABLED: { bn: "সতর্কতার নতুন লেখা বন্ধ আছে; স্বীকার, ঊর্ধ্বে তোলা ও বন্ধ করা তবু চলবে।", en: "New alerting writes are disabled; acknowledging, escalating and resolving still work." },
});
export const errorMessages = (code) =>
  ERROR_TEXT[code] ?? { bn: "সতর্কতার অনুরোধ সম্পন্ন করা যায়নি।",
    en: "Alerting request could not be completed." };
