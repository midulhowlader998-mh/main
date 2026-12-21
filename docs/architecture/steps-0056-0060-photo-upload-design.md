# ধাপ ৫৬–৬০ — ছবি আপলোড (প্রোফাইল ছবি): Architect নকশা

## পরিধি ও সীমানা

প্রোফাইল ছবি বাছাই/আপলোড, ধরন ও আকার যাচাই, অতিরিক্ত তথ্য (EXIF/অবস্থান)
পরিষ্কার, ছোট সংস্করণ (variant) তৈরি, সব পর্দায় একই ছবি, ছবি না থাকলে
আদ্যক্ষর — এই বিষয়ের কাজ। সাধারণ ফাইল আপলোড আলাদা বিষয় (`files`
মডিউল, ইতিমধ্যে আছে); এখানে শুধু avatar-বিশেষ পথ, ছবি ছাড়া অন্য কিছু
গ্রহণযোগ্য নয়।

কর্মক্ষেত্র (disjoint, শুধু এই ফাইলগুলো): নতুন
`apps/api/src/modules/avatars/` (`errors/types/image/validation/store/
service/routes/index`, `migrations/0001_*`, পরীক্ষা, README) এবং এই
নকশা + QA + Security নথি। Shared wiring, OpenAPI, PROGRESS, identity-র
`avatarUrl` ক্ষেত্র — কোনোটিতেই হাত নয়; Coordinator wiring-এ
`avatarUrl`-কে এই মডিউলের প্রকাশিত variant URL-এর সঙ্গে বাঁধবেন।

## প্রমাণিত ফাঁক (বিদ্যমান কোড পড়ে)

1. identity-তে শুধু `avatarUrl` (https URL যাচাই) আছে — আপলোডের কোনো
   পথ নেই; বাইরের যেকোনো https ছবির URL বসানো যায়, EXIF/আকার/ধরন
   যাচাইয়ের প্রশ্নই ওঠে না।
2. `files` মডিউল সাধারণ আপলোডের metadata/scan/signed-link সামলায়,
   কিন্তু ছবির গঠন (মাত্রা, EXIF, polyglot, animation) যাচাই করে না,
   variant বানায় না, প্রোফাইলে সংযোগও করে না।
3. স্থায়ী object storage সরবরাহকারী নেই (`.env.example`/wiring-এ
   storage provider অনুপস্থিত; `files` নিজেই বলে bytes host-এর)।
   ছবি প্রক্রিয়াকরণের (decode/resize/rotate) লাইব্রেরিও নেই —
   repo-তে একমাত্র runtime dependency `pg`।

## সিদ্ধান্ত

### গ্রহণযোগ্য ধরন ও সীমা

- শুধু **JPEG, PNG, WebP** — byte-স্তরে গঠন যাচাই করে। GIF (animation/
  polyglot), SVG (script/XSS), HEIC/AVIF/BMP/TIFF (decoder নেই) সৎভাবে
  প্রত্যাখ্যান, কারণসহ। ফাইলের নাম/extension বিশ্বাস করা হয় না;
  ঘোষিত content-type থাকলে sniff করা ধরনের সঙ্গে মিলতে হবে।
- সর্বোচ্চ **5 MiB**, প্রতিটি বাহু **32–8000 px**, মোট **≤25 megapixel**
  (decompression bomb-এর বিরুদ্ধে decode-এর আগেই মাত্রা-ভিত্তিক বাধা)।
- Polyglot আটকানো: JPEG EOI / PNG IEND / WebP RIFF-আকারের পরে অতিরিক্ত
  byte থাকলেই প্রত্যাখ্যান। PNG chunk CRC যাচাই; APNG (`acTL`) ও
  animated WebP (`ANIM/ANMF`) প্রত্যাখ্যান। কাঠামো অসম্পূর্ণ (truncated)
  হলে প্রত্যাখ্যান — header মিললেই ছবি ধরা হয় না।

### EXIF / অতিরিক্ত তথ্য

মূল ছবি **রাখা হয় না**। প্রকাশের আগে byte-স্তরে metadata খুলে ফেলা
হয়: JPEG-এর সব `APPn`+`COM` segment (EXIF/XMP/ICC/thumbnail), PNG-র
`eXIf/tEXt/iTXt/zTXt/tIME/iCCP`সহ অপ্রয়োজনীয় ancillary chunk, WebP-র
`EXIF/XMP ` chunk ও VP8X feature flag। EXIF orientation (1–8) খোলার
আগে পড়ে processor-কে দেওয়া হয় যাতে ঘোরানো ছবি সোজা হয়; অবস্থান-তথ্য
কখনো সংরক্ষণ/ফেরত দেওয়া হয় না। Processor-এর ফেরত variant-ও আবার
যাচাই হয়: magic, বর্গমাত্রা, আকারসীমা ও metadata-শূন্যতা — processor
ভুল/ক্ষতিকর output দিলে প্রকাশ হয় না।

### পোর্ট ও সৎ blocked অবস্থা (ভুয়া সাফল্য নয়)

তিনটি host পোর্ট, কোনোটিই এই মডিউলে ভান করা হয় না:

| পোর্ট | না থাকলে |
|---|---|
| `AvatarStorage` (স্থায়ী object storage: put/delete) | `blocked_storage_unconfigured` (503), পুরোনো ছবি অক্ষত |
| `AvatarProcessor` (decode, orientation, crop, 96/256/512 variant) | `blocked_processor_unconfigured` (503), পুরোনো ছবি অক্ষত |
| `AvatarScanner` (malware scan) | `scanStatus: "pending"`; default `requireScanClean: true` হলে প্রকাশ নয় (`blocked_scan_pending`)। Host স্পষ্টভাবে `false` করলেও scan অবস্থা সৎভাবে pending-ই থাকে, clean বলে চালানো হয় না। Scanner verdict গ্রহণ শুধু `signatureVerified: true` + scanner নামসহ (files মডিউলের একই বিধি); infected হলে `rejected_infected`, পুরোনো ছবি অক্ষত। |

**বর্তমান বাস্তবতা: স্থায়ী storage সরবরাহকারী, image processor ও
scanner — তিনটিই অনুপস্থিত, তাই live পথে আপলোড এখন সৎভাবে blocked।**
পরীক্ষায় injected test double দিয়ে প্রবাহের যুক্তি প্রমাণ হয়; সেটিকে
live সাফল্য বলা হয় না। In-memory store শুধু reference/test — স্থায়ী নয়।

### প্রবাহ ও পারমাণবিকতা

`uploadAvatar(actorAccountId, input)` — অভিনেতা শুধু session থেকে;
input-এ `accountId/ownerId/status/avatarUrl/storageKey` জাতীয় ক্ষেত্র
থাকলেই `VALIDATION_ERROR` (অন্যের ছবি বদলানোর পথ নেই; admin-এর
moderation-delete এই স্তরে নেই, আলাদা সিদ্ধান্ত)। ক্রম: kill-switch →
হার-সীমা সংরক্ষণ (store-এ synchronous, burst-এ এড়ানো যায় না; default
২০/ঘণ্টা/অ্যাকাউন্ট) → যাচাই+metadata-খোলা → idempotency/dedupe →
scan → processor → storage put (সব variant) → store-এ একক
`publishCurrent` swap। যেকোনো ধাপ ব্যর্থ হলে পুরোনো ছবিই current থাকে;
আংশিক variant storage-এ গেলে মুছে ফেলার চেষ্টা ও সৎ
`orphanedKeys` রেকর্ড। প্রকাশের পর পুরোনো variant মুছতে ব্যর্থ হলে
`deletionPending` সৎভাবে থাকে। একই অ্যাকাউন্টের আপলোড/delete
per-account mutex-এ ধারাবাহিক — publish race নেই।

- Idempotency: `(accountId, idempotencyKey)`; একই key+একই ছবি → আগের
  ফল replay; একই key+ভিন্ন ছবি → `IDEMPOTENCY_CONFLICT`। একই ছবি
  (stripped hash মিল) নতুন key-তেও dedupe — অকারণ পুনঃপ্রক্রিয়াকরণ নয়।
- Crop: normalized `{x,y,width,height}` (0–1, সীমানার ভেতরে, বর্গের
  কাছাকাছি নয় — processor বর্গ variant বানাবে; crop অনুপাত যেকোনো
  হতে পারে কিন্তু শূন্য/ঋণাত্মক/সীমানা-বাইরে নয়)।
- Storage key: `avatars/<assetId>/<size>.<ext>` — assetId এলোমেলো UUID,
  accountId/filename key-তে নেই, key client-কে কখনো ফেরত নয়। প্রকাশিত
  URL host-এর `publicBaseUrl` থেকে `<base>/<assetId>/<size>`; base না
  থাকলে `url: null` + কারণ — অনুমান করা URL নয়।
- Delete: current pointer সরানো (আদ্যক্ষরে ফেরা), variant মুছার চেষ্টা,
  ব্যর্থতায় `deletionPending`। ছবি না থাকলে delete সৎ `deleted: false`।
- আদ্যক্ষর: `initialsFor(displayName)` — `Intl.Segmenter` grapheme
  ধরে (বাংলা যুক্তাক্ষর ভাঙে না), সর্বোচ্চ ২ grapheme।
- Audit: প্রতিটি সিদ্ধান্তের ঘটনা (bytes/filename/অবস্থান ছাড়া)।
- Kill-switch: `uploads` বন্ধ করা যায় actor+কারণসহ, audited; বন্ধ
  থাকলে আপলোড `MODULE_DISABLED`, পড়া/delete চলবে।

### তথ্য মডেল

`migrations/0001_avatars.sql`: `media_assets` (avatar সম্পদ: account,
hash, format, মাত্রা, scan অবস্থা, status, variant key-সমূহ JSONB,
idempotency) + `avatar_current` (account → asset, একটিই current)।
SQL-এ সততা: `published` হতে scan `clean` অথবা host-এর স্পষ্ট
`scan_waived` লাগবে; infected কখনো published নয়; `(account_id,
idempotency_key)` UNIQUE। PostgreSQL adapter এই ধাপে নয় (metadata
store-এর PG রূপ wiring-ধাপের কাজ) — সৎ সীমা হিসেবে লিখিত।

### পর্দা ও API মিলন (ধাপ ৫৮)

Route handler (framework-agnostic, wiring Coordinator-এর):
`POST /api/v1/profile/avatar`, `DELETE /api/v1/profile/avatar`,
`GET /api/v1/profile/avatar`, `GET /api/v1/accounts/:id/avatar`।
Multipart parsing host-এর; handler কঠোর base64 (`imageBase64`, decoded
আকারসীমাসহ) নেয়। উত্তরে দ্বিভাষিক বার্তা (`messageBn/messageEn` একই
অর্থে), blocked অবস্থায় 503 + কারণ, কখনো নমুনা ছবি/ভুয়া সাফল্য নয়।
মোবাইল ক্যামেরা বাছাই পর্দার কাজ — এই স্তর `accept` তালিকা
(`image/jpeg,image/png,image/webp`) ও সীমা প্রকাশ করে যাতে পর্দা ও
সার্ভার একই সত্য বলে।

## হুমকি তালিকা (Security-র জন্য)

ছবির ভান করা ক্ষতিকর ফাইল (polyglot/double-type), decompression bomb,
EXIF অবস্থান ফাঁস, অন্যের ছবি বদলানো/মোছা, key অনুমান করে মূল ফাইলে
পৌঁছানো, processor output-এ metadata/script ঢোকানো, scan verdict জাল,
হার-সীমা burst, idempotency দিয়ে অন্যের ফল replay, base64 ফুলিয়ে
memory চাপ, animated/APNG দিয়ে অপ্রত্যাশিত বিষয়বস্তু।

## DoD

নতুন ছবি সব পর্দায় (variant URL), অবৈধ ফাইল আটকায়, অতিরিক্ত তথ্য থাকে
না — গণনাভিত্তিক পরীক্ষা/QA/Security প্রমাণসহ। Storage/processor/
scanner অনুপস্থিতিতে live প্রকাশ **blocked** — এই অংশ অপূর্ণ বলে
স্পষ্ট থাকবে, পাস বলে চালানো হবে না।
