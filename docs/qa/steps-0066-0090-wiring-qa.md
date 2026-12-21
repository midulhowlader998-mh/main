# ধাপ ৬৬–৯০ wiring সংযোগ — QA প্রতিবেদন

পরিধি: coordinator-এর বসানো পাঁচটি wiring জীবন্ত পথে যাচাই —
(১) অডিট (coverageসহ ১১ route, viewer/actorRole),
(২) বিজ্ঞপ্তি (inbox cursor বদলি, read-all, open, enqueue action),
(৩) মেইল (status/outbox/detail/requeue/recover),
(৪) ফাইল আপলোড (৮ route, storage ছাড়া সৎ ৫০৩),
(৫) ফাইল যাচাই (৩ route + links/redeem-এ download-gate,
scanner ছাড়া fail-closed)।
QA কোনো কোড বদলায়নি; এই প্রতিবেদনই একমাত্র লেখা ফাইল।
পুরো রিপো test চালানো হয়নি (coordinator চালিয়েছেন ২৬৪০/২৬৪০)।

গ্রাহক ০, আয় ০, পাইলট ০। সব probe in-memory mode-এ আসল
`createWiredApp` বুট করে আসল HTTP-তে চালানো; আসল PostgreSQL,
object storage, AV scanner, মেইল/push সরবরাহকারী — কোনোটিই
এখানে প্রমাণিত নয়, আটকানো অবস্থা সৎ কিনা সেটাই যাচাই হয়েছে।

## রায়: পাস নয় — Architect-এর কাছে ফেরত (P1 ০, P2 ২, P3 ৩)

মূল প্রবাহ, anon ৪০১, member ৪০৩, cross-tenant বিচ্ছিন্নতা,
সৎ আটকানো অবস্থা (no_provider/storage/scanner) ও OpenAPI —
সবই পাস। কিন্তু দুটি P2 আছে; প্রথমটি যাচাই-ব্যবস্থার
অখণ্ডতা নষ্ট করে, দ্বিতীয়টি ওয়েব আপলোড জীবন্ত পথে ভাঙা রাখে।

### P2-১ — ভুল sha দিয়ে download-gate ডাকলেই cleared ফাইল স্থায়ীভাবে আটকে যায়

`GET /api/v1/files/:id/verification/download-gate?sha256=…`
ব্যবহারকারীর দেওয়া sha-কেই "বর্তমান বাইটের hash" ধরে
`assertUsable`-এ পাঠায়, আর অমিল হলে service যাচাই নথিকে
`unavailable/content_changed` করে **ধরে রাখা বাইটও ফেলে দেয়**
(`modules/files/verification/service.js` assertUsable)।
জীবন্ত প্রমাণ (clean scanner, cleared ফাইল):

- সঠিক sha-তে gate → ২০০; ভুল sha (`000…0`) → ৪০৩
  `FILE_NOT_VERIFIED` (অস্বীকার ঠিক আছে)।
- তারপর status → `unavailable`, `reason: content_changed`,
  `canDownload: false` — অথচ বাইট একটুও বদলায়নি।
- `POST …/links` → ৪০৩ `FILE_NOT_VERIFIED`।
- `POST …/verification/revalidate` → ৪০৯
  `CONTENT_BYTES_REQUIRED` (বাইট ফেলে দেওয়া হয়েছে), যদিও
  status-এ `canRevalidate: true` দেখায় — ফাইলটি আর কখনো
  cleared হতে পারবে না, নতুন আপলোড ছাড়া উপায় নেই।

অর্থাৎ tenant-এর যেকোনো সদস্য যার ফাইলটি দেখার অধিকার আছে,
একটি GET অনুরোধেই অন্যের cleared ফাইল স্থায়ীভাবে অচল করতে
পারে (fail-closed দিকে, তাই P1 নয়; কিন্তু অখণ্ডতা/প্রাপ্যতার
ক্ষতি বাস্তব)। Wiring-এর নিজের নকশা-মন্তব্যই বলে
currentSha256 "never from the client" — HTTP route সেই নিয়ম
ভাঙছে। ঠিক করার দিক: gate route হয় client sha নেবে না
(server-নথির hash ব্যবহার করবে), নয়তো অমিলে নথি বদলাবে না —
শুধু ৪০৩ দেবে; বাইট-বদলের সিদ্ধান্ত শুধু host-পর্যবেক্ষিত
hash থেকেই আসবে।

### P2-২ — ওয়েব আপলোড ফর্ম এখনো পুরোনো আকার পাঠায়, জীবন্ত ৪২২

নতুন start route-এ `context` বাধ্যতামূলক, কিন্তু ওয়েব
ক্লায়েন্টের ফর্মে (`apps/web/src/remaining-pages.js`
`files-upload`: filename/contentType/sizeBytes/sha256/visibility)
context ক্ষেত্রই নেই, আর `filesInitiateUpload` সেই আকারই
পাঠায়। জীবন্ত প্রমাণ: ফর্মের আকারে
`POST /api/v1/files/uploads` → **৪২২ `UPLOAD_CONTEXT_INVALID`**।
Coordinator merge প্রতিবেদনে এটি জানানো ছিল, তবু wiring
"জীবন্ত পথে বসেছে" বলতে গেলে ওয়েব থেকে আপলোড শুরুই হয় না —
ফর্মে context যোগ না হওয়া পর্যন্ত এই অংশ অসম্পূর্ণ।

### P3 — তিনটি কঠোরকরণ/অসঙ্গতি

- **বিজ্ঞপ্তি action path-এ dot-segment:** `/courses/../admin`
  enqueue গৃহীত (২০১) ও সংরক্ষিত হয়; বাইরের/forged path
  (`//evil…`, `https://…`, `javascript:…`, backslash, relative)
  সব ৪০০-এ আটকায়। এটি অভ্যন্তরীণ পথেই থাকে এবং enqueue-কারী
  সরাসরি `/admin`-ও দিতে পারে, তাই অধিকার-বৃদ্ধি নয়; তবু
  normalize করে বা dot-segment বাতিল করে সংরক্ষণ করা উচিত।
- **Inbox `total` অর্থ বদলায়:** প্রথম পৃষ্ঠায় total = মোট
  (যেমন ৪), cursor-এর পরের পৃষ্ঠায় total = বাকি (২) —
  `#page`-এ total cursor-পরবর্তী তালিকার দৈর্ঘ্য। ক্লায়েন্ট
  "মোট Nটি" দেখালে সংখ্যা লাফাবে; হয় অর্থ স্থির করা, নয়তো
  নাম বদলে `remaining` করা।
- **Scanner-ছাড়া অবস্থায় double-complete ৫০৩:** প্রথম
  complete ২০০ (`unavailable`), একই upload-এ আবার complete →
  ৫০৩ `UPLOAD_TRANSFER_NOT_CONFIGURED`; scanner থাকলে দ্বিতীয়
  complete ২০০ deduplicated। Retry-তে বিভ্রান্তিকর ত্রুটি;
  দুই অবস্থাতেই একই idempotent উত্তর হওয়া উচিত।

## যা পাস করেছে (গোনা প্রমাণ)

নিজে লেখা জীবন্ত HTTP probe (repo-র বাইরে `/tmp`-তে), তিনটি
app বিন্যাসে (storage/scanner/সরবরাহকারী ছাড়া; storage আছে
scanner নেই; storage + toggle scanner): **মূল probe ১৭৩
check-এর ১৬৯ পাস, ৪ ব্যর্থ** — ব্যর্থ ৪টির ২টি উপরের P2-১-এর
একই ঘটনা, ১টি QA-র নিজের ভুল প্রত্যাশা (inbox page-2-তে
পড়া invite-বিজ্ঞপ্তিও থাকে; আলাদা focused probe-এ cursor
disjoint ও সঠিক প্রমাণিত, শুধু `total` অর্থের P3 থাকে),
১টি নকশা অনুযায়ী আচরণ (redeem default cap ৫; `maxDownloads:1`
দিলে দ্বিতীয় redeem ৪০৩ `LINK_DOWNLOAD_LIMIT` — focused
probe-এ প্রমাণিত)।

### অডিট (৬৬–৭০) — ১১/১১ route

- anon: ১১ route-এর সবকটিতেই ৪০১। member: ১১টিতেই ৪০৩।
- manager entries → ২০০, বাংলা/EN presentation, default ক্রম
  desc, `?order=asc` কাজ করে; entry by seq → ২০০+presentation;
  অনুপস্থিত seq → ৪০৪; head/verify → ২০০।
- coverage (owner) → ২০০, `totalMandatory: 26`, অনুপস্থিত
  ঘটনা গুনে দেখানো, presentation আছে।
- Cross-tenant: অন্য tenant-এর manager শুধু নিজের tenant-এর
  entries দেখে; query-তে forged `tenantId` উপেক্ষিত।
- export: manager ৪০৩, owner ২০০। HTTP append route নেই
  (৪০৪/৪০৫) — অডিট প্রমাণ জাল করা যায় না।
- legal-hold: manager ৪০৩ (body-তে forged actorRole/viewer
  দিলেও ৪০৩ — viewer/actorRole session থেকেই আসে), owner
  hold/release ২০০। retention: manager ৪০৩, owner গৃহীত।
- kill-switch: tenant owner GET ৪০৩; platform ops tenant
  context ছাড়াই GET/POST ২০০, বন্ধ করে আবার চালু করা গেছে।

### বিজ্ঞপ্তি (৭১–৭৫)

- anon: inbox/read-all/open/enqueue সব ৪০১।
- Enqueue actionসহ ২০১ (৩টি); forged action ৫ ধরন
  (`//evil…`, `https://…`, `javascript:…`, backslash,
  relative) সব ৪০০।
- Inbox cursor: limit=২ পৃষ্ঠা ১-এ ২টি, unreadCount ঠিক,
  nextCursor আছে, push সৎ `no_provider`; পৃষ্ঠা ২ disjoint
  (focused probe); `limit=0/101/abc` ও forged cursor → ৪০০
  (নীরব clamp নয়)।
- Open: অন্য ব্যবহারকারীর বিজ্ঞপ্তি ৪০৩/৪০৪; নিজেরটা ২০০,
  অভ্যন্তরীণ action ফেরত, unread কমে; অনুপস্থিত id ৪০৪।
- Read-all: বাকি সব marked, দ্বিতীয়বার marked ০ (idempotent)।
- Process-queue: member ৪০৩; ops ২০০, summary-তে
  `suppressed` গণনা আছে।

### মেইল (৭৬–৮০) — ৫/৫ route

- anon ৫টিতেই ৪০১; member ৫টিতেই ৪০৩।
- Manager status → scope `tenant`, provider `not_configured`,
  `no_provider` গণনা ≥১, `sent: 0` — পাঠানোর ভুয়া দাবি নেই।
- Outbox (manager) → শুধু নিজের tenant (total ১); OTP কোড,
  পুরো প্রাপক ঠিকানা, অন্য tenant-এর তথ্য — কিছুই বের হয়নি
  (masked)। Detail নিজের tenant ২০০ masked; cross-tenant ৪০৪।
- Ops status scope `platform`, outbox-এ দুই tenant-ই (total ২)।
- Requeue: manager ৪০৩; ops সৎ ৫০৩ `NO_PROVIDER`।
  Recover-stuck: manager ৪০৩; ops ২০০, `sent: 0`।

### ফাইল আপলোড (৮১–৮৫) — ৮/৮ route

- Storage ছাড়া: start → ৫০৩ `STORAGE_NOT_CONFIGURED`, পরে
  uploads count ০ ও files total ০ (কোনো নথি/session তৈরি
  হয়নি); contexts ২০০ (attachment তালিকায়); storage-status
  সৎ not-configured; অনুপস্থিত upload-এ get/chunks/complete/
  cancel সব ৪০৪; anon start/list/contexts/storage-status ৪০১।
- Storageসহ: start ২০১ session আকার; cross-tenant
  get/chunks/cancel সব অস্বীকৃত (৪০৩/৪০৪); নিজের get/chunk/
  complete ২০০; cancel ২০০, cancel-এর পর chunk বাতিল;
  list-এ নিজের session; storage-status configured।
- Context ছাড়া (ওয়েব ফর্মের আকার) → ৪২২
  `UPLOAD_CONTEXT_INVALID` — উপরের P2-২।

### ফাইল যাচাই (৮৬–৯০) — ৩ route + gate

- anon: status/revalidate/download-gate ৪০১; অনুপস্থিত ফাইলে
  status ৪০৩/৪০৪।
- Scanner ছাড়া: complete-এ verification `unavailable` /
  `scanner_not_configured` / `canDownload: false`; status
  unavailable; cross-tenant status অস্বীকৃত; download-gate
  ৪০৩; links ৪০৩; revalidate-এ cleared দাবি নেই (সৎ
  unavailable)।
- Clean scanner: complete `cleared`; সঠিক sha-তে gate ২০০;
  links ২০১; redeem ২০০; cap ১ হলে দ্বিতীয় redeem ৪০৩;
  forged token বাতিল; ভুল-স্বাক্ষরের scan-callback বাতিল।
- Quarantine-এর পর আগের token redeem gate-এ আটকায়;
  infected-এর পর clean callback ৪০৯ `SCAN_RESULT_TERMINAL`
  (laundering বন্ধ); terminal revalidate ৪০৯।
- Infected scanner: complete `blocked/infected`, links ৪০৩।
- ব্যতিক্রম শুধু P2-১: ভুল sha-র gate-ডাক cleared নথি ধ্বংস করে।

### OpenAPI

`docs/api/openapi.json`: ৯০৬ path, ১০৫১ operation
(coordinator-এর গণনার সঙ্গে মিলেছে)। যাচাই করা ৩৩টি
operation (অডিট ১১, বিজ্ঞপ্তি ৪, মেইল ৫, আপলোড ৮, যাচাই ৩,
links+redeem ২) — **৩৩/৩৩ উপস্থিত**।

## পর্যবেক্ষণ (পরিধির বাইরে)

Probe চলাকালে পরের চক্রের (ধাপ ৯১+) wallet কাজ অর্ধেক
অবস্থায় থাকায় কিছুক্ষণ `createWiredApp` বুটই হচ্ছিল না
(`money-wiring: no permission gate mapped for GET
/api/v1/wallet/ledger-history`); পরে বুট ঠিক হয়েছে এবং
পুরো probe সেই অবস্থায় চালানো। এটি ৬৬–৯০-এর ত্রুটি নয়,
তবে সমান্তরাল কাজে shared tree-তে অর্ধেক wiring থাকলে
অন্য দলের যাচাই আটকে যায় — coordinator-এর নজরে রাখার মতো।

## সৎ সীমা

সবকিছু in-memory; আসল PostgreSQL, object storage, AV
scanner, মেইল/push সরবরাহকারী জীবন্ত প্রমাণিত নয় — সার্ভার
সেই অবস্থাগুলো সৎভাবে বলছে কিনা, সেটাই এখানে প্রমাণিত।
Push করা হয়নি। গ্রাহক ০, আয় ০, পাইলট ০।
