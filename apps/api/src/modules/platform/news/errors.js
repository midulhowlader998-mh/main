// ধাপ ৮৮৬–৮৯০ সংবাদ: প্রতিটি ত্রুটির বাংলা ও ইংরেজি বার্তা।
export class NewsError extends Error {
  constructor(code, status = 400, details = undefined) {
    super(code); this.name = "NewsError";
    this.code = code; this.status = status;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, status = 400, details) => {
  throw new NewsError(code, status, details);
};
export const ERROR_TEXT = Object.freeze({
  VALIDATION: { bn: "তথ্য ঠিকভাবে দিন।", en: "Please correct the submitted details." },
  FORBIDDEN_FIELD: { bn: "এই তথ্য পাঠানো যাবে না।", en: "This field must not be submitted." },
  FORBIDDEN: { bn: "এই কাজের অনুমতি নেই; ভূমিকা ভাড়াটে-সদস্যপদ থেকেই আসে, কর্মী ভূমিকায় এই মডিউল খোলে না।", en: "You are not allowed to do this; roles come from tenant membership and staff roles do not open this module." },
  NOT_FOUND: { bn: "বিভাগ বা খবরটি পাওয়া যায়নি।", en: "The section or article was not found." },
  SECTION_EXISTS: { bn: "একই চাবি বা নামের বিভাগ আগেই আছে ভিন্ন বিবরণ নিয়ে।", en: "A section with this key or name already exists with different details." },
  ARTICLE_EXISTS: { bn: "একই চাবির খবর আগেই আছে ভিন্ন বিবরণ নিয়ে।", en: "An article with this key already exists with different details." },
  DUPLICATE_ARTICLE: { bn: "একই শিরোনাম ও মূল খবর আগেই আছে; একই খবর দুইবার প্রকাশ করা যাবে না।", en: "The same headline and body already exist; the same story cannot be published twice." },
  INVALID_STATE: { bn: "বর্তমান অবস্থায় এই কাজ করা যাবে না।", en: "This cannot be done in the current state." },
  INCOMPLETE_ARTICLE: { bn: "শিরোনাম ও মূল খবর বাংলা ও ইংরেজি দুই ভাষাতেই পূর্ণ না হলে পর্যালোচনা বা অনুমোদন হবে না।", en: "Headline and body must be complete in both Bangla and English before review or approval." },
  SOURCE_REQUIRED: { bn: "সূত্রের উল্লেখ ছাড়া খবর পর্যালোচনায় যাবে না; সূত্রহীন দাবি প্রকাশ হবে না।", en: "An article without a cited source cannot go to review; unsourced claims are not published." },
  SOURCE_UNVERIFIED: { bn: "সব সূত্র সম্পাদকীয় যাচাইয়ে উত্তীর্ণ না হলে অনুমোদন হবে না।", en: "Approval requires every cited source to pass editorial verification." },
  SOURCE_DISPUTED: { bn: "বিতর্কিত সূত্র থাকলে অনুমোদন হবে না; সূত্র ঠিক করে আবার যাচাই করুন।", en: "A disputed source blocks approval; fix the source and verify again." },
  SENSITIVE_TWO_SOURCES: { bn: "সংবেদনশীল খবরে অন্তত দুটি ভিন্ন ধরনের যাচাই করা সূত্র লাগবে।", en: "A sensitive story needs at least two verified sources of different kinds." },
  COPIED_CONTENT: { bn: "অন্য মাধ্যমের খবর হুবহু তুলে আনা যাবে না; নিজের প্রতিবেদন লিখুন।", en: "Copying another outlet's story verbatim is not allowed; write your own reporting." },
  OTHER_MEDIA_SOLE_SOURCE: { bn: "অন্য মাধ্যম বা প্রেস-বিজ্ঞপ্তি একমাত্র সূত্র হতে পারে না; নিজের যাচাই করা সূত্র লাগবে।", en: "Another outlet or a press release cannot be the only source; your own verified source is required." },
  SELF_APPROVAL: { bn: "নিজের লেখা বা নিজের সম্পাদনা নিজে যাচাই, অনুমোদন বা প্রকাশ করা যাবে না।", en: "You cannot verify, approve or publish your own writing or your own edit." },
  CHILD_SAFETY: { bn: "শিশু সুরক্ষার শর্ত পূরণ হয়নি: সুরক্ষা-নোট লাগবে, শিশুকে চেনা যায় এমন তথ্য বা ছবি চলবে না।", en: "Child-safety conditions are not met: a safeguarding note is required and no identifying detail or photo of a minor is allowed." },
  PLAIN_TEXT_ONLY: { bn: "শুধু সাধারণ লেখা চলবে; স্ক্রিপ্ট, HTML বা বাইরের লিংক চলবে না।", en: "Plain text only; scripts, HTML or external links are not allowed." },
  SECRET_IN_CONTENT: { bn: "খবরে গোপন তথ্য রাখা যাবে না; সরিয়ে আবার জমা দিন।", en: "Articles must not contain secrets; remove them and resubmit." },
  SILENT_EDIT_FORBIDDEN: { bn: "প্রকাশিত খবর চুপচাপ বদলানো যাবে না; দৃশ্যমান সংশোধনী যোগ করুন বা প্রত্যাহার করুন।", en: "A published article cannot be edited silently; add a visible correction or withdraw it." },
  REASON_REQUIRED: { bn: "কারণ লিখতে হবে।", en: "A reason is required." },
  REVISION_CONFLICT: { bn: "একই সঙ্গে অন্য কেউ বদলেছেন; সর্বশেষ রূপ দেখে আবার চেষ্টা করুন।", en: "Someone else changed this at the same time; reload and retry." },
  LIMIT_REACHED: { bn: "সীমা পূর্ণ হয়েছে।", en: "The limit has been reached." },
  MODULE_DISABLED: { bn: "নতুন বিভাগ, খবর, যাচাই, অনুমোদন ও প্রকাশ বন্ধ আছে; সংশোধনী, প্রত্যাহার ও বিভাগ বন্ধ করা তবু চলবে।", en: "New sections, articles, verification, approval and publishing are disabled; corrections, withdrawal and closing sections still work." },
});
export const errorMessages = (code) =>
  ERROR_TEXT[code] ?? { bn: "সংবাদের কাজটি করা যায়নি।", en: "The news action could not be completed." };
