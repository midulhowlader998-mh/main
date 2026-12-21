# ধাপ ৪৯১–৫১৫ — merge QA (Coordinator)

পাঁচ টিমের কাজে সংঘর্ষ পাওয়া যায়নি, প্রতি বিষয়ে একটাই
সংস্করণ। অন্য স্ট্রিম সক্রিয় আছে কি না প্রথমে যাচাই করা
হয়েছে (wiring/PROGRESS-এর hash অপরিবর্তিত, merge ফাইল
ছিল না — স্থিতিশীল), তারপর প্রতিটি মডিউলের নিজের
পরীক্ষা Coordinator নিজে চালিয়ে গণনা করেছেন। গ্রাহক ০,
আয় ০, পাইলট ০।

## মডিউল (গণনা + spec-মিল)
- **চ্যাট কোর (৪৯১–৪৯৫):** `chat/chat-core`
  — ২২/২২ পাস, ২২টি operation। প্রসঙ্গ যাচাই ছাড়া
  কথোপকথন খোলে না, অপ্রাপ্তবয়স্কের সঙ্গে যাচাইকৃত
  অভিভাবক/শিক্ষক সম্পর্ক বাধ্যতামূলক, পৌঁছানো কেবল
  host নিশ্চিত করলে।
- **মডারেশন (৪৯৬–৫০০):** `community/moderation`
  — ২৮/২৮ পাস, ২১টি operation। অভিযোগ এক মামলায়
  একীভূত, শিশু-নিরাপত্তায় আগে লুকিয়ে পরে পর্যালোচনা,
  সিদ্ধান্ত ও আপিল ভিন্ন মডারেটরের।
- **রিপোর্ট ব্যবস্থা (৫০১–৫০৫):**
  `community/report-system` — ২৫/২৫ পাস, ১৪টি
  operation। অভিযোগ পর্যালোচনার সংকেত, প্রমাণ বা
  শাস্তি নয়; মালিক অভিযোগকারীর পরিচয় দেখেন না।
- **অনুসন্ধান মান (৫০৬–৫১০):** `search/search-quality`
  — ৩৬/৩৬ পাস, ১০টি operation। ক্রম কেবল আসল সংকেত
  থেকে, দৃশ্যমানতা গণনার আগে, কাঁচা প্রশ্ন সংরক্ষিত
  নয়।
- **প্রতারণা প্রতিরোধ (৫১১–৫১৫):**
  `platform/fraud-prevention` — ৩২/৩২ পাস, ১০টি
  operation। ব্যাখ্যাযোগ্য ঝুঁকি-মূল্যায়ন, স্বয়ংক্রিয়
  শাস্তি নেই, সবচেয়ে কঠিন ফল ফেরতযোগ্য আটক।

মোট মডিউল পরীক্ষা ২২+২৮+২৫+৩৬+৩২ = ১৪৩/১৪৩ পাস।

## Wiring
- নতুন `apps/api/src/server/wiring-steps-0491-0515.js`
  (আগের চক্রের ধাঁচে): চ্যাট কোর ২২, মডারেশন ২১,
  রিপোর্ট ব্যবস্থা ১৪, অনুসন্ধান মান ১০, প্রতারণা
  প্রতিরোধ ১০ = ৭৭টি operation, প্রতিটি ঠিক একবার,
  সবই বিদ্যমান catalog gate `tenant.resource.read`-এ —
  নতুন RBAC code ছাড়া (gate প্রয়োজনীয়, যথেষ্ট নয় —
  প্রতিটি মডিউল নিজের ভূমিকা-ছক আবার যাচাই করে)।
  মডিউল নাম chat/community/search/platform (ভুয়া নাম
  নেই), catalog ৪৯-ই থাকে। Router ১৯৪০ → ২০১৭।
  DELETE কেবল চ্যাট বার্তার tombstone, ব্লক তোলা,
  মধ্যস্থতাকারী অনুমতি প্রত্যাহার ও অনুসন্ধান
  সমার্থক মোছা — কোনো অভিযোগ/মামলা/ঝুঁকি ইতিহাস
  hard delete নয়। স্থির segment `:id`-এর আগে বসে
  (chat search/blocks/moderation, moderation queue/
  my-cases/audit/actions/appeals, reports mine/
  owner-notices, admin reports audit/appeals, risk
  rules/queue কখনো id হিসেবে ধরা পড়ে না)।
- সংঘর্ষ (route): মডারেশন ও রিপোর্ট ব্যবস্থা দুটোই
  `POST /api/reports` দাবি করে। সিদ্ধান্ত: রিপোর্ট
  ব্যবস্থা `/api/v1/reports...` রাখে, মডারেশনের
  অভিযোগ জমা `/api/v1/moderation/reports...`-এ তার
  নিজের সারির পাশে — দুটো পৃষ্ঠই অক্ষত, spec
  অপরিবর্তিত। প্রতারণা প্রতিরোধের spec-এ `/api`
  উপসর্গ নেই (`/internal/risk`, `/admin/risk`,
  `/risk`) — জীবন্ত পথ `/api/v1/...`-এর নিচে।
- ভূমিকা tenant membership থেকে ও বয়সের শ্রেণি
  child-safety store থেকে প্রতি অনুরোধে; অজানা বয়স
  `unknown` — প্রাপ্তবয়স্ক প্রমাণ নয়, শিশু-নিরাপত্তার
  গেট বন্ধই থাকে। মডারেটর grant না থাকলে বাতিল:
  কোনো tenant ব্যবহারকারী চ্যাট/মডারেশন মডারেটর,
  রিপোর্ট পর্যালোচক, অনুসন্ধান platform admin বা
  প্রতারণার internal/reviewer/platform admin নন —
  ওই পথগুলো মালিককেও বাতিল করে। অনুসন্ধান tenant
  admin কেবল আসল owner/admin membership থেকে।
- বাঁধা port: প্রতারণা প্রতিরোধের audit chain
  (tenant শৃঙ্খলে, fail-closed — audit লেখা না গেলে
  অবস্থা বদলায় না)। চ্যাট/মডারেশন/রিপোর্ট/অনুসন্ধানের
  audit/event অভ্যন্তরীণ append-only (মডিউলে auditSink
  port নেই), তাই `auditChain:false` সৎভাবে ঘোষিত।
- সৎ আটকানো port: চ্যাটের contextChecker, deliveryPort,
  notificationPort ও fileChecker বাঁধা নয় (তৈরি সৎ ৫০৩
  `CONTEXT_REQUIRED`, তালিকা/অনুসন্ধান গণনা-করা খালি,
  পৌঁছানো কখনো দাবি নয়); মডারেশনের contentPort,
  effectPort, reputationPort ও notifyPort বাঁধা নয়
  (জমা সৎ ৫০৩ `CONTENT_PORT_NOT_CONNECTED`, মামলা
  বানানো হয়নি); রিপোর্টের targetResolver,
  actionExecutor, notifier ও evidenceStore বাঁধা নয়
  (জমা সৎ ৫০৩ `TARGET_UNVERIFIABLE` — শিশু-নিরাপত্তার
  অভিযোগেও ভুয়া জমা নয়, আমার অভিযোগ গণনা-করা খালি);
  অনুসন্ধানের sourcePort বাঁধা নয় (ফল/পরামর্শ
  গণনা-করা খালি, tenant admin-এর পুনঃসূচক সৎ ৫০৩
  `NOT_CONNECTED`, সদস্যের বাতিল)।

## গোনা ফল
- Merge regression আসল HTTP-তে ২/২
  (`steps-0491-0515-merge.test.js`): ৭৭টি route ঠিক
  একবার ও gate মিল, দুই অভিযোগ পৃষ্ঠ অক্ষত, বেনামি
  ৪০১, portsBound সৎ; শৃঙ্খল — চ্যাট তালিকা/অনুসন্ধান
  গণনা-করা খালি, তৈরি সৎ ৫০৩, মডারেশন সারি মালিককেও
  বাতিল; মডারেশন জমা সৎ ৫০৩, সারি ও স্বয়ংক্রিয় চিহ্ন
  বাতিল; রিপোর্ট জমা সৎ ৫০৩, আমার অভিযোগ গণনা-করা
  খালি, পর্যালোচক সারি বাতিল; অনুসন্ধান গণনা-করা
  খালি, পুনঃসূচক মালিকের সৎ ৫০৩ ও সদস্যের বাতিল;
  প্রতারণা মূল্যায়ন/সারি/নিয়ম বাতিল, বিষয়ের দৃশ্য
  সৎ ৪০৪।
- pg-proof পুনঃগণনা: scope ১২১ → ১২৬ (১২৫ মডিউল
  scope + platform; নতুন chat-chat-core,
  community-moderation, community-report-system,
  search-search-quality, platform-fraud-prevention),
  migration ২০৩ → ২০৮, প্রতিটির down আছে (আসল
  PostgreSQL প্রয়োগ প্রমাণিত নয়; `DATABASE_URL`
  ছাড়া live proof pending বলেই থামে)। আগের merge
  test-গুলোর router গণনা ও pg-proof পরীক্ষার scope
  গণনা নতুন গোনা মানে হালনাগাদ — কোনো পরীক্ষা দুর্বল
  করা হয়নি।
- Syntax ১৪৮৪/১৪৮৪, OpenAPI ২০১৭ operation (৬৬৯ আসল
  schema, ১৩৪৮ envelope-only), ১৭৭৬ path, ৪৯ মডিউল,
  drift নেই; পুরো রিপো ৪৮৫৩/৪৮৫৩ পাস, ব্যর্থ ০,
  typecheck ত্রুটি ০।

## আটকানো (সৎ)
আসল PostgreSQL migration/RLS ও জীবন্ত pg-proof,
চ্যাটের প্রসঙ্গ যাচাই ও পৌঁছানো/বিজ্ঞপ্তি/ফাইল port,
মডারেশনের বিষয়বস্তু ও কার্যকর ব্যবস্থার port,
রিপোর্টের লক্ষ্য যাচাই ও কার্যকর ব্যবস্থা/প্রমাণ
সংগ্রহ, অনুসন্ধানের সূচক উৎস, moderator/reviewer/
internal grant, ওয়েব/মোবাইল পর্দা আসল যন্ত্রে,
স্থায়ী সংগ্রহ। কোনোটিই পাস বলে চালানো হয়নি।
গ্রাহক ০, আয় ০, পাইলট ০।
