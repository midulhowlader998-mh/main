# ধাপ ৯১৬–৯৪০ — merge QA (Coordinator)

পাঁচটি module merge হয়েছে। অন্য স্ট্রিম সক্রিয় আছে কি না
প্রথমে যাচাই করা হয়েছে (৯১৬–৯৪০-এর wiring আগে থেকে ছিল
না, PROGRESS-এ ৯১৫ পর্যন্তই ছিল, যৌথ ফাইলে বাইরের লেখা
নেই), তারপর প্রতিটি মডিউলের নিজের পরীক্ষা Coordinator নিজে
চালিয়ে গণনা করেছেন। গ্রাহক ০, আয় ০, পাইলট ০।

## সংশোধন যাচাই (Midul: digital-only বাধা নয়)

ডিরেক্টরি "শুধু ডিজিটাল সেবা" পরিধিতে বানানো ছিল — বাধা
তুলে দেওয়া হয়েছে: নতুন ধরন `physical_business` (শারীরিক
ব্যবসা/দোকান), ওয়েবসাইট ঐচ্ছিক (`websiteUrl: null` চলবে,
যাচাই তখন সৎ `unverified`; বাকি ধরনে নিরাপদ https
বাধ্যতামূলকই থাকে), পর্দায় বাংলা/ইংরেজি লেবেল, মাইগ্রেশনে
ধরনের CHECK ও ওয়েবসাইট-শর্ত হালনাগাদ। নিরাপত্তা/সম্মতি
নিয়ম অক্ষত: প্রকাশ-সম্মতি ছাড়া জমা নয়, যোগাযোগ-সম্মতি
ছাড়া ফোন/ইমেইল নয়, একই শ্রেণিতে একই নামে দ্বৈত আটকায়,
null ওয়েবসাইট মিলিয়ে সব দোকানকে দ্বৈত ধরা হয় না।
প্রমাণ: ডিরেক্টরির নতুন পরীক্ষা (২৮ → ২৯) ও merge
regression-এ আসল HTTP-তে ওয়েবসাইটহীন শারীরিক দোকানের
তালিকা, ধরন ধরে খোঁজা ও `unverified` যাচাই। এই চক্রের
বাকি digital-only দাবি খুঁজে দেখা হয়েছে: ক্লাসিফাইড আগে
থেকেই শারীরিক+ডিজিটাল, চাকরির বোর্ডে onsite/hybrid/remote
সবই চলে, রিভিউ তুলনার আইটেমে ধরনের বাধা নেই (শারীরিক
পণ্যের রিভিউ চলে) — ওই তিন জায়গায় শুধু ডিজিটাল-মাত্র
ভাষা ঠিক করা হয়েছে, বাধা আর কোথাও ছিল না।

## মডিউল (গণনা + spec-মিল)

- **চাকরির বোর্ড (৯১৬–৯২০):** `platform/job-board` —
  ২৯/২৯ পাস, ২৮টি operation। যাচাই/প্রকাশ/আবেদন/সিভি
  port অসংযুক্ত থাকলে নিয়োগকর্তা pending, বিজ্ঞপ্তি
  `publish_pending`, আবেদন-বিজ্ঞপ্তি `not_sent`, সিভি আটকে
  থাকে, `ageVerified: false`।
- **ডিরেক্টরি (৯২১–৯২৫):** `platform/directory` —
  ২৯/২৯ পাস (সংশোধনের পরীক্ষাসহ), ২১টি operation।
  যাচাই port অসংযুক্ত থাকলে সব আইটেম `unverified`,
  লিংক `unknown`; শারীরিক ব্যবসা ওয়েবসাইট ছাড়াই ওঠে।
- **ক্লাসিফাইড (৯২৬–৯৩০):** `platform/classified` —
  ৩২/৩২ পাস, ২০টি operation। শারীরিক+ডিজিটাল দুটোই;
  moderation port অসংযুক্ত থাকলে `pending_moderation`,
  payment port অসংযুক্ত থাকলে featured
  `pending_payment`, `paid: false`,
  `saleVerified: false`।
- **রিভিউ তুলনা (৯৩১–৯৩৫):** `platform/review-compare` —
  ২৫/২৫ পাস, ২৬টি operation। ক্রয়-যাচাই port অসংযুক্ত
  থাকলে প্রমাণ `unverified`, অনুমোদিত রিভিউ
  `moderation_pending` অদৃশ্য, গড় রেটিং শূন্য রিভিউতে
  `null`।
- **উইকি ডকস (৯৩৬–৯৪০):** `platform/wiki-docs` —
  ২৫/২৫ পাস, ২৫টি operation। প্রকাশ port অসংযুক্ত
  থাকলে পৃষ্ঠা `publish_pending`, জনসমক্ষে নয়।

মোট মডিউল পরীক্ষা ২৯+২৯+৩২+২৫+২৫ = ১৪০/১৪০ পাস,
মোট ১২০টি operation।

## Merge-এর আগে অডিট-ফাঁস যাচাই

চাকরির বোর্ডে ফাঁস ছিল: মডারেটর সব ভাড়াটের অডিট সারি ও
পরিসংখ্যান দেখতেন। ঠিক করা হয়েছে — অডিট/পরিসংখ্যান এখন
সবসময় নিজের ভাড়াটেরই, পরীক্ষা শক্ত করা হয়েছে (মডারেটরের
সংখ্যা ০, অডিট সারি শুধু নিজের ভাড়াটের)। বাকি চার
মডিউলের `auditTrail` ও `stats` আগে থেকেই নিজের ভাড়াটের
সারিতে ছাঁকা। কোনো পরীক্ষা দুর্বল করা হয়নি।

## Wiring

- নতুন `apps/api/src/server/wiring-steps-0916-0940.js`
  (আগের চক্রের ধাঁচে): চাকরির বোর্ড ২৮, ডিরেক্টরি ২১,
  ক্লাসিফাইড ২০, রিভিউ তুলনা ২৬, উইকি ২৫ = ১২০টি
  operation, প্রতিটি ঠিক একবার, সবই বিদ্যমান catalog gate
  `tenant.resource.read`-এ — নতুন RBAC code ছাড়া (gate
  প্রয়োজনীয়, যথেষ্ট নয় — প্রতিটি মডিউল নিজের
  ভূমিকা-ছক আবার যাচাই করে)। মডিউল নাম platform (ভুয়া
  নাম নেই), catalog ৪৯-ই থাকে। Router ৩৪৫১ → ৩৫৭১।
  এই চক্রে DELETE ০টি।
- সংঘর্ষ (route): জীবন্ত পৃষ্ঠের সঙ্গে হুবহু,
  parameter-pattern ও literal/parameter overlap —
  তিনটিই গণনা করে শূন্য, কোনো পরিবারে উপসর্গ লাগেনি,
  পুরোনো surface অক্ষত। ভিতরে হুবহু ও pattern শূন্য;
  literal/parameter overlap ঠিক ২টি (চাকরির বোর্ডের
  `postings/mine` ও `applications/mine` তাদের `:id`
  ভাইয়ের সঙ্গে) — literal-first ক্রমে সামলানো, merge
  পরীক্ষায় আসল HTTP-তে প্রমাণিত।
- ভূমিকা tenant membership থেকে ও বয়সের শ্রেণি
  child-safety store থেকে প্রতি অনুরোধে
  (adult/minor/unknown ও child/teen/adult/unknown);
  অজানা বয়স প্রাপ্তবয়স্ক প্রমাণ নয় — আবেদনে
  প্রাপ্তবয়স্ক ঘোষণা তবু লাগে (`ageVerified: false`),
  শিশু-নির্দেশিত ক্লাসিফাইড/রিভিউ বিষয় মডিউলের
  শিশু-সুরক্ষা নিয়ম ও রিভিউ entitlement port-এর পেছনে।
  মালিক/পরিচালক চাকরির বোর্ডে employer, বাকিরা
  applicant; ডিরেক্টরিতে মালিক/পরিচালক শ্রেণির পথে
  category_admin, অন্যত্র listing_owner, বাকিরা
  listing_owner; ক্লাসিফাইড/রিভিউ/উইকিতে মালিক/পরিচালক
  tenant_admin, বাকিরা member। staff grant
  নিজে-নিবন্ধিত/নিজে-দাবি করা পরিচয় হিসাবে বাঁধা
  নয় = denied: কোনো tenant ব্যবহারকারী moderator,
  super_admin, qa বা verifier নন — চাকরির বোর্ড ও
  ডিরেক্টরির পর্যালোচনা-সারি এবং ডিরেক্টরির audit/stats
  সবার কাছে বাতিল, বাকি audit/stats নিজের ভাড়াটেরই।
  নিজের পণ্যের রিভিউ নিজে অনুমোদন হয় না
  (`SELF_MODERATION`)। মুখের কথায় প্রকাশ/যাচাইকৃত/
  paid/featured/মডারেশন/পাঠানো/কর্মী দাবি হয় না।
- Audit: পাঁচ মডিউলের কোনোটিতেই audit sink port নেই
  (প্রতিটির অভ্যন্তরীণ append-only audit), তাই
  `auditChain:false` সৎভাবে ঘোষিত।
- সৎ আটকানো port: চাকরির বোর্ডের যাচাই/প্রকাশ/আবেদন/
  সিভি বাঁধা নয় (pending, `publish_pending`, `not_sent`);
  ডিরেক্টরির যাচাই বাঁধা নয় (`unverified`); ক্লাসিফাইডের
  moderation/payment বাঁধা নয় (`pending_moderation`,
  `pending_payment`, `paid: false`); রিভিউয়ের ক্রয়/
  মডারেশন/entitlement বাঁধা নয় (`unverified`,
  `moderation_pending`, প্রাপ্তবয়স্ক পণ্য আটকানো);
  উইকির প্রকাশ বাঁধা নয় (`publish_pending`)।

## গোনা ফল

- Merge regression আসল HTTP-তে ২/২
  (`steps-0916-0940-merge.test.js`): ১২০টি route ঠিক
  একবার ও gate মিল, বেনামি ৪০১, portsBound সৎ,
  DELETE ০টি; শৃঙ্খল — চাকরির বোর্ডে আবেদনকারীর যাচাই
  জমা বাতিল, নিয়োগকর্তার যাচাই pending, পর্যালোচনা
  সবার কাছে বাতিল, অযাচাইকৃত নিয়োগকর্তার বিজ্ঞপ্তি
  `EMPLOYER_NOT_VERIFIED`, ভূমিকার দাবি
  `FORBIDDEN_FIELD`, audit/stats আবেদনকারীর কাছে বাতিল,
  বীজ-প্রকাশিত (service-এ বীজ, port tenant wiring-এ
  বাঁধা নয়) বিজ্ঞপ্তিতে আবেদন `not_sent` ও সিভি
  `pending_port_unbound`; ডিরেক্টরিতে শ্রেণি তৈরি,
  সদস্যের শ্রেণি বাতিল, ওয়েবসাইটহীন শারীরিক দোকান
  pending/`unverified`, পর্যালোচনা ও audit/stats সবার
  কাছে বাতিল, বীজ-প্রকাশিত দোকান ধরন ধরে খোঁজায় ১টি
  (`websiteUrl: null`), যাচাই `unverified/port_unbound`;
  ক্লাসিফাইডে শারীরিক বিজ্ঞাপন
  `pending_moderation/pending_port_unbound`, ক্রেতার
  কাছে ৪০৪, বীজ-প্রকাশিত বিজ্ঞাপনে featured
  `pending_payment`, `paid: false`, audit/stats সদস্যের
  কাছে বাতিল; রিভিউতে শারীরিক পণ্য, প্রমাণ
  `unverified`, নিজের অনুমোদন `SELF_MODERATION`,
  দ্বিতীয় অ্যাডমিনের অনুমোদন `moderation_pending`
  অদৃশ্য, audit/stats সদস্যের কাছে বাতিল; উইকিতে
  সদস্যের স্পেস বাতিল, মালিকের স্পেস/পৃষ্ঠা, সদস্যের
  প্রস্তাব অনুমোদনে সংস্করণ ২, প্রকাশ
  `publish_pending`, সদস্যের পড়া চলে, audit/stats
  সদস্যের কাছে বাতিল।
- pg-proof পুনঃগণনা: scope ২০৭ → ২১২ (২১১ মডিউল
  scope + platform; নতুন platform-job-board,
  platform-directory, platform-classified,
  platform-review-compare, platform-wiki-docs),
  migration ২৮৯ → ২৯৪, প্রতিটির down আছে (disk থেকে
  গণনা; আসল PostgreSQL প্রয়োগ প্রমাণিত নয়,
  `DATABASE_URL` ছাড়া live proof pending বলেই থামে)।
  আগের ৩১টি merge test-এর router গণনা ও pg-proof
  পরীক্ষার scope গণনা নতুন গোনা মানে হালনাগাদ —
  কোনো পরীক্ষা দুর্বল করা হয়নি।
- Syntax ২১৪৭/২১৪৭, OpenAPI ৩৫৭১ operation (৬৬৯
  আসল schema, ২৯০২ envelope-only), ৩১৭৪ path, ৪৯
  মডিউল, drift নেই; পুরো রিপো ৭৪৩২/৭৪৩২ পাস, ব্যর্থ ০,
  typecheck ত্রুটি ০।

## আটকানো (সৎ)

আসল PostgreSQL migration/RLS ও জীবন্ত pg-proof,
চাকরির বোর্ডের আসল নথি-যাচাই/প্রকাশ/আবেদন-বিজ্ঞপ্তি/
সিভি যাচাই, ডিরেক্টরির আসল যাচাই ও মডারেশন সারি,
ক্লাসিফাইডের আসল moderation/payment, রিভিউয়ের আসল
ক্রয়-যাচাই/মডারেশন/entitlement, উইকির আসল প্রকাশ ও
খোঁজ-সূচি, moderator/super-admin grant, ওয়েব/মোবাইল
পর্দা আসল যন্ত্রে, স্থায়ী সংগ্রহ। কোনোটিই পাস বলে
চালানো হয়নি। গ্রাহক ০, আয় ০, পাইলট ০।
