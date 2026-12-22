// ধাপ ৮২৬–৮৩০ গোপনীয়তা: প্রতিটি ত্রুটির বাংলা ও ইংরেজি বার্তা।
export class PrivacyError extends Error {
  constructor(code, status = 400, details = undefined) {
    super(code); this.name = "PrivacyError";
    this.code = code; this.status = status;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, status = 400, details) => {
  throw new PrivacyError(code, status, details);
};
export const ERROR_TEXT = Object.freeze({
  VALIDATION: { bn: "তথ্য ঠিকভাবে দিন।", en: "Please correct the submitted details." },
  FORBIDDEN_FIELD: { bn: "এই তথ্য পাঠানো যাবে না।", en: "This field must not be submitted." },
  FORBIDDEN: { bn: "এই কাজের অনুমতি নেই।", en: "You are not allowed to do this." },
  STAFF_GRANT_REQUIRED: { bn: "কর্মী ভূমিকার জন্য বাঁধা অনুমতি লাগবে।", en: "A bound staff grant is required for staff roles." },
  NOT_FOUND: { bn: "রেকর্ডটি পাওয়া যায়নি।", en: "The record was not found." },
  PLAIN_TEXT_ONLY: { bn: "শুধু সাধারণ লেখা চলবে; স্ক্রিপ্ট, HTML বা বাইরের লিংক চলবে না।", en: "Plain text only; scripts, HTML or external links are not allowed." },
  SENSITIVE_CONTEXT: { bn: "পাসওয়ার্ড, টোকেন বা গোপন তথ্য এখানে লিখবেন না।", en: "Do not write passwords, tokens or secrets here." },
  CONTACT_IN_TEXT: { bn: "লেখায় ইমেইল বা ফোন নম্বর লিখবেন না।", en: "Do not write an email address or phone number in the text." },
  CHILD_CONSENT_BLOCKED: { bn: "শিশু হিসাবে ঐচ্ছিক সম্মতি দেওয়া যায় না; অভিভাবকের সম্মতি এখানে প্রমাণিত নয়। প্রত্যাহার সবসময় করা যায়।", en: "Optional consent cannot be given from a child account; guardian consent is not proven here. Withdrawal is always possible." },
  CHILD_PERSONAL_INFO: { bn: "শিশুর ব্যক্তিগত তথ্য এখানে লেখা যাবে না।", en: "A child's personal information must not be written here." },
  CHILD_CATEGORY_BLOCKED: { bn: "এই তথ্য-শ্রেণি শিশুদের জন্য অনুমোদিত হতে পারে না।", en: "This data category can never be allowed for children." },
  CONSENT_NOT_EXPLICIT: { bn: "সম্মতি স্পষ্টভাবে নিশ্চিত করতে হবে; আগে থেকে টিক দেওয়া সম্মতি চলবে না।", en: "Consent must be explicitly confirmed; pre-ticked consent is not accepted." },
  NO_PUBLISHED_NOTICE: { bn: "এখনো কোনো প্রকাশিত গোপনীয়তা বিজ্ঞপ্তি নেই; সম্মতি নেওয়া যাবে না।", en: "There is no published privacy notice yet; consent cannot be taken." },
  STALE_NOTICE: { bn: "এটি চলতি প্রকাশিত বিজ্ঞপ্তি নয়; সর্বশেষটি পড়ে আবার চেষ্টা করুন।", en: "This is not the current published notice; read the latest and retry." },
  PURPOSE_NOT_ACTIVE: { bn: "এই উদ্দেশ্য এখন সক্রিয় নয়।", en: "This purpose is not active." },
  PURPOSE_EXISTS: { bn: "এই উদ্দেশ্য-চাবি আগেই আছে।", en: "This purpose key already exists." },
  NOT_CONSENT_BASIS: { bn: "এই উদ্দেশ্যের ঘোষিত ভিত্তি সম্মতি নয়; এখানে সম্মতি নেওয়া বা সংগ্রহের অনুমতি দেওয়া হয় না।", en: "This purpose's declared basis is not consent; consent is not taken and collection is not authorised here." },
  GATE_FAILED: { bn: "প্রকাশ-গেটের শর্ত পূরণ হয়নি; দুই ভাষা ও সব সক্রিয় উদ্দেশ্যের আবরণ লাগবে।", en: "The publish gate is not met; both languages and coverage of every active purpose are required." },
  VERSION_EXISTS: { bn: "এই সংস্করণ আগেই আছে; সংস্করণ বদলানো যায় না।", en: "This version already exists; versions are immutable." },
  VERSION_NOT_NEWER: { bn: "নতুন সংস্করণ আগের সব সংস্করণের চেয়ে বড় হতে হবে।", en: "A new version must be greater than every previous version." },
  INVALID_STATE: { bn: "বর্তমান অবস্থায় এই কাজ করা যাবে না।", en: "This cannot be done in the current state." },
  SELF_REVIEW: { bn: "নিজের তৈরি জিনিস নিজে সক্রিয় বা প্রকাশ করা যাবে না।", en: "You cannot activate or publish something you created." },
  REASON_REQUIRED: { bn: "কারণ লিখতে হবে।", en: "A reason is required." },
  IDENTITY_UNVERIFIED: { bn: "পরিচয় নিশ্চিত হয়নি; তথ্য দেওয়া বা অনুরোধ পূরণ করা যাবে না।", en: "Identity is not verified; data cannot be disclosed and the request cannot be fulfilled." },
  REVISION_CONFLICT: { bn: "একই সঙ্গে অন্য কেউ বদলেছেন; সর্বশেষ রূপ দেখে আবার চেষ্টা করুন।", en: "Someone else changed this at the same time; reload and retry." },
  IDEMPOTENCY_CONFLICT: { bn: "একই অনুরোধ-চাবিতে ভিন্ন তথ্য এসেছে।", en: "The same request key arrived with different details." },
  LIMIT_REACHED: { bn: "সীমা পূর্ণ হয়েছে।", en: "The limit has been reached." },
  RATE_LIMITED: { bn: "অনেকবার চেষ্টা হয়েছে; পরে আবার চেষ্টা করুন।", en: "Too many attempts; please try again later." },
  MODULE_DISABLED: { bn: "গোপনীয়তার নতুন লেখা বন্ধ আছে; সম্মতি-প্রত্যাহার ও অনুরোধ-প্রত্যাহার তবু চলবে।", en: "New privacy writes are disabled; consent withdrawal and request withdrawal still work." },
});
export const errorMessages = (code) =>
  ERROR_TEXT[code] ?? { bn: "গোপনীয়তার কাজটি করা যায়নি।", en: "The privacy action could not be completed." };
