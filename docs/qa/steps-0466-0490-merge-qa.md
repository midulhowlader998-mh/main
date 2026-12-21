# ধাপ ৪৬৬–৪৯০ — merge QA (Coordinator)

পাঁচ টিমের কাজে সংঘর্ষ পাওয়া যায়নি, প্রতি বিষয়ে একটাই
সংস্করণ। অন্য স্ট্রিম সক্রিয় আছে কি না প্রথমে যাচাই করা
হয়েছে (wiring/PROGRESS-এ সাম্প্রতিক বদল নেই, শেষ মডিউল
কাজের পর স্থিতিশীল — merge ফাইল ছিল না), তারপর প্রতিটি
মডিউলের নিজের পরীক্ষা Coordinator নিজে চালিয়ে গণনা
করেছেন। গ্রাহক ০, আয় ০, পাইলট ০।

## মডিউল (গণনা + spec-মিল)
- **অ্যাফিলিয়েট (৪৬৬–৪৭০):** `earning/affiliate`
  — ২০/২০ পাস, ১৭টি operation। কমিশন কেবল যাচাইকৃত
  বিক্রি ঘটনা থেকে, ক্লিকে অর্থ নয়, নিজের ক্রয়ে ও
  বিক্রেতার নিজের পণ্যে কমিশন নয়, প্রচারকের দৃশ্যে
  ক্রেতার পরিচয় নেই।
- **কুপন (৪৭১–৪৭৫):** `shop/coupon` — ২৩/২৩ পাস,
  ৯টি operation। ছাড়ের হিসাব সার্ভারে ক্যাটালগ মূল্য
  থেকে, quote ব্যবহার খরচ করে না, redemption কেবল
  পরিশোধিত অর্ডারে ও এক অর্ডারে একবারই।
- **বান্ডল (৪৭৬–৪৮০):** `shop/bundle` — ৩৪/৩৪ পাস,
  ২২টি operation। সাশ্রয় আসল অংশ-মূল্যের যোগফল থেকে
  সার্ভার হিসাব করে, ভাগের যোগফল হুবহু বান্ডল মূল্য,
  ইতিমধ্যে কেনা অংশে দ্বৈত মূল্য/প্রবেশ নয়।
- **কমিউনিটি গ্রুপ (৪৮১–৪৮৫):**
  `community/community-group` — ৩০/৩০ পাস, ১০টি
  operation। সদস্য-বেছে-নেওয়া গ্রুপ, ছোট-পোস্টের
  সামাজিক ফিড নয়, সদস্য সংখ্যা আসল গণনায়, ব্যক্তিগত
  গ্রুপ অ-সদস্যের কাছে অস্তিত্ব লুকায়।
- **ফোরাম (৪৮৬–৪৯০):** `community/forum` — ২৪/২৪
  পাস, ২৯টি operation। প্রশ্ন/জবাব/ভোট/গৃহীত উত্তর,
  নিজের জবাবে ভোট বা নিজের উত্তর গৃহীত নয়, ভুয়া
  কার্যকলাপের ক্ষেত্র বাতিল, সংখ্যা কেবল আসল সারি
  থেকে।

মোট মডিউল পরীক্ষা ২০+২৩+৩৪+৩০+২৪ = ১৩১/১৩১ পাস।

## Wiring
- নতুন `apps/api/src/server/wiring-steps-0466-0490.js`
  (আগের চক্রের ধাঁচে): অ্যাফিলিয়েট ১৭, কুপন ৯, বান্ডল
  ২২, কমিউনিটি গ্রুপ ১০, ফোরাম ২৯ = ৮৭টি operation,
  প্রতিটি ঠিক একবার, সবই বিদ্যমান catalog gate
  `tenant.resource.read`-এ — নতুন RBAC code ছাড়া (gate
  প্রয়োজনীয়, যথেষ্ট নয় — প্রতিটি মডিউল নিজের ভূমিকা-ছক
  আবার যাচাই করে)। মডিউল নাম earning/shop/community
  (ভুয়া নাম নেই), catalog ৪৯-ই থাকে। Router
  ১৮৫৩ → ১৯৪০। DELETE কেবল অ্যাফিলিয়েট লিংক বন্ধ,
  ফোরাম বিষয় মোছা ও জবাব মোছা (মডিউলে tombstone) —
  কোনো টাকা/কুপন/বান্ডল/গ্রুপ ইতিহাস hard delete নয়।
  স্থির segment `:id`-এর আগে বসে (affiliate
  list-screen, coupon audit/screen, bundle
  mine/library/ledger/audit, forum categories/screen,
  topics/search/suggest-similar, moderation/* কখনো id
  হিসেবে ধরা পড়ে না)।
- সংঘর্ষ (route): কমিউনিটি গ্রুপের spec
  `/api/v1/community/groups...` জীবন্ত community
  মডিউলের route-এর সঙ্গে একই। সিদ্ধান্ত: জীবন্ত route
  অক্ষত, সদস্য-বেছে-নেওয়া গ্রুপের পৃষ্ঠ
  `/api/v1/community/member-groups`-এ, spec অপরিবর্তিত।
- বান্ডলের প্রস্তাবিত নতুন অনুমতি code
  (`shop.audit.read`, `shop.bundle.dispute.resolve`,
  `shop.bundle.entitlement.moderate`) catalog code
  হিসেবে তৈরি করা হয়নি — নথিভুক্ত প্রয়োজন নেই বলে
  বিদ্যমান gate-এই মানচিত্র: audit
  `tenant.audit.read`, বিরোধ মীমাংসা ও entitlement
  মডারেশন `tenant.content.moderate`, প্রতি অনুরোধে
  আসল tenant grant থেকে যাচাই। Merge regression-এ
  মালিক audit পড়েন ও বিরোধ মীমাংসায় গণনা-করা খাতায়
  পৌঁছে কোনো লাইন পান না (৪০৪), সাধারণ সদস্য দুটোতেই
  বাতিল (৪০৩) — বিদ্যমান gate-ই কাজ করছে।
- ভূমিকা tenant membership থেকে প্রতি অনুরোধে;
  মালিক/পরিচালক/কর্মী নিজ tenant-এ বিক্রেতা (বিক্রেতা-
  বহনকারী কুপন, বিক্রেতা সারাংশ), বাকিরা প্রচারক/
  ক্রেতা। কোনো tenant ব্যবহারকারী অ্যাফিলিয়েট ops,
  প্ল্যাটফর্ম-বহনকারী কুপনের স্রষ্টা, ফোরাম মডারেটর
  বা কমিউনিটি মডারেটর নন — ops review queue, প্ল্যাটফর্ম
  কুপন, কুপন audit, ফোরাম মডারেশন/অভিযোগের সারি/
  নিরাপত্তা চিহ্ন tenant ব্যবহারকারীকে বাতিল করে। টাকা
  বা প্রাপ্তবয়স্ক দাবি মুখের কথায় হয় না।
- বাঁধা port: কুপনের audit chain (undotted action
  `coupon.` উপসর্গে namespace করা, fail-closed —
  বিক্রেতা কুপন তৈরি সফল মানেই শৃঙ্খলে লেখা হয়েছে,
  নইলে সৎ `AUDIT_UNAVAILABLE` হতো)। অ্যাফিলিয়েট/
  বান্ডল/কমিউনিটি গ্রুপ/ফোরামের audit অভ্যন্তরীণ
  append-only (মডিউলে auditSink port নেই), তাই
  `auditChain:false` সৎভাবে ঘোষিত।
- সৎ আটকানো port: অ্যাফিলিয়েটের catalog, sale
  verifier, refund verifier ও identity-risk বাঁধা নয়
  (লিংক তৈরি সৎ ৫০৩ `CATALOG_UNAVAILABLE`, আয়
  গণনা-করা খালি, কমিশন বানানো হয়নি); কুপনের catalog/
  order/ledger বাঁধা নয় (quote সৎ ৫০৩
  `CATALOG_UNAVAILABLE`, redemption সৎ ৫০৩
  `ORDER_UNAVAILABLE`, বিক্রেতা কুপনের সারি আসল হলেও
  কিছুই redeem হয় না); বান্ডলের catalog/consent/
  payment/entitlement/refund/notify বাঁধা নয় (তৈরি সৎ
  ৫০৩ `CATALOG_PORT_UNBOUND`, প্রকাশিত/নিজের/লাইব্রেরি/
  খাতা গণনা-করা খালি, প্রবেশাধিকার বা পরিশোধ কখনো
  নয়); কমিউনিটি গ্রুপ ও ফোরামের প্রাপ্তবয়স্ক যাচাই
  বাঁধা নয় (`adultVerified:false`, `ageBand:"unknown"`
  — গ্রুপ তৈরি/তালিকা সৎ ৪০৩ `ADULT_ONLY`, ফোরামে
  লেখা সৎ ৪০৩ `AGE_RESTRICTED`, body-র বয়স/প্রাপ্তবয়স্ক
  দাবি উপেক্ষিত, প্রকাশ্য ফোরাম পড়া গণনা-করা খালি);
  ফোরামের membership/reputation/search/author-activity
  বাঁধা নয় (বন্ধ গ্রুপের শ্রেণি বন্ধই থাকে,
  reputation/search `not_connected`)।

## গোনা ফল
- Merge regression আসল HTTP-তে ২/২
  (`steps-0466-0490-merge.test.js`): ৮৭টি route ঠিক
  একবার ও gate মিল, জীবন্ত community groups route
  অক্ষত, বেনামি ৪০১, portsBound সৎ; শৃঙ্খল —
  অ্যাফিলিয়েট তালিকা/আয় গণনা-করা খালি, ভুয়া কমিশন
  বাতিল ও লিংক তৈরি সৎ ৫০৩, ops queue মালিককেও বাতিল,
  বিক্রেতা সারাংশ গণনা-করা খালি; বিক্রেতা কুপন আসল
  সারি ও audit শৃঙ্খল, প্ল্যাটফর্ম-বহনকারী বাতিল, অন্য
  বিক্রেতার তালিকা খালি ও বন্ধ করা ৪০৪, quote/
  redemption সৎ ৫০৩, কুপন audit বাতিল; বান্ডল তালিকা/
  লাইব্রেরি/খাতা গণনা-করা খালি, সাশ্রয়ের দাবি বাতিল,
  তৈরি সৎ ৫০৩, অজানা slug/intent ৪০৪, audit ও বিরোধ
  মীমাংসা বিদ্যমান gate-এ; কমিউনিটি গ্রুপ সৎ
  `ADULT_ONLY`; ফোরাম শ্রেণি গণনা-করা খালি, লেখা সৎ
  `AGE_RESTRICTED`, মডারেশন বাতিল, অজানা বিষয় ৪০৪।
- pg-proof পুনঃগণনা: scope ১১৬ → ১২১ (১২০ মডিউল
  scope + platform; নতুন earning-affiliate, shop-coupon,
  shop-bundle, community-community-group,
  community-forum), migration ১৯৮ → ২০৩, প্রতিটির down
  আছে (আসল PostgreSQL প্রয়োগ প্রমাণিত নয়;
  `DATABASE_URL` ছাড়া live proof pending বলেই থামে)।
  আগের merge test-গুলোর router গণনা ও pg-proof
  পরীক্ষার scope গণনা নতুন গোনা মানে হালনাগাদ — কোনো
  পরীক্ষা দুর্বল করা হয়নি।
- Syntax ১৪৪৭/১৪৪৭, OpenAPI ১৯৪০ operation (৬৬৯ আসল
  schema, ১২৭১ envelope-only), ১৭০৪ path, ৪৯ মডিউল,
  drift নেই; পুরো রিপো ৪৭০৮/৪৭০৮ পাস, ব্যর্থ ০,
  typecheck ত্রুটি ০।

## আটকানো (সৎ)
আসল PostgreSQL migration/RLS ও জীবন্ত pg-proof,
অ্যাফিলিয়েটের catalog ও যাচাইকৃত বিক্রি/ফেরত উৎস ও
identity-risk, কুপনের catalog/অর্ডার/ledger, বান্ডলের
catalog/সম্মতি/পরিশোধ/entitlement/ফেরত/বিজ্ঞপ্তি,
কমিউনিটি গ্রুপ ও ফোরামের প্রাপ্তবয়স্ক যাচাইয়ের উৎস,
ফোরামের membership/reputation/search, ops/moderator
grant, ওয়েব/মোবাইল পর্দা আসল যন্ত্রে, স্থায়ী সংগ্রহ।
কোনোটিই পাস বলে চালানো হয়নি। গ্রাহক ০, আয় ০,
পাইলট ০।
