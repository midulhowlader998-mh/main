# design/accessibility — অ্যাক্সেসিবিলিটি ভিত্তি (ধাপ ১৬৬–১৭০)

প্রতিটি পর্দা কীবোর্ড, পর্দা-পাঠক ও কম দৃষ্টিতেও ব্যবহারযোগ্য
রাখার ভিত্তি নিয়ম — পরে কোনো পর্দা ভাঙতে পারে না।

- `rules.js` — ১৪টি নিয়ম (bn+en শিরোনাম/নির্দেশনা, severity):
  কীবোর্ড, ফোকাস-চিহ্ন, নাম-ভূমিকা, label-in-name, বৈপরীত্য AA,
  ছোঁয়ার লক্ষ্য/ফাঁক, গতি-কমানো, রঙ-ছাড়া অবস্থা, বিকল্প-লেখা,
  সংলাপ-ফোকাস, ত্রুটি-ঘোষণা, অদৃশ্য বোতাম নিষেধ, লেবেল মোড়ানো,
  পর্দার কাঠামো। WCAG বৈপরীত্য গণিতসহ।
- `audit.js` — উপাদান/পর্দা/টোকেন যাচাই সার্ভারেই; পর্দার নিজের
  দাবি সত্য ধরা হয় না। প্রতিটি নিয়মের pass/fail রেকর্ড তৈরি হয়।
- `service.js` — host-only নিবন্ধন ও পরীক্ষা চালানো, ভাড়াটে-
  ভিত্তিক রেকর্ড, admin রিপোর্ট। পর্দা না থাকলে সৎ `no_data`,
  ভুয়া "সব পাস" নয়; সর্বশেষ রানই অবস্থা ঠিক করে।
- `routes.js` — `GET /api/admin/accessibility/report` (শুধু পড়া;
  platform_admin সব, tenant_admin শুধু নিজের ভাড়াটে, member 403)।
  Write পথ নেই — ভুয়া পাস রেকর্ড বসানো যায় না।
- `screen.js` — পর্দা/বোতাম/অবস্থা/ছবি/ক্ষেত্র/সংলাপ/নেভিগেশন
  মডেল: skip-link, landmark, live-region, Escape+ফোকাস-ফেরত,
  ৪৪px, লেবেল মোড়ানো, reduced-motion ও focus-visible CSS।
  লেবেল পরিষ্কার (bidi/control বাদ) ও HTML-escape করা।
- `migrations/` — `accessibility_checks`, `design_tokens`
  (RLS FORCE, service-role only)।

## সৎ সীমা
জীবন্ত PostgreSQL-এ migration চালানো হয়নি (স্থির পাঠ)।
Shared wiring/OpenAPI/PROGRESS, আসল পর্দায় বাঁধা ও আসল
পর্দা-পাঠকে যাচাই Coordinator/QA-র — live দাবি নয়।
গ্রাহক ০, আয় ০, পাইলট ০।
