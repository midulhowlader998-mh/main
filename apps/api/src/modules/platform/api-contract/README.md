# platform/api-contract — API চুক্তি (ধাপ ১৭১–১৭৫)

প্রতিটি API-র অনুরোধ, উত্তর, ত্রুটি ও অনুমতির আকার লেখা চুক্তিতে
বাঁধা; পর্দা ও সার্ভার আলাদাভাবে বদলালেও ভাঙন ধরা পড়ে।

- `contract.js` — চুক্তির যাচাই (পথ/পদ্ধতি/অনুমতি, ক্ষেত্রের ধরন ও
  আবশ্যিকতা, ত্রুটি কোড, bn+en সারাংশ), পুরোনো-নতুন তুলনা
  (breaking/non-breaking শ্রেণি), আসল অনুরোধ/উত্তর/ত্রুটি আকার
  যাচাই, পুরোনো পর্দার অজানা-ক্ষেত্র উপেক্ষা, চুক্তি থেকে OpenAPI
  3.1 তৈরি (`additionalProperties: false`)।
- `service.js` — অপরিবর্তনীয় সংস্করণ নিবন্ধন (সংস্করণ+কারণ বাধ্যতামূলক,
  একই সংস্করণে ভিন্ন বিষয় = conflict, দ্বৈত জমা idempotent),
  ভাঙন বদলে major bump বাধ্যতামূলক, QA-র চুক্তি-পরীক্ষার ফল
  (ভাড়াটে-বাঁধা), প্রকাশ-দরজা (সর্বশেষ পরীক্ষা পাস না হলে আটকানো,
  পুরোনো সংস্করণ পুনঃপ্রকাশ নয়), অডিট লেখা।
- `routes.js` — `GET /api/openapi.json` (শুধু প্রকাশিত চুক্তি),
  `/api/developer/api-contract/versions` (GET/POST),
  `.../versions/:version/publish`, `.../test-results` (GET/POST)।
- `screen.js` — Developer নথি ও পরীক্ষার ফলাফল পর্দা-মডেল bn/en,
  খালি/অফলাইন সৎ অবস্থা, ৪৪px, অবস্থা লেখায় (রঙে নয়)।
- `migrations/` — `api_contract_versions`, `contract_test_results`
  (RLS FORCE, service-role only; একটিমাত্র published index)।

## সৎ সীমা
জীবন্ত PostgreSQL-এ migration চালানো হয়নি (স্থির পাঠ)। Shared
wiring/OpenAPI (`docs/api/openapi.json`, `server/openapi.js`)/
PROGRESS ও `platform/index.js` Coordinator-এর — ছোঁয়া হয়নি, তাই
এখনো live নয়। বিদ্যমান OpenAPI route-table থেকে envelope-মাত্র;
এই মডিউল ক্ষেত্র-স্তরের চুক্তি যোগ করে, Coordinator বাঁধবে।
গ্রাহক ০, আয় ০, পাইলট ০।
