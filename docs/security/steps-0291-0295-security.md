# ধাপ ২৯১–২৯৫ — পাঠ: Security যাচাই

পরীক্ষা: `learning/lesson/tests/security.test.js` — **৮/৮ পাস**
(মোট তালিকা ১৬/১৬)। সব আক্রমণ পর্দা এড়িয়ে সরাসরি service/API
স্তরে চালানো হয়েছে।

## হুমকি ধরে ফলাফল (spec ২৯৫)
- **সরাসরি লিংকে ভর্তি পাশ কাটানো — আটকানো।** ভর্তিহীন
  শিক্ষার্থীর দৃশ্যে locked ব্লকের লেখা/`mediaRef`/`exerciseRef`
  নেই (JSON ধরে যাচাই), অগ্রগতি ও মাধ্যম দুটোই `NOT_ENROLLED`;
  entitlement port সত্য না বললে বিষয়বস্তু খোলে না। Ops শুধু
  metadata পড়ে (free-preview লেখাও নয় — প্রথম চালানোয় এই ফাঁক
  ধরা পড়ে ঠিক করা হয়েছে, QA নথিতে পুনঃচক্রের গণনা আছে),
  archive/preview সব `FORBIDDEN`।
- **সম্পন্নতা জাল — আটকানো।** body-তে `completed: true`/
  `status: completed`/`scorePercent: 100` বসালেও whitelist ফেলে
  দেয়; ১০% দেখা ভিডিও সম্পন্ন হয় না। অনুশীলনীর নম্বর শুধু
  exercise port-এর যাচাই থেকে আসে, port না থাকলে blocked।
  শিক্ষক শিক্ষার্থীর অগ্রগতি লিখতে পারে না, অন্যের অগ্রগতি
  নিজের বলে পড়া যায় না। প্রমাণ একমুখী — কম শতাংশ আবার
  পাঠালে প্রমাণ পেছায় না।
- **ক্ষতিকর স্ক্রিপ্ট — আটকানো।** শিরোনাম ও লেখায়
  `<script>`/`<img onerror>` পর্দায় HTML-escape হয়ে আসে,
  কাঁচা স্ক্রিপ্ট পর্দায় থাকে না। `mediaRef`/`exerciseRef`
  পর্দায় কখনো নয়।
- **অন্যের বিষয়বস্তু চুরি/দখল — আটকানো।** খসড়া শিক্ষার্থী ও
  অন্য শিক্ষকের কাছে `NOT_FOUND` (তালিকাতেও ০); প্রকাশিত পাঠে
  অন্য শিক্ষকের সম্পাদনা/archive/revision সব `FORBIDDEN`;
  reviewer শুধু পড়ে, প্রকাশ করতে পারে না; শিক্ষার্থী body-তে
  `role: owner` বসিয়েও তৈরি করতে পারে না (৪০৩); actor না
  থাকলে ৪০১; hard-delete পথ নেই (DELETE ৪০৫)।
- **শিশুদের অনিরাপদ বাইরের লিংক — আটকানো।** শিশু-উপযোগী পাঠে
  বাইরের লিংক শুধু allowlist-এর domain-এ https-এ; http, অন্য
  domain, credential-সহ URL, IP host, `javascript:` — সব
  `EXTERNAL_LINK_BLOCKED`। Allowlist-ই না থাকলে
  `blocked/allowlist_not_configured`। `adults_only` পাঠে শিশু
  পড়া/অগ্রগতি দুটোতেই `CHILD_NOT_SUITABLE`, তালিকা-দৃশ্যেও
  লেখা ফাঁস হয় না; body-তে বয়স/সম্মতি বসিয়েও API স্তরে ৪০৩ —
  দাবি শুধু host session থেকে। `guardian_required`-এ সম্মতির
  session-দাবি থাকলেই চলে।
- **অন্য tenant-এর পাঠ — আটকানো।** অন্য tenant-এর admin/
  শিক্ষার্থী দিয়ে পড়া, archive, অগ্রগতি, audit — সব
  `NOT_FOUND`; তালিকা ও গণনায় অন্য tenant-এর সারি ০। DB-তে
  composite `(tenant_id, id)` FK, forced RLS, app role-এর
  permissive policy নেই, এক খসড়া/এক প্রকাশিত partial unique
  index।
- **Audit ও গোপনীয়তা — আটকানো।** Audit ক্রম মিলিয়ে যাচাই
  (created→block_added→block_added→published); audit-এ লেখা,
  `mediaRef` বা idempotency key নেই; audit শুধু মালিক/admin/ops
  পড়ে। Audit sink ব্যর্থ হলে পুরো বদল ফিরে যায়।
- **বারবার চেষ্টা — হার সীমা।** বদল actor-প্রতি মিনিটে ১২০,
  তার বেশি `RATE_LIMITED` (৪২৯); জানালা পার হলে আবার চলে।
  একই idempotency key-তে ভিন্ন payload `IDEMPOTENCY_CONFLICT`।

## রায় ও সৎ সীমা
P1 ০, P2 ০, P3 ১: ভিডিও/শব্দ দেখার শতাংশ শিক্ষার্থীর যন্ত্রের
প্রতিবেদন — সার্ভার একমুখী ও সীমাবদ্ধ রাখে, কিন্তু যন্ত্রের
বাইরে থেকে সত্যিকারের দেখা প্রমাণ হয় না; সেই কারণেই অনুশীলনীর
নম্বর port-যাচাই ছাড়া গ্রহণ হয় না। Session থেকে actor ও
বয়স/শিশু/সম্মতি-দাবি বাঁধা, entitlement/exercise/media port,
allowlist-এর আসল তালিকা, আসল PostgreSQL-এ RLS/FK প্রয়োগ
Coordinator/host-এর; এখানে চুক্তি ও আক্রমণ-প্রতিরোধ যুক্তি
প্রমাণিত। Wired না হওয়া পর্যন্ত live দাবি নেই। গ্রাহক ০,
আয় ০, পাইলট ০।
