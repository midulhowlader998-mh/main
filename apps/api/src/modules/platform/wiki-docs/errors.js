// ধাপ ৯৩৬–৯৪০ উইকি ডকস: প্রতিটি ত্রুটির বাংলা ও ইংরেজি বার্তা।
export class WikiDocsError extends Error {
  constructor(code, status = 400, details = undefined) {
    super(code); this.name = "WikiDocsError";
    this.code = code; this.status = status;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, status = 400, details) => {
  throw new WikiDocsError(code, status, details);
};
export const ERROR_TEXT = Object.freeze({
  VALIDATION: { bn: "তথ্য ঠিকভাবে দিন।", en: "Please correct the submitted details." },
  FORBIDDEN_FIELD: { bn: "এই তথ্য পাঠানো যাবে না; ভুয়া অবদানকারী, আলোচনা, অন্যের লেখা টেনে আনা বা ইতিহাস বদলানোর কোনো ক্ষেত্র নেই।", en: "This field must not be submitted; there are no fake-contributor, discussion, import or history-rewriting fields." },
  FORBIDDEN: { bn: "এই কাজের অনুমতি নেই; ভূমিকা ভাড়াটে-সদস্যপদ থেকেই আসে, কর্মী ভূমিকায় এই মডিউল খোলে না।", en: "You are not allowed to do this; roles come from tenant membership and staff roles do not open this module." },
  NOT_FOUND: { bn: "স্পেস, পৃষ্ঠা, সংস্করণ বা প্রস্তাবটি পাওয়া যায়নি।", en: "The space, page, revision or proposal was not found." },
  SLUG_EXISTS: { bn: "একই ঠিকানা-নামে (slug) ভিন্ন স্পেস বা পৃষ্ঠা আগেই আছে; পুরোনো ঠিকানাও সংরক্ষিত থাকে।", en: "A different space or page already uses this slug; old slugs stay reserved as redirects." },
  ORIGINALITY_REQUIRED: { bn: "লেখাটি নিজের মৌলিক লেখা বলে ঘোষণা করতে হবে; অন্যের লেখা নকল বা টেনে আনা যাবে না।", en: "You must attest this is your own original writing; copying or importing others' writing is not allowed." },
  ORIGINALITY_CONFLICT: { bn: "হুবহু একই লেখা অন্য পৃষ্ঠায় আগেই আছে; অন্যের লেখা নিজের নামে চালানো যাবে না।", en: "Identical writing already exists on another page; others' writing must not be passed off as your own." },
  INVALID_STATE: { bn: "বর্তমান অবস্থায় এই কাজ করা যাবে না।", en: "This cannot be done in the current state." },
  EMPTY_PAGE: { bn: "খালি পৃষ্ঠা প্রকাশ করা যাবে না; আগে লেখা যোগ করুন।", en: "An empty page cannot be published; add content first." },
  LOOSENING_FORBIDDEN: { bn: "দৃশ্যমানতা বা সম্পাদনার শর্ত শিথিল করা যাবে না; শুধু কড়া করা যায়।", en: "Visibility or editing conditions cannot be loosened; they can only be tightened." },
  SELF_PUBLISH: { bn: "নিজের সর্বশেষ সংস্করণ নিজে প্রকাশ করা যাবে না; প্রকাশের অনুমতি লেখকের থেকে আলাদা।", en: "You cannot publish your own latest revision; publishing is separate from authoring." },
  SELF_REVIEW: { bn: "নিজের সংশোধন প্রস্তাব নিজে অনুমোদন বা প্রত্যাখ্যান করা যাবে না।", en: "You cannot approve or reject your own edit proposal." },
  PLAIN_TEXT_ONLY: { bn: "শুধু সাধারণ লেখা চলবে; স্ক্রিপ্ট, HTML বা বাইরের লিংক চলবে না, সংযোগ শুধু ভেতরের পৃষ্ঠায়।", en: "Plain text only; scripts, HTML or external links are not allowed, links go to internal pages only." },
  SECRET_IN_CONTENT: { bn: "পৃষ্ঠা বা প্রস্তাবে গোপন তথ্য রাখা যাবে না; সরিয়ে আবার জমা দিন, ইতিহাসেও তা ঢুকবে না।", en: "Pages and proposals must not contain secrets; remove them and resubmit, they never enter history." },
  REASON_REQUIRED: { bn: "কারণ বা পরিবর্তনের নোট লিখতে হবে।", en: "A reason or change note is required." },
  REVISION_CONFLICT: { bn: "একই সঙ্গে অন্য কেউ বদলেছেন; সর্বশেষ সংস্করণ দেখে আবার চেষ্টা করুন।", en: "Someone else changed this at the same time; reload the latest revision and retry." },
  LIMIT_REACHED: { bn: "সীমা পূর্ণ হয়েছে।", en: "The limit has been reached." },
  MODULE_DISABLED: { bn: "নতুন স্পেস, পৃষ্ঠা, সম্পাদনা, প্রস্তাব ও প্রকাশ বন্ধ আছে; প্রত্যাহার, ফেরানো, প্রত্যাখ্যান ও কড়া করা তবু চলবে।", en: "New spaces, pages, edits, proposals and publishing are disabled; withdrawing, reverting, rejecting and tightening still work." },
});
export const errorMessages = (code) =>
  ERROR_TEXT[code] ?? { bn: "উইকি ডকসের কাজটি করা যায়নি।", en: "The wiki docs action could not be completed." };
