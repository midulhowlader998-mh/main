# ধাপ ৮৪১–৮৬৫ — merge QA (Coordinator)

ছয়টি module merge হয়েছে, পাঁচটি নয়: নথি মিলন বিষয়ে
নির্দেশনা-ভুলে প্রথমে ছাঁচ+তথ্য মিলন
(`platform/document-merge`) তৈরি হয়েছিল, সংশোধনীতে আসল
খণ্ডের পরিধি — কোড/পর্দা/নথির অমিল মিলন
(`platform/document-reconciliation`) — তৈরি হয়েছে।
দুটোই merge; ছাঁচ-মিলন অতিরিক্ত, নথি-মিলন খণ্ডের পরিধি।
প্রতি বিষয়ে একটাই সংস্করণ, নিজেদের ফাইলে সংঘর্ষ পাওয়া
যায়নি। অন্য স্ট্রিম সক্রিয় আছে কি না প্রথমে যাচাই করা
হয়েছে (৮৪১–৮৬৫-এর wiring আগে থেকে ছিল না, PROGRESS-এ
৮৪০ পর্যন্তই ছিল, যৌথ ফাইলে বাইরের লেখা নেই), তারপর
প্রতিটি মডিউলের নিজের পরীক্ষা Coordinator নিজে চালিয়ে
গণনা করেছেন। গ্রাহক ০, আয় ০, পাইলট ০।

## DIGITAL_ONLY সংশোধন (merge-এর আগে)

কনটেন্ট টাইপে শারীরিক পণ্য/গুদাম ইত্যাদি `DIGITAL_ONLY`
বলে আটকানো ছিল — Midul-এর ২০২৬-১২-২১ সংশোধনের বিরোধী
(তিনি নিজে শারীরিক পণ্য বিক্রি করবেন না, কিন্তু platform
বিক্রেতারা পারবে; e-commerce শারীরিক+ডিজিটাল)। Merge-এর
আগে বাধা তোলা হয়েছে:

- `physical_product`, `inventory`, `warehouse`,
  `restaurant_order`, `travel_booking`,
  `marketplace_listing` — এই ৬ উদ্দেশ্যের ধরন এখন তৈরি
  হয় (উদ্দেশ্য ৮ → ১৪); migration-এর purpose CHECK, README
  ও QA নথি (`steps-0851-0855-qa.md` সংশোধনী) হালনাগাদ।
- সামাজিক ফিড বাতিল সিদ্ধান্তে পরিধির বাইরে থাকে
  (`social_post` → `PURPOSE_NOT_IN_SCOPE`) — এটি
  ডিজিটাল-সীমা নয়।
- শিশু-সুরক্ষা ও অন্য নিরাপত্তা নিয়ম শারীরিক ধরনেও অক্ষত:
  পরীক্ষায় child_directed public ও সুরক্ষা-নোট-ছাড়া
  `CHILD_SAFETY`, সংবেদনশীল ক্ষেত্র `VALIDATION` প্রমাণসহ।
  পরীক্ষা দুর্বল করা হয়নি (২৭/২৭-ই), বাধা তোলার পরীক্ষা
  বদলে প্রমাণ রাখা হয়েছে।
- ধরন সংজ্ঞা মানেই checkout/fulfilment চালু নয় — সেটি
  e-commerce ব্যবস্থার নিজের কাজ, এখানে দাবি নয়।
- এই চক্রের ছয় module ও সংশ্লিষ্ট QA নথিতে অন্য
  digital-only দাবি খুঁজে পাওয়া যায়নি (সংশোধনীর
  ঐতিহাসিক উল্লেখ ছাড়া); PROGRESS-এর মাথার
  "ডিজিটাল-সীমা অটল" লাইনও ঠিক করা হয়েছে। আগের
  চক্রের পুরোনো module-গুলোর (shop/freelance/
  site-builder ইত্যাদি) digital-only নিয়ম এই merge-এর
  পরিধির বাইরে — সেগুলো brand-পর্যায়ের e-commerce কাজে
  যাবে, এখানে ঠিক হয়েছে বলে দাবি নয়।

## মডিউল (গণনা + spec-মিল)

- **আমদানি (৮৪১–৮৪৫):** `platform/data-import` —
  ২৯/২৯ পাস, ১৪টি operation। উৎস/সংরক্ষণ port অসংযুক্ত
  থাকলে কাজ `pending/source_unbound`, কোনো সারি লেখা
  হয় না, commit আটকায়।
- **নথি ছাঁচ-মিলন (৮৪৬–৮৫০, অতিরিক্ত):**
  `platform/document-merge` — ৩১/৩১ পাস, ১৪টি
  operation। তথ্য/render/সংরক্ষণ port অসংযুক্ত থাকলে
  কাজ `pending`, নামানো সৎ ৫০৩, ভুয়া নথি/লিংক নয়।
- **নথি মিলন (৮৪৬–৮৫০, খণ্ডের পরিধি):**
  `platform/document-reconciliation` — ১৮/১৮ পাস,
  ১৮টি operation, DELETE নেই। সত্য-পোর্ট অসংযুক্ত
  থাকলে দাবি `unverified/unknown`, কোনো নথি মিলেছে
  বলা যায় না।
- **কনটেন্ট টাইপ (৮৫১–৮৫৫):** `platform/content-type`
  — ২৭/২৭ পাস, ১৯টি operation। শারীরিক ধরন অনুমোদিত
  (উপরে), প্রকাশ/entitlement port অসংযুক্ত থাকলে
  `publish_pending`, সীমাবদ্ধ মান আটকে থাকে।
- **ফিল্ড নির্মাতা (৮৫৬–৮৬০):** `platform/field-builder`
  — ৩০/৩০ পাস, ১২টি operation। মালিক/ফাইল port
  অসংযুক্ত থাকলে ক্ষেত্র খসড়া, প্রকাশ সৎ ৫০৩।
- **ট্যাক্সোনমি (৮৬১–৮৬৫):** `platform/taxonomy` —
  ২৫/২৫ পাস, ২১টি operation। বিষয়বস্তু/সূচি port
  অসংযুক্ত থাকলে বাঁধা ও সূচির অবস্থা `unknown`,
  নিশ্চিত গণনায় নয়।

মোট মডিউল পরীক্ষা ২৯+৩১+১৮+২৭+৩০+২৫ = ১৬০/১৬০ পাস।

## Wiring

- নতুন `apps/api/src/server/wiring-steps-0841-0865.js`
  (আগের চক্রের ধাঁচে): আমদানি ১৪, ছাঁচ-মিলন ১৪,
  নথি-মিলন ১৮, কনটেন্ট টাইপ ১৯, ফিল্ড নির্মাতা ১২,
  ট্যাক্সোনমি ২১ = ৯৮টি operation, প্রতিটি ঠিক একবার,
  সবই বিদ্যমান catalog gate `tenant.resource.read`-এ —
  নতুন RBAC code ছাড়া (gate প্রয়োজনীয়, যথেষ্ট নয় —
  প্রতিটি মডিউল নিজের ভূমিকা-ছক আবার যাচাই করে)।
  মডিউল নাম platform (ভুয়া নাম নেই), catalog ৪৯-ই
  থাকে। Router ৩১৫৩ → ৩২৫১। এই চক্রে DELETE ঠিক ২টি
  (আমদানি ও ছাঁচ-মিলনের কাজ প্রত্যাহার); নথি-মিলনে
  DELETE নেই — ইতিহাস মোছা যায় না।
- সংঘর্ষ (route): জীবন্ত পৃষ্ঠের সঙ্গে হুবহু,
  parameter-pattern ও literal/parameter overlap —
  তিনটিই গণনা করে শূন্য, কোনো পরিবারে উপসর্গ লাগেনি,
  পুরোনো surface অক্ষত। ভিতরেও হুবহু, pattern ও
  literal/parameter overlap তিনটিই শূন্য
  (screen/audit/stats parameter পরিবারের পাশে, নিচে
  নয়); তবু literal-first ক্রম রাখা হয়েছে।
- ভূমিকা tenant membership থেকে ও বয়সের শ্রেণি
  child-safety store থেকে প্রতি অনুরোধে
  (adult/minor/unknown ও child/teen/adult/unknown);
  অজানা বয়স প্রাপ্তবয়স্ক প্রমাণ নয় — কনটেন্ট টাইপের
  দর্শক-শ্রেণি সংজ্ঞাতেই বাঁধা, `adult_only`/entitled
  পড়া entitlement port-এর পেছনে। মালিক/পরিচালক
  ছয়টিতেই tenant_admin, বাকিরা member (ট্যাক্সোনমিতে
  viewer)। staff grant নিজে-নিবন্ধিত/নিজে-দাবি করা
  পরিচয় হিসাবে বাঁধা নয় = denied: কোনো tenant
  ব্যবহারকারী ops_observer, super_admin, doc_keeper
  বা qa নন — আমদানি/ছাঁচ-মিলনের audit/stats,
  নথি-মিলনের যাচাই/মিলন/আটকানো/প্রত্যাহার ও
  audit/stats, ফিল্ড নির্মাতা ও ট্যাক্সোনমির
  audit/stats সবই বাতিল; কনটেন্ট টাইপে কর্মী ভূমিকা
  সরাসরি বাতিল। নিজের লেখা নিজে প্রকাশ ও নিজের দাবি
  নিজে যাচাই হয় না। মুখের কথায় আমদানি/মিলন/যাচাই/
  প্রকাশ/সূচি/কর্মী দাবি হয় না।
- Audit: ছয় মডিউলের কোনোটিতেই audit sink port নেই
  (প্রতিটির অভ্যন্তরীণ append-only audit), তাই
  `auditChain:false` সৎভাবে ঘোষিত।
- সৎ আটকানো port: আমদানির উৎস/সংরক্ষণ বাঁধা নয়
  (`pending/source_unbound`, লেখা হয়নি); ছাঁচ-মিলনের
  তথ্য/render/সংরক্ষণ বাঁধা নয় (`pending`, নামানো
  ৫০৩); নথি-মিলনের সত্য-পোর্ট বাঁধা নয় (দাবি
  `unverified`, মিলন হয়নি); কনটেন্ট টাইপের প্রকাশ/
  entitlement বাঁধা নয় (`publish_pending`, মান
  আটকানো); ফিল্ড নির্মাতার মালিক/ফাইল port বাঁধা নয়
  (খসড়া, প্রকাশ ৫০৩); ট্যাক্সোনমির বিষয়বস্তু/সূচি
  port বাঁধা নয় (বাঁধা ও সূচি `unknown`)।

## গোনা ফল

- Merge regression আসল HTTP-তে ২/২
  (`steps-0841-0865-merge.test.js`): ৯৮টি route ঠিক
  একবার ও gate মিল, বেনামি ৪০১, portsBound সৎ,
  DELETE ঠিক ২টি; শৃঙ্খল — আমদানিতে সদস্যের কাজ
  `pending/source_unbound`, stage `pending`, commit
  ৪০৯, মালিকের কাছে ৪০৪, audit/stats বাতিল, ভূমিকার
  দাবি `FORBIDDEN_FIELD`, DELETE-এ `revoked`;
  ছাঁচ-মিলনে (অতিরিক্ত) ছাঁচ ও কাজ `pending`, process
  `pending`, নামানো ৫০৩, audit/stats বাতিল, DELETE-এ
  `revoked`; নথি-মিলনে (খণ্ডের পরিধি) সদস্যের নথি
  বাতিল, মালিকের নথি ও দাবি `unverified`,
  যাচাই/মিলন/আটকানো/প্রত্যাহার ও audit/stats বাতিল,
  প্রতিবেদন অমিলিত; কনটেন্ট টাইপে সদস্যের ধরন বাতিল,
  মালিকের `physical_product` ধরন তৈরি ও চালু, নিজের
  প্রকাশ `SELF_PUBLISH`, দ্বিতীয় অ্যাডমিনের প্রকাশ
  `publish_pending/pending_port_unbound`, সদস্যের কাছে
  ৪০৪, `social_post` `PURPOSE_NOT_IN_SCOPE`,
  child_directed শারীরিক ধরন `CHILD_SAFETY`; ফিল্ড
  নির্মাতায় সদস্যের ক্ষেত্র বাতিল, মালিকের খসড়া,
  প্রকাশ ৫০৩ `OWNER_PORT_UNBOUND`, সদস্যের কাছে ৪০৪,
  audit/stats বাতিল; ট্যাক্সোনমিতে দর্শকের শ্রেণি
  বাতিল, মালিকের শ্রেণি/পদ, বাঁধা `unknown/
  port_unbound`, reindex `unknown`, দর্শকের পড়া
  চললেও অজানা বাঁধা দেখা যায় না, audit/stats বাতিল।
- pg-proof পুনঃগণনা: scope ১৯১ → ১৯৭ (১৯৬ মডিউল
  scope + platform; নতুন platform-data-import,
  platform-document-merge,
  platform-document-reconciliation,
  platform-content-type, platform-field-builder,
  platform-taxonomy), migration ২৭৩ → ২৭৯,
  প্রতিটির down আছে (আসল PostgreSQL প্রয়োগ প্রমাণিত
  নয়; `DATABASE_URL` ছাড়া live proof pending বলেই
  থামে)। আগের ২৮টি merge test-এর router গণনা ও
  pg-proof পরীক্ষার scope গণনা নতুন গোনা মানে
  হালনাগাদ — কোনো পরীক্ষা দুর্বল করা হয়নি।
- Syntax ২০৩৬/২০৩৬, OpenAPI ৩২৫১ operation (৬৬৯
  আসল schema, ২৫৮২ envelope-only), ২৯০২ path, ৪৯
  মডিউল, drift নেই; পুরো রিপো ৬৯৯০/৬৯৯০ পাস,
  ব্যর্থ ০, typecheck ত্রুটি ০।

## আটকানো (সৎ)

আসল PostgreSQL migration/RLS ও জীবন্ত pg-proof,
আমদানির আসল উৎস/সংরক্ষণ ও লেখা-ফিরিয়ে-নেওয়ার
প্রমাণ, ছাঁচ-মিলনের আসল তথ্য/render/সংরক্ষণ ও নথি
নামানো, নথি-মিলনের আসল সত্য-পোর্টে (কোড/API/পর্দা
তালিকা) যাচাই ও doc-keeper/qa কর্মী, কনটেন্ট টাইপের
আসল প্রকাশ/entitlement ব্যবস্থা ও শারীরিক পণ্যের
checkout/fulfilment (e-commerce brand-এর কাজ),
ফিল্ড নির্মাতার আসল মালিক-নিবন্ধন/ফাইল-যাচাই,
ট্যাক্সোনমির আসল বিষয়বস্তু/খোঁজ-সূচি,
ops-observer/super-admin/doc-keeper/qa grant,
ওয়েব/মোবাইল পর্দা আসল যন্ত্রে, স্থায়ী সংগ্রহ।
কোনোটিই পাস বলে চালানো হয়নি। গ্রাহক ০, আয় ০,
পাইলট ০।
