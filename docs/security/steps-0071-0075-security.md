# ধাপ ৭১–৭৫ — বিজ্ঞপ্তি: Security যাচাই

## রায়

**পাস (মডিউল স্তরে), সৎ সীমাসহ।** আক্রমণ-probe-এর সব চেষ্টা
আটকেছে। খোলা সীমা লুকানো হয়নি: (১) push/SMS সরবরাহকারী নেই
— পথ সৎভাবে আটকানো (`no_provider`), সরবরাহকারী এলে তার
webhook/receipt যাচাই সেই সংযোগের ধাপে আবার দেখতে হবে;
(২) নতুন route এখনো shared wiring-এ mount হয়নি, তাই জীবন্ত
HTTP-তে session/permission gate Coordinator-এর বসানোর পর
আবার যাচাই লাগবে; (৩) `getNotification`/`cancel` service
স্তরে actor নেয় না — tenant যাচাই wiring-এ আছে
(comms-wiring `ownNotification`), module route enqueue-এ
gate করে, কিন্তু সরাসরি service ডাকার পথ host-এর দায়িত্ব।

## পদ্ধতি ও গণনা

- কোড বদলের আগে probe-এ ৯টি ফাঁক প্রমাণিত হয়েছিল (নকশা
ডকে তালিকা: শ্রেণি জাল, preference-scope জাল, সব-পড়া
অনুপস্থিতি, limit/পৃষ্ঠা, পরে-opt-out, ইনপুট সীমাহীনতা,
view-তে গোপন ফাঁস, action অনুপস্থিতি; push সৎ ছিল)।
- বদলের পর স্বাধীন আক্রমণ-probe (repo-র বাইরে): **১৯টি
চেষ্টা, ১৯টি আটকানো, ০টি খোলা।** প্রথম চালানে ১৮/১৯ ছিল;
বাকিটা probe-এর ভুল ছিল (object literal-এ `__proto__` own
property হয় না) — JSON-আকারে আবার চালিয়ে আটকানো প্রমাণিত,
prototype pollution হয়নি।
- মডিউল পরীক্ষা ৬২/৬২ পাস (QA ডকে গণনা); তার মধ্যে
নিরাপত্তা-সংক্রান্ত নতুন পরীক্ষা: শ্রেণি জাল, পরে-opt-out,
action link, অন্যের/অন্য tenant-এর প্রবেশ, preference-scope,
view redaction, HTML escape, route spoof/gate।

| আক্রমণ শ্রেণি | চেষ্টা | খোলা |
|---|---|---|
| অন্যের/অন্য tenant-এর বিজ্ঞপ্তি পড়া, পড়া-চিহ্ন, খোলা | ৪ | ০ |
| শ্রেণি জাল করে opt-out/quiet এড়ানো | ১ | ০ |
| ক্ষতিকর action link (`javascript:`, `//host`, `data:`) | ৩ | ০ |
| vars দিয়ে pollution/আকার-আক্রমণ, priority লাফ, object id/key | ৫ | ০ |
| preference-scope জাল (separator) | ১ | ০ |
| view দিয়ে OTP/reset-link/destination ফাঁস | ১ | ০ |
| সংখ্যা ফুলিয়ে দেখানো (দ্বৈত enqueue) | ১ | ০ |
| route-এ tenant/sender/channel spoof | ১ | ০ |
| cursor জাল | ১ | ০ |
| সরবরাহকারী ছাড়া push পাঠানো বলে দেখানো | ১ | ০ |

## মূল সুরক্ষা (কোডে যেখানে)

- **শ্রেণি template-নির্ধারিত** (`service.js` enqueue):
caller-এর ভিন্ন শ্রেণি ত্রুটি; পছন্দ enqueue ও dispatch
দুই জায়গাতেই যাচাই, security শ্রেণি opt-out এড়ালেও
kill-switch এড়ায় না।
- **Tenant/ব্যবহারকারী সীমানা:** তালিকা, সংখ্যা, পড়া,
সব-পড়া, খোলা — সবই tenant+user (own-invite-এর সংকীর্ণ
ব্যতিক্রম আগের মতোই, template system-only); অন্যের id
`NOT_FOUND`। Preference scope JSON `[tenantId,userId]`।
- **Action শুধু ভিতরের পথ** (`validation.js` + migration
0006 check): scheme/`//host`/backslash/space আটকানো; মুছে-
যাওয়া বিষয়ে action সরে সৎ বার্তা, মৃত/জাল link অনুসরণ
হয় না।
- **গোপন ফাঁস বন্ধ:** view-তে গোপন var ও security rendered
পাঠ্য redacted, destination masked; পর্দার HTML রূপ escaped
(`presentation.js`), কাঁচা subject/body শুধু text পৃষ্ঠের।
- **আকার/অপব্যবহার সীমা:** vars/id/key/priority/schedule/
destination/limit সব সীমিত ও যাচাই করা; দ্বৈত ঘটনা
idempotency+dedupe-তে একটাই, সংখ্যা ও তালিকা একই উৎস
থেকে — ফুলিয়ে দেখানোর পথ নেই।
- **সৎ delivery:** সরবরাহকারী ছাড়া `no_provider`, provider
গ্রহণ `sent`, `delivered` শুধু মিলে-যাওয়া receipt-এ —
আগের state machine ও SQL check অটল; এই ধাপে কোনো ভুয়া
সাফল্যের পথ যোগ হয়নি।
