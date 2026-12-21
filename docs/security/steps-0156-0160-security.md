# ধাপ ১৫৬–১৬০ — পুনরুদ্ধার মহড়া: Security যাচাই

সরাসরি service/route স্তরে আক্রমণ-পথে পরীক্ষা (পর্দা এড়িয়ে):
**৬টি security পরীক্ষা, সব পাস** (মোট ২৬/২৬-এর মধ্যে), প্রান্তিক
পরীক্ষার মধ্যে আরও ৫টি নিরাপত্তা-সংক্রান্ত (চলমান পরিবেশের নাম,
non-isolated provision, আসল গোপন চাবি, teardown ব্যর্থতা, port
ত্রুটি-ফাঁস)।

| হুমকি | প্রমাণিত উত্তর |
|---|---|
| মহড়ার পরিবেশ দিয়ে আসল তথ্য পড়া | শুধু platform_admin চালায়, QA/Security শুধু পড়ে, member/tenant_owner 403, actor ছাড়া 401; উত্তরে টেবিলের নাম ও গণনা মাত্র, সারির তথ্য নয় |
| মহড়ার নামে চলমান তথ্য বদলানো | `drill-…` আকার বাধ্যতামূলক; production/prod/main/drill-prod-1/drill-live ও host-ঘোষিত চলমান পরিচয় — ৭টির সব প্রত্যাখ্যান, port ডাকাই হয় না; provision-এ `isolated !== true` হলে restore শুরু হয় না |
| মুছে না ফেলা মহড়া-তথ্য ফাঁস | teardown সব পথে (`finally`) চেষ্টা হয়; ব্যর্থ হলে বাকি সব পাস হলেও `teardown_failed` + `alert: true`, পাস বলা হয় না |
| ভুয়া সফল মহড়া প্রতিবেদন | body-তে status/checks/tableCounts জাল দিলেও অবস্থা check থেকে সার্ভারে হিসাব — গণনা না মিললে failed; update route নেই (PUT 405); ফেরত পাওয়া বস্তু বদলালে সংরক্ষিত রেকর্ড বদলায় না; smoke না চললে incomplete |
| যাচাই-না-পাস/চাবিসহ ব্যাকআপে মহড়া | verificationStatus পাস না হলে 409, `includesSecretKeys` হলে 409, manifest অসম্পূর্ণ হলে 409 — কোনোটিতেই মহড়া শুরু হয় না |
| আসল গোপন চাবি মহড়ায় থেকে যাওয়া | provision-এ `productionSecretsPresent` সত্য হলে restore-এর আগেই ব্যর্থ + teardown; checksum শুধু ১২ অক্ষরের prefix; port ত্রুটি-বার্তার connection string/চাবি রেকর্ডে যায় না (পরীক্ষায় প্রমাণিত) |
| ভূমিকা বদলে চেষ্টা | body-র role উপেক্ষা; member body-তে platform_admin লিখলেও 403; actor host session থেকে |
| বারবার মহড়া চালিয়ে সার্ভার ভারী করা | এক পরিবেশে একটি চলমান মহড়া (409), actor-প্রতি হার-সীমা ছাড়ালে 429 retryAfterসহ, idempotency-তে পুনঃচালনা হয় না |

## তথ্য-সীমা
প্রতিবেদনে: মহড়া/ব্যাকআপ/পরিবেশের পরিচয়, manifest-এর সারসংক্ষেপ
(সংস্করণ, টেবিল-সংখ্যা, fileCount, checksum prefix), check-এর
expected/actual গণনা ও টেবিলের নাম, teardown রেকর্ড, সময়। সারির
তথ্য, পুরো checksum, connection তথ্য, গোপন চাবি, port ত্রুটি-লেখা —
কিছুই নয়। Migration-এ দুই টেবিলেই RLS FORCE, app ভূমিকার permissive
policy নেই; `backup_artifacts` FK Coordinator বসাবে।

## সৎ সীমা / Coordinator অনুসরণীয়
আসল backup/restore port বাঁধা ও জীবন্ত মহড়া, session-actor বাঁধনসহ
shared wiring, জীবন্ত PG-তে RLS প্রমাণ, PostgreSQL store adapter,
ভাগ করা হার-সীমা, teardown-alert আসল পর্যবেক্ষণে পাঠানো — এই ধাপে
প্রমাণিত নয়। হার-সীমা ও চলমান-মহড়া তালা এখন প্রক্রিয়া-ভেতরের;
একাধিক প্রক্রিয়ায় তা ভাগ করা নয় বলে README ও নকশায় সৎভাবে লেখা
আছে।
