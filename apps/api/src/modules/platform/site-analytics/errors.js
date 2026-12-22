// ধাপ ৯৯১–৯৯৫ সাইট বিশ্লেষণ: প্রতিটি ত্রুটির বাংলা ও ইংরেজি বার্তা।
export class SiteAnalyticsError extends Error {
  constructor(code, status = 400, details = undefined) {
    super(code); this.name = "SiteAnalyticsError";
    this.code = code; this.status = status;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, status = 400, details) => {
  throw new SiteAnalyticsError(code, status, details);
};
export const ERROR_TEXT = Object.freeze({
  VALIDATION: { bn: "তথ্য ঠিকভাবে দিন।", en: "Please correct the submitted details." },
  FORBIDDEN_FIELD: { bn: "এই তথ্য পাঠানো যাবে না; ব্যক্তিগত পরিচয় বা গণনা নিজে বসানো যায় না।", en: "This field must not be submitted; personal identity or counts cannot be self-declared." },
  FORBIDDEN: { bn: "এই কাজের অনুমতি নেই; ভূমিকা আসে শুধু সদস্যপদ থেকে, কর্মী-দাবি থেকে নয়।", en: "You are not allowed to do this; roles come only from membership, not a staff claim." },
  NOT_FOUND: { bn: "সাইট, সদস্য বা লক্ষ্যটি পাওয়া যায়নি।", en: "The site, member or goal was not found." },
  SITE_EXISTS: { bn: "এই সাইট আগেই আছে ভিন্ন বিবরণ নিয়ে।", en: "This site already exists with different details." },
  MEMBER_EXISTS: { bn: "এই ব্যক্তি আগেই সদস্য।", en: "This person is already a member." },
  GOAL_EXISTS: { bn: "এই লক্ষ্য আগেই আছে ভিন্ন বিবরণ নিয়ে।", en: "This goal already exists with different details." },
  INVALID_STATE: { bn: "বর্তমান অবস্থায় এই কাজ করা যাবে না।", en: "This cannot be done in the current state." },
  OWNERSHIP_UNKNOWN: { bn: "সাইটের মালিকানা যাচাই করা যায়নি; যাচাই সংযুক্ত না থাকলে সাইট বসানো হয় না।", en: "Site ownership could not be verified; without a connected verifier no site is seated." },
  COLLECTION_UNAVAILABLE: { bn: "ঘটনা সংগ্রহের আসল উৎস সংযুক্ত নয়; সংখ্যা অজানা, বানানো হয় না।", en: "The real event collection source is not connected; numbers are unknown, never invented." },
  CONSENT_REQUIRED: { bn: "সম্মতি ছাড়া অনুসরণ বা ঘটনা সংগ্রহ হয় না।", en: "No tracking or event collection happens without consent." },
  CONSENT_WITHDRAWN: { bn: "সম্মতি প্রত্যাহার করা হয়েছে; এই দর্শকের সংগ্রহ বন্ধ।", en: "Consent was withdrawn; collection for this visitor is stopped." },
  AGE_NOT_ADULT: { bn: "প্রাপ্তবয়স্ক হওয়ার নিশ্চয়তা ছাড়া অনুসরণ হয় না; অজানা বয়স প্রমাণ নয়, শিশুদের ক্ষেত্রে কড়া নিয়ম।", en: "No tracking without adult assurance; unknown age is not proof, and children get strict rules." },
  PII_NOT_ALLOWED: { bn: "কাঁচা IP, ইমেইল, ফোন বা ব্যক্তিগত পরিচয় সংরক্ষণ করা হয় না।", en: "Raw IP, email, phone or personal identity is never stored." },
  BOT_EVENT: { bn: "রোবট বা স্বয়ংক্রিয় দেখা মানুষের গণনায় ঢোকে না।", en: "Robot or automated views do not enter human counts." },
  EVENT_CONFLICT: { bn: "একই ঘটনা-চাবিতে ভিন্ন বিবরণ এসেছে; দ্বৈত গণনা হয়নি।", en: "The same event key arrived with different details; nothing was double-counted." },
  PLAIN_TEXT_ONLY: { bn: "শুধু সাধারণ লেখা চলবে; স্ক্রিপ্ট, HTML বা বাইরের লিংক চলবে না।", en: "Plain text only; scripts, HTML or external links are not allowed." },
  SECRET_IN_TEXT: { bn: "লেখায় গোপন তথ্য রাখা যাবে না।", en: "Text must not contain secrets." },
  LAST_OWNER: { bn: "শেষ মালিককে সরানো যাবে না।", en: "The last owner cannot be removed." },
  LIMIT_REACHED: { bn: "সীমা পূর্ণ হয়েছে।", en: "The limit has been reached." },
  MODULE_DISABLED: { bn: "নতুন সংগ্রহ ও সেটিং বন্ধ আছে; সম্মতি প্রত্যাহার ও মুছে ফেলা তবু চলবে।", en: "New collection and settings are disabled; consent withdrawal and deletion still work." },
});
export const errorMessages = (code) =>
  ERROR_TEXT[code] ?? { bn: "সাইট বিশ্লেষণের কাজটি করা যায়নি।", en: "The site analytics action could not be completed." };
