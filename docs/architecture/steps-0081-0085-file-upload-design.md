# ধাপ ৮১–৮৫ — ফাইল আপলোড: Architect নকশা

## পরিধি ও সীমানা

নথি, ছবি ও অনুমোদিত ফাইল গ্রহণ, মালিক ও ভাড়াটে প্রসঙ্গসহ নথিভুক্ত
করা, অগ্রগতি ও ফল সৎভাবে দেখানো। ফাইলের ভিতরের যাচাই (ধরন/ক্ষতিকর
বিষয়/ছাড়) আলাদা বিষয় ৮৬–৯০, সমান্তরালে চলছে — এখানে শুধু
interface: সম্পূর্ণ আপলোড `completed_pending_verification` থাকে এবং
`usable` কেবল তখনই সত্য যখন বিদ্যমান `FilesService`-এর view
`downloadable` বলে (অর্থাৎ যাচাই ছাড় দিয়েছে)। এই স্তর নিজে কখনো
ফাইল ছাড়ে না।

কাজ শুধু নতুন `apps/api/src/modules/files/upload/` ও এই বিষয়ের তিনটি
ডকে। Shared wiring, OpenAPI, PROGRESS, বিদ্যমান files মডিউল ও অন্য
বিষয়ে হাত নয়; wiring-এর কাজ Coordinator-এর অনুসরণীয় তালিকায়।
গ্রাহক ০, আয় ০, পাইলট ০; ডিজিটাল-সীমা অটল। Push করা হয়নি।

বিদ্যমান ভিত্তি (আবার বানানো হয়নি): `FilesService` — allowlist/
blocklist, double-extension, magic-byte, কোটা reservation, idempotency
(SEC-17), tenant বিচ্ছিন্নতা, signed link, kill-switch, scan অবস্থার
সত্যতা, PostgreSQL adapter ও migration 0001–0004।

## প্রমাণিত ফাঁক (probe, কোড বদলের আগে)

১. **Storage ছাড়াই সাফল্য:** কোনো object storage কনফিগার না থাকলেও
`initiateUpload` সফল হয়ে `pending_upload` নথি বানাত — আটকানো অবস্থা
বলার কোনো পথই ছিল না।
২. **প্রসঙ্গ-নীতি নেই:** প্রোফাইল ছবির জায়গায় ১০০ MiB zip-ও গৃহীত
হতো; কোন কাজে কোন ধরন/আকার চলবে তা কোথাও স্থির ছিল না।
৩. **অগ্রগতি/বাতিল session নেই:** chunk, progress, cancel-session —
কোনো API-ই ছিল না; ধীর মোবাইল সংযোগে সৎ অগ্রগতি দেখানো অসম্ভব।
৪. **সম্পূর্ণতা হোস্টের দাবিতে:** `completeUpload` হোস্টের বলা আকার/
header বিশ্বাস করত; সংরক্ষিত বাইটের নিজের stat (আকার+SHA-256) দিয়ে
প্রমাণের পথ ছিল না।
৫. **পর্দা/API চুক্তি নেই:** বাংলা/ইংরেজি picker-progress view বা
upload-owned route ছিল না।

## সিদ্ধান্ত

- **প্রসঙ্গ (`upload/contexts.js`):** `profile_photo` (ছবি, ৫ MiB),
  `document` (২৫ MiB), `attachment` (২৫ MiB), `course_material`
  (১০০ MiB, per-type cap অটল), `media` (৫০ MiB)। Caller প্রসঙ্গ বেছে
  নেয়, সীমা বাড়াতে পারে না। ঘোষণা প্রসঙ্গের বিরুদ্ধে যাচাই নথি/
  storage ছোঁয়ার আগেই — প্রত্যাখ্যাত আপলোড কিছুই রেখে যায় না।
- **Storage port (`upload/storage.js`):** হোস্ট adapter দেবে
  (`status/begin/write/finalize/abort/remove`); `finalize` সংরক্ষিত
  বাইটের আসল আকার+SHA-256+header ফেরত দেবে। Adapter না থাকলে
  `BlockedStorage` — `start`-ই `503 STORAGE_NOT_CONFIGURED`, কোনো
  নথি তৈরি হয় না (**সৎ আটকানো**)। `InMemoryStorage` শুধু পরীক্ষা/
  dev; তার `status()` নিজেই `durable:false` বলে, production বলে
  চালানো যায় না। Storage key অস্বচ্ছ (tenant/fileId.ext), traversal
  segment storage স্তরেই প্রত্যাখ্যাত; ব্যবহারকারীর ফাইলের নাম কখনো
  পথ হয় না, `storageKey` API/পর্দা/audit-এ কখনো যায় না।
- **Session (`upload/service.js`):** `start → writeChunk* →
  complete|cancel`, সঙ্গে `get/listMine/sweepExpired`। অবস্থা:
  `uploading → completed_pending_verification | cancelled | failed |
  expired`। অগ্রগতি গৃহীত বাইট থেকেই (শতাংশ floor, কখনো বাড়িয়ে
  নয়)। Chunk ≤৮ MiB; ঘোষণার বেশি বাইটের chunk প্রত্যাখ্যাত ও কিছুই
  সংরক্ষিত হয় না, কিন্তু session বাঁচে (network retry বৈধ আপলোড
  মারতে পারে না) — QA চক্রে এই সিদ্ধান্ত বদলেছে, নিচে দেখুন।
  একই নামে দুই ফাইল = দুটি আলাদা আপলোড। এক মালিকের সমান্তরাল
  আপলোড ≤৫। Idempotency: একই key+ঘোষণা replay, ভিন্ন ঘোষণা
  conflict। মেয়াদ (১ ঘণ্টা) পেরোলে বাইট ফেলে নথি expired।
- **ব্যর্থতায় অসঙ্গতি নয়:** storage begin ব্যর্থ হলে নথি rollback;
  write/finalize ব্যর্থ হলে অর্ধেক বাইট discard ও নথি abort;
  magic/checksum মিল না হলে নথি `rejected` ও বাইট remove। অর্ধেক
  ফাইল কখনো usable নয়।
- **মালিকানা:** session মালিক-মাত্র ও tenant-সীমাবদ্ধ; অন্য tenant/
  মালিকের আপলোড অনুপস্থিতের মতোই (`UPLOAD_NOT_FOUND`)। Tenant-
  visibility ফাইলের session-ও ভাগ হয় না। Admin অন্যের session-এ
  লেখেন না।
- **পর্দা (`upload/screen.js`):** বাংলা/ইংরেজি picker ও progress
  view-model API-র সত্যেরই প্রতিচ্ছবি — blocked/empty/uploading/
  যাচাই-বাকি/ব্যর্থ অবস্থা, ≥44px ছোঁয়ার জায়গা, ত্রুটি-বার্তা দুই
  ভাষায় একই অর্থে।
- **API (`upload/routes.js`):** বিশুদ্ধ handler — `POST /uploads`,
  `POST /uploads/:id/chunks|complete|cancel`, `GET /uploads`,
  `GET /uploads/:id|contexts|storage-status`। Actor হোস্ট session
  থেকে; body-র tenant/owner/admin উপেক্ষিত।
- **Migration (`upload/migrations/0001_upload_sessions.sql` + down):**
  `files_upload_sessions` — অগ্রগতি/অবস্থার CHECK (সম্পূর্ণ মানে সব
  বাইট), tenant RLS (ENABLE+FORCE+policy)। বিদ্যমান `files_files`
  অক্ষত; `storage_key` কলাম নেই।

## QA/Security চক্রে পাওয়া ও ঠিক করা

১. `getFile` `{file}` মোড়কে ফেরত দেয় — প্রথম সংস্করণ সরাসরি ধরায়
যাচাই-অবস্থা null হচ্ছিল; ঠিক করা হয়েছে, পরীক্ষা ধরে রেখেছে।
২. **সমান্তরাল cap-এড়ানো:** ৫টি সমান্তরাল `start` cap ২ এড়িয়ে
যেত (session নথিভুক্ত হতো storage `begin`-এর পরে)। এখন slot ও
idempotency synchronous reserve হয় await-এর আগে।
৩. **সমান্তরাল chunk:** দুটি পূর্ণ-আকারের chunk-এর দ্বিতীয়টি বৈধ
আপলোডকে `failed` করে দিত। এখন বাইট synchronous reserve হয় এবং
অতিরিক্ত chunk শুধু প্রত্যাখ্যাত হয়, session বাঁচে। Complete-এ
single-flight guard (`UPLOAD_COMPLETING`)।

## সৎ সীমা ও Coordinator-এর অনুসরণীয়

- **আসল object storage নেই** — production-এ আপলোড সৎভাবে আটকানো
  (503) থাকবে যতক্ষণ হোস্ট adapter (S3/R2/VPS) যুক্ত না হয়।
  In-memory storage টেকসই নয়, তা বলা আছে।
- Shared wiring/OpenAPI-তে route যুক্ত করা, multipart/presigned
  transfer, session টেবিলের migration ক্রমে প্রয়োগ ও জীবন্ত
  PostgreSQL প্রমাণ — Coordinator-এর কাজ, এখানে দাবি করা হয় না।
- যাচাই (৮৬–৯০) ছাড় না দিলে সম্পূর্ণ ফাইলও usable নয় — ইচ্ছাকৃত।
