# ধাপ ৬৬–৯০ Coordinator wiring merge — QA

রায়: **কোড-স্তর ও স্মৃতি-ভিত্তিক আসল HTTP স্তরে পাস।** আসল
PostgreSQL, আসল object storage, আসল AV scanner, মেইল/push
সরবরাহকারী — কোনোটিই প্রমাণিত নয়; আটকানো অংশ সৎভাবে নিচে
বলা হয়েছে, পাস বলে চালানো হয়নি। Push করা হয়নি।

## বিষয়ভিত্তিক মডিউল গণনা (topic দলগুলোর ফল)

| ধাপ | বিষয় | মডিউল পরীক্ষা |
|---|---|---|
| ৬৬–৭০ | অডিট খাতা | ৫৩/৫৩ |
| ৭১–৭৫ | বিজ্ঞপ্তি | ৬২/৬২ |
| ৭৬–৮০ | মেইল সৎ অবস্থা | ৭৬/৭৬ |
| ৮১–৮৫ | ফাইল আপলোড | ৫০/৫০ (storage আটকানো সৎ ৫০৩) |
| ৮৬–৯০ | ফাইল যাচাই | ৩৬/৩৬ (scanner আটকানো fail-closed) |

## Coordinator wiring — যা জীবন্ত পথে বসেছে

- **অডিট (৬৬–৭০):** পুরোনো mount বদলে audit-owned route table;
  প্রতিটি ডাকে session থেকে viewer/actorRole service-এ যায়।
  নতুন `GET /api/v1/audit/coverage` (২৬ বাধ্যতামূলক ঘটনা, অনুপস্থিত
  গুনে দেখানো হয়)। entries/entry/coverage-এ বাংলা/EN
  presentation; entries-এর default ক্রম এখন desc (`?order=asc`
  চলে)। HTTP append route নেই — অডিট প্রমাণ জাল করা যায় না।
  Platform kill-switch tenant context ছাড়াই চলে (আগে ৪০১ দিত —
  সংশোধিত)। ভাঙা/আংশিক audit store inject করলে boot ভাঙে না;
  audit route অনুরোধে সৎভাবে ব্যর্থ হয় (login উত্তর অডিটের উপর
  নির্ভর করে না)।
- **বিজ্ঞপ্তি (৭১–৭৫):** inbox cursor pagination (limit কঠোর
  ১–১০০, ভুল হলে ৪০০ — নীরব clamp নয়), `total`, `nextCursor`,
  বাংলা/EN screen, push সৎ `no_provider`। নতুন read-all
  (idempotent) ও open (মুছে যাওয়া লক্ষ্যে `action: null`,
  `targetMissing: true`)। Enqueue-এ `action` — শুধু অভ্যন্তরীণ
  path, বাইরের/forged path ৪০০। Process-queue summary-তে
  `suppressed` গণনা।
- **মেইল (৭৬–৮০):** `GET /mail/status`, `GET /mail/outbox`,
  `GET /mail/outbox/:deliveryId`, `POST /mail/requeue-no-provider`,
  `POST /mail/recover-stuck`। Platform ops পুরো scope, tenant
  admin শুধু নিজের tenant, member ৪০৩, অন্য tenant-এর delivery
  ৪০৪। সরবরাহকারী না থাকলে `no_provider` — পাঠানো হয়েছে বলে
  দাবি নয়; requeue সৎ ৫০৩। গোপন তথ্য, body, পুরো প্রাপক ঠিকানা
  বের হয় না (masked)। Route notifications মডিউলের অধীনে —
  ভুয়া "mail" মডিউল catalog গণনা ভাঙত বলে বসানো হয়নি।
- **আপলোড (৮১–৮৫):** পুরোনো metadata-only initiate বদলে
  প্রসঙ্গ-বাঁধা session: start/list/contexts/storage-status/get/
  chunks/complete/cancel (`/files/uploads` অধীনে ৮ route)।
  Storage adapter না থাকলে শুরুই ৫০৩ `STORAGE_NOT_CONFIGURED`,
  কোনো নথি/session তৈরি হয় না। সমান্তরাল start-এ active cap
  ফাঁকি বন্ধ (slot আগে সংরক্ষণ)।
- **যাচাই (৮৬–৯০):** status/revalidate/download-gate route।
  Complete-এ যাচাই enqueue + একবার process, রায় files scan
  অবস্থায় mirror (ব্যর্থ হলে `filesScanSync: failed:<code>`
  দেখানো হয়, লুকানো নয়)। Download gate কঠোর: signed link
  দেওয়ার আগে ও redeem-এর আগে (token peek, gate ব্যর্থ হলে
  download খরচ হয় না); যাচাই নথি না থাকলে ৪০৩
  `FILE_NOT_VERIFIED`; পুরোনো scanner-callback clean একা বাইটের
  অনুমতি দেয় না। **Laundering বন্ধ:** infected/quarantined রায়
  terminal — পরে clean/error callback ৪০৯
  `SCAN_RESULT_TERMINAL`; সংশোধিত ফাইল নতুন আপলোড।

## গোনা প্রমাণ (Coordinator নিজে চালিয়েছেন)

- Merge regression `apps/api/src/server/tests/steps-0066-0090-merge.test.js`:
  আসল HTTP, ২/২ পাস — অডিট coverage/viewer/hold/kill-switch,
  inbox cursor/read-all/open/forged action, মেইল scope/masking/
  ৫০৩ requeue, storage-আটকানো ৫০৩ ও নথি ০, scanner-ছাড়া
  unavailable + gate ৪০৩, clean scanner-এ cleared + link/redeem,
  infected-এ quarantine + laundering ৪০৯, legacy complete-এ
  যাচাই cleared।
- Route উপস্থিতি smoke: নতুন/বদলানো ১৯/১৯ route জীবন্ত তালিকায়,
  মোট route ১০৫১।
- Infra wiring পরীক্ষা হালনাগাদ: ৮৬ route (files ২৭, audit ১১,
  domains ২৪, language ২৪), ৭/৭ পাস।
- **পুরো রিপো `npm test`: ২৬৪০/২৬৪০ পাস, ব্যর্থ ০, skipped ০**
  (প্রথম চালানোয় ৮ ব্যর্থ — cap ফাঁকি, audit stub boot, inbox
  আকার, মডিউল গণনা — সব সংশোধন ও পুনঃচালানো)।
- `npm run typecheck`: ত্রুটি ০।
- OpenAPI পুনরুৎপাদন: **১০৫১ অপারেশন (৫৬২ আসল schema, ৪৮৯
  envelope-only), ৯০৬ path, ৪০ মডিউল, ৬৩৩০৭৩৯ byte**;
  `openapi:check` drift নেই। নতুন ১৮ অপারেশন documented
  (audit coverage ১, বিজ্ঞপ্তি ২, মেইল ৫, আপলোড ৭, যাচাই ৩)।

## আচরণ বদল (জেনে রাখা)

- `POST /files/uploads` এখন `context` বাধ্যতামূলক ও session
  আকার ফেরত দেয়। **ওয়েব ক্লায়েন্টের আপলোড ফর্ম এখনো পুরোনো
  আকার পাঠায়** (`apps/web` — shared-wiring সীমার বাইরে বলে
  বদলানো হয়নি; ফর্মে context যোগ করা পরের কাজ, নইলে ওয়েব
  আপলোড ৪২২ পাবে)।
- Audit entries default ক্রম asc → desc।
- Inbox limit clamp নয়, কঠোর যাচাই।
- যাচাই gate কঠোর: cleared না হলে link/redeem বন্ধ, legacy
  clean callback থাকলেও।

## আটকানো / প্রমাণ হয়নি (সৎ তালিকা)

- আসল object storage নেই — আপলোড বাইট কোথাও স্থায়ী হয় না;
  host adapter inject না হলে ৫০৩।
- আসল AV scanner নেই — যাচাই `unavailable`, download বন্ধ।
  Scanner ধীর হলে complete/revalidate অনুরোধ ধরে রাখতে পারে
  (worker queue এখনো নেই; timeout মডিউলে ৩০ সেকেন্ড)।
- মেইল সরবরাহকারী ও receipt webhook প্রমাণিত নয়; push/SMS
  সরবরাহকারী নেই।
- আসল PostgreSQL-এ migration/RLS/write-through প্রমাণ নেই;
  আপলোড session ও যাচাই নথি স্মৃতিতে (restart-এ হারায়)।
- মেইল recover-stuck delivery সরাসরি বদলায় — write-through
  persistence সরাসরি হয় না; restart আগে হলে আবার recover
  লাগতে পারে।
- গ্রাহক ০, আয় ০, পাইলট ০।
