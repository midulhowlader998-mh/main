export class PersonalProjectError extends Error {
  constructor(code, message, status = 400, details = undefined) {
    super(message); this.name = "PersonalProjectError"; this.code = code; this.status = status;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, message, status = 400, details) => { throw new PersonalProjectError(code, message, status, details); };
export const ERROR_TEXT = Object.freeze({
  VALIDATION: { bn: "তথ্য ঠিকভাবে দিন।", en: "Please correct the submitted details." },
  FORBIDDEN_FIELD: { bn: "এই তথ্য পাঠানো যাবে না; অগ্রগতি, সহযোগী ও দৃশ্যমানতা ব্যবস্থা নিজে হিসাব করে।", en: "This field must not be submitted; progress, collaborators and visibility are derived by the system." },
  NOT_FOUND: { bn: "প্রজেক্ট পাওয়া যায়নি।", en: "Project not found." },
  FORBIDDEN: { bn: "এই কাজের অনুমতি নেই।", en: "You are not allowed to do this." },
  INVALID_STATE: { bn: "প্রজেক্টের বর্তমান অবস্থায় এই কাজ করা যাবে না।", en: "This action is not allowed in the project's current state." },
  VERSION_CONFLICT: { bn: "প্রজেক্ট বদলে গেছে; আবার দেখে চেষ্টা করুন।", en: "The project changed; review it and try again." },
  EXPLICIT_SHARE_REQUIRED: { bn: "ভাগ করতে হলে স্পষ্টভাবে নিশ্চিত করতে হবে।", en: "Sharing requires explicit confirmation." },
  DIRECTORY_UNAVAILABLE: { bn: "প্রাপকের পরিচয় যাচাইয়ের ব্যবস্থা যুক্ত নেই, তাই ভাগ করা হয়নি।", en: "Recipient verification is not connected, so nothing was shared." },
  RECIPIENT_NOT_FOUND: { bn: "এই প্রাপককে যাচাই করা যায়নি, তাই ভাগ করা হয়নি।", en: "This recipient could not be verified, so nothing was shared." },
  LINK_INVALID: { bn: "লিংকটি বৈধ নয় বা প্রত্যাহার করা হয়েছে।", en: "This link is not valid or has been revoked." },
  ATTACHMENT_REJECTED: { bn: "এই ফাইল সংযুক্ত করা যাবে না।", en: "This file cannot be attached." },
  RATE_LIMITED: { bn: "খুব বেশি চেষ্টা হয়েছে; পরে আবার চেষ্টা করুন।", en: "Too many attempts; please try again later." },
  MODULE_DISABLED: { bn: "ব্যক্তিগত প্রজেক্টে লেখা বন্ধ আছে; দেখা, রপ্তানি ও প্রত্যাহার চলবে।", en: "Writing to personal projects is disabled; viewing, export and revocation still work." },
  CONFIRM_REQUIRED: { bn: "এই কাজের জন্য স্পষ্ট নিশ্চিতকরণ দরকার।", en: "Explicit confirmation is required for this action." },
  OWNER_CLOSED: { bn: "মালিকের হিসাব বন্ধ থাকায় প্রজেক্ট বদলানো যাবে না।", en: "The project cannot be changed while the owner's account is closed." },
});
