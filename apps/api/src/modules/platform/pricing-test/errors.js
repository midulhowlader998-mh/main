// ধাপ ৮০৬–৮১০ মূল্য পরীক্ষা: সব ত্রুটি-বার্তা বাংলা ও ইংরেজিতে।
// অন্য ভাড়াটের রেকর্ডের অস্তিত্ব বার্তায় ফাঁস হয় না (একই NOT_FOUND)।
export class PricingTestError extends Error {
  constructor(code, status = 400, details = undefined) {
    super(ERROR_TEXT[code]?.en ?? "Pricing test request could not be completed.");
    this.name = "PricingTestError"; this.code = code; this.status = status;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, status = 400, details) => {
  throw new PricingTestError(code, status, details);
};
export const ERROR_TEXT = Object.freeze({
  VALIDATION: { bn: "তথ্য ঠিকভাবে দিন।", en: "Please correct the submitted details." },
  FORBIDDEN_FIELD: { bn: "এই তথ্য পাঠানো যাবে না; এটি সার্ভার নির্ধারণ করে।", en: "This field must not be submitted; the server determines it." },
  FORBIDDEN: { bn: "এই কাজের অনুমতি নেই।", en: "You are not allowed to do this." },
  NOT_FOUND: { bn: "চাওয়া মূল্য-পরীক্ষার রেকর্ড পাওয়া যায়নি।", en: "The requested pricing-test record was not found." },
  ADULT_ONLY: { bn: "মূল্য পরীক্ষা শুধু প্রাপ্তবয়স্কদের জন্য; শিশুদের লক্ষ্য করা যায় না।", en: "Pricing tests are for adults only; children must not be targeted." },
  INVALID_STATE: { bn: "পরীক্ষার বর্তমান অবস্থায় এই কাজ করা যায় না।", en: "This action is not allowed in the experiment's current state." },
  VERSION_CONFLICT: { bn: "মাঝে পরীক্ষা বদলেছে; নতুন করে পড়ে আবার চেষ্টা করুন।", en: "The experiment changed meanwhile; reload and try again." },
  IDEMPOTENCY_CONFLICT: { bn: "একই চাবি ভিন্ন অনুরোধে ব্যবহার করা যাবে না।", en: "The same key cannot be used for a different request." },
  MODULE_DISABLED: { bn: "নতুন মূল্য পরীক্ষা বন্ধ আছে; প্রত্যাহার ও পাঠ তবু চলবে।", en: "New pricing tests are disabled; withdrawal and reading still work." },
  EXPERIMENT_OVERLAP: { bn: "একই প্যাকেজে আরেকটি পরীক্ষা চলছে; একসঙ্গে দুটি চলবে না।", en: "Another experiment is running for this package; two cannot run at once." },
  EXPERIMENT_FULL: { bn: "পরীক্ষার নির্ধারিত অংশগ্রহণকারী পূর্ণ হয়েছে।", en: "The experiment has reached its participant limit." },
  QUOTE_INVALID: { bn: "মূল্য-উদ্ধৃতি মেলেনি; নতুন করে মূল্য দেখুন।", en: "The price quote did not match; view the price again." },
  DECISION_NOT_PROVEN: { bn: "আসল সম্পন্ন পেমেন্ট (ফেরত বাদে) ছাড়া কোনো মূল্য প্রমাণিত বলে গ্রহণ করা যাবে না।", en: "No price can be adopted as proven without real settled payments net of refunds." },
  PAYMENT_NOT_SETTLED: { bn: "পেমেন্ট সম্পন্ন বলে প্রমাণিত হয়নি; অবস্থা মুলতুবি।", en: "Payment is not proven settled; its state is pending." },
});
export const errorMessages = (code) =>
  ERROR_TEXT[code] ?? { bn: "মূল্য-পরীক্ষার অনুরোধ সম্পন্ন করা যায়নি।",
    en: "Pricing test request could not be completed." };
