// ধাপ ৯৮১–৯৮৫ ক্রাউডফান্ডিং আইনি দরজা: প্রতিটি ত্রুটির বাংলা ও
// ইংরেজি বার্তা। কোনো বার্তাই আইনি পরামর্শ বা আইনসম্মতির দাবি নয়।
export class CrowdfundingGateError extends Error {
  constructor(code, status = 400, details = undefined) {
    super(code); this.name = "CrowdfundingGateError";
    this.code = code; this.status = status;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, status = 400, details) => {
  throw new CrowdfundingGateError(code, status, details);
};
export const ERROR_TEXT = Object.freeze({
  VALIDATION: { bn: "তথ্য ঠিকভাবে দিন।", en: "Please correct the submitted details." },
  FORBIDDEN_FIELD: { bn: "এই তথ্য পাঠানো যাবে না; অর্থের পরিমাণ, পেমেন্ট/আইনি যাচাইয়ের অবস্থা, লাইসেন্স বা আইনসম্মতির দাবি, দরজার অবস্থা, বিপণন-সম্মতি, ব্যক্তিগত হিসাব বা যোগাযোগের কোনো ক্ষেত্র নেই।", en: "This field must not be submitted; there are no amount, payment/legal-verification status, licence or lawfulness-claim, gate-state, marketing-consent, personal-account or contact fields." },
  FORBIDDEN: { bn: "এই কাজের অনুমতি নেই; ভূমিকা ভাড়াটে-সদস্যপদ থেকেই আসে, কর্মী ভূমিকায় এই মডিউল খোলে না।", en: "You are not allowed to do this; roles come from tenant membership and staff roles do not open this module." },
  NOT_FOUND: { bn: "পর্যালোচনা বা আগ্রহের রেকর্ডটি পাওয়া যায়নি।", en: "The review or interest record was not found." },
  REVIEW_EXISTS: { bn: "একই চিহ্নে ভিন্ন পর্যালোচনা আগেই আছে; চিহ্ন স্থায়ী।", en: "A different review already uses this identifier; identifiers are permanent." },
  GATE_CLOSED: { bn: "ক্রাউডফান্ডিংয়ের দরজা বন্ধ; আইনি পর্যালোচনা, অনুমতির শর্ত ও অর্থ-সুরক্ষা সম্পূর্ণ যাচাই না হলে অর্থ সংগ্রহের কোনো পথ নেই। এটি আইনি পরামর্শ নয়।", en: "The crowdfunding gate is closed; without completed legal review, permission conditions and funds protection there is no path to collect money. This is not legal advice." },
  CONDITIONS_UNMET: { bn: "সব শর্ত পূরণ হয়নি; অপূর্ণ শর্ত থাকলে দরজা খোলার সিদ্ধান্ত হয় না।", en: "Not all conditions are met; the gate cannot be opened while any condition is unmet." },
  DERIVED_CONDITION: { bn: "এই শর্ত হাতে পূরণ বলে চিহ্নিত করা যায় না; এটি আইনি/লাইসেন্স বা পেমেন্ট যাচাই পোর্টের ফল থেকেই আসে।", en: "This condition cannot be marked met by hand; it derives only from the legal/licence or payment verification port." },
  SELF_REVIEW: { bn: "নিজের জমা দেওয়া পর্যালোচনা নিজে যাচাই, শর্ত-পূরণ বা দরজা খোলার সিদ্ধান্ত করা যাবে না।", en: "You cannot verify, mark conditions for, or open the gate on your own submitted review." },
  PROHIBITED_CLAIM: { bn: "লেখায় নিষিদ্ধ দাবি আছে; লাইসেন্সপ্রাপ্ত/আইনসম্মত নিশ্চয়তা, লাভের গ্যারান্টি বা ঝুঁকিহীনতার দাবি করা যাবে না।", en: "The text contains a prohibited claim; licensed/lawful certainty, guaranteed profit or no-risk claims are not allowed." },
  CONSENT_REQUIRED: { bn: "সম্মতি আবশ্যিক: আগ্রহ শুধু দরজার অবস্থা জানার জন্য, বিপণনের জন্য নয়; প্রাপ্তবয়স্ক ঘোষণাও লাগবে।", en: "Consent is required: interest is only for gate-status updates, never marketing; an adult attestation is also required." },
  INVALID_STATE: { bn: "বর্তমান অবস্থায় এই কাজ করা যাবে না।", en: "This cannot be done in the current state." },
  PLAIN_TEXT_ONLY: { bn: "শুধু সাধারণ লেখা চলবে; স্ক্রিপ্ট, HTML বা বাইরের লিংক চলবে না।", en: "Plain text only; scripts, HTML or external links are not allowed." },
  CONTACT_NOT_ALLOWED: { bn: "যোগাযোগ বা পেমেন্টের তথ্য (ইমেইল/ফোন/ব্যক্তিগত হিসাব নম্বর) দেওয়া যাবে না।", en: "Contact or payment details (email/phone/personal account number) must not be provided." },
  SECRET_IN_CONTENT: { bn: "লেখায় গোপন তথ্য রাখা যাবে না; সরিয়ে আবার জমা দিন।", en: "Content must not contain secrets; remove them and resubmit." },
  REASON_REQUIRED: { bn: "কারণ লিখতে হবে।", en: "A reason is required." },
  REVISION_CONFLICT: { bn: "একই সঙ্গে অন্য কেউ বদলেছেন; সর্বশেষ রূপ দেখে আবার চেষ্টা করুন।", en: "Someone else changed this at the same time; reload and retry." },
  IDEMPOTENCY_CONFLICT: { bn: "একই অনন্য চাবিতে ভিন্ন সিদ্ধান্ত জমা পড়েছে; আগের সিদ্ধান্তটিই বহাল।", en: "A different decision was submitted with the same idempotency key; the original decision stands." },
  LIMIT_REACHED: { bn: "সীমা পূর্ণ হয়েছে।", en: "The limit has been reached." },
  MODULE_DISABLED: { bn: "নতুন পর্যালোচনা, শর্ত-পূরণ, দরজা খোলা ও আগ্রহ নথিভুক্তি বন্ধ আছে; প্রত্যাহার, স্থগিত ও দরজা বন্ধের সিদ্ধান্ত তবু চলবে।", en: "New reviews, condition marking, gate opening and interest registration are disabled; withdrawing, suspending and closing decisions still work." },
});
export const errorMessages = (code) =>
  ERROR_TEXT[code] ?? { bn: "ক্রাউডফান্ডিং আইনি দরজার কাজটি করা যায়নি।", en: "The crowdfunding gate action could not be completed." };
