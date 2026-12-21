// Progress-report errors (steps 376-380): stable code + HTTP status
// + bn/en message. Messages never carry row data, another learner's
// id, grades, or secrets.
export class ProgressReportError extends Error {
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
  FORBIDDEN: [403, "এই প্রতিবেদন তৈরির অনুমতি নেই।", "You do not have permission to create this report."],
  NOT_FOUND: [404, "প্রতিবেদন পাওয়া যায়নি।", "Report not found."],
  METHOD_NOT_ALLOWED: [405, "এই পদ্ধতি চলবে না।", "Method not allowed."],
  VALIDATION: [422, "তথ্য ঠিক নেই।", "Invalid input."],
  RECIPIENT_NOT_AUTHORIZED: [422, "প্রাপক এই প্রতিবেদন পাওয়ার অনুমোদিত নন; প্রতিবেদন তৈরি হয়নি।", "A recipient is not authorized for this report; no report was created."],
  REPORT_TOO_LARGE: [422, "পরিধি খুব বড়; ছোট পরিধি বেছে নিন।", "The scope is too large; choose a smaller scope."],
  RATE_LIMITED: [429, "খুব বেশি অনুরোধ; একটু পরে চেষ্টা করুন।", "Too many requests; try again shortly."],
  AUDIT_UNAVAILABLE: [503, "অডিট লেখা যাচ্ছে না; প্রতিবেদন দেখানো হচ্ছে না।", "Audit unavailable; nothing is shown."],
  GUARDIAN_LINK_UNAVAILABLE: [503, "অভিভাবক সম্পর্ক যাচাই এখন পাওয়া যাচ্ছে না; প্রতিবেদন দেখানো হচ্ছে না।", "Guardian verification is unavailable; no report is shown."],
  TEACHER_SCOPE_UNAVAILABLE: [503, "শিক্ষকের পরিধি যাচাই এখন পাওয়া যাচ্ছে না; প্রতিবেদন তৈরি হয়নি।", "Teacher scope verification is unavailable; no report was created."],
  ROSTER_UNAVAILABLE: [503, "শিক্ষার্থী তালিকা এখন পাওয়া যাচ্ছে না; প্রতিবেদন তৈরি হয়নি।", "The learner roster is unavailable; no report was created."],
  REPORT_DATA_UNAVAILABLE: [503, "কোনো উৎসের তথ্যই এখন পাওয়া যাচ্ছে না; খালি প্রতিবেদন তৈরি হয়নি।", "No source data is available; no empty report was created."],
  EXPORT_UNAVAILABLE: [503, "রপ্তানি সেবা এখন পাওয়া যাচ্ছে না; কোনো ফাইল তৈরি হয়নি।", "Export is unavailable; no file was created."],
};

export function fail(code, extra = undefined) {
  const [status, bn, en] = M[code] ?? M.VALIDATION;
  throw new ProgressReportError(code, status, bn, en, extra);
}

export function errorBody(code, extra = undefined) {
  const [, bn, en] = M[code] ?? M.VALIDATION;
  const body = { error: { code, message: { bn, en } } };
  if (extra !== undefined) body.error.detail = extra;
  return body;
}
