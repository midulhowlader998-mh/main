// Restore-drill errors (steps 156-160): stable code + HTTP status +
// bn/en message. Messages never carry row data, connection strings,
// secret material, or a port's raw error text.
export const ERROR_HTTP = Object.freeze({
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  VALIDATION_FAILED: 400,
  ENVIRONMENT_NOT_ISOLATED: 400,
  NOT_FOUND: 404,
  BACKUP_NOT_FOUND: 404,
  METHOD_NOT_ALLOWED: 405,
  BACKUP_NOT_VERIFIED: 409,
  BACKUP_MANIFEST_INCOMPLETE: 409,
  BACKUP_CONTAINS_SECRETS: 409,
  DRILL_ALREADY_RUNNING: 409,
  RATE_LIMITED: 429,
  RESTORE_NOT_CONFIGURED: 503,
  INTERNAL: 500,
});

const MESSAGES = {
  UNAUTHENTICATED: ["প্রবেশ করুন", "sign in required"],
  FORBIDDEN: ["এই কাজের অনুমতি নেই", "not allowed for this role"],
  VALIDATION_FAILED: ["তথ্য ঠিক নয়", "invalid input"],
  ENVIRONMENT_NOT_ISOLATED: [
    "মহড়া শুধু আলাদা drill- পরিবেশে চলবে, চলমান পরিবেশে নয়",
    "a drill may only run in an isolated drill- environment, never production"],
  NOT_FOUND: ["পাওয়া যায়নি", "not found"],
  BACKUP_NOT_FOUND: ["ব্যাকআপ পাওয়া যায়নি", "backup artifact not found"],
  METHOD_NOT_ALLOWED: ["পদ্ধতি অনুমোদিত নয়", "method not allowed"],
  BACKUP_NOT_VERIFIED: ["এই ব্যাকআপের অখণ্ডতা যাচাই পাস করেনি",
    "this backup has not passed integrity verification"],
  BACKUP_MANIFEST_INCOMPLETE: ["ব্যাকআপের গণনার তালিকা অসম্পূর্ণ",
    "the backup manifest has no complete count list"],
  BACKUP_CONTAINS_SECRETS: ["ব্যাকআপের সঙ্গে গোপন চাবি থাকা চলবে না",
    "a backup containing secret keys cannot be used for a drill"],
  DRILL_ALREADY_RUNNING: ["এই পরিবেশে একটি মহড়া ইতিমধ্যে চলছে",
    "a drill is already running in this environment"],
  RATE_LIMITED: ["অনেকবার মহড়া চালানো হয়েছে, পরে আবার করুন",
    "too many drills; try again later"],
  RESTORE_NOT_CONFIGURED: ["পুনরুদ্ধারের আলাদা পরিবেশ এখনো চালু হয়নি",
    "the isolated restore environment is not configured yet"],
  INTERNAL: ["ভেতরের ত্রুটি", "internal error"],
};

export class RestoreDrillError extends Error {
  constructor(code, details) {
    super(MESSAGES[code]?.[1] ?? code);
    this.name = "RestoreDrillError";
    this.code = code;
    this.statusCode = ERROR_HTTP[code] ?? 500;
    if (details) this.details = details;
  }
}

export function fail(code, details) {
  throw new RestoreDrillError(code, details);
}

export function errorMessages(code) {
  const [bn, en] = MESSAGES[code] ?? MESSAGES.INTERNAL;
  return { bn, en };
}
