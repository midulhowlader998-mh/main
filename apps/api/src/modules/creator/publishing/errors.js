// Publishing errors (steps 411-415): stable code + HTTP status +
// bn/en message. Messages never carry row data, other tenants' ids,
// file references, rights statements, or secrets.
export class PublishingError extends Error {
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
  NOT_FOUND: [404, "প্রকাশনা পাওয়া যায়নি।", "Publication not found."],
  METHOD_NOT_ALLOWED: [405, "এই পদ্ধতি চলবে না।", "Method not allowed."],
  VALIDATION: [422, "তথ্য ঠিক নেই।", "Invalid input."],
  DUPLICATE_SLUG: [409, "এই slug-এ প্রকাশনা আগেই আছে।", "A publication with this slug already exists."],
  DUPLICATE_TITLE: [409, "একই নামে আপনার প্রকাশনা আগেই আছে।", "You already have a publication with this name."],
  DUPLICATE_FILE: [409, "এই ফাইল আগেই অন্য প্রকাশনায় বসানো আছে।", "This file is already attached to another publication."],
  VERSION_CONFLICT: [409, "প্রকাশনাটি এর মধ্যে বদলে গেছে; আবার লোড করুন।", "The publication changed meanwhile; reload it."],
  PUBLICATION_LOCKED: [409, "এই অবস্থায় প্রকাশনা বদলানো যাবে না।", "The publication cannot be changed in this state."],
  INVALID_TRANSITION: [409, "প্রকাশনার এই অবস্থা-বদল চলবে না।", "This publication state change is not allowed."],
  PUBLISH_GATE_FAILED: [422, "প্রকাশের শর্ত পূরণ হয়নি।", "Publish requirements are not met."],
  SELF_REVIEW_FORBIDDEN: [403, "নিজের প্রকাশনা নিজে পর্যালোচনা করা যাবে না।", "You cannot review your own publication."],
  REASON_REQUIRED: [422, "কারণ লিখতে হবে।", "A reason is required."],
  NOT_AVAILABLE: [409, "প্রকাশনাটি এখন খোলা নেই।", "This publication is not open now."],
  NO_ACCESS: [403, "আগে প্রকাশনার প্রবেশ নিতে হবে।", "Get access to the publication first."],
  ACCESS_REVOKED: [403, "এই প্রকাশনার প্রবেশ প্রত্যাহার করা হয়েছে।", "Access to this publication has been revoked."],
  ENTITLEMENT_UNAVAILABLE: [503, "প্রবেশ যাচাইয়ের ব্যবস্থা এখনো যুক্ত হয়নি।", "Access verification is not connected yet."],
  FILE_DELIVERY_BLOCKED: [503, "ফাইল পাঠানোর ব্যবস্থা এখনো যুক্ত হয়নি।", "File delivery is not connected yet."],
  IDEMPOTENCY_CONFLICT: [409, "একই চাবিতে ভিন্ন তথ্য পাঠানো হয়েছে।", "Same key sent with different data."],
  RATE_LIMITED: [429, "খুব বেশি অনুরোধ; একটু পরে চেষ্টা করুন।", "Too many requests; try again shortly."],
  AUDIT_UNAVAILABLE: [503, "অডিট লেখা যাচ্ছে না; বদল হয়নি।", "Audit unavailable; nothing was changed."],
  LIMIT_EXCEEDED: [409, "সীমা পূর্ণ হয়ে গেছে।", "Limit reached."],
  APPEAL_PENDING: [409, "একটি আপিল ইতিমধ্যে বিচারাধীন আছে।", "An appeal is already pending."],
};

export function fail(code, extra = undefined) {
  const [status, bn, en] = M[code] ?? M.VALIDATION;
  throw new PublishingError(code, status, bn, en, extra);
}

export function errorBody(code, extra = undefined) {
  const [, bn, en] = M[code] ?? M.VALIDATION;
  const body = { error: { code, message: { bn, en } } };
  if (extra !== undefined) body.error.detail = extra;
  return body;
}
