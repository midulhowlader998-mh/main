// ধাপ ৯৮৬–৯৯০ সাইট অনুমতি: প্রতিটি ত্রুটির বাংলা ও ইংরেজি বার্তা।
export class SitePermissionError extends Error {
  constructor(code, status = 400, details = undefined) {
    super(code); this.name = "SitePermissionError";
    this.code = code; this.status = status;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, status = 400, details) => {
  throw new SitePermissionError(code, status, details);
};
export const ERROR_TEXT = Object.freeze({
  VALIDATION: { bn: "তথ্য ঠিকভাবে দিন।", en: "Please correct the submitted details." },
  FORBIDDEN_FIELD: { bn: "এই তথ্য পাঠানো যাবে না।", en: "This field must not be submitted." },
  FORBIDDEN: { bn: "এই কাজের অনুমতি নেই; কর্মী-ভূমিকা দিয়ে সাইটের অনুমতি পাওয়া যায় না।", en: "You are not allowed to do this; a staff role grants no site permission." },
  NOT_FOUND: { bn: "সাইট, সদস্য বা ভূমিকাটি পাওয়া যায়নি।", en: "The site, member or role was not found." },
  SITE_EXISTS: { bn: "এই সাইট আগেই আছে ভিন্ন বিবরণ নিয়ে।", en: "This site already exists with different details." },
  ROLE_EXISTS: { bn: "এই ভূমিকা আগেই আছে ভিন্ন অনুমতি নিয়ে।", en: "This role already exists with different permissions." },
  MEMBER_EXISTS: { bn: "এই ব্যক্তি আগেই সদস্য বা আমন্ত্রিত।", en: "This person is already a member or invited." },
  INVALID_STATE: { bn: "বর্তমান অবস্থায় এই কাজ করা যাবে না।", en: "This cannot be done in the current state." },
  OWNERSHIP_UNKNOWN: { bn: "সাইটের মালিকানা যাচাই করা যায়নি; যাচাই সংযুক্ত না থাকলে মালিক বসানো হয় না।", en: "Site ownership could not be verified; without a connected verifier no owner is seated." },
  PERMISSION_ESCALATION: { bn: "নিজের অনুমতির বাইরের অনুমতি কাউকে দেওয়া যাবে না।", en: "You cannot grant permissions beyond your own." },
  SELF_ROLE_CHANGE: { bn: "নিজের ভূমিকা নিজে বদলানো যাবে না।", en: "You cannot change your own role." },
  SELF_APPROVAL: { bn: "নিজের অনুরোধ বা নিজের জন্য অনুমতি নিজে অনুমোদন করা যাবে না; দ্বিতীয় ব্যক্তির অনুমোদন লাগবে।", en: "You cannot approve your own request or a grant to yourself; a second person must approve." },
  LAST_OWNER: { bn: "শেষ মালিককে সরানো, আটকানো বা নামানো যাবে না।", en: "The last owner cannot be removed, suspended or demoted." },
  INVITE_INVALID: { bn: "আমন্ত্রণটি বৈধ নয়, মেয়াদ শেষ বা অন্য কারও জন্য।", en: "The invitation is invalid, expired, or meant for someone else." },
  APPROVAL_REQUIRED: { bn: "সংবেদনশীল অনুমতির জন্য দ্বিতীয় ব্যক্তির অনুমোদন বাকি আছে।", en: "A second person's approval is still required for this sensitive grant." },
  REASON_REQUIRED: { bn: "কারণ লিখতে হবে।", en: "A reason is required." },
  PLAIN_TEXT_ONLY: { bn: "শুধু সাধারণ লেখা চলবে; স্ক্রিপ্ট, HTML বা বাইরের লিংক চলবে না।", en: "Plain text only; scripts, HTML or external links are not allowed." },
  SECRET_IN_TEXT: { bn: "লেখায় গোপন তথ্য রাখা যাবে না।", en: "Text must not contain secrets." },
  REVISION_CONFLICT: { bn: "একই সঙ্গে অন্য কেউ বদলেছেন; সর্বশেষ রূপ দেখে আবার চেষ্টা করুন।", en: "Someone else changed this at the same time; reload and retry." },
  LIMIT_REACHED: { bn: "সীমা পূর্ণ হয়েছে।", en: "The limit has been reached." },
  MODULE_DISABLED: { bn: "নতুন ভূমিকা, আমন্ত্রণ ও অনুমতি-দান বন্ধ আছে; প্রত্যাহার ও আটকানো তবু চলবে।", en: "New roles, invitations and grants are disabled; revoking and suspending still work." },
});
export const errorMessages = (code) =>
  ERROR_TEXT[code] ?? { bn: "সাইট অনুমতির কাজটি করা যায়নি।", en: "The site permission action could not be completed." };
