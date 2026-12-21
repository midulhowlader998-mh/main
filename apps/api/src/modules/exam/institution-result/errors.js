// Institution-result errors (steps 266-270): stable code + HTTP status
// + bn/en message. Messages never carry row data, other tenants' ids,
// marks, or secrets.
export class InstitutionResultError extends Error {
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
  NOT_FOUND: [404, "ফল-পত্র পাওয়া যায়নি।", "Result sheet not found."],
  METHOD_NOT_ALLOWED: [405, "এই পদ্ধতি চলবে না।", "Method not allowed."],
  VALIDATION: [422, "তথ্য ঠিক নেই।", "Invalid input."],
  DUPLICATE_SHEET: [409, "এই পরীক্ষার ফল-পত্র আগেই আছে।", "A result sheet for this exam already exists."],
  VERSION_CONFLICT: [409, "ফল-পত্রটি এর মধ্যে বদলে গেছে; আবার লোড করুন।", "The result sheet changed meanwhile; reload it."],
  SHEET_LOCKED: [409, "এই অবস্থায় ফল-পত্র বদলানো যাবে না।", "The result sheet cannot be changed in this state."],
  INVALID_TRANSITION: [409, "ফলের এই অবস্থা-বদল চলবে না।", "This result state change is not allowed."],
  INCOMPLETE_MARKS: [409, "সব পরীক্ষার্থীর সব বিষয়ের নম্বর বাকি আছে।", "Marks are still missing for some candidates or subjects."],
  MARK_ABOVE_FULL: [422, "নম্বর পূর্ণমানের বেশি হতে পারে না।", "A mark cannot exceed the full marks."],
  REASON_REQUIRED: [422, "কারণ লিখতে হবে।", "A reason is required."],
  PUBLISHER_MUST_DIFFER: [403, "যিনি ফল হিসাব করেছেন তিনি নিজে প্রকাশ করতে পারবেন না।", "Whoever computed the result cannot publish it."],
  APPROVER_MUST_DIFFER: [403, "সংশোধন-অনুরোধকারী নিজে অনুমোদন করতে পারবেন না।", "The correction requester cannot approve it."],
  CORRECTION_PENDING: [409, "একটি সংশোধন-অনুরোধ ইতিমধ্যে অপেক্ষমাণ আছে।", "A correction request is already pending."],
  IDEMPOTENCY_CONFLICT: [409, "একই চাবিতে ভিন্ন তথ্য পাঠানো হয়েছে।", "Same key sent with different data."],
  RATE_LIMITED: [429, "খুব বেশি অনুরোধ; একটু পরে চেষ্টা করুন।", "Too many requests; try again shortly."],
  AUDIT_UNAVAILABLE: [503, "অডিট লেখা যাচ্ছে না; বদল হয়নি।", "Audit unavailable; nothing was changed."],
};

export function fail(code, extra = undefined) {
  const [status, bn, en] = M[code] ?? M.VALIDATION;
  throw new InstitutionResultError(code, status, bn, en, extra);
}

export function errorBody(code, extra = undefined) {
  const [, bn, en] = M[code] ?? M.VALIDATION;
  const body = { error: { code, message: { bn, en } } };
  if (extra !== undefined) body.error.detail = extra;
  return body;
}
