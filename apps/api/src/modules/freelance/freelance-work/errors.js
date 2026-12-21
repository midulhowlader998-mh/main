// Freelance-work errors (steps 431-435): stable code + HTTP status +
// bn/en message. Messages never carry row data, other tenants' ids,
// payment references, moderation internals, or secrets.
export class FreelanceWorkError extends Error {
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
  NOT_FOUND: [404, "কাজটি পাওয়া যায়নি।", "Job not found."],
  METHOD_NOT_ALLOWED: [405, "এই পদ্ধতি চলবে না।", "Method not allowed."],
  VALIDATION: [422, "তথ্য ঠিক নেই।", "Invalid input."],
  DIGITAL_ONLY: [422, "শুধু সম্পূর্ণ ডিজিটাল কাজই চলবে।", "Only fully digital work is allowed."],
  MODERATION_BLOCKED: [422, "বিবরণে নিষিদ্ধ বিষয় আছে; বাইরের যোগাযোগ বা অবৈধ কাজ চলবে না।", "The text contains prohibited content; off-platform contact or illegal work is not allowed."],
  CHILD_SAFETY_BLOCKED: [422, "শিশু-নিরাপত্তার কারণে এটি চলবে না।", "Blocked for child safety."],
  ADULT_VERIFICATION_REQUIRED: [403, "প্রাপ্তবয়স্ক যাচাই ছাড়া কাজ প্রকাশ করা যাবে না।", "Adult verification is required to publish a job."],
  PUBLISH_GATE_FAILED: [422, "প্রকাশের শর্ত পূরণ হয়নি।", "Publish requirements are not met."],
  MILESTONE_SUM_MISMATCH: [422, "মাইলফলকের যোগফল বাজেটের সঙ্গে মেলেনি।", "Milestone amounts do not add up to the budget."],
  MILESTONE_WARNING_UNACKNOWLEDGED: [422, "বড় কাজে মাইলফলক কম; সতর্কতা স্বীকার করে আবার চেষ্টা করুন।", "Large job with few milestones; acknowledge the warning and retry."],
  DUPLICATE_JOB: [409, "একই কাজ আগেই সক্রিয় আছে।", "The same job is already active."],
  VERSION_CONFLICT: [409, "কাজটি এর মধ্যে বদলে গেছে; আবার লোড করুন।", "The job changed meanwhile; reload it."],
  INVALID_TRANSITION: [409, "কাজের এই অবস্থা-বদল চলবে না।", "This job state change is not allowed."],
  JOB_LOCKED: [409, "এই অবস্থায় কাজ বদলানো যাবে না।", "The job cannot be changed in this state."],
  REASON_REQUIRED: [422, "কারণ লিখতে হবে।", "A reason is required."],
  SELF_MODERATION_FORBIDDEN: [403, "নিজের কাজে নিজে মডারেশন সিদ্ধান্ত দেওয়া যাবে না।", "You cannot moderate your own job."],
  PAYMENT_VERIFICATION_NOT_CONFIGURED: [503, "পরিশোধ-যাচাইয়ের ব্যবস্থা এখনো যুক্ত হয়নি; কাজ খসড়াতেই আছে।", "Payment verification is not connected yet; the job stays a draft."],
  PAYMENT_NOT_VERIFIED: [422, "পরিশোধ-সক্ষমতা যাচাই হয়নি; কাজ প্রকাশ হয়নি।", "Payment capability was not verified; the job was not published."],
  ESCROW_NOT_CONNECTED: [503, "এসক্রো এখনো যুক্ত হয়নি; নিয়োগ শুরু করা যাবে না।", "Escrow is not connected yet; hiring cannot start."],
  ESCROW_NOT_FUNDED: [422, "এসক্রোতে অর্থ আটকানো নিশ্চিত হয়নি; কাজ শুরু হয়নি।", "Escrow funding was not confirmed; work has not started."],
  COMPLETION_NOT_CONFIGURED: [503, "সমাপ্তি যাচাইয়ের ব্যবস্থা এখনো যুক্ত হয়নি।", "Completion verification is not connected yet."],
  COMPLETION_NOT_VERIFIED: [422, "সমাপ্তি নিশ্চিত হয়নি।", "Completion was not confirmed."],
  CONSENT_NOT_CONFIGURED: [503, "প্রস্তাবকারীদের সম্মতি যাচাইয়ের ব্যবস্থা এখনো যুক্ত হয়নি; বাজেট কমানো হয়নি।", "Proposer-consent verification is not connected yet; the budget was not reduced."],
  CONSENT_NOT_GIVEN: [422, "প্রস্তাবকারীদের সম্মতি পাওয়া যায়নি; বাজেট কমানো হয়নি।", "Proposer consent was not given; the budget was not reduced."],
  IDEMPOTENCY_CONFLICT: [409, "একই চাবিতে ভিন্ন তথ্য পাঠানো হয়েছে।", "Same key sent with different data."],
  RATE_LIMITED: [429, "খুব বেশি অনুরোধ; একটু পরে চেষ্টা করুন।", "Too many requests; try again shortly."],
  AUDIT_UNAVAILABLE: [503, "অডিট লেখা যাচ্ছে না; বদল হয়নি।", "Audit unavailable; nothing was changed."],
  LIMIT_EXCEEDED: [409, "সীমা পূর্ণ হয়ে গেছে।", "Limit reached."],
};

export function fail(code, extra = undefined) {
  const [status, bn, en] = M[code] ?? M.VALIDATION;
  throw new FreelanceWorkError(code, status, bn, en, extra);
}

export function errorBody(code, extra = undefined) {
  const [, bn, en] = M[code] ?? M.VALIDATION;
  const body = { error: { code, message: { bn, en } } };
  if (extra !== undefined) body.error.detail = extra;
  return body;
}
