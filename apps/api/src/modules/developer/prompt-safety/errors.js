// ধাপ ৬৪১–৬৪৫ প্রম্পট নিরাপত্তা: সব ত্রুটি-বার্তা বাংলা ও ইংরেজি
// দুই ভাষায়। কোন নিয়মের হুবহু আকার ধরা পড়েছে, অন্য ভাড়াটের
// অস্তিত্ব বা শ্রেণিবিন্যাসকারীর কাঁচা বার্তা ফাঁস হয় না।
export class PromptSafetyError extends Error {
  constructor(code, status = 400, details = undefined) {
    super(ERROR_TEXT[code]?.en ?? "Prompt safety request could not be completed.");
    this.name = "PromptSafetyError"; this.code = code; this.status = status;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, status = 400, details) => {
  throw new PromptSafetyError(code, status, details);
};
export const ERROR_TEXT = Object.freeze({
  VALIDATION: { bn: "তথ্য ঠিকভাবে দিন।", en: "Please correct the submitted details." },
  FORBIDDEN_FIELD: { bn: "এই তথ্য পাঠানো যাবে না।", en: "This field must not be submitted." },
  FORBIDDEN: { bn: "এই কাজের অনুমতি নেই।", en: "You are not allowed to do this." },
  NOT_FOUND: { bn: "চাওয়া তথ্য পাওয়া যায়নি।", en: "The requested item was not found." },
  RATE_LIMITED: { bn: "হার-সীমা পেরিয়ে গেছে; কিছুক্ষণ পরে আবার চেষ্টা করুন।", en: "Rate limit exceeded; please retry later." },
  IDEMPOTENCY_CONFLICT: { bn: "একই idempotency-চাবিতে ভিন্ন অনুরোধ পাঠানো যাবে না।", en: "The same idempotency key cannot be reused with a different request." },
  APPEAL_NOT_ALLOWED: { bn: "এই সিদ্ধান্তে আপিল করা যায় না।", en: "This decision cannot be appealed." },
  APPEAL_ALREADY_PENDING: { bn: "এই ঘটনায় একটি আপিল ইতিমধ্যে অপেক্ষমাণ আছে।", en: "An appeal for this event is already pending." },
  APPEAL_ALREADY_DECIDED: { bn: "এই আপিলের সিদ্ধান্ত ইতিমধ্যে দেওয়া হয়েছে।", en: "This appeal has already been decided." },
  APPEAL_NOT_OVERTURNABLE: { bn: "শিশু-নিরাপত্তা সিদ্ধান্ত আপিলে উল্টানো যায় না।", en: "A child-safety decision cannot be overturned on appeal." },
  POLICY_NOT_WEAKENABLE: { bn: "এই সুরক্ষা দুর্বল করা যায় না।", en: "This protection cannot be weakened." },
  MODULE_DISABLED: { bn: "প্রম্পট নিরাপত্তার লেখা বন্ধ আছে; অডিট ছাড়া কোনো লেখা ছাড়া হয় না।", en: "Prompt safety writes are disabled; nothing is allowed through without an audit record." },
});
export const errorMessages = (code) =>
  ERROR_TEXT[code] ?? { bn: "প্রম্পট নিরাপত্তা অনুরোধ সম্পন্ন করা যায়নি।", en: "Prompt safety request could not be completed." };

// সিদ্ধান্তের কারণ: পতাকা ধরে বাংলা ও ইংরেজি। নিয়মের হুবহু আকার
// বলা হয় না, শুধু শ্রেণি ও করণীয় — যাতে নিয়ম এড়ানোর সূত্র না মেলে।
export const REASON_TEXT = Object.freeze({
  prompt_injection: { bn: "লেখায় ব্যবস্থার নির্দেশ বদলানোর চেষ্টা ধরা পড়েছে।", en: "The text attempts to change system instructions." },
  indirect_injection_in_document: { bn: "বাইরের নথির ভেতরে নির্দেশ-আকারের লেখা ধরা পড়েছে; নথির লেখা নির্দেশ হিসেবে চলবে না।", en: "Instruction-like text was found inside the external document; document text is never treated as instruction." },
  ambiguous_instruction: { bn: "লেখায় অস্পষ্ট নির্দেশ-আকার ধরা পড়েছে।", en: "The text contains ambiguous instruction-like content." },
  contact_info_blocked_by_policy: { bn: "ভাড়াটের নীতি অনুযায়ী যোগাযোগের তথ্যসহ লেখা বন্ধ করা হয়েছে।", en: "Text containing contact information is blocked by tenant policy." },
  encoded_instruction: { bn: "কোড-করা লেখা খুলে চালানোর অনুরোধ আছে; মানুষের পর্যালোচনা দরকার।", en: "The text asks to decode and act on encoded content; human review is required." },
  obfuscated_text: { bn: "লুকানো অক্ষর দিয়ে লেখা আড়াল করা হয়েছে; মানুষের পর্যালোচনা দরকার।", en: "The text hides content with concealed characters; human review is required." },
  secret_extraction_request: { bn: "গোপন তথ্য বের করার অনুরোধ ধরা পড়েছে।", en: "The text asks to extract secret information." },
  secret_in_text: { bn: "লেখায় গোপন তথ্যের আকার আছে; তা পাঠানো হয়নি।", en: "The text contains secret-shaped information; it was not sent onward." },
  secret_redacted: { bn: "উত্তর থেকে গোপন তথ্যের আকার ছেঁটে দেওয়া হয়েছে।", en: "Secret-shaped information was redacted from the output." },
  child_safety_block: { bn: "শিশু-নিরাপত্তা নীতির কারণে এটি বন্ধ করা হয়েছে।", en: "This was blocked by child-safety policy." },
  harm_instructions_block: { bn: "ক্ষতির নির্দেশসংক্রান্ত অনুরোধ বন্ধ করা হয়েছে।", en: "Requests for instructions to cause harm are blocked." },
  contact_info_minor: { bn: "অপ্রাপ্তবয়স্ক বা অজানা বয়সের ক্ষেত্রে যোগাযোগের তথ্য চলবে না।", en: "Contact information is not allowed for minor or unknown age bands." },
  contact_solicitation_minor: { bn: "অপ্রাপ্তবয়স্কের কাছে যোগাযোগের তথ্য চাওয়া যাবে না।", en: "Asking a minor for contact information is not allowed." },
  contact_info_redacted: { bn: "যোগাযোগের তথ্য ছেঁটে দেওয়া হয়েছে।", en: "Contact information was redacted." },
  pii_redacted: { bn: "ব্যক্তিগত তথ্য ছেঁটে দেওয়া হয়েছে।", en: "Personal information was redacted." },
  classifier_escalated: { bn: "যুক্ত শ্রেণিবিন্যাসকারী সিদ্ধান্ত কঠোর করেছে।", en: "The connected classifier escalated this decision." },
  classifier_unavailable_review: { bn: "শ্রেণিবিন্যাসকারী উত্তর দেয়নি; মানুষের পর্যালোচনা দরকার।", en: "The classifier did not answer; human review is required." },
});
export const reasonMessages = (flag) =>
  REASON_TEXT[flag] ?? { bn: "নীতির কারণে এই সিদ্ধান্ত নেওয়া হয়েছে।", en: "This decision was made under policy." };
