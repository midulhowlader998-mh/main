// ধাপ ৯৭৬–৯৮০ সীমা-দরজা: প্রতিটি ত্রুটির বাংলা ও ইংরেজি বার্তা।
export class ScopeGateError extends Error {
  constructor(code, status = 400, details = undefined) {
    super(code); this.name = "ScopeGateError";
    this.code = code; this.status = status;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, status = 400, details) => {
  throw new ScopeGateError(code, status, details);
};
export const ERROR_TEXT = Object.freeze({
  VALIDATION: { bn: "তথ্য ঠিকভাবে দিন।", en: "Please correct the submitted details." },
  FORBIDDEN_FIELD: { bn: "এই তথ্য পাঠানো যাবে না।", en: "This field must not be submitted." },
  FORBIDDEN: { bn: "এই কাজের অনুমতি নেই; কর্মী-অনুমতি বাঁধা না থাকলে কর্মী ভূমিকা কার্যকর নয়।", en: "You are not allowed to do this; a staff role without a bound staff grant is not effective." },
  NOT_FOUND: { bn: "সীমা-যাচাই, লঙ্ঘন বা সিদ্ধান্তটি পাওয়া যায়নি।", en: "The scope check, violation or decision was not found." },
  INVALID_STATE: { bn: "বর্তমান অবস্থায় এই কাজ করা যাবে না।", en: "This cannot be done in the current state." },
  SCOPE_PROHIBITED: { bn: "এই ধরন সীমার বাইরে: ডেটিং, জুয়া/বাজি, নিষিদ্ধ পণ্য/সেবা ও শিশু-ক্ষতিকর বিষয় চলবে না।", en: "This kind is out of scope: dating, gambling/betting, prohibited goods/services and child-harmful content are not allowed." },
  SCOPE_UNKNOWN: { bn: "ধরনটি যাচাই করা যায়নি; যাচাই সংযুক্ত না থাকলে তৈরি আটকানোই থাকবে।", en: "The kind could not be verified; without a connected verifier, creation stays blocked." },
  SCOPE_IMMUTABLE: { bn: "মূল নিষিদ্ধ তালিকা এই মডিউল থেকে শিথিল করা যায় না।", en: "The core prohibited list cannot be loosened from this module." },
  SELF_REVIEW: { bn: "নিজের প্রস্তাব বা নিজের জানানো লঙ্ঘন নিজে নিষ্পত্তি করা যাবে না।", en: "You cannot settle your own proposal or a violation you reported." },
  REASON_REQUIRED: { bn: "কারণ লিখতে হবে।", en: "A reason is required." },
  EVIDENCE_REQUIRED: { bn: "লঙ্ঘনের প্রমাণ-সূত্র দিতে হবে; প্রমাণ ছাড়া নিষ্পত্তি নয়।", en: "An evidence reference is required; no settlement without evidence." },
  PLAIN_TEXT_ONLY: { bn: "শুধু সাধারণ লেখা চলবে; স্ক্রিপ্ট, HTML বা বাইরের লিংক চলবে না।", en: "Plain text only; scripts, HTML or external links are not allowed." },
  SECRET_IN_TEXT: { bn: "লেখায় গোপন তথ্য রাখা যাবে না; সরিয়ে আবার জমা দিন।", en: "Text must not contain secrets; remove them and resubmit." },
  REVISION_CONFLICT: { bn: "একই সঙ্গে অন্য কেউ বদলেছেন; সর্বশেষ রূপ দেখে আবার চেষ্টা করুন।", en: "Someone else changed this at the same time; reload and retry." },
  LIMIT_REACHED: { bn: "সীমা পূর্ণ হয়েছে।", en: "The limit has been reached." },
  MODULE_DISABLED: { bn: "নতুন অনুমোদন, খারিজ ও শিথিল বন্ধ আছে; আটকানো, কড়া করা ও প্রত্যাহার তবু চলবে, যাচাই fail-closed থাকবে।", en: "New approvals, dismissals and loosening are disabled; blocking, tightening and revoking still work, and checks stay fail-closed." },
});
export const errorMessages = (code) =>
  ERROR_TEXT[code] ?? { bn: "সীমা-দরজার কাজটি করা যায়নি।", en: "The scope gate action could not be completed." };
