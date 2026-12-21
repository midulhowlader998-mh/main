# platform/errors — ত্রুটি বার্তা (ধাপ ১৬১–১৬৫)

প্রতিটি ব্যর্থতায় ব্যবহারকারী বুঝতে পারে এমন সৎ বার্তা, বাংলা ও
ইংরেজি দুটোতেই; ভেতরের গোপন বিবরণ ফাঁস নয়, ভুয়া সাফল্য নয়।

- `catalog.js` — ২৬টি মূল কোড (শিরোনাম/বার্তা/নির্দেশনা bn+en,
  HTTP অবস্থা, শ্রেণি, retryable) + নিবন্ধন-যাচাই: এক ভাষা
  অনুপস্থিত, সফলতার দাবি, SQL/পথ/চাবি/স্তূপ-ছাপ, ২৮০ অক্ষরের
  বেশি — সব প্রত্যাখ্যান।
- `service.js` — অভিন্ন ত্রুটি envelope, ক্ষেত্র-ভিত্তিক ভুল
  (সর্বোচ্চ ২০, dedupe), অজানা কোডে সাধারণ বার্তা + requestId,
  এক-ভাষা পুরোনো এন্ট্রিতে `localeFallback` সৎ চিহ্ন, details
  scrub, শুধু allowlist সংখ্যা-প্যারামিটার বসানো।
- `routes.js` — `GET /api/admin/errors/catalog` (শুধু
  platform_admin, শুধু পড়া; write পথ নেই)।
- `screen.js` — ত্রুটি/খালি/অফলাইন পর্দা-মডেল: ক্ষেত্রের পাশে
  বার্তা, সারাংশ-গণনা, retry শুধু retryable হলে, লম্বা বার্তা
  মোড়ানো+ছাঁটাই, ৪৪px, `role=alert`।
- `migrations/` — `error_catalog`, `error_messages_bn_en`
  (RLS FORCE, service-role only)।

## সৎ সীমা
জীবন্ত PostgreSQL-এ migration চালানো হয়নি (স্থির পাঠ)।
Shared wiring/OpenAPI/PROGRESS ও আসল পর্দায় বাঁধা Coordinator-এর;
বিদ্যমান `server/errors.js` envelope-এর সঙ্গে আকার মিলিয়ে
(superset) বানানো, কিন্তু এখনো বাঁধা হয়নি — live দাবি নয়।
Catalog DB-তে sync করা host-এর কাজ। গ্রাহক ০, আয় ০, পাইলট ০।
