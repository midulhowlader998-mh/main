// Course-assessment errors (steps 306-310): stable code + HTTP status +
// bn/en message. Messages never carry answer keys, other learners'
// data, other tenants' ids, or secrets.
export class AssessmentError extends Error {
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
  NOT_FOUND: [404, "মূল্যায়ন পাওয়া যায়নি।", "Assessment not found."],
  METHOD_NOT_ALLOWED: [405, "এই পদ্ধতি চলবে না।", "Method not allowed."],
  VALIDATION: [422, "তথ্য ঠিক নেই।", "Invalid input."],
  VERSION_CONFLICT: [409, "এটি এর মধ্যে বদলে গেছে; আবার লোড করুন।", "It changed meanwhile; reload it."],
  ASSESSMENT_LOCKED: [409, "এই অবস্থায় মূল্যায়ন বদলানো যাবে না।", "The assessment cannot be changed in this state."],
  INVALID_TRANSITION: [409, "এই অবস্থা-বদল চলবে না।", "This state change is not allowed."],
  PUBLISH_GATE_FAILED: [422, "প্রকাশের শর্ত পূরণ হয়নি।", "Publish requirements are not met."],
  NOT_PUBLISHED: [409, "মূল্যায়ন এখনো প্রকাশিত নয়।", "The assessment is not published."],
  NOT_OPEN: [409, "মূল্যায়ন এখন খোলা নেই।", "The assessment is not open now."],
  ATTEMPT_LIMIT: [409, "চেষ্টার সীমা শেষ।", "Attempt limit reached."],
  ALREADY_SUBMITTED: [409, "এই চেষ্টা আগেই জমা হয়েছে।", "This attempt was already submitted."],
  ATTEMPT_CLOSED: [409, "এই চেষ্টা বন্ধ হয়ে গেছে।", "This attempt is closed."],
  RESULT_NOT_RELEASED: [403, "ফল এখনো প্রকাশ করা হয়নি।", "The result has not been released yet."],
  SELF_MARKING_FORBIDDEN: [403, "নিজের খাতায় নিজে নম্বর দেওয়া যাবে না।", "You cannot mark your own attempt."],
  REASON_REQUIRED: [422, "কারণ লিখতে হবে।", "A reason is required."],
  NOT_ENROLLED: [403, "আগে কোর্সে ভর্তি হতে হবে।", "Enroll in the course first."],
  ACCESS_UNAVAILABLE: [503, "ভর্তি যাচাই করা যাচ্ছে না; চেষ্টা শুরু হয়নি।", "Enrollment cannot be verified; the attempt was not started."],
  IDEMPOTENCY_CONFLICT: [409, "একই চাবিতে ভিন্ন তথ্য পাঠানো হয়েছে।", "Same key sent with different data."],
  RATE_LIMITED: [429, "খুব বেশি অনুরোধ; একটু পরে চেষ্টা করুন।", "Too many requests; try again shortly."],
  AUDIT_UNAVAILABLE: [503, "অডিট লেখা যাচ্ছে না; বদল হয়নি।", "Audit unavailable; nothing was changed."],
};

export function fail(code, extra = undefined) {
  const [status, bn, en] = M[code] ?? M.VALIDATION;
  throw new AssessmentError(code, status, bn, en, extra);
}

export function errorBody(code, extra = undefined) {
  const [, bn, en] = M[code] ?? M.VALIDATION;
  const body = { error: { code, message: { bn, en } } };
  if (extra !== undefined) body.error.detail = extra;
  return body;
}
