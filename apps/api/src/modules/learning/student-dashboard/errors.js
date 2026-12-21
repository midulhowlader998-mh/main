// Student-dashboard errors (steps 346-350): stable code + HTTP
// status + bn/en message. Messages never carry row data, other
// learners' ids, source references, or secrets.
export class StudentDashboardError extends Error {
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
  FORBIDDEN: [403, "এই ড্যাশবোর্ড দেখার অনুমতি নেই।", "You do not have permission to view this dashboard."],
  NOT_FOUND: [404, "পথ পাওয়া যায়নি।", "Path not found."],
  METHOD_NOT_ALLOWED: [405, "এই পদ্ধতি চলবে না।", "Method not allowed."],
  VALIDATION: [422, "তথ্য ঠিক নেই।", "Invalid input."],
  RATE_LIMITED: [429, "খুব বেশি অনুরোধ; একটু পরে চেষ্টা করুন।", "Too many requests; try again shortly."],
  SOURCE_UNAVAILABLE: [503, "কোর্সের তথ্য এখন পাওয়া যাচ্ছে না; অনুমানে কিছু দেখানো হচ্ছে না।", "Course data is unavailable right now; nothing is being guessed."],
  GUARDIAN_LINK_UNAVAILABLE: [503, "অভিভাবক-সংযোগ যাচাই এখন সম্ভব নয়; ড্যাশবোর্ড দেখানো হচ্ছে না।", "Guardian-link verification is unavailable; the dashboard is not shown."],
  AUDIT_UNAVAILABLE: [503, "অডিট লেখা যাচ্ছে না; ড্যাশবোর্ড দেখানো হচ্ছে না।", "Audit is unavailable; the dashboard is not shown."],
};

export function fail(code, extra = undefined) {
  const [status, bn, en] = M[code] ?? M.VALIDATION;
  throw new StudentDashboardError(code, status, bn, en, extra);
}

export function errorBody(code, extra = undefined) {
  const [, bn, en] = M[code] ?? M.VALIDATION;
  const body = { error: { code, message: { bn, en } } };
  if (extra !== undefined) body.error.detail = extra;
  return body;
}
