// Kill-switch errors (steps 191-195): stable code + HTTP status +
// bn/en message. Messages never carry the admin's internal reason,
// another tenant's override, secret material, or a port's raw error.
export const ERROR_HTTP = Object.freeze({
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  VALIDATION_FAILED: 400,
  NOT_FOUND: 404,
  FLAG_NOT_FOUND: 404,
  WORK_NOT_FOUND: 404,
  METHOD_NOT_ALLOWED: 405,
  SECURITY_FLAG_FORBIDDEN: 403,
  FEATURE_DISABLED: 503,
  TENANT_EXCEPTION_NOT_ALLOWED: 409,
  GLOBAL_DISABLED: 409,
  VERSION_CONFLICT: 409,
  FLAG_ALREADY_REGISTERED: 409,
  IDEMPOTENCY_CONFLICT: 409,
  HELD_QUEUE_FULL: 429,
  RATE_LIMITED: 429,
  AUDIT_NOT_CONFIGURED: 503,
  AUDIT_UNAVAILABLE: 503,
  INTERNAL: 500,
});

const MESSAGES = {
  UNAUTHENTICATED: ["প্রবেশ করুন", "sign in required"],
  FORBIDDEN: ["এই কাজের অনুমতি নেই", "not allowed for this role"],
  VALIDATION_FAILED: ["তথ্য ঠিক নয়", "invalid input"],
  NOT_FOUND: ["পাওয়া যায়নি", "not found"],
  FLAG_NOT_FOUND: ["এই সুইচটি নেই", "no such switch"],
  WORK_NOT_FOUND: ["চলমান কাজটি পাওয়া যায়নি", "in-flight work not found"],
  METHOD_NOT_ALLOWED: ["পদ্ধতি অনুমোদিত নয়", "method not allowed"],
  SECURITY_FLAG_FORBIDDEN: [
    "নিরাপত্তা যাচাইয়ের কোনো বন্ধ সুইচ থাকে না",
    "security checks can never be switched off"],
  FEATURE_DISABLED: [
    "এই সুবিধাটি সাময়িকভাবে বন্ধ আছে — পরে আবার চেষ্টা করুন",
    "this feature is temporarily switched off; try again later"],
  TENANT_EXCEPTION_NOT_ALLOWED: [
    "এই সুইচে ভাড়াটে অনুযায়ী ব্যতিক্রম চলে না",
    "this switch does not allow per-tenant exceptions"],
  GLOBAL_DISABLED: [
    "সুবিধাটি সবার জন্য বন্ধ — ভাড়াটে ব্যতিক্রমে খোলা যাবে না",
    "the feature is off for everyone; a tenant exception cannot reopen it"],
  VERSION_CONFLICT: [
    "সুইচের অবস্থা এর মধ্যে বদলে গেছে — তালিকা আবার দেখে সিদ্ধান্ত নিন",
    "the switch changed meanwhile; reload the list before deciding"],
  FLAG_ALREADY_REGISTERED: ["এই চাবির সুইচ আগেই আছে",
    "a switch with this key already exists"],
  IDEMPOTENCY_CONFLICT: [
    "একই চাবিতে ভিন্ন অনুরোধ পাঠানো হয়েছে",
    "the same idempotency key was used for a different request"],
  HELD_QUEUE_FULL: [
    "বন্ধ অবস্থায় অপেক্ষমাণ কাজের সারি পূর্ণ — কাজটি নেওয়া হয়নি",
    "the held-work queue is full; the job was not accepted"],
  RATE_LIMITED: ["অনেকবার চেষ্টা হয়েছে, পরে আবার করুন",
    "too many attempts; try again later"],
  AUDIT_NOT_CONFIGURED: ["অডিট ছাড়া সুইচ বদলানো যাবে না",
    "a switch cannot change without audit"],
  AUDIT_UNAVAILABLE: ["অডিট লেখা যায়নি — সুইচ বদলায়নি",
    "the audit record could not be written; the switch did not change"],
  INTERNAL: ["ভেতরের ত্রুটি", "internal error"],
};

export class KillSwitchError extends Error {
  constructor(code, details) {
    super(MESSAGES[code]?.[1] ?? code);
    this.name = "KillSwitchError";
    this.code = code;
    this.statusCode = ERROR_HTTP[code] ?? 500;
    if (details) this.details = details;
  }
}

export function fail(code, details) {
  throw new KillSwitchError(code, details);
}

export function errorMessages(code) {
  const [bn, en] = MESSAGES[code] ?? MESSAGES.INTERNAL;
  return { bn, en };
}
