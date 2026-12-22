// ধাপ ৮৭৬–৮৮০ ছাঁচ ভান্ডার: প্রতিটি ত্রুটির বাংলা ও ইংরেজি বার্তা।
// কোনো বার্তায় সময়ের প্রতিশ্রুতি নেই।
export class TemplateLibraryError extends Error {
  constructor(code, status = 400, details = undefined) {
    super(code); this.name = "TemplateLibraryError";
    this.code = code; this.status = status;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, status = 400, details) => {
  throw new TemplateLibraryError(code, status, details);
};
export const ERROR_TEXT = Object.freeze({
  VALIDATION: { bn: "তথ্য ঠিকভাবে দিন।", en: "Please correct the submitted details." },
  FORBIDDEN_FIELD: { bn: "এই তথ্য পাঠানো যাবে না।", en: "This field must not be submitted." },
  FORBIDDEN: { bn: "এই কাজের অনুমতি নেই; কর্মী-অনুমতি বাঁধা না থাকলে কর্মী কাজ চলে না।", en: "You are not allowed to do this; staff actions need a bound staff grant." },
  NOT_FOUND: { bn: "ছাঁচ বা বসানো অনুলিপিটি পাওয়া যায়নি।", en: "The template or installation was not found." },
  INVALID_STATE: { bn: "বর্তমান অবস্থায় এই কাজ করা যাবে না।", en: "This cannot be done in the current state." },
  TEMPLATE_UNSAFE: { bn: "ছাঁচে স্ক্রিপ্ট, বাইরের লিংক বা অনিরাপদ অংশ রাখা যাবে না।", en: "Templates must not contain scripts, external links or unsafe parts." },
  LICENCE_REQUIRED: { bn: "ছাঁচ ও প্রতিটি সম্পদের অনুমতিপত্রের তথ্য ও নিজস্ব কাজের ঘোষণা লাগবে।", en: "Licence details for the template and every asset, plus an original-work declaration, are required." },
  REVIEW_CHECKS_REQUIRED: { bn: "প্রকাশের আগে মৌলিকত্ব, অনুমতিপত্র ও সম্পদ-নিরাপত্তা যাচাই সম্পন্ন বলে চিহ্নিত করতে হবে।", en: "Originality, licence and asset-safety checks must be marked complete before publishing." },
  ASSET_VERIFICATION_UNBOUND: { bn: "সম্পদ যাচাইয়ের ব্যবস্থা সংযুক্ত নয়, তাই ছাঁচ প্রকাশ করা যায়নি।", en: "Asset verification is not connected, so the template could not be published." },
  ASSET_INVALID: { bn: "কোনো সম্পদ যাচাইয়ে মেলেনি; ছাঁচ প্রকাশ করা হয়নি।", en: "An asset did not pass verification; the template was not published." },
  ENTITLEMENT_UNBOUND: { bn: "অধিকার যাচাইয়ের ব্যবস্থা সংযুক্ত নয়, তাই বসানো সম্পন্ন হয়নি।", en: "Entitlement checking is not connected, so installation did not complete." },
  ENTITLEMENT_DENIED: { bn: "এই ছাঁচ ব্যবহারের অধিকার পাওয়া যায়নি।", en: "Entitlement to use this template was not granted." },
  STORAGE_UNBOUND: { bn: "সম্পদ সংরক্ষণের ব্যবস্থা সংযুক্ত নয়, তাই বসানো সম্পন্ন হয়নি।", en: "Asset storage is not connected, so installation did not complete." },
  APPLY_FAILED: { bn: "অনুলিপি সাইটে বসানো যাচাই করা যায়নি; আগের অবস্থাই আছে।", en: "Applying the copy to the site could not be verified; the previous state remains." },
  TEMPLATE_NOT_PUBLISHED: { bn: "ছাঁচটি ভান্ডারে প্রকাশিত নয়, তাই বসানো যাবে না।", en: "The template is not published in the library, so it cannot be installed." },
  NO_UPDATE: { bn: "বসানো অনুলিপির চেয়ে নতুন প্রকাশিত সংস্করণ নেই।", en: "There is no published version newer than the installed copy." },
  INSTALL_CONFLICT: { bn: "একই অনুরোধ-চাবি ভিন্ন বিবরণ নিয়ে আগেই ব্যবহৃত হয়েছে।", en: "The same request key was already used with different details." },
  REVISION_CONFLICT: { bn: "একই সঙ্গে অন্য কেউ বদলেছেন; সর্বশেষ রূপ দেখে আবার চেষ্টা করুন।", en: "Someone else changed this at the same time; reload and retry." },
  LIMIT_REACHED: { bn: "সীমা পূর্ণ হয়েছে।", en: "The limit has been reached." },
  MODULE_DISABLED: { bn: "ছাঁচ জমা, প্রকাশ ও বসানো বন্ধ আছে; প্রত্যাহার তবু চলবে।", en: "Template submission, publishing and installation are disabled; revoking still works." },
  REASON_REQUIRED: { bn: "কারণ লিখতে হবে।", en: "A reason is required." },
});
export const errorMessages = (code) =>
  ERROR_TEXT[code] ?? { bn: "ছাঁচ ভান্ডারের কাজটি করা যায়নি।", en: "The template library action could not be completed." };
