export class ModerationError extends Error {
  constructor(code, message, status = 400, details = undefined) {
    super(message); this.name = "ModerationError"; this.code = code; this.status = status;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, message, status = 400, details) => { throw new ModerationError(code, message, status, details); };
export const ERROR_TEXT = Object.freeze({
  VALIDATION: { bn: "তথ্য ঠিকভাবে দিন।", en: "Please correct the submitted details." },
  FORBIDDEN_FIELD: { bn: "এই তথ্য পাঠানো যাবে না; লেখক, অবস্থা, অগ্রাধিকার ও সংখ্যা ব্যবস্থা নিজে হিসাব করে।", en: "This field must not be submitted; author, state, priority and counts are derived by the system." },
  NOT_FOUND: { bn: "এই মডারেশন মামলা পাওয়া যায়নি।", en: "This moderation case was not found." },
  FORBIDDEN: { bn: "এই কাজের অনুমতি নেই।", en: "You are not allowed to do this." },
  AUTH_REQUIRED: { bn: "অভিযোগ বা আপিল করতে প্রবেশ করতে হবে।", en: "Sign in to report or appeal." },
  AGE_RESTRICTED: { bn: "মডারেটরের কাজ প্রাপ্তবয়স্কদের জন্য।", en: "Moderator work is for adults." },
  INVALID_STATE: { bn: "মামলার বর্তমান অবস্থায় এই কাজ করা যাবে না।", en: "This action is not allowed in the case's current state." },
  SELF_ACTION: { bn: "নিজের বিষয়বস্তুতে নিজে অভিযোগ করা যাবে না।", en: "You cannot report your own content." },
  CONFLICT_OF_INTEREST: { bn: "নিরপেক্ষতা রক্ষায় এই মামলার সিদ্ধান্ত আপনি নিতে পারবেন না; অন্য মডারেটর দেখবেন।", en: "To keep this neutral you cannot decide this case; a different moderator will review it." },
  REASON_REQUIRED: { bn: "প্রতিটি সিদ্ধান্তে নীতির ধারা ও কারণ লিখতে হবে।", en: "Every decision requires a policy clause and a written reason." },
  POLICY_CLAUSE: { bn: "নীতিমালার এই ধারা এই সিদ্ধান্তে প্রযোজ্য নয়।", en: "This policy clause does not apply to this decision." },
  DISPROPORTIONATE: { bn: "অপরাধের গুরুত্ব ও আগের ইতিহাস অনুযায়ী এই শাস্তির ধাপ প্রযোজ্য নয়।", en: "This sanction step is not proportionate to the severity and prior history." },
  PERSONAL_INFO: { bn: "ব্যক্তিগত যোগাযোগের তথ্য এখানে লেখা যাবে না।", en: "Personal contact information must not be written here." },
  MONEY_NOT_ALLOWED: { bn: "মডারেশনে টাকার সিদ্ধান্ত হয় না; অর্থের বিষয় বিরোধ ও খাতার নিয়মে যাবে।", en: "Moderation does not decide money; money matters go through dispute and ledger rules." },
  NO_SILENT_DELETION: { bn: "মডারেশনে বিষয়বস্তু মোছা হয় না; লুকানো ফেরতযোগ্য এবং কারণসহ লেখা থাকে।", en: "Moderation never deletes content; hiding is reversible and recorded with a reason." },
  CONTENT_PORT_NOT_CONNECTED: { bn: "বিষয়বস্তুর তথ্য যাচাইয়ের সংযোগ নেই, তাই অভিযোগ জমা নেওয়া যাচ্ছে না।", en: "The content lookup is not connected, so the report cannot be accepted." },
  EFFECT_FAILED: { bn: "ব্যবস্থা কার্যকর করা যায়নি, তাই সিদ্ধান্ত লেখা হয়নি।", en: "The action could not be applied, so no decision was recorded." },
  RATE_LIMITED: { bn: "খুব বেশি চেষ্টা হয়েছে; সীমা পেরিয়ে গেছে।", en: "Too many attempts; the limit has been reached." },
  MODULE_DISABLED: { bn: "স্বয়ংক্রিয় চিহ্ন নেওয়া বন্ধ আছে; অভিযোগ, সিদ্ধান্ত ও আপিল চলবে।", en: "Automated flags are paused; reports, decisions and appeals still work." },
});
