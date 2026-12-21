// Guardian-link errors (steps 336-340): stable code + HTTP status +
// bn/en message. Messages never carry a child's data, an invite
// code, an evidence reference, or another tenant's ids.
export class GuardianLinkError extends Error {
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
  DUPLICATE_LINK: [409, "এই অভিভাবক সংযোগ আগেই আছে।", "This guardian link already exists."],
  GUARDIAN_LIMIT: [409, "অভিভাবকের সীমা পূর্ণ।", "The guardian limit is reached."],
  SELF_LINK: [422, "নিজের সঙ্গে নিজের সংযোগ হবে না।", "You cannot link to yourself."],
  INVALID_CODE: [422, "সংকেত ঠিক নেই।", "The code is not correct."],
  INVITE_EXPIRED: [410, "আমন্ত্রণের মেয়াদ শেষ।", "The invite has expired."],
  INVITE_LOCKED: [423, "ভুল চেষ্টায় আমন্ত্রণ বন্ধ হয়েছে।", "The invite is locked after wrong attempts."],
  INVITE_NOT_PENDING: [409, "আমন্ত্রণটি আর অপেক্ষমাণ নেই।", "The invite is no longer pending."],
  STUDENT_DECLINED: [409, "শিক্ষার্থী এই সংযোগ অস্বীকার করেছে।", "The student declined this link."],
  VIEW_ONLY: [403, "অভিভাবক কেবল দেখতে পারবেন, শিক্ষার্থীর হয়ে কাজ করা যাবে না।", "Guardians can only view; acting as the student is not allowed."],
  EVIDENCE_UNAVAILABLE: [503, "প্রমাণ যাচাইয়ের সেবা এখন যুক্ত নেই; সংযোগ হয়নি।", "Evidence verification is not connected; no link was created."],
  EVIDENCE_NOT_VERIFIED: [422, "প্রমাণ যাচাইয়ে উত্তীর্ণ হয়নি।", "The evidence did not pass verification."],
  REASON_REQUIRED: [422, "কারণ লিখতে হবে।", "A reason is required."],
  VERSION_CONFLICT: [409, "তথ্যটি এর মধ্যে বদলে গেছে; আবার লোড করুন।", "The record changed meanwhile; reload it."],
  IDEMPOTENCY_CONFLICT: [409, "একই চাবিতে ভিন্ন তথ্য পাঠানো হয়েছে।", "Same key sent with different data."],
  RATE_LIMITED: [429, "খুব বেশি অনুরোধ; একটু পরে চেষ্টা করুন।", "Too many requests; try again shortly."],
  AUDIT_UNAVAILABLE: [503, "অডিট লেখা যাচ্ছে না; বদল হয়নি।", "Audit unavailable; nothing was changed."],
};

export function fail(code, extra = undefined) {
  const [status, bn, en] = M[code] ?? M.VALIDATION;
  throw new GuardianLinkError(code, status, bn, en, extra);
}

export function errorBody(code, extra = undefined) {
  const [, bn, en] = M[code] ?? M.VALIDATION;
  const body = { error: { code, message: { bn, en } } };
  if (extra !== undefined) body.error.detail = extra;
  return body;
}
