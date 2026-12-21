# ধাপ ৩৯১–৪১৫ — merge QA (Coordinator)

পাঁচ টিমের কাজে সংঘর্ষ পাওয়া যায়নি, প্রতি বিষয়ে একটাই
সংস্করণ। অন্য স্ট্রিম সক্রিয় আছে কি না প্রথমে যাচাই করা
হয়েছে (coordinator lock নেই, যৌথ ফাইলে সাম্প্রতিক বদল
নেই — স্থিতিশীল), তারপর প্রতিটি মডিউলের নিজের পরীক্ষা
Coordinator নিজে চালিয়ে গণনা করেছেন। গ্রাহক ০, আয় ০,
পাইলট ০।

## মডিউল (গণনা + spec-মিল)
- **চেকআউট (৩৯১–৩৯৫):** `shop/checkout` — ২৭/২৭ পাস,
  ১৪টি operation। মূল্য কেবল catalog পোর্ট থেকে, ক্রেতার
  পাঠানো অঙ্ক বাতিল, পরিশোধ যাচাই + entitlement grant
  ছাড়া `paid` নয়, coupon মুক্তি কেবল `paid`-তে গণনা।
- **অর্ডার (৩৯৬–৪০০):** `shop/order` — ৩২/৩২ পাস, ২০টি
  operation। তৈরি কেবল host checkout-এর, রসিদ যাচাই-করা
  পরিশোধের পরেই ও integrity hash-সহ, ফেরত অনুমোদন ≠
  টাকা ফেরত।
- **ফেরত প্রবাহ (৪০১–৪০৫):** `shop/refund-flow` — ১৬/১৬
  পাস, ১০টি operation। চার-চোখ, কার্যকরকারী অনুমোদকদের
  থেকে ভিন্ন, প্রদানকারী/খতিয়ান ছাড়া আটকে-থাকা সৎ
  অবস্থা, কখনো ভুয়া "সম্পন্ন" নয়।
- **ক্রিয়েটর প্রোফাইল (৪০৬–৪১০):** `creator/creator-profile`
  — ৪৬/৪৬ পাস, ১৬টি operation। প্রকাশ্য payload whitelist,
  ইমেইল/ফোন/পেআউট/ভুয়া সংখ্যা বাতিল, স্লাগ redirect +
  কোয়ারান্টাইন, যাচাই-চিহ্ন কেবল ops সিদ্ধান্ত + পোর্টে।
- **প্রকাশনা (৪১১–৪১৫):** `creator/publishing` — ৩২/৩২
  পাস, ২৮টি operation। অধিকার-ঘোষণা ছাড়া প্রকাশ নয়,
  পর্যালোচক মালিক নয়, জমা সংস্করণ অটল, নির্ধারিত মানে
  প্রকাশ্য নয়, takedown/আপিল ইতিহাসসহ।

মোট মডিউল পরীক্ষা ২৭+৩২+১৬+৪৬+৩২ = ১৫৩/১৫৩ পাস।

## Wiring
- নতুন `apps/api/src/server/wiring-steps-0391-0415.js`
  (আগের চক্রের ধাঁচে): চেকআউট ১৪, অর্ডার ২০, ফেরত ১০,
  ক্রিয়েটর প্রোফাইল ১৬, প্রকাশনা ২৮ = ৮৮টি operation,
  প্রতিটি ঠিক একবার, সবই বিদ্যমান catalog gate
  `tenant.resource.read`-এ — নতুন RBAC code ছাড়া (gate
  প্রয়োজনীয়, যথেষ্ট নয় — প্রতিটি মডিউল নিজের ভূমিকা-ছক
  আবার যাচাই করে)। মডিউল নাম shop/creator (ভুয়া নাম
  নেই), catalog ৪৯-ই থাকে। Router ১৫৬৯ → ১৬৫৭। Hard
  delete শুধু ক্রেতার নিজের ঝুড়ির সারি সরানোতে।
- ভূমিকা tenant membership থেকে প্রতি অনুরোধে; manager-এর
  আসল শিক্ষক-প্রমাণ থাকলে teacher। চেকআউট/অর্ডারে
  admin→institution_admin, staff/teacher→seller,
  student/guardian→buyer, বয়স-দাবি child-safety store
  থেকে (অজানা বয়স বানানো নয়, অভিভাবক-সম্মতি কেবল
  যাচাই-করা সংযোগে); প্রোফাইল/প্রকাশনায়
  admin→institution_admin, staff/teacher→creator। Ops
  read-all tenant route-এ বাঁধা হয়নি; প্রকাশনার
  publish-due/takedown ops-শুধু, কোনো tenant ব্যবহারকারী
  platform ops নন।
- অর্ডার তৈরি host-checkout-অভ্যন্তরীণ: মডিউল কেবল
  `checkout`/`system` ভূমিকা নেয়, কোনো ব্যবহারকারী-ভূমিকা
  সেখানে মানচিত্র করা হয়নি — `POST /api/v1/orders` সব
  ব্যবহারকারীকে বাতিল করে, ক্রেতা মুখের কথায় পরিশোধ
  বানাতে পারেন না।
- ফেরতের অনুমতি-নাম (`shop.refund.ops` /
  `shop.refund.execute` / `shop.refund.audit.read`)
  মডিউলের ভেতরের নাম, catalog code নয়; প্রতি অনুরোধে
  আসল tenant grant থেকে মানচিত্র করা (`tenant.content.moderate`
  → ops/execute, `tenant.audit.read` → audit পাঠ) এবং কেবল
  ওই actor-এর জন্যই বাঁধা থাকে — চার-চোখ ও
  কার্যকরকারী-ভিন্ন নিয়ম মডিউলের ভেতরেই অটল।
  প্রকাশনার `publication_reviewer` self-registered
  অ্যাকাউন্টে বাঁধা হয়নি; পর্যালোচনা মালিক-নয়
  institution_admin/owner-এর।
- বাঁধা port (সব সংখ্যা নথিভুক্ত সারি থেকে, বানানো নয়):
  চেকআউট catalog আসল product-catalog store-এ (প্রকাশিত
  পণ্যের নথিভুক্ত মূল্য/মুদ্রা/audience, বিক্রেতা নথিভুক্ত
  মালিক); চেকআউট/অর্ডার/প্রোফাইল/প্রকাশনার audit chain
  (প্রকাশনার undotted action chain-এ `publication.` উপসর্গে
  namespace করা); প্রোফাইলের works মালিকের প্রকাশিত
  প্রকাশনায় (live snapshot-এর শিরোনাম/kind/audience,
  template→other) ও সম্পন্ন-অর্ডার গণনা fulfilled
  অর্ডারে যেখানে মালিক বিক্রেতা।
- সৎ আটকানো port: চেকআউট payment/entitlements বাঁধা নয়
  (session `pending_payment`-এই থাকে, pay সৎ ৫০৩,
  প্রবেশাধিকার দেওয়া হয় না); অর্ডারের
  paymentVerifier/entitlement/refundProcessor/
  receiptExporter বাঁধা নয়; ফেরতের orderPort/provider/
  ledger/entitlement বাঁধা নয় — অর্ডার store-এ ফেরতের
  নীতি-সংস্করণ বা ফি-ভাগ নেই, তাই নীতি বানানো হয়নি,
  আবেদনে সৎ `ORDER_NOT_REFUNDABLE`; প্রোফাইলের
  reviews/verification বাঁধা নয় (reviewSummary null, চিহ্নের
  সিদ্ধান্ত সৎ ৫০৩, বানানো রেটিং/চিহ্ন নয়); প্রকাশনার
  entitlements/fileDelivery বাঁধা নয় (সরবরাহ সৎ ৫০৩,
  বানানো URL নয়, fileRef কখনো উত্তরে নয়)। স্লাগ
  redirect-এর `location` header কেবল same-origin
  `/api/v1/` পথে অনুমোদিত (app allowlist)।

## গোনা ফল
- Merge regression আসল HTTP-তে ২/২
  (`steps-0391-0415-merge.test.js`): ৮৮টি route ঠিক একবার ও
  gate মিল, বেনামি ৪০১, portsBound সৎ; শৃঙ্খল — আসল
  প্রকাশিত পণ্য ঝুড়িতে সার্ভার-মূল্যে, ক্রেতার অঙ্ক বাতিল,
  নিজের পণ্য কেনা বাতিল, session pending_payment ও pay
  সৎ ৫০৩, অন্যের session অদৃশ্য, ব্যবহারকারীর অর্ডার-তৈরি
  বাতিল (owner-ও), ফেরত আবেদন সৎ ORDER_NOT_REFUNDABLE,
  প্রকাশনা নিজে-পর্যালোচনা বাতিল ও মালিক-নয় admin
  অনুমোদনে প্রকাশিত, fileRef/ফি-ভাগ/বিক্রি ফাঁস নয়,
  সরবরাহ সৎ ৫০৩, publish-due ops-শুধু, প্রোফাইলে আসল
  প্রকাশিত কাজ ও গণনা-করা ০ সম্পন্ন অর্ডার, reviewSummary
  null, ভুয়া follower বাতিল, চিহ্নের সিদ্ধান্ত সৎ ৫০৩,
  স্লাগ বদলে ৩০৮ redirect same-origin location-সহ।
- pg-proof পুনঃগণনা: scope ১০১ → ১০৬ (১০৫ মডিউল scope +
  platform; নতুন shop-checkout, shop-order,
  shop-refund-flow, creator-creator-profile,
  creator-publishing), migration ১৮৩ → ১৮৮, প্রতিটির down
  আছে (আসল PostgreSQL প্রয়োগ প্রমাণিত নয়)।
- Syntax ১৩৩৩/১৩৩৩, OpenAPI ১৬৫৭ operation (৬৬৯ আসল
  schema, ৯৮৮ envelope-only), ১৪৫০ path, ৪৯ মডিউল, drift
  নেই; পুরো রিপো ৪২৭২/৪২৭২ পাস, ব্যর্থ ০, typecheck
  ত্রুটি ০।

## আটকানো (সৎ)
আসল PostgreSQL migration/RLS ও জীবন্ত pg-proof, আসল
payment সরবরাহকারী ও entitlement store (চেকআউট→অর্ডার
তৈরি তখনই বাঁধা যাবে), ফেরতের নীতি-বহনকারী অর্ডার উৎস ও
provider/ledger, রসিদ exporter, রিভিউ store ও যাচাই
সরবরাহকারী, প্রকাশনার entitlement/file-delivery, ওয়েব/
মোবাইল পর্দা আসল যন্ত্রে, স্থায়ী সংগ্রহ। কোনোটিই পাস
বলে চালানো হয়নি। গ্রাহক ০, আয় ০, পাইলট ০।
