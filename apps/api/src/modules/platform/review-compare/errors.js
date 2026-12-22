// ধাপ ৯৩১–৯৩৫ রিভিউ তুলনা: প্রতিটি ত্রুটির বাংলা ও ইংরেজি বার্তা।
export class ReviewCompareError extends Error {
  constructor(code, status = 400, details = undefined) {
    super(code); this.name = "ReviewCompareError";
    this.code = code; this.status = status;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, status = 400, details) => {
  throw new ReviewCompareError(code, status, details);
};
export const ERROR_TEXT = Object.freeze({
  VALIDATION: { bn: "তথ্য ঠিকভাবে দিন।", en: "Please correct the submitted details." },
  FORBIDDEN_FIELD: { bn: "এই তথ্য পাঠানো যাবে না; ভুয়া রেটিং, ভোট-সংখ্যা, যাচাই-চিহ্ন বা তুলনার বৈশিষ্ট্য নিজে বসানোর কোনো ক্ষেত্র নেই।", en: "This field must not be submitted; there are no fields for fake ratings, vote counts, verification badges or comparison features." },
  FORBIDDEN: { bn: "এই কাজের অনুমতি নেই; ভূমিকা ভাড়াটে-সদস্যপদ থেকেই আসে, কর্মী ভূমিকায় এই মডিউল খোলে না।", en: "You are not allowed to do this; roles come from tenant membership and staff roles do not open this module." },
  NOT_FOUND: { bn: "পণ্য/সেবা, রিভিউ বা তুলনাটি পাওয়া যায়নি।", en: "The item, review or comparison was not found." },
  RATING_REQUIRED: { bn: "মান-নম্বর (১–৫) দিতেই হবে; শুধু লেখা জমা চলবে না।", en: "A rating (1-5) is required; text alone cannot be submitted." },
  DUPLICATE_REVIEW: { bn: "একই পণ্যে আপনার সক্রিয় রিভিউ আগেই আছে; বারবার রিভিউ দেওয়া যাবে না।", en: "You already have an active review for this item; repeated reviews are not allowed." },
  DUPLICATE_CONTENT: { bn: "হুবহু একই রিভিউ-লেখা আগেই আছে; নকল বা সাজানো রিভিউ চলবে না।", en: "Identical review text already exists; copied or planted reviews are not allowed." },
  SELF_REVIEW: { bn: "বিক্রেতা নিজের পণ্য/সেবার রিভিউ নিজে লিখতে পারবে না।", en: "A seller cannot review their own product or service." },
  SELF_VOTE: { bn: "নিজের রিভিউতে নিজে সহায়ক ভোট দেওয়া যাবে না।", en: "You cannot vote on your own review." },
  SELF_MODERATION: { bn: "নিজের রিভিউ বা নিজের জবাব নিজে অনুমোদন করা যাবে না; মডারেশন লেখকের থেকে আলাদা।", en: "You cannot approve your own review or reply; moderation is separate from authorship." },
  SELLER_CANNOT_REMOVE: { bn: "বিক্রেতা রিভিউ মুছতে বা সরাতে পারবে না; ভদ্র জবাব দেওয়া বা জানানোই পথ।", en: "A seller cannot delete or remove a review; a polite reply or a report is the path." },
  INCENTIVE_DISCLOSURE_REQUIRED: { bn: "অর্থ বা সুবিধার বিনিময়ে রিভিউ হলে তা প্রকাশ্যে ঘোষণা করতেই হবে; ঘোষণা ছাড়া এমন রিভিউ চলবে না।", en: "A review written for money or benefit must disclose that publicly; undisclosed incentivized reviews are not allowed." },
  PROOF_REF_REQUIRED: { bn: "ক্রয় বা ব্যবহারের প্রমাণের দাবি করলে প্রমাণ-সূত্র দিতে হবে; সূত্র ছাড়া যাচাই-চিহ্ন বসে না।", en: "Claiming purchase or usage proof requires a proof reference; no badge without it." },
  CATEGORY_MISMATCH: { bn: "তুলনায় একই শ্রেণির জিনিসই থাকবে; ভিন্ন শ্রেণি মেশানো যাবে না।", en: "A comparison holds items of one category only; categories must not be mixed." },
  CHILD_SAFETY: { bn: "শিশু/কিশোর সুরক্ষা শ্রেণির শর্ত পূরণ হয়নি: সুরক্ষা-নোট, রিভিউ/ভোটের নিয়ম ও যোগাযোগ-নিষেধ মানতে হবে।", en: "Child/teen safety class conditions are not met: safeguarding note, review/vote rules and the contact ban apply." },
  REVIEWS_DISABLED: { bn: "শিশু-নির্দেশিত পণ্য/সেবায় রিভিউ, ভোট ও বিক্রেতার জবাব বন্ধ।", en: "Reviews, votes and seller replies are disabled for child-directed items." },
  INVALID_STATE: { bn: "বর্তমান অবস্থায় এই কাজ করা যাবে না।", en: "This cannot be done in the current state." },
  PLAIN_TEXT_ONLY: { bn: "শুধু সাধারণ লেখা চলবে; স্ক্রিপ্ট, HTML বা বাইরের লিংক চলবে না।", en: "Plain text only; scripts, HTML or external links are not allowed." },
  CONTACT_NOT_ALLOWED: { bn: "রিভিউ, জবাব বা জানানোতে যোগাযোগের তথ্য (ইমেইল/ফোন) প্রকাশ করা যাবে না।", en: "Contact details (email/phone) must not be published in reviews, replies or reports." },
  SECRET_IN_CONTENT: { bn: "রিভিউ বা জবাবে গোপন তথ্য রাখা যাবে না; সরিয়ে আবার জমা দিন।", en: "Reviews and replies must not contain secrets; remove them and resubmit." },
  REASON_REQUIRED: { bn: "কারণ লিখতে হবে।", en: "A reason is required." },
  REVISION_CONFLICT: { bn: "একই সঙ্গে অন্য কেউ বদলেছেন; সর্বশেষ রূপ দেখে আবার চেষ্টা করুন।", en: "Someone else changed this at the same time; reload and retry." },
  IDEMPOTENCY_CONFLICT: { bn: "একই জমা-চাবিতে ভিন্ন তথ্য এসেছে; আগের জমাই বহাল।", en: "The same submission key arrived with different details; the first submission stands." },
  LIMIT_REACHED: { bn: "সীমা পূর্ণ হয়েছে।", en: "The limit has been reached." },
  MODULE_DISABLED: { bn: "নতুন পণ্য, রিভিউ, ভোট, তুলনা ও জবাব বন্ধ আছে; প্রত্যাহার, জানানো ও অপসারণ তবু চলবে।", en: "New items, reviews, votes, comparisons and replies are disabled; withdrawing, reporting and removal still work." },
});
export const errorMessages = (code) =>
  ERROR_TEXT[code] ?? { bn: "রিভিউ তুলনার কাজটি করা যায়নি।", en: "The review comparison action could not be completed." };
