// Teacher-dashboard errors (steps 341-345): stable code + HTTP status
// + bn/en message. Messages never carry row data, other teachers' or
// learners' ids, or secrets.
export class TeacherDashboardError extends Error {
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
  FORBIDDEN: [403, "শিক্ষক ড্যাশবোর্ড দেখার অনুমতি নেই।", "You do not have permission to view the teacher dashboard."],
  NOT_FOUND: [404, "শ্রেণি পাওয়া যায়নি।", "Class not found."],
  METHOD_NOT_ALLOWED: [405, "এই পদ্ধতি চলবে না।", "Method not allowed."],
  VALIDATION: [422, "তথ্য ঠিক নেই।", "Invalid input."],
  RATE_LIMITED: [429, "খুব বেশি অনুরোধ; একটু পরে চেষ্টা করুন।", "Too many requests; try again shortly."],
  AUDIT_UNAVAILABLE: [503, "অডিট লেখা যাচ্ছে না; তথ্য দেখানো হচ্ছে না।", "Audit unavailable; nothing is shown."],
  ASSIGNMENTS_UNAVAILABLE: [503, "শিক্ষকের শ্রেণি-দায়িত্ব এখন পাওয়া যাচ্ছে না; সংখ্যা দেখানো হচ্ছে না।", "Teacher class assignments are unavailable; no numbers are shown."],
  ADMIN_SCOPE_UNAVAILABLE: [503, "সব শ্রেণির সমষ্টি এখন পাওয়া যাচ্ছে না।", "The all-class aggregate is unavailable."],
  MARKING_UNAVAILABLE: [503, "বাকি খাতার তালিকা এখন পাওয়া যাচ্ছে না; পুরোনো সংখ্যা দেখানো হচ্ছে না।", "The pending-marking list is unavailable; stale numbers are not shown."],
};

export function fail(code, extra = undefined) {
  const [status, bn, en] = M[code] ?? M.VALIDATION;
  throw new TeacherDashboardError(code, status, bn, en, extra);
}

export function errorBody(code, extra = undefined) {
  const [, bn, en] = M[code] ?? M.VALIDATION;
  const body = { error: { code, message: { bn, en } } };
  if (extra !== undefined) body.error.detail = extra;
  return body;
}
