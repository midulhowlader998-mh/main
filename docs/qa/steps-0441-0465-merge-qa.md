# ধাপ ৪৪১–৪৬৫ — merge QA (Coordinator)

পাঁচ টিমের কাজে সংঘর্ষ পাওয়া যায়নি, প্রতি বিষয়ে একটাই
সংস্করণ। অন্য স্ট্রিম সক্রিয় আছে কি না প্রথমে যাচাই করা
হয়েছে (wiring/PROGRESS-এ সাম্প্রতিক বদল নেই, শেষ মডিউল
কাজের পর স্থিতিশীল — merge ফাইল ছিল না), তারপর প্রতিটি
মডিউলের নিজের পরীক্ষা Coordinator নিজে চালিয়ে গণনা
করেছেন। গ্রাহক ০, আয় ০, পাইলট ০।

## মডিউল (গণনা + spec-মিল)
- **এসক্রো অবস্থা (৪৪১–৪৪৫):** `freelance/escrow-status`
  — ৩০/৩০ পাস, ২০টি operation। টাকার সত্য কেবল provider
  port; provider ছাড়া held/released/refunded দাবি নয়,
  চুক্তির দাবি-করা hold-ও provider দিয়ে যাচাই ছাড়া
  held নয়, খাতা balanced ও escrow liability আলাদা।
- **বিরোধ (৪৪৬–৪৫০):** `freelance/dispute` — ৩৬/৩৬ পাস,
  ২০টি operation। আসল চুক্তি ও নিশ্চিত escrow freeze ছাড়া
  বিরোধ নয়, নিরপেক্ষ সিদ্ধান্তদাতা কখনো পক্ষ নন, সিদ্ধান্ত
  provider নিশ্চিত না করলে paid নয়, প্রমাণ কেবল পক্ষ ও
  নিয়োগ-করা সিদ্ধান্তদাতার।
- **সুনাম সংযোগ (৪৫১–৪৫৫):** `reputation/reputation-link`
  — ৩০/৩০ পাস, ১৭টি operation। কেবল host-যাচাই করা উৎস-
  ঘটনা থেকে গণনা, score বসানোর কোনো পথ নেই, ঘটনা না
  থাকলে score null ও অবস্থা new, anti-gaming flag ও
  আপিলে score থেকে সাময়িক বাদ।
- **পোর্টফোলিও (৪৫৬–৪৬০):** `portfolio/portfolio-items`
  — ২২/২২ পাস, ১৯টি operation। অধিকার ঘোষণা বাধ্যতামূলক,
  verified badge কেবল verified-work port থেকে, media কেবল
  file port দিয়ে, যোগাযোগ-তথ্য সংরক্ষণ নয়, অভিযোগে
  সম্পাদনা থামে কিন্তু hide/archive খোলা থাকে।
- **ব্যক্তিগত প্রজেক্ট (৪৬১–৪৬৫):** `portfolio/personal-project`
  — ২১/২১ পাস, ২০টি operation। ডিফল্টে ব্যক্তিগত, প্রকাশ্য
  তালিকার পথ নেই, অগ্রগতি আসল কাজ গুনে, ভাগ কেবল যাচাইকৃত
  প্রাপকে স্পষ্ট সম্মতিতে, লিংক টোকেন hash-এ থাকে।

মোট মডিউল পরীক্ষা ৩০+৩৬+৩০+২২+২১ = ১৩৯/১৩৯ পাস।

## Wiring
- নতুন `apps/api/src/server/wiring-steps-0441-0465.js`
  (আগের চক্রের ধাঁচে): এসক্রো ২০, বিরোধ ২০, সুনাম সংযোগ
  ১৭, পোর্টফোলিও ১৯, ব্যক্তিগত প্রজেক্ট ২০ = ৯৬টি
  operation, প্রতিটি ঠিক একবার, সবই বিদ্যমান catalog gate
  `tenant.resource.read`-এ — নতুন RBAC code ছাড়া (gate
  প্রয়োজনীয়, যথেষ্ট নয় — প্রতিটি মডিউল নিজের ভূমিকা-ছক
  আবার যাচাই করে)। মডিউল নাম freelance/reputation/
  portfolio (ভুয়া নাম নেই), catalog ৪৯-ই থাকে। Router
  ১৭৫৭ → ১৮৫৩। DELETE কেবল ব্যক্তিগত প্রজেক্ট মোছা,
  ভাগ প্রত্যাহার ও লিংক প্রত্যাহার — কোনো টাকা/বিরোধ/
  সুনাম/পোর্টফোলিও ইতিহাস hard delete নয়। স্থির segment
  `:id`-এর আগে বসে (escrow ops overview, reputation
  me/compare, portfolio reorder, project list-screen কখনো
  id হিসেবে ধরা পড়ে না)।
- সংঘর্ষ ১ (route): সুনাম সংযোগের spec
  `POST /api/reputation/events` জীবন্ত reputation-core
  route-এর সঙ্গে একই। সিদ্ধান্ত: জীবন্ত route অক্ষত,
  সংযোগের ingest `POST /api/v1/reputation/link/events`-এ।
- সংঘর্ষ ২ (OpenAPI): `portfolio-reports` spec-এর
  operationId জীবন্ত `portfolio/reports`-এর সঙ্গে মিলে
  যেত (hyphen ও slash দুটোই underscore হয়)। সিদ্ধান্ত:
  ওই তিনটি route `portfolio-item-reports` নামে বসেছে,
  spec অপরিবর্তিত, operationId সংঘর্ষ ০।
- ভূমিকা tenant membership থেকে প্রতি অনুরোধে; ops
  read-all tenant route-এ বাঁধা হয়নি। কোনো tenant
  ব্যবহারকারী এসক্রো/বিরোধ ops, মধ্যস্থতাকারী/
  সিদ্ধান্তদাতা, সুনাম মডারেটর/ingestor বা পোর্টফোলিও
  মডারেটর নন (`actorRole: member`, isModerator/isOps
  false) — আসল staff/moderator grant না আসা পর্যন্ত ops
  overview, সিদ্ধান্তদাতা নিয়োগ, কার্যকর করা, সুনাম
  ingest/মডারেশন/formula বদল ও পোর্টফোলিও মডারেশন
  tenant ব্যবহারকারীকে বাতিল করে। টাকা বা সুনাম মুখের
  কথায় সরে না।
- বাঁধা port (সব সংখ্যা নথিভুক্ত সারি থেকে, বানানো নয়):
  সুনাম সংযোগের audit chain (undotted action
  `reputation_link.` উপসর্গে namespace করা) ও slugPort
  প্রকাশিত ক্রিয়েটর প্রোফাইলে (নথিভুক্ত মালিকই subject,
  প্রোফাইল না থাকলে সৎ ৪০৪, ঘটনা না থাকলে score null);
  পোর্টফোলিও তৈরিতে body-র দাবি-করা slug বাতিল হয়ে
  অভিনেতার নথিভুক্ত ক্রিয়েটর slug বসে (slug না থাকলে
  সৎ ৪০৯, অন্যের slug দখল/ছদ্মবেশ নয়); ব্যক্তিগত
  প্রজেক্টের ভাগ-প্রাপক আসল tenant membership দিয়ে
  যাচাই। এসক্রো/বিরোধ/পোর্টফোলিও/প্রজেক্টের audit
  অভ্যন্তরীণ append-only (মডিউলে auditSink port নেই),
  তাই `auditChain:false` সৎভাবে ঘোষিত।
- সৎ আটকানো port: এসক্রোর contract ও provider বাঁধা নয়
  (তৈরি সৎ ৫০৩ `CONTRACT_UNAVAILABLE`, তালিকা গণনা-করা
  খালি, কখনো held/released/refunded নয়); বিরোধের
  contract, escrow freeze/settle/unfreeze ও evidence scan
  বাঁধা নয় (খোলা সৎ ৫০৩ `CONTRACT_PORT_UNAVAILABLE`,
  সিদ্ধান্ত কখনো paid পড়ে না); সুনাম সংযোগের source
  verification বাঁধা নয় (ingest tenant ব্যবহারকারীকে
  বাতিল, score null, বানানো সংখ্যা নয়); পোর্টফোলিওর
  file ও verified-work বাঁধা নয় (platform-completed দাবি
  ও media সৎ ৫০৩, badge null, self-declared লেবেল সৎ);
  ব্যক্তিগত প্রজেক্টের file scanner বাঁধা নয় (সংযুক্তি
  `unverified_no_port`, downloadAllowed false)।

## গোনা ফল
- Merge regression আসল HTTP-তে ২/২
  (`steps-0441-0465-merge.test.js`): ৯৬টি route ঠিক
  একবার ও gate মিল, জীবন্ত reputation-core ingest অক্ষত,
  বেনামি ৪০১, portsBound সৎ; শৃঙ্খল — এসক্রো তালিকা
  গণনা-করা খালি, ভুয়া held দাবি বাতিল ও তৈরি সৎ ৫০৩,
  ops overview মালিককেও বাতিল, বিরোধ খোলা সৎ ৫০৩ ও
  অজানা id ৪০৪, প্রকাশিত slug-এ সুনাম score null/new ও
  অজানা slug ৪০৪, ভুয়া score বাতিল ও ingest/formula
  বাতিল, slug ছাড়া পোর্টফোলিও সৎ ৪০৯ ও দাবি-করা slug
  নথিভুক্ত slug দিয়ে বদল, verified-work/media সৎ ৫০৩ ও
  badge null, প্রকাশ্য তালিকায় আসল নমুনা, প্রজেক্ট
  ব্যক্তিগত ও অগ্রগতি গণনা-করা, সংযুক্তি
  `unverified_no_port`, ভূত প্রাপকে ভাগ বাতিল ও আসল
  সদস্যে ভাগ সফল, বাইরের লোকের কাছে ৪০৪, লিংকে
  view-only প্রবেশ ও মালিক লুকানো।
- pg-proof পুনঃগণনা: scope ১১১ → ১১৬ (১১৫ মডিউল scope +
  platform; নতুন freelance-escrow-status,
  freelance-dispute, reputation-reputation-link,
  portfolio-portfolio-items, portfolio-personal-project),
  migration ১৯৩ → ১৯৮, প্রতিটির down আছে (আসল PostgreSQL
  প্রয়োগ প্রমাণিত নয়; `DATABASE_URL` ছাড়া live proof
  pending বলেই থামে)।
- Syntax ১৪০৯/১৪০৯, OpenAPI ১৮৫৩ operation (৬৬৯ আসল
  schema, ১১৮৪ envelope-only), ১৬২৭ path, ৪৯ মডিউল,
  drift নেই; পুরো রিপো ৪৫৭৫/৪৫৭৫ পাস, ব্যর্থ ০,
  typecheck ত্রুটি ০।

## আটকানো (সৎ)
আসল PostgreSQL migration/RLS ও জীবন্ত pg-proof, এসক্রোর
চুক্তি উৎস ও লাইসেন্সপ্রাপ্ত provider, বিরোধের চুক্তি/
escrow freeze-settle ও evidence scan, ops/mediator/
moderator/ingestor grant, সুনাম উৎস-যাচাই সরবরাহকারী,
পোর্টফোলিওর file storage/scan ও verified-work উৎস,
প্রজেক্টের file scanner, ওয়েব/মোবাইল পর্দা আসল যন্ত্রে,
স্থায়ী সংগ্রহ। কোনোটিই পাস বলে চালানো হয়নি। গ্রাহক
০, আয় ০, পাইলট ০।
