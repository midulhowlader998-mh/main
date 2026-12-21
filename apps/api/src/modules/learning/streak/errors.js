// Learning-streak errors (steps 326-330): stable code + HTTP status
// + bn/en message. Messages never carry row data, other learners'
// ids, source references, or secrets.
export class StreakError extends Error {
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
  FORBIDDEN: [403, "এই ধারাবাহিকতা দেখার অনুমতি নেই।", "You do not have permission to view this streak."],
  NOT_FOUND: [404, "পথ পাওয়া যায়নি।", "Path not found."],
  METHOD_NOT_ALLOWED: [405, "এই পদ্ধতি চলবে না।", "Method not allowed."],
  VALIDATION: [422, "তথ্য ঠিক নেই।", "Invalid input."],
  EVENT_NOT_VERIFIED: [422, "কার্যকলাপের প্রমাণ যাচাই হয়নি; গণনা হয়নি।", "Activity evidence was not verified; it was not counted."],
  IDEMPOTENCY_CONFLICT: [409, "একই চাবিতে ভিন্ন তথ্য পাঠানো হয়েছে।", "Same key sent with different data."],
  RATE_LIMITED: [429, "খুব বেশি অনুরোধ; একটু পরে চেষ্টা করুন।", "Too many requests; try again shortly."],
  AUDIT_UNAVAILABLE: [503, "অডিট লেখা যাচ্ছে না; বদল হয়নি।", "Audit unavailable; nothing was changed."],
  ACTIVITY_VERIFIER_UNAVAILABLE: [503, "কার্যকলাপ যাচাই এখন সম্ভব নয়; গণনা হয়নি।", "Activity verification is unavailable; nothing was counted."],
  GUARDIAN_LINK_UNAVAILABLE: [503, "অভিভাবক-সংযোগ যাচাই এখন সম্ভব নয়; ধারা দেখানো হচ্ছে না।", "Guardian-link verification is unavailable; the streak is not shown."],
  PAUSE_IN_PAST: [422, "ছুটি/বিরতি পেছনের তারিখে দেওয়া যায় না; আগাম ঘোষণা করুন।", "A pause cannot start in the past; declare it in advance."],
  PAUSE_TOO_LONG: [422, "একবারে সর্বোচ্চ ১৪ দিনের ছুটি/বিরতি দেওয়া যায়।", "A pause can be at most 14 days at a time."],
  PAUSE_OVERLAP: [409, "এই সময়ে ইতিমধ্যে ছুটি/বিরতি আছে।", "A pause already covers this period."],
  TEACHER_SCOPE_UNAVAILABLE: [503, "শিক্ষকের শ্রেণি-পরিধি যাচাই এখন সম্ভব নয়; সারাংশ দেখানো হচ্ছে না।", "Teacher class-scope verification is unavailable; the summary is not shown."],
  TIMEZONE_UNAVAILABLE: [503, "এলাকার সময়-অঞ্চল এখন পাওয়া যাচ্ছে না; অনুমানে দিন ধরা হচ্ছে না।", "Timezone is unavailable; the day is not guessed."],
};

export function fail(code, extra = undefined) {
  const [status, bn, en] = M[code] ?? M.VALIDATION;
  throw new StreakError(code, status, bn, en, extra);
}

export function errorBody(code, extra = undefined) {
  const [, bn, en] = M[code] ?? M.VALIDATION;
  const body = { error: { code, message: { bn, en } } };
  if (extra !== undefined) body.error.detail = extra;
  return body;
}
