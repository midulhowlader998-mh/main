// Institution-dashboard errors (steps 351-355): stable code + HTTP
// status + bn/en message. Messages never carry another tenant's ids,
// individual child data, or source-port internals.
export class InstitutionDashboardError extends Error {
  constructor(code, status, bn, en) {
    super(en);
    this.code = code;
    this.status = status;
    this.messages = { bn, en };
  }
}

const M = {
  UNAUTHENTICATED: [401, "লগইন করা নেই।", "Not signed in."],
  FORBIDDEN: [403, "এই ড্যাশবোর্ড দেখার অনুমতি নেই।",
    "You do not have permission to view this dashboard."],
  NOT_FOUND: [404, "ড্যাশবোর্ড পাওয়া যায়নি।", "Dashboard not found."],
  METHOD_NOT_ALLOWED: [405, "এই পদ্ধতি চলবে না।", "Method not allowed."],
  VALIDATION: [422, "তথ্য ঠিক নেই।", "Invalid input."],
  RATE_LIMITED: [429, "খুব বেশি অনুরোধ; একটু পরে চেষ্টা করুন।",
    "Too many requests; try again shortly."],
  AUDIT_UNAVAILABLE: [503, "অডিট লেখা যাচ্ছে না; তথ্য দেখানো হয়নি।",
    "Audit unavailable; nothing was shown."],
};

export function fail(code) {
  const [status, bn, en] = M[code] ?? M.VALIDATION;
  throw new InstitutionDashboardError(code, status, bn, en);
}

export function errorBody(code) {
  const [, bn, en] = M[code] ?? M.VALIDATION;
  return { error: { code, message: { bn, en } } };
}
