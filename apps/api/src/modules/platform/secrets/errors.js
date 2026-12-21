// Secret-protection errors (steps 196-200): stable code + HTTP
// status + bn/en message. Messages are static text only — they never
// carry a secret value, a vault reference, a connection string, or a
// port's raw error text (which may embed any of those).
export const ERROR_HTTP = Object.freeze({
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  VALIDATION_FAILED: 400,
  SECRET_VALUE_IN_REQUEST: 400,
  VAULT_REF_ENVIRONMENT_MISMATCH: 400,
  NOT_FOUND: 404,
  SECRET_NOT_DECLARED: 404,
  METHOD_NOT_ALLOWED: 405,
  REFERENCE_EXISTS: 409,
  NO_NEW_VERSION: 409,
  ROTATION_ALREADY_RUNNING: 409,
  IDEMPOTENCY_CONFLICT: 409,
  ENVIRONMENT_KEY_REUSE: 409,
  OLD_VERSION_REJECTED: 409,
  CONSUMER_NOT_DECLARED: 403,
  RATE_LIMITED: 429,
  SECRET_NOT_CONFIGURED: 503,
  SECRET_MISSING: 503,
  VAULT_NOT_CONFIGURED: 503,
  VAULT_UNAVAILABLE: 503,
  CONSUMER_NOT_CONFIGURED: 503,
  AUDIT_NOT_CONFIGURED: 503,
  AUDIT_UNAVAILABLE: 503,
  INTERNAL: 500,
});

const MESSAGES = {
  UNAUTHENTICATED: ["প্রবেশ করুন", "sign in required"],
  FORBIDDEN: ["এই কাজের অনুমতি নেই", "not allowed for this role"],
  VALIDATION_FAILED: ["তথ্য ঠিক নয়", "invalid input"],
  SECRET_VALUE_IN_REQUEST: [
    "গোপন মান অনুরোধে পাঠানো যাবে না — মান শুধু ভান্ডারের পথে বসে",
    "secret values are never accepted in a request; place them in the vault"],
  VAULT_REF_ENVIRONMENT_MISMATCH: [
    "ভান্ডারের রেফারেন্স এই পরিবেশ/সেবা/নামের সঙ্গে মেলে না",
    "the vault reference does not match this environment, service and name"],
  NOT_FOUND: ["পাওয়া যায়নি", "not found"],
  SECRET_NOT_DECLARED: [
    "এই নামে কোনো গোপন চাবি ঘোষিত নেই",
    "no secret is declared under this name"],
  METHOD_NOT_ALLOWED: ["পদ্ধতি অনুমোদিত নয়", "method not allowed"],
  REFERENCE_EXISTS: [
    "এই চাবির রেফারেন্স এই পরিবেশে ইতিমধ্যে নিবন্ধিত",
    "a reference for this secret already exists in this environment"],
  NO_NEW_VERSION: [
    "ভান্ডারে নতুন সংস্করণ বসেনি — ঘূর্ণনের কিছু নেই",
    "no new version is present in the vault; nothing to rotate to"],
  ROTATION_ALREADY_RUNNING: [
    "এই চাবির ঘূর্ণন ইতিমধ্যে চলছে",
    "a rotation for this secret is already running"],
  IDEMPOTENCY_CONFLICT: [
    "একই চাবিতে ভিন্ন অনুরোধ পাঠানো হয়েছে",
    "the same idempotency key was used for a different request"],
  ENVIRONMENT_KEY_REUSE: [
    "একই মান অন্য পরিবেশেও বসানো আছে — ব্যবহার আটকানো হয়েছে",
    "the same value is installed in another environment; use is blocked"],
  OLD_VERSION_REJECTED: [
    "পুরোনো সংস্করণ আর গ্রহণযোগ্য নয়",
    "the old version is no longer accepted"],
  CONSUMER_NOT_DECLARED: [
    "এই মডিউল এই চাবির ঘোষিত ব্যবহারকারী নয়",
    "this module is not a declared consumer of this secret"],
  RATE_LIMITED: ["অনেকবার চেষ্টা হয়েছে, পরে আবার করুন",
    "too many attempts; try again later"],
  SECRET_NOT_CONFIGURED: [
    "এই চাবির ভান্ডার-রেফারেন্স নিবন্ধিত হয়নি — সুবিধা আটকানো",
    "no vault reference is registered for this secret; the feature is blocked"],
  SECRET_MISSING: [
    "ভান্ডারে এই চাবির মান নেই — সুবিধা আটকানো",
    "the vault holds no value for this secret; the feature is blocked"],
  VAULT_NOT_CONFIGURED: ["গোপন ভান্ডার এখনো চালু হয়নি",
    "the secret vault is not configured yet"],
  VAULT_UNAVAILABLE: [
    "গোপন ভান্ডারে পৌঁছানো যাচ্ছে না — সুবিধা আটকানো",
    "the secret vault is unavailable; the feature is blocked"],
  CONSUMER_NOT_CONFIGURED: [
    "ব্যবহারকারী মডিউলগুলোতে নতুন সংস্করণ পৌঁছানোর ব্যবস্থা চালু হয়নি",
    "consumer reload is not configured yet"],
  AUDIT_NOT_CONFIGURED: ["অডিট ছাড়া ঘূর্ণন চালানো যাবে না",
    "a rotation cannot run without audit"],
  AUDIT_UNAVAILABLE: ["অডিট লেখা যায়নি — ঘূর্ণন শুরু হয়নি",
    "the audit record could not be written; rotation not started"],
  INTERNAL: ["ভেতরের ত্রুটি", "internal error"],
};

export class SecretError extends Error {
  constructor(code, details) {
    super(MESSAGES[code]?.[1] ?? code);
    this.name = "SecretError";
    this.code = code;
    this.statusCode = ERROR_HTTP[code] ?? 500;
    if (details) this.details = details;
  }
}

export function fail(code, details) {
  throw new SecretError(code, details);
}

export function errorMessages(code) {
  const [bn, en] = MESSAGES[code] ?? MESSAGES.INTERNAL;
  return { bn, en };
}
