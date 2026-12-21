# ধাপ ৩১–৩৫ — অনুমতি ম্যাট্রিক্স: Security যাচাই

সৎ ঘোষণা: QA আলাদা subagent করেছেন; Security পর্যায় টিম লিডের আলাদা
adversarial পর্যায়ে হয়েছে (আলাদা Security subagent নয়)। নকশার হুমকি
তালিকা ধরে আক্রমণ-চেষ্টা চালানো হয়েছে নিজের probe স্ক্রিপ্টে
(repo-র বাইরে), পাশাপাশি focused পরীক্ষার security-সংক্রান্ত অংশ।
গ্রাহক ০, আয় ০, পাইলট ০।

## গণনা

- Adversarial probe: ২৫টি আক্রমণ-চেষ্টা, ২৫টিই আটকানো, ০টি সফল।
- Focused পরীক্ষা (matrix-service + cache-routes-pg): ৩৫/৩৫ পাস,
  যার মধ্যে ক্ষমতা-সীমানা, cross-tenant, wildcard, audit ব্যর্থতা,
  cache বাতিলের পরীক্ষা আছে।
- বিদ্যমান rbac ভিত্তি পরীক্ষা: ৪০/৪০ পাস (regression নেই)।
- QA-র স্বাধীন probe পুনঃচালনায় আগের ত্রুটি-পুনরুৎপাদন যাচাইগুলো
  এখন প্রত্যাশিত আচরণে ব্যর্থ হয় (ত্রুটি বন্ধের প্রমাণ); দুটি যাচাই
  পুরোনো প্রত্যাশা ধরে রাখায় ভিন্ন ফল দেয় — একটি rollback নোটের
  উপস্থিতি (ইচ্ছাকৃত, সত্য রেকর্ড), একটি fake-pool আকারের অমিল
  (আসল PostgreSQL-এ অপ্রমাণিত, নিচে)।

## আক্রমণ-চেষ্টা ও ফল

- **নিজের নেই এমন অনুমতি দেওয়া:** নিচু সম্পাদক, self-edit, union
  (স্থায়ী নিচু + অস্থায়ী উঁচু), অস্থায়ী admin — সব পথে
  `DELEGATION_EXCEEDS_ACTOR` / `DELEGATION_LIMIT`। স্থায়ী grant-এ
  একটি স্থায়ী covering বরাদ্দ বাধ্যতামূলক।
- **নিচু সম্পাদকের sabotage:** richer ভূমিকা shrink, idempotent
  no-op উত্তরে সেট ফাঁস (QA ত্রুটি ১) — দুটোই এখন superset যাচাইয়ে
  আটকায়, no-op-এর আগেই।
- **ভাড়াটে-সীমানা:** অন্য tenant-এর গ্রিড/রপ্তানি/সম্পাদনা অস্বীকৃত;
  অন্য tenant-এর custom ভূমিকা অজানা ভূমিকার সঙ্গে অভিন্ন 404;
  রপ্তানিতে বিদেশি ভূমিকার নামও নেই; platform ক্ষমতা tenant যাচাই
  সন্তুষ্ট করে না, উল্টোটাও নয়।
- **Platform ম্যাট্রিক্স ফাঁস:** `platform.rbac.read` ছাড়া গ্রিড,
  রপ্তানি, কোষ-পাঠ — সব অস্বীকৃত (আগের route-ফাঁক এই স্তরে বন্ধ;
  পুরোনো route wiring coordinator-এর তালিকায়)।
- **Wildcard/অজানা/বিকৃত নাম:** `*`, `tenant.*`, বড় হাতের, ফাঁকা,
  null-byte, `__proto__`, `constructor`, path-আকারের ভূমিকা —
  সৎ ত্রুটি, prototype দূষণ নেই।
- **System ভূমিকা বদল:** owner/viewer/platform ভূমিকার কোষ বদল
  `SYSTEM_ROLE_IMMUTABLE`, route দিয়েও।
- **পুরোনো cache/সেশন:** প্রত্যাহার, কোষ তোলা, পুরোনো পথে custom
  shrink, সরাসরি store বদল, kill-switch বন্ধ, বরাদ্দ মেয়াদ শেষ —
  কোনোটিতেই cache পুরোনো অনুমতি ফেরত দেয়নি (fingerprint + সংস্করণ
  + মেয়াদ-সীমা)।
- **Audit ফাঁকি:** ভিতরের audit ব্যর্থ হলে ভুয়া matrix রেকর্ড থাকে
  না (QA ত্রুটি ২); matrix audit ব্যর্থ হলে বদল rollback হয় ও
  `matrix_change_rolled_back` নোট থাকে; রপ্তানি audit ব্যর্থ হলে
  রপ্তানি হয় না। Audit log সীমিত, dropped গণনাসহ।
- **মাঝপথ/দ্বৈত জমা:** stale `expectedVersion`-এ আসল বদল 409 ও
  অপ্রয়োগ; no-op পুনঃজমা idempotent; দ্বৈত জমায় সংস্করণ একবারই
  বাড়ে। PostgreSQL প্রথম-সারি race insert-then-lock-এ বন্ধ
  (কোড-পাঠে; আসল DB-তে অপ্রমাণিত)।
- **Body/query actor জালিয়াতি:** body-তে `actorId` বসানো বা query-তে
  অন্যের নাম — উপেক্ষিত, host session-এর actor-ই সত্য। Null
  body/query-তে ধরা-পড়া ত্রুটি-আকার, অজানা method 404।
- **রপ্তানিতে গোপন ক্ষেত্র:** `createdBy`, ব্যবহারকারী, বরাদ্দ,
  সেশন — কোনোটিই গ্রিড/রপ্তানিতে নেই (QA গভীর-স্ক্যানসহ)।

## বাকি ঝুঁকি / আটকানো (পাস বলে চালানো হয়নি)

- আসল PostgreSQL-এ migration ০০০৬ প্রয়োগ, RLS, append-only trigger
  (UPDATE/DELETE/TRUNCATE), প্রথম-সারি race ও rollback — পরিবেশে
  আসল DB নেই বলে অপ্রমাণিত; store শুধু recording fake-pool-এ যাচাই।
- বহু-instance-এ সংস্করণ ভাগ: PG স্তর তৈরি, wiring বাকি; এক
  instance-এর সংস্করণ অন্য instance জানবে না wiring ছাড়া।
- পুরোনো `GET /rbac/matrix` route ও `updateCustomRole`/
  `deleteCustomRole`-এর superset ফাঁক: এই দলের ফাইলের বাইরে,
  coordinator wiring তালিকায় — mount না হওয়া পর্যন্ত পুরোনো পথের
  ঝুঁকি জীবন্ত।
- পর্দার গ্রিড (বাংলা/ইংরেজি, মোবাইল) এই দলের বাইরে; তথ্য-চুক্তি
  তৈরি, পর্দা থেকে লুকানো বোতামের API সরাসরি ডাক এই স্তরে আটকায়।
- হার-সীমা (rate limit) রপ্তানি/কোষ-পথে host-এর দায়িত্ব; audit cap
  স্মৃতি বাঁধে, কিন্তু বন্যা ঠেকানো wiring-এর কাজ।
