# platform/data-model — তথ্য মডেল (ধাপ ১৭৬–১৮০)

সব বিষয়ের তথ্য কোন টেবিলে, কোন সম্পর্কে ও কোন বাধায় থাকবে তার
একক সত্য — একই সত্তা দুই মডিউলে দুই রকম সংজ্ঞা পায় না।

- `model.js` — মূল ১০ টেবিলের সংজ্ঞা (tenants, accounts, profiles,
  memberships, role_permissions, wallets, ledger_entries, orders,
  reputation_events, audit_log) + যাচাইকারী: ভাড়াটে টেবিলে
  `tenant_id` (not null) ও তার ওপর সূচি + RLS, অর্থ শুধু bigint
  ক্ষুদ্রতম এককে মুদ্রাসহ (float/text নিষিদ্ধ), balance-এ
  non-negative বাধা, status-এ enum বাধা, soft-delete-এ
  `deleted_at`, খতিয়ান/অডিট কখনো মোছা নয় (append-only),
  FK লক্ষ্য থাকতে হয় ও সূচি পায়, ভাড়াটে FK same-tenant,
  unique/lookup সূচি ছাড়া নয়, plaintext গোপন ক্ষেত্র নিষিদ্ধ,
  PII ক্ষেত্রে উদ্দেশ্য ও সংরক্ষণ-মেয়াদ বাধ্যতামূলক।
- `service.js` — host-only নিবন্ধন (write পথ নেই; দ্বৈত/ভিন্ন
  সংজ্ঞা ও অনাথ FK প্রত্যাখ্যান, চেষ্টা অডিট লগে), admin সারাংশ,
  জীবন্ত schema snapshot-এর সঙ্গে drift মিল, অনাথ ও
  অন্য-ভাড়াটের সম্পর্ক খোঁজা, মুছে-ফেলার পরিকল্পনা
  (never/restrict-block/soft-mark)।
- `routes.js` — `GET /api/admin/data-model`,
  `GET /api/admin/data-model/tables/{table}` (শুধু platform_admin,
  শুধু পড়া; actor session থেকে, query/body থেকে নয়)।
- `screen.js` — অ্যাডমিন তথ্য-মডেল নথি ও মাইগ্রেশন অবস্থা
  পর্দা-মডেল: bn+en, খালি অবস্থা সৎ, মাইগ্রেশন অবস্থা বাঁধা না
  থাকলে "জানা নেই" (ভুয়া প্রয়োগ-দাবি নয়), সারি সর্বোচ্চ ৫০,
  ৪৪px।
- `migrations/` — `model_registry` (entity unique, hash, append-only
  delete বাধা) + `model_registry_history` (RLS FORCE দুটিতেই)।

## সৎ সীমা
জীবন্ত PostgreSQL-এ migration চালানো হয়নি (স্থির পাঠ)।
Shared wiring/OpenAPI/PROGRESS, `platform/index.js`-এ বাঁধা ও
আসল পর্দা Coordinator-এর; মাইগ্রেশন অবস্থার আসল উৎস ধাপ
১৮১–১৮৫-এর। অন্য মডিউলের শত শত টেবিলের সংজ্ঞা এখানে এখনো
নিবন্ধিত নয় — মূল ১০টি দিয়ে কাঠামো প্রমাণিত, বাকি নিবন্ধন
host/Coordinator-এর ধাপে ধাপে কাজ। গ্রাহক ০, আয় ০, পাইলট ০।
