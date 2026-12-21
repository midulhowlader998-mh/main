// Identity-verification errors (steps 201-205): stable code + HTTP
// status + bn/en message. Messages never carry document references,
// checksums in full, provider payloads, or a port's raw error text.
export const ERROR_HTTP = Object.freeze({
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  VALIDATION_FAILED: 400,
  NOT_FOUND: 404,
  CASE_NOT_FOUND: 404,
  DOCUMENT_NOT_FOUND: 404,
  METHOD_NOT_ALLOWED: 405,
  DUPLICATE_ACTIVE_CASE: 409,
  IDEMPOTENCY_CONFLICT: 409,
  VERSION_CONFLICT: 409,
  CASE_ALREADY_DECIDED: 409,
  CASE_LOCKED: 409,
  CASE_EXPIRED: 409,
  CASE_NOT_RESUBMITTABLE: 409,
  SELF_REVIEW_FORBIDDEN: 409,
  REASON_REQUIRED: 400,
  DOCUMENTS_INCOMPLETE: 400,
  DOCUMENT_TOO_LARGE: 413,
  DOCUMENT_TYPE_NOT_ALLOWED: 415,
  DOCUMENT_CONTENT_MISMATCH: 415,
  ACCOUNT_CLOSED: 409,
  RATE_LIMITED: 429,
  KYC_PROVIDER_NOT_CONFIGURED: 503,
  KYC_PROVIDER_UNAVAILABLE: 503,
  ACCOUNT_CHECK_NOT_CONFIGURED: 503,
  FILE_ACCESS_NOT_CONFIGURED: 503,
  AUDIT_NOT_CONFIGURED: 503,
  AUDIT_UNAVAILABLE: 503,
  INTERNAL: 500,
});

const MESSAGES = {
  UNAUTHENTICATED: ["প্রবেশ করুন", "sign in required"],
  FORBIDDEN: ["এই কাজের অনুমতি নেই", "not allowed for this role"],
  VALIDATION_FAILED: ["তথ্য ঠিক নয়", "invalid input"],
  NOT_FOUND: ["পাওয়া যায়নি", "not found"],
  CASE_NOT_FOUND: ["যাচাইয়ের আবেদন পাওয়া যায়নি",
    "verification case not found"],
  DOCUMENT_NOT_FOUND: ["নথি পাওয়া যায়নি", "document not found"],
  METHOD_NOT_ALLOWED: ["পদ্ধতি অনুমোদিত নয়", "method not allowed"],
  DUPLICATE_ACTIVE_CASE: [
    "এই পরিচয়ের জন্য একটি আবেদন ইতিমধ্যে চলমান আছে",
    "an active verification case already exists for this identity"],
  IDEMPOTENCY_CONFLICT: [
    "একই চাবিতে ভিন্ন অনুরোধ পাঠানো হয়েছে",
    "the same idempotency key was used for a different request"],
  VERSION_CONFLICT: [
    "আবেদনটি এরই মধ্যে বদলে গেছে — নতুন অবস্থা দেখে আবার করুন",
    "the case changed meanwhile; reload and retry"],
  CASE_ALREADY_DECIDED: [
    "এই আবেদনের সিদ্ধান্ত ইতিমধ্যে হয়ে গেছে",
    "this case has already been decided"],
  CASE_LOCKED: [
    "সিদ্ধান্ত হয়ে যাওয়া আবেদনে নথি বদলানো যাবে না",
    "documents cannot change after a decision"],
  CASE_EXPIRED: ["আবেদনটির মেয়াদ শেষ — নতুন আবেদন করুন",
    "the case expired; submit a new one"],
  CASE_NOT_RESUBMITTABLE: [
    "শুধু প্রত্যাখ্যাত আবেদন সংশোধন করে আবার জমা দেওয়া যায়",
    "only a rejected case can be corrected and resubmitted"],
  SELF_REVIEW_FORBIDDEN: [
    "নিজের আবেদন নিজে যাচাই করা যাবে না",
    "you cannot review your own verification case"],
  REASON_REQUIRED: [
    "প্রত্যাখ্যানের কারণ বাংলা ও ইংরেজিতে দিতে হবে",
    "a rejection reason is required"],
  DOCUMENTS_INCOMPLETE: [
    "প্রয়োজনীয় সব নথি দেওয়া হয়নি",
    "required documents are missing"],
  DOCUMENT_TOO_LARGE: ["নথির ফাইল অনেক বড়",
    "the document file is too large"],
  DOCUMENT_TYPE_NOT_ALLOWED: [
    "এই ধরনের ফাইল নথি হিসেবে চলবে না",
    "this file type is not accepted as a document"],
  DOCUMENT_CONTENT_MISMATCH: [
    "ফাইলের ভেতরের বিষয়বস্তু ঘোষিত ধরনের সঙ্গে মেলে না",
    "the file content does not match its declared type"],
  ACCOUNT_CLOSED: [
    "অ্যাকাউন্টটি বন্ধ — এই আবেদন এগোবে না",
    "the account is closed; this case cannot proceed"],
  RATE_LIMITED: ["অনেকবার চেষ্টা হয়েছে, পরে আবার করুন",
    "too many attempts; try again later"],
  KYC_PROVIDER_NOT_CONFIGURED: [
    "স্বয়ংক্রিয় KYC যাচাই এখনো চালু হয়নি — যাচাইকারীর সিদ্ধান্তই পথ",
    "automated KYC is not configured; reviewer decision is the path"],
  KYC_PROVIDER_UNAVAILABLE: [
    "KYC সেবা এখন পাওয়া যাচ্ছে না — আবেদন অপরিবর্তিত আছে",
    "the KYC provider is unavailable; the case is unchanged"],
  ACCOUNT_CHECK_NOT_CONFIGURED: [
    "অ্যাকাউন্ট যাচাইয়ের ব্যবস্থা এখনো চালু হয়নি",
    "account status checking is not configured yet"],
  FILE_ACCESS_NOT_CONFIGURED: [
    "নথি দেখার ব্যবস্থা এখনো চালু হয়নি",
    "document viewing is not configured yet"],
  AUDIT_NOT_CONFIGURED: ["অডিট ছাড়া পরিচয় যাচাই চলবে না",
    "identity verification cannot run without audit"],
  AUDIT_UNAVAILABLE: [
    "অডিট লেখা যায়নি — কাজটি হয়নি",
    "the audit record could not be written; nothing was changed"],
  INTERNAL: ["ভেতরের ত্রুটি", "internal error"],
};

export class VerificationError extends Error {
  constructor(code, details) {
    super(MESSAGES[code]?.[1] ?? code);
    this.name = "VerificationError";
    this.code = code;
    this.statusCode = ERROR_HTTP[code] ?? 500;
    if (details) this.details = details;
  }
}

export function fail(code, details) {
  throw new VerificationError(code, details);
}

export function errorMessages(code) {
  const [bn, en] = MESSAGES[code] ?? MESSAGES.INTERNAL;
  return { bn, en };
}
