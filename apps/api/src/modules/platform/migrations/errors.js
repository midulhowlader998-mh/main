// Migration errors (steps 181-185): stable code + HTTP status +
// bn/en message. Messages never carry SQL, table contents, secrets
// or another tenant's data; details are allowlisted in routes.js.
export const ERROR_HTTP = Object.freeze({
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  VALIDATION_FAILED: 400,
  NOT_FOUND: 404,
  METHOD_NOT_ALLOWED: 405,
  MIGRATION_BLOCKED: 409,
  MIGRATION_IN_PROGRESS: 409,
  MIGRATION_HALTED: 409,
  MIGRATION_FAILED: 502,
  RATE_LIMITED: 429,
  MIGRATION_RUNNER_NOT_CONFIGURED: 503,
  BACKUP_NOT_VERIFIED: 503,
  INTERNAL: 500,
});

const MESSAGES = {
  UNAUTHENTICATED: ["প্রবেশ করুন", "sign in required"],
  FORBIDDEN: ["এই কাজের অনুমতি নেই", "not allowed for this role"],
  VALIDATION_FAILED: ["তথ্য ঠিক নয়", "invalid input"],
  NOT_FOUND: ["পাওয়া যায়নি", "not found"],
  METHOD_NOT_ALLOWED: ["পদ্ধতি অনুমোদিত নয়", "method not allowed"],
  MIGRATION_BLOCKED: ["মাইগ্রেশন আটকানো হয়েছে, কিছুই বদলায়নি",
    "migration blocked; nothing was changed"],
  MIGRATION_IN_PROGRESS: ["একটি মাইগ্রেশন ইতিমধ্যে চলছে",
    "a migration run is already in progress"],
  MIGRATION_HALTED: ["আগের ব্যর্থতার কারণে এই অংশ থামানো আছে",
    "this scope is halted after an earlier failure"],
  MIGRATION_FAILED: ["মাইগ্রেশন মাঝপথে থেমেছে, সফল নয়",
    "migration stopped part-way; it did not succeed"],
  RATE_LIMITED: ["অনেকবার চেষ্টা হয়েছে, পরে আবার করুন",
    "too many attempts; try again later"],
  MIGRATION_RUNNER_NOT_CONFIGURED:
    ["মাইগ্রেশন চালানোর ব্যবস্থা এখনো চালু হয়নি",
     "migration runner is not configured yet"],
  BACKUP_NOT_VERIFIED:
    ["যাচাই করা ব্যাকআপ নেই, মাইগ্রেশন চলবে না",
     "no verified backup; migration will not run"],
  INTERNAL: ["ভেতরের ত্রুটি", "internal error"],
};

export class MigrationError extends Error {
  constructor(code, details) {
    super(MESSAGES[code]?.[1] ?? code);
    this.name = "MigrationError";
    this.code = code;
    this.statusCode = ERROR_HTTP[code] ?? 500;
    if (details) this.details = details;
  }
}
export const fail = (code, details) => {
  throw new MigrationError(code, details);
};
export function errorMessages(code) {
  const [bn, en] = MESSAGES[code] ?? MESSAGES.INTERNAL;
  return { bn, en };
}
