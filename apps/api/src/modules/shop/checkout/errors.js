// Checkout errors (steps 391-395): stable code + HTTP status + bn/en
// message. Messages never carry row data, other tenants' ids, coupon
// internals, payment references, or provider secrets.
export class CheckoutError extends Error {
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
  NOT_FOUND: [404, "খুঁজে পাওয়া যায়নি।", "Not found."],
  METHOD_NOT_ALLOWED: [405, "এই পদ্ধতি চলবে না।", "Method not allowed."],
  VALIDATION: [422, "তথ্য ঠিক নেই।", "Invalid input."],
  PHYSICAL_GOODS_FORBIDDEN: [422, "শুধু ডিজিটাল পণ্য চলবে।", "Only digital products are allowed."],
  CLIENT_AMOUNT_FORBIDDEN: [422, "মূল্য সার্ভার থেকে আসে; পাঠানো মূল্য চলবে না।", "Amounts come from the server; sent amounts are not accepted."],
  EMPTY_CART: [422, "ঝুড়ি খালি; আগে পণ্য যোগ করুন।", "The cart is empty; add a product first."],
  MIXED_CURRENCY: [422, "এক ঝুড়িতে এক মুদ্রার পণ্যই চলবে।", "A cart can hold one currency only."],
  SELF_PURCHASE_FORBIDDEN: [403, "নিজের পণ্য নিজে কেনা যাবে না।", "You cannot buy your own product."],
  AUDIENCE_NOT_SUITABLE: [403, "এই পণ্যটি এই ক্রেতার জন্য উপযোগী নয়।", "This product is not suitable for this buyer."],
  NOT_AVAILABLE: [409, "পণ্যটি এখন কেনার জন্য খোলা নেই।", "This product is not open for purchase now."],
  PRICE_CHANGED: [409, "পণ্যের মূল্য বদলে গেছে; নতুন করে চেকআউট করুন।", "A price changed; start checkout again."],
  COUPON_INVALID: [422, "ছাড়ের সংকেতটি এখন চলবে না।", "This discount code cannot be used now."],
  COUPON_TAKEN: [409, "এই ছাড়ের সংকেত আগেই আছে।", "This discount code already exists."],
  INVALID_TRANSITION: [409, "এই অবস্থায় এই কাজ করা যাবে না।", "This cannot be done in the current state."],
  SESSION_EXPIRED: [409, "চেকআউটের মেয়াদ শেষ; নতুন করে শুরু করুন।", "This checkout expired; start again."],
  CATALOG_UNAVAILABLE: [503, "পণ্যের মূল্য যাচাইয়ের ব্যবস্থা এখনো যুক্ত হয়নি।", "Price lookup is not connected yet."],
  PAYMENT_PORT_UNBOUND: [503, "পরিশোধের ব্যবস্থা এখনো যুক্ত হয়নি; চেকআউট পরিশোধ-অপেক্ষমাণ আছে।", "Payment is not connected yet; the checkout remains pending payment."],
  ENTITLEMENT_PORT_UNBOUND: [503, "প্রবেশাধিকার দেওয়ার ব্যবস্থা এখনো যুক্ত হয়নি; চেকআউট পরিশোধ-অপেক্ষমাণ আছে।", "Access delivery is not connected yet; the checkout remains pending payment."],
  PAYMENT_NOT_VERIFIED: [402, "পরিশোধ যাচাই করা যায়নি; আবার চেষ্টা করুন।", "The payment could not be verified; try again."],
  AMOUNT_MISMATCH: [402, "পরিশোধের পরিমাণ বা মুদ্রা মেলেনি।", "The payment amount or currency does not match."],
  IDEMPOTENCY_CONFLICT: [409, "একই চাবিতে ভিন্ন তথ্য পাঠানো হয়েছে।", "Same key sent with different data."],
  RATE_LIMITED: [429, "খুব বেশি অনুরোধ; একটু পরে চেষ্টা করুন।", "Too many requests; try again shortly."],
  AUDIT_UNAVAILABLE: [503, "অডিট লেখা যাচ্ছে না; বদল হয়নি।", "Audit unavailable; nothing was changed."],
  LIMIT_EXCEEDED: [409, "সীমা পূর্ণ হয়ে গেছে।", "Limit reached."],
};

export function fail(code, extra = undefined) {
  const [status, bn, en] = M[code] ?? M.VALIDATION;
  throw new CheckoutError(code, status, bn, en, extra);
}

export function errorBody(code, extra = undefined) {
  const [, bn, en] = M[code] ?? M.VALIDATION;
  const body = { error: { code, message: { bn, en } } };
  if (extra !== undefined) body.error.detail = extra;
  return body;
}
