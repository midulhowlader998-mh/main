// ধাপ ৮৯১–৮৯৫ ম্যাগাজিন: প্রতিটি ত্রুটির বাংলা ও ইংরেজি বার্তা।
export class MagazineError extends Error {
  constructor(code, status = 400, details = undefined) {
    super(code); this.name = "MagazineError";
    this.code = code; this.status = status;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, status = 400, details) => {
  throw new MagazineError(code, status, details);
};
export const ERROR_TEXT = Object.freeze({
  VALIDATION: { bn: "তথ্য ঠিকভাবে দিন।", en: "Please correct the submitted details." },
  FORBIDDEN_FIELD: { bn: "এই তথ্য পাঠানো যাবে না।", en: "This field must not be submitted." },
  FORBIDDEN: { bn: "এই কাজের অনুমতি নেই; ভূমিকা ভাড়াটে-সদস্যপদ থেকেই আসে, কর্মী ভূমিকায় এই মডিউল খোলে না।", en: "You are not allowed to do this; roles come from tenant membership and staff roles do not open this module." },
  NOT_FOUND: { bn: "সংখ্যা, বিভাগ বা লেখাটি পাওয়া যায়নি।", en: "The issue, section or article was not found." },
  ISSUE_EXISTS: { bn: "একই চাবি বা সংখ্যা-নম্বরের সংখ্যা আগেই আছে ভিন্ন বিবরণ নিয়ে।", en: "An issue with this key or issue number already exists with different details." },
  SECTION_EXISTS: { bn: "একই চাবি বা নামের বিভাগ এই সংখ্যায় আগেই আছে ভিন্ন বিবরণ নিয়ে।", en: "A section with this key or name already exists in this issue with different details." },
  ARTICLE_EXISTS: { bn: "একই চাবির লেখা আগেই আছে ভিন্ন বিবরণ নিয়ে; একই লেখা দুই বিভাগে বা দুই সংখ্যায় নয়।", en: "An article with this key already exists with different details; one article cannot sit in two sections or issues." },
  CONTRIBUTOR_EXISTS: { bn: "একই চাবির অবদানকারী আগেই আছে ভিন্ন বিবরণ নিয়ে।", en: "A contributor with this key already exists with different details." },
  DUPLICATE_ARTICLE: { bn: "একই শিরোনাম ও মূল লেখা আগেই আছে; একই লেখা দুইবার ছাপা যাবে না।", en: "The same title and body already exist; the same article cannot be printed twice." },
  INVALID_STATE: { bn: "বর্তমান অবস্থায় এই কাজ করা যাবে না।", en: "This cannot be done in the current state." },
  EMPTY_ISSUE: { bn: "খালি সংখ্যা পর্যালোচনা বা প্রকাশ হবে না; অন্তত একটি লেখা লাগবে।", en: "An empty issue cannot be reviewed or published; at least one article is required." },
  EMPTY_SECTION: { bn: "খালি বিভাগ নিয়ে সংখ্যা পর্যালোচনায় যাবে না; প্রতিটি বিভাগে লেখা লাগবে বা বিভাগ সরাতে হবে।", en: "An issue with an empty section cannot go to review; every section needs an article." },
  COVER_REQUIRED: { bn: "প্রচ্ছদ ও বাংলা-ইংরেজি প্রচ্ছদ-বর্ণনা ছাড়া সংখ্যা পর্যালোচনায় যাবে না।", en: "An issue needs a cover with Bangla and English cover descriptions before review." },
  INCOMPLETE_ARTICLE: { bn: "প্রতিটি লেখার শিরোনাম, সারাংশ ও মূল লেখা বাংলা ও ইংরেজি দুই ভাষাতেই পূর্ণ না হলে পর্যালোচনা হবে না।", en: "Every article needs a complete title, summary and body in both Bangla and English before review." },
  COPIED_CONTENT: { bn: "অন্যের লেখা বা অন্য পত্রিকার সংখ্যা হুবহু তোলা যাবে না; মৌলিক লেখা জমা দিন।", en: "Copying someone else's writing or another magazine's issue is not allowed; submit original work." },
  RIGHTS_NOTE_REQUIRED: { bn: "জনসাধারণের সম্পদ (public domain) লেখায় অধিকারের নোট বাংলা ও ইংরেজিতে লাগবে।", en: "A public-domain article needs a rights note in Bangla and English." },
  CONSENT_REQUIRED: { bn: "অবদানকারীর সম্মতি নিশ্চিত না হলে কৃতিত্ব যোগ হবে না।", en: "A contributor credit needs confirmed consent." },
  SELF_APPROVAL: { bn: "নিজের তৈরি সংখ্যা, নিজের লেখা থাকা সংখ্যা বা নিজের শেষ সম্পাদনা নিজে অনুমোদন বা প্রকাশ করা যাবে না।", en: "You cannot approve or publish an issue you created, wrote in, or last edited." },
  CHILD_SAFETY: { bn: "শিশু সুরক্ষার শর্ত পূরণ হয়নি: সুরক্ষা-নোট লাগবে, শিশুকে চেনা যায় এমন তথ্য বা ছবি চলবে না।", en: "Child-safety conditions are not met: a safeguarding note is required and no identifying detail or photo of a minor is allowed." },
  PLAIN_TEXT_ONLY: { bn: "শুধু সাধারণ লেখা চলবে; স্ক্রিপ্ট, HTML বা বাইরের লিংক চলবে না।", en: "Plain text only; scripts, HTML or external links are not allowed." },
  SECRET_IN_CONTENT: { bn: "লেখায় গোপন তথ্য রাখা যাবে না; সরিয়ে আবার জমা দিন।", en: "Articles must not contain secrets; remove them and resubmit." },
  CONTACT_NOT_ALLOWED: { bn: "অবদানকারীর ব্যক্তিগত যোগাযোগ সংগ্রহ করা হয় না; নাম ও কৃতিত্ব-ভূমিকাই যথেষ্ট।", en: "Contributor private contact details are not collected; name and credit role are enough." },
  SILENT_EDIT_FORBIDDEN: { bn: "প্রকাশিত সংখ্যা চুপচাপ বদলানো বা মোছা যাবে না; দৃশ্যমান সংশোধনী যোগ করুন বা প্রত্যাহার করুন।", en: "A published issue cannot be edited silently or deleted; add a visible correction or withdraw it." },
  REASON_REQUIRED: { bn: "কারণ লিখতে হবে।", en: "A reason is required." },
  REVISION_CONFLICT: { bn: "একই সঙ্গে অন্য কেউ বদলেছেন; সর্বশেষ রূপ দেখে আবার চেষ্টা করুন।", en: "Someone else changed this at the same time; reload and retry." },
  LIMIT_REACHED: { bn: "সীমা পূর্ণ হয়েছে।", en: "The limit has been reached." },
  MODULE_DISABLED: { bn: "নতুন সংখ্যা, বিভাগ, লেখা, সাজানো, অনুমোদন ও প্রকাশ বন্ধ আছে; সংশোধনী, প্রত্যাহার ও পরিবর্তন-চাওয়া তবু চলবে।", en: "New issues, sections, articles, arranging, approval and publishing are disabled; corrections, withdrawal and requesting changes still work." },
});
export const errorMessages = (code) =>
  ERROR_TEXT[code] ?? { bn: "ম্যাগাজিনের কাজটি করা যায়নি।", en: "The magazine action could not be completed." };
