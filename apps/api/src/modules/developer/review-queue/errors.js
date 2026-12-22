// ধাপ ৫৭৬–৫৮০ পর্যালোচনা সারি: প্রতিটি ত্রুটির বাংলা ও ইংরেজি বার্তা।
export class ReviewQueueError extends Error {
  constructor(code, message, status = 400, details = undefined) {
    super(message); this.name = "ReviewQueueError"; this.code = code; this.status = status;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, message, status = 400, details) => {
  throw new ReviewQueueError(code, message, status, details);
};
export const ERROR_TEXT = Object.freeze({
  VALIDATION: { bn: "তথ্য ঠিকভাবে দিন।", en: "Please correct the submitted details." },
  FORBIDDEN_FIELD: { bn: "এই তথ্য পাঠানো যাবে না।", en: "This field must not be submitted." },
  FORBIDDEN: { bn: "এই কাজের অনুমতি নেই।", en: "You are not allowed to do this." },
  NOT_FOUND: { bn: "পর্যালোচনার বস্তুটি পাওয়া যায়নি।", en: "The review item was not found." },
  AUTO_CHECK_FAILED: { bn: "স্বয়ংক্রিয় যাচাই পাস না করলে বস্তু সারিতে আসবে না।", en: "An item that fails automated checks does not enter the queue." },
  DUPLICATE_IN_QUEUE: { bn: "এই জমার এই সংস্করণ আগেই সারিতে আছে।", en: "This version of the submission is already in the queue." },
  VERSION_IN_QUEUE: { bn: "এই জমার আগের সংস্করণ এখনো সারিতে আছে; সেটি শেষ বা প্রত্যাহার না হলে নতুনটি আসবে না।", en: "An earlier version of this submission is still in the queue; the new one cannot enter until it finishes or is withdrawn." },
  REVIEWER_GRANT_UNBOUND: { bn: "পর্যালোচকের অনুমতি-যাচাই এখনো যুক্ত নয়, তাই পর্যালোচনার কাজ করা যাবে না।", en: "Reviewer grant checking is not connected yet, so review work cannot be done." },
  REVIEWER_NOT_GRANTED: { bn: "এই ধরনের বস্তু পর্যালোচনার অনুমতি আপনার নেই।", en: "You do not hold a reviewer grant for this kind of item." },
  ASSIGNEE_NOT_GRANTED: { bn: "যাঁকে দায়িত্ব দেওয়া হচ্ছে তাঁর পর্যালোচনার অনুমতি যাচাই হয়নি।", en: "The assignee does not hold a verified reviewer grant." },
  SELF_REVIEW: { bn: "নিজের জমা নিজে পর্যালোচনা করা যাবে না।", en: "You cannot review your own submission." },
  COI_DECLARATION_REQUIRED: { bn: "আগে স্বার্থের সংঘাত সম্পর্কে ঘোষণা দিতে হবে।", en: "A conflict-of-interest declaration is required first." },
  COI_CONFLICT: { bn: "স্বার্থের সংঘাত ঘোষণা করায় এই বস্তু আপনি পর্যালোচনা করতে পারবেন না।", en: "Because you declared a conflict of interest, you cannot review this item." },
  ALREADY_CLAIMED: { bn: "এই বস্তুর দায়িত্ব আগেই আরেকজন নিয়েছেন।", en: "Another reviewer has already claimed this item." },
  NOT_ASSIGNEE: { bn: "এই বস্তুর দায়িত্ব আপনার কাছে নেই।", en: "This item is not assigned to you." },
  REASON_REQUIRED: { bn: "কারণ লিখতে হবে।", en: "A reason is required." },
  CHECKLIST_INCOMPLETE: { bn: "যাচাই-তালিকার সব বাধ্যতামূলক 항목 পূরণ করতে হবে।", en: "Every mandatory checklist item must be completed." },
  CHECKLIST_FAILED: { bn: "বাধ্যতামূলক যাচাইয়ে ব্যর্থ 항목 থাকলে অনুমোদন দেওয়া যাবে না।", en: "An item with a failed mandatory check cannot be approved." },
  SAME_REVIEWER: { bn: "দ্বিতীয় মতামত প্রথম পর্যালোচক দিতে পারবেন না।", en: "The first reviewer cannot give the second opinion." },
  INVALID_STATE: { bn: "বস্তুটির বর্তমান অবস্থায় এই কাজ করা যাবে না।", en: "This cannot be done in the item's current state." },
  IDEMPOTENCY_CONFLICT: { bn: "একই অনুরোধ-চাবিতে ভিন্ন তথ্য এসেছে।", en: "The same request key arrived with different details." },
  LIMIT_REACHED: { bn: "সীমা পূর্ণ হয়েছে।", en: "The limit has been reached." },
  MODULE_DISABLED: { bn: "পর্যালোচনার নতুন লেখা বন্ধ আছে; দায়িত্ব ছাড়া ও প্রত্যাহার তবু চলবে।", en: "New review writes are disabled; releasing and withdrawing still work." },
});
export const errorMessages = (code) =>
  ERROR_TEXT[code] ?? { bn: "পর্যালোচনার কাজটি করা যায়নি।", en: "The review action could not be completed." };
