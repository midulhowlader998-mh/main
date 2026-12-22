// ধাপ ৭৫৬–৭৬০ ঘটনা মোকাবিলা: সব ত্রুটি, গুরুত্ব, অবস্থা ও
// বিজ্ঞপ্তির বার্তা বাংলা ও ইংরেজি দুই ভাষায়। ঘটনার বিবরণে
// গোপন মান বা শিশুর পরিচয় কখনো ফেরে না — শুধু শ্রেণি ও করণীয়।
export class IncidentHandlingError extends Error {
  constructor(code, status = 400, details = undefined) {
    super(ERROR_TEXT[code]?.en ?? "Incident request could not be completed.");
    this.name = "IncidentHandlingError"; this.code = code; this.status = status;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, status = 400, details) => {
  throw new IncidentHandlingError(code, status, details);
};
export const ERROR_TEXT = Object.freeze({
  VALIDATION: { bn: "তথ্য ঠিকভাবে দিন।", en: "Please correct the submitted details." },
  FORBIDDEN_FIELD: { bn: "এই তথ্য পাঠানো যাবে না।", en: "This field must not be submitted." },
  FORBIDDEN: { bn: "এই কাজের অনুমতি নেই।", en: "You are not allowed to do this." },
  NOT_FOUND: { bn: "চাওয়া ঘটনা পাওয়া যায়নি।", en: "The requested incident was not found." },
  RATE_LIMITED: { bn: "হার-সীমা পেরিয়ে গেছে; কিছুক্ষণ পরে আবার চেষ্টা করুন।", en: "Rate limit exceeded; please retry later." },
  IDEMPOTENCY_CONFLICT: { bn: "একই idempotency-চাবিতে ভিন্ন অনুরোধ পাঠানো যাবে না।", en: "The same idempotency key cannot be reused with a different request." },
  INVALID_TRANSITION: { bn: "ঘটনার এই অবস্থা থেকে ওই অবস্থায় যাওয়া যায় না।", en: "The incident cannot move from this state to that state." },
  COMMANDER_REQUIRED: { bn: "আগে ঘটনার দায়িত্বপ্রাপ্ত (commander) ঠিক করুন।", en: "Assign an incident commander first." },
  NOT_COMMANDER: { bn: "শুধু দায়িত্বপ্রাপ্ত commander এই কাজ করতে পারেন।", en: "Only the assigned incident commander can do this." },
  SEVERITY_FLOOR: { bn: "শিশু-নিরাপত্তা জড়িত ঘটনার গুরুত্ব high-এর নিচে নামানো যায় না।", en: "An incident involving child safety cannot go below high severity." },
  SEVERITY_DOWNGRADE_BLOCKED: { bn: "এখন গুরুত্ব নামানো যাবে না; কারণসহ সঠিক ভূমিকার সিদ্ধান্ত লাগবে।", en: "Severity cannot be lowered now; a reasoned decision by the right role is required." },
  CHILD_ESCALATION_PENDING: { bn: "শিশু-নিরাপত্তা উত্থাপন অপেক্ষমাণ; শিশু-নিরাপত্তা কর্মকর্তার ছাড়পত্র ছাড়া এগোনো যাবে না।", en: "A child-safety escalation is pending; a child-safety officer must clear it before proceeding." },
  CHILD_CLEAR_FORBIDDEN: { bn: "শিশু-নিরাপত্তা উত্থাপন শুধু শিশু-নিরাপত্তা কর্মকর্তা ছাড়তে পারেন, উত্থাপনকারী নিজে নন।", en: "Only a child-safety officer can clear the escalation, never the person who raised it." },
  POSTMORTEM_REQUIRED: { bn: "ঘটনা বন্ধের আগে অনুমোদিত postmortem (মূল-কারণ ও পুনরাবৃত্তি-রোধী কাজসহ) বাধ্যতামূলক।", en: "An approved postmortem with root cause and recurrence-prevention actions is required before closing." },
  POSTMORTEM_CAUSE_UNCONFIRMED: { bn: "মূল-কারণ নিশ্চিত নয়; অনুমানকে তথ্য হিসেবে লিখে postmortem অনুমোদন করা যায় না।", en: "The root cause is not confirmed; a guess cannot be approved as fact." },
  POSTMORTEM_SELF_APPROVAL: { bn: "postmortem লেখক বা commander নিজে তা অনুমোদন করতে পারেন না।", en: "The postmortem author or commander cannot approve it." },
  ACTIONS_OPEN: { bn: "পুনরাবৃত্তি-রোধী কাজ বাকি আছে; শেষ করুন অথবা পর্যালোচকের মওকুফ নিন।", en: "Recurrence-prevention actions are still open; complete them or get a reviewer waiver." },
  PUBLIC_UPDATE_REQUIRED: { bn: "গুরুতর ঘটনা বন্ধের আগে ব্যবহারকারীকে সৎ অবস্থা-বার্তা দেওয়া বাধ্যতামূলক।", en: "A public status update is required before closing a serious incident." },
  ACTION_ALREADY_CLOSED: { bn: "এই কাজের সিদ্ধান্ত ইতিমধ্যে দেওয়া হয়েছে।", en: "This action has already been decided." },
  MODULE_DISABLED: { bn: "ঘটনা মোকাবিলার সাধারণ লেখা বন্ধ আছে; শিশু-নিরাপত্তা উত্থাপন ও ছাড়পত্র তবু চলবে।", en: "General incident writes are disabled; child-safety escalation and clearance still work." },
});
export const errorMessages = (code) =>
  ERROR_TEXT[code] ?? { bn: "ঘটনা মোকাবিলার অনুরোধ সম্পন্ন করা যায়নি।", en: "Incident request could not be completed." };

export const SEVERITY_TEXT = Object.freeze({
  critical: { bn: "গুরুতর (critical)", en: "Critical" },
  high: { bn: "উচ্চ (high)", en: "High" },
  medium: { bn: "মাঝারি (medium)", en: "Medium" },
  low: { bn: "নিম্ন (low)", en: "Low" },
});
export const severityMessages = (severity) =>
  SEVERITY_TEXT[severity] ?? SEVERITY_TEXT.low;

export const STATUS_TEXT = Object.freeze({
  reported: { bn: "জানানো হয়েছে", en: "Reported" },
  triaged: { bn: "শ্রেণিবদ্ধ ও দায়িত্বপ্রাপ্ত", en: "Triaged" },
  contained: { bn: "নিয়ন্ত্রণে আনা হয়েছে", en: "Contained" },
  monitoring: { bn: "পর্যবেক্ষণে আছে", en: "Monitoring" },
  resolved: { bn: "সমাধান হয়েছে", en: "Resolved" },
  closed: { bn: "বন্ধ (postmortemসহ)", en: "Closed (with postmortem)" },
});
export const statusMessages = (status) =>
  STATUS_TEXT[status] ?? STATUS_TEXT.reported;

export const CATEGORY_TEXT = Object.freeze({
  outage: { bn: "সেবা বন্ধ", en: "Service outage" },
  data_risk: { bn: "তথ্য-ঝুঁকি", en: "Data risk" },
  payment_error: { bn: "অর্থ/পেমেন্ট ভুল", en: "Payment error" },
  security: { bn: "নিরাপত্তা ঘটনা", en: "Security incident" },
  child_safety: { bn: "শিশু-নিরাপত্তা", en: "Child safety" },
  other: { bn: "অন্যান্য", en: "Other" },
});
export const categoryMessages = (category) =>
  CATEGORY_TEXT[category] ?? CATEGORY_TEXT.other;

// বিজ্ঞপ্তির সৎ অবস্থা: পোর্ট অযুক্ত বা ব্যর্থ হলে not_sent —
// "পাঠানো হয়েছে" বলে ভান করা হয় না।
export const NOTIFICATION_TEXT = Object.freeze({
  sent: { bn: "বিজ্ঞপ্তি পাঠানো হয়েছে (পোর্ট নিশ্চিত করেছে)।", en: "Notification sent (confirmed by the port)." },
  not_sent: { bn: "বিজ্ঞপ্তি পাঠানো হয়নি — পোর্ট যুক্ত নেই বা পাঠাতে পারেনি।", en: "Notification not sent — no port is connected or it could not deliver." },
});
export const notificationMessages = (status) =>
  NOTIFICATION_TEXT[status] ?? NOTIFICATION_TEXT.not_sent;
