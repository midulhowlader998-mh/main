# billing/tax — কর হিসাব (ধাপ ১৩১–১৩৫)

ডিজিটাল সেবার দামের ওপর প্রযোজ্য কর নিয়ম অনুযায়ী হিসাব ও চালানে
স্বচ্ছ ভাঙন। অনুমান করে হার নয়: নিয়ম না মিললে হিসাব আটকায়, শূন্য কর
ধরা হয় না। কর পরামর্শ বা সরকারের কাছে জমা এই মডিউলের বাইরে।

- `service.js` — সংস্করণযুক্ত, উৎস-নথিসহ অপরিবর্তনীয় নিয়ম; নির্দিষ্টতা
  (অঞ্চল/সঠিক সেবা) দিয়ে মিল, সমান নির্দিষ্টতায় দ্ব্যর্থতা আটকানো;
  একটাই গোলকরণ নিয়ম (লাইনপ্রতি half-up, মোট = লাইনের যোগফল);
  দেশ/অঞ্চল সার্ভারের tenant-profile port থেকে; preview সংরক্ষণ করে না,
  চালানের হিসাব system-only, idempotent, append-only।
- `routes.js` — spec-এর তিন পথই: `GET/POST /api/admin/tax/rules`,
  `POST /api/billing/tax/preview`। Actor সেশন থেকে, body থেকে নয়।
- `screen.js` — নিয়ম তালিকা, পূর্বদর্শন ভাঙন, চালানের কর লাইন
  (বাংলা+ইংরেজি, loading/empty/blocked আলাদা)।
- `migrations/` — `billing_tax_rules/calculations/invoice_lines`
  (spec-এর যুক্তিগত নাম prefixসহ), immutable trigger, tenant RLS।
- `rateBps()` — চালান মডিউলের tax port-এর adapter; নিয়ম না মিললে
  throw করে, ভুয়া হার দেয় না।

Shared wiring/OpenAPI/PROGRESS, tenant-profile ও চালানের আসল host বাঁধন,
জীবন্ত PostgreSQL প্রমাণ — Coordinator-এর অনুসরণীয় (নকশা ডক দেখুন)।
গ্রাহক ০, আয় ০, পাইলট ০।
