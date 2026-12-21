# ধাপ ৩১–৩৫ — অনুমতি ম্যাট্রিক্স: Architect নকশা

## পরিধি ও সত্য-উৎস

কোন ভূমিকা কোন কাজ করতে পারবে তার গ্রিডই এই বিষয়। ভূমিকা তৈরি/বরাদ্দ
ভূমিকা বিষয়ের (ধাপ ২৬–৩০); এখানে ভূমিকার ক্ষমতার সীমানা, গ্রিডের
সত্য-উৎস, কোষ (cell) যোগ/তোলা, রপ্তানি, সংস্করণ ও cache অকার্যকরকরণ।

বিদ্যমান ভিত্তি (পুনরাবৃত্তি নয়, তার ওপর ফাঁক বন্ধ): `catalog.js`-এ
৭১টি অনুমতি (platform ২৫ + tenant ৪৬), ৯টি system ভূমিকা, ১৯৮টি
grant; default-deny, wildcard নেই, runtime উত্তরাধিকার (inheritance)
নেই — প্রতিটি ভূমিকার সেট স্পষ্ট; platform ও tenant scope কখনো একে
অপরকে সন্তুষ্ট করে না; tenant custom ভূমিকায় শুধু delegatable tenant
অনুমতি; `service.js`-এ assign/revoke-এ subset, একক covering assignment,
delegation সীমা। এই নকশা catalog বদলায় না।

## পাওয়া ফাঁক (এই ধাপে বন্ধ)

১. **সংস্করণ/cache নেই:** ম্যাট্রিক্স বদলালে পুরোনো সেশন/cache-এ ধরা
কার্যকর অনুমতি বাতিল করার কোনো সংস্করণ-চিহ্ন ছিল না (README-তেও
সীমাবদ্ধতা লেখা ছিল)।
২. **platform ম্যাট্রিক্স ফাঁস:** `GET /rbac/matrix` tenantId ছাড়া ডাকলে
যেকোনো লগইন-করা ব্যবহারকারী পুরো platform ম্যাট্রিক্স পেত — কোনো
`platform.rbac.read` যাচাই ছিল না।
৩. **custom ভূমিকা সম্পাদনায় নিচু সম্পাদকের পথ:** `updateCustomRole`
শুধু নতুন সেট actor-এর subset কিনা দেখে; `tenant.rbac.custom.update`
ধরা নিচু custom-ভূমিকার actor richer custom ভূমিকা shrink/rename
করতে পারত, আর `deleteCustomRole`-এ subset যাচাইই নেই। কোষ-সম্পাদনায়
এই পথ বন্ধ করা হবে (নিচে); পুরোনো পথের সংশোধন wiring তালিকায়
coordinator-এর কাছে যাবে, কারণ সেই ফাইল এই দলের একচেটিয়া নয়।
৪. **কোষ-ভিত্তিক যোগ/তোলা নেই:** পুরো সেট বদল ছাড়া একটি অনুমতি
যোগ/তোলার সৎ, কারণ-সহ, সংস্করণ-সহ পথ ছিল না।
৫. **রপ্তানি/গ্রিড আকার নেই:** পর্দা ও রপ্তানির জন্য role×permission
boolean গ্রিড, বাংলা/ইংরেজি নাম, গোপন ক্ষেত্র ছাড়া রপ্তানি ছিল না।
৬. **মাঝপথে বদলে অর্ধেক প্রয়োগ:** optimistic concurrency (প্রত্যাশিত
সংস্করণ) ছিল না।

## সিদ্ধান্ত

### সত্য-উৎস ও গ্রিড
- গ্রিড তৈরি হয় একই `catalog.js` + tenant custom ভূমিকা থেকে, যেখান
  থেকে সার্ভার সিদ্ধান্ত নেয় — পর্দা/রপ্তানি আলাদা সত্য বলতে পারবে না।
- আকার: অনুমতি স্তম্ভ (code, scope, sensitive, delegatable, ইংরেজি ও
  বাংলা নাম), ভূমিকা সারি (code, system কিনা, অনুমতির তালিকা, স্তম্ভের
  সঙ্গে মেলানো boolean কোষ), গণনা (অনুমতি/ভূমিকা/grant), সংস্করণ ও
  etag (canonical JSON-এর sha256)। `createdBy`, ব্যবহারকারী, বরাদ্দ,
  সেশন — রপ্তানি/গ্রিডে কখনো নয়।
- বাংলা নাম অনুমতি-কোডের প্রতিটি অংশের বাংলা অভিধান থেকে গঠিত;
  catalog-এ নতুন অংশ এলে নাম তৈরি ব্যর্থ হবে (পরীক্ষা ধরে), নীরবে
  ইংরেজি ফেরত যাবে না।

### দেখা ও রপ্তানির ক্ষমতা
- platform গ্রিড: `platform.rbac.read` লাগবে। tenant গ্রিড:
  সেই tenant-এ `tenant.rbac.read` লাগবে। অন্য tenant-এর custom ভূমিকা
  গ্রিডে আসবে না; platform গ্রিডে tenant custom আসবে না।
- রপ্তানি একই ক্ষমতা + audit hook আগে চলবে; hook ব্যর্থ হলে রপ্তানি
  ব্যর্থ (fail-closed), কারণ রপ্তানি সংবেদনশীল পাঠ।

### কোষ যোগ/তোলা (শুধু tenant custom ভূমিকা)
- System ভূমিকা অপরিবর্তনীয়: কোষ বদলের চেষ্টা `SYSTEM_ROLE_IMMUTABLE`
  (403)। System ম্যাট্রিক্স বদল মানে catalog কোড + migration, API নয়।
- অজানা অনুমতি (wildcard `*`, `tenant.*` সহ): `UNKNOWN_PERMISSION`।
  অজানা ভূমিকা ও অন্য tenant-এর custom ভূমিকা: একই `ROLE_NOT_FOUND`
  (404) — অস্তিত্ব ফাঁস নয়। Platform অনুমতি tenant ভূমিকায়:
  `SCOPE_MISMATCH`। Non-delegatable: `PERMISSION_NOT_DELEGATABLE`।
- কারণ (reason) বাধ্যতামূলক, ৩–৫০০ অক্ষর। প্রত্যাশিত সংস্করণ দিলে
  মিল না হলে `MATRIX_VERSION_CONFLICT` (409) — অর্ধেক প্রয়োগ নয়।
- **যোগ:** actor-এর `tenant.rbac.custom.update` + বর্তমান সেট ও নতুন
  অনুমতি সব actor-এর কার্যকর সেটে থাকতে হবে (নিজের নেই এমন অনুমতি
  দেওয়া যাবে না; exceeding তালিকা ত্রুটিতে), এবং একটি মাত্র স্থায়ী
  (মেয়াদহীন) actor বরাদ্দে `custom.update`সহ পুরো নতুন সেট থাকতে হবে
  — union নয়, অস্থায়ী admin স্থায়ী grant বানাতে পারবে না।
- **তোলা:** actor-এর কার্যকর সেট বর্তমান পুরো সেটের superset হতে হবে
  (নিচু সম্পাদক richer ভূমিকা shrink করতে পারবে না)। শেষ অনুমতি
  তুললে `MATRIX_EMPTY_ROLE` (409) — খালি ভূমিকা নয়, ভূমিকা মুছতে হবে।
  অস্থায়ী actor তোলা (de-escalation) পারবে, audit-সহ।
- দ্বৈত জমা idempotent: আছে এমন অনুমতি যোগ / নেই এমন তোলা =
  `changed: false`, সংস্করণ বাড়বে না, audit ঘটনা নয়। ক্ষমতা যাচাই
  idempotent উত্তরের আগেই হয়, যাতে অননুমোদিত actor গ্রিড probe
  করতে না পারে।
- Audit ক্রম (QA loop-এ সংশোধিত): ভিতরের custom-ভূমিকা বদল আগে
  (`updateCustomRole`-এর নিজের audit দরজা commit-এর আগে, ব্যর্থ হলে
  matrix audit রেকর্ডই তৈরি হয় না — ভুয়া ইতিহাস নয়), তারপর matrix
  audit hook; hook ছুড়লে আগের ভূমিকা-রেকর্ড হুবহু ফিরিয়ে
  `matrix_change_rolled_back` নোট রেখে `AUDIT_HOOK_FAILED` — audit
  ছাড়া বদল দাঁড়ায় না। ঘটনা: `matrix_permission_granted` /
  `matrix_permission_revoked` / `matrix_exported` /
  `matrix_change_rolled_back`; `custom_role_updated`ও থাকে — দ্বৈত
  রেকর্ড ইচ্ছাকৃত, লুকানো নয়। Idempotent উত্তরের আগেও superset যাচাই
  হয়, যাতে নিচু সম্পাদক no-op উত্তরে richer সেট না পায়; stale
  `expectedVersion`সহ no-op তবু no-op-ই থাকে। Matrix audit log সীমিত
  (cap, dropped গণনা)। PostgreSQL-এ প্রথম সংস্করণ-সারি insert-then-lock
  করে race বন্ধ।

### সংস্করণ ও cache
- প্রতি (scope, tenant) সংস্করণ সংখ্যা; কোষ বদলেই বাড়ে। Etag বিষয়বস্তু
  থেকে, তাই প্রক্রিয়া পুনরায় চালু হলেও একই গ্রিডে একই etag।
- কার্যকর-অনুমতি cache: চাবি (ব্যবহারকারী, scope, tenant); প্রবেশে
  সংস্করণ + fingerprint (kill-switch অবস্থা, ব্যবহারকারীর বরাদ্দের
  id/ভূমিকা/মেয়াদ/প্রত্যাহার, সংশ্লিষ্ট custom ভূমিকার সংস্করণ ও সেট)
  + মেয়াদ (TTL ও সবচেয়ে কাছের বরাদ্দ-মেয়াদের ছোটটি)। Fingerprint
  না মিললে cache পরিবেশন হবে না — audit hook wiring না হলেও পুরোনো
  অনুমতি ফিরবে না। Module kill-switch বন্ধ থাকলে cache থেকে কখনো
  অনুমতি নয়, খালি সেট।
- `handleAuditEvent` দিয়ে assign/revoke/custom/matrix/kill-switch
  ঘটনায় সংশ্লিষ্ট প্রবেশ বাতিল; hit/miss/invalidation গণনা থাকে।
- সৎ সীমা: fingerprint যাচাই বরাদ্দ-তালিকা পড়ে, তাই cache সাশ্রয়
  সেট-মিলন/sort-এ, I/O-তে নয়। বহু-instance-এ সংস্করণ ভাগ করা
  PostgreSQL স্তরের কাজ (migration ০০০৬), আসল PostgreSQL-এ প্রয়োগ
  আটকানো থাকলে তা পাস বলে চালানো হবে না।

### PostgreSQL (migration ০০০৬, সংরক্ষিত নম্বর)
- `rbac_permission_matrix_versions`: প্রতি (scope, tenant) সংস্করণ।
- `rbac_permission_matrix_changes`: append-only কোষ-বদলের খাতা
  (actor, ভূমিকা, অনুমতি, grant/revoke, কারণ, ফল সংস্করণ)।
- দুটোতেই RLS: tenant সারি শুধু নিজের tenant প্রসঙ্গে; platform সারি
  service ভূমিকার। Audit ধরনের তালিকায় তিনটি নতুন ধরন যোগ।
- Down: নতুন টেবিল/ধরন ফেরত; নতুন ধরনের audit সারি থাকলে down
  ব্যর্থ হতে পারে — সৎভাবে লেখা, জোর করে মুছা নয়।

## হুমকি তালিকা (Security-র জন্য)

নিজের নেই এমন অনুমতি দেওয়া; union দিয়ে স্থায়ী grant; নিচু সম্পাদকের
shrink/delete; অন্য tenant-এর গ্রিড/ভূমিকা দেখা বা বদল; platform
ম্যাট্রিক্স অননুমোদিত পাঠ; wildcard/অজানা নামে grant; system ভূমিকা
বদল; পুরোনো cache/সেশনে প্রত্যাহারিত অনুমতি; রপ্তানিতে গোপন ক্ষেত্র;
audit hook ব্যর্থতায় নীরব বদল; দ্বৈত জমায় দ্বৈত সংস্করণ; প্রত্যাশিত
সংস্করণ ছাড়া মাঝপথের বদলে অর্ধেক প্রয়োগ; body-তে actorId বসিয়ে
অন্যের নামে কাজ।

## আটকানো / wiring (coordinator)

আসল PostgreSQL-এ ০০০৬ প্রয়োগ ও বহু-instance সংস্করণ; server-এ route
mount ও পুরোনো `GET /rbac/matrix`-এ ক্ষমতা-যাচাই; পুরোনো
`updateCustomRole`/`deleteCustomRole`-এ superset নিয়ম; audit hook-এ
cache invalidation বাঁধা; পর্দায় গ্রিড (বাংলা/ইংরেজি, মোবাইল) — পর্দার
তথ্য-চুক্তি এখানে তৈরি, পর্দা নিজে এই দলের ফাইলের বাইরে। গ্রাহক ০,
আয় ০, পাইলট ০।
