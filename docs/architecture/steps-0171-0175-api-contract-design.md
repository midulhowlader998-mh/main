# ধাপ ১৭১–১৭৫ — API চুক্তি: Architect নকশা

## প্রোব-প্রমাণ (নকশার আগে মাপা)
- `platform/api-contract` মডিউল নেই; `api_contract_versions`,
  `contract_test_results`-এর উল্লেখ কোডে **০**।
- বিদ্যমান `server/openapi.js` (৭২০ লাইন) live route-table থেকে
  OpenAPI 3.1 বানায়, কিন্তু route-table-এ ক্ষেত্র-স্তরের আকার নেই
  বলে বেশিরভাগ operation `envelope-only` — অনুরোধ/উত্তরের ক্ষেত্র,
  ধরন, আবশ্যিকতা, ত্রুটি কোডের লেখা চুক্তি ও ভাঙন-শনাক্তকরণ নেই।
  এই মডিউল সেই ফাঁক পূরণ করে; shared OpenAPI/wiring ছোঁয় না।

## সীমানা
- মডিউল: `apps/api/src/modules/platform/api-contract/`।
  টেবিল: `api_contract_versions`, `contract_test_results`।
- পথ: `GET /api/openapi.json` (শুধু প্রকাশিত চুক্তি থেকে তৈরি),
  সব `/api/*` পথের অনুরোধ-উত্তর আকার চুক্তিতে বাঁধা; Developer
  পথ `/api/developer/api-contract/{versions,test-results}`।
- পর্দা: Developer নথির পর্দা, API পরীক্ষার ফলাফল পর্দা (bn/en)।
- বাইরে: চুক্তির বাইরে গোপন পথ, উত্তরে অতিরিক্ত ব্যক্তিগত ক্ষেত্র,
  নথি ছাড়া আকার বদল, খসড়া চুক্তি প্রকাশ্যে দেখানো।

## তথ্যের আকার
- চুক্তি: `{version (semver), reason (১০–৫০০ অক্ষর), endpoints[]}`;
  প্রতিটি endpoint: method, `/api/...` path, permission
  (`public|authenticated|dotted.code`), bn+en summary,
  request/response ক্ষেত্র (নাম, ধরন, আবশ্যিকতা, items, maxLength),
  errorCodes (অন্তত ১টি), paginated (শুধু GET)।
- `api_contract_versions(version PK, reason, contract_hash sha256,
  contract JSONB, endpoint_count ১–৫০০, published, registered_by)` —
  একটিমাত্র published (partial unique index)।
- `contract_test_results(id, version FK, contract_hash, tenant_id,
  suite, passed, failed, failures JSONB, run_by)` — passed+failed>০।

## অপরিবর্তনীয় নিয়ম
1. চুক্তি বদলালে সংস্করণ ও কারণ লেখা থাকে; সংস্করণ শুধু বাড়ে,
   একই সংস্করণে ভিন্ন বিষয় conflict, হুবহু দ্বৈত জমা idempotent।
2. উত্তরে শুধু চুক্তির ক্ষেত্রই যায়: অঘোষিত ক্ষেত্র, গোপন/ভেতরের
   ক্ষেত্র (password/token/hash/internal…) চুক্তিতেও ঢোকে না,
   আসল উত্তরেও ধরা পড়ে। ব্যক্তিগত ক্ষেত্রে bn+en উদ্দেশ্য বাধ্যতামূলক।
3. ভাঙন বদল (endpoint/ক্ষেত্র মোছা, ধরন বদল, নতুন আবশ্যিক ক্ষেত্র,
   উত্তর-ক্ষেত্র ঐচ্ছিক করা, ত্রুটি কোড মোছা, pagination বদল,
   অনুমতি বদল) major bump ছাড়া নিবন্ধিত হয় না। নতুন ঐচ্ছিক
   উত্তর-ক্ষেত্র non-breaking — পুরোনো পর্দা অজানা ক্ষেত্র উপেক্ষা করে।
4. চুক্তি-পরীক্ষা ব্যর্থ হলে প্রকাশ আটকে যায়: হুবহু version+hash-এর
   সর্বশেষ QA run-এ failed=০ না হলে publish নয়; run না থাকলেও নয়।
5. পুরোনো (superseded) সংস্করণ পুনঃপ্রকাশ হয় না — দুর্বল পুরোনো
   নিয়ম ফিরে আসে না। খসড়া OpenAPI-তে দেখা যায় না।
6. তালিকার পৃষ্ঠা-সীমা সর্বোচ্চ ১০০; সীমার বেশি সারি বা limit
   চুক্তি-ভঙ্গ। ত্রুটি উত্তরেও শুধু ঘোষিত কোড, bn+en বার্তা,
   requestId — stack/details/সফলতার পতাকা নয়।

## ভূমিকা
- Developer/platform_admin: চুক্তি নিবন্ধন ও প্রকাশ।
- QA/platform_admin: চুক্তি-পরীক্ষার ফল লেখা (Developer নিজের
  প্রকাশের পাস নিজে লিখতে পারে না)। ফল ভাড়াটে-বাঁধা সার্ভারে।
- Developer/QA/admin: সংস্করণ ও ফল পড়া (ভাড়াটে নিজেরটাই দেখে,
  admin সব)। Member: শুধু প্রকাশিত OpenAPI। Actor session থেকে,
  query/body-র role/tenant উপেক্ষিত।

## প্রান্তিক অবস্থা (ধাপ ১৭৪)
নতুন ক্ষেত্রে পুরোনো পর্দা (উপেক্ষা-নিয়ম), ক্ষেত্রের ধরন বদল,
ত্রুটি উত্তর চুক্তির বাইরে, pagination বদল, ধরন-অমিল — প্রতিটি
`diffContracts`/`validate*`-এ নামসহ ধরা পড়ে।

## হুমকি (ধাপ ১৭৫)
উত্তরে গোপন ক্ষেত্র ফাঁস; চুক্তির বাইরের পথে অনুমতি এড়ানো; বড়
উত্তরে তথ্য টেনে নেওয়া; পুরোনো সংস্করণে দুর্বল নিয়ম; ভুয়া QA ফল;
অন্য ভাড়াটের ফল পড়া/লেখা।

## সৎ সীমা
জীবন্ত PostgreSQL, shared wiring/OpenAPI/PROGRESS, আসল পর্দায়
বাঁধা — Coordinator-এর। হার-সীমা কার্যকর করা হার-সীমা বিষয়ের।
গ্রাহক ০, আয় ০, পাইলট ০।
