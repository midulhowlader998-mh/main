// ধাপ ৯২৬–৯৩০ ক্লাসিফাইড: প্রতিটি ত্রুটির বাংলা ও ইংরেজি বার্তা।
export class ClassifiedError extends Error {
  constructor(code, status = 400, details = undefined) {
    super(code); this.name = "ClassifiedError";
    this.code = code; this.status = status;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, status = 400, details) => {
  throw new ClassifiedError(code, status, details);
};
export const ERROR_TEXT = Object.freeze({
  VALIDATION: { bn: "তথ্য ঠিকভাবে দিন।", en: "Please correct the submitted details." },
  FORBIDDEN_FIELD: { bn: "এই তথ্য পাঠানো যাবে না; দর্শক-সংখ্যা, বিক্রির সংখ্যা, সরাসরি যোগাযোগ, ঠিকানা/অবস্থান বা পেমেন্ট-প্রমাণের কোনো ক্ষেত্র নেই।", en: "This field must not be submitted; there are no view-count, sales-count, direct-contact, address/location or payment-proof fields." },
  FORBIDDEN: { bn: "এই কাজের অনুমতি নেই; ভূমিকা ভাড়াটে-সদস্যপদ থেকেই আসে, কর্মী ভূমিকায় এই মডিউল খোলে না।", en: "You are not allowed to do this; roles come from tenant membership and staff roles do not open this module." },
  NOT_FOUND: { bn: "বিজ্ঞাপনটি পাওয়া যায়নি।", en: "The ad was not found." },
  SLUG_EXISTS: { bn: "একই ঠিকানা-নামে (slug) ভিন্ন বিজ্ঞাপন আগেই আছে; ঠিকানা-নাম স্থায়ী।", en: "A different ad already uses this slug; slugs are permanent." },
  DUPLICATE_AD: { bn: "একই শিরোনাম ও শ্রেণিতে আপনার সক্রিয় বিজ্ঞাপন আগেই আছে; একই বিজ্ঞাপন বারবার দিয়ে তালিকা ভরানো যাবে না।", en: "You already have an active ad with this title and category; the same ad must not be reposted to fill the list." },
  PROHIBITED_CATEGORY: { bn: "এই শ্রেণির বিজ্ঞাপন নিষিদ্ধ; অস্ত্র, মাদক, নকল/চোরাই পণ্য, যৌন সেবা, জুয়া বা ব্যক্তিগত তথ্য বিক্রি এখানে চলবে না।", en: "Ads in this category are prohibited; weapons, drugs, counterfeit/stolen goods, sexual services, gambling or selling personal data are not allowed here." },
  PROHIBITED_CONTENT: { bn: "বিজ্ঞাপন বা বার্তায় নিষিদ্ধ পণ্য/সেবার উল্লেখ আছে; কোড-ভাষায় লুকিয়েও নিষিদ্ধ জিনিস প্রকাশ করা যাবে না।", en: "The ad or message mentions a prohibited item or service; prohibited things must not be hidden in code language either." },
  CHILD_SAFETY: { bn: "শিশু সুরক্ষার শর্ত পূরণ হয়নি: শিশু-নির্দেশিত বিজ্ঞাপনে সুরক্ষা-নোট আবশ্যিক, শিশুর তথ্য/ছবি/স্কুলের নাম কখনো নয়, যোগাযোগ শুধু অভিভাবকের সঙ্গে।", en: "Child-safety conditions are not met: child-directed ads need a safeguarding note, never a child's details/photo/school, and contact is with a guardian only." },
  ATTESTATION_REQUIRED: { bn: "ঘোষণা আবশ্যিক: আপনি প্রাপ্তবয়স্ক, পণ্যের মালিক/বিক্রির অধিকারী, এবং পণ্য নকল বা চোরাই নয়।", en: "Attestation is required: you are an adult, you own or may sell the item, and it is not counterfeit or stolen." },
  PRICE_MISLEADING: { bn: "দাম বিভ্রান্তিকর: বিনামূল্যে হলে দাম শূন্য, দাম থাকলে বিনামূল্যের দাবি চলবে না, আর দাম কাঠামোবদ্ধ সংখ্যায় দিতে হবে।", en: "The price is misleading: free means zero amount, a priced ad must not claim to be free, and prices are structured numbers." },
  INVALID_STATE: { bn: "বর্তমান অবস্থায় এই কাজ করা যাবে না।", en: "This cannot be done in the current state." },
  SELF_MESSAGE: { bn: "নিজের বিজ্ঞাপনে নিজে বার্তা পাঠানো যাবে না।", en: "You cannot message your own ad." },
  SELF_REPORT: { bn: "নিজের বিজ্ঞাপন নিজে রিপোর্ট করা যাবে না; প্রত্যাহার করুন।", en: "You cannot report your own ad; withdraw it instead." },
  SELF_REVIEW: { bn: "নিজের বিজ্ঞাপনের রিপোর্ট নিজে পর্যালোচনা করা যাবে না।", en: "You cannot review a report on your own ad." },
  PLAIN_TEXT_ONLY: { bn: "শুধু সাধারণ লেখা চলবে; স্ক্রিপ্ট, HTML বা বাইরের লিংক চলবে না — যোগাযোগ প্ল্যাটফর্মের ভেতরেই।", en: "Plain text only; scripts, HTML or external links are not allowed — contact stays inside the platform." },
  CONTACT_NOT_ALLOWED: { bn: "যোগাযোগের তথ্য (ইমেইল/ফোন/পেমেন্ট নম্বর) প্রকাশ করা যাবে না; বার্তা প্ল্যাটফর্মের ভেতরেই পাঠান।", en: "Contact details (email/phone/payment number) must not be published; message inside the platform." },
  ADVANCE_PAYMENT_RISK: { bn: "প্ল্যাটফর্মের বাইরে অগ্রিম টাকা চাওয়া/পাঠানোর কথা বার্তায় চলবে না; এটি প্রতারণার পথ।", en: "Asking for or sending advance payment outside the platform is not allowed in messages; that is a fraud path." },
  SECRET_IN_CONTENT: { bn: "লেখায় গোপন তথ্য রাখা যাবে না; সরিয়ে আবার জমা দিন।", en: "Content must not contain secrets; remove them and resubmit." },
  REASON_REQUIRED: { bn: "কারণ লিখতে হবে।", en: "A reason is required." },
  REVISION_CONFLICT: { bn: "একই সঙ্গে অন্য কেউ বদলেছেন; সর্বশেষ রূপ দেখে আবার চেষ্টা করুন।", en: "Someone else changed this at the same time; reload and retry." },
  LIMIT_REACHED: { bn: "সীমা পূর্ণ হয়েছে।", en: "The limit has been reached." },
  MODULE_DISABLED: { bn: "নতুন বিজ্ঞাপন, প্রকাশ, বার্তা, রিপোর্ট ও featured বন্ধ আছে; প্রত্যাহার, স্থগিত ও রিপোর্ট-পর্যালোচনা তবু চলবে।", en: "New ads, publishing, messages, reports and featuring are disabled; withdrawing, suspending and report review still work." },
});
export const errorMessages = (code) =>
  ERROR_TEXT[code] ?? { bn: "ক্লাসিফাইডের কাজটি করা যায়নি।", en: "The classified action could not be completed." };
