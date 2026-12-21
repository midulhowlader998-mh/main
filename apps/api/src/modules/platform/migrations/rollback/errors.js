// Down-migration errors (steps 186-190): stable code + HTTP status +
// bn/en message. Messages never carry row data, SQL, connection
// strings, secret material, or a port's raw error text.
export const ERROR_HTTP = Object.freeze({
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  VALIDATION_FAILED: 400,
  NOT_FOUND: 404,
  PLAN_NOT_FOUND: 404,
  BACKUP_NOT_FOUND: 404,
  METHOD_NOT_ALLOWED: 405,
  PLAN_BLOCKED: 409,
  ORDER_VIOLATION: 409,
  TARGET_NOT_APPLIED: 409,
  NOTHING_TO_ROLLBACK: 409,
  BACKUP_REQUIRED: 409,
  BACKUP_NOT_VERIFIED: 409,
  BACKUP_VERSION_MISMATCH: 409,
  DRILL_REQUIRED: 409,
  DATA_LOSS_NOT_ACKNOWLEDGED: 409,
  APPROVAL_INVALID: 409,
  SELF_APPROVAL_FORBIDDEN: 409,
  PLAN_ALREADY_EXECUTED: 409,
  ROLLBACK_ALREADY_RUNNING: 409,
  IDEMPOTENCY_CONFLICT: 409,
  ENVIRONMENT_NOT_ISOLATED: 400,
  RATE_LIMITED: 429,
  BACKUP_NOT_CONFIGURED: 503,
  DRILL_NOT_CONFIGURED: 503,
  EXECUTOR_NOT_CONFIGURED: 503,
  APPROVAL_NOT_CONFIGURED: 503,
  AUDIT_NOT_CONFIGURED: 503,
  AUDIT_UNAVAILABLE: 503,
  INTERNAL: 500,
});

const MESSAGES = {
  UNAUTHENTICATED: ["প্রবেশ করুন", "sign in required"],
  FORBIDDEN: ["এই কাজের অনুমতি নেই", "not allowed for this role"],
  VALIDATION_FAILED: ["তথ্য ঠিক নয়", "invalid input"],
  NOT_FOUND: ["পাওয়া যায়নি", "not found"],
  PLAN_NOT_FOUND: ["ফেরতের পরিকল্পনা পাওয়া যায়নি", "rollback plan not found"],
  BACKUP_NOT_FOUND: ["ব্যাকআপ পাওয়া যায়নি", "backup artifact not found"],
  METHOD_NOT_ALLOWED: ["পদ্ধতি অনুমোদিত নয়", "method not allowed"],
  PLAN_BLOCKED: [
    "উল্টো পথের বাধা আছে — পরিকল্পনা আটকানো হয়েছে",
    "the rollback plan is blocked; see blockers"],
  ORDER_VIOLATION: [
    "মাইগ্রেশন শুধু উল্টো ক্রমে, ওপর থেকে একে একে ফেরত যাবে",
    "migrations roll back only in reverse order, from the top"],
  TARGET_NOT_APPLIED: [
    "যে সংস্করণে ফিরতে চান তা প্রয়োগই হয়নি",
    "the target version was never applied"],
  NOTHING_TO_ROLLBACK: ["ফেরত যাওয়ার কিছু নেই", "nothing to roll back"],
  BACKUP_REQUIRED: [
    "তথ্য হারানোর ঝুঁকি আছে — যাচাই-পাস ব্যাকআপ ছাড়া ফেরত নয়",
    "data may be lost; a verified backup is required first"],
  BACKUP_NOT_VERIFIED: ["এই ব্যাকআপের যাচাই পাস করেনি",
    "this backup has not passed verification"],
  BACKUP_VERSION_MISMATCH: [
    "ব্যাকআপটি বর্তমান সংস্করণের নয়",
    "the backup was not taken at the current migration version"],
  DRILL_REQUIRED: [
    "মহড়ায় ফেরত যাচাই পাস ছাড়া আসল ফেরত নয়",
    "a passed rollback drill on a copy is required first"],
  DATA_LOSS_NOT_ACKNOWLEDGED: [
    "কোন তথ্য হারাবে তা মেনে নেওয়া হয়নি",
    "the declared data loss has not been acknowledged"],
  APPROVAL_INVALID: ["অনুমোদনটি এই পরিকল্পনার জন্য বৈধ নয়",
    "the approval is not valid for this plan"],
  SELF_APPROVAL_FORBIDDEN: [
    "নিজের ফেরত নিজে অনুমোদন করা যায় না",
    "you cannot approve your own rollback"],
  PLAN_ALREADY_EXECUTED: [
    "এই পরিকল্পনা ইতিমধ্যে চালানো হয়েছে — নতুন অবস্থা থেকে নতুন পরিকল্পনা করুন",
    "this plan already ran; make a new plan from the actual state"],
  ROLLBACK_ALREADY_RUNNING: ["একটি ফেরত ইতিমধ্যে চলছে",
    "a rollback is already running"],
  IDEMPOTENCY_CONFLICT: [
    "একই চাবিতে ভিন্ন অনুরোধ পাঠানো হয়েছে",
    "the same idempotency key was used for a different request"],
  ENVIRONMENT_NOT_ISOLATED: [
    "মহড়া শুধু অনুলিপি (copy-/drill-) পরিবেশে চলবে, চলমান তথ্যে নয়",
    "a drill may only run on a copy, never on production data"],
  RATE_LIMITED: ["অনেকবার চেষ্টা হয়েছে, পরে আবার করুন",
    "too many attempts; try again later"],
  BACKUP_NOT_CONFIGURED: ["ব্যাকআপ যাচাইয়ের ব্যবস্থা এখনো চালু হয়নি",
    "backup verification is not configured yet"],
  DRILL_NOT_CONFIGURED: ["মহড়ার অনুলিপি পরিবেশ এখনো চালু হয়নি",
    "the drill copy environment is not configured yet"],
  EXECUTOR_NOT_CONFIGURED: ["ফেরত প্রয়োগের ব্যবস্থা এখনো চালু হয়নি",
    "the rollback executor is not configured yet"],
  APPROVAL_NOT_CONFIGURED: ["অনুমোদন যাচাইয়ের ব্যবস্থা এখনো চালু হয়নি",
    "approval verification is not configured yet"],
  AUDIT_NOT_CONFIGURED: ["অডিট ছাড়া ফেরত চালানো যাবে না",
    "a rollback cannot run without audit"],
  AUDIT_UNAVAILABLE: ["অডিট লেখা যায়নি — ফেরত শুরু হয়নি",
    "the audit record could not be written; rollback not started"],
  INTERNAL: ["ভেতরের ত্রুটি", "internal error"],
};

export class RollbackError extends Error {
  constructor(code, details) {
    super(MESSAGES[code]?.[1] ?? code);
    this.name = "RollbackError";
    this.code = code;
    this.statusCode = ERROR_HTTP[code] ?? 500;
    if (details) this.details = details;
  }
}

export function fail(code, details) {
  throw new RollbackError(code, details);
}

export function errorMessages(code) {
  const [bn, en] = MESSAGES[code] ?? MESSAGES.INTERNAL;
  return { bn, en };
}
