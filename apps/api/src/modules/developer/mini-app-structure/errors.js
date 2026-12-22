// ধাপ ৬০১–৬০৫ মিনি-অ্যাপ কাঠামো: প্রতিটি ত্রুটির বাংলা ও ইংরেজি বার্তা।
export class MiniAppStructureError extends Error {
  constructor(code, message, status = 400, details = undefined) {
    super(message); this.name = "MiniAppStructureError"; this.code = code; this.status = status;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, message, status = 400, details) => {
  throw new MiniAppStructureError(code, message, status, details);
};
export const ERROR_TEXT = Object.freeze({
  VALIDATION: { bn: "তথ্য ঠিকভাবে দিন।", en: "Please correct the submitted details." },
  FORBIDDEN_FIELD: { bn: "এই তথ্য পাঠানো যাবে না।", en: "This field must not be submitted." },
  FORBIDDEN: { bn: "এই কাজের অনুমতি নেই।", en: "You are not allowed to do this." },
  NOT_FOUND: { bn: "মিনি-অ্যাপ পাওয়া যায়নি।", en: "The mini-app was not found." },
  INVALID_MANIFEST: { bn: "মিনি-অ্যাপের ঘোষণাপত্র ঠিক নয়।", en: "The mini-app manifest is not valid." },
  CODE_NOT_ALLOWED: { bn: "মিনি-অ্যাপে কোড বা স্ক্রিপ্ট জমা দেওয়া যায় না; শুধু ঘোষণামূলক কাঠামো চলবে।", en: "Code or scripts cannot be submitted; only a declarative structure is allowed." },
  ORIGINALITY_REQUIRED: { bn: "নিজের মৌলিক কাজের ঘোষণা ছাড়া মিনি-অ্যাপ জমা হবে না।", en: "A mini-app cannot be submitted without an original-work declaration." },
  DUPLICATE_SLUG: { bn: "এই মিনি-অ্যাপের নাম আগেই নেওয়া হয়েছে।", en: "This mini-app slug is already taken." },
  VERSION_IMMUTABLE: { bn: "একই সংস্করণ আবার তৈরি করা যাবে না।", en: "The same version cannot be created again." },
  VERSION_NOT_NEWER: { bn: "নতুন সংস্করণ আগেরটির চেয়ে বড় হতে হবে।", en: "A new version must be greater than the previous one." },
  SELF_REVIEW: { bn: "নিজের মিনি-অ্যাপ নিজে পর্যালোচনা করা যাবে না।", en: "You cannot review your own mini-app." },
  REASON_REQUIRED: { bn: "কারণ লিখতে হবে।", en: "A reason is required." },
  COPY_REVIEW_REQUIRED: { bn: "কাঠামো-মিলের সন্দেহ থাকায় আগে নকল-যাচাই শেষ করতে হবে।", en: "A look-alike structure must clear copy review first." },
  INVALID_STATE: { bn: "মিনি-অ্যাপের বর্তমান অবস্থায় এই কাজ করা যাবে না।", en: "This cannot be done in the mini-app's current state." },
  NOT_PUBLISHED: { bn: "পর্যালোচনায় অনুমোদিত ও প্রকাশিত মিনি-অ্যাপই চালু করা যাবে।", en: "Only a reviewed, approved and published mini-app can be launched." },
  MINI_APP_YANKED: { bn: "এই মিনি-অ্যাপ প্রত্যাহার করা হয়েছে; চালু করা যাবে না।", en: "This mini-app has been withdrawn and cannot be launched." },
  RUNTIME_UNBOUND: { bn: "মিনি-অ্যাপ চালানোর ব্যবস্থা এখনো যুক্ত নয়, তাই চালু হয়নি।", en: "The mini-app runtime is not connected yet, so nothing was launched." },
  RUNTIME_FAILED: { bn: "মিনি-অ্যাপ চালু করা যায়নি; মূল প্ল্যাটফর্ম ঠিক আছে।", en: "The mini-app could not be launched; the main platform is unaffected." },
  PAYLOAD_TOO_LARGE: { bn: "পাঠানো ঘোষণাপত্র সীমার চেয়ে বড়।", en: "The submitted manifest is too large." },
  IDEMPOTENCY_CONFLICT: { bn: "একই অনুরোধ-চাবিতে ভিন্ন তথ্য এসেছে।", en: "The same request key arrived with different details." },
  LIMIT_REACHED: { bn: "সীমা পূর্ণ হয়েছে।", en: "The limit has been reached." },
  MODULE_DISABLED: { bn: "মিনি-অ্যাপের নতুন লেখা বন্ধ আছে; প্রত্যাহার তবু চলবে।", en: "New mini-app writes are disabled; withdrawal still works." },
});
export const errorMessages = (code) =>
  ERROR_TEXT[code] ?? { bn: "মিনি-অ্যাপের কাজটি করা যায়নি।", en: "The mini-app action could not be completed." };
