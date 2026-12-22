// ধাপ ৬৩১–৬৩৫ মডেল রাউটিং: সব ত্রুটি-বার্তা বাংলা ও ইংরেজি দুই ভাষায়।
// ভিতরের বিবরণ (অন্য ভাড়াটের অস্তিত্ব, সরবরাহকারীর গোপন তথ্য) ফাঁস হয় না।
export class ModelRoutingError extends Error {
  constructor(code, status = 400, details = undefined) {
    super(ERROR_TEXT[code]?.en ?? "Model routing request could not be completed.");
    this.name = "ModelRoutingError"; this.code = code; this.status = status;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, status = 400, details) => {
  throw new ModelRoutingError(code, status, details);
};
export const ERROR_TEXT = Object.freeze({
  VALIDATION: { bn: "তথ্য ঠিকভাবে দিন।", en: "Please correct the submitted details." },
  FORBIDDEN_FIELD: { bn: "এই তথ্য পাঠানো যাবে না।", en: "This field must not be submitted." },
  FORBIDDEN: { bn: "এই কাজের অনুমতি নেই।", en: "You are not allowed to do this." },
  NOT_FOUND: { bn: "চাওয়া তথ্য পাওয়া যায়নি।", en: "The requested item was not found." },
  MODEL_EXISTS: { bn: "এই মডেল আগে থেকেই নিবন্ধিত।", en: "This model is already registered." },
  RULE_EXISTS: { bn: "এই নিয়ম আগে থেকেই আছে।", en: "This rule already exists." },
  OVERRIDE_EXISTS: { bn: "এই ভাড়াটে-বদল আগে থেকেই আছে।", en: "This tenant override already exists." },
  UNKNOWN_MODEL: { bn: "নিয়মে অজানা মডেল রাখা যায় না।", en: "A rule cannot reference an unregistered model." },
  OVERRIDE_NOT_SUBSET: {
    bn: "ভাড়াটে-বদল প্ল্যাটফর্ম নিয়মের বাইরে যেতে পারে না; শুধু সংকীর্ণ করা যায়।",
    en: "A tenant override cannot go beyond platform rules; it may only narrow them." },
  NO_ROUTE: {
    bn: "এই কাজের জন্য কোনো রাউটিং নিয়ম মেলেনি; অনুমানে কোনো মডেল বেছে নেওয়া হয়নি।",
    en: "No routing rule matches this task; no model was guessed." },
  NO_ELIGIBLE_MODEL: {
    bn: "নিয়ম মিললেও কোনো মডেল সব শর্ত পূরণ করেনি; ডাক পাঠানো হয়নি।",
    en: "A rule matched but no model met every condition; nothing was dispatched." },
  ROUTE_CONFLICT: {
    bn: "সমান অগ্রাধিকারের দুটি নিয়মে দ্বন্দ্ব আছে; সিদ্ধান্ত নেওয়া হয়নি।",
    en: "Two rules of equal priority conflict; no decision was made." },
  MODULE_DISABLED: {
    bn: "মডেল রাউটিংয়ের নতুন লেখা বন্ধ আছে; বন্ধ করা তবু চলবে।",
    en: "New model-routing writes are disabled; disabling still works." },
  LIMIT_REACHED: { bn: "সীমা পূর্ণ হয়েছে।", en: "The limit has been reached." },
});
export const errorMessages = (code) =>
  ERROR_TEXT[code] ?? { bn: "মডেল রাউটিং অনুরোধ সম্পন্ন করা যায়নি।",
    en: "Model routing request could not be completed." };
// বাদ-পড়ার কারণ: সিদ্ধান্তে কোড থাকে, পর্দা/উত্তরে দুই ভাষার লেখা।
export const SKIP_REASON_TEXT = Object.freeze({
  model_disabled: { bn: "মডেল বন্ধ আছে", en: "Model is disabled" },
  capability_missing: { bn: "আবশ্যক সক্ষমতা ঘোষিত নেই", en: "Required capability is not declared" },
  modality_missing: { bn: "মাধ্যম ঘোষিত নেই", en: "Modality is not declared" },
  language_not_declared: { bn: "ভাষা ঘোষিত নেই", en: "Language is not declared for this model" },
  context_too_small: { bn: "প্রসঙ্গ-দৈর্ঘ্য যথেষ্ট নয়", en: "Context length is too small" },
  context_unknown: { bn: "প্রসঙ্গ-দৈর্ঘ্য জানা নেই, যাচাই করা যায়নি", en: "Context length is unknown and cannot be verified" },
  cost_tier_above_ceiling: { bn: "খরচের স্তর ছাদের ওপরে", en: "Cost tier is above the ceiling" },
  cost_tier_unknown: { bn: "খরচের স্তর জানা নেই, ছাদের সঙ্গে মেলানো যায়নি", en: "Cost tier is unknown and cannot be checked against the ceiling" },
  not_child_safe: { bn: "শিশু-নিরাপদ ঘোষিত নয়", en: "Not declared child-safe" },
  tenant_denied: { bn: "ভাড়াটে-বদলে নিষিদ্ধ", en: "Denied by the tenant override" },
  tenant_not_allowed: { bn: "ভাড়াটে-বদলের অনুমোদিত তালিকায় নেই", en: "Not in the tenant override allow-list" },
  provider_down: { bn: "সরবরাহকারী বন্ধ জানিয়েছে", en: "Provider reported down" },
});
export const skipReasonMessages = (code) =>
  SKIP_REASON_TEXT[code] ?? { bn: "শর্ত মেলেনি", en: "Condition not met" };
