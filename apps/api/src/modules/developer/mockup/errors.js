// ধাপ ৭২১–৭২৫ খসড়া ছবি: প্রতিটি ত্রুটির বাংলা ও ইংরেজি বার্তা।
export class MockupError extends Error {
  constructor(code, message, status = 400, details = undefined) {
    super(message); this.name = "MockupError"; this.code = code; this.status = status;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, message, status = 400, details) => {
  throw new MockupError(code, message, status, details);
};
export const ERROR_TEXT = Object.freeze({
  VALIDATION: { bn: "তথ্য ঠিকভাবে দিন।", en: "Please correct the submitted details." },
  FORBIDDEN_FIELD: { bn: "এই তথ্য পাঠানো যাবে না।", en: "This field must not be submitted." },
  FORBIDDEN: { bn: "এই কাজের অনুমতি নেই।", en: "You are not allowed to do this." },
  NOT_FOUND: { bn: "খসড়া ছবি পাওয়া যায়নি।", en: "The mockup was not found." },
  INVALID_SPEC: { bn: "খসড়ার ঘোষণা ঠিক নয়।", en: "The mockup specification is not valid." },
  DECLARATIVE_ONLY: { bn: "খসড়ায় শুধু ঘোষণামূলক পর্দা ও উপাদান চলবে; কোড, স্ক্রিপ্ট, ছবি বা বাইরের ঠিকানা চলবে না।", en: "Mockups are declarative screens and components only; code, scripts, images or external addresses are not allowed." },
  DUPLICATE_SLUG: { bn: "এই খসড়ার নাম এই ভাড়াটেতে আগেই নেওয়া হয়েছে।", en: "This mockup slug is already taken in this tenant." },
  VERSION_IMMUTABLE: { bn: "একই সংস্করণ আবার জমা দেওয়া যাবে না; অনুমোদিত সংস্করণ বদলানো যায় না।", en: "The same version cannot be submitted again; an approved version cannot be changed." },
  VERSION_NOT_NEWER: { bn: "নতুন সংস্করণ আগেরটির চেয়ে বড় হতে হবে।", en: "A new version must be greater than the previous one." },
  SELF_REVIEW: { bn: "নিজের খসড়া নিজে অনুমোদন করা যাবে না।", en: "You cannot approve your own mockup." },
  REASON_REQUIRED: { bn: "কারণ লিখতে হবে।", en: "A reason is required." },
  INVALID_STATE: { bn: "খসড়ার বর্তমান অবস্থায় এই কাজ করা যাবে না।", en: "This cannot be done in the mockup's current state." },
  COMMENTS_UNRESOLVED: { bn: "অসমাধান মন্তব্য থাকলে অনুমোদন হবে না; আগে সমাধান করুন।", en: "Approval is blocked while comments are unresolved; resolve them first." },
  MOCKUP_NOT_APPROVED: { bn: "অনুমোদিত খসড়া ছাড়া বাস্তবায়ন শুরু করা যাবে না।", en: "Implementation cannot start without an approved mockup." },
  REQUIREMENTS_CHANGED: { bn: "অনুমোদনের পর নতুন সংস্করণ এসেছে; সেটির অনুমোদন ছাড়া বাস্তবায়ন শুরু করা যাবে না।", en: "A newer version exists after approval; implementation cannot start until it is approved." },
  IMAGE_PORT_UNBOUND: { bn: "ছবি তোলা বা আপলোডের ব্যবস্থা এখনো যুক্ত নয়; কোনো ছবি তৈরি বা সংরক্ষণ হয়নি, ভুয়া স্ক্রিনশট দেওয়া হয় না।", en: "Image capture or upload is not connected yet; no image was created or stored, and no fake screenshot is provided." },
  IDEMPOTENCY_CONFLICT: { bn: "একই অনুরোধ-চাবিতে ভিন্ন তথ্য এসেছে।", en: "The same request key arrived with different details." },
  LIMIT_REACHED: { bn: "সীমা পূর্ণ হয়েছে।", en: "The limit has been reached." },
  MODULE_DISABLED: { bn: "খসড়ার নতুন লেখা বন্ধ আছে; সংরক্ষণাগার, প্রত্যাখ্যান ও নিজের মন্তব্য সরানো তবু চলবে।", en: "New mockup writes are disabled; archiving, rejection and removing your own comment still work." },
});
export const errorMessages = (code) =>
  ERROR_TEXT[code] ?? { bn: "খসড়ার কাজটি করা যায়নি।", en: "The mockup action could not be completed." };
