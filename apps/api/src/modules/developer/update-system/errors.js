// ধাপ ৬৯১–৬৯৫ আপডেট ব্যবস্থা: সব ত্রুটি-বার্তা বাংলা ও
// ইংরেজি দুই ভাষায়। ভিতরের বিবরণ (অন্য ভাড়াটের অস্তিত্ব,
// পোর্টের ভিতরের অবস্থা) বার্তায় ফাঁস হয় না।
export class UpdateSystemError extends Error {
  constructor(code, status = 400, details = undefined) {
    super(ERROR_TEXT[code]?.en
      ?? "Update request could not be completed.");
    this.name = "UpdateSystemError";
    this.code = code; this.status = status;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, status = 400, details) => {
  throw new UpdateSystemError(code, status, details);
};
export const ERROR_TEXT = Object.freeze({
  VALIDATION: { bn: "তথ্য ঠিকভাবে দিন।",
    en: "Please correct the submitted details." },
  FORBIDDEN_FIELD: { bn: "এই তথ্য পাঠানো যাবে না।",
    en: "This field must not be submitted." },
  FORBIDDEN: { bn: "এই কাজের অনুমতি নেই।",
    en: "You are not allowed to do this." },
  NOT_FOUND: { bn: "চাওয়া তথ্য পাওয়া যায়নি।",
    en: "The requested item was not found." },
  INVALID_VERSION: {
    bn: "সংস্করণের আকার ঠিক নয়; বড়.মাঝারি.ছোট আকারে দিন।",
    en: "The version format is invalid; use major.minor.patch." },
  RELEASE_EXISTS: {
    bn: "এই পরিচয়ে রিলিজ আগে থেকেই আছে।",
    en: "A release with this id already exists." },
  VERSION_EXISTS: {
    bn: "এই পণ্যের এই সংস্করণ আগে থেকেই আছে; একই সংখ্যা আবার ব্যবহার করা যায় না।",
    en: "This version already exists for the artifact; a version number is never reused." },
  ROLLBACK_VERSION_REQUIRED: {
    bn: "ফেরার সংস্করণ বাধ্যতামূলক এবং নতুন সংস্করণের চেয়ে ছোট হতে হবে; ফেরার পথ ছাড়া আপডেট হয় না।",
    en: "A rollback version smaller than the new version is mandatory; no update without a way back." },
  CHANGELOG_REQUIRED: {
    bn: "পরিবর্তন-তালিকা বাংলা ও ইংরেজি দুই ভাষাতেই বাধ্যতামূলক।",
    en: "A changelog in both Bangla and English is mandatory." },
  BREAKING_REQUIRES_MAJOR: {
    bn: "ভাঙন-পরিবর্তন হলে বড় সংস্করণ বাড়াতে হবে।",
    en: "A breaking change requires a major version bump." },
  MAJOR_REQUIRES_BREAKING: {
    bn: "বড় সংস্করণ বাড়ালে ভাঙন-পরিবর্তন ঘোষণা করতে হবে।",
    en: "A major version bump must declare a breaking change." },
  INVALID_STAGES: {
    bn: "প্রকাশের ধাপ ২ থেকে ৫টি শতাংশ হতে হবে, বাড়তে থাকা এবং শেষটি ১০০।",
    en: "Rollout stages must be 2 to 5 increasing percentages ending at 100." },
  MANDATORY_REASON_REQUIRED: {
    bn: "বাধ্যতামূলক নিরাপত্তা আপডেটে কারণের কোড বাধ্যতামূলক।",
    en: "A mandatory security update requires a reason code." },
  MANDATORY_CONFIRM_REQUIRED: {
    bn: "বাধ্যতামূলক নিরাপত্তা আপডেট পর্যালোচককে আলাদাভাবে নিশ্চিত করতে হবে।",
    en: "The reviewer must explicitly confirm a mandatory security update." },
  MANDATORY_REQUIRES_STABLE: {
    bn: "বাধ্যতামূলক নিরাপত্তা আপডেট স্থিতিশীল চ্যানেলেই হতে হবে।",
    en: "A mandatory security update must use the stable channel." },
  HALT_REASON_REQUIRED: {
    bn: "প্রকাশ থামানোর কারণের কোড বাধ্যতামূলক।",
    en: "A reason code is mandatory when halting a rollout." },
  INVALID_STATE: {
    bn: "বর্তমান অবস্থায় এই কাজ করা যাবে না।",
    en: "This cannot be done in the current state." },
  SELF_REVIEW: {
    bn: "নিজের রিলিজ নিজে অনুমোদন করা যায় না।",
    en: "You cannot approve your own release." },
  LIMIT_REACHED: {
    bn: "এই ভাড়াটের রিলিজের সীমা পূর্ণ হয়েছে।",
    en: "The release limit for this tenant has been reached." },
  IDEMPOTENCY_CONFLICT: {
    bn: "একই পুনরাবৃত্তি-চাবি ভিন্ন অনুরোধে ব্যবহার করা হয়েছে।",
    en: "The same idempotency key was used for a different request." },
  MODULE_DISABLED: {
    bn: "আপডেটের নতুন লেখা বন্ধ আছে; বিরতি, থামানো, রোলব্যাক ও যাচাই তবু চলবে।",
    en: "New update writes are disabled; pause, halt, rollback and checks still work." },
});
export const errorMessages = (code) =>
  ERROR_TEXT[code] ?? { bn: "আপডেট অনুরোধ সম্পন্ন করা যায়নি।",
    en: "Update request could not be completed." };
