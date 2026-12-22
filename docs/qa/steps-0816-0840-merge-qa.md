# ধাপ ৮১৬–৮৪০ — merge QA (Coordinator)

পাঁচ টিমের কাজে নিজেদের ফাইলে সংঘর্ষ পাওয়া যায়নি, প্রতি
বিষয়ে একটাই সংস্করণ। অন্য স্ট্রিম সক্রিয় আছে কি না প্রথমে
যাচাই করা হয়েছে (PROGRESS ও যৌথ ফাইলের হ্যাশ স্থিতিশীল,
৮১৬–৮৪০-এর wiring আগে থেকে ছিল না, PROGRESS-এ
৮১৫ পর্যন্তই ছিল, বাইরের লেখা নেই), তারপর প্রতিটি
মডিউলের নিজের পরীক্ষা Coordinator নিজে চালিয়ে গণনা
করেছেন। গ্রাহক ০, আয় ০, পাইলট ০।

## মডিউল (গণনা + spec-মিল)
- **বোঝা পরীক্ষা (৮১৬–৮২০):**
  `platform/load-test` — ২১/২১ পাস, ১৭টি
  operation। runner অসংযুক্ত থাকলে চালানো
  `not_executed/runner_unbound`, মাপ `null`,
  ধারণক্ষমতা `unknown`, কোনো ধারণক্ষমতার দাবি নয়।
- **নিরাপত্তা নিরীক্ষা (৮২১–৮২৫):**
  `platform/security-audit` — ২০/২০ পাস, ২৩টি
  operation। scanner অসংযুক্ত থাকলে স্বয়ংক্রিয়
  খাত `unknown/port_unbound`, `secureClaim:false`,
  বাইরের নিরীক্ষা/সনদ নেই।
- **গোপনীয়তা (৮২৬–৮৩০):** `platform/privacy`
  — ৩২/৩২ পাস, ২৯টি operation। শিশু/অজানা-বয়স
  ঐচ্ছিক সম্মতি `CHILD_CONSENT_BLOCKED`,
  অভিভাবকের সম্মতি প্রমাণিত নয়,
  `legalAdvice:false`।
- **তথ্য মোছা (৮৩১–৮৩৫):**
  `platform/data-deletion` — ২৭/২৭ পাস, ১৭টি
  operation। executor অসংযুক্ত থাকলে কার্যকর
  `pending`, `deletionClaim:not_deleted`, সনদ নয়,
  সময়ের প্রতিশ্রুতি `null`।
- **রপ্তানি (৮৩৬–৮৪০):** `platform/data-export`
  — ২৮/২৮ পাস, ১০টি operation। collector/storage/
  delivery অসংযুক্ত থাকলে কাজ `pending`, নামানো
  সৎ ৫০৩, ফাইল/লিংক নয়।

মোট মডিউল পরীক্ষা ২১+২০+৩২+২৭+২৮ = ১২৮/১২৮ পাস।

## Wiring
- নতুন `apps/api/src/server/wiring-steps-0816-0840.js`
  (আগের চক্রের ধাঁচে): বোঝা পরীক্ষা ১৭, নিরাপত্তা
  নিরীক্ষা ২৩, গোপনীয়তা ২৯, তথ্য মোছা ১৭,
  রপ্তানি ১০ = ৯৬টি operation, প্রতিটি ঠিক একবার,
  সবই বিদ্যমান catalog gate
  `tenant.resource.read`-এ — নতুন RBAC code ছাড়া
  (gate প্রয়োজনীয়, যথেষ্ট নয় — প্রতিটি মডিউল
  নিজের ভূমিকা-ছক আবার যাচাই করে)। মডিউল নাম
  platform (ভুয়া নাম নেই), catalog ৪৯-ই থাকে।
  Router ৩০৫৭ → ৩১৫৩। এই চক্রে DELETE ঠিক ১টি
  (রপ্তানির কাজ মোছা)। স্থির segment
  `:planKey`/`:runKey`/`:key`/`:version`/`:id`/
  `:requestId`/`:exportId`-এর আগে বসে (পরিকল্পনা/
  পর্দা, চালানো/পর্দা, উদ্দেশ্য/বিজ্ঞপ্তি/me/পর্দা,
  অনুরোধ/পর্দা/ops, কাজ/পর্দা ও audit/stats কখনো
  id হিসেবে ধরা পড়ে না)।
- সংঘর্ষ (route): জীবন্ত পৃষ্ঠের সঙ্গে হুবহু,
  parameter-pattern ও literal/parameter overlap —
  তিনটিই গণনা করে শূন্য, কোনো পরিবারে উপসর্গ
  লাগেনি, পুরোনো surface অক্ষত। ভিতরে হুবহু ও
  pattern শূন্য; literal/parameter overlap ঠিক
  ১টি (গোপনীয়তার `requests/queue` বনাম
  `requests/:id`), literal-first ক্রমে মেটানো —
  `queue` কখনো id হিসেবে ধরা পড়ে না, merge
  পরীক্ষায় কর্মীর কাজ হিসেবে বাতিল হয়ে প্রমাণিত।
- ভূমিকা tenant membership থেকে ও বয়সের শ্রেণি
  child-safety store থেকে প্রতি অনুরোধে
  (adult/minor/unknown ও child/teen/adult/unknown);
  অজানা বয়স প্রাপ্তবয়স্ক প্রমাণ নয় — গোপনীয়তায়
  অজানা-বয়স সদস্য ও মালিক দুজনেই ঐচ্ছিক সম্মতিতে
  `CHILD_CONSENT_BLOCKED` বাতিল, সংগ্রহ
  `denied/not_granted`, দেহে `legalAdvice` দাবি
  `FORBIDDEN_FIELD`। মালিক/পরিচালক পাঁচটিতেই
  tenant_admin, বাকিরা member। staff grant
  নিজে-নিবন্ধিত/নিজে-দাবি করা পরিচয় হিসাবে বাঁধা
  নয় = denied: কোনো tenant ব্যবহারকারী
  super_admin, qa, verifier, auditor, privacy_ops,
  module_owner বা ops_observer নন — ধারণক্ষমতা
  অনুমোদন/শর্তসাপেক্ষ/আটকানো/প্রত্যাহার, নিরীক্ষা
  scan/check/বন্ধ/আটকানো, উদ্দেশ্য/বিজ্ঞপ্তি লেখা ও
  অনুরোধের সারি/বণ্টন/যাচাই/পূরণ, মোছার
  অনুমোদন/কার্যকর/আটকানো/ops এবং রপ্তানির
  audit/stats সবই বাতিল, নিজে অনুমোদন/যাচাই/
  প্রকাশ হয় না। মুখের কথায় ধারণক্ষমতা/নিরাপদ/
  আইনি/মোছা/রপ্তানি/কর্মী দাবি হয় না।
- Audit: পাঁচ মডিউলের কোনোটিতেই audit sink port নেই
  (প্রতিটির অভ্যন্তরীণ append-only audit), তাই
  `auditChain:false` সৎভাবে ঘোষিত।
- সৎ আটকানো port: বোঝা পরীক্ষার `runnerPort` বাঁধা
  নয় (`not_executed/runner_unbound`, মাপ `null`,
  ধারণক্ষমতা `unknown`); নিরাপত্তা নিরীক্ষার
  `scannerPort` বাঁধা নয় (স্বয়ংক্রিয় খাত
  `unknown/port_unbound`, `secureClaim:false`,
  গেট বন্ধ); গোপনীয়তার identity/fulfilment/
  notification port বাঁধা নয় (পরিচয়
  `unknown`, কিছু পূরণ/পাঠানো নয়,
  `legalAdvice:false`); তথ্য মোছার
  `deletionExecutorPort` বাঁধা নয় (কার্যকর
  `pending`, `not_deleted`, সনদ নয়); রপ্তানির
  collector/storage/delivery port বাঁধা নয় (কাজ
  `pending`, নামানো ৫০৩, ফাইল/লিংক নয়)।

## গোনা ফল
- Merge regression আসল HTTP-তে ২/২
  (`steps-0816-0840-merge.test.js`): ৯৬টি route ঠিক
  একবার ও gate মিল, বেনামি ৪০১, portsBound সৎ,
  DELETE ঠিক ১টি; শৃঙ্খল — বোঝা পরীক্ষায় সদস্যের
  পরিকল্পনা বাতিল, মালিকের পরিকল্পনা ও
  `not_executed` চালানো, ধারণক্ষমতা `unknown`,
  অনুমোদন/শর্তসাপেক্ষ/আটকানো/প্রত্যাহার ও
  audit/stats বাতিল, ভূমিকার দাবি
  `FORBIDDEN_FIELD`; নিরাপত্তা নিরীক্ষায় সদস্যের
  চালানো বাতিল, মালিকের `not_audited` ও
  `secureClaim:false`, প্রতিবেদন/গেট বন্ধ,
  scan/check/বন্ধ/আটকানো/প্রত্যাহার ও audit/stats
  বাতিল; গোপনীয়তায় host-seam উদ্দেশ্য/বিজ্ঞপ্তিতে
  অজানা-বয়স সদস্য ও মালিক দুজনেই সম্মতিতে
  `CHILD_CONSENT_BLOCKED`, সংগ্রহ
  `denied/not_granted`, নিজের সম্মতি শূন্য-অবস্থা,
  উদ্দেশ্য লেখা ও সারি বাতিল, নিজের অনুরোধ
  `identity_unverified/unknown`, মালিকের কাছে
  ৪০৪, বণ্টন/যাচাই/পূরণ/প্রত্যাখ্যান ও audit/stats
  বাতিল, আইনি দাবি `FORBIDDEN_FIELD`; তথ্য মোছায়
  নিজের অনুরোধ ও নিশ্চিতকরণ `not_deleted`,
  অনুমোদন/কার্যকর/আটকানো ও ops/audit/stats বাতিল,
  মালিকের কাছে ৪০৪, সনদ ৪০৯, host-seam অনুমোদনের
  পরও `pending_execution/not_deleted` ও কার্যকর
  বাতিল; রপ্তানিতে নিজের কাজ `pending`, process
  `pending`, নামানো ৫০৩, মালিকের কাছে ৪০৪,
  audit/stats বাতিল, DELETE-এ `revoked`। গোপনীয়তার
  উদ্দেশ্য/বিজ্ঞপ্তি ও মোছার অনুমোদন শুধু host
  service seam দিয়ে বসানো, যাতে সম্মতি ও মোছার
  গেট আসল HTTP-তে পৌঁছানো যায় — কোনো tenant
  ব্যবহারকারীর staff grant তাতে বাঁধা হয়নি।
- pg-proof পুনঃগণনা: scope ১৮৬ → ১৯১ (১৯০ মডিউল
  scope + platform; নতুন platform-load-test,
  platform-security-audit, platform-privacy,
  platform-data-deletion, platform-data-export),
  migration ২৬৮ → ২৭৩, প্রতিটির down আছে (আসল
  PostgreSQL প্রয়োগ প্রমাণিত নয়; `DATABASE_URL`
  ছাড়া live proof pending বলেই থামে)। আগের ২৭টি
  merge test-এর router গণনা ও pg-proof পরীক্ষার
  scope গণনা নতুন গোনা মানে হালনাগাদ — কোনো
  পরীক্ষা দুর্বল করা হয়নি।
- Syntax ১৯৯২/১৯৯২, OpenAPI ৩১৫৩ operation (৬৬৯
  আসল schema, ২৪৮৪ envelope-only), ২৮২০ path, ৪৯
  মডিউল, drift নেই; পুরো রিপো ৬৮২৮/৬৮২৮ পাস,
  ব্যর্থ ০, typecheck ত্রুটি ০।

## আটকানো (সৎ)
আসল PostgreSQL migration/RLS ও জীবন্ত pg-proof, আসল
বোঝা-পরীক্ষা চালক ও মাপা ধারণক্ষমতা, আসল scanner ও
বাইরের নিরাপত্তা নিরীক্ষা/সনদ, গোপনীয়তার আসল
পরিচয়/পূরণ/বিজ্ঞপ্তি port ও আইনজীবীর পর্যালোচনা,
অভিভাবক-সম্মতির আসল প্রমাণ, তথ্য মোছার আসল
executor ও মোছার প্রমাণ/সনদ, রপ্তানির আসল
collector/storage/delivery ও ফাইল পৌঁছানো,
super-admin/qa/verifier/auditor/privacy-ops/
module-owner/ops-observer grant, ওয়েব/মোবাইল পর্দা
আসল যন্ত্রে, স্থায়ী সংগ্রহ। কোনোটিই পাস বলে
চালানো হয়নি। গ্রাহক ০, আয় ০, পাইলট ০।
