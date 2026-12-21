// Question-bank errors (steps 271-275): stable code + HTTP status +
// bn/en message. Messages never carry answer keys, explanations,
// other tenants' ids, licence permission refs, or secrets.
export class QuestionBankError extends Error {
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
  NOT_FOUND: [404, "প্রশ্ন পাওয়া যায়নি।", "Question not found."],
  METHOD_NOT_ALLOWED: [405, "এই পদ্ধতি চলবে না।", "Method not allowed."],
  VALIDATION: [422, "তথ্য ঠিক নেই।", "Invalid input."],
  NO_CORRECT_ANSWER: [422, "সঠিক উত্তর বসানো হয়নি।", "No correct answer is marked."],
  MULTIPLE_CORRECT_ANSWERS: [422, "একটিই সঠিক উত্তর থাকতে হবে।", "Exactly one option must be correct."],
  DUPLICATE_QUESTION: [409, "একই প্রশ্ন আগেই আছে।", "The same question already exists."],
  DUPLICATE_OPTION: [422, "একই বিকল্প দুইবার আছে।", "The same option appears twice."],
  DUPLICATE_SELECTION: [409, "এই প্রশ্ন পরীক্ষায় আগেই বাছাই করা আছে।", "This question is already selected for the exam."],
  VERSION_CONFLICT: [409, "প্রশ্নটি এর মধ্যে বদলে গেছে; আবার লোড করুন।", "The question changed meanwhile; reload it."],
  QUESTION_LOCKED: [409, "এই অবস্থায় প্রশ্ন বদলানো যাবে না।", "The question cannot be changed in this state."],
  QUESTION_IN_USE: [409, "প্রশ্নটি পরীক্ষায় ব্যবহৃত; সংশোধিত অনুলিপি বানান।", "The question is used in an exam; create a revised copy."],
  INVALID_TRANSITION: [409, "প্রশ্নের এই অবস্থা-বদল চলবে না।", "This question state change is not allowed."],
  SELF_REVIEW: [403, "নিজের প্রশ্ন নিজে পর্যালোচনা/প্রকাশ করা যাবে না।", "You cannot review or publish your own question."],
  REASON_REQUIRED: [422, "কারণ লিখতে হবে।", "A reason is required."],
  SOURCE_REQUIRED: [422, "প্রশ্নের উৎস ও লাইসেন্সের তথ্য লাগবে।", "Question source and licence information is required."],
  LICENCE_NOT_CLEARED: [422, "এই লাইসেন্সে প্রকাশের অনুমতি প্রমাণিত নয়।", "This licence does not prove permission to publish."],
  EXPLANATION_REQUIRED: [422, "উত্তরের ব্যাখ্যা লাগবে।", "An answer explanation is required."],
  CHILD_LANGUAGE_REVIEW_REQUIRED: [422, "শিশুদের উপযোগী ভাষা পর্যালোচনা নিশ্চিত করতে হবে।", "Child-appropriate language review must be confirmed."],
  IMAGE_MISSING: [422, "প্রশ্নের ছবি পাওয়া যাচ্ছে না।", "The question image is missing."],
  NOT_PUBLISHABLE: [409, "শুধু প্রকাশযোগ্য প্রশ্ন পরীক্ষায় বাছাই করা যায়।", "Only publishable questions can be selected for an exam."],
  IDEMPOTENCY_CONFLICT: [409, "একই চাবিতে ভিন্ন তথ্য পাঠানো হয়েছে।", "Same key sent with different data."],
  RATE_LIMITED: [429, "খুব বেশি অনুরোধ; একটু পরে চেষ্টা করুন।", "Too many requests; try again shortly."],
  AUDIT_UNAVAILABLE: [503, "অডিট লেখা যাচ্ছে না; বদল হয়নি।", "Audit unavailable; nothing was changed."],
};

export function fail(code, extra = undefined) {
  const [status, bn, en] = M[code] ?? M.VALIDATION;
  throw new QuestionBankError(code, status, bn, en, extra);
}

export function errorBody(code, extra = undefined) {
  const [, bn, en] = M[code] ?? M.VALIDATION;
  const body = { error: { code, message: { bn, en } } };
  if (extra !== undefined) body.error.detail = extra;
  return body;
}
