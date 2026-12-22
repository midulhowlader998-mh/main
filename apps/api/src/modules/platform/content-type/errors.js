// ধাপ ৮৫১–৮৫৫ কনটেন্ট টাইপ: প্রতিটি ত্রুটির বাংলা ও ইংরেজি বার্তা।
export class ContentTypeError extends Error {
  constructor(code, status = 400, details = undefined) {
    super(code); this.name = "ContentTypeError";
    this.code = code; this.status = status;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, status = 400, details) => {
  throw new ContentTypeError(code, status, details);
};
export const ERROR_TEXT = Object.freeze({
  VALIDATION: { bn: "তথ্য ঠিকভাবে দিন।", en: "Please correct the submitted details." },
  FORBIDDEN_FIELD: { bn: "এই তথ্য পাঠানো যাবে না।", en: "This field must not be submitted." },
  FORBIDDEN: { bn: "এই কাজের অনুমতি নেই; ভূমিকা ভাড়াটে-সদস্যপদ থেকেই আসে, কর্মী ভূমিকায় এই মডিউল খোলে না।", en: "You are not allowed to do this; roles come from tenant membership and staff roles do not open this module." },
  NOT_FOUND: { bn: "কনটেন্ট টাইপ বা বিষয়বস্তুটি পাওয়া যায়নি।", en: "The content type or entry was not found." },
  TYPE_EXISTS: { bn: "একই চাবি বা নামের ধরন আগেই আছে ভিন্ন সংজ্ঞা নিয়ে।", en: "A type with this key or name already exists with a different definition." },
  ENTRY_EXISTS: { bn: "একই চাবির বিষয়বস্তু আগেই আছে ভিন্ন বিবরণ নিয়ে।", en: "An entry with this key already exists with different details." },
  INVALID_STATE: { bn: "বর্তমান অবস্থায় এই কাজ করা যাবে না।", en: "This cannot be done in the current state." },
  PURPOSE_NOT_IN_SCOPE: { bn: "সামাজিক ফিডের পোস্ট এখনকার পরিধিতে নেই; শারীরিক ও ডিজিটাল — দুই ধরনের বিষয়বস্তু/পণ্যের ধরনই বানানো যাবে।", en: "Social-feed posts are not in the current scope; both physical and digital content/product types can be defined." },
  CHILD_SAFETY: { bn: "শিশু/কিশোর সুরক্ষা শ্রেণির শর্ত পূরণ হয়নি: পর্যালোচনা, সুরক্ষা-নোট ও নিষিদ্ধ ক্ষেত্রের নিয়ম মানতে হবে।", en: "Child/teen safety class conditions are not met: review, a safeguarding note and forbidden-field rules apply." },
  REQUIRED_FIELD_MISSING: { bn: "বাধ্যতামূলক ক্ষেত্র ফাঁকা রেখে পর্যালোচনা বা প্রকাশ করা যাবে না।", en: "Required fields must be completed before review or publishing." },
  SCHEMA_BREAKING: { bn: "প্রকাশিত কাঠামো ভাঙা যাবে না: ক্ষেত্র মোছা, ধরন বদল বা বাধ্যতামূলক শিথিল করা যায় না; নতুন ক্ষেত্র যোগ করে নতুন সংস্করণ করুন।", en: "The schema must not break existing content: fields cannot be removed, retyped or made optional; add fields in a new version." },
  LOOSENING_FORBIDDEN: { bn: "প্রবেশাধিকার বা পর্যালোচনার শর্ত শিথিল করা যাবে না; শুধু কড়া করা যায়।", en: "Access or review conditions cannot be loosened; they can only be tightened." },
  SELF_PUBLISH: { bn: "নিজের লেখা নিজে প্রকাশ করা যাবে না; প্রকাশের অনুমতি লেখকের অনুমতি থেকে আলাদা।", en: "You cannot publish your own writing; publishing permission is separate from author permission." },
  TYPE_IN_USE: { bn: "ব্যবহৃত ধরন মোছা যাবে না; বিষয়বস্তু অনাথ হবে না — ধরন বন্ধ বা প্রত্যাহার করুন।", en: "A type in use cannot be deleted and its content must not be orphaned; retire or withdraw the type instead." },
  PLAIN_TEXT_ONLY: { bn: "শুধু সাধারণ লেখা চলবে; স্ক্রিপ্ট, HTML বা বাইরের লিংক চলবে না।", en: "Plain text only; scripts, HTML or external links are not allowed." },
  SECRET_IN_CONTENT: { bn: "বিষয়বস্তুতে গোপন তথ্য রাখা যাবে না; সরিয়ে আবার জমা দিন।", en: "Content must not contain secrets; remove them and resubmit." },
  REASON_REQUIRED: { bn: "কারণ লিখতে হবে।", en: "A reason is required." },
  REVISION_CONFLICT: { bn: "একই সঙ্গে অন্য কেউ বদলেছেন; সর্বশেষ রূপ দেখে আবার চেষ্টা করুন।", en: "Someone else changed this at the same time; reload and retry." },
  LIMIT_REACHED: { bn: "সীমা পূর্ণ হয়েছে।", en: "The limit has been reached." },
  MODULE_DISABLED: { bn: "নতুন ধরন, বিষয়বস্তু ও প্রকাশ বন্ধ আছে; প্রত্যাহার, বন্ধ করা ও কড়া করা তবু চলবে।", en: "New types, entries and publishing are disabled; withdrawing, retiring and tightening still work." },
});
export const errorMessages = (code) =>
  ERROR_TEXT[code] ?? { bn: "কনটেন্ট টাইপের কাজটি করা যায়নি।", en: "The content type action could not be completed." };
