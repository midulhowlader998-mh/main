# ধাপ ৭৯১–৮১৫ — merge QA (Coordinator)

পাঁচ টিমের কাজে নিজেদের ফাইলে সংঘর্ষ পাওয়া যায়নি, প্রতি
বিষয়ে একটাই সংস্করণ। অন্য স্ট্রিম সক্রিয় আছে কি না প্রথমে
যাচাই করা হয়েছে (PROGRESS ও যৌথ ফাইলের হ্যাশ দুইবার
স্থিতিশীল, ৭৯১–৮১৫-এর wiring আগে থেকে ছিল না, PROGRESS-এ
৭৯০ পর্যন্তই ছিল, বাইরের লেখা নেই), তারপর প্রতিটি
মডিউলের নিজের পরীক্ষা Coordinator নিজে চালিয়ে গণনা
করেছেন। গ্রাহক ০, আয় ০, পাইলট ০।

## মডিউল (গণনা + spec-মিল)
- **সাপোর্ট ডেস্ক (৭৯১–৭৯৫):**
  `platform/support-desk` — ২৮/২৮ পাস, ২৪টি
  operation। staff grant অসংযুক্ত থাকলে কর্মীর কাজ
  সৎভাবে denied, বিজ্ঞপ্তি `not_sent`, সংযুক্তি
  `not_stored` ও নামানো ৫০৩ — ভুয়া সাফল্য নয়;
  রেটিং না দিলে `null`, সময়ের প্রতিশ্রুতি নেই।
- **প্রমাণের দরজা (৭৯৬–৮০০):** `platform/proof-gate`
  — ২৭/২৭ পাস, ১৮টি operation।
  `evidenceVerifierPort` অসংযুক্ত থাকলে প্রমাণ
  `unverified/port_unbound`, দরজা fail-closed,
  four-eyes — নিজের দাবি বা প্রমাণ নিজে পাস নয়।
- **পাইলট প্রস্তুতি (৮০১–৮০৫):**
  `platform/pilot-readiness` — ২৮/২৮ পাস, ২৩টি
  operation। প্রমাণ port অসংযুক্ত থাকলে শর্ত
  `unknown`, প্রস্তুতি `not_ready`,
  `realPilotProven:false`, পাইলট ০।
- **মূল্য পরীক্ষা (৮০৬–৮১০):** `platform/pricing-test`
  — ২৫/২৫ পাস, ১৫টি operation। payment port
  অসংযুক্ত থাকলে checkout `pending`, `paid` কখনো
  নয়; শিশু-লক্ষ্য নয় — প্রাপ্তবয়স্ক প্রমাণ ছাড়া
  বণ্টন নয়।
- **প্রতিক্রিয়া সংগ্রহ (৮১১–৮১৫):**
  `platform/feedback-collection` — ১৮/১৮ পাস, ১৩টি
  operation। k=5 suppression (১–৪ জনে গণনা
  `null`), rating `null`, বিজ্ঞপ্তি `not_sent`।

মোট মডিউল পরীক্ষা ২৮+২৭+২৮+২৫+১৮ = ১২৬/১২৬ পাস।

## Wiring
- নতুন `apps/api/src/server/wiring-steps-0791-0815.js`
  (আগের চক্রের ধাঁচে): সাপোর্ট ডেস্ক ২৪, প্রমাণের
  দরজা ১৮, পাইলট প্রস্তুতি ২৩, মূল্য পরীক্ষা ১৫,
  প্রতিক্রিয়া সংগ্রহ ১৩ = ৯৩টি operation, প্রতিটি
  ঠিক একবার, সবই বিদ্যমান catalog gate
  `tenant.resource.read`-এ — নতুন RBAC code ছাড়া
  (gate প্রয়োজনীয়, যথেষ্ট নয় — প্রতিটি মডিউল
  নিজের ভূমিকা-ছক আবার যাচাই করে)। মডিউল নাম
  platform (ভুয়া নাম নেই), catalog ৪৯-ই থাকে।
  Router ২৯৬৪ → ৩০৫৭। এই চক্রে DELETE নেই
  (শুধু POST ও GET)। স্থির segment
  `:id`/`:slug`/`:gateKey`/`:ref`-এর আগে বসে
  (সাপোর্টের tickets/articles/screen, প্রমাণের
  gates/screen, পাইলটের cohorts/me/screen, মূল্যের
  summary/experiments/payments, প্রতিক্রিয়ার
  items/queue/stats/screen ও audit/stats কখনো id
  হিসেবে ধরা পড়ে না)।
- সংঘর্ষ (route): জীবন্ত পৃষ্ঠের সঙ্গে হুবহু,
  parameter-pattern ও literal/parameter overlap —
  তিনটিই গণনা করে শূন্য, কোনো পরিবারে উপসর্গ
  লাগেনি, পুরোনো surface অক্ষত। ভিতরে হুবহু ও
  pattern শূন্য; literal/parameter overlap ঠিক
  ১টি (প্রতিক্রিয়ার `items/mine` বনাম `items/:id`),
  literal-first ক্রমে মেটানো — `mine` কখনো id
  হিসেবে ধরা পড়ে না, merge পরীক্ষায় নিজের তালিকা
  হিসেবেই উত্তর দিয়ে প্রমাণিত।
- ভূমিকা tenant membership থেকে ও বয়সের শ্রেণি
  child-safety store থেকে প্রতি অনুরোধে
  (adult/minor/unknown ও child/teen/adult/unknown);
  অজানা বয়স প্রাপ্তবয়স্ক প্রমাণ নয় — মূল্য
  পরীক্ষায় অজানা-বয়স সদস্য ও মালিক দুজনেই
  বণ্টনে `ADULT_ONLY` বাতিল, দেহে
  `adultAttested` দাবি `FORBIDDEN_FIELD`।
  মালিক/পরিচালক সাপোর্ট, প্রমাণ ও প্রতিক্রিয়ায়
  tenant_admin এবং পাইলটে শুধু-পড়া observer;
  বাকিরা member (পাইলটে pilot_member, নিজের
  আমন্ত্রণ/সম্মতি মাত্র; মূল্য পরীক্ষায় সবাই
  ক্রেতা-member)। staff grant নিজে-নিবন্ধিত/
  নিজে-দাবি করা পরিচয় হিসাবে বাঁধা নয় = denied:
  কোনো tenant ব্যবহারকারী super_admin,
  support_lead, support_agent, verifier, qa,
  ops_staff, pricing_ops, finance_observer,
  triage_ops বা module_owner নন — টিকিট বণ্টন/
  অবস্থা/উত্তরণ/অভ্যন্তরীণ নোট, নির্দেশিকা লেখা,
  দরজা যাচাই/পাস/শর্তসাপেক্ষ/আটকানো, দল তৈরি/
  আমন্ত্রণ/প্রস্তুতি-তালিকা/খোলা, পরীক্ষা তৈরি/
  শুরু/সিদ্ধান্ত/ফল, প্রতিক্রিয়া বাছাই/সারি/দ্বৈত-
  যুক্তি এবং audit/stats সবই বাতিল, নিজে
  অনুমোদন/যাচাই/প্রকাশ হয় না। মুখের কথায় টাকা/
  প্রাপ্তবয়স্ক/কর্মী/রেটিং দাবি হয় না।
- Audit: পাঁচ মডিউলের কোনোটিতেই audit sink port নেই
  (প্রতিটির অভ্যন্তরীণ append-only audit), তাই
  `auditChain:false` সৎভাবে ঘোষিত।
- সৎ আটকানো port: সাপোর্টের staff-grant যাচাই,
  বিজ্ঞপ্তি ও সংযুক্তি-সংরক্ষণ port বাঁধা নয়
  (`not_sent`, `not_stored`, নামানো ৫০৩, রেটিং
  `null`); প্রমাণের `evidenceVerifierPort` বাঁধা
  নয় (প্রমাণ `unverified/port_unbound`, দরজা
  fail-closed, প্রকাশ আটকানো); পাইলটের প্রমাণ
  port বাঁধা নয় (passed দাবি `unknown`, প্রস্তুতি
  `not_ready`, `realPilotProven:false`, পাইলট ০);
  মূল্যের staff-grant ও payment port বাঁধা নয়
  (পরীক্ষার কাজ বাতিল, checkout `pending`, `paid`
  কখনো নয়, আয় ০); প্রতিক্রিয়ার বিজ্ঞপ্তি port
  বাঁধা নয় (`not_sent/port_unbound`, k=5
  suppression-এ গণনা `null`, rating `null`)।

## গোনা ফল
- Merge regression আসল HTTP-তে ২/২
  (`steps-0791-0815-merge.test.js`): ৯৩টি route ঠিক
  একবার ও gate মিল, বেনামি ৪০১, portsBound সৎ,
  DELETE নেই; শৃঙ্খল — সাপোর্টে টিকিট খোলা ও
  `not_sent`, tenant তালিকা, কর্মীর ছয় কাজ ও
  audit/stats বাতিল, সংযুক্তি `not_stored` ও
  নামানো ৫০৩, দেহে ভূমিকার দাবি
  `FORBIDDEN_FIELD`, নির্দেশিকা শূন্য; প্রমাণে
  tenant admin দরজা বানান, সদস্যের দুই প্রমাণই
  `unverified/port_unbound`, যাচাই/পাস/শর্তসাপেক্ষ/
  আটকানো/প্রত্যাহার-পাস/কড়া ও audit/stats বাতিল,
  প্রকাশ আটকানো, `verified` দাবি
  `FORBIDDEN_FIELD`; পাইলটে host-seam দলে passed
  দাবি `unknown`, observer-এর প্রস্তুতি
  `not_ready` ও `realPilotProven:false`, দল তৈরি/
  খোলা/তালিকা ও audit/stats বাতিল, বাইরের সদস্যের
  দল শূন্য ও প্রস্তুতি ৪০৪, নিজের সদস্যপদ শূন্য;
  মূল্যে host-seam চলমান পরীক্ষায় অজানা-বয়স সদস্য
  ও মালিক দুজনেই বণ্টনে `ADULT_ONLY`,
  `adultAttested` দাবি `FORBIDDEN_FIELD`, নিজের
  উদ্ধৃতি ও checkout ৪০৪ (বণ্টনই হয়নি, `paid`
  নয়), তৈরি/summary/ফল/audit/stats বাতিল;
  প্রতিক্রিয়ায় জমা ও rating `null`, `items/mine`
  নিজের তালিকা, tenant admin-এর সমষ্টি k=5
  চাপা (`total:null`), সারি/বাছাই/audit বাতিল,
  ব্যক্তিগত প্রতিক্রিয়া tenant admin-এর কাছে
  ৪০৪, rating দাবি `FORBIDDEN_FIELD`, নিজের
  অনুসরণে বিজ্ঞপ্তি `not_sent`, প্রত্যাহারে লেখা
  মুছে যায়। পাইলট দল ও মূল্য পরীক্ষা শুধু
  host service seam দিয়ে বসানো, যাতে প্রস্তুতি ও
  প্রাপ্তবয়স্ক গেট আসল HTTP-তে পৌঁছানো যায় —
  কোনো tenant ব্যবহারকারীর staff grant তাতে
  বাঁধা হয়নি।
- pg-proof পুনঃগণনা: scope ১৮১ → ১৮৬ (১৮৫ মডিউল
  scope + platform; নতুন platform-support-desk,
  platform-proof-gate, platform-pilot-readiness,
  platform-pricing-test,
  platform-feedback-collection), migration
  ২৬৩ → ২৬৮, প্রতিটির down আছে (আসল PostgreSQL
  প্রয়োগ প্রমাণিত নয়; `DATABASE_URL` ছাড়া live
  proof pending বলেই থামে)। আগের ২৬টি merge
  test-এর router গণনা ও pg-proof পরীক্ষার scope
  গণনা নতুন গোনা মানে হালনাগাদ — কোনো পরীক্ষা
  দুর্বল করা হয়নি।
- Syntax ১৯৫৪/১৯৫৪, OpenAPI ৩০৫৭ operation (৬৬৯
  আসল schema, ২৩৮৮ envelope-only), ২৭৩৪ path, ৪৯
  মডিউল, drift নেই; পুরো রিপো ৬৬৯৮/৬৬৯৮ পাস,
  ব্যর্থ ০, typecheck ত্রুটি ০।

## আটকানো (সৎ)
আসল PostgreSQL migration/RLS ও জীবন্ত pg-proof, আসল
staff-grant যাচাই ও কর্মী নিয়োগ, সাপোর্ট বিজ্ঞপ্তি
পৌঁছানো ও সংযুক্তির আসল সংরক্ষণ/স্ক্যান, প্রমাণ
যাচাইয়ের আসল port ও স্বতন্ত্র verifier/qa,
পাইলটের আসল প্রমাণ port, আসল আমন্ত্রণ পৌঁছানো ও
আসল পাইলট (পাইলট ০), মূল্য পরীক্ষার আসল
staff-grant/payment port, মার্চেন্ট হিসাব ও
প্রাপ্তবয়স্ক প্রমাণের আসল উৎস, প্রতিক্রিয়ার আসল
বিজ্ঞপ্তি পৌঁছানো ও বাছাইকারী কর্মী,
super-admin/support-lead/agent/verifier/qa/
ops-staff/pricing-ops/finance-observer/triage-ops/
module-owner grant, ওয়েব/মোবাইল পর্দা আসল যন্ত্রে,
স্থায়ী সংগ্রহ। কোনোটিই পাস বলে চালানো হয়নি।
গ্রাহক ০, আয় ০, পাইলট ০।
