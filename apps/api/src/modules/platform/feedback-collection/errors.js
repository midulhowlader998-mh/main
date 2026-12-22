// ধাপ ৮১১–৮১৫ প্রতিক্রিয়া সংগ্রহ: প্রতিটি ত্রুটির বাংলা ও ইংরেজি বার্তা।
export class FeedbackCollectionError extends Error {
  constructor(code, status = 400, details = undefined) {
    super(code); this.name = "FeedbackCollectionError";
    this.code = code; this.status = status;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, status = 400, details) => {
  throw new FeedbackCollectionError(code, status, details);
};
export const ERROR_TEXT = Object.freeze({
  VALIDATION: { bn: "তথ্য ঠিকভাবে দিন।", en: "Please correct the submitted details." },
  FORBIDDEN_FIELD: { bn: "এই তথ্য পাঠানো যাবে না।", en: "This field must not be submitted." },
  FORBIDDEN: { bn: "এই কাজের অনুমতি নেই।", en: "You are not allowed to do this." },
  STAFF_GRANT_REQUIRED: { bn: "কর্মী-অনুমতি বাঁধা নেই; এই কাজ করা যাবে না।", en: "No staff grant is bound; this action is denied." },
  NOT_FOUND: { bn: "প্রতিক্রিয়াটি পাওয়া যায়নি।", en: "The feedback item was not found." },
  PLAIN_TEXT_ONLY: { bn: "শুধু সাধারণ লেখা চলবে; স্ক্রিপ্ট, HTML বা বাইরের লিংক চলবে না।", en: "Plain text only; scripts, HTML or external links are not allowed." },
  SENSITIVE_CONTEXT: { bn: "পাসওয়ার্ড, টোকেন বা গোপন তথ্য প্রতিক্রিয়ায় পাঠানো যাবে না।", en: "Passwords, tokens or secrets must not be sent in feedback." },
  CONTACT_IN_TEXT: { bn: "লেখার ভেতরে ইমেইল বা ফোন নম্বর দেবেন না; যোগাযোগের সম্মতি আলাদাভাবে দিন।", en: "Do not put an email or phone number in the text; give contact consent separately." },
  CHILD_PERSONAL_INFO: { bn: "শিশুর প্রতিক্রিয়ায় ব্যক্তিগত তথ্য, যোগাযোগের সম্মতি বা সংযুক্তি চলবে না।", en: "A child's feedback must not contain personal information, contact consent or attachments." },
  INVALID_STATE: { bn: "বর্তমান অবস্থায় এই কাজ করা যাবে না।", en: "This cannot be done in the current state." },
  REASON_REQUIRED: { bn: "কারণ লিখতে হবে।", en: "A reason is required." },
  REVISION_CONFLICT: { bn: "একই সঙ্গে অন্য কেউ বদলেছেন; সর্বশেষ রূপ দেখে আবার চেষ্টা করুন।", en: "Someone else changed this at the same time; reload and retry." },
  IDEMPOTENCY_CONFLICT: { bn: "একই অনুরোধ-চাবিতে ভিন্ন তথ্য এসেছে।", en: "The same request key arrived with different details." },
  RATE_LIMITED: { bn: "অল্প সময়ে অনেক প্রতিক্রিয়া পাঠানো হয়েছে; পরে আবার চেষ্টা করুন।", en: "Too much feedback was sent in a short time; please try again later." },
  LIMIT_REACHED: { bn: "সীমা পূর্ণ হয়েছে।", en: "The limit has been reached." },
  ATTACHMENT_REJECTED: { bn: "সংযুক্তি গ্রহণ করা যায়নি; শুধু ছোট ছবির তথ্য চলবে, ফাইল নিজে নয়।", en: "The attachment was rejected; only small image metadata is accepted, not the file itself." },
  MODULE_DISABLED: { bn: "প্রতিক্রিয়ার নতুন লেখা বন্ধ আছে; নিজের প্রতিক্রিয়া প্রত্যাহার তবু চলবে।", en: "New feedback writes are disabled; withdrawing your own feedback still works." },
});
export const errorMessages = (code) =>
  ERROR_TEXT[code] ?? { bn: "প্রতিক্রিয়ার কাজটি করা যায়নি।", en: "The feedback action could not be completed." };
