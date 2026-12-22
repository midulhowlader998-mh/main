// ধাপ ৭০৬–৭১০ রং নিয়ন্ত্রণ: প্রতিটি ত্রুটির বাংলা ও ইংরেজি বার্তা।
export class ColorControlError extends Error {
  constructor(code, message, status = 400, details = undefined) {
    super(message); this.name = "ColorControlError"; this.code = code; this.status = status;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, message, status = 400, details) => {
  throw new ColorControlError(code, message, status, details);
};
export const ERROR_TEXT = Object.freeze({
  VALIDATION: { bn: "তথ্য ঠিকভাবে দিন।", en: "Please correct the submitted details." },
  FORBIDDEN_FIELD: { bn: "এই তথ্য পাঠানো যাবে না।", en: "This field must not be submitted." },
  FORBIDDEN: { bn: "এই কাজের অনুমতি নেই।", en: "You are not allowed to do this." },
  NOT_FOUND: { bn: "রঙের প্যালেট পাওয়া যায়নি।", en: "The colour palette was not found." },
  INVALID_PALETTE: { bn: "প্যালেটের তথ্য ঠিক নয়।", en: "The palette details are not valid." },
  INVALID_COLOR: { bn: "রং শুধু #rgb বা #rrggbb আকারে দিন; CSS বা অন্য লেখা চলবে না।", en: "Give colours only as #rgb or #rrggbb; CSS or other text is not allowed." },
  CONTRAST_FAILED: { bn: "বৈপরীত্য যথেষ্ট নয়; অপঠনযোগ্য রং সংরক্ষণ বা প্রকাশ হবে না।", en: "Contrast is not enough; unreadable colours cannot be saved or published." },
  COLORBLIND_ACK_REQUIRED: { bn: "রং-অন্ধ ব্যবহারকারীর জন্য সতর্কতা আছে; দেখে স্বীকার না করলে প্রকাশ বা প্রয়োগ হবে না।", en: "There are colour-vision warnings; publishing or applying needs explicit acknowledgement." },
  BRAND_SUBSET_ONLY: { bn: "প্রতিষ্ঠান শুধু ব্র্যান্ডের নির্দিষ্ট রং বদলাতে পারে; লেখা, পৃষ্ঠ, অবস্থা বা চার্টের রং নয়।", en: "A tenant may change only the named brand colours, not text, surface, status or chart colours." },
  DUPLICATE_SLUG: { bn: "এই প্যালেটের নাম আগেই নেওয়া হয়েছে।", en: "This palette slug is already taken." },
  REVISION_CONFLICT: { bn: "প্যালেট এর মধ্যে বদলে গেছে; নতুন করে পড়ে আবার চেষ্টা করুন।", en: "The palette changed meanwhile; reload and try again." },
  SELF_REVIEW: { bn: "নিজের প্যালেট নিজে পর্যালোচনা করা যাবে না।", en: "You cannot review your own palette." },
  REASON_REQUIRED: { bn: "কারণ লিখতে হবে।", en: "A reason is required." },
  INVALID_STATE: { bn: "প্যালেটের বর্তমান অবস্থায় এই কাজ করা যাবে না।", en: "This cannot be done in the palette's current state." },
  NOT_PUBLISHED: { bn: "পর্যালোচনায় অনুমোদিত ও প্রকাশিত প্যালেটই প্রয়োগ করা যাবে।", en: "Only a reviewed, approved and published palette can be applied." },
  PALETTE_YANKED: { bn: "এই প্যালেট প্রত্যাহার করা হয়েছে; মূল রঙে ফিরুন।", en: "This palette has been withdrawn; return to the default colours." },
  IDEMPOTENCY_CONFLICT: { bn: "একই অনুরোধ-চাবিতে ভিন্ন তথ্য এসেছে।", en: "The same request key arrived with different details." },
  NO_PREVIOUS_BRAND: { bn: "ফেরার মতো আগের ব্র্যান্ড-রং নেই।", en: "There are no previous brand colours to return to." },
  LIMIT_REACHED: { bn: "সীমা পূর্ণ হয়েছে।", en: "The limit has been reached." },
  MODULE_DISABLED: { bn: "রঙের নতুন লেখা বন্ধ আছে; প্রত্যাহার ও মূল রঙে ফেরা তবু চলবে।", en: "New colour writes are disabled; withdrawal and returning to default still work." },
});
export const errorMessages = (code) =>
  ERROR_TEXT[code] ?? { bn: "রঙের কাজটি করা যায়নি।", en: "The colour action could not be completed." };
