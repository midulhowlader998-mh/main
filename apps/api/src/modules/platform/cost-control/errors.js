// ধাপ ৭৬৬–৭৭০ খরচ নিয়ন্ত্রণ: সব ত্রুটি-বার্তা বাংলা ও ইংরেজি দুই ভাষায়।
// অন্য ভাড়াটের বাজেট/সতর্কতার অস্তিত্ব বার্তায় ফাঁস হয় না (একই NOT_FOUND)।
export class CostControlError extends Error {
  constructor(code, status = 400, details = undefined) {
    super(ERROR_TEXT[code]?.en ?? "Cost control request could not be completed.");
    this.name = "CostControlError"; this.code = code; this.status = status;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, status = 400, details) => {
  throw new CostControlError(code, status, details);
};
export const ERROR_TEXT = Object.freeze({
  VALIDATION: { bn: "তথ্য ঠিকভাবে দিন।", en: "Please correct the submitted details." },
  FORBIDDEN_FIELD: { bn: "এই তথ্য পাঠানো যাবে না।", en: "This field must not be submitted." },
  FORBIDDEN: { bn: "এই কাজের অনুমতি নেই।", en: "You are not allowed to do this." },
  NOT_FOUND: { bn: "চাওয়া বাজেট বা সতর্কতা পাওয়া যায়নি।", en: "The requested budget or alert was not found." },
  INVALID_STATE: { bn: "বর্তমান অবস্থায় এই কাজ করা যাবে না।", en: "This cannot be done in the current state." },
  FOUR_EYES_REQUIRED: { bn: "বাজেট বাড়ানো বা নতুন বাজেট বসাতে অন্য একজন অনুমোদনকারী লাগবে; একই ব্যক্তি দুটোই করতে পারেন না।", en: "Raising or creating a budget needs a second approver; the same person cannot do both." },
  VERSION_CONFLICT: { bn: "বাজেটটি মাঝে বদলে গেছে; নতুন সংস্করণ দেখে আবার চেষ্টা করুন।", en: "The budget changed in the meantime; review the current version and retry." },
  MODULE_DISABLED: { bn: "খরচ নিয়ন্ত্রণের নতুন লেখা বন্ধ আছে; বাজেট কমানো, স্বীকার ও বন্ধ করা তবু চলবে।", en: "New cost control writes are disabled; lowering budgets, acknowledging and resolving still work." },
});
export const errorMessages = (code) =>
  ERROR_TEXT[code] ?? { bn: "খরচ নিয়ন্ত্রণের অনুরোধ সম্পন্ন করা যায়নি।",
    en: "Cost control request could not be completed." };
