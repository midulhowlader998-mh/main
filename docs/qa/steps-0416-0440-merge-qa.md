# ধাপ ৪১৬–৪৪০ — merge QA (Coordinator)

পাঁচ টিমের কাজে সংঘর্ষ পাওয়া যায়নি, প্রতি বিষয়ে একটাই
সংস্করণ। অন্য স্ট্রিম সক্রিয় আছে কি না প্রথমে যাচাই করা
হয়েছে (wiring/PROGRESS-এ সাম্প্রতিক বদল নেই, স্থিতিশীলতা
পর্যবেক্ষণে নতুন ফাইল আসেনি — স্থিতিশীল), তারপর প্রতিটি
মডিউলের নিজের পরীক্ষা Coordinator নিজে চালিয়ে গণনা
করেছেন। গ্রাহক ০, আয় ০, পাইলট ০।

## মডিউল (গণনা + spec-মিল)
- **আয় খাতা (৪১৬–৪২০):** `earning/earning-ledger` —
  ৩৩/৩৩ পাস, ১৮টি operation। দ্বি-প্রবেশ খাতা, উৎস-ঘটনা
  ছাড়া এন্ট্রি নয়, held/available আলাদা, সংশোধন কেবল
  reversing লেনদেনে, ব্যালান্স সরাসরি বসানো যায় না।
- **ক্রিয়েটর পেআউট (৪২১–৪২৫):** `creator/creator-payout`
  — ৪২/৪২ পাস, ২১টি operation। লাইসেন্সপ্রাপ্ত প্রদানকারী
  ছাড়া `completed` নয়, KYC gate, খাতা-hold, চার-চোখ,
  মাধ্যম masked।
- **রিভিউ (৪২৬–৪৩০):** `creator/review` — ৩০/৩০ পাস,
  ২৪টি operation। যাচাই-করা ক্রয় ছাড়া রিভিউ নয়, গড়
  রিভিউ না থাকলে null, মডারেশন ছাড়া অদৃশ্য নয়।
- **ফ্রিল্যান্স কাজ (৪৩১–৪৩৫):** `freelance/freelance-work`
  — ৩৬/৩৬ পাস, ২৪টি operation। সম্পূর্ণ ডিজিটাল কাজ,
  প্রকাশে পরিশোধ-যাচাই, শুরুতে এসক্রো নিশ্চয়তা, বাইরের
  যোগাযোগ মডারেশন।
- **প্রস্তাব (৪৩৬–৪৪০):** `freelance/proposal` — ১৯/১৯
  পাস, ১৩টি operation। এসক্রো hold যাচাই ছাড়া গ্রহণ
  নয়, যোগাযোগ-তথ্য সংরক্ষণ নয়, মাইলফলক যোগফল মোটের
  সমান।

মোট মডিউল পরীক্ষা ৩৩+৪২+৩০+৩৬+১৯ = ১৬০/১৬০ পাস।

## Wiring
- নতুন `apps/api/src/server/wiring-steps-0416-0440.js`
  (আগের চক্রের ধাঁচে): আয় খাতা ১৮, পেআউট ২১, রিভিউ ২৪,
  ফ্রিল্যান্স কাজ ২৪, প্রস্তাব ১৩ = ১০০টি operation,
  প্রতিটি ঠিক একবার, সবই বিদ্যমান catalog gate
  `tenant.resource.read`-এ — নতুন RBAC code ছাড়া (gate
  প্রয়োজনীয়, যথেষ্ট নয় — প্রতিটি মডিউল নিজের ভূমিকা-ছক
  আবার যাচাই করে)। মডিউল নাম earning/creator/freelance
  (ভুয়া নাম নেই), catalog ৪৯-ই থাকে। Router ১৬৫৭ →
  ১৭৫৭। DELETE কেবল রিভিউ/জবাব প্রত্যাহার ও helpful
  unvote — কোনো টাকা/ইতিহাসের নথি hard delete নয়।
  স্থির segment `:id`-এর আগে বসে (payout screen, review
  mine, job search কখনো id হিসেবে ধরা পড়ে না), আর
  ফ্রিল্যান্স কাজ + প্রস্তাব marketplace মডিউলের পরে
  নিবন্ধিত — `GET /api/v1/jobs/:id` jobs board/employers/
  my-* literal-কে কখনো ছায়া দেয় না (merge regression-এ
  board বেনামিতে ৪০১ নয় বলে যাচাই)।
- ভূমিকা tenant membership থেকে প্রতি অনুরোধে; manager-এর
  আসল শিক্ষক-প্রমাণ থাকলে teacher। আয় খাতায়
  admin→institution_admin, বাকিরা creator (কেবল নিজের
  খাতা); পেআউটে admin→institution_admin, বাকিরা creator,
  বয়স-দাবি child-safety store থেকে; রিভিউতে
  staff/teacher→creator; ফ্রিল্যান্স কাজে বাকিরা client,
  `adultVerified` কেবল নথিভুক্ত বয়স ১৮+ হলে (অজানা বয়স
  প্রাপ্তবয়স্ক যাচাই নয়)। Ops read-all tenant route-এ
  বাঁধা হয়নি।
- আয় খাতার internal posting (`ledger_system`) ও ops
  adjustment/reconcile এবং রিভিউর purchase-refunded
  (`system`) সব ব্যবহারকারীকে বাতিল করে — টাকা মুখের
  কথায় পোস্ট/সমন্বয় হয় না। `review_moderator`
  self-registered অ্যাকাউন্টে বাঁধা হয়নি; মডারেশন queue
  tenant ব্যবহারকারীকে বাতিল করে। পেআউটে
  institution_admin/owner নিজ tenant-এ ops (মডিউলের
  ছক, চার-চোখ অটল), ফ্রিল্যান্সে owner অন্যের কাজ
  মডারেশন করেন (নিজের কাজে নিজে নয়)।
- বাঁধা port (সব সংখ্যা নথিভুক্ত সারি থেকে, বানানো নয়):
  আয় খাতা/পেআউট/রিভিউ/ফ্রিল্যান্স কাজের audit chain
  (রিভিউ/ফ্রিল্যান্সের undotted action `review.`/
  `freelance.` উপসর্গে namespace করা); প্রস্তাবের jobPort
  আসল freelance-work store-এ (নথিভুক্ত client-ই মালিক,
  নথিভুক্ত বাজেট/মেয়াদ/মুদ্রা, কেবল প্রকাশিত কাজ খোলা);
  ফ্রিল্যান্স কাজের proposalStats প্রস্তাব service-এর
  নিজের তালিকা থেকে জীবন্ত প্রস্তাব গুনে; ক্রিয়েটর
  প্রোফাইলের reviewSummary প্রকাশিত রিভিউ সারি গুনে
  (না থাকলে count ০, average null)।
- সৎ আটকানো port: পেআউটের identity/KYC, ledger hold ও
  লাইসেন্সপ্রাপ্ত provider বাঁধা নয় (মাধ্যম যোগ ও আবেদন
  সৎ ৫০৩ `KYC_UNAVAILABLE`, ব্যালান্স null-অজানা, কখনো
  paid নয়); রিভিউর purchase verification ও reputation
  বাঁধা নয় (তৈরি সৎ ৫০৩, aggregate count ০/average
  null, outbox pending); ফ্রিল্যান্সের payment
  verification/escrow/completion/proposer consent বাঁধা
  নয় (প্রকাশ/শুরু/সমাপ্তি সৎ ৫০৩, কাজ খসড়াতেই,
  এসক্রো-অর্থায়িত বা নিয়োগ দাবি নয়); প্রস্তাবের
  escrow/reputation/portfolio বাঁধা নয় (গ্রহণ সৎ ৫০৩,
  চুক্তি নয়, reputation null, প্রমাণ
  `unverified_no_port`)। প্রস্তাবের audit অভ্যন্তরীণ
  append-only (মডিউলে auditSink port নেই), তাই
  `auditChain:false` সৎভাবে ঘোষিত।

## গোনা ফল
- Merge regression আসল HTTP-তে ২/২
  (`steps-0416-0440-merge.test.js`): ১০০টি route ঠিক
  একবার ও gate মিল, বেনামি ৪০১, jobs board ছায়ামুক্ত,
  portsBound সৎ; শৃঙ্খল — নিজের খাতা গণনা-করা খালি,
  internal sale ও ops adjustment owner-কেও বাতিল, পূর্ণ
  অ্যাকাউন্ট নম্বর বাতিল ও KYC ছাড়া মাধ্যম/আবেদন সৎ
  ৫০৩, ব্যালান্স null, payout screen literal ঠিক, ops
  queue কেবল admin/owner, রিভিউ তৈরি সৎ ৫০৩ ও aggregate
  ০/null, মডারেশন/purchase-refunded বাতিল, কাজের খসড়া
  তৈরি (audit chain সফল) ও ভুয়া escrowFunded বাতিল,
  প্রকাশ সৎ বাতিল ও খসড়াতেই, অন্যের কাছে খসড়া
  অদৃশ্য, নিজের কাজে মডারেশন বাতিল, খসড়া কাজে
  প্রস্তাব সৎ `JOB_NOT_OPEN`।
- pg-proof পুনঃগণনা: scope ১০৬ → ১১১ (১১০ মডিউল scope +
  platform; নতুন earning-earning-ledger,
  creator-creator-payout, creator-review,
  freelance-freelance-work, freelance-proposal), migration
  ১৮৮ → ১৯৩, প্রতিটির down আছে (আসল PostgreSQL প্রয়োগ
  প্রমাণিত নয়)।
- Syntax ১৩৭১/১৩৭১, OpenAPI ১৭৫৭ operation (৬৬৯ আসল
  schema, ১০৮৮ envelope-only), ১৫৩৯ path, ৪৯ মডিউল,
  drift নেই; পুরো রিপো ৪৪৩৪/৪৪৩৪ পাস, ব্যর্থ ০,
  typecheck ত্রুটি ০।

## আটকানো (সৎ)
আসল PostgreSQL migration/RLS ও জীবন্ত pg-proof, আসল
KYC/পরিচয় যাচাই, পেআউটের খাতা-hold adapter ও
লাইসেন্সপ্রাপ্ত পরিশোধ প্রদানকারী, রিভিউর ক্রয়-যাচাই ও
reputation সরবরাহকারী, মডারেটর grant, ফ্রিল্যান্সের
পরিশোধ-যাচাই/এসক্রো/সমাপ্তি/সম্মতি সরবরাহকারী ও
প্রাপ্তবয়স্ক যাচাইয়ের উৎস, প্রস্তাবের এসক্রো/
reputation/portfolio, ওয়েব/মোবাইল পর্দা আসল যন্ত্রে,
স্থায়ী সংগ্রহ। কোনোটিই পাস বলে চালানো হয়নি। গ্রাহক
০, আয় ০, পাইলট ০।
