// Institution-exam errors (steps 261-265): stable code + HTTP status +
// bn/en message. Messages never carry row data, other tenants' ids,
// question-paper references, or secrets.
export class InstitutionExamError extends Error {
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
  NOT_FOUND: [404, "পরীক্ষা পাওয়া যায়নি।", "Exam not found."],
  METHOD_NOT_ALLOWED: [405, "এই পদ্ধতি চলবে না।", "Method not allowed."],
  VALIDATION: [422, "তথ্য ঠিক নেই।", "Invalid input."],
  DUPLICATE_NAME: [409, "এই নামে পরীক্ষা আগেই আছে।", "An exam with this name already exists."],
  DUPLICATE_SUBJECT: [409, "এই বিষয় পরীক্ষায় আগেই আছে।", "This subject is already in the exam."],
  DUPLICATE_CANDIDATE: [409, "এই পরীক্ষার্থী আগেই তালিকায় আছে।", "This candidate is already listed."],
  VERSION_CONFLICT: [409, "পরীক্ষাটি এর মধ্যে বদলে গেছে; আবার লোড করুন।", "The exam changed meanwhile; reload it."],
  EXAM_LOCKED: [409, "এই অবস্থায় পরীক্ষা বদলানো যাবে না।", "The exam cannot be changed in this state."],
  INVALID_TRANSITION: [409, "পরীক্ষার এই অবস্থা-বদল চলবে না।", "This exam state change is not allowed."],
  EMPTY_EXAM: [409, "বিষয় ও পরীক্ষার্থী ছাড়া পরীক্ষা শুরু করা যাবে না।", "An exam needs subjects and candidates before it starts."],
  EVALUATOR_MISSING: [409, "কোনো বিষয়ে মূল্যায়নকারী শিক্ষক বাকি আছে।", "A subject has no evaluator teacher yet."],
  INCOMPLETE_MARKS: [409, "সব পরীক্ষার্থীর সব বিষয়ের নম্বর বাকি আছে।", "Marks are still missing for some candidates or subjects."],
  MARK_ABOVE_FULL: [422, "নম্বর পূর্ণমানের বেশি হতে পারে না।", "A mark cannot exceed the full marks."],
  REASON_REQUIRED: [422, "নম্বর বদলাতে কারণ লিখতে হবে।", "Changing a mark requires a reason."],
  IDEMPOTENCY_CONFLICT: [409, "একই চাবিতে ভিন্ন তথ্য পাঠানো হয়েছে।", "Same key sent with different data."],
  RATE_LIMITED: [429, "খুব বেশি অনুরোধ; একটু পরে চেষ্টা করুন।", "Too many requests; try again shortly."],
  AUDIT_UNAVAILABLE: [503, "অডিট লেখা যাচ্ছে না; বদল হয়নি।", "Audit unavailable; nothing was changed."],
};

export function fail(code, extra = undefined) {
  const [status, bn, en] = M[code] ?? M.VALIDATION;
  throw new InstitutionExamError(code, status, bn, en, extra);
}

export function errorBody(code, extra = undefined) {
  const [, bn, en] = M[code] ?? M.VALIDATION;
  const body = { error: { code, message: { bn, en } } };
  if (extra !== undefined) body.error.detail = extra;
  return body;
}
