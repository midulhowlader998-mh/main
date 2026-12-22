// ধাপ ৯৪১–৯৪৫ হেল্পডেস্ক: প্রতিটি ত্রুটির বাংলা ও ইংরেজি বার্তা।
// বার্তায় ভেতরের বিবরণ, অন্যের তথ্য বা গোপন মান কখনো থাকে না।
export class HelpdeskError extends Error {
  constructor(code, status = 400, details = undefined) {
    super(code); this.name = "HelpdeskError";
    this.code = code; this.status = status;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, status = 400, details) => {
  throw new HelpdeskError(code, status, details);
};
export const ERROR_TEXT = Object.freeze({
  VALIDATION: { bn: "তথ্য ঠিকভাবে দিন।", en: "Please correct the submitted details." },
  FORBIDDEN_FIELD: { bn: "এই তথ্য পাঠানো যাবে না।", en: "This field must not be submitted." },
  FORBIDDEN: { bn: "এই কাজের অনুমতি নেই।", en: "You are not allowed to do this." },
  NOT_FOUND: { bn: "টিকিটটি পাওয়া যায়নি।", en: "The ticket was not found." },
  QUEUE_NOT_FOUND: { bn: "এই শ্রেণির সারি পাওয়া যায়নি।", en: "No queue was found for this category." },
  QUEUE_INACTIVE: { bn: "এই সারি এখন বন্ধ; নতুন টিকিট নেওয়া হচ্ছে না।", en: "This queue is closed; it is not taking new tickets." },
  QUEUE_EXISTS: { bn: "এই শ্রেণির সারি আগেই আছে।", en: "A queue for this category already exists." },
  SENSITIVE_INFO: { bn: "লেখায় পাসওয়ার্ড, একবারের কোড বা পেমেন্টের তথ্য আছে বলে মনে হচ্ছে; সেগুলো মুছে আবার পাঠান। হেল্পডেস্কে এগুলো কখনো লিখবেন না।", en: "The text appears to contain a password, one-time code or payment details; remove them and resend. Never write those in the helpdesk." },
  PLAIN_TEXT_ONLY: { bn: "শুধু সাধারণ লেখা চলবে; স্ক্রিপ্ট বা HTML চলবে না।", en: "Plain text only; scripts or HTML are not allowed." },
  INVALID_STATE: { bn: "বর্তমান অবস্থায় এই কাজ করা যাবে না।", en: "This cannot be done in the current state." },
  REASON_REQUIRED: { bn: "কারণ লিখতে হবে।", en: "A reason is required." },
  RESOLUTION_REQUIRED: { bn: "সমাধান হয়েছে বলতে হলে সমাধানের বিবরণ লিখতে হবে।", en: "Marking resolved requires a resolution summary." },
  ASSIGNEE_NOT_MEMBER: { bn: "দায়িত্ব দেওয়ার ব্যক্তি এই ভাড়াটের সদস্য বলে যাচাই হয়নি।", en: "The assignee could not be verified as a member of this tenant." },
  ATTACHMENT_REJECTED: { bn: "এই সংযুক্তি গ্রহণ করা যাবে না; ছবি, PDF বা সাধারণ লেখার ফাইল নির্দিষ্ট আকারের মধ্যে দিন।", en: "This attachment cannot be accepted; use an image, PDF or plain-text file within the size limit." },
  ATTACHMENT_NOT_AVAILABLE: { bn: "সংযুক্তিটি এখন নামানো যাবে না; ফাইল যাচাই বা ফাইল-ব্যবস্থা এখনো যুক্ত নয়।", en: "This attachment cannot be downloaded yet; file verification or the file service is not connected." },
  REVISION_CONFLICT: { bn: "একই সঙ্গে অন্য কেউ বদলেছেন; সর্বশেষ রূপ দেখে আবার চেষ্টা করুন।", en: "Someone else changed this at the same time; reload and retry." },
  IDEMPOTENCY_CONFLICT: { bn: "একই অনুরোধ-চাবিতে ভিন্ন তথ্য এসেছে।", en: "The same request key arrived with different details." },
  LIMIT_REACHED: { bn: "সীমা পূর্ণ হয়েছে।", en: "The limit has been reached." },
  MODULE_DISABLED: { bn: "হেল্পডেস্কের নতুন কাজ বন্ধ আছে; নিজের টিকিট প্রত্যাহার ও সারি বন্ধ করা তবু চলবে।", en: "New helpdesk work is disabled; withdrawing your own ticket and closing a queue still work." },
});
export const errorMessages = (code) =>
  ERROR_TEXT[code] ?? { bn: "হেল্পডেস্কের কাজটি করা যায়নি।", en: "The helpdesk action could not be completed." };
