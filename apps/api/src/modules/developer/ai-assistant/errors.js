// ধাপ ৬৪৬–৬৫০ AI সহকারী: সব ত্রুটি-বার্তা বাংলা ও ইংরেজি দুই ভাষায়।
// ভিতরের বিবরণ (সরবরাহকারীর কাঁচা বার্তা, অন্য ভাড়াটের অস্তিত্ব,
// কোন নিয়মে আটকাল) বার্তায় ফাঁস হয় না।
export class AiAssistantError extends Error {
  constructor(code, status = 400, details = undefined) {
    super(ERROR_TEXT[code]?.en ?? "AI assistant request could not be completed.");
    this.name = "AiAssistantError"; this.code = code; this.status = status;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, status = 400, details) => {
  throw new AiAssistantError(code, status, details);
};
export const ERROR_TEXT = Object.freeze({
  VALIDATION: { bn: "তথ্য ঠিকভাবে দিন।", en: "Please correct the submitted details." },
  FORBIDDEN_FIELD: { bn: "এই তথ্য পাঠানো যাবে না।", en: "This field must not be submitted." },
  FORBIDDEN: { bn: "এই কাজের অনুমতি নেই।", en: "You are not allowed to do this." },
  NOT_FOUND: { bn: "চাওয়া তথ্য পাওয়া যায়নি।", en: "The requested item was not found." },
  INVALID_TOOL: { bn: "এই tool অনুমোদিত তালিকায় নেই; যথেচ্ছ কোড, ঠিকানা বা ডেটাবেস-প্রশ্ন দেওয়া যায় না।", en: "This tool is not on the approved list; arbitrary code, URLs or database queries are never accepted." },
  ASSISTANT_NOT_ACTIVE: { bn: "এই সহকারী এখন সক্রিয় নয়।", en: "This assistant is not active." },
  SESSION_CLOSED: { bn: "এই অধিবেশন বন্ধ হয়ে গেছে।", en: "This conversation session is closed." },
  AGE_RESTRICTED: { bn: "এই সহকারী এই বয়স-বন্ধনীর জন্য অনুমোদিত নয়।", en: "This assistant is not allowed for this age band." },
  CONTENT_BLOCKED: { bn: "এই অনুরোধ নীতির কারণে বন্ধ করা হয়েছে।", en: "This request was blocked by content policy." },
  PII_BLOCKED: { bn: "অনুরোধে যোগাযোগের বা গোপন তথ্য থাকায় তা পাঠানো হয়নি।", en: "The request was not sent because it contains contact or secret information." },
  PROVIDER_UNBOUND: { bn: "AI সরবরাহকারী এখনো যুক্ত নয়, তাই উত্তর তৈরি হয়নি।", en: "No AI provider is connected yet, so no answer was produced." },
  PROVIDER_MALFORMED: { bn: "সরবরাহকারীর উত্তর বোঝা যায়নি; কাজ হয়েছে বলে ধরা হয়নি।", en: "The provider response could not be understood; nothing is assumed done." },
  PROVIDER_TIMEOUT: { bn: "সরবরাহকারী সময়মতো উত্তর দেয়নি; কাজ হয়েছে বলে ধরা হয়নি।", en: "The provider did not answer in time; nothing is assumed done." },
  ACTION_EXPIRED: { bn: "অনুমোদনের সময় পেরিয়ে গেছে; কাজটি চলেনি।", en: "The approval window has expired; the action did not run." },
  ACTION_NOT_PENDING: { bn: "এই কাজ এখন অনুমোদনের অপেক্ষায় নেই।", en: "This action is not awaiting approval." },
  IDEMPOTENCY_CONFLICT: { bn: "একই idempotency-চাবিতে ভিন্ন অনুরোধ পাঠানো যাবে না।", en: "The same idempotency key cannot be reused with a different request." },
  LIMIT_REACHED: { bn: "সীমা পূর্ণ; আগে কিছু বন্ধ করুন।", en: "Limit reached; close or disable something first." },
  MODULE_DISABLED: { bn: "AI সহকারীর নতুন লেখা বন্ধ আছে; অধিবেশন বন্ধ ও প্রত্যাখ্যান তবু চলবে।", en: "New AI assistant writes are disabled; closing sessions and rejecting actions still work." },
});
export const errorMessages = (code) =>
  ERROR_TEXT[code] ?? { bn: "AI সহকারী অনুরোধ সম্পন্ন করা যায়নি।", en: "AI assistant request could not be completed." };
