// Book-catalog errors (steps 296-300): stable code + HTTP status +
// bn/en message. Messages never carry row data, other tenants' ids,
// content/file references, rights statements, or secrets.
export class BookCatalogError extends Error {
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
  NOT_FOUND: [404, "বই পাওয়া যায়নি।", "Book not found."],
  METHOD_NOT_ALLOWED: [405, "এই পদ্ধতি চলবে না।", "Method not allowed."],
  VALIDATION: [422, "তথ্য ঠিক নেই।", "Invalid input."],
  DUPLICATE_SLUG: [409, "এই slug-এ বই আগেই আছে।", "A book with this slug already exists."],
  DUPLICATE_ISBN: [409, "এই ISBN-এ বই আগেই আছে।", "A book with this ISBN already exists."],
  DUPLICATE_POSITION: [409, "এই অবস্থানে আগেই একটি অধ্যায় আছে।", "That chapter position is already taken."],
  VERSION_CONFLICT: [409, "বইটি এর মধ্যে বদলে গেছে; আবার লোড করুন।", "The book changed meanwhile; reload it."],
  BOOK_LOCKED: [409, "এই অবস্থায় বই বদলানো যাবে না।", "The book cannot be changed in this state."],
  INVALID_TRANSITION: [409, "বইয়ের এই অবস্থা-বদল চলবে না।", "This book state change is not allowed."],
  PUBLISH_GATE_FAILED: [422, "প্রকাশের শর্ত পূরণ হয়নি।", "Publish requirements are not met."],
  SELF_REVIEW_FORBIDDEN: [403, "নিজের বই নিজে পর্যালোচনা করা যাবে না।", "You cannot review your own book."],
  REASON_REQUIRED: [422, "কারণ লিখতে হবে।", "A reason is required."],
  BOOK_WITHDRAWN: [409, "বইটি প্রত্যাহার করা হয়েছে; নতুন প্রবেশ বন্ধ।", "This book is withdrawn; new access is closed."],
  CHILD_NOT_SUITABLE: [403, "এই বইটি এই পাঠকের জন্য উপযোগী নয়।", "This book is not suitable for this reader."],
  PAYMENT_REQUIRED: [402, "এই অধ্যায় পড়তে মূল্য পরিশোধ বাকি আছে।", "Payment is still required to read this chapter."],
  NO_ACCESS: [403, "আগে বইয়ের প্রবেশ নিতে হবে।", "Get access to the book first."],
  FILE_DELIVERY_BLOCKED: [503, "ফাইল পাঠানোর ব্যবস্থা এখনো যুক্ত হয়নি।", "File delivery is not connected yet."],
  IDEMPOTENCY_CONFLICT: [409, "একই চাবিতে ভিন্ন তথ্য পাঠানো হয়েছে।", "Same key sent with different data."],
  RATE_LIMITED: [429, "খুব বেশি অনুরোধ; একটু পরে চেষ্টা করুন।", "Too many requests; try again shortly."],
  AUDIT_UNAVAILABLE: [503, "অডিট লেখা যাচ্ছে না; বদল হয়নি।", "Audit unavailable; nothing was changed."],
};

export function fail(code, extra = undefined) {
  const [status, bn, en] = M[code] ?? M.VALIDATION;
  throw new BookCatalogError(code, status, bn, en, extra);
}

export function errorBody(code, extra = undefined) {
  const [, bn, en] = M[code] ?? M.VALIDATION;
  const body = { error: { code, message: { bn, en } } };
  if (extra !== undefined) body.error.detail = extra;
  return body;
}
