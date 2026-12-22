// ধাপ ৯২১–৯২৫ সাধারণ ডিরেক্টরি: প্রতিটি ত্রুটির বাংলা ও ইংরেজি বার্তা।
export class DirectoryError extends Error {
  constructor(code, status = 400, details = undefined) {
    super(code); this.name = "DirectoryError";
    this.code = code; this.status = status;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, status = 400, details) => {
  throw new DirectoryError(code, status, details);
};
export const ERROR_TEXT = Object.freeze({
  VALIDATION: { bn: "তথ্য ঠিকভাবে দিন।", en: "Please correct the submitted details." },
  FORBIDDEN_FIELD: { bn: "এই তথ্য পাঠানো যাবে না।", en: "This field must not be submitted." },
  FORBIDDEN: { bn: "এই কাজের অনুমতি নেই; কর্মী-অনুমতি বাঁধা না থাকলে কর্মী ক্ষমতা চলে না।", en: "You are not allowed to do this; without a bound staff grant staff powers do not apply." },
  NOT_FOUND: { bn: "শ্রেণি বা তালিকার আইটেমটি পাওয়া যায়নি।", en: "The category or listing was not found." },
  CATEGORY_EXISTS: { bn: "এই স্লাগের শ্রেণি আগেই আছে ভিন্ন বিবরণ নিয়ে।", en: "A category with this slug already exists with different details." },
  DUPLICATE_CATEGORY: { bn: "একই পিতার নিচে একই নামের শ্রেণি আগেই আছে।", en: "A category with the same name already exists under the same parent." },
  CATEGORY_IN_USE: { bn: "এই শ্রেণিতে সক্রিয় উপশ্রেণি বা আইটেম আছে; আগে সেগুলো প্রত্যাহার করুন।", en: "This category has active subcategories or listings; withdraw them first." },
  CYCLE: { bn: "শ্রেণির গাছে বৃত্ত তৈরি করা যাবে না।", en: "A cycle cannot be created in the category tree." },
  DEPTH_LIMIT: { bn: "শ্রেণির গাছের গভীরতার সীমা পেরিয়ে যাচ্ছে।", en: "This would exceed the maximum category depth." },
  LISTING_EXISTS: { bn: "এই স্লাগের আইটেম আগেই আছে ভিন্ন বিবরণ নিয়ে।", en: "A listing with this slug already exists with different details." },
  DUPLICATE_LISTING: { bn: "একই ওয়েবসাইট বা একই শ্রেণিতে একই নামের আইটেম আগেই আছে; দ্বৈত আইটেম নয়, দাবি বা সংশোধনের পথ নিন।", en: "A listing with the same website or the same title in this category already exists; use the claim or correction path instead of a duplicate." },
  CONSENT_REQUIRED: { bn: "প্রকাশের সম্মতি ছাড়া তালিকায় ওঠা যাবে না, আর যোগাযোগের তথ্য শুধু আলাদা সম্মতি থাকলেই দেওয়া যাবে।", en: "A listing cannot be published without publication consent, and contact details require separate consent." },
  PERSONAL_DATA: { bn: "ব্যক্তিগত যোগাযোগের তথ্য বিবরণে নয়; সম্মতিসহ যোগাযোগের ঘরে দিন।", en: "Personal contact details do not belong in the description; use the consented contact fields." },
  INVALID_URL: { bn: "ওয়েবসাইটের ঠিকানা নিরাপদ https ঠিকানা হতে হবে।", en: "The website address must be a safe https address." },
  PLAIN_TEXT_ONLY: { bn: "শুধু সাধারণ লেখা চলবে; স্ক্রিপ্ট, HTML বা লিংক চলবে না।", en: "Plain text only; scripts, HTML or links are not allowed." },
  INVALID_STATE: { bn: "বর্তমান অবস্থায় এই কাজ করা যাবে না।", en: "This cannot be done in the current state." },
  REASON_REQUIRED: { bn: "কারণ লিখতে হবে।", en: "A reason is required." },
  EVIDENCE_REQUIRED: { bn: "দাবির প্রমাণের সূত্র দিতে হবে; প্রমাণ ছাড়া মালিকানা বদলায় না।", en: "Claim evidence is required; ownership never changes without it." },
  OWN_LISTING: { bn: "নিজের আইটেম নিজে দাবি করা যায় না।", en: "You cannot claim your own listing." },
  REVISION_CONFLICT: { bn: "একই সঙ্গে অন্য কেউ বদলেছেন; সর্বশেষ রূপ দেখে আবার চেষ্টা করুন।", en: "Someone else changed this at the same time; reload and retry." },
  LIMIT_REACHED: { bn: "সীমা পূর্ণ হয়েছে।", en: "The limit has been reached." },
  MODULE_DISABLED: { bn: "নতুন শ্রেণি, আইটেম, দাবি ও সংশোধন বন্ধ আছে; প্রত্যাহার তবু চলবে।", en: "New categories, listings, claims and corrections are disabled; withdrawing still works." },
});
export const errorMessages = (code) =>
  ERROR_TEXT[code] ?? { bn: "ডিরেক্টরির কাজটি করা যায়নি।", en: "The directory action could not be completed." };
