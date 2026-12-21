// Course-catalog errors (steps 286-290): stable code + HTTP status +
// bn/en message. Messages never carry row data, other tenants' ids,
// content references, or secrets.
export class CourseCatalogError extends Error {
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
  NOT_FOUND: [404, "কোর্স পাওয়া যায়নি।", "Course not found."],
  METHOD_NOT_ALLOWED: [405, "এই পদ্ধতি চলবে না।", "Method not allowed."],
  VALIDATION: [422, "তথ্য ঠিক নেই।", "Invalid input."],
  DUPLICATE_SLUG: [409, "এই slug-এ কোর্স আগেই আছে।", "A course with this slug already exists."],
  DUPLICATE_POSITION: [409, "এই অবস্থানে আগেই একটি আছে।", "That position is already taken."],
  VERSION_CONFLICT: [409, "কোর্সটি এর মধ্যে বদলে গেছে; আবার লোড করুন।", "The course changed meanwhile; reload it."],
  COURSE_LOCKED: [409, "এই অবস্থায় কোর্স বদলানো যাবে না।", "The course cannot be changed in this state."],
  INVALID_TRANSITION: [409, "কোর্সের এই অবস্থা-বদল চলবে না।", "This course state change is not allowed."],
  PUBLISH_GATE_FAILED: [422, "প্রকাশের শর্ত পূরণ হয়নি।", "Publish requirements are not met."],
  SELF_REVIEW_FORBIDDEN: [403, "নিজের কোর্স নিজে পর্যালোচনা করা যাবে না।", "You cannot review your own course."],
  REASON_REQUIRED: [422, "কারণ লিখতে হবে।", "A reason is required."],
  ENROLLMENT_CLOSED: [409, "এই কোর্সে ভর্তি বন্ধ আছে।", "Enrollment is closed for this course."],
  CHILD_NOT_SUITABLE: [403, "এই কোর্সটি এই শিক্ষার্থীর জন্য উপযোগী নয়।", "This course is not suitable for this learner."],
  PAYMENT_REQUIRED: [402, "ভর্তির জন্য মূল্য পরিশোধ বাকি আছে।", "Payment is still required for enrollment."],
  NOT_ENROLLED: [403, "আগে কোর্সে ভর্তি হতে হবে।", "Enroll in the course first."],
  IDEMPOTENCY_CONFLICT: [409, "একই চাবিতে ভিন্ন তথ্য পাঠানো হয়েছে।", "Same key sent with different data."],
  RATE_LIMITED: [429, "খুব বেশি অনুরোধ; একটু পরে চেষ্টা করুন।", "Too many requests; try again shortly."],
  AUDIT_UNAVAILABLE: [503, "অডিট লেখা যাচ্ছে না; বদল হয়নি।", "Audit unavailable; nothing was changed."],
};

export function fail(code, extra = undefined) {
  const [status, bn, en] = M[code] ?? M.VALIDATION;
  throw new CourseCatalogError(code, status, bn, en, extra);
}

export function errorBody(code, extra = undefined) {
  const [, bn, en] = M[code] ?? M.VALIDATION;
  const body = { error: { code, message: { bn, en } } };
  if (extra !== undefined) body.error.detail = extra;
  return body;
}
