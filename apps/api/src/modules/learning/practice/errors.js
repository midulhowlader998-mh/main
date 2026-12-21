// Practice errors (steps 316-320): stable code + HTTP status +
// bn/en message. Messages never carry answer keys, explanations of
// unanswered items, other learners' ids, or provider detail.
export class PracticeError extends Error {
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
  NOT_FOUND: [404, "অনুশীলন অধিবেশন পাওয়া যায়নি।", "Practice session not found."],
  SET_NOT_FOUND: [404, "অনুশীলন সেট পাওয়া যায়নি।", "Practice set not found."],
  METHOD_NOT_ALLOWED: [405, "এই পদ্ধতি চলবে না।", "Method not allowed."],
  VALIDATION: [422, "তথ্য ঠিক নেই।", "Invalid input."],
  EMPTY_ANSWER: [422, "উত্তর খালি; উত্তর দিন অথবা বাদ দিন।", "Answer is empty; answer or skip."],
  NO_ELIGIBLE_QUESTIONS: [422, "ব্যাখ্যাসহ কোনো প্রশ্ন পাওয়া যায়নি; অধিবেশন শুরু হয়নি।", "No questions with explanations were available; no session was started."],
  ALREADY_ANSWERED: [409, "এই প্রশ্নের উত্তর আগেই নথিভুক্ত; বদলানো যাবে না।", "This question is already recorded; it cannot be changed."],
  OUT_OF_ORDER: [409, "আগে বর্তমান প্রশ্নের উত্তর দিন।", "Answer the current question first."],
  SESSION_COMPLETED: [409, "এই অধিবেশন শেষ হয়ে গেছে।", "This session is already completed."],
  CHILD_NOT_SUITABLE: [403, "এই অনুশীলন এই শিক্ষার্থীর জন্য উপযোগী নয়।", "This practice is not suitable for this learner."],
  QUESTION_SOURCE_NOT_CONFIGURED: [503, "প্রশ্নের উৎস এখনো চালু হয়নি; অধিবেশন শুরু হয়নি।", "The question source is not configured; no session was started."],
  QUESTION_SOURCE_UNAVAILABLE: [503, "প্রশ্নের উৎস এখন পাওয়া যাচ্ছে না; অধিবেশন শুরু হয়নি।", "The question source is currently unavailable; no session was started."],
  GRADER_UNAVAILABLE: [503, "লিখিত উত্তর যাচাই এখন পাওয়া যাচ্ছে না; উত্তর নথিভুক্ত হয়নি।", "Written-answer grading is currently unavailable; nothing was recorded."],
  GUARDIAN_LINK_NOT_CONFIGURED: [503, "অভিভাবক-সন্তান সম্পর্ক যাচাই এখনো চালু হয়নি।", "Guardian-child link verification is not configured."],
  ROSTER_NOT_CONFIGURED: [503, "শিক্ষকের শ্রেণি-তালিকা যাচাই এখনো চালু হয়নি।", "Teacher roster verification is not configured."],
  IDEMPOTENCY_CONFLICT: [409, "একই চাবিতে ভিন্ন তথ্য পাঠানো হয়েছে।", "Same key sent with different data."],
  RATE_LIMITED: [429, "খুব বেশি অনুরোধ; একটু পরে চেষ্টা করুন।", "Too many requests; try again shortly."],
  AUDIT_UNAVAILABLE: [503, "অডিট লেখা যাচ্ছে না; বদল হয়নি।", "Audit unavailable; nothing was changed."],
};

export function fail(code, extra = undefined) {
  const [status, bn, en] = M[code] ?? M.VALIDATION;
  throw new PracticeError(code, status, bn, en, extra);
}

export function errorBody(code, extra = undefined) {
  const [, bn, en] = M[code] ?? M.VALIDATION;
  const body = { error: { code, message: { bn, en } } };
  if (extra !== undefined) body.error.detail = extra;
  return body;
}
