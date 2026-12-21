# ধাপ ৮১–৮৫ — ফাইল আপলোড: Security যাচাই

## রায়

**পাস (মডিউল স্তরে), সৎ সীমাসহ।** আক্রমণ-probe ও পরীক্ষার সব চেষ্টা
আটকেছে। খোলা সীমা লুকানো হয়নি: আসল object storage ও জীবন্ত
wiring/PostgreSQL এখনো নেই বলে production আপলোড আটকানো (503);
সেই পথ চালু হলে storage adapter-এর নিজের অনুমতি/স্বাক্ষর আবার
যাচাই লাগবে।

## পদ্ধতি ও গণনা

- কোডের আগে probe-এ ৫টি ফাঁক প্রমাণিত (নকশা ডকে): storage ছাড়া
  সাফল্য, প্রসঙ্গ-নীতি নেই, অগ্রগতি/session নেই, সম্পূর্ণতা হোস্টের
  দাবিতে, পর্দা/API চুক্তি নেই।
- QA চক্রে আরও ৩টি: `{file}` মোড়ক ভুলে যাচাই-অবস্থা null,
  সমান্তরাল start-এ cap-এড়ানো (৫/২), সমান্তরাল chunk-এ বৈধ
  আপলোড মারা — তিনটিই ঠিক করে স্থায়ী পরীক্ষা যোগ হয়েছে।
- স্বাধীন আক্রমণ-probe (repo-র বাইরে, কোড সম্পাদনা ছাড়া):
  **১৩টি চেষ্টা, ১৩টি আটকানো, ০টি খোলা।**
- পরীক্ষা: নতুন ২০/২০, বিদ্যমান files ৩০/৩০ (একসঙ্গে ৫০/৫০),
  typecheck পাস।

| আক্রমণ শ্রেণি | চেষ্টা | খোলা |
|---|---|---|
| UploadId অনুমান/ভুয়া (ছোট, traversal, fileId, শূন্য UUID) | ৪ | ০ |
| অন্য tenant/মালিকের session পড়া, chunk, cancel, complete | ৮ (পরীক্ষায়) | ০ |
| Route traversal ও DELETE পদ্ধতি | ২ | ০ |
| Body-তে tenant/owner/admin spoof | ১ (পরীক্ষায়) | ০ |
| আকার-সীমা এড়ানো (ঘোষণার বেশি, সমান্তরাল chunk, cap-এড়ানো start) | ৩ | ০ |
| ধরন-ভান (magic mismatch), checksum বদল | ২ (পরীক্ষায়) | ০ |
| Storage key traversal (`../`, absolute, `//`, `./`) | ৫ (পরীক্ষায়) | ০ |
| সম্পূর্ণের পর chunk/cancel, tenant-visibility session ভাগ | ৩ | ০ |
| `storageKey` ফাঁস (view, route, পর্দা, audit) | ৪ | ০ |
| String chunk, খালি/বড় chunk | ৩ | ০ |

## মূল সুরক্ষা (কোডে যেখানে)

- **সৎ আটকানো:** storage না থাকলে নথি তৈরির আগেই 503
  (`upload/service.js` start, `upload/storage.js` BlockedStorage)।
- **প্রসঙ্গ-সীমা:** ধরন/আকার প্রসঙ্গ অনুযায়ী, caller বাড়াতে পারে
  না (`upload/contexts.js`); নিচে বিদ্যমান allowlist/blocklist,
  double-extension, magic-byte অটল।
- **মালিকানা:** session মালিক-মাত্র, অন্যেরটা অনুপস্থিতের মতো
  (`#owned`); actor শুধু হোস্ট session থেকে (`upload/routes.js`)।
- **বাইটের প্রমাণ:** complete সংরক্ষিত বাইটের stat (আকার+SHA-256+
  header) দিয়ে, client-এর দাবিতে নয়; মিল না হলে নথি rejected ও
  বাইট remove।
- **সমান্তরাল নিরাপত্তা:** slot/idempotency/বাইট synchronous
  reserve; complete single-flight।
- **গোপনীয়তা:** `storageKey` view/route/পর্দা/audit-এ নেই; পর্দা
  defence-in-depth হিসেবে আবার ছেঁটে ফেলে (`upload/screen.js`)।
- **DB:** session টেবিলে অগ্রগতি/অবস্থা CHECK ও tenant RLS
  (ENABLE+FORCE); `storage_key` কলামই নেই।
- **যাচাই ছাড়া ব্যবহার নয়:** সম্পূর্ণ আপলোডও `usable:false` যতক্ষণ
  ৮৬–৯০ ছাড় না দেয়।

## অবশিষ্ট ঝুঁকি (সৎ)

- হোস্ট storage adapter যুক্ত হলে তার credential, presigned URL-এর
  মেয়াদ/পরিধি ও bucket নীতি আলাদা যাচাই চাইবে।
- Session স্মৃতিতে থাকে; restart-এ session হারালে নথি থাকলেও
  `UPLOAD_SESSION_LOST` সৎভাবে বলা হয় — টেকসই session টেবিল
  wiring-এর পরের ধাপ।
- হার-সীমা (rate limit) HTTP স্তরের; এখানে মালিকপ্রতি সমান্তরাল
  cap ও বিদ্যমান কোটাই সীমা।
