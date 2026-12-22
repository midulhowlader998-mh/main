// ধাপ ৯৫১–৯৫৫ নিলাম: প্রতিটি ত্রুটির বাংলা ও ইংরেজি বার্তা।
export class AuctionError extends Error {
  constructor(code, status = 400, details = undefined) {
    super(code); this.name = "AuctionError";
    this.code = code; this.status = status;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, status = 400, details) => {
  throw new AuctionError(code, status, details);
};
export const ERROR_TEXT = Object.freeze({
  VALIDATION: { bn: "তথ্য ঠিকভাবে দিন।", en: "Please correct the submitted details." },
  FORBIDDEN_FIELD: { bn: "এই তথ্য পাঠানো যাবে না; বিজয়ী, paid/held, সর্বোচ্চ দর, সুনাম-স্কোর, সরাসরি যোগাযোগ বা পেমেন্ট-প্রমাণের কোনো ক্ষেত্র নেই।", en: "This field must not be submitted; there are no winner, paid/held, highest-bid, reputation-score, direct-contact or payment-proof fields." },
  FORBIDDEN: { bn: "এই কাজের অনুমতি নেই; ভূমিকা ভাড়াটে-সদস্যপদ থেকেই আসে, কর্মী ভূমিকায় এই মডিউল খোলে না।", en: "You are not allowed to do this; roles come from tenant membership and staff roles do not open this module." },
  NOT_FOUND: { bn: "নিলামটি পাওয়া যায়নি।", en: "The auction was not found." },
  SLUG_EXISTS: { bn: "একই ঠিকানা-নামে (slug) ভিন্ন নিলাম আগেই আছে; ঠিকানা-নাম স্থায়ী।", en: "A different auction already uses this slug; slugs are permanent." },
  DUPLICATE_AUCTION: { bn: "একই শিরোনাম ও শ্রেণিতে আপনার সক্রিয় নিলাম আগেই আছে; একই নিলাম বারবার দিয়ে তালিকা ভরানো যাবে না।", en: "You already have an active auction with this title and category; the same auction must not be reposted to fill the list." },
  PROHIBITED_CATEGORY: { bn: "এই শ্রেণির নিলাম নিষিদ্ধ; অস্ত্র, মাদক, নকল/চোরাই পণ্য, যৌন সেবা, জুয়া/বাজি বা ব্যক্তিগত তথ্য এখানে চলবে না।", en: "Auctions in this category are prohibited; weapons, drugs, counterfeit/stolen goods, sexual services, gambling/betting or selling personal data are not allowed here." },
  PROHIBITED_CONTENT: { bn: "নিলাম বা বিরোধে নিষিদ্ধ পণ্য/সেবার উল্লেখ আছে; কোড-ভাষায় লুকিয়েও নিষিদ্ধ জিনিস নিলামে তোলা যাবে না।", en: "The auction or dispute mentions a prohibited item or service; prohibited things must not be hidden in code language either." },
  CHILD_SAFETY: { bn: "শিশু সুরক্ষার শর্ত পূরণ হয়নি: শিশু-নির্দেশিত নিলামে সুরক্ষা-নোট আবশ্যিক, শিশুর তথ্য/ছবি/স্কুলের নাম কখনো নয়, দর শুধু অভিভাবকের।", en: "Child-safety conditions are not met: child-directed auctions need a safeguarding note, never a child's details/photo/school, and bids are by a guardian only." },
  ATTESTATION_REQUIRED: { bn: "ঘোষণা আবশ্যিক: আপনি প্রাপ্তবয়স্ক, পণ্যের মালিক/বিক্রির অধিকারী ও পণ্য নকল বা চোরাই নয়; দর দিলে দর বাধ্যতামূলক ও জিতলে পরিশোধ করতে হবে।", en: "Attestation is required: you are an adult, you own or may sell the item and it is not counterfeit or stolen; a bid is binding and the winner must pay." },
  PRICE_MISLEADING: { bn: "দর বিভ্রান্তিকর: শুরুর দর, reserve ও বৃদ্ধি কাঠামোবদ্ধ সংখ্যায় দিতে হবে, reserve শুরুর দরের কম নয়।", en: "The pricing is misleading: start price, reserve and increment are structured numbers, and the reserve must not be below the start price." },
  BID_TOO_LOW: { bn: "দর খুব কম: প্রথম দর শুরুর দরের কম নয়, পরের দর সর্বোচ্চ দর ও সর্বনিম্ন বৃদ্ধির যোগফলের কম নয়; সমান দরে আগের দরই এগিয়ে থাকে।", en: "The bid is too low: the first bid must meet the start price, later bids must meet the highest bid plus the minimum increment; on an equal bid the earlier bid stays ahead." },
  BID_CONFIRM_REQUIRED: { bn: "দরটি অস্বাভাবিক বড়; ভুল সংখ্যা নয় তা নিশ্চিত করে আবার দিন।", en: "This bid is unusually large; confirm it is not a typing mistake and submit again." },
  SELF_BID: { bn: "নিজের নিলামে নিজে দর দেওয়া যাবে না, আর নিজের এগিয়ে-থাকা দর নিজে ছাড়ানোও যাবে না।", en: "You cannot bid on your own auction, and you cannot outbid your own leading bid." },
  AUCTION_NOT_OPEN: { bn: "নিলামটি খোলা নেই; বন্ধ, স্থগিত বা অপ্রকাশিত নিলামে দর দেওয়া যায় না।", en: "The auction is not open; bids cannot be placed on a closed, suspended or unpublished auction." },
  INVALID_STATE: { bn: "বর্তমান অবস্থায় এই কাজ করা যাবে না; সক্রিয় দর থাকলে বিক্রেতা মাঝপথে নিলাম তুলতে পারে না।", en: "This cannot be done in the current state; with active bids the seller cannot withdraw the auction midway." },
  SELF_REVIEW: { bn: "নিজের নিলামের বিরোধ নিজে পর্যালোচনা বা নিজের নিলাম নিজে স্থগিত করা যাবে না।", en: "You cannot review a dispute on your own auction or suspend your own auction." },
  PLAIN_TEXT_ONLY: { bn: "শুধু সাধারণ লেখা চলবে; স্ক্রিপ্ট, HTML বা বাইরের লিংক চলবে না।", en: "Plain text only; scripts, HTML or external links are not allowed." },
  CONTACT_NOT_ALLOWED: { bn: "যোগাযোগের তথ্য (ইমেইল/ফোন/পেমেন্ট নম্বর) নিলামে প্রকাশ করা যাবে না।", en: "Contact details (email/phone/payment number) must not be published in an auction." },
  SECRET_IN_CONTENT: { bn: "লেখায় গোপন তথ্য রাখা যাবে না; সরিয়ে আবার জমা দিন।", en: "Content must not contain secrets; remove them and resubmit." },
  REASON_REQUIRED: { bn: "কারণ লিখতে হবে।", en: "A reason is required." },
  REVISION_CONFLICT: { bn: "একই সঙ্গে অন্য কেউ বদলেছেন, বা একই চাবিতে ভিন্ন পরিমাণ এসেছে; সর্বশেষ রূপ দেখে আবার চেষ্টা করুন।", en: "Someone else changed this at the same time, or the same key arrived with a different amount; reload and retry." },
  LIMIT_REACHED: { bn: "সীমা পূর্ণ হয়েছে।", en: "The limit has been reached." },
  MODULE_DISABLED: { bn: "নতুন নিলাম, খোলা, দর, পরিশোধ ও বিরোধ বন্ধ আছে; প্রত্যাহার, বন্ধ করা, স্থগিত, বাতিল ও বিরোধ-পর্যালোচনা তবু চলবে।", en: "New auctions, opening, bids, payment and disputes are disabled; withdrawing, closing, suspending, cancelling and dispute review still work." },
});
export const errorMessages = (code) =>
  ERROR_TEXT[code] ?? { bn: "নিলামের কাজটি করা যায়নি।", en: "The auction action could not be completed." };
