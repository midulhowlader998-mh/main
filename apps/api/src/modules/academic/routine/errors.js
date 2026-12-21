// Routine errors (steps 236-240): stable code + HTTP status + bn/en
// message. Messages never carry row data, other tenants' ids, or secrets.
export class RoutineError extends Error {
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
  NOT_FOUND: [404, "রুটিন পাওয়া যায়নি।", "Routine not found."],
  METHOD_NOT_ALLOWED: [405, "এই পদ্ধতি চলবে না।", "Method not allowed."],
  VALIDATION: [422, "তথ্য ঠিক নেই।", "Invalid input."],
  DUPLICATE_NAME: [409, "এই নামে রুটিন আগেই আছে।", "A routine with this name already exists."],
  VERSION_CONFLICT: [409, "রুটিনটি এর মধ্যে বদলে গেছে; আবার লোড করুন।", "The routine changed meanwhile; reload it."],
  ROUTINE_PUBLISHED: [409, "প্রকাশিত রুটিন সরাসরি বদলানো যাবে না; সংশোধন খুলুন।", "A published routine cannot be edited directly; open a revision."],
  ROUTINE_NOT_PUBLISHED: [409, "রুটিনটি প্রকাশিত নয়।", "The routine is not published."],
  EMPTY_ROUTINE: [409, "খালি রুটিন প্রকাশ করা যাবে না।", "An empty routine cannot be published."],
  INCOMPLETE_SLOT: [409, "কোনো পর্বে বিষয়, শিক্ষক বা কক্ষ বাকি আছে।", "A period is missing its subject, teacher or room."],
  ROUTINE_CONFLICT: [409, "রুটিনে সংঘর্ষ আছে; আগে মেটান।", "The routine has conflicts; resolve them first."],
  ASSIGNMENT_MISMATCH: [409, "এই শিক্ষক এই ক্লাসে এই বিষয় পড়ান না।", "This teacher is not assigned to this subject for this class."],
  IDEMPOTENCY_CONFLICT: [409, "একই চাবিতে ভিন্ন তথ্য পাঠানো হয়েছে।", "Same key sent with different data."],
  RATE_LIMITED: [429, "খুব বেশি অনুরোধ; একটু পরে চেষ্টা করুন।", "Too many requests; try again shortly."],
  AUDIT_UNAVAILABLE: [503, "অডিট লেখা যাচ্ছে না; বদল হয়নি।", "Audit unavailable; nothing was changed."],
};

export function fail(code, extra = undefined) {
  const [status, bn, en] = M[code] ?? M.VALIDATION;
  throw new RoutineError(code, status, bn, en, extra);
}

export function errorBody(code, extra = undefined) {
  const [, bn, en] = M[code] ?? M.VALIDATION;
  const body = { error: { code, message: { bn, en } } };
  if (extra !== undefined) body.error.detail = extra;
  return body;
}
