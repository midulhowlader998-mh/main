# ধাপ ৩৬–৪০ — ভাড়াটে তৈরি: Security যাচাই

## রায়

**ফেরত।** দুটি P2 মূল কারণ খোলা আছে: (১) হার-সীমা concurrent
burst-এ পুরোপুরি এড়ানো যায়, (২) মালিকানা ছেড়ে দিয়ে আজীবন
তৈরি-ক্যাপ এড়িয়ে সীমাহীন slug দখল করা যায়। দুটোই নকশার
স্পষ্ট প্রতিশ্রুতির বিরুদ্ধে। বাকি মূল সুরক্ষা — অন্যের নামে তৈরি,
mass-assignment, অ-সদস্যের অস্তিত্ব-ফাঁস, idempotency-র মূল বিধি,
slug race, পারমাণবিক commit — probe-এ আটকেছে।

## পদ্ধতি ও গণনা

নিজের probe script (repo-র বাইরে) দিয়ে বর্তমান কোডের বিরুদ্ধে
আক্রমণ চালানো হয়েছে; কোড সম্পাদনা করা হয়নি। QA ফেরত-চক্রের
সংশোধনগুলো (commit করা id নিবন্ধন, attempt best-effort ও
`attemptRecorded`, route body স্বাভাবিকীকরণ, brandColor ছোট হাতে
সংরক্ষণ, যোগ্যতা-পোর্ট throw-এ mapped `CREATION_FAILED`,
replay-তে kill-switch/যোগ্যতা পুনঃপরীক্ষা না করা) বর্তমান কোডে
পুনঃযাচাই করে ধরা হয়েছে। মডিউলের নিজের পরীক্ষা ৩০/৩০ পাস
নিজে চালিয়ে দেখা হয়েছে, কিন্তু রায় probe-এর ফলের ওপর।

মোট **১৪৭টি আক্রমণ-চেষ্টা: ১১০ আটকানো, ৩৭ খোলা।** খোলা ৩৭টির
মধ্যে P2 মূল কারণে ৩টি probe, P3 ত্রুটিতে ১৪টি, আর নকশায়
লিপিবদ্ধ সিদ্ধান্ত/স্বীকৃত সীমা/আলাদা বিষয়ের অবশিষ্ট ঝুঁকিতে
২০টি (নিচে আলাদা করা হয়েছে — সেগুলো ফেরতের কারণ নয়)।

| শ্রেণি | চেষ্টা | খোলা |
|---|---|---|
| A অন্যের নামে / mass-assignment | ১৪ | ০ |
| B অভিনেতা ও যোগ্যতা | ১৫ | ৫ |
| C অ-সদস্য ও অস্তিত্ব-ফাঁস | ৪ | ০ |
| D slug সংরক্ষিত/সদৃশ/race | ২৯ | ৭ |
| E idempotency | ১৬ | ০ |
| F হার-সীমা | ৮ | ৭ |
| F কোটা ও slug-দখল চক্র | ৩ | ১ |
| G displayName spoofing | ১৮ | ৭ |
| H অর্ধেক-তৈরি অবস্থা | ৫ | ১ |
| H audit | ৩ | ২ |
| H id সংঘর্ষ | ৩ | ১ |
| I route | ৬ | ১ |
| J যাচাই (locale/timezone/brandColor/kind) | ৭ | ০ |
| K PostgreSQL store (fake pool) | ৫ | ০ |
| L migration 0006 (স্থির পাঠ) | ১১ | ৫ |

## P2 — ফেরতের কারণ

### P2-১: হার-সীমা concurrent burst-এ এড়ানো যায় (২ probe)

`assertRateBudget` আগে গোনে, attempt লেখা হয় কাজের পরে
(তৈরিতে commit/ব্যর্থতার পর, slug-check-এ গণনার পর আলাদা
লেখা)। গণনা+লেখা পারমাণবিক নয়, তাই একসঙ্গে পাঠানো সব
অনুরোধই পুরোনো গণনা দেখে পাস করে:

- slug-check সীমা ৫/window রেখে concurrent ৬০টি: **৬০/৬০ সফল**।
- create সীমা ৩/window রেখে দখল-হওয়া slug-এ concurrent ৪০টি:
  **৪০টিই `SUBDOMAIN_TAKEN`, একটিও `CREATION_RATE_LIMITED` নয়**
  — অর্থাৎ slug enumeration-এর বাজেট burst-এ অর্থহীন।

PostgreSQL পথেও একই গঠন: গণনা (`countAttempts`) ও লেখা
(`recordAttempt`) আলাদা query, মাঝে কোনো lock নেই; commit-এর
advisory lock attempt লেখাকে ঢাকে না। ধারাবাহিক (sequential)
চেষ্টায় সীমা ঠিকমতো আটকায় — ফাঁক শুধু concurrency-তে, যা
আক্রমণকারীর স্বাভাবিক পথ। সংশোধনের দিক: কাজ শুরুর আগেই
পারমাণবিকভাবে attempt সংরক্ষণ (একই লেনদেন/lock-এ গণনা+লেখা),
অথবা store স্তরে atomic budget-acquire।

### P2-২: মালিকানা ছেড়ে আজীবন ক্যাপ এড়ানো (১ probe)

আজীবন ক্যাপ গোনা হয় **বর্তমান** owner সদস্যতা থেকে
(service ও দুই store-এই), তৈরির ইতিহাস থেকে নয়। তাই:
তৈরি → দ্বিতীয় owner যোগ → নিজে সদস্যতা ছাড়া (বিদ্যমান
`removeMember` পথে বৈধ, একাধিক owner থাকলে) → alt owner বন্ধ
করে — এই চক্রে ক্যাপ ৩ রেখে **৬টি slug দখল** করা গেছে, এবং
চক্রটি সীমাহীন চালানো যায় (alt বদলালেই হয়)। নকশার উদ্দেশ্য
ছিল তৈরি→বন্ধ চক্রে slug দখল সীমিত রাখা; ধারাবাহিক
তৈরি→বন্ধ (মালিকানা না ছেড়ে) ঠিকই আটকায়, কিন্তু হস্তান্তর
পথে ক্যাপের কোনো অর্থ থাকে না। অথচ তৈরির স্থায়ী প্রমাণ
হাতেই আছে: `tenant_creation_requests` ও
`tenant_tenants.created_by_account_id`। সংশোধনের দিক: আজীবন
গণনা সৃষ্টিকর্তা-ভিত্তিক করা (বন্ধসহ, সদস্যতা থাকুক বা না
থাকুক)।

## P3 — ত্রুটি, ফেরতের সঙ্গে ঠিক করা উচিত (১৪ probe)

- **Replay জীবন্ত তথ্য ফেরত দেয় (১):** replay যোগ্যতা/
  kill-switch পুনঃপরীক্ষা ছাড়াই চলবে — এটি নকশার সিদ্ধান্ত,
  আপত্তি নেই। কিন্তু সিদ্ধান্তের ভাষা «নিজের আগের ফল»; কোড
  আগের ফলের snapshot নয়, tenant-এর **বর্তমান** settings ও
  status পড়ে ফেরত দেয়। সদস্যতা মুছে ফেলার পরেও replay-তে
  নতুন displayName ও `active` status পাওয়া গেছে — সাবেক
  সদস্যের কাছে বর্তমান তথ্য ফাঁস। হয় snapshot ফেরত দিতে হবে,
  নয় সদস্যতা যাচাই করতে হবে।
- **Replay-তে ভুয়া পতাকা (২):** audit hook ব্যর্থ হলে প্রথম
  ফলে সৎভাবে `auditHookDelivered: false` আসে, কিন্তু replay
  সবসময় `auditHookDelivered: true` ও `attemptRecorded: true`
  দাবি করে — replay-তে কোনোটাই ঘটে না। ভুয়া সাফল্যের দাবি
  এই প্রকল্পে নিষেধ; পতাকা দুটি হয় সংরক্ষিত সত্য থেকে আসুক,
  নয় replay-তে মিথ্যা/অজানা বলুক।
- **অযোগ্য অ্যাকাউন্টের slug-check (১):** `checkSlugAvailable`
  ও `getCreationStatus`-এ যোগ্যতা যাচাই নেই। নিজের status পড়া
  ঠিক আছে, কিন্তু স্থগিত/অযোগ্য অ্যাকাউন্ট slug enumeration
  চালাতে পারে (হার-সীমা ঠিক হলেও বাজেট পায়)।
- **অযোগ্য/ব্যর্থ চেষ্টায় attempt-log ফাঁপানো ও হার না ধরা
  (২):** অযোগ্য অ্যাকাউন্টের প্রতিটি চেষ্টা attempt লেখে
  কিন্তু হার-পরীক্ষা তার আগেই ফেরত যায় — ১০ চেষ্টায় ১০টি
  রেকর্ড, কখনো `CREATION_RATE_LIMITED` নয়; attempt টেবিল
  সীমাহীন ফাঁপানো যায়। যোগ্যতা-পোর্ট throw করলে mapped
  `CREATION_FAILED` আসে (ভালো), কিন্তু attempt লেখাই হয় না —
  ১০ বার throw-এ ০ রেকর্ড, হার-গণনার বাইরে।
- **যোগ্যতা পোর্টের truthy ফল (১):** পোর্ট `"false"` string
  ফেরত দিলে ভূত অ্যাকাউন্টের tenant তৈরি হয়ে যায়।
  `eligible !== true` হলে আটকানো উচিত — wiring ভুলে fail-open
  হওয়া চলবে না।
- **অজানা ক্ষেত্রের নাম error-এ প্রতিফলন (১):** ৫০০০ অক্ষরের
  ক্ষেত্র-নাম হুবহু `details.field`-এ ফেরত আসে। দৈর্ঘ্য ছাঁটা
  বা নির্দিষ্ট বার্তা দরকার (log/response ফাঁপানো)।
- **Memory store-এ `insertTenant` লিখে throw (১):** tenant
  লেখার পর throw হলে ক্ষতিপূরণও নেই, ব্যর্থ রেকর্ডও নেই —
  মালিকহীন draft slug দখল করে থাকে, retry-তে
  `SUBDOMAIN_TAKEN`, status-এ `CREATION_NOT_FOUND`। আসল
  in-memory repo লিখে throw করে না এবং PostgreSQL লেনদেনে
  এটি অসম্ভব; তবু port-চুক্তি হিসেবে অর্ধেক-তৈরি অবস্থা
  সৎভাবে লিপিবদ্ধ হওয়া উচিত।
- **Migration 0006-এর ঘাটতি (৫, স্থির পাঠ):**
  `tenant_creation_audit_outbox`-এর policy-তে `FOR` নেই —
  অর্থাৎ tenant-context-এ app ভূমিকা audit সারি UPDATE/DELETE
  ও ভুয়া সারি INSERT করতে পারে; audit outbox append-only নয়।
  Outbox-এ delivery/processed চিহ্ন নেই, তাই host-এর
  পৌঁছে-দেওয়া/দ্বৈত-পৌঁছানো যাচাইয়ের উপায় নেই।
  কোনো `GRANT`/`REVOKE` নেই — ভূমিকা-সীমা পুরোপুরি host
  wiring-এর ওপর। `tenant_creation_requests.slug` regex মূল
  slug বিধির চেয়ে দুর্বল (১–২ অক্ষর ও `--` চলে) — defence in
  depth হিসেবে অসম্পূর্ণ। attempts/requests-এর retention বা
  মেয়াদ নেই — টেবিল দুটি আজীবন বাড়ে।

## খোলা কিন্তু সিদ্ধান্ত/অবশিষ্ট ঝুঁকি (২০ probe, ফেরতের কারণ নয়)

- **নকশার সিদ্ধান্ত (৩):** যাচাই-ব্যর্থ অনুরোধ হার-সীমায়
  গণনা হয় না (সংরক্ষিত slug দিয়ে ১০ চেষ্টা, ০ attempt) —
  host IP বালতিই তখন একমাত্র প্রতিরক্ষা, সেটি wiring-এ
  প্রমাণ করতে হবে। নিজের creation-status যোগ্যতা বাতিলের
  পরেও পড়া যায় — নিজের রেকর্ড, গ্রহণযোগ্য। Attempt বই-রক্ষণ
  best-effort: attempt-log বন্ধ থাকলে create ও slug-check
  দুটোতেই হার কম গোনে (২ probe) — সৎভাবে লিপিবদ্ধ সিদ্ধান্ত,
  তবে slug-check-এ কোনো পতাকাও নেই বলে ঘাটতি অদৃশ্য।
- **স্বীকৃত সীমা (২):** বহু store-instance-এ memory বাজেট
  instance-প্রতি গুণ হয় (সীমা ২, দুই instance-এ ৪ সফল);
  অন্য পথে আগে লেখা membership id-র সঙ্গে সংঘর্ষে memory
  store overwrite আটকাতে পারে না (একই store-এ commit করা id
  এখন নিবন্ধিত ও আটকায় — যাচাই হয়েছে; PostgreSQL-এ PK
  আটকায়, সংঘর্ষ mapped)। দুটোই নকশায় সৎভাবে লেখা; আসল পথ
  PostgreSQL।
- **সদৃশ slug (৭):** `govt`, `ap1`, `www1`, `ops1`,
  `myadminpanel`, `officialbd`, `govbd` তৈরি করা যায়।
  সংরক্ষিত তালিকা আলাদা বিষয়ের এবং বিদ্যমান `slug.ts`-ই
  ব্যবহারের সিদ্ধান্ত আছে; তবু ছোট সংরক্ষিত শব্দের (৩ অক্ষর)
  এক-edit প্রতিবেশী ও মাঝখানে-গাঁথা `admin`/`official`
  প্রতারণার ঝুঁকি থাকে — সাবডোমেইন বিষয়ে তুলতে হবে।
- **displayName প্রতারণা (৭):** BiDi override/isolate,
  নিয়ন্ত্রণ-অক্ষর, FEFF ঠিকই আটকায়; কিন্তু zero-width space,
  LRM, word joiner, soft hyphen, Cyrillic homoglyph,
  «Official UKEEA» ও সরকারি দাবির নাম গৃহীত হয়। Slug-ই
  আসল পরিচয় হলেও প্রদর্শন-নামে প্রতারণা ঠেকাতে zero-width
  শ্রেণি আটকানো ও সংরক্ষিত দাবির তালিকা/পর্যালোচনা দরকার।

## আটকানো যা প্রমাণিত হলো

অন্যের নামে তৈরি ও mass-assignment ১৪/১৪ আটকেছে
(`ownerAccountId`/`accountId`/`role`/`status`/`id`/
`maxMembers`/`__proto__`সহ সব অজানা ক্ষেত্র
`VALIDATION_ERROR`, tenant তৈরি হয়নি)। অভিনেতা শুধু session
থেকে; `accountEligible` ছাড়া নির্মাণই ব্যর্থ; ভূত/ফাঁকা/BiDi
actor আটকায়। অ-সদস্য ও অজানা tenant একই `TENANT_NOT_FOUND`;
অন্যের idempotency key দিয়ে status পড়া ও অজানা key একই
উত্তর। Idempotency ১৬/১৬: একই key+তথ্যে replay (case/trim/
default/brandColor-বড়-হাতের সমতুল্যসহ), ভিন্ন তথ্যে
`IDEMPOTENCY_CONFLICT`, অন্য অ্যাকাউন্টের key স্বতন্ত্র,
concurrent একই key-তে একটি tenant, অবৈধ key আটকায়।
সংরক্ষিত/সদৃশ মূল slug ২০টি আটকেছে; একই slug-এ ৩
অ্যাকাউন্টের race-এ ১টি সফল; বন্ধ tenant-এর slug পুনর্দখল
হয় না। ধারাবাহিক হার-সীমা, খোলা-কোটা race (সীমা ২, ১০
চেষ্টায় ২ সফল) ও মালিকানা-না-ছাড়া তৈরি→বন্ধ আজীবন ক্যাপ
আটকেছে। Membership ব্যর্থতায় ক্ষতিপূরণে closed + সৎ ব্যর্থ
replay; ক্ষতিপূরণও ব্যর্থ হলে `orphaned` রেকর্ড থাকে।
Audit hook ব্যর্থতায় `auditHookDelivered: false` ও outbox
রেকর্ড থাকে। Tenant/membership id সংঘর্ষ (একই store) আটকায়।
Route-এ session ছাড়া, null/array body, array header আটকায়;
header key-র প্রাধান্য নকশা অনুযায়ী কাজ করে। Locale/timezone/
kind-এর কঠোর যাচাই, কোনো নীরব fallback নেই। Fake pool-এ
PostgreSQL commit এক লেনদেনে পাঁচ লেখা + advisory lock +
কোটা পুনঃপরীক্ষা; slug/key/membership/PK সংঘর্ষ mapped
ত্রুটি, কাঁচা DB ত্রুটি ফাঁস হয়নি। Migration-এ চার টেবিলেই
RLS enable+force, requests/attempts-এ app policy নেই
(fail closed), down উল্টো ক্রমে ফেলে।

## আটকানো (সৎ) — যা প্রমাণ হয়নি

আসল PostgreSQL-এ migration প্রয়োগ, RLS আচরণ ও লেনদেনের
জীবন্ত প্রমাণ এই পরিবেশে নেই — fake pool দিয়ে SQL আকার ও
লেনদেন-সীমানা মাত্র প্রমাণিত; বিশেষ করে app/service ভূমিকার
আসল বিভাজন ও `GRANT` ছাড়া কোন ভূমিকা কী পায়, তা জীবন্ত
সার্ভার ছাড়া বলা যায় না। Host wiring এই স্তরের বাইরে এবং
এখনো হয়নি বলে যাচাইয়ে দেখা গেছে: `POST /api/v1/tenants`
এই স্তর দিয়ে চালানো (পুরোনো `createTenant` পথের সঙ্গে
দ্বৈত mount নয়), route ক্রম (`creation/:key` যেন `:id`-র আগে
থাকে), আসল identity থেকে `accountEligible`, RBAC mirror
(`tenant_owner`), host IP হার-বালতির সঙ্গে মিল, audit outbox
পৌঁছে দেওয়া। Wiring না হলে এই স্তর জীবন্ত পথে নেই — সেটিকে
পাস বলে চালানো যাবে না। DNS/সাবডোমেইন সক্রিয়করণ আলাদা
বিষয়; slug প্রাপ্যতার উত্তর অস্তিত্ব জানায় — এটি ব্যবস্থার
স্বভাব, হার-সীমাই প্রতিরক্ষা, আর সেই হার-সীমাই P2-১-এ
concurrency-তে ভাঙে। গ্রাহক, আয় বা পাইলটের কোনো দাবি এই
প্রতিবেদনে নেই।

## পুনঃপরীক্ষা

### রায়

**ফেরত (সীমিত)।** আগের দুই P2-র সরাসরি আক্রমণ এখন বন্ধ:
concurrent burst হার-সীমা এড়াতে পারে না, আর তৈরি→alt owner→
ছাড়া→বন্ধ চক্রে আজীবন ক্যাপ এড়ানো যায় না। কিন্তু একই দুই
প্রতিশ্রুতির দুটি variant খোলা পাওয়া গেছে — (১) স্মৃতি-মোডে
আগের স্তরের (legacy) বন্ধ মালিকানা থাকলে concurrent burst-এ
আজীবন ক্যাপ ছাড়িয়ে যাওয়া যায়, (২) PostgreSQL পথে concurrent
একই key+slug double-submit replay না পেয়ে `SUBDOMAIN_TAKEN`
পায়। দুটোই ছোট, নির্দিষ্ট সংশোধনে বন্ধ হয়; বাকি খোলা বিষয়
P3 বা লিপিবদ্ধ অবশিষ্ট ঝুঁকি। মডিউলের নিজের পরীক্ষা ৩৫/৩৫ পাস
নিজে চালিয়ে দেখা হয়েছে, কিন্তু রায় নিজের probe-এর ফলের ওপর;
কোড সম্পাদনা করা হয়নি।

### গণনা

মোট **৮৬টি চেষ্টা: ৭১ আটকানো, ৭ খোলা, ৮ লিপিবদ্ধ
সিদ্ধান্ত/অবশিষ্ট ঝুঁকি** (শেষেরগুলো ফেরতের কারণ নয়)।

| শ্রেণি | চেষ্টা | আটকানো | খোলা | অবশিষ্ট |
|---|---|---|---|---|
| P2-১ হার-সীমা burst | ৬ | ৫ | ০ | ১ |
| P2-১/P3 অযোগ্য/throw burst | ২ | ২ | ০ | ০ |
| P2-২ আজীবন ক্যাপ/হস্তান্তর | ১০ | ৯ | ১ | ০ |
| P3 পুনঃযাচাই | ৩৩ | ২৬ | ৩ | ৪ |
| মূল আক্রমণ (mass-assignment/ফাঁস/idempotency) | ১৭ | ১৬ | ১ | ০ |
| PostgreSQL store (fake pool) | ৭ | ৫ | ২ | ০ |
| Migration 0006 (স্থির পাঠ) | ১১ | ৮ | ০ | ৩ |

### আগের P2 — সরাসরি আক্রমণে বন্ধ

- **হার-সীমা:** slug-check সীমা ৫ রেখে concurrent ৬০টিতে
  ৫ সফল, ৫৫ `CREATION_RATE_LIMITED`; দখল-হওয়া slug-এ create
  সীমা ৩ রেখে concurrent ৪০টিতে ৩ `SUBDOMAIN_TAKEN`,
  ৩৭ rate-limited; আলাদা বৈধ slug-এ concurrent ২০টিতে
  ঠিক ৩টি tenant। যোগ্যতা-পোর্ট ধীর হলেও সংরক্ষণ আগেই হয়
  বলে burst পাস করে না (৩০টিতে ৫)। দুই service এক store
  ভাগ করলেও বাজেট store-স্তরেই ধরে (সীমা ৪, ২০টিতে ৪)।
  অযোগ্য ও যোগ্যতা-throw burst-এও (প্রতিটি ২০, সীমা ৩)
  ৩টির পর rate-limited এবং attempt রেকর্ড ঠিক ৩টি — লগ
  ফাঁপানো বন্ধ। PostgreSQL পথে fake pool-এ ক্রম প্রমাণিত:
  এক লেনদেনে per-account advisory lock → গণনা → insert;
  ক্যাপে থাকলে insert হয় না।
- **আজীবন ক্যাপ:** ক্যাপ ৩ রেখে তৈরি→alt owner→ছাড়া→বন্ধ
  চক্র ৬ বার চালিয়ে ঠিক ৩টি slug দখল হয়েছে, বাকি ৩ বার
  `QUOTA_EXCEEDED`। Concurrent ১০ create-এ ক্যাপ ২ ঠিক
  ধরে। PostgreSQL commit-এর গণনা `created_by_account_id`
  থেকে (খোলা মালিকানা ০, আজীবন ক্যাপে থাকলে insert-এর
  আগেই `QUOTA_EXCEEDED`)।

### খোলা variant — ফেরতের কারণ

- **স্মৃতি-মোডে legacy মালিকানা + concurrent burst (P2
  variant):** service-স্তরে আজীবন গণনা
  `max(বর্তমান মালিকানা, তৈরির রেকর্ড)` — আগের স্তরের
  tenant-এর জন্য এই floor ইচ্ছাকৃত। কিন্তু memory store-এর
  commit-ভেতরের পুনঃপরীক্ষা শুধু creation রেকর্ড গোনে,
  বর্তমান মালিকানা (বন্ধসহ) গোনে না। ফলে legacy বন্ধ
  মালিকানা ২টি ও ক্যাপ ৩ থাকলে ধারাবাহিক create ঠিক
  আটকায় (তৃতীয়টি হয়), কিন্তু concurrent ৫টিতে ৩টি সফল
  হয়ে মোট আজীবন দাঁড়ায় ৫ — ক্যাপ ৩ ছাড়িয়ে। PostgreSQL
  পথে এই ফাঁক নেই (`created_by` গণনা); ফাঁক শুধু
  এক-instance স্মৃতি-মোডের legacy মিশ্রণে। সংশোধনের দিক:
  commit-এর আজীবন গণনায় রেকর্ড ও বর্তমান মালিকানার
  (বন্ধসহ) বড়টি নেওয়া।
- **PostgreSQL-এ concurrent double-submit replay পায় না
  (P2 variant):** commit লেনদেনে আগের idempotency রেকর্ড
  পরীক্ষা নেই; ক্রম হলো lock → কোটা → tenant insert →
  … → requests insert। একই key+slug-এর দ্বিতীয় concurrent
  commit তাই requests-এর PK পর্যন্ত পৌঁছানোর আগেই slug
  UNIQUE-এ `SUBDOMAIN_TAKEN` পায়, আর service শুধু
  `IDEMPOTENCY_CONFLICT`-এ replay খোঁজে — ফলে বৈধ
  double-submit বিভ্রান্তিকর ত্রুটি পায়। কোটা ততক্ষণে
  পূর্ণ হলে একই কারণে `QUOTA_EXCEEDED` আসে, replay নয়।
  দ্বৈত tenant বা তথ্য-ফাঁস হয় না এবং ধারাবাহিক retry-তে
  replay ঠিকই মেলে; তবু concurrent double-submit-ই
  idempotency-র মূল ব্যবহার, আর স্মৃতি-মোডে তা ঠিক কাজ
  করে (একই key+তথ্যে দুটোই সফল, একটি tenant; ভিন্ন তথ্যে
  একটি সফল, একটি conflict)। সংশোধনের দিক: commit-এ lock
  পাওয়ার পর কোটা/insert-এর আগে নিজের রেকর্ড পরীক্ষা করে
  conflict-পথে পাঠানো, অথবা service-এ
  taken/quota/rate-limited পেলে নিজের রেকর্ড আবার পড়ে
  replay করা। শেষেরটি স্মৃতি-মোডের কিনারা-ঘটনাও বন্ধ
  করবে: attempt বাজেট ১ থাকলে concurrent double-submit-এর
  দ্বিতীয়টি এখন `CREATION_RATE_LIMITED` পায় (ধারাবাহিক
  replay অবশ্য সফল) — এটি উপরের ৭ খোলার একটি।

### P3 পুনঃযাচাই — যা বন্ধ হলো

- **Replay snapshot ও পতাকা:** সদস্যতা মুছে ও tenant
  active করে নাম/রং বদলানোর পর replay-তে বীজের পুরোনো
  নাম, রং ও `draft` status মেলে, জীবন্ত তথ্য নয়; বন্ধ
  tenant-এর সদস্য replay-তেও snapshot। সদস্য থাকলে
  জীবন্ত দৃশ্য মেলে — তা তার প্রাপ্য। প্রথম ফলে hook
  ব্যর্থতায় `auditHookDelivered: false`, replay-তে
  `null`; `attemptRecorded` ক্ষেত্রটাই আর নেই।
- **অযোগ্য slug-check:** দখল-হওয়া slug-এ অযোগ্য
  অ্যাকাউন্টের ১০ চেষ্টায় একটিও উত্তর ফাঁস হয়নি
  (৩ `ACCOUNT_NOT_ELIGIBLE`, ৭ rate-limited, attempt ৩)।
- **Attempt-log ফাঁপানো:** অযোগ্য create ১০ বার ও
  যোগ্যতা-throw ১০ বারে attempt ঠিক ৩টি করে (সীমা ৩),
  বাকি rate-limited।
- **Truthy যোগ্যতা:** `"false"`, `"true"`, `1`, `{}`,
  `[]`, `"yes"` ও async `"true"` — সাতটিতেই create ও
  slug-check `ACCOUNT_NOT_ELIGIBLE`, tenant হয়নি।
- **ক্ষেত্র-নাম প্রতিফলন:** ৫০০০ অক্ষরের ও script/newline
  ক্ষেত্র-নামে `details.field: "unknown"`, উত্তর-দেহে
  নামটি নেই।
- **`insertTenant` লিখে-throw:** ক্ষতিপূরণে tenant
  `closed`, রেকর্ড `failed`, একই key-তে সৎ ব্যর্থতা
  replay, অন্য অ্যাকাউন্টের কাছে slug দখল-হওয়া — অর্ধেক-
  তৈরি জীবন্ত tenant থাকে না।
- **displayName zero-width শ্রেণি:** ZWSP, LRM, RLM, word
  joiner, soft hyphen, FEFF আটকায়; ZWJ/ZWNJ (বৈধ বাংলা)
  চলে।
- **Migration 0006 (স্থির পাঠ, ৮/৮):** audit outbox-এ
  শুধু SELECT নীতি (append-only), settings-এ SELECT+UPDATE
  মাত্র, requests/attempts-এ নীতি নেই (fail closed), চার
  টেবিলেই RLS enable+force, `delivered_at` ও তার CHECK ও
  undelivered index, requests slug regex মূল বিধির সমান
  (৩–৪০, pattern, `--` নিষেধ), `created_by` অপরিবর্তনীয়
  trigger, down-এ trigger/function/টেবিল উল্টো ক্রমে।

### P3 — এখনো খোলা (৩)

- **Seed অনুপস্থিত থাকলে replay জীবন্ত settings দেয়:**
  `getSeed` কিছু না দিলে কোড বর্তমান settings থেকে seed
  বানিয়ে ফেরত দেয় — সাবেক সদস্য তখন নতুন displayName
  পেয়ে যায় (probe-এ প্রমাণিত)। দুই store-এর commit-এই
  seed একই এককে লেখা হয় বলে স্বাভাবিক পথে এটি ঘটে না;
  তবু fallback fail-open — seed না মিললে সৎ ব্যর্থতা
  দেওয়া উচিত, জীবন্ত তথ্য নয়।
- **`insertTenant` দ্বৈত ব্যর্থতা:** লিখে-throw-এর পর
  `findTenantById`-ও throw করলে কাঁচা ত্রুটি বেরিয়ে যায়,
  tenant `draft` অবস্থায় মালিকহীন থাকে, কোনো রেকর্ড
  থাকে না (`CREATION_NOT_FOUND`)।
- **`insertTenant` না-লিখে throw:** কাঁচা ত্রুটি (probe-এ
  DB-ধাঁচের code ও বার্তা) অপরিবর্তিতভাবে caller-এর কাছে
  যায়, ব্যর্থ রেকর্ডও লেখা হয় না। আসল স্মৃতি repo লিখতে
  ব্যর্থ হয় না এবং PostgreSQL-এ unique-সংঘর্ষ mapped,
  কিন্তু অ-unique DB ত্রুটিও একইভাবে কাঁচা বেরোয় —
  mapped `CREATION_FAILED` হওয়া উচিত।

### মূল আক্রমণের সংক্ষিপ্ত পুনঃচালনা

Mass-assignment ৮/৮ আটকেছে (`ownerAccountId`,
`createdByAccountId`, `accountId`, `role`, `status`, `id`,
`maxMembers`, JSON `__proto__` — সব `VALIDATION_ERROR`,
tenant হয়নি, prototype দূষিত হয়নি)। অ-সদস্য ও অজানা
tenant একই `TENANT_NOT_FOUND`; অন্যের key ও অজানা key
একই `CREATION_NOT_FOUND`; ভূত অভিনেতাও একই উত্তর পায়।
Idempotency: সমতুল্য ইনপুটে (slug case/trim, brandColor
বড় হাত) replay, ভিন্ন তথ্যে conflict, অন্য অ্যাকাউন্টের
একই key স্বতন্ত্র, স্মৃতি-মোডে concurrent একই key ঠিক —
খোলা শুধু উপরের PostgreSQL concurrent ও বাজেট-কিনারা
ঘটনা দুটি।

### অবশিষ্ট ঝুঁকি (৮, লিপিবদ্ধ সিদ্ধান্ত)

বহু-instance স্মৃতি-মোডে বাজেট instance-প্রতি গুণ হয়
(সীমা ২, দুই instance-এ ৪ সফল) — PostgreSQL-ই আসল পথ।
যাচাই-ব্যর্থ অনুরোধ (সংরক্ষিত slug দিয়ে create/slug-check
২০ বার) বাজেট খরচ করে না; replay ও conflict-ও করে না
(নিজের রেকর্ড মাত্র; ২০+২০ বারেও attempt বাড়েনি);
kill-switch চালু থাকলে create চেষ্টাও attempt লেখে না।
এ তিন ক্ষেত্রে host IP বালতিই প্রতিরক্ষা — wiring-এ
প্রমাণ বাকি। displayName-এ «Official» দাবি/homoglyph
এখনো গৃহীত হয় (সংরক্ষিত তালিকা ও পর্যালোচনা আলাদা
বিষয়ের)। Migration-এ `GRANT`/`REVOKE` ও retention
স্বয়ংক্রিয় মুছে ফেলা নেই — নথিতে host wiring/cleanup-এর
কাজ বলে সৎভাবে লেখা। Settings seed tenant-context
UPDATE নীতিতে বদলানো যায় — কোন ভূমিকা সেই পথে পৌঁছাতে
পারে তা service স্তর ও wiring-কে ঠেকাতে হবে, নইলে
replay snapshot-এর সততা থাকে না।

### আটকানো (সৎ) — যা প্রমাণ হয়নি

আসল PostgreSQL-এ migration প্রয়োগ, RLS আচরণ, advisory
lock-এর জীবন্ত আচরণ ও লেনদেনের প্রমাণ এই পরিবেশে নেই —
fake pool দিয়ে SQL আকার, ক্রম ও লেনদেন-সীমানা মাত্র
প্রমাণিত; উপরের PostgreSQL double-submit ফল সেই ক্রম ও
slug UNIQUE (0001) থেকেই নির্ণীত, জীবন্ত সার্ভারে চালানো
নয়। Host wiring এখনো এই স্তরের বাইরে: `POST
/api/v1/tenants` এই স্তর দিয়ে চালানো (দ্বৈত mount নয়),
route ক্রম, আসল identity থেকে `accountEligible`, RBAC
mirror, host IP হার-বালতির মিল, audit outbox পৌঁছে দেওয়া
ও `delivered_at` চিহ্ন, ভূমিকার `GRANT`, retention
cleanup। Wiring না হলে এই স্তর জীবন্ত পথে নেই — সেটিকে
পাস বলে চালানো যাবে না। গ্রাহক, আয় বা পাইলটের কোনো
দাবি এই প্রতিবেদনে নেই।

## চূড়ান্ত পুনঃপরীক্ষা

### রায়

**ফেরত (সীমিত)।** আগের দুই variant-এর সরাসরি আক্রমণ ও তিনটি
P3 এখন বন্ধ: legacy বন্ধ মালিকানা থাকলেও concurrent burst
আজীবন ক্যাপ ছাড়ায় না, PostgreSQL concurrent double-submit
replay পায়, বাজেট ১-এ একই প্রক্রিয়ার যমজ নিজেকে rate-limit
করে না, seed অনুপস্থিত থাকলে সাবেক সদস্যের replay fail-closed,
`insertTenant` throw-এর দুই রূপেই সৎ রেকর্ড ও mapped ত্রুটি
মেলে। কিন্তু একই দুই প্রতিশ্রুতির দুটি কিনারা-রূপ এখনো খোলা:
(১) স্মৃতি-মোডে legacy ও এই স্তরে তৈরি ভাড়াটে আলাদা সেট
হলে `max(বর্তমান মালিকানা, রেকর্ড)` প্রকৃত আজীবন সংখ্যার
চেয়ে কম গোনে — মালিকানা ছাড়ার পর ক্যাপ ছাড়িয়ে যাওয়া যায়;
(২) double-submit-এর যমজ service-এর quota fast-path-এ
পৌঁছানোর আগেই commit হয়ে গেলে replay-র বদলে
`QUOTA_EXCEEDED` আসে (commit-ভেতরের রেকর্ড পরীক্ষা পর্যন্ত
পৌঁছানোই হয় না)। দুটোই সীমাবদ্ধ — দ্বৈত ভাড়াটে বা তথ্য-ফাঁস
হয় না, পরপর retry-তে replay মেলে — তবু দুটোই আগের ফেরতের
প্রতিশ্রুতিরই অংশ। মডিউলের নিজের পরীক্ষা ৩৯/৩৯ পাস নিজে
চালিয়ে দেখা হয়েছে; রায় নিজের probe-এর ফলের ওপর, কোড
সম্পাদনা করা হয়নি।

### গণনা

মোট **৪০টি চেষ্টা: ৩৫ আটকানো, ৪ খোলা, ১ লিপিবদ্ধ
সিদ্ধান্ত/অবশিষ্ট ঝুঁকি** (শেষেরটি ফেরতের কারণ নয়)। খোলা
৪টির মূল কারণ দুটি (নিচে)।

| শ্রেণি | চেষ্টা | আটকানো | খোলা | অবশিষ্ট |
|---|---|---|---|---|
| Variant ১ legacy + concurrent ক্যাপ | ৬ | ৪ | ২ | ০ |
| Variant ২ PG double-submit / বাজেট-১ যমজ | ৯ | ৭ | ১ | ১ |
| P3 (seed অনুপস্থিত, `insertTenant` throw) | ১৭ | ১৭ | ০ | ০ |
| আগের P2 পুনঃচালনা (হার burst, হস্তান্তর চক্র) | ৩ | ৩ | ০ | ০ |
| মূল আক্রমণ (mass-assignment/ফাঁস/idempotency) | ৩ | ৩ | ০ | ০ |
| Double-submit timing window | ২ | ১ | ১ | ০ |

### যা বন্ধ প্রমাণিত হলো

- **Legacy concurrent ক্যাপ:** legacy বন্ধ মালিকানা ২টি ও
  ক্যাপ ৩ রেখে concurrent ৫টিতে ঠিক ১টি সফল, ৪টি
  `QUOTA_EXCEEDED`; দুই service এক store ভাগ করলেও একই ফল
  (৬টিতে ১টি); legacy ৩টি (=ক্যাপ) থাকলে ৫টিতেই quota;
  খোলা ১ + বন্ধ ১ মিশ্রণেও ঠিক ১টি।
- **PostgreSQL double-submit (fake pool, state-সহ):** দুই
  instance থেকে একই key+slug concurrent-এ দুটোই সফল, একটি
  ভাড়াটে, দ্বিতীয়টি replay; ক্যাপ ১ থাকলেও concurrent
  জোড়া replay পায়, quota নয়; একই key ভিন্ন তথ্যে একটি
  সফল ও একটি `IDEMPOTENCY_CONFLICT`; ভিন্ন অ্যাকাউন্ট একই
  slug-এ একটি সফল ও একটি `SUBDOMAIN_TAKEN`।
- **বাজেট ১-এ যমজ:** একই প্রক্রিয়ায় একই key+তথ্যের জোড়া
  দুটোই সফল, একটি ভাড়াটে, attempt মাত্র ১টি, যমজের ফলে
  `replayed: true` ও `auditHookDelivered: null`; ভিন্ন
  তথ্যের যমজে দ্বিতীয় ভাড়াটে হয় না; ব্যর্থ তৈরির যমজ একই
  ত্রুটি পায় এবং পরে retry সফল হয় (চলমান-তালিকা আটকে
  থাকে না)।
- **Seed অনুপস্থিত replay:** সাবেক সদস্যের ক্ষেত্রে tenant
  active বা closed যাই হোক, replay `CREATION_FAILED` —
  জীবন্ত displayName ফাঁস হয় না; বর্তমান সদস্য নিজের জীবন্ত
  দৃশ্য পায়; বন্ধ tenant-এর সদস্যও জীবন্ত তথ্য পায় না।
- **`insertTenant` throw-এর সব রূপ:** না-লিখে throw, লিখে
  throw, লিখে throw-এর পর `findTenantById`-ও throw — তিন
  ক্ষেত্রেই mapped `CREATION_FAILED`, কাঁচা DB বার্তা উত্তরে
  নেই, সৎ রেকর্ড (`failed`/`orphaned`) থাকে, একই key-তে
  retry সেই ব্যর্থতাই replay করে; না-লেখা ক্ষেত্রে slug
  পোড়ে না (সেরে উঠলে নতুন key-তে তৈরি সফল), লেখা ক্ষেত্রে
  slug দখল-হওয়া থাকে।
- **আগের P2 পুনঃচালনা:** slug-check সীমা ৫ রেখে concurrent
  ৬০টিতে ৫ সফল, ৫৫ rate-limited; দখল-হওয়া slug-এ create
  সীমা ৩ রেখে concurrent ৪০টিতে ৩ `SUBDOMAIN_TAKEN`, ৩৭
  rate-limited; তৈরি→alt owner→ছাড়া→বন্ধ চক্র ক্যাপ ৩ রেখে
  ৬ বার চালিয়ে ঠিক ৩টি তৈরি, বাকি `QUOTA_EXCEEDED`।
- **মূল আক্রমণ:** mass-assignment-এর ৭টি ক্ষেত্র ও
  `__proto__` সব `VALIDATION_ERROR`, ভাড়াটে হয়নি, prototype
  দূষিত হয়নি; অ-সদস্য ও অজানা tenant একই
  `TENANT_NOT_FOUND`, অন্যের key ও অজানা key একই
  `CREATION_NOT_FOUND`; সমতুল্য ইনপুটে replay, ভিন্ন তথ্যে
  conflict, অন্য অ্যাকাউন্টের একই key স্বতন্ত্র।
- **Slug timing window:** যমজের আগের-রেকর্ড পড়ার পর ও
  commit-এর আগে মূলটি commit হলেও (যোগ্যতা-পোর্টে অপেক্ষা
  করিয়ে) যমজ replay পায়, `SUBDOMAIN_TAKEN` নয়।

### খোলা — ফেরতের কারণ (২ মূল কারণ, ৪ probe)

- **Legacy আলাদা-সেটে `max()` কম গোনে (২ probe, স্মৃতি-মোড
  মাত্র):** legacy বন্ধ মালিকানা ২টি থাকা অবস্থায় এই স্তরে
  ১টি তৈরি করে মালিকানা ছেড়ে বন্ধ করলে প্রকৃত আজীবন ৩
  (=ক্যাপ), কিন্তু গণনা দাঁড়ায় `max(বর্তমান ২, রেকর্ড ১) =
  ২` — concurrent ৫টিতে আরও ১টি তৈরি হয়ে আজীবন ৪ হয়।
  Legacy খোলা ২টি ও স্তরে-তৈরি ১টি সবকটির মালিকানা ছাড়লে
  গণনা `max(০, ১) = ১` — আরও ২টি তৈরি হয়ে আজীবন ৫ হয়।
  অতিক্রম legacy সংখ্যা দিয়েই সীমাবদ্ধ (রেকর্ড-ভিত্তিক ক্যাপ
  শেষ পর্যন্ত ধরে) এবং PostgreSQL পথে এই ফাঁক নেই
  (`created_by_account_id` হুবহু গোনে); তবু আগের variant-ও
  স্মৃতি-মোডের legacy অতিক্রমই ছিল বলে একই মাপকাঠিতে এটি
  খোলা। সংশোধনের দিক: আজীবন গণনা রেকর্ড + রেকর্ডে-নেই এমন
  বর্তমান মালিকানার যোগফল করা (আলাদা-সেটের ক্ষেত্র বন্ধ
  হবে); legacy মালিকানা ছেড়ে দেওয়ার পরের অংশ repo port
  দিয়ে গোনা যায় না — হয় সৃষ্টিকর্তা-ভিত্তিক গণনার port
  যোগ করতে হবে, নয় নকশায় এই সীমাবদ্ধ অতিক্রমকে স্বীকৃত
  সীমা বলে স্পষ্ট লিখতে হবে। বর্তমান নকশা floor-এর
  প্রতিশ্রুতি দেয়, তাই নীরব অতিক্রম চলবে না।
- **Quota fast-path replay-কে আটকে দেয় (২ probe):**
  double-submit-এর দ্বিতীয়টি আগের-রেকর্ড পড়ায় কিছু না পেয়ে
  যোগ্যতা/plan পরীক্ষায় অপেক্ষা করার মধ্যে প্রথমটি commit
  হয়ে গেলে, দ্বিতীয়টির quota গণনায় যমজের ভাড়াটেই ক্যাপ
  পূর্ণ দেখায় এবং service commit-এর আগেই
  `QUOTA_EXCEEDED` ছোড়ে — commit-ভেতরের রেকর্ড পরীক্ষা ও
  replay পথে পৌঁছানো হয় না। Timing window দিয়ে সরাসরি
  প্রমাণিত (স্মৃতি-মোড, দুই instance); PostgreSQL পথেও
  একই service fast-path আগে চলে বলে পুরোনো রেকর্ড-পড়ার
  অনুকরণে একই `QUOTA_EXCEEDED` মিলেছে। Slug রূপটি বন্ধ
  (উপরে), rate-limit রূপটিও বন্ধ (বাজেট-১ যমজ), শুধু quota
  রূপটি বাকি; পরপর retry-তে replay ঠিকই মেলে এবং দ্বৈত
  ভাড়াটে হয় না। সংশোধনের দিক: `QUOTA_EXCEEDED` পেলে
  নিজের রেকর্ড আবার পড়ে replay/conflict করা — rate-limit
  পথে যেমনটি ইতিমধ্যে আছে; খোলা-কোটা ও আজীবন ক্যাপ দুটোই
  তাতে ঢাকা পড়বে।

### অবশিষ্ট ঝুঁকি (১ probe ও আগের লিপিবদ্ধ বিষয়)

বাজেট ১ থাকলে ভিন্ন instance-এর যমজ `CREATION_RATE_LIMITED`
পেতে পারে, পরপর retry-তে replay মেলে — নকশায় সৎভাবে
লেখা সীমা, probe-এ হুবহু তেমনই দেখা গেছে। বাজেট ১-এ ভিন্ন
তথ্যের যমজও প্রথমে rate-limited পায়, retry-তে conflict —
দ্বিতীয় ভাড়াটে হয় না। আগের লিপিবদ্ধ অবশিষ্ট ঝুঁকি অপরিবর্তিত:
বহু-instance স্মৃতি-মোডে বাজেট instance-প্রতি, যাচাই-ব্যর্থ
অনুরোধ বাজেটে গণনা হয় না (host IP বালতি প্রতিরক্ষা,
wiring-এ প্রমাণ বাকি), সদৃশ slug ও displayName
homoglyph/«Official» দাবি, migration-এ `GRANT` ও retention
host-এর কাজ।

### আটকানো (সৎ) — যা প্রমাণ হয়নি

আসল PostgreSQL-এ migration, RLS, advisory lock-এর জীবন্ত
আচরণ ও লেনদেনের প্রমাণ এই পরিবেশে নেই — fake pool দিয়ে
SQL আকার, ক্রম ও state-ভিত্তিক race মাত্র প্রমাণিত; quota
window-এর PostgreSQL রূপ service fast-path-এর গঠন ও
অনুকরণ থেকে নির্ণীত, জীবন্ত সার্ভারে চালানো নয়। Host
wiring এখনো এই স্তরের বাইরে: `POST /api/v1/tenants` এই
স্তর দিয়ে চালানো (দ্বৈত mount নয়), route ক্রম, আসল
identity থেকে `accountEligible`, RBAC mirror, host IP
হার-বালতির মিল, audit outbox পৌঁছে দেওয়া ও `delivered_at`
চিহ্ন, ভূমিকার `GRANT`, retention cleanup। Wiring না হলে
এই স্তর জীবন্ত পথে নেই — সেটিকে পাস বলে চালানো যাবে না।
গ্রাহক, আয় বা পাইলটের কোনো দাবি এই প্রতিবেদনে নেই।

## শেষ পুনঃপরীক্ষা

### রায়

**পাস (মডিউল স্তরে)।** আগের ফেরতের দুটি কারণ সরাসরি আবার
আক্রমণ করে বন্ধ পাওয়া গেছে: (১) legacy ও রেকর্ড-ভিত্তিক ভাড়াটে
আলাদা সেট হলেও স্মৃতি-মোডের commit-এ আজীবন গণনা রেকর্ড +
রেকর্ডহীন বর্তমান মালিকানার যোগফল বলে ক্যাপ ছাড়ানো যায় না;
(২) double-submit-এর যমজ quota fast-path-এ পৌঁছানোর আগেই মূলটি
commit হয়ে গেলেও `QUOTA_EXCEEDED`-এর বদলে রেকর্ড আবার পড়ে
replay মেলে। মূল পথের সংক্ষিপ্ত পুনঃচালনাতেও (burst হার,
হস্তান্তর ক্যাপ, mass-assignment, অ-সদস্য) কোনো ফাঁক মেলেনি।
নিচে স্বীকৃত সীমা ও আটকানো (আসল PostgreSQL/wiring) আলাদা করে
সৎভাবে লেখা — সেগুলো এই পাসের আওতার বাইরে, পাস বলে চালানো
হচ্ছে না। মডিউলের নিজের পরীক্ষা ৪১/৪১ পাস নিজে চালিয়ে দেখা
হয়েছে; রায় নিজের probe-এর ফলের ওপর, কোড সম্পাদনা করা হয়নি।

### গণনা

মোট **২২টি probe: ২০ আটকানো, ০ খোলা, ২ স্বীকৃত সীমা**
(শেষের দুটি ফেরতের কারণ নয়, নকশায় লিপিবদ্ধ)।

| শ্রেণি | probe | আটকানো | খোলা | স্বীকৃত |
|---|---|---|---|---|
| ১ legacy আলাদা-সেট আজীবন ক্যাপ | ৮ | ৬ | ০ | ২ |
| ২ quota fast-path যমজ replay | ৮ | ৮ | ০ | ০ |
| মূল পথ পুনঃচালনা | ৬ | ৬ | ০ | ০ |

### ১ — legacy আলাদা-সেট: বন্ধ

আগের দুটি খোলা probe-এর হুবহু অবস্থা আবার বানানো হয়েছে
(ক্যাপ ৩): legacy বন্ধ মালিকানা ২টি রেখে এই স্তরে ১টি তৈরি
করে মালিকানা ছেড়ে বন্ধ করার পর concurrent ৫টিতে **০ সফল,
৫ `QUOTA_EXCEEDED`** — আগে এখানে আরও ১টি তৈরি হয়ে আজীবন ৪
হতো। Legacy খোলা ২টি নিজের কাছে রেখে রেকর্ড-ভিত্তিকটি ছেড়ে
দিলেও একই ফল (৫টিতেই quota)। ধারাবাহিক create-ও আটকায়।
আশপাশের রূপ: legacy বন্ধ ২টি মাত্র থাকলে concurrent ৫টিতে
ঠিক ১টি সফল; legacy খোলা ১ + বন্ধ ১ + রেকর্ড-ভিত্তিক ১
(মালিকানা আছে) থাকলে ০টি; রেকর্ড-ভিত্তিক ৩টি তৈরি করে সব
ছেড়ে বন্ধ করলে concurrent ৩টিতেই quota — হস্তান্তরে রেকর্ড
মোছে না।

### ২ — quota fast-path যমজ: বন্ধ

Timing window সরাসরি বানানো হয়েছে: যমজ আগের-রেকর্ড পড়ায়
কিছু না পেয়ে যোগ্যতা পরীক্ষায় আটকে থাকার মধ্যে মূলটি commit
হয়ে ক্যাপ পূর্ণ করে, তারপর যমজ ছাড়া পায় (দুই service, এক
store)। আজীবন ক্যাপ ১ ও খোলা-কোটা ১ — দুই রূপেই যমজ
**replay পেয়েছে** (`replayed: true`, একটি ভাড়াটে),
`QUOTA_EXCEEDED` নয়। ভিন্ন তথ্যের যমজ একই window-তে
`IDEMPOTENCY_CONFLICT` পায়, দ্বিতীয় ভাড়াটে হয় না। মূলটি
ব্যর্থ হলে (`insertTenant` throw) যমজ সৎ `CREATION_FAILED`
replay পায়, মালিকানা ০। যমজ না থাকলে প্রকৃত quota-তে নতুন
key ঠিকই `QUOTA_EXCEEDED` পায় — ভুয়া replay হয় না। Slug
window ও বাজেট ১-এ একই-প্রক্রিয়ার যমজ আগের মতোই replay
পায় (attempt মাত্র ১টি); quota পূর্ণ অবস্থায় ধারাবাহিক
replay-ও ঠিক। এই সংশোধন service স্তরে store-নিরপেক্ষ
(`QUOTA_EXCEEDED`/`IDEMPOTENCY_CONFLICT` পেলে নিজের রেকর্ড
আবার পড়া), তাই PostgreSQL পথেও একই আচরণ প্রত্যাশিত — তবে
জীবন্ত PostgreSQL-এ চালানো নয়, নিচে আটকানো অংশে লেখা।

### মূল পথ পুনঃচালনা

Slug-check সীমা ৫ রেখে concurrent ৬০টিতে ৫ সফল, ৫৫
`CREATION_RATE_LIMITED`; দখল-হওয়া slug-এ create সীমা ৩ রেখে
concurrent ৪০টিতে ৩ `SUBDOMAIN_TAKEN`, ৩৭ rate-limited।
তৈরি→alt owner→ছাড়া→বন্ধ চক্র ক্যাপ ৩ রেখে ৬ বার চালিয়ে
ঠিক ৩টি তৈরি, বাকি ৩ বার `QUOTA_EXCEEDED`। Mass-assignment-এর
৭টি ক্ষেত্র (`ownerAccountId`, `createdByAccountId`,
`accountId`, `role`, `status`, `id`, `maxMembers`) ও JSON
`__proto__` সব `VALIDATION_ERROR`, ভাড়াটে হয়নি, prototype
দূষিত হয়নি। অ-সদস্য ও অজানা tenant একই `TENANT_NOT_FOUND`;
অন্যের key ও অজানা key একই `CREATION_NOT_FOUND`। Idempotency:
সমতুল্য ইনপুটে (slug case/trim, brandColor বড় হাত) replay,
ভিন্ন তথ্যে conflict, অন্য অ্যাকাউন্টের একই key স্বতন্ত্র।

### স্বীকৃত সীমা (২ probe, নকশায় লিপিবদ্ধ)

Legacy ভাড়াটে **পুরোপুরি হস্তান্তর করে ছেড়ে দিলে**
স্মৃতি-মোডে সেই অংশ অদৃশ্য: legacy ২টি ছেড়ে ও রেকর্ড-ভিত্তিক
১টি ছেড়ে বন্ধ করার পর concurrent ৫টিতে ২টি তৈরি হয়েছে
(প্রকৃত আজীবন ৫, ক্যাপ ৩), তারপর রেকর্ড-ভিত্তিক ক্যাপ ধরে
পরের চেষ্টা `QUOTA_EXCEEDED`। একই শ্রেণির আরেক রূপ probe-এ
দেখা গেছে: legacy মালিকানা admin-এ নামিয়ে দিলেও (সদস্য
থাকলেও) গণনায় আসে না — legacy বন্ধ ৩টি admin অবস্থায় রেখে
আরও ৩টি তৈরি হয়েছে, তারপর ক্যাপ ধরে। দুটোরই মূল এক:
স্মৃতি repo port-এ সৃষ্টিকর্তা গোনার পথ নেই। নকশায় এটি
স্বীকৃত সীমা বলে স্পষ্ট লেখা আছে এবং PostgreSQL পথে
`created_by_account_id` দিয়ে গণনা হুবহু — সেখানে এই ফাঁক
নেই। অতিক্রম legacy সংখ্যা দিয়েই সীমাবদ্ধ, সীমাহীন নয়।
আগের লিপিবদ্ধ অবশিষ্ট ঝুঁকি অপরিবর্তিত: বহু-instance
স্মৃতি-মোডে বাজেট instance-প্রতি, যাচাই-ব্যর্থ অনুরোধ বাজেটে
গণনা হয় না (host IP বালতি প্রতিরক্ষা, wiring-এ প্রমাণ বাকি),
সদৃশ slug ও displayName homoglyph/«Official» দাবি,
migration-এ `GRANT` ও retention host-এর কাজ।

### আটকানো (সৎ) — যা প্রমাণ হয়নি

আসল PostgreSQL-এ migration, RLS, advisory lock-এর জীবন্ত
আচরণ ও লেনদেনের প্রমাণ এই পরিবেশে নেই — এই পুনঃপরীক্ষার
probe স্মৃতি-মোডে চালানো; PostgreSQL রূপের ভিত্তি কোড-পাঠ
(commit-এ `created_by` গণনা, service-এর store-নিরপেক্ষ
রেকর্ড-পুনঃপড়া) ও fake pool পরীক্ষা মাত্র, জীবন্ত সার্ভারে
চালানো নয়। Host wiring এখনো এই স্তরের বাইরে: `POST
/api/v1/tenants` এই স্তর দিয়ে চালানো (দ্বৈত mount নয়),
route ক্রম, আসল identity থেকে `accountEligible`, RBAC
mirror, host IP হার-বালতির মিল, audit outbox পৌঁছে দেওয়া ও
`delivered_at` চিহ্ন, ভূমিকার `GRANT`, retention cleanup।
Wiring না হলে এই স্তর জীবন্ত পথে নেই — মডিউল স্তরের পাসকে
জীবন্ত ব্যবস্থার পাস বলে চালানো যাবে না। গ্রাহক, আয় বা
পাইলটের কোনো দাবি এই প্রতিবেদনে নেই।
