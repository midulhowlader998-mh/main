// ধাপ ৫৮৬–৫৯০ সংস্করণ: সব ত্রুটি-বার্তা বাংলা ও ইংরেজি দুই ভাষায়।
// ভিতরের বিবরণ (অন্য ভাড়াটের অস্তিত্ব, পোর্টের ভিতরের অবস্থা)
// বার্তায় ফাঁস হয় না।
export class VersioningError extends Error {
  constructor(code, status = 400, details = undefined) {
    super(ERROR_TEXT[code]?.en ?? "Versioning request could not be completed.");
    this.name = "VersioningError"; this.code = code; this.status = status;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, status = 400, details) => {
  throw new VersioningError(code, status, details);
};
export const ERROR_TEXT = Object.freeze({
  VALIDATION: { bn: "তথ্য ঠিকভাবে দিন।", en: "Please correct the submitted details." },
  FORBIDDEN_FIELD: { bn: "এই তথ্য পাঠানো যাবে না।", en: "This field must not be submitted." },
  FORBIDDEN: { bn: "এই কাজের অনুমতি নেই।", en: "You are not allowed to do this." },
  NOT_FOUND: { bn: "চাওয়া তথ্য পাওয়া যায়নি।", en: "The requested item was not found." },
  INVALID_VERSION: { bn: "সংস্করণের আকার ঠিক নয়; বড়.মাঝারি.ছোট আকারে দিন।",
    en: "The version format is invalid; use major.minor.patch." },
  INVALID_RANGE: { bn: "সামঞ্জস্যের পরিসর ঠিক নয়।", en: "The compatibility range is invalid." },
  VERSION_EXISTS: { bn: "এই সংস্করণ আগে থেকেই আছে; একই সংখ্যা আবার প্রকাশ করা যায় না।",
    en: "This version already exists; a version number is never reused." },
  ARTIFACT_EXISTS: { bn: "এই পরিচয়ে পণ্য আগে থেকেই আছে।",
    en: "An artifact with this id already exists." },
  VERSION_NOT_NEWER: { bn: "নতুন সংস্করণ প্রকাশিত সর্বশেষ সংস্করণের চেয়ে বড় হতে হবে।",
    en: "A new version must be greater than the latest published version." },
  BREAKING_REQUIRES_MAJOR: { bn: "ভাঙন-পরিবর্তন হলে বড় সংস্করণ বাড়াতে হবে।",
    en: "A breaking change requires a major version bump." },
  MAJOR_REQUIRES_BREAKING: { bn: "বড় সংস্করণ বাড়ালে ভাঙন-পরিবর্তন ঘোষণা করতে হবে।",
    en: "A major version bump must declare a breaking change." },
  CHANGELOG_REQUIRED: { bn: "পরিবর্তন-তালিকা বাংলা ও ইংরেজি দুই ভাষাতেই বাধ্যতামূলক।",
    en: "A changelog in both Bangla and English is mandatory." },
  CAPABILITY_REVIEW_REQUIRED: { bn: "নতুন ক্ষমতা যোগ হয়েছে; পর্যালোচককে তা আলাদাভাবে নিশ্চিত করতে হবে।",
    en: "New capabilities were added; the reviewer must confirm them explicitly." },
  INVALID_CAPABILITY: { bn: "ক্ষমতার নাম ঠিক নয়।", en: "The capability name is invalid." },
  INVALID_STATE: { bn: "বর্তমান অবস্থায় এই কাজ করা যাবে না।",
    en: "This cannot be done in the current state." },
  SELF_REVIEW: { bn: "নিজের খসড়া নিজে অনুমোদন করা যায় না।",
    en: "You cannot approve your own draft." },
  YANK_REASON_REQUIRED: { bn: "প্রত্যাহারের কারণ বাধ্যতামূলক।",
    en: "A reason is mandatory when yanking a version." },
  NO_ROLLBACK_TARGET: { bn: "ফিরে যাওয়ার মতো আগের প্রকাশিত সংস্করণ নেই।",
    en: "There is no earlier published version to roll back to." },
  PORT_UNBOUND: { bn: "এই সেবা এখনো যুক্ত নয়, তাই উত্তর জানা যায়নি; হালনাগাদ নেই বলে ধরা হয়নি।",
    en: "This service is not connected yet, so the answer is unknown; it is not assumed up to date." },
  SIGNING_FAILED: { bn: "সই করা যায়নি, তাই প্রকাশ হয়নি।",
    en: "Signing failed, so nothing was published." },
  MODULE_DISABLED: { bn: "সংস্করণের নতুন লেখা বন্ধ আছে; প্রত্যাহার ও রোলব্যাক তবু চলবে।",
    en: "New versioning writes are disabled; yank and rollback still work." },
});
export const errorMessages = (code) =>
  ERROR_TEXT[code] ?? { bn: "সংস্করণ অনুরোধ সম্পন্ন করা যায়নি।",
    en: "Versioning request could not be completed." };
