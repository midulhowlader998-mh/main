# ধাপ ৩৫৬–৩৬০ — মোবাইল শেখা: Architect নকশা

গ্রাহক ০, আয় ০, পাইলট ০। মডিউল:
`apps/api/src/modules/learning/mobile-learning/` (নতুন, বিচ্ছিন্ন;
বিদ্যমান learning মডিউল অপরিবর্তিত)। Routes factory তৈরি, shared
router/OpenAPI-তে **wired নয়** — Coordinator wiring করবেন।
মোবাইল শেখা আলাদা ছোট সংস্করণ নয়; একই শেখা, একই তথ্য, শুধু
পর্দার আকার ও সংযোগ অনুযায়ী সাজানো।

## মূল নিয়ম (ব্যর্থতা আগে)

- **ভুয়া সাফল্য নেই:** অগ্রগতি/সম্পন্ন কেবল তখনই সত্য, যখন
  বাঁধা `progressRecorder` port নিশ্চিত করে যে উৎস ব্যবস্থায় তা
  রেকর্ড হয়েছে। Client-এর দাবি, পর্দা খোলা বা queue-তে জমা —
  কোনোটাই সম্পন্ন নয়।
- **Offline sync = আসল রেকর্ড করা queue:** সংযোগহীন অবস্থায়
  জমা প্রতিটি ঘটনা সার্ভারে সারি হিসেবে থাকে
  (`applied`/`duplicate`/`conflict`/`rejected`/`pending`)।
  Recorder না বাঁধা থাকলে বা সাময়িক ব্যর্থ হলে ঘটনা `pending`
  থাকে, উত্তর তা সৎভাবে বলে; পরের sync-এ pending সারি আগে
  আবার চেষ্টা হয়। Pending কখনো applied বলে দেখানো হয় না।
- **সংঘর্ষের নিয়ম (স্থির):**
  1. একই `(tenant, learner, device, clientEventId)` আবার এলে
     আগের ফলই ফেরে (`duplicate`), দ্বিতীয়বার প্রয়োগ হয় না;
     একই চাবিতে ভিন্ন তথ্য এলে `conflict`।
  2. যন্ত্রের `clientSeq` পিছিয়ে গেলে (আগে দেখা সর্বোচ্চের
     সমান/কম, নতুন ঘটনা) `conflict: out_of_order`; ফাঁক চলবে,
     তা রেকর্ড থাকে।
  3. অবস্থান (position) পাঠপ্রতি একমুখী: রেকর্ড করা অবস্থানের
     চেয়ে কম অবস্থানের ঘটনা `conflict: stale_position`, রেকর্ড
     পিছিয়ে যায় না। দুই যন্ত্রে server-প্রাপ্তির ক্রম, কিন্তু
     অবস্থান কখনো কমে না।
  4. সম্পন্ন একবার সত্য হলে স্থায়ী; পরে `completed:false`
     এলে `conflict: already_completed`। নতুন সম্পন্নের ঘটনা
     কম অবস্থানেও গ্রহণযোগ্য (সম্পন্নই তথ্য), অবস্থান থাকে
     সর্বোচ্চটাই।
  5. Recorder অস্বীকার করলে `rejected`, ছুড়ে দিলে/না বাঁধা
     থাকলে `pending`। ব্যাচে আংশিক সাফল্য সৎ: প্রতিটি ঘটনার
     নিজের ফল ফেরে।
- **যন্ত্র-বাঁধন (token/device binding):** অগ্রগতি, sync,
  পছন্দ ও push-সাবস্ক্রিপশন কেবল বাঁধা যন্ত্র থেকে। বাঁধন হয়
  বাঁধা `deviceRegistry` port যন্ত্রের মালিকানা নিশ্চিত করলে;
  port না বাঁধা থাকলে `503 DEVICE_REGISTRY_UNAVAILABLE`, কিছুই
  তৈরি হয় না। সার্ভার একবারই binding token দেখায়, কেবল hash
  রাখে; পুনঃনিবন্ধনে token ঘোরে (পুরোনো মরে), প্রত্যাহারে
  সঙ্গে সঙ্গে মরে। ভুল token-এর চেষ্টা গণনা হয়; সীমা পেরোলে
  বাঁধন `locked`, পুনঃনিবন্ধন ছাড়া খোলে না। কোন অংশ ভুল তা
  উত্তরে বলা হয় না।
- **Push port না বাঁধা থাকলে** `503 PUSH_UNAVAILABLE`; push
  token আমাদের কাছে রাখা হয় না — port-এর দেওয়া
  `subscriptionId` কেবল থাকে, token উত্তরে/নথিতে যায় না।
- **মাধ্যমের ছোট সংস্করণ:** পাঠের media variant কেবল বাঁধা
  `lessonCatalog` port-এর দেওয়া; আমরা বানাই না। ধীর সংযোগ/
  data-saver-এ সবচেয়ে ছোট variant, দ্রুত সংযোগে standard;
  offline-এ কোনো variant বেছে দেওয়া হয় না, সৎ বার্তা থাকে।
  Catalog না বাঁধা থাকলে home/lesson `503
  LESSON_CATALOG_UNAVAILABLE` — পুরোনো cache নতুন বলে নয়।
  Variant URL কেবল `https://` হলে থাকে, নইলে বাদ।
- **ভূমিকা:** শিক্ষার্থী নিজেরটা; শিক্ষক নিজের মোবাইল হোম/পাঠ
  (শিক্ষার্থীর অগ্রগতি লিখতে পারে না); অভিভাবক কেবল যাচাই করা
  সংযোগে সন্তানের সারাংশ (শিরোনাম/অবস্থা/গণনা — মাধ্যম, queue,
  যন্ত্র, পছন্দ নয়; লেখা একদম নয়)। Admin/ops-এর প্রবেশ নেই।
  Guardian port না বাঁধা থাকলে `503 GUARDIAN_LINK_UNAVAILABLE`।
- **শিশুর তথ্য সর্বনিম্ন:** অবস্থান, যন্ত্রের মডেল/সিরিয়াল,
  যোগাযোগ, জন্মতারিখ — কোনো ক্ষেত্রই নেওয়া/রাখা হয় না।
  যন্ত্রের নাম ব্যবহারকারীর নিজের দেওয়া ছোট লেবেল মাত্র।
- Audit hook ব্যর্থ হলে বদল rollback (`503
  AUDIT_UNAVAILABLE`); recorder-কে `clientEventId` দিয়ে
  idempotent হতে হবে (port চুক্তি), যাতে rollback-এর পর
  পুনঃপাঠে দ্বৈত রেকর্ড না হয়।

## তথ্য মডেল

Schedule-এর ধারণা (`mobile_sessions`, `device_preferences`,
`lesson_media_variants`) পাশের learning বিষয়ের সঙ্গে সংঘর্ষ
এড়াতে prefix সহ: `learning_mobile_sessions`,
`learning_mobile_device_preferences`,
`learning_mobile_lesson_media_variants`, সঙ্গে offline queue-র
জন্য `learning_mobile_sync_queue`, recorder-নিশ্চিত অগ্রগতির
আয়না `learning_mobile_progress`,
`learning_mobile_push_subscriptions`, `learning_mobile_audit`,
`learning_mobile_idempotency`। প্রতিটি সারিতে `tenant_id`,
যৌগিক `(tenant_id, id)` অনন্যতা, RLS enable+force (scoped
policy Coordinator wiring-এ)। Queue ও audit append-only;
প্রত্যাহার মানে status বদল, সারি মোছা নয়। Migration আসল
PostgreSQL-এ এখনো চালানো হয়নি — সৎ আটকানো।

## API চুক্তি

Schedule-এর তিন পথ: `GET /api/learning/mobile/home`,
`GET /api/learning/lessons/{id}/mobile`,
`POST /api/learning/mobile/progress`। Architect-হালনাগাদে যোগ
(যন্ত্র-বাঁধন, offline queue, পছন্দ ও পর্দার জন্য অপরিহার্য):
`POST /api/learning/mobile/devices`,
`GET /api/learning/mobile/devices`,
`DELETE /api/learning/mobile/devices/{deviceId}`,
`PUT /api/learning/mobile/preferences`,
`POST /api/learning/mobile/sync`,
`GET /api/learning/mobile/sync/status`,
`POST /api/learning/mobile/push/subscribe`। পর্দা
`?format=screen` দিয়ে home/lesson/sync-status-এ। Binding token
`x-device-token` header-এ (GET-এ) বা body-তে (লেখায়); actor/
tenant কেবল host session থেকে, body-র role/tenant/সম্পন্ন-দাবি
whitelist-এ ফেলে দেওয়া হয়। ত্রুটি: স্থিতিশীল code + bn/en
বার্তা। একক progress: applied `201`, pending `202`, duplicate
`200`, conflict `409`।

## পর্দা

মোবাইল হোম, মোবাইল পাঠ, মোবাইল অনুশীলন, নিচের নেভিগেশন,
offline queue অবস্থা — bn/en, সৎ খালি অবস্থা, অবস্থা লেখা
হিসেবে (রঙ একা নয়), ≥44px স্পর্শ-লক্ষ্য, ভিত্তি লেখা ≥16px
(জুম ছাড়া পড়া যায়), লম্বা বাংলা শব্দে `overflow-wrap:anywhere`,
সব মান HTML-escape; token/hash/push token কখনো পর্দায় নয়।
পর্দা ঘোরালে অবস্থা হারায় না, কারণ অবস্থা সার্ভারে (অবস্থান,
queue) — পর্দা কেবল তা দেখায়। খুব ছোট পর্দা (<360px) এক
কলাম, নিচের নেভিগেশন; চওড়া পর্দায় দুই কলাম। API-র সংখ্যা আর
পর্দার সংখ্যা একই view থেকে আসে।

## আটকানো (সৎ)

Shared wiring/OpenAPI/RBAC, আসল PostgreSQL-এ migration/RLS,
আসল catalog/recorder/device-registry/push/guardian port, আসল
যন্ত্রে পর্দা ও offline আচরণ — যাচাই হয়নি। গ্রাহক ০, আয় ০,
পাইলট ০।

## Wiring অবস্থা (merge)

Shared wiring হয়েছে (`wiring-steps-0341-0365.js`, merge QA
`docs/qa/steps-0341-0365-merge-qa.md`): lessonCatalog ও
guardianLinks আসল store-এ বাঁধা, audit chain বাঁধা;
progressRecorder/deviceRegistry/pushPort আটকানো সৎ
(pending/৫০৩ — client দাবি সম্পন্ন বলে রেকর্ড হয় না)। আসল
PostgreSQL migration/RLS ও আসল যন্ত্র প্রমাণিত নয়।
