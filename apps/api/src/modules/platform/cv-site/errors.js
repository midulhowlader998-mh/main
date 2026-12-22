// ধাপ ৯১১–৯১৫ সিভি সাইট: প্রতিটি ত্রুটির বাংলা ও ইংরেজি বার্তা।
export class CvSiteError extends Error {
  constructor(code, status = 400, details = undefined) {
    super(code); this.name = "CvSiteError";
    this.code = code; this.status = status;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, status = 400, details) => {
  throw new CvSiteError(code, status, details);
};
export const ERROR_TEXT = Object.freeze({
  VALIDATION: { bn: "তথ্য ঠিকভাবে দিন।", en: "Please correct the submitted details." },
  FORBIDDEN_FIELD: { bn: "এই তথ্য পাঠানো যাবে না; যাচাই, প্রকাশ বা মালিকানার দাবি নিজে বসানো যায় না।", en: "This field must not be submitted; verification, publication or ownership claims cannot be self-assigned." },
  FORBIDDEN: { bn: "এই কাজের অনুমতি নেই; ভূমিকা সদস্যপদ থেকেই আসে, কর্মী ভূমিকায় এই মডিউল খোলে না।", en: "You are not allowed to do this; roles come from membership and staff roles do not open this module." },
  NOT_FOUND: { bn: "সিভিটি পাওয়া যায়নি।", en: "The CV was not found." },
  SLUG_EXISTS: { bn: "একই ঠিকানা-নামের সিভি আগেই আছে ভিন্ন বিবরণ নিয়ে।", en: "A CV with this slug already exists with different details." },
  SLUG_RESERVED: { bn: "এই ঠিকানা-নাম সংরক্ষিত, ব্যবহার করা যাবে না।", en: "This slug is reserved and cannot be used." },
  SLUG_LOCKED: { bn: "প্রকাশের চেষ্টার পর ঠিকানা-নাম বদলানো যাবে না; প্রত্যাহার করে নতুন সিভি করুন।", en: "The slug cannot change after a publish attempt; withdraw and start a new CV." },
  CHILD_CV_FORBIDDEN: { bn: "শিশুর সিভি এখানে নয়; শুধু প্রাপ্তবয়স্ক নিজের সিভি বানাতে পারেন, আর বয়সের ঘোষণা যাচাই বলে দেখানো হয় না।", en: "Child CVs are not allowed here; only an adult may build their own CV, and the age declaration is never shown as verified." },
  EMPTY_CV: { bn: "খালি সিভি প্রকাশ করা যাবে না; অন্তত একটি শিক্ষা, অভিজ্ঞতা, প্রকল্প, ভাষা বা সনদ-দাবির আইটেম যোগ করুন।", en: "An empty CV cannot be published; add at least one education, experience, project, language or certificate-claim entry." },
  VISIBILITY_PRIVATE: { bn: "সিভি ব্যক্তিগত রাখা আছে; প্রকাশ করতে আগে দৃশ্যমানতা প্রকাশ্য করুন।", en: "The CV is set to private; set visibility to public before publishing." },
  DATE_ORDER: { bn: "শেষের চিহ্ন শুরুর আগে হতে পারে না।", en: "The end label cannot be before the start label." },
  DUPLICATE_SKILL: { bn: "একই দক্ষতা আগেই আছে; একই দক্ষতা বারবার যোগ করা যাবে না।", en: "This skill already exists; the same skill cannot be added repeatedly." },
  ENTRY_EXISTS: { bn: "একই চাবির আইটেম আগেই আছে ভিন্ন বিবরণ নিয়ে।", en: "An entry with this key already exists with different details." },
  SKILL_EXISTS: { bn: "একই চাবির দক্ষতা আগেই আছে ভিন্ন বিবরণ নিয়ে।", en: "A skill with this key already exists with different details." },
  INVALID_EVIDENCE_URL: { bn: "প্রমাণের লিংক শুধু নিরাপদ https ঠিকানা হতে পারে; লিংক থাকলেই দক্ষতা বা সনদ যাচাইকৃত হয় না।", en: "An evidence link must be a safe https address; a link never makes a skill or certificate verified." },
  CONTACT_IN_TEXT: { bn: "শিরোনাম, সারসংক্ষেপ বা বিবরণে ফোন বা ইমেইল রাখা যাবে না; যোগাযোগের তথ্য আলাদা ক্ষেত্রে রাখুন, যাতে প্রকাশ মালিকের নিয়ন্ত্রণে থাকে।", en: "Phone numbers and email addresses must not sit in headlines, summaries or descriptions; keep contact details in their own fields so the owner controls exposure." },
  PLAIN_TEXT_ONLY: { bn: "শুধু সাধারণ লেখা চলবে; স্ক্রিপ্ট বা HTML চলবে না।", en: "Plain text only; scripts or HTML are not allowed." },
  SECRET_IN_CONTENT: { bn: "সিভিতে গোপন তথ্য রাখা যাবে না; সরিয়ে আবার জমা দিন।", en: "A CV must not contain secrets; remove them and resubmit." },
  INVALID_STATE: { bn: "বর্তমান অবস্থায় এই কাজ করা যাবে না।", en: "This cannot be done in the current state." },
  MODERATOR_WITHDRAWN: { bn: "মডারেটর এই সিভি প্রত্যাহার করেছেন; মডারেটর ফেরত না দিলে আবার প্রকাশ করা যাবে না।", en: "A moderator withdrew this CV; it cannot be republished until a moderator reinstates it." },
  EXPORT_NOT_PUBLISHED: { bn: "প্রকাশিত সিভি ছাড়া PDF রপ্তানি হবে না; প্রকাশ বন্ধ থাকলে পৃষ্ঠা ও PDF দুটোই বন্ধ।", en: "PDF export requires a published CV; when publishing is off, both the page and the PDF are off." },
  REASON_REQUIRED: { bn: "কারণ লিখতে হবে।", en: "A reason is required." },
  REVISION_CONFLICT: { bn: "একই সঙ্গে অন্য কোথাও বদল হয়েছে; সর্বশেষ রূপ দেখে আবার চেষ্টা করুন।", en: "The CV changed elsewhere at the same time; reload and retry." },
  LIMIT_REACHED: { bn: "সীমা পূর্ণ হয়েছে।", en: "The limit has been reached." },
  MODULE_DISABLED: { bn: "নতুন সিভি, সম্পাদনা, প্রকাশ ও রপ্তানি বন্ধ আছে; প্রত্যাহার, যোগাযোগ লুকানো ও যোগাযোগ মুছে ফেলা তবু চলবে।", en: "New CVs, editing, publishing and export are disabled; withdrawal, hiding contact details and clearing contact details still work." },
});
export const errorMessages = (code) =>
  ERROR_TEXT[code] ?? { bn: "সিভির কাজটি করা যায়নি।", en: "The CV action could not be completed." };
