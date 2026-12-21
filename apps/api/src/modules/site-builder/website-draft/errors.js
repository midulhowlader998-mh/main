// Website-draft errors (steps 231-235): stable code + HTTP + bn/en.
// Messages never carry row data, other tenants' ids, or tokens.
export class WebsiteDraftError extends Error {
  constructor(code, status, bn, en) {
    super(en);
    this.code = code;
    this.status = status;
    this.messages = { bn, en };
  }
}

const M = {
  UNAUTHENTICATED: [401, "লগইন করা নেই।", "Not signed in."],
  FORBIDDEN: [403, "এই কাজের অনুমতি নেই।", "You do not have permission for this."],
  NOT_FOUND: [404, "খসড়া পাওয়া যায়নি।", "Website draft not found."],
  METHOD_NOT_ALLOWED: [405, "এই পদ্ধতি চলবে না।", "Method not allowed."],
  VALIDATION: [422, "তথ্য ঠিক নেই।", "Invalid input."],
  DUPLICATE_DRAFT: [409, "এই প্রতিষ্ঠানের খসড়া আগেই আছে।", "This institution already has a draft."],
  DUPLICATE_PAGE: [409, "এই slug-এ পৃষ্ঠা আগেই আছে।", "A page with this slug already exists."],
  PAGE_LIMIT: [409, "পৃষ্ঠার সীমা পূর্ণ।", "Page limit reached."],
  THEME_UNAVAILABLE: [409, "এই থিম এখন পাওয়া যাচ্ছে না।", "This theme is not available."],
  PUBLISH_PENDING: [409, "প্রকাশ-পর্যালোচনা চলছে; সম্পাদনা বন্ধ।", "Publish review is pending; editing is locked."],
  PUBLISH_BLOCKED: [409, "প্রকাশের শর্ত পূরণ হয়নি; checklist দেখুন।", "Publish conditions are not met; see the checklist."],
  NOT_PUBLISHED: [409, "সাইট প্রকাশিত নয়।", "The site is not published."],
  CONSENT_REQUIRED: [422, "শিশুর ছবিতে সম্মতির রেফারেন্স লাগবে।", "Photos of minors need a consent reference."],
  MEDIA_TOO_LARGE: [422, "ছবি অনেক বড় (সর্বোচ্চ ৫MB)।", "Image too large (max 5MB)."],
  UNSAFE_CONTENT: [422, "লেখায় script বা raw HTML চলবে না।", "Script or raw HTML is not allowed in text."],
  VERSION_CONFLICT: [409, "খসড়াটি এর মধ্যে বদলে গেছে; আবার লোড করুন।", "The draft changed meanwhile; reload it."],
  IDEMPOTENCY_CONFLICT: [409, "একই চাবিতে ভিন্ন তথ্য পাঠানো হয়েছে।", "Same key sent with different data."],
  RATE_LIMITED: [429, "খুব বেশি অনুরোধ; একটু পরে চেষ্টা করুন।", "Too many requests; try again shortly."],
  AUDIT_UNAVAILABLE: [503, "অডিট লেখা যাচ্ছে না; বদল হয়নি।", "Audit unavailable; nothing was changed."],
};

export function fail(code) {
  const [status, bn, en] = M[code] ?? M.VALIDATION;
  throw new WebsiteDraftError(code, status, bn, en);
}

export function errorBody(code) {
  const [, bn, en] = M[code] ?? M.VALIDATION;
  return { error: { code, message: { bn, en } } };
}
