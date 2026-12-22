// ধাপ ৭৫১–৭৫৫ প্রকাশ প্রক্রিয়া: সব ত্রুটি-বার্তা বাংলা ও
// ইংরেজি দুই ভাষায়। ভিতরের বিবরণ (অন্য ভাড়াটের অস্তিত্ব,
// প্রমাণ-পোর্টের ভিতরের অবস্থা) বার্তায় ফাঁস হয় না।
export class ReleaseProcessError extends Error {
  constructor(code, status = 400, details = undefined) {
    super(ERROR_TEXT[code]?.en
      ?? "Release request could not be completed.");
    this.name = "ReleaseProcessError";
    this.code = code; this.status = status;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, status = 400, details) => {
  throw new ReleaseProcessError(code, status, details);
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
  CANDIDATE_EXISTS: {
    bn: "এই পরিচয়ে প্রকাশ-প্রার্থী আগে থেকেই আছে।",
    en: "A release candidate with this id already exists." },
  VERSION_EXISTS: {
    bn: "এই সংস্করণ আগে থেকেই আছে; একই সংস্করণ দুবার প্রকাশ করা যায় না।",
    en: "This version already exists; the same version is never released twice." },
  ROLLBACK_VERSION_REQUIRED: {
    bn: "ফেরার সংস্করণ বাধ্যতামূলক এবং নতুন সংস্করণের চেয়ে ছোট হতে হবে; ফেরার পথ ছাড়া প্রকাশ হয় না।",
    en: "A rollback version smaller than the new version is mandatory; no release without a way back." },
  NOTES_REQUIRED: {
    bn: "প্রকাশ-নোট বাংলা ও ইংরেজি দুই ভাষাতেই বাধ্যতামূলক।",
    en: "Release notes in both Bangla and English are mandatory." },
  INVALID_STAGES: {
    bn: "প্রকাশের ধাপ ২ থেকে ৫টি শতাংশ হতে হবে, বাড়তে থাকা এবং শেষটি ১০০।",
    en: "Rollout stages must be 2 to 5 increasing percentages ending at 100." },
  MIGRATION_NOT_COMPATIBLE: {
    bn: "ডাটাবেস স্থানান্তর থাকলে পেছনের সংস্করণের সঙ্গে সামঞ্জস্য ঘোষণা বাধ্যতামূলক।",
    en: "A database migration must declare backward compatibility." },
  UNKNOWN_GATE: { bn: "এই যাচাই-দরজা চেনা নয়।",
    en: "This checklist gate is not known." },
  EVIDENCE_REF_REQUIRED: {
    bn: "প্রতিটি যাচাই-দরজায় প্রমাণের সূত্র বাধ্যতামূলক; সূত্র ছাড়া পাস হয় না।",
    en: "Every checklist gate requires an evidence reference; no pass without one." },
  GATE_SELF_ATTEST: {
    bn: "নিরাপত্তা ও লাইসেন্স দরজা প্রার্থীর নির্মাতা নিজে সত্যায়িত করতে পারেন না।",
    en: "The candidate creator cannot attest the security or licence gate." },
  CHECKLIST_INCOMPLETE: {
    bn: "সব যাচাই-দরজা পাস না হলে পর্যালোচনায় পাঠানো যায় না।",
    en: "The candidate cannot enter review until every checklist gate passes." },
  FOUR_EYES_REQUIRED: {
    bn: "চার-চোখ অনুমোদনে দুজন আলাদা অনুমোদনকারী লাগবে; নির্মাতা অনুমোদনকারী হতে পারেন না।",
    en: "Four-eyes approval needs two distinct approvers; the creator cannot approve." },
  APPROVAL_SLOT_TAKEN: {
    bn: "এই অনুমোদন-আসন আগেই পূর্ণ হয়েছে।",
    en: "This approval slot is already filled." },
  REASON_REQUIRED: {
    bn: "কারণের কোড বাধ্যতামূলক।",
    en: "A reason code is mandatory." },
  INVALID_STATE: {
    bn: "বর্তমান অবস্থায় এই কাজ করা যাবে না।",
    en: "This cannot be done in the current state." },
  LIMIT_REACHED: {
    bn: "এই ভাড়াটের প্রকাশ-প্রার্থীর সীমা পূর্ণ হয়েছে।",
    en: "The release candidate limit for this tenant has been reached." },
  IDEMPOTENCY_CONFLICT: {
    bn: "একই পুনরাবৃত্তি-চাবি ভিন্ন অনুরোধে ব্যবহার করা হয়েছে।",
    en: "The same idempotency key was used for a different request." },
  RATE_LIMITED: { bn: "অনুরোধের হার বেশি; একটু পরে চেষ্টা করুন।",
    en: "Too many requests; please try again shortly." },
  MODULE_DISABLED: {
    bn: "প্রকাশের নতুন লেখা বন্ধ আছে; বিরতি, থামানো, রোলব্যাক ও বাতিল তবু চলবে।",
    en: "New release writes are disabled; pause, halt, rollback and cancel still work." },
});
export const errorMessages = (code) =>
  ERROR_TEXT[code] ?? { bn: "প্রকাশ অনুরোধ সম্পন্ন করা যায়নি।",
    en: "Release request could not be completed." };
