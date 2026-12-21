// Mistake-notebook errors (steps 321-325): stable code + HTTP status
// + bn/en message. Messages never carry row data, other learners'
// ids, answers, or secrets. Language is supportive, never shaming.
export class MistakeNotebookError extends Error {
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
  FORBIDDEN: [403, "এই ভুলের খাতা দেখার অনুমতি নেই।", "You do not have permission to view this mistake notebook."],
  NOT_FOUND: [404, "ভুলের নথি পাওয়া যায়নি।", "Mistake entry not found."],
  METHOD_NOT_ALLOWED: [405, "এই পদ্ধতি চলবে না; ভুলের নথি মোছা যায় না।", "Method not allowed; mistake entries cannot be deleted."],
  VALIDATION: [422, "তথ্য ঠিক নেই।", "Invalid input."],
  REVIEW_UNGRADED: [409, "এই নথির সঠিক উত্তর উৎসে নেই, তাই সংশোধন যাচাই করা যাচ্ছে না; অবস্থা বদলায়নি।", "The source has no correct answer for this entry, so the correction cannot be verified; nothing changed."],
  IDEMPOTENCY_CONFLICT: [409, "একই চাবিতে ভিন্ন তথ্য পাঠানো হয়েছে।", "Same key sent with different data."],
  RATE_LIMITED: [429, "খুব বেশি অনুরোধ; একটু পরে চেষ্টা করুন।", "Too many requests; try again shortly."],
  AUDIT_UNAVAILABLE: [503, "অডিট লেখা যাচ্ছে না; বদল হয়নি।", "Audit unavailable; nothing was changed."],
  SOURCE_UNAVAILABLE: [503, "নথিভুক্ত চেষ্টার উৎস এখন পাওয়া যাচ্ছে না; খাতা খালি বা হালনাগাদ বলে দাবি করা হচ্ছে না।", "The recorded-attempt source is unavailable; the notebook is not claimed empty or up to date."],
  GUARDIAN_LINK_UNAVAILABLE: [503, "অভিভাবক-সংযোগ যাচাই এখন সম্ভব নয়; সারাংশ দেখানো হচ্ছে না।", "Guardian-link verification is unavailable; the summary is not shown."],
  TEACHER_SCOPE_UNAVAILABLE: [503, "শিক্ষকের শ্রেণি-পরিধি যাচাই এখন সম্ভব নয়; সারাংশ দেখানো হচ্ছে না।", "Teacher class-scope verification is unavailable; the summary is not shown."],
};

export function fail(code, extra = undefined) {
  const [status, bn, en] = M[code] ?? M.VALIDATION;
  throw new MistakeNotebookError(code, status, bn, en, extra);
}

export function errorBody(code, extra = undefined) {
  const [, bn, en] = M[code] ?? M.VALIDATION;
  const body = { error: { code, message: { bn, en } } };
  if (extra !== undefined) body.error.detail = extra;
  return body;
}
