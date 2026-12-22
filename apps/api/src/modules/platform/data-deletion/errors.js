// ধাপ ৮৩১–৮৩৫ তথ্য মোছা: প্রতিটি ত্রুটির বাংলা ও ইংরেজি বার্তা।
export class DataDeletionError extends Error {
  constructor(code, status = 400, details = undefined) {
    super(code); this.name = "DataDeletionError";
    this.code = code; this.status = status;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, status = 400, details) => {
  throw new DataDeletionError(code, status, details);
};
export const ERROR_TEXT = Object.freeze({
  VALIDATION: { bn: "তথ্য ঠিকভাবে দিন।", en: "Please correct the submitted details." },
  FORBIDDEN_FIELD: { bn: "এই তথ্য পাঠানো যাবে না; মোছার লক্ষ্য শুধু নিজের হিসাব।", en: "This field must not be submitted; only your own account can be the deletion target." },
  FORBIDDEN: { bn: "এই কাজের অনুমতি নেই; কর্মী-অনুমতি বাঁধা না থাকলে কাজটি হয় না।", en: "You are not allowed to do this; without a bound staff grant the action is denied." },
  NOT_FOUND: { bn: "মোছার অনুরোধটি পাওয়া যায়নি।", en: "The deletion request was not found." },
  REQUEST_EXISTS: { bn: "একটি সক্রিয় মোছার অনুরোধ আগেই আছে ভিন্ন পরিধি নিয়ে।", en: "An active deletion request already exists with a different scope." },
  INVALID_STATE: { bn: "বর্তমান অবস্থায় এই কাজ করা যাবে না।", en: "This cannot be done in the current state." },
  CONFIRMATION_REQUIRED: { bn: "পরিণতি বুঝে নির্দিষ্ট বাক্যে নিশ্চিত করুন; মোছা অপরিবর্তনীয় হতে পারে।", en: "Confirm with the exact phrase after reading the consequences; deletion may be irreversible." },
  IDENTITY_PROOF_REQUIRED: { bn: "পরিচয় যাচাইয়ের সূত্র লাগবে; গোপন তথ্য পাঠাবেন না।", en: "An identity-verification reference is required; do not send secrets." },
  SELF_APPROVAL: { bn: "নিজের মোছার অনুরোধ নিজে অনুমোদন বা কার্যকর করা যাবে না।", en: "You cannot approve or execute your own deletion request." },
  APPROVAL_REQUIRED: { bn: "মালিকের নিশ্চিতকরণের পর ভিন্ন কর্মীর অনুমোদন ছাড়া মোছা শুরু হয় না।", en: "Deletion does not start without approval by a different staff member after the owner's confirmation." },
  LEGAL_RETENTION: { bn: "আইনি সংরক্ষণের বাধ্যবাধকতায় এই অংশ মোছা আটকানো আছে; কারণ অনুরোধে দেখা যাবে।", en: "This part is blocked from deletion by a legal retention obligation; the reason is shown on the request." },
  CERTIFICATE_NOT_READY: { bn: "সনদ তৈরি নয়: সব ধাপের মোছার প্রমাণ বা আইনি ব্যতিক্রম নথিভুক্ত হয়নি।", en: "No certificate yet: every step is not yet proven deleted or recorded as a legal exception." },
  REASON_REQUIRED: { bn: "কারণ লিখতে হবে।", en: "A reason is required." },
  PLAIN_TEXT_ONLY: { bn: "শুধু সাধারণ লেখা চলবে; স্ক্রিপ্ট, HTML বা বাইরের লিংক চলবে না।", en: "Plain text only; scripts, HTML or external links are not allowed." },
  SECRET_IN_TEXT: { bn: "লেখায় গোপন তথ্য রাখা যাবে না; সরিয়ে আবার দিন।", en: "Text must not contain secrets; remove them and resubmit." },
  REVISION_CONFLICT: { bn: "একই সঙ্গে অন্য কেউ বদলেছেন; সর্বশেষ রূপ দেখে আবার চেষ্টা করুন।", en: "Someone else changed this at the same time; reload and retry." },
  LIMIT_REACHED: { bn: "সীমা পূর্ণ হয়েছে।", en: "The limit has been reached." },
  MODULE_DISABLED: { bn: "নতুন অনুরোধ, নিশ্চিতকরণ, অনুমোদন ও মোছা বন্ধ আছে; অনুরোধ প্রত্যাহার তবু চলবে।", en: "New requests, confirmation, approval and deletion are disabled; withdrawing a request still works." },
});
export const errorMessages = (code) =>
  ERROR_TEXT[code] ?? { bn: "তথ্য মোছার কাজটি করা যায়নি।", en: "The data deletion action could not be completed." };
