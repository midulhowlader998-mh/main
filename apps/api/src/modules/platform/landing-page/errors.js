// ধাপ ৮৯৬–৯০০ ল্যান্ডিং পৃষ্ঠা: প্রতিটি ত্রুটির বাংলা ও ইংরেজি বার্তা।
export class LandingPageError extends Error {
  constructor(code, status = 400, details = undefined) {
    super(code); this.name = "LandingPageError";
    this.code = code; this.status = status;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, status = 400, details) => {
  throw new LandingPageError(code, status, details);
};
export const ERROR_TEXT = Object.freeze({
  VALIDATION: { bn: "তথ্য ঠিকভাবে দিন।", en: "Please correct the submitted details." },
  FORBIDDEN_FIELD: { bn: "এই তথ্য পাঠানো যাবে না; পাসওয়ার্ড, কার্ডের তথ্য, বানানো সাক্ষ্য/লোগো বা রূপান্তর-সংখ্যা এই পৃষ্ঠায় নেওয়া হয় না।", en: "This field must not be submitted; passwords, card details, invented testimonials/logos and conversion figures are never accepted here." },
  FORBIDDEN: { bn: "এই কাজের অনুমতি নেই; ভূমিকা ভাড়াটে-সদস্যপদ থেকেই আসে, কর্মী ভূমিকায় এই মডিউল খোলে না।", en: "You are not allowed to do this; roles come from tenant membership and staff roles do not open this module." },
  NOT_FOUND: { bn: "ল্যান্ডিং পৃষ্ঠাটি পাওয়া যায়নি।", en: "The landing page was not found." },
  SLUG_EXISTS: { bn: "একই ঠিকানা-নামের পৃষ্ঠা আগেই আছে ভিন্ন বিবরণ নিয়ে।", en: "A landing page with this slug already exists with different details." },
  SLUG_RESERVED: { bn: "এই ঠিকানা-নাম সংরক্ষিত, ব্যবহার করা যাবে না।", en: "This slug is reserved and cannot be used." },
  CLAIM_SOURCE_REQUIRED: { bn: "প্রতিটি দাবির উৎস লিখতে হবে; উৎস ছাড়া দাবি, সাক্ষ্য বা সংখ্যা প্রকাশ করা যাবে না।", en: "Every claim needs a stated source; claims, testimonials and figures without a source cannot be published." },
  FALSE_URGENCY: { bn: "চাপ-সৃষ্টিকারী মিথ্যা জরুরিত্ব (কাউন্টডাউন/শুধু আজই জাতীয় কথা) ব্যবহার করা যাবে না।", en: "Pressure-creating false urgency (countdowns, only-today wording) must not be used." },
  CONSENT_REQUIRED: { bn: "আগ্রহীর তথ্য নেওয়ার আগে উদ্দেশ্য জানিয়ে সম্মতি নিতে হবে; সম্মতি ছাড়া তথ্য নেওয়া হয়নি।", en: "Purpose must be stated and consent given before lead details are taken; nothing was collected without consent." },
  SENSITIVE_FIELD: { bn: "পাসওয়ার্ড বা কার্ডের তথ্য এখানে দেবেন না; তা সংগ্রহ করা হয় না এবং জমাটি নেওয়া হয়নি।", en: "Do not enter passwords or card details here; they are never collected and this submission was not accepted." },
  INVALID_STATE: { bn: "বর্তমান অবস্থায় এই কাজ করা যাবে না।", en: "This cannot be done in the current state." },
  CHILD_SAFETY: { bn: "শিশু/কিশোর সুরক্ষা শ্রেণির শর্ত পূরণ হয়নি: শিশু-নির্দেশিত পৃষ্ঠায় তথ্য-সংগ্রহ ও ঘটনা-মাপা বন্ধ, কিশোরের তথ্যে অভিভাবকের সম্মতি লাগবে।", en: "Child/teen safety conditions are not met: no lead collection or event tracking on child-directed pages, and teen leads need guardian consent." },
  PLAIN_TEXT_ONLY: { bn: "শুধু সাধারণ লেখা চলবে; স্ক্রিপ্ট, HTML বা বাইরের লিংক চলবে না।", en: "Plain text only; scripts, HTML or external links are not allowed." },
  SECRET_IN_CONTENT: { bn: "পৃষ্ঠায় গোপন তথ্য রাখা যাবে না; সরিয়ে আবার জমা দিন।", en: "Pages must not contain secrets; remove them and resubmit." },
  SELF_PUBLISH: { bn: "নিজের বানানো পৃষ্ঠা নিজে প্রকাশ করা যাবে না; প্রকাশের অনুমতি তৈরির অনুমতি থেকে আলাদা।", en: "You cannot publish your own landing page; publishing permission is separate from authoring permission." },
  LOOSENING_FORBIDDEN: { bn: "দর্শক-শ্রেণি বা প্রবেশাধিকারের শর্ত শিথিল করা যাবে না; শুধু কড়া করা যায়।", en: "Audience class or access conditions cannot be loosened; they can only be tightened." },
  REASON_REQUIRED: { bn: "কারণ লিখতে হবে।", en: "A reason is required." },
  REVISION_CONFLICT: { bn: "একই সঙ্গে অন্য কেউ বদলেছেন; সর্বশেষ রূপ দেখে আবার চেষ্টা করুন।", en: "Someone else changed this at the same time; reload and retry." },
  EVENT_EXISTS: { bn: "একই ঘটনা-পরিচয়ে ভিন্ন তথ্য আগেই লেখা আছে; দ্বৈত গণনা করা হয়নি।", en: "This event id was already recorded with different details; it was not counted twice." },
  LEAD_EXISTS: { bn: "একই আগ্রহী-জমার পরিচয়ে ভিন্ন তথ্য আগেই আছে; আবার নেওয়া হয়নি।", en: "This lead submission id already exists with different details; it was not taken again." },
  LIMIT_REACHED: { bn: "সীমা পূর্ণ হয়েছে।", en: "The limit has been reached." },
  MODULE_DISABLED: { bn: "নতুন পৃষ্ঠা, বদল, প্রকাশ, ঘটনা ও তথ্য-সংগ্রহ বন্ধ আছে; প্রত্যাহার, পরিবর্তন-চাওয়া ও কড়া করা তবু চলবে।", en: "New pages, edits, publishing, events and lead collection are disabled; withdrawing, requesting changes and tightening still work." },
});
export const errorMessages = (code) =>
  ERROR_TEXT[code] ?? { bn: "ল্যান্ডিং পৃষ্ঠার কাজটি করা যায়নি।", en: "The landing page action could not be completed." };
