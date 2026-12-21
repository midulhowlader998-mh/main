# ধাপ ১৬১–১৬৫ — ত্রুটি বার্তা: Architect নকশা

## প্রোব-প্রমাণ (নকশার আগে মাপা)
- `apps/api/src/modules/platform/` নেই; `admin/errors/catalog`,
  `error_catalog`, `error_messages_bn_en`-এর উল্লেখ কোডে **০**।
- `apps/api/src/server/errors.js`-এ মৌলিক envelope আছে
  (`{error:{code,message:{en,bn},details?},requestId}`, SEC-28 scrub),
  কিন্তু ত্রুটি-কোডের তালিকা (catalog), ক্ষেত্র-ভিত্তিক বার্তা,
  নির্দেশনা (guidance), আবার-চেষ্টা (retryable) নির্দেশ নেই।
  এই মডিউল সেই ফাঁক পূরণ করে; shared wiring বদলায় না —
  envelope আকার বিদ্যমান আকারের superset, Coordinator বাঁধবে।

## সীমানা
- মডিউল: `apps/api/src/modules/platform/errors/` (স্পেসিফিকেশনের
  `platform/errors`)। টেবিল: `error_catalog`, `error_messages_bn_en`।
- পথ: `GET /api/admin/errors/catalog` (শুধু admin, শুধু পড়া)।
  সব API-র ত্রুটি উত্তরের অভিন্ন আকার এই মডিউলের `errorEnvelope()`।
- পর্দা: সব পর্দার ত্রুটি অবস্থা, ফর্মের ক্ষেত্র-ভিত্তিক বার্তা,
  খালি ও ব্যর্থ অবস্থা — `screen.js` মডেল।
- বাইরে: স্তূপ-ছাপ (stack) দেখানো, ব্যর্থকে সফল বলা,
  এক ভাষায় বার্তা রেখে অন্য ভাষা ফাঁকা রাখা, ব্যবহারকারীর
  বসানো ভুয়া বার্তা (কোনো write পথ নেই; কোড নিবন্ধন host-only)।

## তথ্যের আকার
- `error_catalog(code PK, http_status, category, retryable,
  created_at, updated_at)` — code `^[A-Z][A-Z0-9_]{1,63}$`,
  http_status 400–599, category নির্দিষ্ট তালিকায়।
- `error_messages_bn_en(code FK, locale, title, message, guidance,
  PK(code, locale))` — locale শুধু `bn|en`, বার্তা ১–২৮০ অক্ষর।
  দুই ভাষা ছাড়া কোড চালু হয় না: নিবন্ধনে যাচাই, DB-তে
  locale-জোড়া সম্পূর্ণতা host sync-এর দায়িত্ব (সৎ সীমা: জীবন্ত
  PostgreSQL-এ migration চালানো হয়নি)।
- কোডের তালিকার উৎস কোডেই (`catalog.js`), DB তার প্রতিচ্ছবি।

## অভিন্ন ত্রুটি আকার
```json
{ "error": { "code": "VALIDATION_FAILED",
    "message": {"bn": "…", "en": "…"},
    "guidance": {"bn": "…", "en": "…"},
    "retryable": false,
    "fields": [{"field": "email", "code": "FIELD_INVALID",
                "message": {"bn": "…", "en": "…"}}],
    "retryAfterSeconds": 30 },
  "requestId": "…" }
```
`message.bn/en` সবসময় দুটোই, কখনো ফাঁকা নয়। `fields` শুধু
ক্ষেত্র-ভুলে, `retryAfterSeconds` শুধু প্রযোজ্য হলে। সফলতার
কোনো পতাকা (`ok/success`) ত্রুটি উত্তরে থাকে না।

## অপরিবর্তনীয় নিয়ম
1. প্রতিটি কোডের বাংলা ও ইংরেজি — শিরোনাম, বার্তা, নির্দেশনা —
   তিনটিই থাকতে হয়; নিবন্ধন অসম্পূর্ণ হলে প্রত্যাখ্যান।
2. বার্তায় গোপন তথ্য, টেবিলের নাম, ফাইল-পথ, SQL, চাবি, স্তূপ-ছাপ
   থাকে না; নিবন্ধনেই পরীক্ষা, চলমান অবস্থায় details scrub।
3. ব্যর্থ কাজ কখনো সফল বার্তা পায় না; বার্তায় সফলতার দাবি
   ("সফল হয়েছে", "successfully") নিবন্ধনে নিষিদ্ধ।
4. অজানা কোড → সাধারণ স্পষ্ট বার্তা + অনুরোধ-পরিচয় (requestId);
   ভেতরের বিবরণ নয়। এক ভাষা অনুপস্থিত পুরোনো এন্ট্রি →
   অন্য ভাষা + `localeFallback: true` সৎ চিহ্ন, ফাঁকা নয়।
5. হিসাবের অস্তিত্ব ফাঁস নয়: ভুল পাসওয়ার্ড ও অজানা হিসাব একই
   `INVALID_CREDENTIALS`; অন্য ভাড়াটের জিনিস `NOT_FOUND`।
6. প্যারামিটার (`{min}`, `{max}`, `{seconds}`) শুধু allowlist;
   ব্যবহারকারীর দেওয়া মান বার্তায় প্রতিধ্বনি হয় না (PII)।
7. বার্তা সর্বোচ্চ ২৮০ অক্ষর; পর্দায় লম্বা বার্তা মোড়ানো
   (wrap anywhere) ও ছাঁটাই-চিহ্নসহ, মোবাইল বিন্যাস ভাঙে না।
8. আবার-চেষ্টার পথ শুধু retryable কোডে; না হলে ভুয়া retry নয়।

## ভূমিকা
- সব ব্যবহারকারী: নিজের ভাষায় বার্তা পড়ে (catalog পড়ার পথ নয়)।
- Developer/host: কোড নিবন্ধন করে (host-only ফাংশন, পথ নয়)।
- QA: catalog-এর সব বার্তা দুই ভাষায় যাচাই করে
  (`validateCatalog()` ফাঁক গুনে দেয়)।
- Admin: `GET /api/admin/errors/catalog` পড়ে; অন্য ভূমিকা 403,
  actor ছাড়া 401।

## প্রান্তিক অবস্থা (ধাপ ১৬৪)
নতুন কোডের বার্তা এক ভাষায় অনুপস্থিত (নিবন্ধন প্রত্যাখ্যান +
runtime fallback), খুব লম্বা বার্তায় মোবাইল পর্দা (ছাঁটাই+মোড়ানো),
একই ফর্মে একাধিক ক্ষেত্রের ভুল (সব ক্ষেত্র, সারাংশ-গণনা, cap ২০),
সার্ভার উত্তর না দিলে বার্তা (`NETWORK_UNREACHABLE`/`TIMEOUT`,
retryable, সৎ "পৌঁছায়নি" — সফল দাবি নয়), বার্তা পড়ে বোঝা
না যাওয়া (নির্দেশনা + requestId দিয়ে সহায়তার পথ)।

## হুমকি (ধাপ ১৬৫)
ভেতরের পথ/টেবিলের নাম ফাঁস; ভুয়া বার্তা বসিয়ে ঠকানো (write পথ
নেই, নিবন্ধন যাচাই); বার্তা দিয়ে হিসাব/ভাড়াটের অস্তিত্ব জানা;
details-এ অন্যের তথ্য/গোপন চাবি; catalog অ-admin-এর হাতে যাওয়া।

## সৎ সীমা
জীবন্ত PostgreSQL, shared wiring/OpenAPI/PROGRESS, আসল পর্দায়
বাঁধা — Coordinator-এর। গ্রাহক ০, আয় ০, পাইলট ০।
