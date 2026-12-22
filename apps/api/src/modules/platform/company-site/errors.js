// ধাপ ৯০১–৯০৫ কোম্পানি সাইট: প্রতিটি ত্রুটির বাংলা ও ইংরেজি বার্তা।
export class CompanySiteError extends Error {
  constructor(code, status = 400, details = undefined) {
    super(code); this.name = "CompanySiteError";
    this.code = code; this.status = status;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, status = 400, details) => {
  throw new CompanySiteError(code, status, details);
};
export const ERROR_TEXT = Object.freeze({
  VALIDATION: { bn: "তথ্য ঠিকভাবে দিন।", en: "Please correct the submitted details." },
  FORBIDDEN_FIELD: { bn: "এই তথ্য পাঠানো যাবে না।", en: "This field must not be submitted." },
  FORBIDDEN: { bn: "এই কাজের অনুমতি নেই; ভূমিকা ভাড়াটে-সদস্যপদ থেকেই আসে, কর্মী ভূমিকায় এই মডিউল খোলে না।", en: "You are not allowed to do this; roles come from tenant membership and staff roles do not open this module." },
  NOT_FOUND: { bn: "কোম্পানি সাইটটি পাওয়া যায়নি।", en: "The company site was not found." },
  SLUG_EXISTS: { bn: "এই ঠিকানা-নাম আগেই নেওয়া আছে; অন্য নাম বেছে নিন।", en: "This slug is already taken; choose another one." },
  SLUG_RESERVED: { bn: "এই ঠিকানা-নাম সংরক্ষিত, ব্যবহার করা যাবে না।", en: "This slug is reserved and cannot be used." },
  EMPTY_SERVICES: { bn: "প্রকাশ্য সেবা ছাড়া সাইট প্রকাশ করা যাবে না; আগে অন্তত একটি প্রকাশ্য সেবা যোগ করুন।", en: "The site cannot be published without a public service; add at least one first." },
  LOGO_REQUIRED: { bn: "প্রকাশের আগে যাচাইযোগ্য লোগো ফাইল লাগবে।", en: "A verifiable logo file is required before publishing." },
  CONSENT_REQUIRED: { bn: "প্রকাশ-সম্মতি ছাড়া দলের সদস্যকে প্রকাশ্য করা যাবে না।", en: "A team member cannot be made public without publication consent." },
  CLAIM_EVIDENCE_REQUIRED: { bn: "প্রমাণের সূত্র ছাড়া অর্জন, সনদ, গ্রাহক-সংখ্যা বা প্রশংসাপত্রের দাবি প্রকাশ করা যাবে না।", en: "Achievement, certificate, customer-count or testimonial claims cannot be published without an evidence reference." },
  PRIVATE_CONTACT: { bn: "ব্যক্তিগত ফোন বা ইমেইল প্রকাশ করা যাবে না; শুধু আড়াল করা (masked) যোগাযোগ-তথ্য চলবে।", en: "Private phone numbers or emails must not be published; only masked contact values are allowed." },
  INVALID_STATE: { bn: "বর্তমান অবস্থায় এই কাজ করা যাবে না।", en: "This cannot be done in the current state." },
  PLAIN_TEXT_ONLY: { bn: "শুধু সাধারণ লেখা চলবে; স্ক্রিপ্ট, HTML বা বাইরের লিংক চলবে না।", en: "Plain text only; scripts, HTML or external links are not allowed." },
  SECRET_IN_CONTENT: { bn: "সাইটে গোপন তথ্য রাখা যাবে না; সরিয়ে আবার জমা দিন।", en: "The site must not contain secrets; remove them and resubmit." },
  IMAGE_TOO_LARGE: { bn: "ছবিটি অনুমোদিত আকারের চেয়ে বড়; ছোট ছবি ব্যবহার করুন।", en: "The image is larger than the allowed size; use a smaller image." },
  BROKEN_REVISION: { bn: "আগের সংস্করণে এখন-নিষিদ্ধ বা অসম্পূর্ণ তথ্য আছে; সেই সংস্করণে ফেরা যাবে না, বর্তমান খসড়া অক্ষত আছে।", en: "That earlier revision contains now-forbidden or incomplete data; it cannot be restored and the current draft is unchanged." },
  REASON_REQUIRED: { bn: "কারণ লিখতে হবে।", en: "A reason is required." },
  REVISION_CONFLICT: { bn: "একই সঙ্গে অন্য কেউ বদলেছেন; সর্বশেষ রূপ দেখে আবার চেষ্টা করুন।", en: "Someone else changed this at the same time; reload and retry." },
  LIMIT_REACHED: { bn: "সীমা পূর্ণ হয়েছে।", en: "The limit has been reached." },
  SPAM_REJECTED: { bn: "বার্তাটি গ্রহণ করা যায়নি; তথ্য যাচাই করে আবার চেষ্টা করুন।", en: "The message could not be accepted; check the details and try again." },
  MODULE_DISABLED: { bn: "নতুন সাইট, সম্পাদনা ও প্রকাশ বন্ধ আছে; প্রত্যাহার ও পরিবর্তন-চাওয়া তবু চলবে।", en: "New sites, edits and publishing are disabled; withdrawing and requesting changes still work." },
});
export const errorMessages = (code) =>
  ERROR_TEXT[code] ?? { bn: "কোম্পানি সাইটের কাজটি করা যায়নি।", en: "The company site action could not be completed." };
