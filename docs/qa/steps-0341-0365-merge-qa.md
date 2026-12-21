# ধাপ ৩৪১–৩৬৫ — merge QA (Coordinator)

পাঁচ টিমের কাজে সংঘর্ষ পাওয়া যায়নি, প্রতি বিষয়ে একটাই
সংস্করণ। অন্য স্ট্রিম সক্রিয় আছে কি না প্রথমে যাচাই করা
হয়েছে (সংশ্লিষ্ট ডিরেক্টরি ও নথিতে সাম্প্রতিক বদল নেই —
স্থিতিশীল), তারপর প্রতিটি মডিউলের নিজের পরীক্ষা Coordinator
নিজে চালিয়ে গণনা করেছেন। গ্রাহক ০, আয় ০, পাইলট ০।

## মডিউল (গণনা + spec-মিল)
- **শিক্ষক ড্যাশবোর্ড (৩৪১–৩৪৫):** `learning/teacher-dashboard`
  — ২১/২১ পাস, spec-এর ঠিক ৩টি পথ। সংখ্যা কেবল বাঁধা port-এর
  সারি থেকে, ছোট দলে (<৫) গড়/দুর্বল বিষয় দমন, লেখার পথ নেই।
- **ছাত্র ড্যাশবোর্ড (৩৪৬–৩৫০):** `learning/student-dashboard`
  — ২৯/২৯ পাস, spec-এর ঠিক ৩টি পথ। অভিভাবক যাচাই-করা
  সংযোগে summary-রূপ, শিক্ষক/admin/ops বাতিল।
- **প্রতিষ্ঠান ড্যাশবোর্ড (৩৫১–৩৫৫):**
  `institution/institution-dashboard` — ৩৪/৩৪ পাস, spec-এর
  ৩টি পথ + নকশা-বাঁধা widget-layout PUT (কেবল নিজের layout)।
  সমষ্টি-মাত্র, ছোট-দল দমন + secondary suppression, ops-এর
  tenant তথ্য নেই।
- **মোবাইল শেখা (৩৫৬–৩৬০):** `learning/mobile-learning` —
  ২৫/২৫ পাস, spec-এর ৩টি পথ + নকশা-বাঁধা devices/preferences/
  sync/push route (মোট ১০টি operation)। সম্পন্ন কেবল recorder
  নিশ্চিত করলে; client দাবি সম্পন্ন নয়।
- **খালি অবস্থা (৩৬১–৩৬৫):** `platform/empty-states` —
  ২২/২২ পাস, spec-এর ১টি পথ + নকশা-বাঁধা platform-admin
  template catalog; লেখার route নেই, demo তথ্য কখনো নয়।

মোট মডিউল পরীক্ষা ২১+২৯+৩৪+২৫+২২ = ১৩১/১৩১ পাস।

## Wiring
- নতুন `apps/api/src/server/wiring-steps-0341-0365.js`
  (আগের চক্রের ধাঁচে): শিক্ষক ৩, ছাত্র ৩, প্রতিষ্ঠান ৪,
  মোবাইল ১০, খালি অবস্থা ২ = ২২টি operation, প্রতিটি ঠিক
  একবার। Tenant পৃষ্ঠগুলো বিদ্যমান catalog gate
  `tenant.resource.read`-এ, খালি-অবস্থা template
  `authenticated`, admin catalog `platform.system.configure`
  — নতুন RBAC code ছাড়া (gate প্রয়োজনীয়, যথেষ্ট নয় —
  প্রতিটি মডিউল নিজের ভূমিকা-ছক আবার যাচাই করে)। মডিউল নাম
  learning/institution/platform (ভুয়া নাম নেই), catalog ৪৯-ই
  থাকে। Router ১৪৯৮ → ১৫২০। Hard delete শুধু মোবাইল device
  প্রত্যাহারে (session status-revoked, push subscription বাদ)।
- ভূমিকা tenant membership থেকে প্রতি অনুরোধে; manager-এর
  আসল শিক্ষক-প্রমাণ থাকলে teacher। শিক্ষক ড্যাশবোর্ডে
  admin→institution_admin; প্রতিষ্ঠান ড্যাশবোর্ডে
  owner→institution_owner, admin→institution_admin, শিক্ষক
  কেবল নিজের শ্রেণি, institutionId নিজ tenant (অন্য selector
  NOT_FOUND)। অভিভাবকের সন্তান-সংযোগ শুধু যাচাই-করা সংযোগ
  (child-safety verified + সক্রিয় guardian-link) — শ্রেণি
  থেকে অনুমান করা child id অভিভাবক-প্রমাণ নয়। Ops read-all
  tenant route-এ বাঁধা হয়নি।
- বাঁধা port (সব সংখ্যা নথিভুক্ত সারি থেকে গণনা, বানানো নয়):
  চারটিরই audit chain; শিক্ষকের assignments/roster/marking/
  weakTopics/results আসল শ্রেণি/বিষয়/মূল্যায়ন/অনুশীলন/ভুলের
  খাতা/প্রকাশিত ফল store-এ (marking-এর সারি কেবল তখনই
  শ্রেণিতে বসে যখন শিক্ষার্থী পরিধির ঠিক একটি শ্রেণিতে —
  attempt-এ শ্রেণি-সংযোগ নেই বলে অনুমান করা হয় না); ছাত্রের
  enrollments/progress/streak/mistakes/languagePath/
  guardianLinks আসল course-catalog/streak/ভুলের খাতা/ভাষা/
  যাচাই-করা সংযোগ store-এ (pending_payment ভর্তি কিছু খোলে
  না); প্রতিষ্ঠানের ছয় source-ই আসল শ্রেণি-সদস্যতা/বিষয়-
  নির্ধারণ/course-catalog/প্রকাশিত ফল/ভর্তি store-এ
  (assessed = passed+failed sheet entry; ভর্তির pending/
  approved অবস্থা-মানচিত্র wiring-এ লেখা); মোবাইলের
  lessonCatalog course-catalog ভর্তি/পাঠে (শিক্ষক: নিজের
  কোর্স), guardianLinks যাচাই-করা সংযোগে। ছোট-দল দমন
  (k=৫, secondary-সহ) মডিউলের ভেতরেই অটল।
- সৎ আটকানো port: শিক্ষকের `upcoming` (রুটিন সাপ্তাহিক
  ছক, তারিখ-বাঁধা আসন্ন কাজ নয় — blocked, সংখ্যা null) ও
  `widgets` (শিক্ষক widget store নেই — ঘোষিত default ক্রম,
  `source:"default"`); মোবাইলের `progressRecorder` (পাঠ
  সম্পন্ন প্রমাণ-ভিত্তিক — client দাবি সম্পন্ন বলে রেকর্ড
  হয় না, sync pending থাকে), `deviceRegistry` (registry
  store নেই — নিবন্ধন সৎ ৫০৩) ও `pushPort` (push সরবরাহকারী
  নেই — সৎ ৫০৩), মাধ্যম variant/সময়কালও বাঁধা নয় (খালি/
  null, বানানো URL নয়); খালি অবস্থার list facts বাঁধা নয়
  (`listFacts:false` — route template দেয়, না-দেওয়া তালিকা
  আবার গণনা করে না)।

## গোনা ফল
- Merge regression আসল HTTP-তে ২/২
  (`steps-0341-0365-merge.test.js`): ২২টি route ঠিক একবার ও
  gate মিল, বেনামি ৪০১, portsBound সৎ; শৃঙ্খল — শিক্ষক
  নিজের শ্রেণির আসল সংখ্যা ও অন্য শ্রেণি অদৃশ্য, staff/
  ছাত্র বাতিল, ছাত্র ড্যাশবোর্ড আসল ভর্তি থেকে ও পরের পাঠ,
  যাচাই-করা সংযোগের আগে অভিভাবক বাতিল ও পরে summary-রূপ,
  মোবাইল হোম/পাঠ আসল ভর্তি থেকে ও device/push সৎ আটকানো,
  লিখিত খাতা pending থেকে marking-এ শূন্য, ছোট শ্রেণিতে
  গড়/দুর্বল বিষয় দমন, প্রকাশিত ফলের ছোট-দল সমষ্টি দমন
  (নম্বর ফাঁস নয়), প্রতিষ্ঠান সমষ্টি মিল ও শিক্ষকের
  own-classes পরিধি, widget layout মালিকের, খালি অবস্থা
  demo-ছাড়া ও admin catalog platform-only।
- pg-proof পুনঃগণনা: scope ৯১ → ৯৬ (৯৫ মডিউল scope +
  platform; নতুন institution-institution-dashboard,
  learning-mobile-learning, learning-student-dashboard,
  learning-teacher-dashboard, platform-empty-states),
  migration ১৭৩ → ১৭৮, প্রতিটির down আছে (আসল PostgreSQL
  প্রয়োগ প্রমাণিত নয়)।
- Syntax ১২৫৮/১২৫৮, OpenAPI ১৫২০ operation (৬৬৯ আসল
  schema, ৮৫১ envelope-only), ১৩২২ path, ৪৯ মডিউল, drift
  নেই; পুরো রিপো ৩৯৬৬/৩৯৬৬ পাস, ব্যর্থ ০, typecheck
  ত্রুটি ০।

## আটকানো (সৎ)
আসল PostgreSQL migration/RLS ও জীবন্ত pg-proof, শিক্ষকের
আসন্ন-কাজ/widget store, মোবাইলের প্রমাণ-ভিত্তিক recorder/
device registry/push সরবরাহকারী ও মাধ্যম variant, খালি
অবস্থার তালিকা-ভিত্তিক facts, ওয়েব/মোবাইল পর্দা আসল যন্ত্রে,
স্থায়ী সংগ্রহ। কোনোটিই পাস বলে চালানো হয়নি। গ্রাহক ০,
আয় ০, পাইলট ০।
