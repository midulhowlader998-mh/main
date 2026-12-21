// Learning-progress errors (steps 301-305): stable code + HTTP status
// + bn/en message. Messages never carry row data, other learners' ids,
// evidence references, or secrets.
export class ProgressError extends Error {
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
  FORBIDDEN: [403, "এই অগ্রগতি দেখার অনুমতি নেই।", "You do not have permission to view this progress."],
  NOT_FOUND: [404, "কোর্স বা পাঠ পাওয়া যায়নি।", "Course or lesson not found."],
  METHOD_NOT_ALLOWED: [405, "এই পদ্ধতি চলবে না।", "Method not allowed."],
  VALIDATION: [422, "তথ্য ঠিক নেই।", "Invalid input."],
  NOT_ENROLLED: [403, "আগে কোর্সে সক্রিয় ভর্তি থাকতে হবে।", "An active enrollment is required first."],
  LESSON_REMOVED: [409, "এই পাঠটি আর কোর্সে নেই; নতুন অগ্রগতি যোগ হবে না।", "This lesson is no longer in the course; new progress cannot be added."],
  EVENT_SEQUENCE: [422, "আগে পাঠ শুরু করার ঘটনা থাকতে হবে।", "A lesson-started event must be recorded first."],
  EVENT_NOT_VERIFIED: [422, "সম্পন্ন হওয়ার প্রমাণ যাচাই হয়নি; গণনা হয়নি।", "Completion evidence was not verified; it was not counted."],
  EXERCISE_NOT_PASSED: [422, "অনুশীলনে পাসের নম্বর ওঠেনি; সম্পন্ন গণনা হয়নি।", "The exercise pass mark was not reached; completion was not counted."],
  IDEMPOTENCY_CONFLICT: [409, "একই চাবিতে ভিন্ন তথ্য পাঠানো হয়েছে।", "Same key sent with different data."],
  RATE_LIMITED: [429, "খুব বেশি অনুরোধ; একটু পরে চেষ্টা করুন।", "Too many requests; try again shortly."],
  AUDIT_UNAVAILABLE: [503, "অডিট লেখা যাচ্ছে না; বদল হয়নি।", "Audit unavailable; nothing was changed."],
  STRUCTURE_UNAVAILABLE: [503, "কোর্সের কাঠামো এখন পাওয়া যাচ্ছে না; পুরোনো সংখ্যা দেখানো হচ্ছে না।", "Course structure is unavailable; stale numbers are not shown."],
  ENROLLMENT_UNAVAILABLE: [503, "ভর্তির তথ্য এখন পাওয়া যাচ্ছে না।", "Enrollment information is unavailable."],
  GUARDIAN_LINK_UNAVAILABLE: [503, "অভিভাবক-সংযোগ যাচাই এখন সম্ভব নয়; অগ্রগতি দেখানো হচ্ছে না।", "Guardian-link verification is unavailable; progress is not shown."],
  TEACHER_SCOPE_UNAVAILABLE: [503, "শিক্ষকের শ্রেণি-পরিধি যাচাই এখন সম্ভব নয়; অগ্রগতি দেখানো হচ্ছে না।", "Teacher class-scope verification is unavailable; progress is not shown."],
};

export function fail(code, extra = undefined) {
  const [status, bn, en] = M[code] ?? M.VALIDATION;
  throw new ProgressError(code, status, bn, en, extra);
}

export function errorBody(code, extra = undefined) {
  const [, bn, en] = M[code] ?? M.VALIDATION;
  const body = { error: { code, message: { bn, en } } };
  if (extra !== undefined) body.error.detail = extra;
  return body;
}
