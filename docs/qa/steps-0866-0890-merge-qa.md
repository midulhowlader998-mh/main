# ধাপ ৮৬৬–৮৯০ — merge QA (Coordinator)

পাঁচটি module merge হয়েছে। অন্য স্ট্রিম সক্রিয় আছে কি না
প্রথমে যাচাই করা হয়েছে (৮৬৬–৮৯০-এর wiring আগে থেকে ছিল
না, PROGRESS-এ ৮৬৫ পর্যন্তই ছিল, যৌথ ফাইলে বাইরের লেখা
নেই), তারপর প্রতিটি মডিউলের নিজের পরীক্ষা Coordinator নিজে
চালিয়ে গণনা করেছেন। গ্রাহক ০, আয় ০, পাইলট ০।

## মডিউল (গণনা + spec-মিল)

- **পৃষ্ঠা নির্মাতা (৮৬৬–৮৭০):** `platform/page-builder` —
  ২৬/২৬ পাস, ১৫টি operation। প্রকাশ/storage/entitlement
  port অসংযুক্ত থাকলে প্রকাশ `publish_pending`, জনসমক্ষে
  নয়, সীমাবদ্ধ খণ্ড আটকে থাকে।
- **ফর্ম নির্মাতা (৮৭১–৮৭৫):** `platform/form-builder` —
  ৩২/৩২ পাস, ১৪টি operation। জমা-সংরক্ষণ/বিজ্ঞপ্তি port
  অসংযুক্ত থাকলে জমা `pending`, বিজ্ঞপ্তি `not_sent` —
  সংরক্ষিত/পাঠানো বলে দাবি নয়।
- **ছাঁচ ভান্ডার (৮৭৬–৮৮০):** `platform/template-library` —
  ৩০/৩০ পাস, ২১টি operation। entitlement/storage port
  অসংযুক্ত থাকলে বসানো `pending_entitlement`/
  `pending_storage`, সম্পদ-যাচাই অসংযুক্ত হলে প্রকাশ
  হয় না।
- **ব্লগ (৮৮১–৮৮৫):** `platform/blog` — ৩০/৩০ পাস, ২৫টি
  operation। প্রকাশ port অসংযুক্ত থাকলে লেখা
  `publish_pending`; মডারেশন port অসংযুক্ত থাকলে মানুষের
  অনুমোদনের পরেও মন্তব্য `moderation_pending`, দৃশ্যমান নয়।
- **সংবাদ (৮৮৬–৮৯০):** `platform/news` — ২৯/২৯ পাস, ১৯টি
  operation। প্রকাশ port অসংযুক্ত থাকলে খবর
  `publish_pending`, জনসমক্ষে নয়; `readerCount: null`
  (`not_measured`), পাঠক-সংখ্যা বানানো হয় না।

মোট মডিউল পরীক্ষা ২৬+৩২+৩০+৩০+২৯ = ১৪৭/১৪৭ পাস,
মোট ৯৪টি operation।

## Merge-এর আগে পাওয়া ত্রুটি সংশোধন

পৃষ্ঠা নির্মাতা ও সংবাদের `auditTrail` ভাড়াটে-অ্যাডমিনকে
সব ভাড়াটের অডিট সারি (অভিনেতা ও লক্ষ্য-চাবিসহ) দেখাত —
অন্য ভাড়াটের তথ্য ফাঁস। Merge-এর আগে দুটিতেই নিজের
ভাড়াটের সারিতে ছাঁকনি বসানো হয়েছে (ব্লগে আগেই ছিল);
মডিউল পরীক্ষা ২৬/২৬ ও ২৯/২৯-ই থাকে, কোনো পরীক্ষা দুর্বল
করা হয়নি।

## Wiring

- নতুন `apps/api/src/server/wiring-steps-0866-0890.js`
  (আগের চক্রের ধাঁচে): পৃষ্ঠা নির্মাতা ১৫, ফর্ম নির্মাতা
  ১৪, ছাঁচ ভান্ডার ২১, ব্লগ ২৫, সংবাদ ১৯ = ৯৪টি
  operation, প্রতিটি ঠিক একবার, সবই বিদ্যমান catalog gate
  `tenant.resource.read`-এ — নতুন RBAC code ছাড়া (gate
  প্রয়োজনীয়, যথেষ্ট নয় — প্রতিটি মডিউল নিজের
  ভূমিকা-ছক আবার যাচাই করে)। মডিউল নাম platform (ভুয়া
  নাম নেই), catalog ৪৯-ই থাকে। Router ৩২৫১ → ৩৩৪৫।
  এই চক্রে DELETE ঠিক ১টি (ছাঁচ ভান্ডারের বসানো অনুলিপি
  প্রত্যাহার)।
- সংঘর্ষ (route): জীবন্ত পৃষ্ঠের সঙ্গে হুবহু,
  parameter-pattern ও literal/parameter overlap —
  তিনটিই গণনা করে শূন্য, কোনো পরিবারে উপসর্গ লাগেনি,
  পুরোনো surface অক্ষত। ভিতরেও হুবহু, pattern ও
  literal/parameter overlap তিনটিই শূন্য; তবু
  literal-first ক্রম রাখা হয়েছে।
- ভূমিকা tenant membership থেকে ও বয়সের শ্রেণি
  child-safety store থেকে প্রতি অনুরোধে
  (adult/minor/unknown ও child/teen/adult/unknown);
  অজানা বয়স প্রাপ্তবয়স্ক প্রমাণ নয় — দর্শক-শ্রেণি
  পৃষ্ঠা/লেখা/খবরের সংজ্ঞাতেই বাঁধা,
  `adult_only`/entitled পড়া entitlement port-এর
  পেছনে, সংবাদের প্রাপ্তবয়স্ক মূল খবর বয়স-যাচাই
  অসংযুক্ত থাকায় আটকে থাকে। মালিক/পরিচালক পাঁচটিতেই
  tenant_admin, বাকিরা পৃষ্ঠা নির্মাতায় viewer, অন্যগুলোয়
  member। staff grant নিজে-নিবন্ধিত/নিজে-দাবি করা
  পরিচয় হিসাবে বাঁধা নয় = denied: কোনো tenant
  ব্যবহারকারী super_admin বা ops_observer নন — ফর্ম
  নির্মাতার audit/stats, ছাঁচ ভান্ডারের
  review/suspend/reinstate/review-queue/audit/stats
  সবই বাতিল; পৃষ্ঠা/ব্লগ/সংবাদে কর্মী ভূমিকা সরাসরি
  বাতিল (audit/stats শুধু tenant_admin, অডিট সারি
  নিজের ভাড়াটেরই)। নিজের পৃষ্ঠা/লেখা নিজে প্রকাশ ও
  নিজের খবর নিজে যাচাই/অনুমোদন হয় না। মুখের কথায়
  প্রকাশ/মডারেশন/entitled/সংরক্ষিত/পাঠানো/বসানো/কর্মী
  দাবি হয় না।
- Audit: পাঁচ মডিউলের কোনোটিতেই audit sink port নেই
  (প্রতিটির অভ্যন্তরীণ append-only audit), তাই
  `auditChain:false` সৎভাবে ঘোষিত।
- সৎ আটকানো port: পৃষ্ঠা নির্মাতার প্রকাশ/storage/
  entitlement বাঁধা নয় (`publish_pending`, খণ্ড
  আটকানো); ফর্ম নির্মাতার জমা-সংরক্ষণ/বিজ্ঞপ্তি/ফাইল
  যাচাই বাঁধা নয় (জমা `pending`, বিজ্ঞপ্তি `not_sent`);
  ছাঁচ ভান্ডারের entitlement/storage/সম্পদ-যাচাই/apply
  বাঁধা নয় (`pending_entitlement`/`pending_storage`,
  সাইটে বসানো `pending_unbound`); ব্লগের প্রকাশ/
  মডারেশন/entitlement বাঁধা নয় (`publish_pending`,
  মন্তব্য `moderation_pending` অদৃশ্য); সংবাদের প্রকাশ
  বাঁধা নয় (`publish_pending`, `readerCount: null`)।

## গোনা ফল

- Merge regression আসল HTTP-তে ২/২
  (`steps-0866-0890-merge.test.js`): ৯৪টি route ঠিক
  একবার ও gate মিল, বেনামি ৪০১, portsBound সৎ,
  DELETE ঠিক ১টি; শৃঙ্খল — পৃষ্ঠা নির্মাতায় দর্শকের
  তৈরি বাতিল, মালিকের খসড়া/খণ্ড/জমা, নিজের প্রকাশ
  বাতিল, দ্বিতীয় অ্যাডমিনের প্রকাশ
  `publish_pending/pending_port_unbound`, দর্শকের কাছে
  প্রকাশিত ৪০৪, ভূমিকার দাবি `FORBIDDEN_FIELD`,
  audit/stats দর্শকের কাছে বাতিল; ফর্ম নির্মাতায় সদস্যের
  তৈরি বাতিল, মালিকের ফর্ম প্রকাশ ও জমা `pending` +
  বিজ্ঞপ্তি `not_sent`, সদস্যের জমা-তালিকা বাতিল,
  audit/stats বাতিল; ছাঁচ ভান্ডারে সদস্যের ছাঁচ ও জমা,
  review/review-queue/audit/stats বাতিল (কর্মী grant
  নেই, tenant পৃষ্ঠ থেকে প্রকাশ হয় না), আগে প্রকাশিত
  (service-এ বীজ, কর্মী পর্যালোচনা tenant wiring-এ
  বাঁধা নয়) paid ছাঁচ বসানো `pending_entitlement`,
  মুক্ত ছাঁচ `pending_storage`, DELETE-এ `revoked`;
  ব্লগে সদস্যের লেখা বাতিল, মালিকের লেখা/জমা, নিজের
  প্রকাশ বাতিল, দ্বিতীয় অ্যাডমিনের প্রকাশ
  `publish_pending`, সদস্যের কাছে ৪০৪, বীজ-প্রকাশিত
  লেখায় সদস্যের মন্তব্য অনুমোদনেও
  `moderation_pending` অদৃশ্য, audit/stats সদস্যের কাছে
  বাতিল; সংবাদে সদস্যের বিভাগ বাতিল, মালিকের
  বিভাগ/খবর/জমা, দ্বিতীয় অ্যাডমিনের সূত্র-যাচাই/
  অনুমোদন/প্রকাশ `publish_pending`, সদস্যের কাছে ৪০৪,
  `readerCount: null` ও `not_measured`, audit সদস্যের
  কাছে বাতিল।
- pg-proof পুনঃগণনা: scope ১৯৭ → ২০২ (২০১ মডিউল
  scope + platform; নতুন platform-page-builder,
  platform-form-builder, platform-template-library,
  platform-blog, platform-news), migration ২৭৯ → ২৮৪,
  প্রতিটির down আছে (disk থেকে গণনা; আসল PostgreSQL
  প্রয়োগ প্রমাণিত নয়, `DATABASE_URL` ছাড়া live proof
  pending বলেই থামে)। আগের ২৯টি merge test-এর router
  গণনা ও pg-proof পরীক্ষার scope গণনা নতুন গোনা মানে
  হালনাগাদ — কোনো পরীক্ষা দুর্বল করা হয়নি।
- Syntax ২০৭৩/২০৭৩, OpenAPI ৩৩৪৫ operation (৬৬৯
  আসল schema, ২৬৭৬ envelope-only), ২৯৮২ path, ৪৯
  মডিউল, drift নেই; পুরো রিপো ৭১৩৯/৭১৩৯ পাস,
  ব্যর্থ ০, typecheck ত্রুটি ০।

## আটকানো (সৎ)

আসল PostgreSQL migration/RLS ও জীবন্ত pg-proof,
পৃষ্ঠা নির্মাতার আসল প্রকাশ/storage/entitlement, ফর্ম
নির্মাতার আসল জমা-সংরক্ষণ/বিজ্ঞপ্তি/ফাইল যাচাই, ছাঁচ
ভান্ডারের আসল entitlement/storage/সম্পদ-যাচাই/সাইটে
বসানো ও ops-observer/super-admin কর্মী, ব্লগের আসল
প্রকাশ/মডারেশন/entitlement ও সাবস্ক্রিপশন বিজ্ঞপ্তি,
সংবাদের আসল প্রকাশ ও বয়স-যাচাই,
super-admin/ops-observer grant, ওয়েব/মোবাইল পর্দা আসল
যন্ত্রে, স্থায়ী সংগ্রহ। কোনোটিই পাস বলে চালানো হয়নি।
গ্রাহক ০, আয় ০, পাইলট ০।
