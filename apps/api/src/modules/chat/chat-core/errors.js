export class ChatCoreError extends Error {
  constructor(code, message, status = 400, details = undefined) {
    super(message); this.name = "ChatCoreError"; this.code = code; this.status = status;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, message, status = 400, details) => { throw new ChatCoreError(code, message, status, details); };
export const ERROR_TEXT = Object.freeze({
  VALIDATION: { bn: "তথ্য ঠিকভাবে দিন।", en: "Please correct the submitted details." },
  FORBIDDEN_FIELD: { bn: "এই তথ্য পাঠানো যাবে না; পৌঁছানো, পড়া-চিহ্ন, অপঠিত সংখ্যা ও অবস্থা ব্যবস্থা নিজে হিসাব করে।", en: "This field must not be submitted; delivery, read receipts, unread counts and status are derived by the system." },
  NOT_FOUND: { bn: "এই কথোপকথন পাওয়া যায়নি।", en: "This conversation was not found." },
  FORBIDDEN: { bn: "এই কাজের অনুমতি নেই।", en: "You are not allowed to do this." },
  AUTH_REQUIRED: { bn: "বার্তার জন্য প্রবেশ করতে হবে; অতিথির জন্য চ্যাট নয়।", en: "Sign in to use chat; there is no guest chat." },
  CONTEXT_REQUIRED: { bn: "প্রসঙ্গ যাচাই ছাড়া কথোপকথন খোলে না; অপরিচিতকে সরাসরি বার্তা পাঠানো যায় না।", en: "A conversation needs a verified context; strangers cannot be messaged directly." },
  CHILD_SAFETY: { bn: "শিশু-নিরাপত্তা নিয়মে এটি আটকানো হয়েছে: যাচাইকৃত অভিভাবক বা শিক্ষকের পরিধির বাইরে প্রাপ্তবয়স্ক–অপ্রাপ্তবয়স্ক বার্তা নয়।", en: "Blocked by the child-safety rule: no adult–minor messaging outside a verified guardian or teacher scope." },
  PERSONAL_INFO: { bn: "অপ্রাপ্তবয়স্ক আছে এমন কথোপকথনে ব্যক্তিগত যোগাযোগের তথ্য দেওয়া যাবে না।", en: "Personal contact information must not be shared in a conversation involving a minor." },
  BLOCKED: { bn: "এই ব্যক্তির সঙ্গে বার্তা বন্ধ আছে।", en: "Messaging with this person is blocked." },
  INVALID_STATE: { bn: "কথোপকথনের বর্তমান অবস্থায় এই কাজ করা যাবে না।", en: "This action is not allowed in the conversation's current state." },
  VERSION_CONFLICT: { bn: "বার্তাটি বদলে গেছে; আবার দেখে চেষ্টা করুন।", en: "The message changed; review it and try again." },
  IDEMPOTENCY_CONFLICT: { bn: "একই চাবিতে ভিন্ন বার্তা পাঠানো যাবে না।", en: "The same client key cannot carry a different message." },
  SELF_ACTION: { bn: "নিজের বার্তায় নিজে অভিযোগ বা নিজেকে ব্লক করা যাবে না।", en: "You cannot report your own message or block yourself." },
  ATTACHMENT_NOT_CONNECTED: { bn: "ফাইল যাচাইয়ের ব্যবস্থা যুক্ত নেই, তাই সংযুক্তি গ্রহণ করা যাচ্ছে না।", en: "File verification is not connected, so attachments cannot be accepted." },
  ATTACHMENT_REJECTED: { bn: "এই ফাইল গ্রহণ করা যায়নি: ধরন, আকার বা যাচাইয়ে আটকেছে।", en: "This file was not accepted: type, size or verification failed." },
  SPAM: { bn: "এই বার্তা স্প্যাম হিসেবে আটকানো হয়েছে।", en: "This message was blocked as spam." },
  RATE_LIMITED: { bn: "খুব বেশি চেষ্টা হয়েছে; সীমা পেরিয়ে গেছে।", en: "Too many attempts; the limit has been reached." },
  MODULE_DISABLED: { bn: "বার্তা পাঠানো বন্ধ আছে; পড়া, অভিযোগ ও ব্লক চলবে।", en: "Sending is disabled; reading, reporting and blocking still work." },
  REASON_REQUIRED: { bn: "প্রতিটি ব্যবস্থায় কারণ লিখতে হবে।", en: "Every such action requires a written reason." },
  CONFLICT_OF_INTEREST: { bn: "নিজের বার্তা বা নিজের অভিযোগের সিদ্ধান্ত নিজে নেওয়া যাবে না।", en: "You cannot decide on your own message or your own report." },
});
