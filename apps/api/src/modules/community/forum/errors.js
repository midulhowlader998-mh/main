export class ForumError extends Error {
  constructor(code, message, status = 400, details = undefined) {
    super(message); this.name = "ForumError"; this.code = code; this.status = status;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, message, status = 400, details) => { throw new ForumError(code, message, status, details); };
export const ERROR_TEXT = Object.freeze({
  VALIDATION: { bn: "তথ্য ঠিকভাবে দিন।", en: "Please correct the submitted details." },
  FORBIDDEN_FIELD: { bn: "এই তথ্য পাঠানো যাবে না; সংখ্যা, ভোট ও অবস্থা ব্যবস্থা নিজে হিসাব করে।", en: "This field must not be submitted; counts, votes and status are derived by the system." },
  NOT_FOUND: { bn: "ফোরামের এই বিষয় পাওয়া যায়নি।", en: "This forum item was not found." },
  FORBIDDEN: { bn: "এই কাজের অনুমতি নেই।", en: "You are not allowed to do this." },
  AUTH_REQUIRED: { bn: "লিখতে হলে প্রবেশ করতে হবে; অতিথি শুধু প্রকাশ্য আলোচনা পড়তে পারেন।", en: "Sign in to write; guests may only read public discussions." },
  AGE_RESTRICTED: { bn: "এই প্রকাশ্য ফোরামে লেখা প্রাপ্তবয়স্কদের জন্য; অপ্রাপ্তবয়স্কদের জন্য তত্ত্বাবধানযুক্ত আলাদা জায়গা লাগবে।", en: "Writing in this public forum is for adults; minors need a separate supervised space." },
  INVALID_STATE: { bn: "বিষয়ের বর্তমান অবস্থায় এই কাজ করা যাবে না।", en: "This action is not allowed in the topic's current state." },
  VERSION_CONFLICT: { bn: "লেখাটি বদলে গেছে; আবার দেখে চেষ্টা করুন।", en: "The content changed; review it and try again." },
  SELF_ACTION: { bn: "নিজের জবাবে নিজে ভোট বা নিজের উত্তর নিজে গৃহীত করা যাবে না।", en: "You cannot vote on your own reply or accept your own answer." },
  DUPLICATE_SUGGESTED: { bn: "একই রকম প্রশ্ন আগেই আছে; সেগুলো দেখুন, তবু দরকার হলে নিশ্চিত করে নতুন বিষয় খুলুন।", en: "A similar question already exists; review it, or confirm to open a new topic." },
  PERSONAL_INFO: { bn: "ব্যক্তিগত যোগাযোগের তথ্য ফোরামে দেওয়া যাবে না।", en: "Personal contact information must not be posted in the forum." },
  CHILD_SAFETY: { bn: "এই লেখা শিশু-নিরাপত্তা নীতিতে আটকানো হয়েছে এবং পর্যালোচনার জন্য চিহ্নিত হয়েছে।", en: "This content was blocked by the child-safety policy and flagged for review." },
  SPAM: { bn: "এই লেখা স্প্যাম হিসেবে আটকানো হয়েছে।", en: "This content was blocked as spam." },
  MONEY_NOT_ALLOWED: { bn: "ফোরামে উত্তরের বিনিময়ে অর্থের লেনদেন হয় না।", en: "Answers are not exchanged for money in the forum." },
  RATE_LIMITED: { bn: "খুব বেশি চেষ্টা হয়েছে; সীমা পেরিয়ে গেছে।", en: "Too many attempts; the limit has been reached." },
  MODULE_DISABLED: { bn: "ফোরামে লেখা বন্ধ আছে; পড়া, অভিযোগ ও নিরাপত্তা ব্যবস্থা চলবে।", en: "Forum writing is disabled; reading, reporting and safety actions still work." },
  REASON_REQUIRED: { bn: "মডারেশনের প্রতিটি ব্যবস্থায় কারণ লিখতে হবে।", en: "Every moderation action requires a written reason." },
  CONFLICT_OF_INTEREST: { bn: "নিজের লেখা বা নিজের ব্যবস্থার সিদ্ধান্ত নিজে নেওয়া যাবে না।", en: "You cannot decide on your own content or your own moderation action." },
});
