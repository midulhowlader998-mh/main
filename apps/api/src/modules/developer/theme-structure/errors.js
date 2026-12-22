// ধাপ ৫৫১–৫৫৫ থিম কাঠামো: প্রতিটি ত্রুটির বাংলা ও ইংরেজি বার্তা।
export class ThemeStructureError extends Error {
  constructor(code, message, status = 400, details = undefined) {
    super(message); this.name = "ThemeStructureError"; this.code = code; this.status = status;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, message, status = 400, details) => {
  throw new ThemeStructureError(code, message, status, details);
};
export const ERROR_TEXT = Object.freeze({
  VALIDATION: { bn: "তথ্য ঠিকভাবে দিন।", en: "Please correct the submitted details." },
  FORBIDDEN_FIELD: { bn: "এই তথ্য পাঠানো যাবে না।", en: "This field must not be submitted." },
  FORBIDDEN: { bn: "এই কাজের অনুমতি নেই।", en: "You are not allowed to do this." },
  NOT_FOUND: { bn: "থিম বা সাইট পাওয়া যায়নি।", en: "The theme or site was not found." },
  INVALID_MANIFEST: { bn: "থিমের ঘোষণাপত্র ঠিক নয়।", en: "The theme manifest is not valid." },
  DECLARATIVE_ONLY: { bn: "থিমে শুধু ঘোষণামূলক বিন্যাস চলবে; কোড বা স্ক্রিপ্ট চলবে না।", en: "Themes are declarative only; code or scripts are not allowed." },
  ORIGINALITY_REQUIRED: { bn: "নিজের মৌলিক কাজের ঘোষণা ছাড়া থিম জমা হবে না।", en: "A theme cannot be submitted without an original-work declaration." },
  DUPLICATE_SLUG: { bn: "এই থিম-নাম আগেই নেওয়া হয়েছে।", en: "This theme slug is already taken." },
  VERSION_IMMUTABLE: { bn: "একই সংস্করণ আবার জমা দেওয়া যাবে না।", en: "The same version cannot be submitted again." },
  VERSION_NOT_NEWER: { bn: "নতুন সংস্করণ আগেরটির চেয়ে বড় হতে হবে।", en: "A new version must be greater than the previous one." },
  SELF_REVIEW: { bn: "নিজের থিম নিজে পর্যালোচনা করা যাবে না।", en: "You cannot review your own theme." },
  REASON_REQUIRED: { bn: "কারণ লিখতে হবে।", en: "A reason is required." },
  COPY_REVIEW_REQUIRED: { bn: "মিল-সন্দেহের থিম আগে নকল-যাচাই শেষ করতে হবে।", en: "A look-alike theme must clear copy review first." },
  INVALID_STATE: { bn: "থিমের বর্তমান অবস্থায় এই কাজ করা যাবে না।", en: "This cannot be done in the theme's current state." },
  NOT_PUBLISHED: { bn: "পর্যালোচনায় অনুমোদিত ও প্রকাশিত থিমই প্রয়োগ করা যাবে।", en: "Only a reviewed, approved and published theme can be applied." },
  INCOMPATIBLE: { bn: "এই থিম এই সাইটের ধরন বা সংস্করণের সঙ্গে মেলে না।", en: "This theme does not match this site type or platform version." },
  INVALID_SETTINGS: { bn: "থিমের সেটিংসের মান ঠিক নয়।", en: "A theme setting value is not valid." },
  ENTITLEMENT_UNBOUND: { bn: "মূল্যসহ থিমের অধিকার-যাচাই এখনো যুক্ত নয়, তাই প্রয়োগ হয়নি।", en: "Paid-theme entitlement checking is not connected yet, so nothing was applied." },
  ENTITLEMENT_DENIED: { bn: "এই থিম ব্যবহারের অধিকার যাচাই হয়নি।", en: "Entitlement to use this theme was not verified." },
  IDEMPOTENCY_CONFLICT: { bn: "একই অনুরোধ-চাবিতে ভিন্ন তথ্য এসেছে।", en: "The same request key arrived with different details." },
  NO_PREVIOUS_THEME: { bn: "ফেরার মতো আগের থিম নেই।", en: "There is no previous theme to return to." },
  THEME_YANKED: { bn: "এই থিম প্রত্যাহার করা হয়েছে; মূল রূপে ফিরুন।", en: "This theme has been withdrawn; return to the default look." },
  LIMIT_REACHED: { bn: "সীমা পূর্ণ হয়েছে।", en: "The limit has been reached." },
  MODULE_DISABLED: { bn: "থিমের নতুন লেখা বন্ধ আছে; প্রত্যাহার ও মূল রূপে ফেরা তবু চলবে।", en: "New theme writes are disabled; withdrawal and returning to default still work." },
});
export const errorMessages = (code) =>
  ERROR_TEXT[code] ?? { bn: "থিমের কাজটি করা যায়নি।", en: "The theme action could not be completed." };
