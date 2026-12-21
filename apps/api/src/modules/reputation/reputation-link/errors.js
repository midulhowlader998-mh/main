// Reputation-link errors (steps 451-455): stable code + HTTP status
// + bn/en message. Messages never carry row data, counterpart or
// source identity, or another tenant's ids.
export class ReputationLinkError extends Error {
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
  NOT_FOUND: [404, "সুনামের তথ্য পাওয়া যায়নি।", "Reputation data not found."],
  METHOD_NOT_ALLOWED: [405, "এই পদ্ধতি চলবে না।", "Method not allowed."],
  VALIDATION: [422, "তথ্য ঠিক নেই।", "Invalid input."],
  SOURCE_VERIFICATION_UNAVAILABLE: [503,
    "উৎস-ঘটনা যাচাইয়ের ব্যবস্থা এখনো যুক্ত হয়নি।",
    "Source-event verification is not connected yet."],
  SOURCE_NOT_VERIFIED: [403,
    "যাচাই করা উৎস-ঘটনা মেলেনি।",
    "No verified source event was found."],
  SELF_EVENT_FORBIDDEN: [403,
    "নিজের কাজে নিজের সুনাম বাড়ানো যাবে না।",
    "You cannot build your own reputation from your own event."],
  DUPLICATE_SOURCE: [409,
    "এই উৎস-ঘটনা আগেই সুনামে যোগ হয়েছে।",
    "This source event is already recorded."],
  INVALID_TRANSITION: [409,
    "সুনাম-ঘটনার এই অবস্থা-বদল চলবে না।",
    "This reputation event state change is not allowed."],
  APPEAL_WINDOW_CLOSED: [409,
    "আপিলের নির্ধারিত সময় পেরিয়ে গেছে।",
    "The appeal window has closed."],
  DUPLICATE_APPEAL: [409,
    "এই ঘটনায় আপিল আগেই করা হয়েছে।",
    "This event has already been appealed."],
  REASON_REQUIRED: [422,
    "কারণ স্পষ্ট করে লিখতে হবে।",
    "A clear reason is required."],
  CONFLICT_OF_INTEREST: [403,
    "নিজের সংশ্লিষ্ট ঘটনার বিচার করা যাবে না।",
    "You cannot judge an event you are involved in."],
  IDEMPOTENCY_CONFLICT: [409,
    "একই চাবিতে ভিন্ন তথ্য পাঠানো হয়েছে।",
    "Same key sent with different data."],
  RATE_LIMITED: [429,
    "খুব বেশি অনুরোধ; একটু পরে চেষ্টা করুন।",
    "Too many requests; try again shortly."],
  AUDIT_UNAVAILABLE: [503,
    "অডিট লেখা যাচ্ছে না; বদল হয়নি।",
    "Audit unavailable; nothing was changed."],
};

export function fail(code, extra = undefined) {
  const [status, bn, en] = M[code] ?? M.VALIDATION;
  throw new ReputationLinkError(code, status, bn, en, extra);
}

export function errorBody(code, extra = undefined) {
  const [, bn, en] = M[code] ?? M.VALIDATION;
  const body = { error: { code, message: { bn, en } } };
  if (extra !== undefined) body.error.detail = extra;
  return body;
}
