// ধাপ ৮৬৬–৮৭০ পৃষ্ঠা নির্মাতা: প্রতিটি ত্রুটির বাংলা ও ইংরেজি বার্তা।
export class PageBuilderError extends Error {
  constructor(code, status = 400, details = undefined) {
    super(code); this.name = "PageBuilderError";
    this.code = code; this.status = status;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, status = 400, details) => {
  throw new PageBuilderError(code, status, details);
};
export const ERROR_TEXT = Object.freeze({
  VALIDATION: { bn: "তথ্য ঠিকভাবে দিন।", en: "Please correct the submitted details." },
  FORBIDDEN_FIELD: { bn: "এই তথ্য পাঠানো যাবে না।", en: "This field must not be submitted." },
  FORBIDDEN: { bn: "এই কাজের অনুমতি নেই; ভূমিকা ভাড়াটে-সদস্যপদ থেকেই আসে, কর্মী ভূমিকায় এই মডিউল খোলে না।", en: "You are not allowed to do this; roles come from tenant membership and staff roles do not open this module." },
  NOT_FOUND: { bn: "পৃষ্ঠাটি পাওয়া যায়নি।", en: "The page was not found." },
  SLUG_EXISTS: { bn: "একই ঠিকানা-নামের পৃষ্ঠা আগেই আছে ভিন্ন বিবরণ নিয়ে।", en: "A page with this slug already exists with different details." },
  SLUG_RESERVED: { bn: "এই ঠিকানা-নাম সংরক্ষিত, ব্যবহার করা যাবে না।", en: "This slug is reserved and cannot be used." },
  EMPTY_PAGE: { bn: "খালি পৃষ্ঠা প্রকাশ করা যাবে না; আগে অন্তত একটি খণ্ড যোগ করুন।", en: "An empty page cannot be published; add at least one block first." },
  INVALID_STATE: { bn: "বর্তমান অবস্থায় এই কাজ করা যাবে না।", en: "This cannot be done in the current state." },
  CHILD_SAFETY: { bn: "শিশু/কিশোর সুরক্ষা শ্রেণির শর্ত পূরণ হয়নি: সুরক্ষা-নোট, প্রবেশাধিকার ও ছবি-খণ্ডের নিয়ম মানতে হবে।", en: "Child/teen safety class conditions are not met: safeguarding note, access and image-block rules apply." },
  PLAIN_TEXT_ONLY: { bn: "শুধু সাধারণ লেখা চলবে; স্ক্রিপ্ট, HTML বা বাইরের লিংক চলবে না।", en: "Plain text only; scripts, HTML or external links are not allowed." },
  SECRET_IN_CONTENT: { bn: "পৃষ্ঠায় গোপন তথ্য রাখা যাবে না; সরিয়ে আবার জমা দিন।", en: "Pages must not contain secrets; remove them and resubmit." },
  IMAGE_TOO_LARGE: { bn: "ছবিটি অনুমোদিত আকারের চেয়ে বড়; ছোট ছবি ব্যবহার করুন।", en: "The image is larger than the allowed size; use a smaller image." },
  BROKEN_VERSION: { bn: "আগের সংস্করণে ভাঙা বা এখন নিষিদ্ধ খণ্ড আছে; সেই সংস্করণে ফেরা যাবে না, বর্তমান খসড়া অক্ষত আছে।", en: "That earlier version contains a broken or now-forbidden block; it cannot be restored and the current draft is unchanged." },
  SELF_PUBLISH: { bn: "নিজের বানানো পৃষ্ঠা নিজে প্রকাশ করা যাবে না; প্রকাশের অনুমতি লেখকের অনুমতি থেকে আলাদা।", en: "You cannot publish your own page; publishing permission is separate from author permission." },
  LOOSENING_FORBIDDEN: { bn: "দর্শক-শ্রেণি বা প্রবেশাধিকারের শর্ত শিথিল করা যাবে না; শুধু কড়া করা যায়।", en: "Audience class or access conditions cannot be loosened; they can only be tightened." },
  REASON_REQUIRED: { bn: "কারণ লিখতে হবে।", en: "A reason is required." },
  REVISION_CONFLICT: { bn: "একই সঙ্গে অন্য কেউ বদলেছেন; সর্বশেষ রূপ দেখে আবার চেষ্টা করুন।", en: "Someone else changed this at the same time; reload and retry." },
  LIMIT_REACHED: { bn: "সীমা পূর্ণ হয়েছে।", en: "The limit has been reached." },
  MODULE_DISABLED: { bn: "নতুন পৃষ্ঠা, খণ্ড-বদল ও প্রকাশ বন্ধ আছে; প্রত্যাহার, পরিবর্তন-চাওয়া ও কড়া করা তবু চলবে।", en: "New pages, block edits and publishing are disabled; withdrawing, requesting changes and tightening still work." },
});
export const errorMessages = (code) =>
  ERROR_TEXT[code] ?? { bn: "পৃষ্ঠা নির্মাতার কাজটি করা যায়নি।", en: "The page builder action could not be completed." };
