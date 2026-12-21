// Certificate errors (steps 276-280): stable code + HTTP status +
// bn/en message. Messages never carry row data, other tenants' ids,
// verification codes/hashes, or secrets.
export class CertificateError extends Error {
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
  NOT_FOUND: [404, "সার্টিফিকেট পাওয়া যায়নি।", "Certificate not found."],
  METHOD_NOT_ALLOWED: [405, "এই পদ্ধতি চলবে না।", "Method not allowed."],
  VALIDATION: [422, "তথ্য ঠিক নেই।", "Invalid input."],
  DUPLICATE_COMPLETION: [409, "এই সম্পন্নতার লেখা আগেই আছে।", "This completion is already recorded."],
  DUPLICATE_CERTIFICATE: [409, "এই সম্পন্নতায় সক্রিয় সার্টিফিকেট আগেই আছে।", "An active certificate already exists for this completion."],
  COMPLETION_REVOKED: [409, "সম্পন্নতার লেখা বাতিল; সার্টিফিকেট দেওয়া যাবে না।", "The completion record is revoked; no certificate can be issued."],
  ISSUER_IS_RECORDER: [403, "যিনি সম্পন্নতা লিখেছেন তিনি নিজে ইস্যু করতে পারবেন না।", "The person who recorded the completion cannot issue its certificate."],
  INSTITUTION_MISMATCH: [422, "ছাঁচ ও সম্পন্নতার প্রতিষ্ঠান মেলে না।", "The template and completion belong to different institutions."],
  TEMPLATE_INACTIVE: [409, "এই ছাঁচ এখন সক্রিয় নয়।", "This template is not active."],
  ALREADY_REVOKED: [409, "এটি আগেই বাতিল করা হয়েছে।", "This is already revoked."],
  REASON_REQUIRED: [422, "কারণ লিখতে হবে।", "A reason is required."],
  VERSION_CONFLICT: [409, "তথ্য এর মধ্যে বদলে গেছে; আবার লোড করুন।", "The record changed meanwhile; reload it."],
  IDEMPOTENCY_CONFLICT: [409, "একই চাবিতে ভিন্ন তথ্য পাঠানো হয়েছে।", "Same key sent with different data."],
  RATE_LIMITED: [429, "খুব বেশি অনুরোধ; একটু পরে চেষ্টা করুন।", "Too many requests; try again shortly."],
  AUDIT_UNAVAILABLE: [503, "অডিট লেখা যাচ্ছে না; বদল হয়নি।", "Audit unavailable; nothing was changed."],
};

export function fail(code, extra = undefined) {
  const [status, bn, en] = M[code] ?? M.VALIDATION;
  throw new CertificateError(code, status, bn, en, extra);
}

export function errorBody(code, extra = undefined) {
  const [, bn, en] = M[code] ?? M.VALIDATION;
  const body = { error: { code, message: { bn, en } } };
  if (extra !== undefined) body.error.detail = extra;
  return body;
}
