// Review errors (steps 426-430): stable code + HTTP status + bn/en
// message. Messages never carry row data, buyer/purchase identity,
// other tenants' ids, or review text.
export class ReviewError extends Error {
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
  NOT_FOUND: [404, "রিভিউ পাওয়া যায়নি।", "Review not found."],
  METHOD_NOT_ALLOWED: [405, "এই পদ্ধতি চলবে না।", "Method not allowed."],
  VALIDATION: [422, "তথ্য ঠিক নেই।", "Invalid input."],
  PURCHASE_VERIFICATION_UNAVAILABLE: [503,
    "ক্রয় যাচাইয়ের ব্যবস্থা এখনো যুক্ত হয়নি।",
    "Purchase verification is not connected yet."],
  PURCHASE_NOT_VERIFIED: [403,
    "এই পণ্যের যাচাই করা ক্রয় মেলেনি।",
    "No verified purchase of this product was found."],
  PURCHASE_REFUNDED: [409,
    "ফেরত পাওয়া ক্রয়ে নতুন রিভিউ দেওয়া যাবে না।",
    "A refunded purchase cannot receive a new review."],
  SELF_REVIEW_FORBIDDEN: [403,
    "নিজের পণ্যে নিজে রিভিউ দেওয়া যাবে না।",
    "You cannot review your own product."],
  DUPLICATE_REVIEW: [409,
    "এই ক্রয়ে রিভিউ আগেই দেওয়া হয়েছে।",
    "This purchase already has a review."],
  DUPLICATE_REPORT: [409,
    "এই রিভিউতে আপনার অভিযোগ আগেই আছে।",
    "You have already reported this review."],
  DUPLICATE_RESPONSE: [409,
    "এই রিভিউতে বিক্রেতার জবাব আগেই আছে।",
    "This review already has a seller response."],
  INVALID_TRANSITION: [409,
    "রিভিউর এই অবস্থা-বদল চলবে না।",
    "This review state change is not allowed."],
  VERSION_CONFLICT: [409,
    "রিভিউটি এর মধ্যে বদলে গেছে; আবার লোড করুন।",
    "The review changed meanwhile; reload it."],
  EDIT_LIMIT: [409,
    "সম্পাদনার সীমা পূর্ণ হয়ে গেছে।",
    "The edit limit has been reached."],
  REASON_REQUIRED: [422, "কারণ লিখতে হবে।", "A reason is required."],
  CONFLICT_OF_INTEREST: [403,
    "নিজের সংশ্লিষ্ট রিভিউর বিচার করা যাবে না।",
    "You cannot judge a review you are involved in."],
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
  throw new ReviewError(code, status, bn, en, extra);
}

export function errorBody(code, extra = undefined) {
  const [, bn, en] = M[code] ?? M.VALIDATION;
  const body = { error: { code, message: { bn, en } } };
  if (extra !== undefined) body.error.detail = extra;
  return body;
}
