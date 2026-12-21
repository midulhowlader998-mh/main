// Earning-ledger errors (steps 416-420): stable code + HTTP status +
// bn/en message. Messages never carry row data, other tenants' ids,
// source references, or secrets.
export class EarningLedgerError extends Error {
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
  NOT_FOUND: [404, "খাতা পাওয়া যায়নি।", "Ledger not found."],
  METHOD_NOT_ALLOWED: [405, "এই পদ্ধতি চলবে না।", "Method not allowed."],
  VALIDATION: [422, "তথ্য ঠিক নেই।", "Invalid input."],
  SOURCE_REQUIRED: [422, "উৎস-ঘটনা ছাড়া এন্ট্রি হবে না।", "No entry without a source event."],
  UNBALANCED: [422, "ডেবিট ও ক্রেডিটের যোগফল সমান নয়।", "Debits and credits do not balance."],
  SOURCE_CONFLICT: [409, "একই উৎস-ঘটনায় ভিন্ন তথ্য এসেছে।", "Same source event sent with different data."],
  IDEMPOTENCY_CONFLICT: [409, "একই চাবিতে ভিন্ন তথ্য পাঠানো হয়েছে।", "Same key sent with different data."],
  HOLD_NOT_DUE: [409, "আটকে থাকা অঙ্ক এখনো ছাড়ের যোগ্য নয়।", "Held amount is not due for release yet."],
  EXCEEDS_HELD: [409, "ছাড়ের অঙ্ক আটকে থাকা অঙ্কের বেশি।", "Release exceeds the held amount."],
  EXCEEDS_REFUNDABLE: [409, "ফেরতের অঙ্ক বিক্রির অঙ্কের বেশি।", "Refund exceeds the sale amount."],
  INSUFFICIENT_AVAILABLE: [409, "ছাড়-পাওয়া ব্যালান্স যথেষ্ট নয়।", "Available balance is insufficient."],
  LEDGER_MISMATCH: [409, "খাতায় অমিল আছে; পেআউট আটকে আছে।", "Ledger mismatch; payout is blocked."],
  SELF_APPROVAL_FORBIDDEN: [403, "নিজের প্রস্তাব নিজে অনুমোদন করা যাবে না।", "You cannot approve your own proposal."],
  INVALID_STATE: [409, "এই অবস্থায় কাজটি চলবে না।", "This cannot be done in the current state."],
  ALREADY_REVERSED: [409, "এই লেনদেন আগেই সংশোধন করা হয়েছে।", "This transaction was already reversed."],
  REASON_REQUIRED: [422, "কারণ লিখতে হবে।", "A reason is required."],
  RATE_LIMITED: [429, "খুব বেশি অনুরোধ; একটু পরে চেষ্টা করুন।", "Too many requests; try again shortly."],
  AUDIT_UNAVAILABLE: [503, "অডিট লেখা যাচ্ছে না; বদল হয়নি।", "Audit unavailable; nothing was changed."],
  LIMIT_EXCEEDED: [409, "সীমা পূর্ণ হয়ে গেছে।", "Limit reached."],
};

export function fail(code, extra = undefined) {
  const [status, bn, en] = M[code] ?? M.VALIDATION;
  throw new EarningLedgerError(code, status, bn, en, extra);
}

export function errorBody(code, extra = undefined) {
  const [, bn, en] = M[code] ?? M.VALIDATION;
  const body = { error: { code, message: { bn, en } } };
  if (extra !== undefined) body.error.detail = extra;
  return body;
}
