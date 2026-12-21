// Product-catalog errors (steps 386-390): stable code + HTTP status +
// bn/en message. Messages never carry row data, other tenants' ids,
// asset references, rights statements, or secrets.
export class ProductCatalogError extends Error {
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
  NOT_FOUND: [404, "পণ্য পাওয়া যায়নি।", "Product not found."],
  METHOD_NOT_ALLOWED: [405, "এই পদ্ধতি চলবে না।", "Method not allowed."],
  VALIDATION: [422, "তথ্য ঠিক নেই।", "Invalid input."],
  PHYSICAL_GOODS_FORBIDDEN: [422, "শুধু ডিজিটাল পণ্য চলবে।", "Only digital products are allowed."],
  DUPLICATE_SLUG: [409, "এই slug-এ পণ্য আগেই আছে।", "A product with this slug already exists."],
  DUPLICATE_TITLE: [409, "একই নামে আপনার পণ্য আগেই আছে।", "You already have a product with this name."],
  DUPLICATE_ASSET: [409, "এই সম্পদ আগেই অন্য পণ্যে বসানো আছে।", "This asset is already attached to another product."],
  VERSION_CONFLICT: [409, "পণ্যটি এর মধ্যে বদলে গেছে; আবার লোড করুন।", "The product changed meanwhile; reload it."],
  PRODUCT_LOCKED: [409, "এই অবস্থায় পণ্য বদলানো যাবে না।", "The product cannot be changed in this state."],
  INVALID_TRANSITION: [409, "পণ্যের এই অবস্থা-বদল চলবে না।", "This product state change is not allowed."],
  PUBLISH_GATE_FAILED: [422, "প্রকাশের শর্ত পূরণ হয়নি।", "Publish requirements are not met."],
  SELF_REVIEW_FORBIDDEN: [403, "নিজের পণ্য নিজে পর্যালোচনা করা যাবে না।", "You cannot review your own product."],
  REASON_REQUIRED: [422, "কারণ লিখতে হবে।", "A reason is required."],
  NOT_AVAILABLE: [409, "পণ্যটি এখন কেনার জন্য খোলা নেই।", "This product is not open for purchase now."],
  AUDIENCE_NOT_SUITABLE: [403, "এই পণ্যটি এই ক্রেতার জন্য উপযোগী নয়।", "This product is not suitable for this buyer."],
  NO_ACCESS: [403, "আগে পণ্যের প্রবেশ নিতে হবে।", "Get access to the product first."],
  ASSET_TOO_LARGE: [413, "ফাইলটি অনুমোদিত আকারের চেয়ে বড়।", "The file is larger than the allowed size."],
  ENTITLEMENT_UNAVAILABLE: [503, "প্রবেশ যাচাইয়ের ব্যবস্থা এখনো যুক্ত হয়নি।", "Access verification is not connected yet."],
  FILE_DELIVERY_BLOCKED: [503, "ফাইল পাঠানোর ব্যবস্থা এখনো যুক্ত হয়নি।", "File delivery is not connected yet."],
  IDEMPOTENCY_CONFLICT: [409, "একই চাবিতে ভিন্ন তথ্য পাঠানো হয়েছে।", "Same key sent with different data."],
  RATE_LIMITED: [429, "খুব বেশি অনুরোধ; একটু পরে চেষ্টা করুন।", "Too many requests; try again shortly."],
  AUDIT_UNAVAILABLE: [503, "অডিট লেখা যাচ্ছে না; বদল হয়নি।", "Audit unavailable; nothing was changed."],
  LIMIT_EXCEEDED: [409, "সীমা পূর্ণ হয়ে গেছে।", "Limit reached."],
};

export function fail(code, extra = undefined) {
  const [status, bn, en] = M[code] ?? M.VALIDATION;
  throw new ProductCatalogError(code, status, bn, en, extra);
}

export function errorBody(code, extra = undefined) {
  const [, bn, en] = M[code] ?? M.VALIDATION;
  const body = { error: { code, message: { bn, en } } };
  if (extra !== undefined) body.error.detail = extra;
  return body;
}
