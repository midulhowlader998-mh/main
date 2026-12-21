// Lesson-experience errors (steps 291-295): stable code + HTTP
// status + bn/en message. Messages never carry row data, other
// tenants' ids, lesson text, media references, or secrets.
export class LessonError extends Error {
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
  NOT_FOUND: [404, "পাঠ পাওয়া যায়নি।", "Lesson not found."],
  METHOD_NOT_ALLOWED: [405, "এই পদ্ধতি চলবে না।", "Method not allowed."],
  VALIDATION: [422, "তথ্য ঠিক নেই।", "Invalid input."],
  DUPLICATE_LESSON: [409, "এই পাঠের অভিজ্ঞতা আগেই আছে; সংশোধন ব্যবহার করুন।", "This lesson already has an experience; use a revision."],
  DUPLICATE_POSITION: [409, "এই অবস্থানে আগেই একটি ব্লক আছে।", "That block position is already taken."],
  VERSION_CONFLICT: [409, "পাঠটি এর মধ্যে বদলে গেছে; আবার লোড করুন।", "The lesson changed meanwhile; reload it."],
  LESSON_LOCKED: [409, "এই অবস্থায় পাঠ বদলানো যাবে না।", "The lesson cannot be changed in this state."],
  INVALID_TRANSITION: [409, "পাঠের এই অবস্থা-বদল চলবে না।", "This lesson state change is not allowed."],
  PUBLISH_GATE_FAILED: [422, "প্রকাশের শর্ত পূরণ হয়নি।", "Publish requirements are not met."],
  PREREQUISITE_NOT_MET: [403, "আগে পূর্বশর্ত পাঠ সম্পন্ন করতে হবে।", "Complete the prerequisite lesson first."],
  PREREQUISITE_CYCLE: [422, "পূর্বশর্তে চক্র তৈরি হচ্ছে।", "That prerequisite creates a cycle."],
  DEPENDENT_LESSONS: [409, "অন্য পাঠ এই পাঠের ওপর নির্ভর করে।", "Other lessons depend on this lesson."],
  NOT_ENROLLED: [403, "আগে কোর্সে ভর্তি হতে হবে।", "Enroll in the course first."],
  CHILD_NOT_SUITABLE: [403, "এই পাঠটি এই শিক্ষার্থীর জন্য উপযোগী নয়।", "This lesson is not suitable for this learner."],
  EXTERNAL_LINK_BLOCKED: [403, "এই বাইরের লিংকটি অনুমোদিত নয়।", "This external link is not allowed."],
  EXERCISE_NOT_CONFIGURED: [503, "অনুশীলনী যাচাই এখনো চালু হয়নি; সম্পন্ন লেখা হয়নি।", "Exercise verification is not configured; nothing was recorded."],
  EXERCISE_NOT_VERIFIED: [422, "অনুশীলনীর ফল যাচাই করা যায়নি।", "The exercise result could not be verified."],
  MEDIA_NOT_CONFIGURED: [503, "মাধ্যম সংরক্ষণ এখনো চালু হয়নি।", "Media storage is not configured."],
  MEDIA_UNAVAILABLE: [503, "মাধ্যমটি এখন পাওয়া যাচ্ছে না।", "The media is currently unavailable."],
  IDEMPOTENCY_CONFLICT: [409, "একই চাবিতে ভিন্ন তথ্য পাঠানো হয়েছে।", "Same key sent with different data."],
  RATE_LIMITED: [429, "খুব বেশি অনুরোধ; একটু পরে চেষ্টা করুন।", "Too many requests; try again shortly."],
  AUDIT_UNAVAILABLE: [503, "অডিট লেখা যাচ্ছে না; বদল হয়নি।", "Audit unavailable; nothing was changed."],
};

export function fail(code, extra = undefined) {
  const [status, bn, en] = M[code] ?? M.VALIDATION;
  throw new LessonError(code, status, bn, en, extra);
}

export function errorBody(code, extra = undefined) {
  const [, bn, en] = M[code] ?? M.VALIDATION;
  const body = { error: { code, message: { bn, en } } };
  if (extra !== undefined) body.error.detail = extra;
  return body;
}
