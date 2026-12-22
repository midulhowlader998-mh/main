// ধাপ ৯৬৬–৯৭০ SEO: প্রতিটি ত্রুটির বাংলা ও ইংরেজি বার্তা।
export class SeoError extends Error {
  constructor(code, status = 400, details = undefined) {
    super(code); this.name = "SeoError";
    this.code = code; this.status = status;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, status = 400, details) => {
  throw new SeoError(code, status, details);
};
export const ERROR_TEXT = Object.freeze({
  VALIDATION: { bn: "তথ্য ঠিকভাবে দিন।", en: "Please correct the submitted details." },
  FORBIDDEN_FIELD: { bn: "এই তথ্য পাঠানো যাবে না; র‍্যাংকিং, ট্রাফিক, সূচিভুক্তির দাবি, লুকানো লেখা বা ভুয়া রিভিউ/দামের কোনো ক্ষেত্র নেই।", en: "This field must not be submitted; there are no ranking, traffic, indexed-claim, hidden-text or fake review/price fields." },
  FORBIDDEN: { bn: "এই কাজের অনুমতি নেই; ভূমিকা ভাড়াটে-সদস্যপদ থেকেই আসে, কর্মী ভূমিকায় এই মডিউল খোলে না।", en: "You are not allowed to do this; roles come from tenant membership and staff roles do not open this module." },
  NOT_FOUND: { bn: "পৃষ্ঠাটি পাওয়া যায়নি।", en: "The page was not found." },
  URL_EXISTS: { bn: "একই ঠিকানায় (urlPath) ভিন্ন পৃষ্ঠা আগেই আছে।", en: "A different page already uses this urlPath." },
  CANONICAL_INVALID: { bn: "ক্যানোনিকাল ঠিকানা নিজের বা একই সাইটের প্রকাশ্য পৃষ্ঠার ঠিকানা হতে হবে; বাইরের বা ভুল পৃষ্ঠার দিকে নয়।", en: "The canonical address must be this page or a public page of the same site, never external or a wrong page." },
  BLACK_HAT_FORBIDDEN: { bn: "শব্দ ভরানো, লুকানো লেখা বা ইঞ্জিন ঠকানোর কৌশল নিষেধ; খোঁজার ইঞ্জিনকে যা দেখানো হবে মানুষকেও তাই দেখতে হবে।", en: "Keyword stuffing, hidden text and engine-deceiving tactics are forbidden; engines must see what people see." },
  PLAIN_TEXT_ONLY: { bn: "শুধু সাধারণ লেখা চলবে; স্ক্রিপ্ট, HTML বা বাইরের লিংক চলবে না।", en: "Plain text only; scripts, HTML or external links are not allowed." },
  SECRET_IN_CONTENT: { bn: "মেটা বা কাঠামোবদ্ধ তথ্যে গোপন তথ্য রাখা যাবে না; সরিয়ে আবার জমা দিন।", en: "Meta and structured data must not contain secrets; remove them and resubmit." },
  STRUCTURED_DATA_INVALID: { bn: "কাঠামোবদ্ধ তথ্য যাচাইয়ে পাস করেনি; ভুয়া রিভিউ, রেটিং বা দাম বসানো যাবে না।", en: "Structured data failed validation; fake reviews, ratings or prices must not be added." },
  LOOSENING_FORBIDDEN: { bn: "noindex বা গোপনীয়তার শর্ত শিথিল করা এই পথে যাবে না; শুধু কড়া করা যায়।", en: "Noindex or privacy conditions cannot be loosened through this path; they can only be tightened." },
  INVALID_STATE: { bn: "বর্তমান অবস্থায় এই কাজ করা যাবে না।", en: "This cannot be done in the current state." },
  REASON_REQUIRED: { bn: "কারণ লিখতে হবে।", en: "A reason is required." },
  REVISION_CONFLICT: { bn: "একই সঙ্গে অন্য কেউ বদলেছেন; সর্বশেষ রূপ দেখে আবার চেষ্টা করুন।", en: "Someone else changed this at the same time; reload and retry." },
  LIMIT_REACHED: { bn: "সীমা পূর্ণ হয়েছে।", en: "The limit has been reached." },
  MODULE_DISABLED: { bn: "মেটা সম্পাদনা, কাঠামোবদ্ধ তথ্য ও সাইটম্যাপ পুনর্নির্মাণ বন্ধ আছে; প্রত্যাহার ও noindex কড়া করা তবু চলবে।", en: "Meta editing, structured data and sitemap rebuild are disabled; withdrawing and tightening noindex still work." },
});
export const errorMessages = (code) =>
  ERROR_TEXT[code] ?? { bn: "SEO-এর কাজটি করা যায়নি।", en: "The SEO action could not be completed." };
