// Order errors (steps 396-400): stable code + HTTP status + bn/en
// message. Messages never carry row data, other tenants' ids,
// payment/entitlement references, or secrets.
export class OrderError extends Error {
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
  NOT_FOUND: [404, "অর্ডার পাওয়া যায়নি।", "Order not found."],
  METHOD_NOT_ALLOWED: [405, "এই পদ্ধতি চলবে না।", "Method not allowed."],
  VALIDATION: [422, "তথ্য ঠিক নেই।", "Invalid input."],
  PHYSICAL_GOODS_FORBIDDEN: [422, "শুধু ডিজিটাল পণ্যের অর্ডার চলবে।", "Only digital product orders are allowed."],
  INVALID_TRANSITION: [409, "অর্ডারের এই অবস্থা-বদল চলবে না।", "This order state change is not allowed."],
  VERSION_CONFLICT: [409, "অর্ডারটি এর মধ্যে বদলে গেছে; আবার লোড করুন।", "The order changed meanwhile; reload it."],
  IDEMPOTENCY_CONFLICT: [409, "একই চাবিতে ভিন্ন তথ্য পাঠানো হয়েছে।", "Same key sent with different data."],
  PAYMENT_REF_CONFLICT: [409, "এই পরিশোধের সূত্র আগেই অন্য অর্ডারে ব্যবহৃত।", "This payment reference was already used for another order."],
  SELF_PURCHASE_FORBIDDEN: [422, "নিজের পণ্য নিজে কেনা যাবে না।", "You cannot buy your own product."],
  SELF_DECISION_FORBIDDEN: [403, "নিজের অর্ডারের ফেরত/বিতর্কের সিদ্ধান্ত নিজে দেওয়া যাবে না।", "You cannot decide the refund or dispute of your own order."],
  AUDIENCE_NOT_SUITABLE: [403, "এই পণ্য এই ক্রেতার জন্য উপযোগী নয়।", "This product is not suitable for this buyer."],
  REASON_REQUIRED: [422, "কারণ লিখতে হবে।", "A reason is required."],
  RECEIPT_NOT_AVAILABLE: [409, "পরিশোধ যাচাই না হলে রসিদ হয় না।", "No receipt exists before verified payment."],
  RECEIPT_INTEGRITY_FAILED: [500, "রসিদের হিসাব মিলছে না; সহায়তায় জানান।", "Receipt integrity check failed; contact support."],
  RECEIPT_EXPORT_UNAVAILABLE: [503, "রসিদ রপ্তানির ব্যবস্থা এখনো যুক্ত হয়নি।", "Receipt export is not connected yet."],
  REFUND_ALREADY_OPEN: [409, "এই item-এর ফেরতের আবেদন আগেই খোলা আছে।", "A refund request for this item is already open."],
  RATE_LIMITED: [429, "খুব বেশি অনুরোধ; একটু পরে চেষ্টা করুন।", "Too many requests; try again shortly."],
  AUDIT_UNAVAILABLE: [503, "অডিট লেখা যাচ্ছে না; বদল হয়নি।", "Audit unavailable; nothing was changed."],
  LIMIT_EXCEEDED: [409, "সীমা পূর্ণ হয়ে গেছে।", "Limit reached."],
};

export function fail(code, extra = undefined) {
  const [status, bn, en] = M[code] ?? M.VALIDATION;
  throw new OrderError(code, status, bn, en, extra);
}

export function errorBody(code, extra = undefined) {
  const [, bn, en] = M[code] ?? M.VALIDATION;
  const body = { error: { code, message: { bn, en } } };
  if (extra !== undefined) body.error.detail = extra;
  return body;
}
