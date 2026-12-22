// ধাপ ৬২৬–৬৩০ AI গেটওয়ে: সব ত্রুটি-বার্তা বাংলা ও ইংরেজি দুই ভাষায়।
// ভিতরের বিবরণ (কোন চাবি মিলল না, সরবরাহকারীর কাঁচা বার্তা, অন্য
// ভাড়াটের অস্তিত্ব) বার্তায় ফাঁস হয় না।
export class AiGatewayError extends Error {
  constructor(code, status = 400, details = undefined) {
    super(ERROR_TEXT[code]?.en ?? "AI gateway request could not be completed.");
    this.name = "AiGatewayError"; this.code = code; this.status = status;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, status = 400, details) => {
  throw new AiGatewayError(code, status, details);
};
export const ERROR_TEXT = Object.freeze({
  VALIDATION: { bn: "তথ্য ঠিকভাবে দিন।", en: "Please correct the submitted details." },
  FORBIDDEN_FIELD: { bn: "এই তথ্য পাঠানো যাবে না।", en: "This field must not be submitted." },
  FORBIDDEN: { bn: "এই কাজের অনুমতি নেই।", en: "You are not allowed to do this." },
  NOT_FOUND: { bn: "চাওয়া তথ্য পাওয়া যায়নি।", en: "The requested item was not found." },
  INVALID_KEY: { bn: "API চাবি গ্রহণ করা যায়নি।", en: "The API key was not accepted." },
  SCOPE_DENIED: { bn: "এই চাবির এই কাজের অনুমতি (স্কোপ) নেই।", en: "This key does not have the scope for this operation." },
  INVALID_SCOPE: { bn: "স্কোপ ঠিক নয়; তালিকার বাইরের বা ওয়াইল্ডকার্ড স্কোপ দেওয়া যায় না।", en: "Invalid scope; unknown or wildcard scopes are never granted." },
  RATE_LIMITED: { bn: "হার-সীমা পেরিয়ে গেছে; কিছুক্ষণ পরে আবার চেষ্টা করুন।", en: "Rate limit exceeded; please retry later." },
  KEY_LIMIT: { bn: "সক্রিয় চাবির সীমা পূর্ণ; আগে একটি বাতিল করুন।", en: "Active key limit reached; revoke one first." },
  UNKNOWN_MODEL: { bn: "এই মডেল অনুমোদিত তালিকায় নেই।", en: "This model is not on the approved list." },
  UNKNOWN_TASK: { bn: "কাজের ধরন তালিকার বাইরে।", en: "The task type is not on the approved list." },
  AGE_RESTRICTED: { bn: "এই ধরনের কাজ এই বয়স-বন্ধনীর জন্য অনুমোদিত নয়।", en: "This task type is not allowed for this age band." },
  CONTENT_BLOCKED: { bn: "এই অনুরোধ নীতির কারণে বন্ধ করা হয়েছে।", en: "This request was blocked by content policy." },
  PII_BLOCKED: { bn: "অনুরোধে যোগাযোগের বা গোপন তথ্য থাকায় তা পাঠানো হয়নি।", en: "The request was not sent because it contains contact or secret information." },
  PROVIDER_UNBOUND: { bn: "AI সরবরাহকারী এখনো যুক্ত নয়, তাই উত্তর তৈরি হয়নি।", en: "No AI provider is connected yet, so no answer was produced." },
  PROVIDER_MALFORMED: { bn: "সরবরাহকারীর উত্তর বোঝা যায়নি; কাজ হয়েছে বলে ধরা হয়নি।", en: "The provider response could not be understood; nothing is assumed done." },
  PROVIDER_TIMEOUT: { bn: "সরবরাহকারী সময়মতো উত্তর দেয়নি; কাজ হয়েছে বলে ধরা হয়নি।", en: "The provider did not answer in time; nothing is assumed done." },
  IDEMPOTENCY_CONFLICT: { bn: "একই idempotency-চাবিতে ভিন্ন অনুরোধ পাঠানো যাবে না।", en: "The same idempotency key cannot be reused with a different request." },
  MODULE_DISABLED: { bn: "AI গেটওয়ের নতুন লেখা বন্ধ আছে; চাবি বাতিল তবু চলবে।", en: "New AI gateway writes are disabled; key revocation still works." },
});
export const errorMessages = (code) =>
  ERROR_TEXT[code] ?? { bn: "AI গেটওয়ে অনুরোধ সম্পন্ন করা যায়নি।", en: "AI gateway request could not be completed." };
