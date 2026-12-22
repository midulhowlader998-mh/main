// ধাপ ৭৯১–৭৯৫ সাপোর্ট ডেস্ক: প্রতিটি ত্রুটির বাংলা ও ইংরেজি বার্তা।
export class SupportDeskError extends Error {
  constructor(code, status = 400, details = undefined) {
    super(code); this.name = "SupportDeskError";
    this.code = code; this.status = status;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, status = 400, details) => {
  throw new SupportDeskError(code, status, details);
};
export const ERROR_TEXT = Object.freeze({
  VALIDATION: { bn: "তথ্য ঠিকভাবে দিন।", en: "Please correct the submitted details." },
  FORBIDDEN_FIELD: { bn: "এই তথ্য পাঠানো যাবে না।", en: "This field must not be submitted." },
  FORBIDDEN: { bn: "এই কাজের অনুমতি নেই।", en: "You are not allowed to do this." },
  STAFF_GRANT_NOT_BOUND: { bn: "সাপোর্ট কর্মীর অনুমতি বাঁধা নেই; তাই এই কাজ করা যাবে না।", en: "No support-staff grant is bound, so this action is denied." },
  NOT_FOUND: { bn: "টিকিটটি পাওয়া যায়নি।", en: "The ticket was not found." },
  ARTICLE_NOT_FOUND: { bn: "নির্দেশিকাটি পাওয়া যায়নি।", en: "The help article was not found." },
  SENSITIVE_INFO: { bn: "লেখায় পাসওয়ার্ড, একবারের কোড বা পেমেন্টের তথ্য আছে বলে মনে হচ্ছে; সেগুলো মুছে আবার পাঠান। সাপোর্টে এগুলো কখনো লিখবেন না।", en: "The text appears to contain a password, one-time code or payment details; remove them and resend. Never write those in support." },
  PLAIN_TEXT_ONLY: { bn: "শুধু সাধারণ লেখা চলবে; স্ক্রিপ্ট বা HTML চলবে না।", en: "Plain text only; scripts or HTML are not allowed." },
  INVALID_STATE: { bn: "বর্তমান অবস্থায় এই কাজ করা যাবে না।", en: "This cannot be done in the current state." },
  REASON_REQUIRED: { bn: "কারণ লিখতে হবে।", en: "A reason is required." },
  RESOLUTION_REQUIRED: { bn: "সমাধান হয়েছে বলতে হলে সমাধানের বিবরণ লিখতে হবে।", en: "Marking resolved requires a resolution summary." },
  GATE_FAILED: { bn: "নির্দেশিকা প্রকাশের শর্ত পূরণ হয়নি; বাংলা ও ইংরেজি দুই রূপই সম্পূর্ণ হতে হবে।", en: "The article publish gate is not met; both Bangla and English must be complete." },
  ARTICLE_EXISTS: { bn: "এই নির্দেশিকা আগেই আছে।", en: "This help article already exists." },
  ATTACHMENT_REJECTED: { bn: "এই সংযুক্তি গ্রহণ করা যাবে না; ছবি, PDF বা সাধারণ লেখার ফাইল নির্দিষ্ট আকারের মধ্যে দিন।", en: "This attachment cannot be accepted; use an image, PDF or plain-text file within the size limit." },
  ATTACHMENT_NOT_STORED: { bn: "সংযুক্তির সংরক্ষণ এখনো যুক্ত নয়; ফাইলটি সংরক্ষিত হয়নি, তাই নামানো যাবে না।", en: "Attachment storage is not connected yet; the file was not stored and cannot be downloaded." },
  REVISION_CONFLICT: { bn: "একই সঙ্গে অন্য কেউ বদলেছেন; সর্বশেষ রূপ দেখে আবার চেষ্টা করুন।", en: "Someone else changed this at the same time; reload and retry." },
  IDEMPOTENCY_CONFLICT: { bn: "একই অনুরোধ-চাবিতে ভিন্ন তথ্য এসেছে।", en: "The same request key arrived with different details." },
  LIMIT_REACHED: { bn: "সীমা পূর্ণ হয়েছে।", en: "The limit has been reached." },
  MODULE_DISABLED: { bn: "সাপোর্ট ডেস্কের নতুন কাজ বন্ধ আছে; নিজের টিকিট প্রত্যাহার ও বন্ধ করা তবু চলবে।", en: "New support-desk work is disabled; withdrawing or closing your own ticket still works." },
});
export const errorMessages = (code) =>
  ERROR_TEXT[code] ?? { bn: "সাপোর্ট ডেস্কের কাজটি করা যায়নি।", en: "The support desk action could not be completed." };
