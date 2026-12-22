// ধাপ ৬১৬–৬২০ API চাবি: সব ত্রুটি-বার্তা বাংলা ও ইংরেজি দুই ভাষায়।
// ভুল/বাতিল/মেয়াদোত্তীর্ণ/অন্য ভাড়াটে/ভুল পরিবেশ/IP-বাইরে — বাইরে
// একই সাধারণ INVALID_KEY; আসল কারণ শুধু অডিটে, বার্তায় ফাঁস নয়।
export class ApiKeyError extends Error {
  constructor(code, status = 400, details = undefined) {
    super(ERROR_TEXT[code]?.en ?? "API key request could not be completed.");
    this.name = "ApiKeyError"; this.code = code; this.status = status;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, status = 400, details) => { throw new ApiKeyError(code, status, details); };
export const ERROR_TEXT = Object.freeze({
  VALIDATION: { bn: "তথ্য ঠিকভাবে দিন।", en: "Please correct the submitted details." },
  FORBIDDEN_FIELD: { bn: "এই তথ্য পাঠানো যাবে না।", en: "This field must not be submitted." },
  FORBIDDEN: { bn: "এই কাজের অনুমতি নেই।", en: "You are not allowed to do this." },
  NOT_FOUND: { bn: "চাওয়া তথ্য পাওয়া যায়নি।", en: "The requested item was not found." },
  INVALID_KEY: { bn: "API চাবি গ্রহণ করা যায়নি।", en: "The API key was not accepted." },
  SCOPE_DENIED: { bn: "এই চাবির এই কাজের অনুমতি (স্কোপ) নেই।", en: "This key does not have the scope for this operation." },
  INVALID_SCOPE: { bn: "স্কোপ ঠিক নয়; তালিকার বাইরের বা ওয়াইল্ডকার্ড স্কোপ দেওয়া যায় না।", en: "Invalid scope; unknown or wildcard scopes are never granted." },
  INVALID_IP: { bn: "IP ঠিকানা বা CIDR ঠিক নয়।", en: "The IP address or CIDR range is invalid." },
  RATE_LIMITED: { bn: "হার-সীমা পেরিয়ে গেছে; কিছুক্ষণ পরে আবার চেষ্টা করুন।", en: "Rate limit exceeded; please retry later." },
  KEY_LIMIT: { bn: "সক্রিয় চাবির সীমা পূর্ণ; আগে একটি বাতিল করুন।", en: "Active key limit reached; revoke one first." },
  INVALID_STATE: { bn: "বর্তমান অবস্থায় এই কাজ করা যাবে না।", en: "This cannot be done in the current state." },
  LIVE_NOT_APPROVED: { bn: "লাইভ চাবির অনুমোদন মেলেনি; চাবি তৈরি হয়নি।", en: "Live key activation was not approved; no key was created." },
  PORT_UNBOUND: { bn: "লাইভ চাবি চালুর সেবা এখনো যুক্ত নয়, তাই লাইভ চাবি তৈরি হয়নি। টেস্ট চাবি চলবে।", en: "Live key activation is not connected yet, so no live key was created. Test keys still work." },
  MODULE_DISABLED: { bn: "API চাবির নতুন লেখা বন্ধ আছে; চাবি বাতিল তবু চলবে।", en: "New API key writes are disabled; key revocation still works." },
});
export const errorMessages = (code) =>
  ERROR_TEXT[code] ?? { bn: "API চাবির অনুরোধ সম্পন্ন করা যায়নি।", en: "API key request could not be completed." };
