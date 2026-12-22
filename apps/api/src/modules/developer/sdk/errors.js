// ধাপ ৫৬১–৫৬৫ SDK: সব ত্রুটি-বার্তা বাংলা ও ইংরেজি দুই ভাষায়।
// ভিতরের বিবরণ (কোন চাবি মিলল না, অন্য ভাড়াটের অস্তিত্ব) বার্তায় ফাঁস হয় না।
export class SdkError extends Error {
  constructor(code, status = 400, details = undefined) {
    super(ERROR_TEXT[code]?.en ?? "SDK request could not be completed.");
    this.name = "SdkError"; this.code = code; this.status = status;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, status = 400, details) => { throw new SdkError(code, status, details); };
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
  INVALID_VERSION: { bn: "সংস্করণের আকার ঠিক নয়।", en: "The version format is invalid." },
  VERSION_INCOMPATIBLE: { bn: "SDK সংস্করণ সার্ভারের সঙ্গে মেলে না; বড় সংস্করণ হালনাগাদ করুন।", en: "SDK version is incompatible with the server; upgrade the major version." },
  RELEASE_EXISTS: { bn: "এই সংস্করণ আগে থেকেই আছে।", en: "This release version already exists." },
  INVALID_STATE: { bn: "বর্তমান অবস্থায় এই কাজ করা যাবে না।", en: "This cannot be done in the current state." },
  SELF_REVIEW: { bn: "নিজের খসড়া নিজে অনুমোদন করা যায় না।", en: "You cannot approve your own draft." },
  PORT_UNBOUND: { bn: "এই সেবা এখনো যুক্ত নয়, তাই কাজটি করা যায়নি।", en: "This service is not connected yet, so the operation was not performed." },
  MALFORMED_RESPONSE: { bn: "সার্ভারের উত্তর বোঝা যায়নি; কাজ হয়েছে বলে ধরা হয়নি।", en: "The server response could not be understood; nothing is assumed done." },
  NETWORK: { bn: "সংযোগ ব্যর্থ হয়েছে; কাজ হয়েছে বলে ধরা হয়নি।", en: "The connection failed; nothing is assumed done." },
  INSECURE_BASE_URL: { bn: "SDK-এর ঠিকানা নিরাপদ (https) হতে হবে।", en: "The SDK base URL must be secure (https)." },
  WEAK_SECRET: { bn: "ওয়েবহুক গোপন তথ্য যথেষ্ট শক্ত নয়।", en: "The webhook secret is not strong enough." },
  MODULE_DISABLED: { bn: "SDK-এর নতুন লেখা বন্ধ আছে; চাবি বাতিল তবু চলবে।", en: "New SDK writes are disabled; key revocation still works." },
});
export const errorMessages = (code) =>
  ERROR_TEXT[code] ?? { bn: "SDK অনুরোধ সম্পন্ন করা যায়নি।", en: "SDK request could not be completed." };
