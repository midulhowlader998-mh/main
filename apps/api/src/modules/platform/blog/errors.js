// ধাপ ৮৮১–৮৮৫ ব্লগ: প্রতিটি ত্রুটির বাংলা ও ইংরেজি বার্তা।
export class BlogError extends Error {
  constructor(code, status = 400, details = undefined) {
    super(code); this.name = "BlogError";
    this.code = code; this.status = status;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, status = 400, details) => {
  throw new BlogError(code, status, details);
};
export const ERROR_TEXT = Object.freeze({
  VALIDATION: { bn: "তথ্য ঠিকভাবে দিন।", en: "Please correct the submitted details." },
  FORBIDDEN_FIELD: { bn: "এই তথ্য পাঠানো যাবে না; পাঠক-সংখ্যা, লাইক, অনুসরণ বা অন্যের লেখা টেনে আনার কোনো ক্ষেত্র নেই।", en: "This field must not be submitted; there are no reader-count, like, follower or import fields." },
  FORBIDDEN: { bn: "এই কাজের অনুমতি নেই; ভূমিকা ভাড়াটে-সদস্যপদ থেকেই আসে, কর্মী ভূমিকায় এই মডিউল খোলে না।", en: "You are not allowed to do this; roles come from tenant membership and staff roles do not open this module." },
  NOT_FOUND: { bn: "লেখা, মন্তব্য বা লেখক-প্রোফাইলটি পাওয়া যায়নি।", en: "The post, comment or author profile was not found." },
  SLUG_EXISTS: { bn: "একই ঠিকানা-নামে (slug) ভিন্ন লেখা আগেই আছে; ঠিকানা-নাম স্থায়ী।", en: "A different post already uses this slug; slugs are permanent." },
  ORIGINALITY_REQUIRED: { bn: "লেখাটি নিজের মৌলিক লেখা বলে ঘোষণা করতে হবে; অন্যের লেখা নকল বা টেনে আনা যাবে না।", en: "You must attest this is your own original writing; copying or importing others' writing is not allowed." },
  ORIGINALITY_CONFLICT: { bn: "হুবহু একই লেখা আগেই আছে; অন্যের লেখা নিজের নামে প্রকাশ করা যাবে না।", en: "Identical writing already exists; others' writing must not be published under your name." },
  AUTHOR_PROFILE_REQUIRED: { bn: "লেখা দেওয়ার আগে নিজের লেখক-প্রোফাইল বানাতে হবে।", en: "Create your author profile before posting." },
  INVALID_STATE: { bn: "বর্তমান অবস্থায় এই কাজ করা যাবে না।", en: "This cannot be done in the current state." },
  CHILD_SAFETY: { bn: "শিশু/কিশোর সুরক্ষা শ্রেণির শর্ত পূরণ হয়নি: পর্যালোচনা, সুরক্ষা-নোট, মন্তব্য ও যোগাযোগের নিয়ম মানতে হবে।", en: "Child/teen safety class conditions are not met: review, a safeguarding note, comment and contact rules apply." },
  COMMENTS_DISABLED: { bn: "এই লেখায় মন্তব্য বন্ধ আছে।", en: "Comments are disabled on this post." },
  LOOSENING_FORBIDDEN: { bn: "প্রবেশাধিকার, পর্যালোচনা বা মন্তব্যের শর্ত শিথিল করা যাবে না; শুধু কড়া করা যায়।", en: "Access, review or comment conditions cannot be loosened; they can only be tightened." },
  SELF_PUBLISH: { bn: "নিজের লেখা নিজে প্রকাশ করা যাবে না; প্রকাশের অনুমতি লেখকের অনুমতি থেকে আলাদা।", en: "You cannot publish your own writing; publishing permission is separate from author permission." },
  SELF_MODERATION: { bn: "নিজের মন্তব্য নিজে অনুমোদন করা যাবে না; মডারেশন মন্তব্যকারীর থেকে আলাদা।", en: "You cannot approve your own comment; moderation is separate from commenting." },
  PLAIN_TEXT_ONLY: { bn: "শুধু সাধারণ লেখা চলবে; স্ক্রিপ্ট, HTML বা বাইরের লিংক চলবে না।", en: "Plain text only; scripts, HTML or external links are not allowed." },
  CONTACT_NOT_ALLOWED: { bn: "মন্তব্য বা প্রোফাইলে যোগাযোগের তথ্য (ইমেইল/ফোন) প্রকাশ করা যাবে না।", en: "Contact details (email/phone) must not be published in comments or profiles." },
  SECRET_IN_CONTENT: { bn: "লেখা বা মন্তব্যে গোপন তথ্য রাখা যাবে না; সরিয়ে আবার জমা দিন।", en: "Posts and comments must not contain secrets; remove them and resubmit." },
  REASON_REQUIRED: { bn: "কারণ লিখতে হবে।", en: "A reason is required." },
  REVISION_CONFLICT: { bn: "একই সঙ্গে অন্য কেউ বদলেছেন; সর্বশেষ রূপ দেখে আবার চেষ্টা করুন।", en: "Someone else changed this at the same time; reload and retry." },
  LIMIT_REACHED: { bn: "সীমা পূর্ণ হয়েছে।", en: "The limit has been reached." },
  MODULE_DISABLED: { bn: "নতুন লেখা, প্রকাশ, মন্তব্য ও সাবস্ক্রিপশন বন্ধ আছে; প্রত্যাহার, প্রত্যাখ্যান ও কড়া করা তবু চলবে।", en: "New posts, publishing, comments and subscriptions are disabled; withdrawing, rejecting and tightening still work." },
});
export const errorMessages = (code) =>
  ERROR_TEXT[code] ?? { bn: "ব্লগের কাজটি করা যায়নি।", en: "The blog action could not be completed." };
