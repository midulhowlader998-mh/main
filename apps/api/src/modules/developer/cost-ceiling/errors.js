// ধাপ ৬৩৬–৬৪০ খরচের ছাদ: সব ত্রুটি-বার্তা বাংলা ও ইংরেজি দুই ভাষায়।
// অন্য ভাড়াটের ছাদ/সংরক্ষণের অস্তিত্ব বার্তায় ফাঁস হয় না (একই NOT_FOUND)।
export class CostCeilingError extends Error {
  constructor(code, status = 400, details = undefined) {
    super(ERROR_TEXT[code]?.en ?? "Cost ceiling request could not be completed.");
    this.name = "CostCeilingError"; this.code = code; this.status = status;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, status = 400, details) => {
  throw new CostCeilingError(code, status, details);
};
export const ERROR_TEXT = Object.freeze({
  VALIDATION: { bn: "তথ্য ঠিকভাবে দিন।", en: "Please correct the submitted details." },
  FORBIDDEN_FIELD: { bn: "এই তথ্য পাঠানো যাবে না।", en: "This field must not be submitted." },
  FORBIDDEN: { bn: "এই কাজের অনুমতি নেই।", en: "You are not allowed to do this." },
  NOT_FOUND: { bn: "চাওয়া খরচের হিসাব পাওয়া যায়নি।", en: "The requested cost record was not found." },
  INVALID_STATE: { bn: "বর্তমান অবস্থায় এই কাজ করা যাবে না।", en: "This cannot be done in the current state." },
  FOUR_EYES_REQUIRED: { bn: "ছাদ বাড়ানো বা নতুন ছাদ বসাতে অন্য একজন অনুমোদনকারী লাগবে; একই ব্যক্তি দুটোই করতে পারেন না।", en: "Raising or creating a cap needs a second approver; the same person cannot do both." },
  CAP_NOT_CONFIGURED: { bn: "এই মুদ্রায় ভাড়াটের খরচের ছাদ এখনো বসানো হয়নি, তাই ডাক শুরু করা যায়নি।", en: "No tenant cost cap is configured for this currency, so the call was not started." },
  CAP_EXCEEDED: { bn: "খরচের ছাদে জায়গা নেই; ডাক শুরুতেই থামানো হয়েছে, কোনো খরচ লেখা হয়নি।", en: "The cost cap has no room left; the call was stopped before it started and no spend was recorded." },
  PROVIDER_UNBOUND: { bn: "সরবরাহকারীর ব্যবহার-প্রমাণ সেবা এখনো যুক্ত নয়; খরচ লেখা হয়নি, সংরক্ষণ ধরে রাখা আছে।", en: "The provider usage proof service is not connected yet; no spend was recorded and the reservation stays held." },
  PROVIDER_ECHO_INVALID: { bn: "সরবরাহকারীর ব্যবহার-প্রমাণ মেলেনি; খরচ লেখা হয়নি, সংরক্ষণ ধরে রাখা আছে।", en: "The provider usage proof did not match; no spend was recorded and the reservation stays held." },
  ACTUAL_EXCEEDS_RESERVATION: { bn: "সরবরাহকারীর জানানো খরচ সংরক্ষিত সর্বোচ্চের চেয়ে বেশি; নিষ্পত্তি থামানো হয়েছে, যাচাই দরকার।", en: "The provider-reported cost exceeds the reserved maximum; settlement was stopped for review." },
  MODULE_DISABLED: { bn: "খরচের ছাদের নতুন লেখা বন্ধ আছে; ছাদ কমানো, ছাড় ও নিষ্পত্তি তবু চলবে।", en: "New cost ceiling writes are disabled; lowering caps, releasing and settling still work." },
});
export const errorMessages = (code) =>
  ERROR_TEXT[code] ?? { bn: "খরচের ছাদের অনুরোধ সম্পন্ন করা যায়নি।",
    en: "Cost ceiling request could not be completed." };
