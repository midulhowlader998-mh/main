# ধাপ ১৭৬–১৮০ — তথ্য মডেল: Architect নকশা

## প্রোব-প্রমাণ (নকশার আগে মাপা)
- `platform/data-model` মডিউল নেই; `model_registry`-এর উল্লেখ
  কোডে **০** (শুধু এই কাজের পর নিজের ফাইলে)।
- মডিউলগুলোতে migration-এ `CREATE TABLE` তখন **৩৬২টি**
  (সমান্তরাল কাজে সংখ্যা বদলায়) — টেবিল আছে, কিন্তু কোন সত্তা
  কোথায়, কোন বাধায়, তার একক নিবন্ধন/যাচাই নেই।
- `docs/architecture/03-data-model.md`-তে মূল সত্তা ১০টির তালিকা
  ও নীতি আছে (tenant_id+RLS, পূর্ণসংখ্যা অর্থ, নরম-মোছা) — এই
  মডিউল সেটাকেই চলমান সংজ্ঞা ও যাচাইয়ে বদলায়।

## সীমানা
- মডিউল: `apps/api/src/modules/platform/data-model/`
  (স্পেসিফিকেশনের `platform/data-model`)। টেবিল:
  `model_registry`, `model_registry_history`।
- পথ: `GET /api/admin/data-model`,
  `GET /api/admin/data-model/tables/{table}` — শুধু
  platform_admin, শুধু পড়া। সরাসরি জন-পর্দা নয়; টেবিল/সম্পর্ক
  সব API-র পেছনে। Write পথ নেই: সংজ্ঞা host-নিবন্ধনে যাচাই হয়ে
  ঢোকে।
- পর্দা: অ্যাডমিন তথ্য-মডেল নথি, মাইগ্রেশন অবস্থা — `screen.js`
  মডেল; মাইগ্রেশন অবস্থার আসল উৎস ধাপ ১৮১–১৮৫, বাঁধা না
  থাকলে "জানা নেই", ভুয়া দাবি নয়।
- বাইরে: যুক্তি ছাড়া একই তথ্যের নকল, মুক্ত লেখায় অর্থের অঙ্ক,
  ভাড়াটে পরিচয় ছাড়া ভাড়াটের তথ্য, ফিড/শারীরিক খাত।

## তথ্যের আকার
সংজ্ঞা = `{table, entity, module, scope, deleteRule, appendOnly?,
rls, fields[], foreignKeys[], uniques[], checks[], indexes[]}`।
scope: `tenant` (tenant_id not-null + leading সূচি), `account`
(account_id একইভাবে), `platform` (কারণ লিখতে হয়)। মূল ১০
টেবিল: tenants, accounts, profiles, memberships,
role_permissions, wallets, ledger_entries, orders,
reputation_events, audit_log। `model_registry`-তে entity unique,
definition JSONB + sha256 hash, version; history append-only।

## অপরিবর্তনীয় নিয়ম
1. এক সত্তা, এক সংজ্ঞা: দ্বিতীয় মডিউলে ভিন্ন সংজ্ঞা প্রত্যাখ্যান;
   প্রত্যাখ্যাত চেষ্টাও অডিট লগে থাকে।
2. ভাড়াটে টেবিলে tenant_id + সূচি + RLS; ভাড়াটে→ভাড়াটে FK
   same-tenant ঘোষণা ছাড়া নয়; FK লক্ষ্য না থাকলে নিবন্ধন নয়
   (অনাথ সম্পর্ক জন্মেই আটকায়), FK-তে সূচি বাধ্যতামূলক।
3. অর্থ শুধু bigint ক্ষুদ্রতম এককে + মুদ্রা; float/numeric/text
   অর্থ নিষিদ্ধ; balance-এ non-negative বাধা; status-এ enum বাধা।
4. মোছা মানে চিহ্নিত করা (soft → deleted_at); খতিয়ান ও অডিট
   append-only, কখনো মোছা নয়; restrict সম্পর্কে সন্তান থাকলে
   মোছা আটকায় (deletePlan)।
5. unique/lookup সূচি ছাড়া নয় (বড় টেবিলে সূচিহীন খোঁজা নয়)।
6. plaintext গোপন ক্ষেত্র (password/secret/api_key…) নিষিদ্ধ;
   PII ক্ষেত্রে উদ্দেশ্য + সংরক্ষণ-মেয়াদ ছাড়া নয়।
7. Drift সৎ: জীবন্ত snapshot-এর সঙ্গে মিলিয়ে অনুপস্থিত
   টেবিল/ক্ষেত্র/সূচি ও অনিবন্ধিত টেবিল finding হিসেবে আসে।

## ভূমিকা
- Architect সংজ্ঞা সাজায়, Developer টেবিল বানায় (host-নিবন্ধন),
  QA সম্পর্ক/বাধা যাচাই করে (validate/scan/drift), Security
  ভাড়াটে-বিচ্ছিন্নতা দেখে। Admin শুধু পড়ে; member 403, actor
  ছাড়া 401; query/body-র role কখনো গণ্য নয়।

## প্রান্তিক অবস্থা (ধাপ ১৭৯)
একই সত্তা দুই মডিউলে দুই রকম (প্রত্যাখ্যান), অনাথ FK/রেকর্ড
(নিবন্ধনে আটক + scan-এ ধরা), unique সূচি না থাকায় নকল,
lookup সূচিহীন, মোছায় সম্পর্ক ভাঙা (deletePlan block/never),
অন্য-ভাড়াটের parent-এ FK (scan-এ crossTenant)।

## হুমকি (ধাপ ১৮০)
tenant_id ছাড়া টেবিলে তথ্য মেশা, বাধাহীন ঋণাত্মক ব্যালেন্স,
খতিয়ান/অডিট মোছা-বদলানো, প্রয়োজনের বেশি PII, write পথ দিয়ে
ভুয়া সংজ্ঞা বসানো, অ-admin-এর হাতে মডেল নথি, ত্রুটি-বার্তায়
ভেতরের বিবরণ ফাঁস।

## সৎ সীমা
জীবন্ত PostgreSQL, shared wiring/OpenAPI/PROGRESS,
`platform/index.js` বাঁধা, আসল পর্দা — Coordinator-এর। অন্য
মডিউলের সব টেবিলের সংজ্ঞা নিবন্ধন ধাপে ধাপে বাকি; মূল ১০টি
প্রমাণিত। গ্রাহক ০, আয় ০, পাইলট ০।
