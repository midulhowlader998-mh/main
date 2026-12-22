# ধাপ ৮৯১–৯১৫ — merge QA (Coordinator)

পাঁচটি module merge হয়েছে। অন্য স্ট্রিম সক্রিয় আছে কি না
প্রথমে যাচাই করা হয়েছে (৮৯১–৯১৫-এর wiring আগে থেকে ছিল
না, PROGRESS-এ ৮৯০ পর্যন্তই ছিল, যৌথ ফাইলে বাইরের লেখা
নেই), তারপর প্রতিটি মডিউলের নিজের পরীক্ষা Coordinator নিজে
চালিয়ে গণনা করেছেন। গ্রাহক ০, আয় ০, পাইলট ০।

## মডিউল (গণনা + spec-মিল)

- **ম্যাগাজিন (৮৯১–৮৯৫):** `platform/magazine` —
  ৩২/৩২ পাস, ২৩টি operation। প্রকাশ/entitlement port
  অসংযুক্ত থাকলে সংখ্যা `publish_pending`, জনসমক্ষে নয়,
  entitled মূল লেখা আটকে থাকে।
- **ল্যান্ডিং পৃষ্ঠা (৮৯৬–৯০০):** `platform/landing-page` —
  ২৫/২৫ পাস, ১৮টি operation। প্রকাশ/lead port অসংযুক্ত
  থাকলে পৃষ্ঠা `publish_pending`, lead `not_sent`,
  `conversionRate: null` — রূপান্তর-হার বানানো হয় না।
- **কোম্পানি সাইট (৯০১–৯০৫):** `platform/company-site` —
  ৩১/৩১ পাস, ২১টি operation। প্রকাশ/domain/storage/
  contact port অসংযুক্ত থাকলে সাইট `publish_pending`,
  জনসমক্ষে নয়, যোগাযোগ-বিজ্ঞপ্তি pending।
- **গ্যালারি (৯০৬–৯১০):** `platform/gallery` —
  ৩১/৩১ পাস, ২৩টি operation। storage/scan/variant port
  অসংযুক্ত থাকলে ছবি `pending_storage`/`pending_scan`,
  `mediaRef: null` — ভুয়া ছবি কোথাও নয়।
- **সিভি সাইট (৯১১–৯১৫):** `platform/cv-site` —
  ৩০/৩০ পাস, ২১টি operation। প্রকাশ/export port অসংযুক্ত
  থাকলে সিভি `publish_pending`, রপ্তানি
  `export_pending`, সব দাবি `self_declared_unverified`,
  `ageVerified: false`।

মোট মডিউল পরীক্ষা ৩২+২৫+৩১+৩১+৩০ = ১৪৯/১৪৯ পাস,
মোট ১০৬টি operation।

## Merge-এর আগে অডিট-ফাঁস যাচাই

পাঁচ মডিউলেরই `auditTrail` ও `stats` নিজের ভাড়াটের
সারিতে ছাঁকা আছে (আগের চক্রের ফাঁস এখানে নেই) — সংশোধন
লাগেনি, কোনো পরীক্ষা দুর্বল করা হয়নি।

## Wiring

- নতুন `apps/api/src/server/wiring-steps-0891-0915.js`
  (আগের চক্রের ধাঁচে): ম্যাগাজিন ২৩, ল্যান্ডিং ১৮,
  কোম্পানি সাইট ২১, গ্যালারি ২৩, সিভি সাইট ২১ = ১০৬টি
  operation, প্রতিটি ঠিক একবার, সবই বিদ্যমান catalog gate
  `tenant.resource.read`-এ — নতুন RBAC code ছাড়া (gate
  প্রয়োজনীয়, যথেষ্ট নয় — প্রতিটি মডিউল নিজের
  ভূমিকা-ছক আবার যাচাই করে)। মডিউল নাম platform (ভুয়া
  নাম নেই), catalog ৪৯-ই থাকে। Router ৩৩৪৫ → ৩৪৫১।
  এই চক্রে DELETE ঠিক ৩টি (গ্যালারির ছবি প্রত্যাহার,
  সিভির আইটেম ও দক্ষতা সরানো — সবই নরম, হার্ড-মোছা নয়)।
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
  সংখ্যা/পৃষ্ঠা/সাইট/অ্যালবামের সংজ্ঞাতেই বাঁধা,
  entitled পড়া entitlement port-এর পেছনে, সিভির
  প্রাপ্তবয়স্ক ঘোষণা বয়স-যাচাই নয়। মালিক/পরিচালক
  ম্যাগাজিন, ল্যান্ডিং, কোম্পানি সাইট ও গ্যালারিতে
  tenant_admin, বাকিরা ম্যাগাজিন/গ্যালারিতে member,
  ল্যান্ডিং/কোম্পানিতে viewer; সিভিতে প্রতিটি সদস্য
  শুধু নিজের সিভির cv_owner। staff grant
  নিজে-নিবন্ধিত/নিজে-দাবি করা পরিচয় হিসাবে বাঁধা
  নয় = denied: কোনো tenant ব্যবহারকারী staff,
  super_admin, qa, verifier বা সিভি moderator নন —
  ম্যাগাজিন/ল্যান্ডিং/কোম্পানি/গ্যালারিতে কর্মী ভূমিকা
  সরাসরি বাতিল (audit/stats শুধু tenant_admin, অডিট
  সারি নিজের ভাড়াটেরই), সিভির audit/stats/reinstate
  সবার কাছে বাতিল। নিজের সংখ্যা নিজে অনুমোদন ও
  নিজের পৃষ্ঠা নিজে প্রকাশ হয় না। মুখের কথায়
  প্রকাশ/entitled/সংরক্ষিত/scan-শেষ/পাঠানো/যাচাইকৃত/
  কর্মী দাবি হয় না।
- Audit: পাঁচ মডিউলের কোনোটিতেই audit sink port নেই
  (প্রতিটির অভ্যন্তরীণ append-only audit), তাই
  `auditChain:false` সৎভাবে ঘোষিত।
- সৎ আটকানো port: ম্যাগাজিনের প্রকাশ/entitlement বাঁধা
  নয় (`publish_pending`, মূল লেখা আটকানো); ল্যান্ডিংয়ের
  প্রকাশ/lead/entitlement বাঁধা নয় (`publish_pending`,
  lead `not_sent`, `conversionRate: null`); কোম্পানি
  সাইটের প্রকাশ/domain/storage/contact বাঁধা নয়
  (`publish_pending`, বিজ্ঞপ্তি pending); গ্যালারির
  storage/scan/variant বাঁধা নয় (`pending_storage`/
  `pending_scan`, `mediaRef: null`); সিভির প্রকাশ/export
  বাঁধা নয় (`publish_pending`, `export_pending`,
  `self_declared_unverified`)।

## গোনা ফল

- Merge regression আসল HTTP-তে ২/২
  (`steps-0891-0915-merge.test.js`): ১০৬টি route ঠিক
  একবার ও gate মিল, বেনামি ৪০১, portsBound সৎ,
  DELETE ঠিক ৩টি; শৃঙ্খল — ম্যাগাজিনে পাঠকের তৈরি
  বাতিল, মালিকের সংখ্যা/বিভাগ/লেখা/জমা, নিজের অনুমোদন
  বাতিল, দ্বিতীয় অ্যাডমিনের অনুমোদন ও প্রকাশ
  `publish_pending/pending_port_unbound`, পাঠকের কাছে
  ৪০৪, ভূমিকার দাবি `FORBIDDEN_FIELD`, audit/stats
  পাঠকের কাছে বাতিল; ল্যান্ডিংয়ে দর্শকের তৈরি বাতিল,
  মালিকের পৃষ্ঠা/জমা, নিজের প্রকাশ বাতিল, দ্বিতীয়
  অ্যাডমিনের প্রকাশ `publish_pending`, দর্শকের কাছে
  ৪০৪, প্রতিবেদনে `conversionRate: null`, বীজ-প্রকাশিত
  (service-এ বীজ, প্রকাশ port tenant wiring-এ বাঁধা নয়)
  পৃষ্ঠায় সম্মতিসহ lead `not_sent`, audit/stats দর্শকের
  কাছে বাতিল; কোম্পানি সাইটে দর্শকের তৈরি বাতিল,
  মালিকের সাইট/সেবা/জমা/প্রকাশ `publish_pending`,
  প্রকাশ্য পৃষ্ঠা ৪০৪, audit/stats দর্শকের কাছে বাতিল;
  গ্যালারিতে সদস্যের অ্যালবাম ও ছবি `pending_storage`
  (`mediaRef: null`), খালি অ্যালবাম প্রকাশ
  `EMPTY_ALBUM`, পরিসংখ্যানে pending ১/ready ০,
  DELETE-প্রত্যাহার, audit/stats সদস্যের কাছে বাতিল;
  সিভিতে সদস্যের প্রোফাইল/আইটেম/দক্ষতা, প্রকাশ
  `publish_pending`, প্রকাশ্য পৃষ্ঠা ৪০৪, রপ্তানি
  `EXPORT_NOT_PUBLISHED`, `self_declared_unverified` ও
  `ageVerified: false`, moderator audit/stats/reinstate
  সবার কাছে বাতিল, DELETE-এ আইটেম ও দক্ষতা সরানো।
- pg-proof পুনঃগণনা: scope ২০২ → ২০৭ (২০৬ মডিউল
  scope + platform; নতুন platform-magazine,
  platform-landing-page, platform-company-site,
  platform-gallery, platform-cv-site), migration
  ২৮৪ → ২৮৯, প্রতিটির down আছে (disk থেকে গণনা; আসল
  PostgreSQL প্রয়োগ প্রমাণিত নয়, `DATABASE_URL` ছাড়া
  live proof pending বলেই থামে)। আগের ৩০টি merge
  test-এর router গণনা ও pg-proof পরীক্ষার scope গণনা
  নতুন গোনা মানে হালনাগাদ — কোনো পরীক্ষা দুর্বল করা
  হয়নি।
- Syntax ২১১০/২১১০, OpenAPI ৩৪৫১ operation (৬৬৯
  আসল schema, ২৭৮২ envelope-only), ৩০৭২ path, ৪৯
  মডিউল, drift নেই; পুরো রিপো ৭২৯০/৭২৯০ পাস,
  ব্যর্থ ০, typecheck ত্রুটি ০।

## আটকানো (সৎ)

আসল PostgreSQL migration/RLS ও জীবন্ত pg-proof,
ম্যাগাজিনের আসল প্রকাশ/entitlement, ল্যান্ডিংয়ের আসল
প্রকাশ/lead-পাঠানো/entitlement, কোম্পানি সাইটের আসল
প্রকাশ/domain/storage/যোগাযোগ-বিজ্ঞপ্তি, গ্যালারির আসল
storage/scan/variant ও সই-করা ডেলিভারি, সিভির আসল
প্রকাশ/PDF রপ্তানি ও বয়স/যোগ্যতা যাচাই,
staff/super-admin/moderator grant, ওয়েব/মোবাইল পর্দা
আসল যন্ত্রে, স্থায়ী সংগ্রহ। কোনোটিই পাস বলে চালানো
হয়নি। গ্রাহক ০, আয় ০, পাইলট ০।
