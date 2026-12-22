// ধাপ ৯৬১–৯৬৫ SaaS পণ্য পৃষ্ঠা: প্রতিটি ত্রুটির বাংলা ও ইংরেজি বার্তা।
export class SaasProductPageError extends Error {
  constructor(code, status = 400, details = undefined) {
    super(code); this.name = "SaasProductPageError";
    this.code = code; this.status = status;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, status = 400, details) => {
  throw new SaasProductPageError(code, status, details);
};
export const ERROR_TEXT = Object.freeze({
  VALIDATION: { bn: "তথ্য ঠিকভাবে দিন।", en: "Please correct the submitted details." },
  FORBIDDEN_FIELD: { bn: "এই তথ্য পাঠানো যাবে না; মূল্য, ছাড়, গ্রাহক-সংখ্যা, সাজানো প্রশংসা, লোগো, পাসওয়ার্ড বা কার্ডের তথ্য এই পৃষ্ঠায় বসানো যায় না — মূল্য শুধু বিলিং থেকে যাচাই হয়ে আসে।", en: "This field must not be submitted; prices, discounts, customer counts, invented testimonials, logos, passwords and card details cannot be set here — prices come only verified from billing." },
  FORBIDDEN: { bn: "এই কাজের অনুমতি নেই; ভূমিকা ভাড়াটে-সদস্যপদ থেকেই আসে, কর্মী ভূমিকায় এই মডিউল খোলে না।", en: "You are not allowed to do this; roles come from tenant membership and staff roles do not open this module." },
  NOT_FOUND: { bn: "SaaS পণ্য পৃষ্ঠাটি পাওয়া যায়নি।", en: "The SaaS product page was not found." },
  SLUG_EXISTS: { bn: "একই ঠিকানা-নামের পৃষ্ঠা আগেই আছে ভিন্ন বিবরণ নিয়ে।", en: "A SaaS product page with this slug already exists with different details." },
  SLUG_RESERVED: { bn: "এই ঠিকানা-নাম সংরক্ষিত, ব্যবহার করা যাবে না।", en: "This slug is reserved and cannot be used." },
  CLAIM_SOURCE_REQUIRED: { bn: "প্রতিটি দাবির উৎস লিখতে হবে; উৎস ছাড়া বৈশিষ্ট্য বা প্রশ্নোত্তরের দাবি খসড়াতেও বসবে না।", en: "Every claim needs a stated source; feature and FAQ claims without a source cannot even be drafted." },
  PRICE_PENDING: { bn: "মূল্য বিলিং থেকে যাচাই হয়নি; যাচাই ছাড়া মূল্য দেখানো বা পরিকল্পনা বেছে নেওয়া যাবে না।", en: "The price is not verified from billing; without verification no price is shown and no plan can be chosen." },
  PRICE_MISMATCH: { bn: "পৃষ্ঠার সীমা বিলিংয়ের সীমার সঙ্গে মেলে না; মিল না হওয়া পর্যন্ত মূল্য দেখানো হবে না।", en: "The page limits do not match billing limits; no price is shown until they match." },
  LIMITS_VAGUE: { bn: "প্রতিটি পরিকল্পনার সীমা সংখ্যা দিয়ে স্পষ্ট লিখতে হবে; অস্পষ্ট বা সীমাহীন দাবি চলবে না।", en: "Each plan's limits must be stated explicitly with numbers; vague or unlimited claims are not allowed." },
  FAKE_DISCOUNT: { bn: "ছাড়ের দাবি এই পৃষ্ঠায় বসানো যায় না; বিলিংয়ে যা আছে শুধু সেই মূল্যই দেখানো হয়।", en: "Discount claims cannot be set on this page; only the price held in billing is ever shown." },
  FALSE_URGENCY: { bn: "চাপ-সৃষ্টিকারী মিথ্যা জরুরিত্ব (কাউন্টডাউন/শুধু আজই জাতীয় কথা) ব্যবহার করা যাবে না।", en: "Pressure-creating false urgency (countdowns, only-today wording) must not be used." },
  TERMS_REQUIRED: { bn: "শর্ত, অতিরিক্ত ফি ও বাতিলের পথ দুই ভাষাতেই স্পষ্ট লিখতে হবে; লুকানো শর্ত চলবে না।", en: "Terms, additional fees and the cancellation path must be stated clearly in both languages; hidden terms are not allowed." },
  INVALID_STATE: { bn: "বর্তমান অবস্থায় এই কাজ করা যাবে না।", en: "This cannot be done in the current state." },
  PLAIN_TEXT_ONLY: { bn: "শুধু সাধারণ লেখা চলবে; স্ক্রিপ্ট, HTML বা বাইরের লিংক চলবে না।", en: "Plain text only; scripts, HTML or external links are not allowed." },
  SECRET_IN_CONTENT: { bn: "পৃষ্ঠায় গোপন তথ্য রাখা যাবে না; সরিয়ে আবার জমা দিন।", en: "Pages must not contain secrets; remove them and resubmit." },
  SENSITIVE_FIELD: { bn: "পাসওয়ার্ড বা কার্ডের তথ্য এখানে দেবেন না; তা সংগ্রহ করা হয় না এবং জমাটি নেওয়া হয়নি।", en: "Do not enter passwords or card details here; they are never collected and this submission was not accepted." },
  SELF_PUBLISH: { bn: "নিজের বানানো পৃষ্ঠা নিজে প্রকাশ করা যাবে না; প্রকাশের অনুমতি তৈরির অনুমতি থেকে আলাদা।", en: "You cannot publish your own SaaS product page; publishing permission is separate from authoring permission." },
  REASON_REQUIRED: { bn: "কারণ লিখতে হবে।", en: "A reason is required." },
  REVISION_CONFLICT: { bn: "একই সঙ্গে অন্য কেউ বদলেছেন; সর্বশেষ রূপ দেখে আবার চেষ্টা করুন।", en: "Someone else changed this at the same time; reload and retry." },
  LIMIT_REACHED: { bn: "সীমা পূর্ণ হয়েছে।", en: "The limit has been reached." },
  MODULE_DISABLED: { bn: "নতুন পৃষ্ঠা, বদল, পরিকল্পনা সাজানো ও প্রকাশ বন্ধ আছে; প্রত্যাহার ও পরিবর্তন-চাওয়া তবু চলবে।", en: "New pages, edits, plan changes and publishing are disabled; withdrawing and requesting changes still work." },
});
export const errorMessages = (code) =>
  ERROR_TEXT[code] ?? { bn: "SaaS পণ্য পৃষ্ঠার কাজটি করা যায়নি।", en: "The SaaS product page action could not be completed." };
