// Child-safety errors (steps 281-285): stable code + HTTP status +
// bn/en message. Messages never carry a child's data, a reporter's
// identity, evidence references, or another tenant's ids.
export class ChildSafetyError extends Error {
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
  NOT_FOUND: [404, "তথ্য পাওয়া যায়নি।", "Not found."],
  METHOD_NOT_ALLOWED: [405, "এই পদ্ধতি চলবে না।", "Method not allowed."],
  VALIDATION: [422, "তথ্য ঠিক নেই।", "Invalid input."],
  DUPLICATE_CHILD: [409, "এই শিশুর প্রোফাইল আগেই আছে।", "A profile for this child already exists."],
  DUPLICATE_LINK: [409, "এই অভিভাবক সংযোগ আগেই আছে।", "This guardian link already exists."],
  GUARDIAN_LIMIT: [409, "যাচাই করা অভিভাবকের সীমা পূর্ণ।", "The verified-guardian limit is reached."],
  NOT_A_CHILD: [422, "বয়স অনুযায়ী শিশু প্রোফাইল হবে না।", "Age does not qualify for a child profile."],
  NOT_ADULT_YET: [409, "শিশু এখনো প্রাপ্তবয়স্ক হয়নি।", "The child is not an adult yet."],
  SELF_APPROVAL: [403, "নিজের সংযোগ নিজে অনুমোদন করা যাবে না।", "You cannot approve your own link."],
  CONFLICT_OF_INTEREST: [403, "নিজের বিরুদ্ধে বা নিজের প্রতিবেদন নিজে পর্যালোচনা করা যাবে না।", "You cannot review a report about or by yourself."],
  SECOND_REVIEWER_REQUIRED: [409, "গুরুতর প্রতিবেদন বন্ধে দ্বিতীয় পর্যালোচক লাগবে।", "Closing a serious report needs a second reviewer."],
  INVALID_TRANSITION: [409, "প্রতিবেদনের এই অবস্থা-বদল চলবে না।", "This report state change is not allowed."],
  REASON_REQUIRED: [422, "কারণ লিখতে হবে।", "A reason is required."],
  VERSION_CONFLICT: [409, "তথ্যটি এর মধ্যে বদলে গেছে; আবার লোড করুন।", "The record changed meanwhile; reload it."],
  IDEMPOTENCY_CONFLICT: [409, "একই চাবিতে ভিন্ন তথ্য পাঠানো হয়েছে।", "Same key sent with different data."],
  RATE_LIMITED: [429, "খুব বেশি অনুরোধ; একটু পরে চেষ্টা করুন।", "Too many requests; try again shortly."],
  AUDIT_UNAVAILABLE: [503, "অডিট লেখা যাচ্ছে না; বদল হয়নি।", "Audit unavailable; nothing was changed."],
};

export function fail(code, extra = undefined) {
  const [status, bn, en] = M[code] ?? M.VALIDATION;
  throw new ChildSafetyError(code, status, bn, en, extra);
}

export function errorBody(code, extra = undefined) {
  const [, bn, en] = M[code] ?? M.VALIDATION;
  const body = { error: { code, message: { bn, en } } };
  if (extra !== undefined) body.error.detail = extra;
  return body;
}
