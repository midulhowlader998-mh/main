# ধাপ ৭৬৬–৭৯০ — merge QA (Coordinator)

পাঁচ টিমের কাজে নিজেদের ফাইলে সংঘর্ষ পাওয়া যায়নি, প্রতি
বিষয়ে একটাই সংস্করণ। অন্য স্ট্রিম সক্রিয় আছে কি না প্রথমে
যাচাই করা হয়েছে (PROGRESS ও যৌথ ফাইলের হ্যাশ দুইবার
স্থিতিশীল, ৭৬৬–৭৯০-এর wiring আগে থেকে ছিল না, PROGRESS-এ
৭৬৫ পর্যন্তই ছিল, বাইরের লেখা নেই), তারপর প্রতিটি
মডিউলের নিজের পরীক্ষা Coordinator নিজে চালিয়ে গণনা
করেছেন। গ্রাহক ০, আয় ০, পাইলট ০।

## মডিউল (গণনা + spec-মিল)
- **খরচ নিয়ন্ত্রণ (৭৬৬–৭৭০):**
  `platform/cost-control` — ৩৫/৩৫ পাস, ১৩টি
  operation। usage/notification/enforcement port
  অসংযুক্ত থাকলে খরচ সৎ `unknown` ও অঙ্ক null,
  জানানো `not_sent`, সীমা-কাজ `not_applied` — ভুয়া
  সাফল্য নয়; বাজেট প্রস্তাব/অনুমোদনে four-eyes।
- **ভাষা RTL (৭৭১–৭৭৫):** `platform/language-rtl`
  — ৩১/৩১ পাস, ১৭টি operation। শুধু bn/en live,
  ar/ur/fa/he planned RTL ও পর্যালোচিত coverage ০,
  যন্ত্র-অনুবাদ `machine_unreviewed` — reviewed বলে
  চালানো হয় না।
- **মুদ্রা (৭৭৬–৭৮০):** `platform/currency`
  — ৩৬/৩৬ পাস, ১২টি operation। exchange-rate port
  অসংযুক্ত থাকলে হার ও রূপান্তর `known:false`,
  rate ও convertedMinor null, `quoteOnly` — বানানো
  হার নয়।
- **দেশভিত্তিক পেমেন্ট (৭৮১–৭৮৫):**
  `platform/country-payments` — ৩৪/৩৪ পাস, ১০টি
  operation (পথসংখ্যা Coordinator নিজে গুনেছেন)।
  provider/licence/KYC/age port অসংযুক্ত থাকলে কোনো
  মাধ্যম চালু হয় না, availability প্রমাণ হয় না,
  কিছুই paid হয় না।
- **আইনি পৃষ্ঠা (৭৮৬–৭৯০):** `platform/legal-pages`
  — ৩৪/৩৪ পাস, ১৭টি operation। কোনো পৃষ্ঠা
  প্রকাশিত নয়, সবখানে `legalAdvice:false` ও
  `lawyerReviewProven:false`।

মোট মডিউল পরীক্ষা ৩৫+৩১+৩৬+৩৪+৩৪ = ১৭০/১৭০ পাস।

## Wiring
- নতুন `apps/api/src/server/wiring-steps-0766-0790.js`
  (আগের চক্রের ধাঁচে): খরচ নিয়ন্ত্রণ ১৩, ভাষা RTL
  ১৭, মুদ্রা ১২, দেশভিত্তিক পেমেন্ট ১০, আইনি পৃষ্ঠা
  ১৭ = ৬৯টি operation, প্রতিটি ঠিক একবার, সবই
  বিদ্যমান catalog gate `tenant.resource.read`-এ —
  নতুন RBAC code ছাড়া (gate প্রয়োজনীয়, যথেষ্ট নয়
  — প্রতিটি মডিউল নিজের ভূমিকা-ছক আবার যাচাই করে)।
  মডিউল নাম platform (ভুয়া নাম নেই), catalog ৪৯-ই
  থাকে। Router ২৮৯৫ → ২৯৬৪। এই চক্রে DELETE নেই।
  স্থির segment `:alertRef`/`:proposalRef`/
  `:budgetRef`/`:code`/`:country`/`:methodKey`/
  `:attemptRef`/`:slug`/`:version`-এর আগে বসে
  (খরচের budgets/alerts/summary/evaluate-all, ভাষার
  locales/resolve/translations/tenant-preference/me/
  screen, মুদ্রার summary/registry/settings/format/
  parse/calculate/rate/convert, দেশভিত্তিক পেমেন্টের
  methods/availability/initiate/attempts/summary,
  আইনি পৃষ্ঠার versions/pages/me/screen কখনো id
  হিসেবে ধরা পড়ে না)।
- সংঘর্ষ (route): জীবন্ত পৃষ্ঠের সঙ্গে হুবহু,
  parameter-pattern ও literal/parameter overlap —
  তিনটিই গণনা করে শূন্য, ভিতরের সংঘর্ষও শূন্য —
  কোনো পরিবারে উপসর্গ লাগেনি, পুরোনো surface অক্ষত।
- ভূমিকা tenant membership থেকে ও বয়সের শ্রেণি
  child-safety store থেকে প্রতি অনুরোধে
  (adult/minor/unknown ও child/teen/adult/unknown);
  অজানা বয়স প্রাপ্তবয়স্ক প্রমাণ নয়, মুখের কথায়
  টাকা/প্রাপ্তবয়স্ক/লাইসেন্স/KYC/ops দাবি হয় না।
  সুবিধাপ্রাপ্ত সদস্য (মালিক/পরিচালক/কর্মী/শিক্ষক)
  খরচে ops_operator; মালিক/পরিচালক ভাষা, মুদ্রা ও
  আইনি পৃষ্ঠায় tenant_admin এবং দেশভিত্তিক পেমেন্টে
  institution_admin; বাকিরা member (দেশভিত্তিক
  পেমেন্টে buyer, নিজের চেষ্টা মাত্র), সাধারণ
  সদস্যের খরচ-পৃষ্ঠে ভূমিকা নেই, বাতিল। কর্মী grant
  না থাকলে বাতিল: কোনো tenant ব্যবহারকারী
  ops_manager, super_admin, translator, reviewer,
  finance_manager বা payments_manager নন — বাজেট
  প্রস্তাব/অনুমোদন/প্রত্যাখ্যান, অনুবাদ
  জমা/পর্যালোচনা/প্রত্যাহার, locale অবস্থা, উদ্ধৃতির
  তালিকা, দেশভিত্তিক মাধ্যমের config, আইনি
  সংস্করণের তৈরি/বদল/জমা/পর্যালোচনা/পুনঃখোলা/
  প্রকাশ/প্রত্যাহার এবং audit/stats সবই বাতিল, নিজে
  অনুমোদন/পর্যালোচনা/প্রকাশ হয় না।
- Audit: পাঁচ মডিউলের কোনোটিতেই audit sink port নেই
  (প্রতিটির অভ্যন্তরীণ append-only audit), তাই
  `auditChain:false` সৎভাবে ঘোষিত।
- সৎ আটকানো port: খরচের usage, notification ও
  enforcement port বাঁধা নয় (খরচ `unknown`, অঙ্ক
  null, কিছুই পাঠানো বা প্রয়োগ হয় না, ops-manager
  grant ছাড়া বাজেট প্রস্তাবই হয় না); ভাষার
  translator/reviewer/super-admin grant বাঁধা নয়
  (শুধু bn/en live, ar/ur/fa/he planned RTL,
  যন্ত্র-লেখা `machine_unreviewed`); মুদ্রার
  exchange-rate port বাঁধা নয় (হার ও রূপান্তর
  `known:false`, rate ও convertedMinor null,
  `quoteOnly`); দেশভিত্তিক পেমেন্টের provider,
  licence, KYC ও age port বাঁধা নয় (কোনো মাধ্যম
  config/চালু হয় না, availability প্রমাণ হয় না,
  বয়স সৎ অজানা, কিছুই paid নয়); আইনি পৃষ্ঠার
  reviewer/super-admin grant বাঁধা নয় (কোনো পৃষ্ঠা
  প্রকাশিত নয়, সম্মতি বাঁধার কিছু নেই,
  `legalAdvice:false`, `lawyerReviewProven:false`)।

## গোনা ফল
- Merge regression আসল HTTP-তে ২/২
  (`steps-0766-0790-merge.test.js`): ৬৯টি route ঠিক
  একবার ও gate মিল, বেনামি ৪০১, portsBound সৎ,
  DELETE নেই; শৃঙ্খল — খরচে সারাংশ খালি ও তিন port
  অসংযুক্ত, প্রস্তাব ও audit/stats বাতিল,
  evaluate-all বানানো খরচ আনে না, দেহে ভূমিকার
  দাবি `FORBIDDEN_FIELD`, সদস্য বাতিল; ভাষায় শুধু
  bn/en live ও ar/ur/fa/he planned RTL, planned
  resolve `LOCALE_NOT_LIVE`, bn resolve reviewed,
  অনুবাদ জমা/পর্যালোচনা, locale অবস্থা ও audit/stats
  বাতিল, সদস্য নিজের ভাষা পড়েন কিন্তু tenant পছন্দ
  বদলাতে পারেন না; মুদ্রায় tenant admin USD চালু
  করার পরও হার ও রূপান্তর `known:false`, rate ও
  convertedMinor null, `quoteOnly`, দেহে হারের দাবি
  `FORBIDDEN_FIELD`, উদ্ধৃতি/audit/stats ও সদস্যের
  settings বদল বাতিল; দেশভিত্তিক পেমেন্টে মাধ্যম
  শূন্য ও provider/licence অসংযুক্ত, config বাতিল,
  availability/initiate-এ config নেই (৪০৪), সারাংশে
  paid ০, audit/stats বাতিল, সদস্য buyer একই খালি
  তালিকা পড়েন; আইনি পৃষ্ঠায় চার পৃষ্ঠাই
  `not_published`, `legalAdvice:false`,
  `lawyerReviewProven:false`, পড়া ও সম্মতি
  `NO_PUBLISHED_PAGE`, সংস্করণ তৈরি ও audit/stats
  বাতিল, নিজের সম্মতি-রেকর্ড খালি, সদস্য একই
  অপ্রকাশিত তালিকা পড়েন। কোনো host seam লাগেনি —
  প্রতিটি দাবি আসল HTTP-তে যাচাই।
- pg-proof পুনঃগণনা: scope ১৭৬ → ১৮১ (১৮০ মডিউল
  scope + platform; নতুন platform-cost-control,
  platform-language-rtl, platform-currency,
  platform-country-payments, platform-legal-pages),
  migration ২৫৮ → ২৬৩, প্রতিটির down আছে (আসল
  PostgreSQL প্রয়োগ প্রমাণিত নয়; `DATABASE_URL`
  ছাড়া live proof pending বলেই থামে)। আগের ২৫টি
  merge test-এর router গণনা ও pg-proof পরীক্ষার
  scope গণনা নতুন গোনা মানে হালনাগাদ — কোনো পরীক্ষা
  দুর্বল করা হয়নি।
- Syntax ১৯১৫/১৯১৫, OpenAPI ২৯৬৪ operation (৬৬৯
  আসল schema, ২২৯৫ envelope-only), ২৬৪৮ path, ৪৯
  মডিউল, drift নেই; পুরো রিপো ৬৫৭০/৬৫৭০ পাস,
  ব্যর্থ ০, typecheck ত্রুটি ০।

## আটকানো (সৎ)
আসল PostgreSQL migration/RLS ও জীবন্ত pg-proof, আসল
usage বিল-উৎস ও notification পৌঁছানো ও enforcement-এ
ব্যয়বহুল কাজ আসলে থামা, ar/ur/fa/he-র আসল অনুবাদ ও
মানুষের পর্যালোচনা এবং আসল পর্দায় RTL বিন্যাস, আসল
exchange-rate port-এর হার ও উৎস, আসল licence/KYC/
age/provider port ও মার্চেন্ট হিসাব এবং শেষ-থেকে-শেষ
পরীক্ষামূলক লেনদেন, আসল আইনি লেখা ও আইনজীবীর
পর্যালোচনা, ops-manager/translator/reviewer/
finance-manager/payments-manager/super-admin grant,
ওয়েব/মোবাইল পর্দা আসল যন্ত্রে, স্থায়ী সংগ্রহ।
কোনোটিই পাস বলে চালানো হয়নি।
গ্রাহক ০, আয় ০, পাইলট ০।
