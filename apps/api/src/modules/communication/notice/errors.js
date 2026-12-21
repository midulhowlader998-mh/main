// Notice errors (steps 256-260): stable code + HTTP status + bn/en
// message. Messages never carry row data, other tenants' ids, or secrets.
export class NoticeError extends Error {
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
  NOT_FOUND: [404, "নোটিশ পাওয়া যায়নি।", "Notice not found."],
  METHOD_NOT_ALLOWED: [405, "এই পদ্ধতি চলবে না।", "Method not allowed."],
  VALIDATION: [422, "তথ্য ঠিক নেই।", "Invalid input."],
  AUDIENCE_NOT_FOUND: [422, "লক্ষ্য ক্লাস/সেকশন পাওয়া যায়নি।", "Target class/section not found."],
  ATTACHMENT_NOT_FOUND: [422, "সংযুক্তি পাওয়া যায়নি বা যাচাই হয়নি।", "Attachment not found or not verified."],
  ATTACHMENT_TOO_LARGE: [422, "সংযুক্তি খুব বড়।", "Attachment is too large."],
  ATTACHMENT_TYPE: [422, "এই ধরনের সংযুক্তি চলবে না।", "This attachment type is not allowed."],
  AUDIENCE_FORBIDDEN: [403, "এই দর্শকের জন্য নোটিশ দেওয়ার অনুমতি নেই।", "You may not target this audience."],
  REVIEW_REQUIRED: [403, "প্রকাশের আগে প্রশাসকের পর্যালোচনা লাগবে।", "An administrator must review before publishing."],
  VERSION_CONFLICT: [409, "নোটিশটি এর মধ্যে বদলে গেছে; আবার লোড করুন।", "The notice changed meanwhile; reload it."],
  NOTICE_NOT_DRAFT: [409, "শুধু খসড়া নোটিশ বদলানো যাবে।", "Only a draft notice can be changed."],
  NOTICE_ALREADY_PUBLISHED: [409, "নোটিশটি আগেই প্রকাশিত।", "The notice is already published."],
  NOTICE_NOT_PUBLISHED: [409, "নোটিশটি প্রকাশিত নয়।", "The notice is not published."],
  NOTICE_EXPIRED: [409, "নোটিশের মেয়াদ শেষ।", "The notice has expired."],
  IDEMPOTENCY_CONFLICT: [409, "একই চাবিতে ভিন্ন তথ্য পাঠানো হয়েছে।", "Same key sent with different data."],
  RATE_LIMITED: [429, "খুব বেশি অনুরোধ; একটু পরে চেষ্টা করুন।", "Too many requests; try again shortly."],
  AUDIT_UNAVAILABLE: [503, "অডিট লেখা যাচ্ছে না; বদল হয়নি।", "Audit unavailable; nothing was changed."],
};

export function fail(code, extra = undefined) {
  const [status, bn, en] = M[code] ?? M.VALIDATION;
  throw new NoticeError(code, status, bn, en, extra);
}

export function errorBody(code, extra = undefined) {
  const [, bn, en] = M[code] ?? M.VALIDATION;
  const body = { error: { code, message: { bn, en } } };
  if (extra !== undefined) body.error.detail = extra;
  return body;
}
