# ধাপ ৯৬৬–৯৯০ — merge QA (Coordinator)

পাঁচটি module merge হয়েছে। অন্য স্ট্রিম সক্রিয় আছে কি না
প্রথমে যাচাই করা হয়েছে (৯৬৬–৯৯০-এর wiring আগে থেকে ছিল
না, PROGRESS-এ ৯৬৫ পর্যন্তই ছিল, যৌথ ফাইলে বাইরের লেখা
নেই, module ফাইলের mtime/hash স্থির), তারপর প্রতিটি
মডিউলের নিজের পরীক্ষা Coordinator নিজে চালিয়ে গণনা
করেছেন। গ্রাহক ০, আয় ০, পাইলট ০।

## মডিউল (গণনা + spec-মিল)

- **SEO (৯৬৬–৯৭০):** `platform/seo` — ২১/২১ পাস,
  ১৬টি operation, migration-এ ৭ টেবিল RLS ও down।
  জমা/সূচি port অসংযুক্ত থাকলে সাইটম্যাপ
  `not_submitted`, রেফারেন্স নেই, সূচিভুক্তির দাবি
  কোথাও নয়।
- **ছাঁচ যাচাই (৯৭১–৯৭৫):**
  `platform/template-verification` — নিজের পরীক্ষা
  ৩০/৩০, merge-এ অডিট-ফাঁস সংশোধনের সঙ্গে ১টি
  নতুন পরীক্ষা যোগ হয়ে ৩১/৩১ পাস, ১১টি operation,
  migration+down। scan port অসংযুক্ত থাকলে ফল
  `unverified`, অনুমোদন 503; অন্যের নকশা কপি
  স্থানীয় যাচাইয়েই আটকায়; জমাদাতা নিজে সিদ্ধান্ত
  দিতে পারেন না।
- **সীমা-দরজা (৯৭৬–৯৮০):** `platform/scope-gate` —
  ২৭/২৭ পাস, ১৯টি operation, migration-এ ৬ টেবিল
  ও down। খণ্ডে "ডিজিটাল সীমা" লেখা থাকলেও
  Midul-এর সংশোধিত পরিধিতে বানানো: শারীরিক বাণিজ্য
  অনুমোদিত (শারীরিক/মিশ্র/ডিজিটাল দোকান, হোটেল,
  ভ্রমণ, রেস্তোরাঁ, রিয়েল-এস্টেটসহ অনুমোদিত ২৩
  ধরন), বাদ শুধু ডেটিং, জুয়া/বাজি, নিষিদ্ধ
  পণ্য/সেবা ও শিশু-ক্ষতিকর (মূল ৪টি)। classifier
  port অসংযুক্ত হলে অজানা ধরন `unknown`
  fail-closed, কিন্তু শারীরিক দোকান port ছাড়াই
  `allowed` প্রমাণিত।
- **ক্রাউডফান্ডিং আইনি দরজা (৯৮১–৯৮৫):**
  `platform/crowdfunding-gate` — ২২/২২ পাস, ১৮টি
  operation, migration-এ ৫ টেবিল ও down।
  `legalAdvice: false`, `lawfulnessClaimed: false`,
  অর্থ নেওয়ার পথই নেই, `fundsCollected`/
  `fundsMoved` সবসময় false।
- **সাইট অনুমতি (৯৮৬–৯৯০):**
  `platform/site-permission` — ২৮/২৮ পাস, ২২টি
  operation, migration-এ ৭ টেবিল ও down। মালিকানা
  port অসংযুক্ত হলে `OWNERSHIP_UNKNOWN`
  fail-closed, four-eyes অনুমোদন, শেষ মালিক
  সুরক্ষা।

মোট মডিউল পরীক্ষা ২১+৩১+২৭+২২+২৮ = ১২৯/১২৯ পাস
(ছাঁচ যাচাইয়ের ১টি merge-এ যোগ করা অডিট-ছাঁকনি
পরীক্ষাসহ), মোট ৮৬টি operation।

## Merge-এর আগে অডিট-ফাঁস ও digital-only যাচাই

- SEO, সীমা-দরজা ও ক্রাউডফান্ডিংয়ের `auditTrail` ও
  `stats` নিজের ভাড়াটের সারিতে ছাঁকা; সাইট
  অনুমতির history/stats সাইট-ভিত্তিক ও সদস্যপদে
  আটকানো — সংশোধন লাগেনি।
- **ছাঁচ যাচাইয়ে ফাঁস পাওয়া ও ঠিক করা হয়েছে:**
  `auditTrail` ও `stats` কর্মী-মাত্র হলেও সব
  ভাড়াটের সারি/গণনা ফেরত দিত। দুটোই এখন
  অভিনেতার নিজের ভাড়াটের সারিতে ছাঁকা (আগের
  চক্রগুলোর একই নিয়মে), নতুন পরীক্ষায় প্রমাণিত
  (অন্য ভাড়াটের কর্মীর গণনায় জমা ০, একই ভাড়াটে
  বাঁধা কর্মীর গণনায় ১)। বিদ্যমান একটি পরীক্ষার
  প্রত্যাশা এই ছাঁকনির সঙ্গে মিলিয়ে কঠোর করা
  হয়েছে (দুই দিকের গণনাই যাচাই) — কোনো পরীক্ষা
  দুর্বল বা মোছা হয়নি।
- **digital-only বাধা:** পাঁচ মডিউলের কোথাও শারীরিক
  পণ্য/দোকান আটকানোর নিয়ম নেই বলে খুঁজে যাচাই
  করা হয়েছে; সীমা-দরজায় শারীরিক দোকান আসল
  HTTP-তেও `allowed` প্রমাণিত (নিচে)। ডেটিং ও
  জুয়া/বাজি বাদই থাকে।

## Wiring

- নতুন `apps/api/src/server/wiring-steps-0966-0990.js`
  (আগের চক্রের ধাঁচে): SEO ১৬, ছাঁচ যাচাই ১১,
  সীমা-দরজা ১৯, ক্রাউডফান্ডিং ১৮, সাইট অনুমতি ২২
  = ৮৬টি operation, প্রতিটি ঠিক একবার, সবই
  বিদ্যমান catalog gate `tenant.resource.read`-এ —
  নতুন RBAC code ছাড়া (gate প্রয়োজনীয়, যথেষ্ট
  নয় — প্রতিটি মডিউল নিজের ভূমিকা-ছক আবার যাচাই
  করে)। মডিউল নাম platform (ভুয়া নাম নেই),
  catalog ৪৯-ই থাকে। Router ৩৬৮৬ → ৩৭৭২। এই
  চক্রে DELETE ১টি (সাইট সদস্য সরানো)।
- সংঘর্ষ (route): জীবন্ত পৃষ্ঠের সঙ্গে হুবহু,
  parameter-pattern ও literal/parameter overlap —
  তিনটিই গণনা করে শূন্য, কোনো পরিবারে উপসর্গ
  লাগেনি, পুরোনো surface অক্ষত। ভিতরেও হুবহু,
  pattern ও literal/parameter overlap তিনটিই শূন্য।
- ভূমিকা tenant membership থেকে ও বয়সের শ্রেণি
  child-safety store থেকে প্রতি অনুরোধে
  (adult/minor/unknown ও child/teen/adult/unknown);
  অজানা বয়স প্রাপ্তবয়স্ক প্রমাণ নয়।
  মালিক/পরিচালক SEO ও ক্রাউডফান্ডিংয়ে
  tenant_admin, manager editor, বাকিরা member;
  ছাঁচ যাচাইয়ে মালিক/পরিচালক tenant_admin, viewer
  readonly_member, বাকিরা member; সীমা-দরজা ও
  সাইট অনুমতিতে মালিক/পরিচালক tenant_admin,
  বাকিরা member (সাইটের ভূমিকা শুধু সাইটের
  সদস্যপদ থেকে, tenant ভূমিকা থেকে নয়)। staff
  grant নিজে-নিবন্ধিত/নিজে-দাবি করা পরিচয় হিসাবে
  বাঁধা নয় = denied: কোনো tenant ব্যবহারকারী
  super_admin, staff, qa, verifier, ops_observer,
  moderator বা policy_reviewer নন — ছাঁচ যাচাই ও
  সীমা-দরজার admin পৃষ্ঠ (পর্যালোচনা সারি,
  সিদ্ধান্ত, audit, stats) tenant ব্যবহারকারীর
  কাছে বাতিল, বাকি audit/stats নিজের ভাড়াটেরই ও
  ভূমিকা-ছকে আটকানো। মুখের কথায়
  submitted/indexed/eligible/allowed/lawful/
  collected/moved/verified/delivered/কর্মী দাবি হয়
  না।
- Audit: পাঁচ মডিউলের কোনোটিতেই audit sink port
  নেই (প্রতিটির অভ্যন্তরীণ append-only audit), তাই
  `auditChain: false` সৎভাবে ঘোষিত।
- সৎ আটকানো port: SEO জমা port বাঁধা নয়
  (`not_submitted`, সূচিভুক্তির দাবি নয়); ছাঁচ
  scan port বাঁধা নয় (`unverified`, অনুমোদন 503);
  সীমা classifier port বাঁধা নয় (অজানা ধরন
  `unknown` fail-closed, শারীরিক দোকানসহ
  তালিকাভুক্ত ধরন port ছাড়াই allowed); ক্রাউডফান্ডিং
  আইনি/payment port বাঁধা নয় (pending,
  `legalAdvice: false`, `lawfulnessClaimed: false`,
  অর্থ নেওয়ার পথই নেই); সাইট মালিকানা/পাঠানো/
  অধিবেশন-প্রত্যাহার port বাঁধা নয়
  (`OWNERSHIP_UNKNOWN` fail-closed, delivery ও
  revocation unknown)।

## গোনা ফল

- Merge regression আসল HTTP-তে ২/২
  (`steps-0966-0990-merge.test.js`): ৮৬টি route
  ঠিক একবার ও gate মিল, বেনামি ৪০১, portsBound
  সৎ, DELETE ১টি; শৃঙ্খল — SEO-তে সদস্যের লেখা
  বাতিল, editor-এর মেটা, সাইটম্যাপ
  `not_submitted`, audit/stats সদস্যের কাছে বাতিল
  ও tenant_admin-এর কাছে নিজের ভাড়াটের; ছাঁচে
  readonly viewer-এর জমা বাতিল, সদস্যের জমা ও
  যাচাই `unverified`, অন্য সদস্যের কাছে প্রতিবেদন
  ৪০৪, admin সারি/সিদ্ধান্ত/audit/stats সবার কাছে
  বাতিল; সীমা-দরজায় **শারীরিক পণ্যের দোকান আসল
  HTTP-তে `allowed` ও `creationAllowed: true`
  (classifier port অসংযুক্ত থাকতেই)**, হোটেলও
  allowed, ডেটিং blocked, অজানা ধরন unknown ও
  fail-closed, ক্যাটালগে অনুমোদিত ২৩/নিষিদ্ধ ৪,
  অন্য সদস্যের কাছে যাচাই ৪০৪, audit/stats বাতিল;
  ক্রাউডফান্ডিংয়ে সদস্যের পর্যালোচনা বাতিল,
  আইনি/payment pending, দরজা বন্ধ ও
  `legalAdvice`/`lawfulnessClaimed`/
  `fundsCollected`/`fundsMoved` false, আগাম খোলার
  সিদ্ধান্ত `CONDITIONS_UNMET`, **donate পথ ৪০৪ —
  অর্থ নেওয়ার পথই নেই**, আগ্রহে অর্থ নয় ও অন্যের
  কাছে ৪০৪, audit/stats সদস্যের কাছে বাতিল; সাইট
  অনুমতিতে bootstrap `OWNERSHIP_UNKNOWN` ৫০৩,
  service-এ মালিকানা port বীজ-বসিয়ে (পরে সরিয়ে)
  মালিক বসা, আমন্ত্রণে delivery unknown,
  আমন্ত্রণকারীর নিজের গ্রহণ বাতিল, সম্পাদকের
  গ্রহণে প্রকাশের অনুমতি কিন্তু মোছার নয়,
  অসদস্যের কাছে ব্যক্তিগত সাইট ৪০৪, শেষ মালিক
  সরানো `LAST_OWNER`, সম্পাদক সরালে অনুমতি শেষ।
- pg-proof পুনঃগণনা: scope ২১৭ → ২২২ (২২১ মডিউল
  scope + platform; নতুন platform-seo,
  platform-template-verification,
  platform-scope-gate, platform-crowdfunding-gate,
  platform-site-permission), migration ২৯৯ → ৩০৪,
  প্রতিটির down আছে (disk থেকে গণনা; আসল
  PostgreSQL প্রয়োগ প্রমাণিত নয়, `DATABASE_URL`
  ছাড়া live proof pending বলেই থামে)। আগের ৩৩টি
  merge test-এর router গণনা ও pg-proof পরীক্ষার
  scope গণনা নতুন গোনা মানে হালনাগাদ — কোনো
  পরীক্ষা দুর্বল করা হয়নি।
- Syntax ২২২১/২২২১, OpenAPI ৩৭৭২ operation (৬৬৯
  আসল schema, ৩১০৩ envelope-only), ৩৩৪৩ path, ৪৯
  মডিউল, drift নেই; পুরো রিপো ৭৭০৪/৭৭০৪ পাস
  (৭৫৭৩ + মডিউল ১২৮ + অডিট-ছাঁকনি ১ + merge
  regression ২), ব্যর্থ ০, typecheck ত্রুটি ০।

## আটকানো (সৎ)

আসল PostgreSQL migration/RLS ও জীবন্ত pg-proof,
SEO-র আসল খোঁজ-ইঞ্জিন জমা/সূচিভুক্তি, ছাঁচের আসল
scanner ও মানব পর্যালোচক (staff grant), সীমা-দরজার
আসল classifier ও সাইট-তৈরির পথে প্রয়োগ
(`pending_host`), ক্রাউডফান্ডিংয়ের আসল আইনি/লাইসেন্স
যাচাই ও payment প্রস্তুতি (অর্থ নেওয়ার পথ এই
মডিউলে নেই), সাইট মালিকানা/আমন্ত্রণ-পাঠানো/
অধিবেশন-প্রত্যাহার port, super-admin/staff grant,
ওয়েব/মোবাইল পর্দা আসল যন্ত্রে, স্থায়ী সংগ্রহ।
কোনোটিই পাস বলে চালানো হয়নি। গ্রাহক ০, আয় ০,
পাইলট ০।
