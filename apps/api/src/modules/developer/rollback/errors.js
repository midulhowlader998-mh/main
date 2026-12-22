// ধাপ ৫৯১–৫৯৫ রোলব্যাক: সব ত্রুটি-বার্তা বাংলা ও ইংরেজি দুই ভাষায়।
// ভিতরের বিবরণ (অন্য ভাড়াটের অস্তিত্ব, পোর্টের ভিতরের অবস্থা)
// বার্তায় ফাঁস হয় না।
export class RollbackError extends Error {
  constructor(code, status = 400, details = undefined) {
    super(ERROR_TEXT[code]?.en ?? "Rollback request could not be completed.");
    this.name = "RollbackError"; this.code = code; this.status = status;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, status = 400, details) => {
  throw new RollbackError(code, status, details);
};
export const ERROR_TEXT = Object.freeze({
  VALIDATION: { bn: "তথ্য ঠিকভাবে দিন।", en: "Please correct the submitted details." },
  FORBIDDEN_FIELD: { bn: "এই তথ্য পাঠানো যাবে না।", en: "This field must not be submitted." },
  FORBIDDEN: { bn: "এই কাজের অনুমতি নেই।", en: "You are not allowed to do this." },
  NOT_FOUND: { bn: "চাওয়া তথ্য পাওয়া যায়নি।", en: "The requested item was not found." },
  INVALID_VERSION: { bn: "সংস্করণের আকার ঠিক নয়; বড়.মাঝারি.ছোট আকারে দিন।",
    en: "The version format is invalid; use major.minor.patch." },
  INVALID_FINGERPRINT: { bn: "বিষয়বস্তুর আঙুলের ছাপ ঠিক আকারে দিন।",
    en: "The content fingerprint format is invalid." },
  VERSION_EXISTS: { bn: "এই সংস্করণ আগে থেকেই আছে।",
    en: "This version already exists." },
  FINGERPRINT_CONFLICT: { bn: "একই সংস্করণে ভিন্ন বিষয়বস্তু বসানো যায় না।",
    en: "Different content cannot be placed under the same version." },
  INVALID_STATE: { bn: "বর্তমান অবস্থায় এই কাজ করা যাবে না।",
    en: "This cannot be done in the current state." },
  REASON_REQUIRED: { bn: "কারণ বাধ্যতামূলক।",
    en: "A reason is mandatory." },
  NO_ROLLBACK_TARGET: { bn: "ফিরে যাওয়ার মতো আগের প্রকাশিত সংস্করণ নেই।",
    en: "There is no earlier published version to roll back to." },
  TARGET_MISMATCH: { bn: "রোলব্যাক শুধু ঠিক আগের প্রকাশিত সংস্করণেই হয়।",
    en: "Rollback goes only to the immediately previous published version." },
  STALE_PREVIEW: { bn: "পূর্বরূপ পুরোনো হয়ে গেছে; আবার পূর্বরূপ দেখে চেষ্টা করুন।",
    en: "The preview is stale; preview again before retrying." },
  IDEMPOTENCY_CONFLICT: { bn: "একই পুনরাবৃত্তি-চাবি ভিন্ন অনুরোধে ব্যবহার করা যায় না।",
    en: "The same idempotency key cannot be reused for a different request." },
  ROLLBACK_IN_PROGRESS: { bn: "এই স্থাপনে রোলব্যাক চলমান আছে।",
    en: "A rollback is already in progress for this deployment." },
  DOWNGRADE_REQUIRES_ROLLBACK: { bn: "পুরোনো সংস্করণে নামতে হলে কারণসহ রোলব্যাক করতে হবে।",
    en: "Going to an older version requires a rollback with a reason." },
  PORT_UNBOUND: { bn: "স্থাপন সেবা যুক্ত নয়, তাই রোলব্যাক হয়নি।",
    en: "The deployment service is not connected, so no rollback happened." },
  DEPLOYMENT_FAILED: { bn: "স্থাপন বদল ব্যর্থ হয়েছে; আগের সংস্করণই চলমান আছে।",
    en: "The deployment switch failed; the previous version is still running." },
  MODULE_DISABLED: { bn: "নতুন লেখা বন্ধ আছে; রোলব্যাক তবু চলবে।",
    en: "New writes are disabled; rollback still works." },
});
export const errorMessages = (code) =>
  ERROR_TEXT[code] ?? { bn: "রোলব্যাক অনুরোধ সম্পন্ন করা যায়নি।",
    en: "Rollback request could not be completed." };
