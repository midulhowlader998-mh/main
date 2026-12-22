// ধাপ ৬৯৬–৭০০ ডেভেলপার সাপোর্ট ফোরাম: প্রতিটি ত্রুটির বাংলা ও ইংরেজি বার্তা।
export class SupportForumError extends Error {
  constructor(code, message, status = 400, details = undefined) {
    super(message); this.name = "SupportForumError"; this.code = code; this.status = status;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, message, status = 400, details) => {
  throw new SupportForumError(code, message, status, details);
};
export const ERROR_TEXT = Object.freeze({
  VALIDATION: { bn: "তথ্য ঠিকভাবে দিন।", en: "Please correct the submitted details." },
  FORBIDDEN_FIELD: { bn: "এই তথ্য পাঠানো যাবে না; সংখ্যা, অবস্থা ও পরিচয় ব্যবস্থা ও অধিবেশন থেকেই আসে।", en: "This field must not be submitted; counts, status and identity come from the system and the session." },
  NOT_FOUND: { bn: "সাপোর্ট ফোরামের এই বিষয় পাওয়া যায়নি।", en: "This support forum item was not found." },
  FORBIDDEN: { bn: "এই কাজের অনুমতি নেই।", en: "You are not allowed to do this." },
  AUTH_REQUIRED: { bn: "সাপোর্ট ফোরাম ব্যবহারে প্রবেশ করতে হবে; অতিথির জন্য এটি নয়।", en: "Sign in to use the support forum; it is not open to guests." },
  AGE_RESTRICTED: { bn: "এই ফোরাম প্রাপ্তবয়স্ক ডেভেলপারদের জন্য; অপ্রাপ্তবয়স্কদের জন্য তত্ত্বাবধানযুক্ত আলাদা জায়গা লাগবে।", en: "This forum is for adult developers; minors need a separate supervised space." },
  MODERATOR_GRANT_UNBOUND: { bn: "মডারেটরের অনুমতি-যাচাই এখনো যুক্ত নয়, তাই মডারেশনের কাজ করা যাবে না।", en: "Moderator grant checking is not connected yet, so moderation cannot be done." },
  MODERATOR_NOT_GRANTED: { bn: "মডারেশনের অনুমতি আপনার নেই।", en: "You do not hold a moderator grant." },
  INVALID_STATE: { bn: "বর্তমান অবস্থায় এই কাজ করা যাবে না।", en: "This action is not allowed in the current state." },
  VERSION_CONFLICT: { bn: "লেখাটি বদলে গেছে; আবার দেখে চেষ্টা করুন।", en: "The content changed; review it and try again." },
  SELF_ACTION: { bn: "নিজের উত্তর নিজে গৃহীত করা বা নিজের লেখায় নিজে অভিযোগ করা যাবে না।", en: "You cannot accept your own answer or report your own content." },
  DUPLICATE_SUGGESTED: { bn: "একই রকম প্রশ্ন আগেই আছে; সেগুলো দেখুন, তবু দরকার হলে নিশ্চিত করে নতুন প্রশ্ন খুলুন।", en: "A similar question already exists; review it, or confirm to open a new question." },
  PERSONAL_INFO: { bn: "ব্যক্তিগত যোগাযোগের তথ্য বা বাইরে যোগাযোগের আহ্বান ফোরামে দেওয়া যাবে না।", en: "Personal contact information or off-platform contact solicitation must not be posted in the forum." },
  SECRET_EXPOSED: { bn: "গোপন চাবি বা পাসওয়ার্ড ফোরামে দেওয়া যাবে না; প্রকাশ হয়ে থাকলে এখনই বদলে ফেলুন।", en: "Secret keys or passwords must not be posted in the forum; rotate anything already exposed." },
  CHILD_SAFETY: { bn: "এই লেখা শিশু-নিরাপত্তা নীতিতে আটকানো হয়েছে এবং পর্যালোচনার জন্য চিহ্নিত হয়েছে।", en: "This content was blocked by the child-safety policy and flagged for review." },
  SPAM: { bn: "এই লেখা স্প্যাম হিসেবে আটকানো হয়েছে।", en: "This content was blocked as spam." },
  MONEY_NOT_ALLOWED: { bn: "ফোরামে উত্তরের বিনিময়ে অর্থের লেনদেন হয় না।", en: "Answers are not exchanged for money in the forum." },
  RATE_LIMITED: { bn: "খুব বেশি চেষ্টা হয়েছে; সীমা পেরিয়ে গেছে।", en: "Too many attempts; the limit has been reached." },
  MODULE_DISABLED: { bn: "ফোরামে নতুন লেখা বন্ধ আছে; পড়া, অভিযোগ, মডারেশন ও নিজের লেখা সরানো চলবে।", en: "New forum writing is disabled; reading, reporting, moderation and removing your own content still work." },
  REASON_REQUIRED: { bn: "মডারেশনের প্রতিটি ব্যবস্থায় কারণ লিখতে হবে।", en: "Every moderation action requires a written reason." },
  CONFLICT_OF_INTEREST: { bn: "নিজের লেখা বা নিজের সিদ্ধান্তের বিচার নিজে করা যাবে না।", en: "You cannot decide on your own content or your own moderation action." },
  IDEMPOTENCY_CONFLICT: { bn: "একই অনুরোধ-চাবিতে ভিন্ন তথ্য এসেছে।", en: "The same request key arrived with different details." },
});
export const errorMessages = (code) =>
  ERROR_TEXT[code] ?? { bn: "সাপোর্ট ফোরামের কাজটি করা যায়নি।", en: "The support forum action could not be completed." };
