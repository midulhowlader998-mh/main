# ধাপ ১৫৬–১৬০ — পুনরুদ্ধার মহড়া: Architect নকশা

## পরিধি ও সীমানা
ব্যাকআপ থেকে **আলাদা পরিবেশে** তথ্য ফিরিয়ে এনে প্রমাণ করা যে পুনরুদ্ধার
সত্যিই কাজ করে — শুধু "ব্যাকআপ আছে" বলা নয়। অন্তর্ভুক্ত: আলাদা
পরিবেশে পুনরুদ্ধার, মূল টেবিলের গণনা মেলানো, মূল প্রবাহ (লগইন/মূল
পর্দা) চালিয়ে দেখা, মহড়ার প্রতিবেদন, শেষে পরিবেশ মুছে ফেলার রেকর্ড।
বাদ: চলমান তথ্যের ওপর সরাসরি পুনরুদ্ধার, মহড়ার তথ্য আসল ব্যবহারকারীর
কাছে খোলা, ব্যর্থ মহড়া লুকানো বা ভুয়া সফল প্রতিবেদন।
কাজ শুধু `apps/api/src/modules/platform/restore-drill/` ও এই বিষয়ের
তিনটি ডকে (নকশা/QA/Security)। Shared wiring, OpenAPI, PROGRESS, অন্য
বিষয়ে (ব্যাকআপ ১৫১–১৫৫সহ) হাত নয়। গ্রাহক ০, আয় ০, পাইলট ০।

## প্রমাণিত ফাঁক (কোড বদলের আগে probe, ২০২৬-১২-২১)
`restore-drills`/`restore_drills`/`drill_checks` পুরো apps/packages ও
নকশা/QA/Security ডকে খুঁজে **০টি** মিল; `modules/platform/` ডিরেক্টরিই
নেই। অর্থাৎ মহড়া চালানো, গণনা মেলানো, প্রতিবেদন, মুছে ফেলার রেকর্ড —
কিছুই ছিল না। ব্যাকআপ মডিউল (১৫১–১৫৫) সমান্তরাল বিষয়; তার
`backup_artifacts` টেবিল এই বিষয় তৈরি করে না (সংঘর্ষ এড়াতে), শুধু
port দিয়ে পড়ে।

## সিদ্ধান্ত
- **Port-ভিত্তিক, ভুয়া সফল নয়:** host দেয় `backupPort.getArtifact(id)`
  (যাচাই-পাস ব্যাকআপের manifest) ও `restorePort`
  (`provision/restore/smoke/teardown`)। কোনোটি না থাকলে
  `RESTORE_NOT_CONFIGURED` (503), মহড়ার রেকর্ডও তৈরি হয় না — আসল
  PostgreSQL/object-store পুনরুদ্ধার Coordinator ব্যাকআপ মডিউল ও
  আলাদা পরিবেশ বাঁধলেই প্রমাণিত হবে, তার আগে দাবি নয়।
- **শুধু যাচাই-পাস ব্যাকআপ:** manifest-এ `verificationStatus !==
  "passed"` হলে `BACKUP_NOT_VERIFIED` (409); টেবিল-গণনা/fileCount
  manifest-এ না থাকলে `BACKUP_MANIFEST_INCOMPLETE` (409)। গণনা আসে
  ব্যাকআপের রেকর্ড থেকে — client-এর পাঠানো গণনা/অবস্থা সম্পূর্ণ
  উপেক্ষা, প্রতিবেদনের অবস্থা সার্ভারেই check থেকে হিসাব হয়
  (ভুয়া সফল প্রতিবেদন বানানোর পথ নেই; update API-ই নেই)।
- **চলমান পরিবেশ ছোঁয়া যাবে না:** `environmentId` শুধু
  `drill-…` আকারের হতে হবে; `prod/production/live/main` জাতীয় নাম ও
  host-ঘোষিত চলমান পরিবেশের পরিচয় প্রত্যাখ্যান
  (`ENVIRONMENT_NOT_ISOLATED`, 400)। provision-এর উত্তরেও
  `isolated !== true` হলে পুনরুদ্ধার শুরুই হয় না।
- **গোপন চাবি মহড়ায় নয়:** manifest-এ `includesSecretKeys` থাকলে
  প্রত্যাখ্যান; provision-এ `productionSecretsPresent` সত্য হলে
  পুনরুদ্ধারের আগেই মহড়া ব্যর্থ ও teardown। Port-এর ত্রুটি-বার্তা
  (connection string/চাবি থাকতে পারে) কখনো উত্তরে/রেকর্ডে যায় না —
  শুধু স্থির error code।
- **Check তালিকা (সবই রেকর্ডে, একটিও লুকানো নয়):**
  `artifact_opened` (ছাপ মিললেও খুলতে/ডিক্রিপ্ট না পারলে ব্যর্থ),
  `migration_version`, `table_counts` (প্রতি টেবিল expected/actual;
  টেবিল অনুপস্থিত = আংশিক পুনরুদ্ধার, ব্যর্থ), `file_store`
  (তথ্যভাণ্ডার ফিরলেও ফাইল না ফিরলে ব্যর্থ), `smoke_flow`
  (লগইন ও মূল পর্দা; smoke port না থাকলে `blocked` — পাস নয়),
  `secret_isolation`, `teardown`।
- **অবস্থা সৎভাবে:** সব check পাস + teardown সফল হলেই `passed`;
  check ব্যর্থ হলে `failed`; smoke আটকালে `incomplete`; teardown
  ব্যর্থ হলে `teardown_failed` (অন্য সব পাস হলেও) ও `alert: true` —
  মুছে না ফেলা মহড়া-তথ্য নীরব থাকে না। শুরু হওয়া মহড়া যেভাবেই
  শেষ হোক রেকর্ড থাকে; teardown `finally`-তে সব পথে চেষ্টা হয়।
- **ভূমিকা:** `platform_admin` মহড়া চালায় ও পড়ে; `qa_engineer` ও
  `security_auditor` শুধু পড়ে (ফলাফল যাচাই/বিচ্ছিন্নতা দেখা)। অন্য
  ভূমিকা 403, actor না থাকলে 401। Actor host session থেকে; body/query-র
  ভূমিকা/ভাড়াটে উপেক্ষা। মহড়া প্ল্যাটফর্ম-স্তরের, ভাড়াটের তথ্য
  উত্তরে নেই (শুধু টেবিলের নাম ও গণনা, সারির তথ্য নয়)।
- **প্রান্তিক (১৫৯):** একই পরিবেশে একসঙ্গে দুটি মহড়া নয়
  (`DRILL_ALREADY_RUNNING`, 409); একই `idempotencyKey` দ্বিতীয়বার
  এলে আগের মহড়াই ফেরত, আবার চলে না; actor-প্রতি হার-সীমা
  (default ৫/ঘণ্টা, host বদলাতে পারে) ছাড়ালে 429 `retryAfter`সহ।
- **পর্দা (১৫৮):** pure screen-model — মহড়া তালিকা পর্দা ও মহড়ার
  ধাপ/ফলাফল পর্দা; খালি/চলমান/পাস/ব্যর্থ/teardown-ব্যর্থ/অসম্পূর্ণ/
  ত্রুটি অবস্থা আলাদা, বাংলা+ইংরেজি লেবেল দুটোই, text-label
  (রঙ-নির্ভর নয়), touch target ≥৪৪px। পর্দা নিজে সিদ্ধান্ত বানায় না।
- **API:** `POST /api/admin/restore-drills`,
  `GET /api/admin/restore-drills/{id}`, তালিকা পর্দার জন্য
  `GET /api/admin/restore-drills`।
- **Migration:** `restore_drills` + `drill_checks` (FK cascade,
  অবস্থার CHECK, `(requested_by, idempotency_key)` unique)। দুটিতেই
  RLS FORCE, app ভূমিকার permissive policy নেই (platform service
  ভূমিকা)। `backup_artifacts`-এ FK Coordinator বসাবে ব্যাকআপ
  migration-এর ক্রম ঠিক হলে — এখানে `backup_artifact_id` text+index।
  জীবন্ত PostgreSQL-এ চালানো হয়নি — স্থির পাঠই প্রমাণ।

## হুমকি ও উত্তর
| হুমকি | উত্তর |
|---|---|
| মহড়ার পরিবেশ দিয়ে আসল তথ্য পড়া | শুধু platform/QA/Security ভূমিকা পড়ে; উত্তরে গণনা মাত্র, সারির তথ্য/সংযোগ-তথ্য নয়; teardown বাধ্যতামূলক |
| মহড়ার নামে চলমান তথ্য বদলানো | `drill-…` আকার বাধ্যতামূলক, চলমান পরিবেশের নাম/পরিচয় প্রত্যাখ্যান, provision-এ `isolated` যাচাই |
| মুছে না ফেলা মহড়া-তথ্য ফাঁস | teardown সব পথে `finally`-তে; ব্যর্থ হলে `teardown_failed` + alert, পাস বলা হয় না |
| ভুয়া সফল মহড়া প্রতিবেদন | অবস্থা check থেকে সার্ভারে হিসাব; client-এর status/counts উপেক্ষা; update API নেই; smoke না চললে `incomplete` |
| যাচাই-না-পাস ব্যাকআপে মহড়া সফল দেখানো | `verificationStatus` ও manifest সম্পূর্ণতা আগেই যাচাই, না হলে 409 |
| আসল গোপন চাবি মহড়ায় থেকে যাওয়া | manifest/provision দুই জায়গায় যাচাই, পুনরুদ্ধারের আগেই থামে; port ত্রুটি-বার্তা ফাঁস হয় না |
| বারবার মহড়া চালিয়ে সার্ভার ভারী করা | এক পরিবেশে একটি চলমান মহড়া, actor হার-সীমা 429, idempotency |

## Coordinator অনুসরণীয় (এই ধাপে করা হয়নি)
Shared wiring-এ route বসানো, OpenAPI, PROGRESS; ব্যাকআপ মডিউলের
আসল `backupPort` ও আলাদা পরিবেশের আসল `restorePort` বাঁধা এবং
জীবন্ত পুনরুদ্ধার প্রমাণ; migration ক্রমে বসানো, `backup_artifacts`
FK ও জীবন্ত PG/RLS প্রমাণ; PostgreSQL store adapter (এখন in-memory
reference store, interface একই); ভাগ করা হার-সীমা; teardown-ব্যর্থ
alert আসল পর্যবেক্ষণ/সতর্কতা ব্যবস্থায় পাঠানো।
