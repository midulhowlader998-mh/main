// Mobile-learning errors (steps 356-360): stable code + HTTP status
// + bn/en message. Messages never carry row data, other learners'
// ids, device tokens, push tokens, or secrets.
export class MobileLearningError extends Error {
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
  FORBIDDEN: [403, "এই মোবাইল শেখার তথ্যে প্রবেশের অনুমতি নেই।", "You do not have permission for this mobile-learning data."],
  NOT_FOUND: [404, "পথ পাওয়া যায়নি।", "Path not found."],
  METHOD_NOT_ALLOWED: [405, "এই পদ্ধতি চলবে না।", "Method not allowed."],
  VALIDATION: [422, "তথ্য ঠিক নেই।", "Invalid input."],
  BATCH_TOO_LARGE: [422, "একবারে এতগুলো ঘটনা পাঠানো যায় না।", "Too many events in one batch."],
  DEVICE_BINDING_INVALID: [403, "যন্ত্রের বাঁধন যাচাই হয়নি; আবার নিবন্ধন করুন।", "Device binding could not be verified; register the device again."],
  DEVICE_LOCKED: [403, "যন্ত্রের বাঁধন বন্ধ আছে; আবার নিবন্ধন করুন।", "Device binding is locked; register the device again."],
  DEVICE_NOT_VERIFIED: [403, "যন্ত্রটি আপনার বলে যাচাই হয়নি।", "The device was not verified as yours."],
  DEVICE_LIMIT: [409, "সক্রিয় যন্ত্রের সীমা পূর্ণ; পুরোনো যন্ত্র প্রত্যাহার করুন।", "Active device limit reached; revoke an old device."],
  IDEMPOTENCY_CONFLICT: [409, "একই চাবিতে ভিন্ন তথ্য পাঠানো হয়েছে।", "Same key sent with different data."],
  RATE_LIMITED: [429, "খুব বেশি অনুরোধ; একটু পরে চেষ্টা করুন।", "Too many requests; try again shortly."],
  AUDIT_UNAVAILABLE: [503, "অডিট লেখা যাচ্ছে না; বদল হয়নি।", "Audit unavailable; nothing was changed."],
  DEVICE_REGISTRY_UNAVAILABLE: [503, "যন্ত্র যাচাই এখন সম্ভব নয়; বাঁধন হয়নি।", "Device verification is unavailable; no binding was made."],
  PUSH_UNAVAILABLE: [503, "Push এখন সম্ভব নয়; সাবস্ক্রিপশন হয়নি।", "Push is unavailable; no subscription was made."],
  LESSON_CATALOG_UNAVAILABLE: [503, "পাঠের তালিকা এখন পাওয়া যাচ্ছে না; পুরোনো তথ্য দেখানো হচ্ছে না।", "The lesson catalog is unavailable; stale data is not shown."],
  GUARDIAN_LINK_UNAVAILABLE: [503, "অভিভাবক-সংযোগ যাচাই এখন সম্ভব নয়; সারাংশ দেখানো হচ্ছে না।", "Guardian-link verification is unavailable; the summary is not shown."],
};

export function fail(code, extra = undefined) {
  const [status, bn, en] = M[code] ?? M.VALIDATION;
  throw new MobileLearningError(code, status, bn, en, extra);
}

export function errorBody(code, extra = undefined) {
  const [, bn, en] = M[code] ?? M.VALIDATION;
  const body = { error: { code, message: { bn, en } } };
  if (extra !== undefined) body.error.detail = extra;
  return body;
}
