# ধাপ ৭১–৭৫ — বিজ্ঞপ্তি: Architect নকশা

## পরিধি ও সীমানা

ব্যবহারকারীর জন্য প্রাসঙ্গিক ঘটনার বিজ্ঞপ্তি, অপঠিত সংখ্যা, পড়া
চিহ্নিত করা, পছন্দ (কোন ধরন/মাধ্যম পাবেন) — সামাজিক ফিড নয়।
বাইরের push/SMS সরবরাহকারী যুক্ত করা এখানে নয়: সরবরাহকারী না
থাকলে সেই পথ সৎভাবে `no_provider` আটকানো, ভুয়া পাঠানো নয়
(আটকানো সৎ অবস্থা)। কাজ শুধু
`apps/api/src/modules/notifications/` ও এই বিষয়ের তিনটি ডকে।
Shared wiring, OpenAPI, PROGRESS ও অন্য বিষয়ে হাত নয়; wiring-এ
যা লাগবে তা Coordinator-এর অনুসরণীয় তালিকায়। গ্রাহক ০, আয় ০,
পাইলট ০; ডিজিটাল-সীমা অটল।

বিদ্যমান মডিউল ইতিমধ্যে শক্ত: BN/EN template (placeholder parity,
strict render, HTML escape), পছন্দ + quiet hours, dedupe/
idempotency (SEC-17 tenant+principal scope), retry/backoff,
kill-switch, সৎ delivery state machine (`sent` ≠ `delivered`,
receipt ছাড়া delivered নয়, provider ছাড়া `no_provider`),
inbox + own-invite ব্যতিক্রম, PostgreSQL adapter ও migration
০০০১–০০০৪, মেইল সরবরাহকারী (পাশের বিষয়)। এগুলো আবার বানানো
হয় না; নিচের প্রমাণিত ফাঁকগুলো বন্ধ হয়।

## প্রমাণিত ফাঁক (probe চালিয়ে, কোড বদলের আগে)

১. **শ্রেণি জাল:** caller `category:"security"` দিলে
learning বিজ্ঞপ্তি opt-out ও quiet hours এড়িয়ে `queued` হতো
(probe ১)। শ্রেণি template-এর, caller-এর নয়।
২. **পছন্দ-scope জাল:** preference key ছিল
`${tenantId}:${userId}` — tenant `a:b`/user `c`-এর পছন্দ
tenant `a`/user `b:c` পড়তে পারত (probe ২)।
৩. **সব-পড়া নেই:** `markAllRead` ছিল না; দ্বৈত চাপের আচরণ
অনির্ধারিত (probe ৩)।
৪. **তালিকা/সংখ্যা:** `limit` যাচাইহীন (`-1` দিলে ৫টি,
`1e9` দিলে সব, `"abc"` দিলে ০ — probe ৪), cursor/পৃষ্ঠা ভাগ
নেই, একই মিলিসেকেন্ডে ক্রম অনিশ্চিত।
৫. **পরে opt-out:** enqueue-এর পর opt-out করলেও dispatch
পৌঁছে দিত (probe ৫) — পছন্দ শুধু enqueue-এ মানা হতো।
৬. **ইনপুট সীমাহীন:** vars string দিলে কাঁচা `TypeError`,
১ লক্ষ অক্ষরের var, nested var, object tenantId — সব চলত
(probe ৬); priority ২³¹, idempotency key object-ও চলত।
৭. **View-তে গোপন ফাঁস:** `getNotification` view-তে OTP code,
প্রাপকের email/phone/push token কাঁচা ফিরত (probe ৭) —
প্রেরক/moderator পর্দায় যাওয়ার পথ।
৮. **বিষয়ের সংযোগ নেই:** action/target ক্ষেত্রই ছিল না
(probe ৮); মুছে-যাওয়া বিষয়ে চাপ দিলে কী দেখাবে অনির্ধারিত,
আর মুক্ত link দিলে `javascript:`/বাইরের host-এর ঝুঁকি।
৯. **Push সৎ ছিল** (probe ১০: `no_provider`, sent ০) — এটা
অটল রাখতে হবে, বাংলা/ইংরেজি সৎ বার্তাসহ।

## সিদ্ধান্ত

- **শ্রেণি template-নির্ধারিত।** caller ভিন্ন শ্রেণি দিলে
`INVALID_REQUEST` (নীরব উপেক্ষা নয়)। Security শ্রেণি opt-out/
quiet এড়ায়, kill-switch এড়ায় না — আগের নিয়ম অটল।
- **পছন্দ dispatch-এ আবার যাচাই।** queued/scheduled/quiet-held
অবস্থায় opt-out করলে delivery `suppressed` (কারণসহ), পৌঁছায়
না। Summary আকার বদলানো হয়নি (shared wiring/OpenAPI চুক্তি);
suppressed গণনা `stats().byStatus`-এ।
- **একই উৎস থেকে তালিকা ও সংখ্যা।** `listInboxPage`/
`listOwnInboxPage` → `{items,total,unreadCount,nextCursor}`;
limit ১–১০০ (বাইরে হলে ত্রুটি, নীরব clamp নয়), opaque cursor
(base64url `[createdAt,deliveryId]`), জাল/অন্যের cursor =
`INVALID_CURSOR`। ক্রম: নতুন আগে, একই সময়ে insertion ক্রম।
`listInbox`/`listOwnInbox` আগের আকারেই items দেয়।
- **সব-পড়া idempotent।** `markAllRead`/`markAllOwnRead` →
`{marked,unreadCount}`; দ্বিতীয় চাপে `marked:0`।
- **Action শুধু ভিতরের পথ।** `action:{type,id?,path}`, path
অবশ্যই `/...`, `//host`/scheme/backslash/space নয়।
`openOwnNotification(userId,id,{tenantId,targetExists})` পড়া
চিহ্নিত করে; বিষয় মুছে গেলে `action:null,targetMissing:true`
— সৎ বার্তা, মৃত link নয়, বিজ্ঞপ্তিও লুকানো নয়। অন্যের/
অন্য tenant-এর id = `NOT_FOUND` (আছে কিনা বোঝা যায় না)।
- **ইনপুট সীমা (`validation.js`):** vars সমতল scalar, ≤২০টি,
মান ≤২০০০ অক্ষর, অনিরাপদ key নয়; id/key সীমিত string;
priority [-১০০,১০০]; schedule ≤৩৬৬ দিন; destination সীমিত;
`processQueue` limit ১–১০০০।
- **View redaction:** বাইরে যাওয়া view-তে গোপন var
(code/otp/token/link…) `[redacted]`, security template-এর
rendered body/sms/pushBody-ও redacted, email/phone masked,
push token লুকানো। সংরক্ষিত record অপরিবর্তিত, dispatch
আসল record-ই ব্যবহার করে।
- **পর্দা স্তর (`presentation.js`):** BN/EN label একই key,
খালি অবস্থার সৎ বার্তা, badge ০-তে লুকানো/৯৯-এর বেশি `99+`,
subject/body-র escaped HTML রূপ, push `no_provider`-এর সৎ
বার্তা। ওয়েব/মোবাইল পর্দা shared — Coordinator বসাবেন।
- **Routes (`routes.js`, module-owned, এখনো mount হয়নি):**
inbox page, read-all, read, open, preferences, enqueue
(in_app-only, sender session থেকে, tenant_invite system-only,
body-র tenant/sender/category/channel/destination পড়া হয় না)।
- **DB:** migration `0006` (0005 পাশের মেইল বিষয়ের) — action
jsonb + ভিতরের-পথ check, priority/vars সীমা, read_at শুধু
delivered-এ, unread partial index; down উল্টো। PG store:
action সংরক্ষণ, `markAllRead`, preference JSON scope।
- **আটকানো সৎ:** push/SMS সরবরাহকারী নেই — `no_provider`-ই
থাকবে, requeue পথ আগের মতো। জীবন্ত PostgreSQL/HTTP-তে নতুন
পথ প্রমাণিত নয় (recording fake pool + module routes)।

## Coordinator-এর অনুসরণীয়

১. `routes.js` mount করা অথবা comms-wiring-এ inbox cursor/
read-all/open পথ তোলা + OpenAPI হালনাগাদ (summary-তে
`suppressed` ক্ষেত্র যোগের সিদ্ধান্তসহ)।
২. ওয়েব/মোবাইল ঘণ্টা-চিহ্ন ও বিজ্ঞপ্তি পর্দায়
`presentation.js`-এর label/badge/খালি-অবস্থা বসানো,
`targetExists` host-এর অস্তিত্ব-যাচাই দিয়ে জোড়া।
৩. migration 0006 জীবন্ত PostgreSQL-এ প্রয়োগ ও প্রমাণ
(মেইল বিষয়ের 0005-এর পরে ক্রম মিলিয়ে)।
৪. push সরবরাহকারী (FCM/APNs) এলে তবেই push পাঠানো; ততদিন
`no_provider` সৎ অবস্থা পর্দায় দেখানো।
