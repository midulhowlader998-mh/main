# ধাপ ২৯১–৩১৫ — merge QA (Coordinator)

দুই স্ট্রিমের সংঘর্ষ মেলানো হয়েছে, duplicate রাখা হয়নি।
অন্য স্ট্রিম সক্রিয় থাকায় প্রথমে অপেক্ষা করে স্থিতিশীলতা
নিশ্চিত করা হয়েছে (সংশ্লিষ্ট ডিরেক্টরিতে সাম্প্রতিক
বদল নেই), তারপর প্রতিটি প্রার্থীর নিজের পরীক্ষা Coordinator
নিজে চালিয়ে গণনা করেছেন। গ্রাহক ০, আয় ০, পাইলট ০।

## বিজয়ী বাছাই (গণনা + spec-মিল)
- **পাঠ (২৯১–২৯৫):** `learning/lesson` — ১৬/১৬ পাস।
  নকশা/QA/Security এই মডিউলেরই ছিল।
- **বই (২৯৬–৩০০):** `books/book-catalog` — ৩০/৩০ পাস,
  নকশা/QA/Security এই মডিউলেরই, ফাইল-সরবরাহ routeসহ
  ২৩টি operation। অন্য বাস্তবায়ন `books/library` ১৭/১৭ —
  রিপোর বাইরে `retired-duplicates-291-315/books-library`তে
  সংরক্ষিত, মুছে ফেলা হয়নি।
- **অগ্রগতি (৩০১–৩০৫):** `learning/progress` — ২৩/২৩ পাস।
  নকশা নথি অন্য সংস্করণের ছিল (ধারাবাহিকতা/সাপ্তাহিক লক্ষ্য/
  আলাদা route) — বিজয়ী মডিউল অনুযায়ী সংশোধিত; QA ও
  Security নথি ছিল না, নতুন লেখা হয়েছে।
- **মূল্যায়ন (৩০৬–৩১০):** `learning/assessment` — ১৮/১৮
  পাস। নকশা/QA/Security এই মডিউলেরই ছিল।
- **ভাষা শেখা (৩১১–৩১৫):** `language/language-learning` —
  ২৪/২৪ পাস, নকশা এই মডিউলেরই, `drop` ও `vocab-attempts`
  সহ ২০টি operation। অন্য বাস্তবায়ন `language/academy`
  ২৩/২৩ — রিপোর বাইরে
  `retired-duplicates-291-315/language-academy`তে সংরক্ষিত।
  QA/Security নথি অন্য সংস্করণের ছিল — বিজয়ী অনুযায়ী
  আবার লেখা হয়েছে।

মোট মডিউল পরীক্ষা ১৬+৩০+২৩+১৮+২৪ = ১১১/১১১ পাস।

## Wiring
- নতুন `apps/api/src/server/wiring-steps-0291-0315.js`
  (আগের চক্রের ধাঁচে): পাঠ ১৯, বই ২৩, অগ্রগতি ৬, মূল্যায়ন
  ১৯, ভাষা ২০ = ৮৭টি operation, প্রতিটি ঠিক একবার, বিদ্যমান
  catalog gate-এ, নতুন RBAC code ছাড়া। মডিউল নাম
  learning/books/language (ভুয়া নাম নেই), catalog ৪৯-ই
  থাকে। Router ১৩৭৭ → ১৪৬৪। Hard delete শুধু পাঠের ব্লক,
  বইয়ের অধ্যায় ও মূল্যায়নের প্রশ্ন অপসারণে।
- ভূমিকা tenant membership থেকে প্রতি অনুরোধে; manager-এর
  আসল শিক্ষক-প্রমাণ থাকলে teacher। বইয়ে teacher→author,
  staff→publisher, student/guardian→reader; বাকিগুলোতে
  admin→institution_admin ও শিক্ষার্থী-ভূমিকা মডিউলের
  সারণি অনুযায়ী। অভিভাবকের সন্তান-সংযোগ এই চক্রে শুধু
  child-safety যাচাই-করা সংযোগ — শ্রেণি থেকে অনুমান করা
  child id অভিভাবক-প্রমাণ নয়। বয়স-দাবি child-safety
  store থেকে (প্রোফাইল না থাকলে অজানা, বানানো নয়)।
  পাঠ/বই পর্যালোচক self-registered অ্যাকাউন্টে বাঁধা হয়নি।
- বাঁধা port: পাঁচটিরই audit chain; পাঠের ভর্তি-প্রবেশ,
  অগ্রগতির কাঠামো/ভর্তি ও মূল্যায়নের কোর্স-প্রবেশ আসল
  course-catalog store-এ (শুধু সক্রিয় ভর্তি —
  `pending_payment` ভর্তি কিছু খোলে না); অগ্রগতির
  অভিভাবক-সংযোগ যাচাই-করা সংযোগে ও শিক্ষক-পরিধি আসল
  শ্রেণি-শিক্ষক সদস্যতায়; ভাষার childSafety যাচাই
  child-safety store-এ (প্রোফাইল + যাচাই-করা সংযোগ)।
- সৎ আটকানো port: বইয়ের entitlement (paid প্রবেশ
  `pending_payment`, ভুয়া paid নয়) ও ফাইল-সরবরাহ
  (`FILE_DELIVERY_BLOCKED` 503, বানানো URL নয়); পাঠের
  অনুশীলনী-যাচাই ও মাধ্যম (`EXERCISE_NOT_CONFIGURED`/
  `MEDIA_NOT_CONFIGURED` 503); অগ্রগতির completionVerifier
  (নিজে-জানানো সম্পন্ন শুধু `percent` বাড়ায়,
  `verifiedPercent` নয়); ভাষার বিষয়বস্তু, প্রমাণ-যাচাই,
  speech বিচারক ও SRS (`CONTENT_UNAVAILABLE`/
  `EVIDENCE_UNAVAILABLE`/`unavailable`/`unbound`, ভুয়া পাস
  নয়)। প্রতিটি JSON উত্তরে `portsBound` থাকে।

## গোনা ফল
- Merge regression আসল HTTP-তে ২/২
  (`apps/api/src/server/tests/steps-0291-0315-merge.test.js`):
  ৮৭টি route ঠিক একবার ও সঠিক gate, বেনামি সব ৪০১, catalog
  ৪৯, router ১৪৬৪, hard delete ঠিক ৩টি; তারপর পূর্ণ প্রবাহ —
  শ্রেণি ও যাচাই-করা অভিভাবক-সংযোগ (যাচাইয়ের আগে
  অগ্রগতি ৪০৩), বিনামূল্যের কোর্সে ভর্তি, পাঠের ব্লক/প্রকাশ/
  প্রমাণ ও আটকানো exercise/media 503, অগ্রগতির ঘটনা
  (`percent` ১০০, `verifiedPercent` ০), অভিভাবক/শিক্ষক/
  প্রশাসক-সমষ্টি দৃশ্য, মূল্যায়নে উত্তর-চাবি ছাড়া চেষ্টা ও
  সার্ভার-নম্বর, বইয়ে নিজে-পর্যালোচনা ৪০৩ ও paid
  `pending_payment` + ফাইল 503, ভাষায় প্রকাশ
  `CONTENT_UNAVAILABLE` 503 ও খসড়াই থাকে, শব্দ-খোঁজ 503।
- OpenAPI পুনরুৎপাদিত: ১৩৭৭ → ১৪৬৪ operation (৬৬৯ আসল
  schema, ৭৯৫ envelope-only), ১১৮৮ → ১২৬৭ path, ৪৯ মডিউল,
  drift নেই (`npm run openapi:check` পাস)।
- pg-proof পুনঃগণনা: scope ৮১ → ৮৬ (৮৫ মডিউল scope +
  platform; নতুন books-book-catalog,
  language-language-learning, learning-assessment,
  learning-lesson, learning-progress), migration ১৬৩ → ১৬৮,
  প্রতিটির down আছে (missingDown ০)। সংখ্যা-তালিকার drift
  সংশোধিত: আগের merge পরীক্ষাগুলোর router গণনা, pg-proof
  পরীক্ষার scope গণনা ও পুরোনো scope মন্তব্য। আসল
  PostgreSQL প্রয়োগ প্রমাণিত নয়।
- পুরো রিপো এক চালানোয় ৩৭০২/৩৭০২ পাস, ব্যর্থ ০; syntax
  ১১৮২/১১৮২; typecheck ত্রুটি ০।

## আটকানো (সৎ)
আসল PostgreSQL migration/RLS ও জীবন্ত pg-proof, বইয়ের
entitlement/পেমেন্ট ও ফাইল-সরবরাহ, পাঠের অনুশীলনী-যাচাই ও
মাধ্যম-সংরক্ষণ, অগ্রগতির প্রমাণ-যাচাই port, ভাষার
বিষয়বস্তু/প্রমাণ/speech/SRS সরবরাহকারী, পাঠ/বই পর্যালোচক
staff grant, ধারাবাহিকতা ও সাপ্তাহিক লক্ষ্য, ওয়েব/মোবাইল
পর্দা, স্থায়ী সংগ্রহ। কোনোটিই পাস বলে চালানো হয়নি।
গ্রাহক ০, আয় ০, পাইলট ০।
