// ধাপ ৯১৬–৯২০ চাকরির বোর্ড: প্রতিটি ত্রুটির বাংলা ও ইংরেজি বার্তা।
export class JobBoardError extends Error {
  constructor(code, status = 400, details = undefined) {
    super(code); this.name = "JobBoardError";
    this.code = code; this.status = status;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, status = 400, details) => {
  throw new JobBoardError(code, status, details);
};
export const ERROR_TEXT = Object.freeze({
  VALIDATION: { bn: "তথ্য ঠিকভাবে দিন।", en: "Please correct the submitted details." },
  FORBIDDEN_FIELD: { bn: "এই তথ্য পাঠানো যাবে না।", en: "This field must not be submitted." },
  FORBIDDEN: { bn: "এই কাজের অনুমতি নেই; ভূমিকা সদস্যপদ থেকেই আসে, কর্মী ভূমিকায় এই মডিউল খোলে না।", en: "You are not allowed to do this; roles come from membership and staff roles do not open this module." },
  NOT_FOUND: { bn: "বিজ্ঞপ্তি বা আবেদনটি পাওয়া যায়নি।", en: "The posting or application was not found." },
  EMPLOYER_NOT_VERIFIED: { bn: "নিয়োগকর্তার পরিচিতি যাচাই শেষ হয়নি; যাচাই ছাড়া বিজ্ঞপ্তি লেখা বা প্রকাশ করা যাবে না।", en: "Employer identity verification is not complete; postings cannot be written or published without it." },
  EMPLOYER_UNDER_REVIEW: { bn: "নিয়োগকর্তার হিসাব পর্যালোচনায় আছে; পর্যালোচনা শেষ না হলে বিজ্ঞপ্তি চলবে না।", en: "The employer account is under review; postings cannot proceed until the review ends." },
  FEE_FORBIDDEN: { bn: "আবেদনকারীর কাছ থেকে ফি, জামানত বা অগ্রিম টাকা চাওয়া সম্পূর্ণ নিষেধ; বিজ্ঞপ্তি আটকে গেছে ও হিসাব পর্যালোচনায় গেছে।", en: "Charging applicants a fee, deposit or advance payment is strictly forbidden; the posting was blocked and the account sent for review." },
  PERSONAL_DATA_FORBIDDEN: { bn: "আবেদনকারীর আর্থিক বা পরিচয়-নথির তথ্য চাওয়া যাবে না।", en: "Applicants' financial or identity-document details must not be requested." },
  CHILD_LABOUR_FORBIDDEN: { bn: "শিশু বা অপ্রাপ্তবয়স্ক শ্রমের বিজ্ঞপ্তি নিষেধ; এই বোর্ড শুধু প্রাপ্তবয়স্কদের (১৮+) কাজের জন্য।", en: "Postings for child or minor labour are forbidden; this board is for adult (18+) work only." },
  ADULT_DECLARATION_REQUIRED: { bn: "আবেদনের আগে প্রাপ্তবয়স্ক (১৮+) হওয়ার ঘোষণা লাগবে; জন্মতারিখ বা পরিচয় নম্বর এখানে নেওয়া হয় না।", en: "An adult (18+) declaration is required before applying; date of birth and identity numbers are not collected here." },
  DUPLICATE_POSTING: { bn: "একই পদের একই বিজ্ঞপ্তি আগেই আছে; বারবার প্রকাশ করা যাবে না।", en: "An identical posting for this role already exists; it cannot be published repeatedly." },
  POSTING_CLOSED: { bn: "বিজ্ঞপ্তিটি বন্ধ বা প্রত্যাহার করা; এতে আবেদন করা যাবে না।", en: "This posting is closed or withdrawn; applications are not accepted." },
  INVALID_STATE: { bn: "বর্তমান অবস্থায় এই কাজ করা যাবে না।", en: "This cannot be done in the current state." },
  PLAIN_TEXT_ONLY: { bn: "শুধু সাধারণ লেখা চলবে; স্ক্রিপ্ট, HTML বা বাইরের লিংক চলবে না।", en: "Plain text only; scripts, HTML or external links are not allowed." },
  SECRET_IN_CONTENT: { bn: "লেখায় গোপন তথ্য রাখা যাবে না; সরিয়ে আবার জমা দিন।", en: "Content must not contain secrets; remove them and resubmit." },
  REASON_REQUIRED: { bn: "কারণ লিখতে হবে।", en: "A reason is required." },
  REVISION_CONFLICT: { bn: "একই সঙ্গে অন্য কেউ বদলেছেন; সর্বশেষ রূপ দেখে আবার চেষ্টা করুন।", en: "Someone else changed this at the same time; reload and retry." },
  LIMIT_REACHED: { bn: "সীমা পূর্ণ হয়েছে।", en: "The limit has been reached." },
  SPAM_REJECTED: { bn: "জমাটি গ্রহণ করা যায়নি; তথ্য যাচাই করে আবার চেষ্টা করুন।", en: "The submission could not be accepted; check the details and try again." },
  MODULE_DISABLED: { bn: "নতুন বিজ্ঞপ্তি, প্রকাশ ও আবেদন বন্ধ আছে; প্রত্যাহার, বন্ধ করা ও রিপোর্ট তবু চলবে।", en: "New postings, publishing and applications are disabled; withdrawing, closing and reporting still work." },
});
export const errorMessages = (code) =>
  ERROR_TEXT[code] ?? { bn: "চাকরির বোর্ডের কাজটি করা যায়নি।", en: "The job board action could not be completed." };
