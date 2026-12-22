// ধাপ ৬৭১–৬৭৫ থিম ছাঁচ: প্রতিটি ত্রুটির বাংলা ও ইংরেজি বার্তা।
export class ThemeTemplateError extends Error {
  constructor(code, message, status = 400, details = undefined) {
    super(message); this.name = "ThemeTemplateError"; this.code = code; this.status = status;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, message, status = 400, details) => {
  throw new ThemeTemplateError(code, message, status, details);
};
export const ERROR_TEXT = Object.freeze({
  VALIDATION: { bn: "তথ্য ঠিকভাবে দিন।", en: "Please correct the submitted details." },
  FORBIDDEN_FIELD: { bn: "এই তথ্য পাঠানো যাবে না।", en: "This field must not be submitted." },
  FORBIDDEN: { bn: "এই কাজের অনুমতি নেই।", en: "You are not allowed to do this." },
  NOT_FOUND: { bn: "থিম ছাঁচ বা সাইট পাওয়া যায়নি।", en: "The theme template or site was not found." },
  INVALID_MANIFEST: { bn: "ছাঁচের ঘোষণাপত্র ঠিক নয়।", en: "The template manifest is not valid." },
  DECLARATIVE_ONLY: { bn: "ছাঁচে শুধু ঘোষণামূলক সাজ চলবে; কোড, স্ক্রিপ্ট বা বাইরের ঠিকানা চলবে না।", en: "Templates are declarative only; code, scripts or external addresses are not allowed." },
  ORIGINALITY_REQUIRED: { bn: "নিজের মৌলিক কাজের ঘোষণা ও উৎস-বিবরণ ছাড়া ছাঁচ জমা হবে না।", en: "A template cannot be submitted without an original-work declaration and source statement." },
  COPY_HOLD: { bn: "অন্যের ছাঁচের সঙ্গে হুবহু কাঠামো-মিল থাকায় নকল-যাচাই শেষ না হলে অনুমোদন হবে না।", en: "This template exactly matches another structure, so it cannot be approved until copy review clears it." },
  DUPLICATE_SLUG: { bn: "এই ছাঁচের নাম আগেই নেওয়া হয়েছে।", en: "This template slug is already taken." },
  VERSION_IMMUTABLE: { bn: "একই সংস্করণ আবার জমা দেওয়া যাবে না।", en: "The same version cannot be submitted again." },
  VERSION_NOT_NEWER: { bn: "নতুন সংস্করণ আগেরটির চেয়ে বড় হতে হবে।", en: "A new version must be greater than the previous one." },
  SELF_REVIEW: { bn: "নিজের ছাঁচ নিজে পর্যালোচনা করা যাবে না।", en: "You cannot review your own template." },
  REASON_REQUIRED: { bn: "কারণ লিখতে হবে।", en: "A reason is required." },
  INVALID_STATE: { bn: "ছাঁচের বর্তমান অবস্থায় এই কাজ করা যাবে না।", en: "This cannot be done in the template's current state." },
  NOT_PUBLISHED: { bn: "পর্যালোচনায় অনুমোদিত ও প্রকাশিত ছাঁচই ব্যবহার করা যাবে।", en: "Only a reviewed, approved and published template can be used." },
  TEMPLATE_YANKED: { bn: "এই ছাঁচ প্রত্যাহার করা হয়েছে; মূল রূপে ফিরুন।", en: "This template has been withdrawn; return to the default look." },
  INCOMPATIBLE: { bn: "এই ছাঁচ এই সাইটের ধরন বা সংস্করণের সঙ্গে মেলে না।", en: "This template does not match this site type or platform version." },
  INVALID_SETTINGS: { bn: "ছাঁচের সেটিংসের মান ঠিক নয়।", en: "A template setting value is not valid." },
  ENTITLEMENT_UNBOUND: { bn: "মূল্যসহ ছাঁচের অধিকার-যাচাই এখনো যুক্ত নয়; অধিকার অপেক্ষমাণ, প্রয়োগ হয়নি।", en: "Paid-template entitlement checking is not connected yet; entitlement is pending and nothing was applied." },
  ENTITLEMENT_DENIED: { bn: "এই ছাঁচ ব্যবহারের অধিকার যাচাই হয়নি; প্রয়োগ হয়নি।", en: "Entitlement to use this template was not verified; nothing was applied." },
  IDEMPOTENCY_CONFLICT: { bn: "একই অনুরোধ-চাবিতে ভিন্ন তথ্য এসেছে।", en: "The same request key arrived with different details." },
  NO_PREVIOUS_TEMPLATE: { bn: "ফেরার মতো আগের ছাঁচ নেই।", en: "There is no previous template to return to." },
  LIMIT_REACHED: { bn: "সীমা পূর্ণ হয়েছে।", en: "The limit has been reached." },
  MODULE_DISABLED: { bn: "ছাঁচের নতুন লেখা বন্ধ আছে; প্রত্যাহার ও মূল রূপে ফেরা তবু চলবে।", en: "New template writes are disabled; withdrawal and returning to default still work." },
});
export const errorMessages = (code) =>
  ERROR_TEXT[code] ?? { bn: "ছাঁচের কাজটি করা যায়নি।", en: "The template action could not be completed." };
