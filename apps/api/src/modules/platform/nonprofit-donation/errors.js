// ধাপ ৯৫৬–৯৬০ অলাভজনক অনুদান: প্রতিটি ত্রুটির বাংলা ও ইংরেজি বার্তা।
export class NonprofitDonationError extends Error {
  constructor(code, status = 400, details = undefined) {
    super(code); this.name = "NonprofitDonationError";
    this.code = code; this.status = status;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, status = 400, details) => {
  throw new NonprofitDonationError(code, status, details);
};
export const ERROR_TEXT = Object.freeze({
  VALIDATION: { bn: "তথ্য ঠিকভাবে দিন।", en: "Please correct the submitted details." },
  FORBIDDEN_FIELD: { bn: "এই তথ্য পাঠানো যাবে না; মোট অনুদান, দাতার সংখ্যা, যাচাই/পেমেন্টের অবস্থা, রসিদ নম্বর, ব্যক্তিগত হিসাব বা যোগাযোগের কোনো ক্ষেত্র নেই।", en: "This field must not be submitted; there are no total-raised, donor-count, verification/payment status, receipt-number, personal-account or contact fields." },
  FORBIDDEN: { bn: "এই কাজের অনুমতি নেই; ভূমিকা ভাড়াটে-সদস্যপদ থেকেই আসে, কর্মী ভূমিকায় এই মডিউল খোলে না।", en: "You are not allowed to do this; roles come from tenant membership and staff roles do not open this module." },
  NOT_FOUND: { bn: "প্রতিষ্ঠান, উদ্দেশ্য বা রসিদটি পাওয়া যায়নি।", en: "The organisation, campaign or receipt was not found." },
  SLUG_EXISTS: { bn: "একই ঠিকানা-নামে (slug) ভিন্ন প্রতিষ্ঠান বা উদ্দেশ্য আগেই আছে; ঠিকানা-নাম স্থায়ী।", en: "A different organisation or campaign already uses this slug; slugs are permanent." },
  ORG_NOT_VERIFIED: { bn: "প্রতিষ্ঠানটি যাচাই হয়নি; যাচাইহীন প্রতিষ্ঠান অনুদানের উদ্দেশ্য প্রকাশ বা অনুদান গ্রহণ করতে পারে না।", en: "The organisation is not verified; an unverified organisation cannot publish a campaign or accept donations." },
  PROHIBITED_CONTENT: { bn: "লেখায় নিষিদ্ধ উদ্দেশ্যের উল্লেখ আছে; ব্যক্তিগত লাভ, জুয়া, অস্ত্র, মাদক বা শিশু-শোষণের জন্য অনুদান তোলা যাবে না, কোড-ভাষায় লুকিয়েও নয়।", en: "The text mentions a prohibited purpose; donations must not be raised for personal gain, gambling, weapons, drugs or child exploitation, even in code language." },
  CHILD_SAFETY: { bn: "শিশু সুরক্ষার শর্ত পূরণ হয়নি: শিশু-কল্যাণের কাজে সুরক্ষা-নোট আবশ্যিক, শিশুর তথ্য/ছবি/স্কুলের নাম কখনো নয়, শিশুর সঙ্গে সরাসরি যোগাযোগের পথ নেই।", en: "Child-safety conditions are not met: child-welfare work needs a safeguarding note, never a child's details/photo/school, and there is no direct-contact path to a child." },
  ATTESTATION_REQUIRED: { bn: "ঘোষণা আবশ্যিক: প্রতিষ্ঠান অলাভজনক, অনুদান ব্যক্তিগত লাভে যাবে না, নিবন্ধনের তথ্য সত্য; দাতাকে প্রাপ্তবয়স্ক হতে হবে।", en: "Attestation is required: the organisation is nonprofit, donations will not go to personal gain, registration details are truthful; donors must be adults." },
  AMOUNT_INVALID: { bn: "পরিমাণ কাঠামোবদ্ধ সংখ্যায় ও উদ্দেশ্যের মুদ্রাতেই দিতে হবে; শূন্য বা ঋণাত্মক পরিমাণ চলবে না।", en: "The amount must be a structured number in the campaign currency; zero or negative amounts are not allowed." },
  GOAL_REACHED: { bn: "লক্ষ্য পূরণ হয়ে গেছে; এই উদ্দেশ্যে আর অনুদান নেওয়া হচ্ছে না।", en: "The goal has been reached; this campaign is no longer accepting donations." },
  AMOUNT_EXCEEDS_GOAL: { bn: "পরিমাণটি লক্ষ্যের বাকি অংশের চেয়ে বেশি; লক্ষ্যের বেশি অনুদান নেওয়া হয় না।", en: "The amount exceeds the remaining goal; donations above the goal are not accepted." },
  REPORT_REQUIRED: { bn: "আগের বন্ধ উদ্দেশ্যের অর্থ-ব্যবহারের প্রতিবেদন প্রকাশ না করে নতুন উদ্দেশ্য প্রকাশ করা যাবে না।", en: "A new campaign cannot be published before a fund-use report for the previous closed campaign is published." },
  REPORT_EXCEEDS_LEDGER: { bn: "প্রতিবেদনের ব্যবহৃত পরিমাণ খতিয়ানের নিশ্চিত অনুদানের চেয়ে বেশি হতে পারে না।", en: "The reported amount used cannot exceed confirmed donations in the ledger." },
  SELF_DONATION: { bn: "নিজের প্রতিষ্ঠানের উদ্দেশ্যে নিজে অনুদান দিয়ে মোট বাড়ানো যাবে না।", en: "You cannot inflate the total by donating to your own organisation's campaign." },
  SELF_REVIEW: { bn: "নিজের প্রতিষ্ঠান নিজে যাচাই বা স্থগিত করা যাবে না।", en: "You cannot verify or suspend your own organisation." },
  INVALID_STATE: { bn: "বর্তমান অবস্থায় এই কাজ করা যাবে না।", en: "This cannot be done in the current state." },
  PLAIN_TEXT_ONLY: { bn: "শুধু সাধারণ লেখা চলবে; স্ক্রিপ্ট, HTML বা বাইরের লিংক চলবে না।", en: "Plain text only; scripts, HTML or external links are not allowed." },
  CONTACT_NOT_ALLOWED: { bn: "যোগাযোগ বা পেমেন্টের তথ্য (ইমেইল/ফোন/ব্যক্তিগত হিসাব নম্বর) প্রকাশ করা যাবে না; অনুদান শুধু প্ল্যাটফর্মের পথে।", en: "Contact or payment details (email/phone/personal account number) must not be published; donations go only through the platform path." },
  SECRET_IN_CONTENT: { bn: "লেখায় গোপন তথ্য রাখা যাবে না; সরিয়ে আবার জমা দিন।", en: "Content must not contain secrets; remove them and resubmit." },
  REASON_REQUIRED: { bn: "কারণ লিখতে হবে।", en: "A reason is required." },
  REVISION_CONFLICT: { bn: "একই সঙ্গে অন্য কেউ বদলেছেন; সর্বশেষ রূপ দেখে আবার চেষ্টা করুন।", en: "Someone else changed this at the same time; reload and retry." },
  IDEMPOTENCY_CONFLICT: { bn: "একই অনন্য চাবিতে ভিন্ন পরিমাণের অনুদান জমা পড়েছে; আগের অনুদানটিই বহাল।", en: "A different amount was submitted with the same idempotency key; the original donation stands." },
  LIMIT_REACHED: { bn: "সীমা পূর্ণ হয়েছে।", en: "The limit has been reached." },
  MODULE_DISABLED: { bn: "নতুন প্রতিষ্ঠান, উদ্দেশ্য, অনুদান ও প্রতিবেদন বন্ধ আছে; প্রত্যাহার ও স্থগিত তবু চলবে।", en: "New organisations, campaigns, donations and reports are disabled; withdrawing and suspending still work." },
});
export const errorMessages = (code) =>
  ERROR_TEXT[code] ?? { bn: "অলাভজনক অনুদানের কাজটি করা যায়নি।", en: "The nonprofit donation action could not be completed." };
