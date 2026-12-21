// Backup errors (steps 151-155): stable code + HTTP status + bn/en
// message. Messages never carry backup content, storage locations,
// key material or another tenant's data.
export const ERROR_HTTP = Object.freeze({
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  VALIDATION_FAILED: 400,
  NOT_FOUND: 404,
  METHOD_NOT_ALLOWED: 405,
  BACKUP_IN_PROGRESS: 409,
  NOT_VERIFIABLE: 409,
  RETENTION_BLOCKED: 409,
  BACKUP_TOO_LARGE: 413,
  RATE_LIMITED: 429,
  BACKUP_SOURCE_NOT_CONFIGURED: 503,
  BACKUP_STORAGE_NOT_CONFIGURED: 503,
  BACKUP_KEY_NOT_CONFIGURED: 503,
  BACKUP_KEY_NOT_AVAILABLE: 503,
  BACKUP_PARTIAL_SNAPSHOT: 502,
  BACKUP_SOURCE_INVALID: 502,
  STORAGE_WRITE_FAILED: 502,
  STORAGE_FULL: 507,
  INTERNAL: 500,
});

const MESSAGES = {
  UNAUTHENTICATED: ["প্রবেশ করুন", "sign in required"],
  FORBIDDEN: ["এই কাজের অনুমতি নেই", "not allowed for this role"],
  VALIDATION_FAILED: ["তথ্য ঠিক নয়", "invalid input"],
  NOT_FOUND: ["পাওয়া যায়নি", "not found"],
  METHOD_NOT_ALLOWED: ["পদ্ধতি অনুমোদিত নয়", "method not allowed"],
  BACKUP_IN_PROGRESS: ["একটি ব্যাকআপ ইতিমধ্যে চলছে",
    "a backup is already running"],
  NOT_VERIFIABLE: ["এই ব্যাকআপ যাচাই করা যায় না",
    "this backup cannot be verified"],
  RETENTION_BLOCKED: ["এই ব্যাকআপ এখন মোছা যাবে না",
    "this backup cannot be deleted yet"],
  BACKUP_TOO_LARGE: ["ব্যাকআপ নির্ধারিত সীমার চেয়ে বড়",
    "backup exceeds the configured size limit"],
  RATE_LIMITED: ["অনেকবার চেষ্টা হয়েছে, পরে আবার করুন",
    "too many attempts; try again later"],
  BACKUP_SOURCE_NOT_CONFIGURED: ["ব্যাকআপের উৎস এখনো চালু হয়নি",
    "backup source is not configured yet"],
  BACKUP_STORAGE_NOT_CONFIGURED: ["ব্যাকআপ রাখার জায়গা এখনো চালু হয়নি",
    "backup storage is not configured yet"],
  BACKUP_KEY_NOT_CONFIGURED: ["ব্যাকআপের এনক্রিপশন চাবি এখনো চালু হয়নি",
    "backup encryption key is not configured yet"],
  BACKUP_KEY_NOT_AVAILABLE: ["ব্যাকআপের চাবি এখন পাওয়া যাচ্ছে না",
    "the backup key is not available right now"],
  BACKUP_PARTIAL_SNAPSHOT: ["অসম্পূর্ণ অনুলিপি পাওয়া গেছে, ব্যাকআপ সফল নয়",
    "partial snapshot received; the backup is not successful"],
  BACKUP_SOURCE_INVALID: ["উৎসের তথ্য ঠিক নয়, ব্যাকআপ সফল নয়",
    "source data is invalid; the backup is not successful"],
  STORAGE_WRITE_FAILED: ["ব্যাকআপ রাখা যায়নি",
    "the backup could not be stored"],
  STORAGE_FULL: ["ব্যাকআপ রাখার জায়গা ভরে গেছে",
    "backup storage is full"],
  INTERNAL: ["ভেতরের ত্রুটি", "internal error"],
};

export class BackupError extends Error {
  constructor(code, details) {
    super(MESSAGES[code]?.[1] ?? code);
    this.name = "BackupError";
    this.code = code;
    this.statusCode = ERROR_HTTP[code] ?? 500;
    if (details) this.details = details;
  }
}

export function fail(code, details) {
  throw new BackupError(code, details);
}

export function errorMessages(code) {
  const [bn, en] = MESSAGES[code] ?? MESSAGES.INTERNAL;
  return { bn, en };
}
