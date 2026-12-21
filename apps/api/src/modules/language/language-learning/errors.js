// Language-learning errors (steps 311-315): stable code + HTTP status
// + bn/en message. Messages never carry row data, other tenants' ids,
// content references, transcripts, audio/evidence refs, or secrets.
export class LanguageLearningError extends Error {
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
  NOT_FOUND: [404, "ভাষা-শেখার পথ পাওয়া যায়নি।", "Language path not found."],
  METHOD_NOT_ALLOWED: [405, "এই পদ্ধতি চলবে না।", "Method not allowed."],
  VALIDATION: [422, "তথ্য ঠিক নেই।", "Invalid input."],
  DUPLICATE_SLUG: [409, "এই slug-এ পথ আগেই আছে।", "A path with this slug already exists."],
  DUPLICATE_POSITION: [409, "এই অবস্থানে আগেই একটি আছে।", "That position is already taken."],
  VERSION_CONFLICT: [409, "পথটি এর মধ্যে বদলে গেছে; আবার লোড করুন।", "The path changed meanwhile; reload it."],
  PATH_LOCKED: [409, "এই অবস্থায় পথ বদলানো যাবে না।", "The path cannot be changed in this state."],
  INVALID_TRANSITION: [409, "এই অবস্থা-বদল চলবে না।", "This state change is not allowed."],
  PUBLISH_GATE_FAILED: [422, "প্রকাশের শর্ত পূরণ হয়নি।", "Publish requirements are not met."],
  SELF_REVIEW_FORBIDDEN: [403, "নিজের তৈরি পথ নিজে প্রকাশ করা যাবে না।", "You cannot publish your own path."],
  CHILD_NOT_SUITABLE: [403, "এই পথটি এই শিক্ষার্থীর জন্য উপযোগী নয়।", "This path is not suitable for this learner."],
  CHILD_SAFETY_UNAVAILABLE: [503, "শিশু-সুরক্ষা যাচাইয়ের সেবা নেই; কাজটি আটকানো হয়েছে।", "Child-safety check is unavailable; this is blocked."],
  NOT_ENROLLED: [403, "আগে এই পথে ভর্তি হতে হবে।", "Enroll in this path first."],
  LESSON_LOCKED: [403, "আগের পাঠ শেষ না হলে এই পাঠ খুলবে না।", "Finish the previous lesson first."],
  EVIDENCE_UNAVAILABLE: [503, "সম্পন্নের প্রমাণ যাচাইয়ের সেবা নেই; সম্পন্ন ধরা হয়নি।", "Completion evidence cannot be verified; not marked complete."],
  EVIDENCE_REJECTED: [422, "সম্পন্নের প্রমাণ মেলেনি।", "Completion evidence did not verify."],
  CONTENT_UNAVAILABLE: [503, "বিষয়বস্তু যাচাইয়ের সেবা নেই।", "Content verification service is unavailable."],
  IDEMPOTENCY_CONFLICT: [409, "একই চাবিতে ভিন্ন তথ্য পাঠানো হয়েছে।", "Same key sent with different data."],
  RATE_LIMITED: [429, "খুব বেশি অনুরোধ; একটু পরে চেষ্টা করুন।", "Too many requests; try again shortly."],
  AUDIT_UNAVAILABLE: [503, "অডিট লেখা যাচ্ছে না; বদল হয়নি।", "Audit unavailable; nothing was changed."],
};

export function fail(code, extra = undefined) {
  const [status, bn, en] = M[code] ?? M.VALIDATION;
  throw new LanguageLearningError(code, status, bn, en, extra);
}

export function errorBody(code, extra = undefined) {
  const [, bn, en] = M[code] ?? M.VALIDATION;
  const body = { error: { code, message: { bn, en } } };
  if (extra !== undefined) body.error.detail = extra;
  return body;
}
