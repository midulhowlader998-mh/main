// Attendance errors (steps 241-245): stable code + HTTP status + bn/en
// message. Messages never carry row data, other tenants' ids, absence
// reasons, or secrets.
export class AttendanceError extends Error {
  constructor(code, status, bn, en, extra = undefined) {
    super(en);
    this.code = code;
    this.status = status;
    this.messages = { bn, en };
    if (extra !== undefined) this.extra = extra;
  }
}

const M = {
  UNAUTHENTICATED: [401, "লগইন করা নেই।", "Not signed in."],
  FORBIDDEN: [403, "এই কাজের অনুমতি নেই।", "You do not have permission for this."],
  NOT_FOUND: [404, "উপস্থিতির লেখা পাওয়া যায়নি।", "Attendance record not found."],
  METHOD_NOT_ALLOWED: [405, "এই পদ্ধতি চলবে না।", "Method not allowed."],
  VALIDATION: [422, "তথ্য ঠিক নেই।", "Invalid input."],
  REASON_REQUIRED: [422, "অনুপস্থিতি বা ছুটির কারণ লিখতে হবে।", "A reason is required for absence or leave."],
  ROSTER_INCOMPLETE: [422, "তালিকার কেউ বাদ পড়েছে।", "Someone on the roster is missing."],
  NOT_ON_ROSTER: [422, "তালিকার বাইরের কেউ আছে।", "Someone is not on the roster."],
  SESSION_ALREADY_RECORDED: [409, "এই হাজিরা আগেই জমা হয়েছে; সংশোধন ব্যবহার করুন।", "This attendance was already submitted; use a correction."],
  CORRECTION_PENDING: [409, "এই লেখায় সংশোধন অপেক্ষমাণ আছে।", "A correction is already pending for this record."],
  CORRECTION_DECIDED: [409, "এই সংশোধনের সিদ্ধান্ত আগেই হয়েছে।", "This correction was already decided."],
  SELF_APPROVAL: [403, "নিজের সংশোধন নিজে অনুমোদন করা যাবে না।", "You cannot approve your own correction."],
  BACKDATED_SESSION: [422, "এত পুরোনো তারিখে হাজিরা লেখা যাবে না।", "Attendance cannot be written for a date that old."],
  INSTITUTION_CLOSED: [422, "ছুটির দিনে হাজিরা লেখা যাবে না।", "Attendance cannot be written on a closed day."],
  IDEMPOTENCY_CONFLICT: [409, "একই চাবিতে ভিন্ন তথ্য পাঠানো হয়েছে।", "Same key sent with different data."],
  RATE_LIMITED: [429, "খুব বেশি অনুরোধ; একটু পরে চেষ্টা করুন।", "Too many requests; try again shortly."],
  AUDIT_UNAVAILABLE: [503, "অডিট লেখা যাচ্ছে না; বদল হয়নি।", "Audit unavailable; nothing was changed."],
};

export function fail(code, extra = undefined) {
  const [status, bn, en] = M[code] ?? M.VALIDATION;
  throw new AttendanceError(code, status, bn, en, extra);
}

export function errorBody(code, extra = undefined) {
  const [, bn, en] = M[code] ?? M.VALIDATION;
  const body = { error: { code, message: { bn, en } } };
  if (extra !== undefined) body.error.detail = extra;
  return body;
}
