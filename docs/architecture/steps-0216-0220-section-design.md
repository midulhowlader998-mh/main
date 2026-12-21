# ধাপ ২১৬–২২০ — সেকশন: Architect নকশা

## পরিধি ও সীমানা
ক্লাসের ভেতরে সেকশন/শাখা তৈরি, শিক্ষার্থী বণ্টনের ভিত্তি, শ্রেণি-শিক্ষক
নির্ধারণ, ধারণক্ষমতা ও সেকশন বদলের নিয়ম — স্কুল, কলেজ, মাদ্রাসা,
বিশ্ববিদ্যালয়, পলিটেকনিক, কোচিং সবার ক্ষেত্রে একই কাঠামো (সেকশন ক্লাসের
ভেতরের ভাগ; ধরন-অনুযায়ী ক্লাসের অর্থ ধাপ ২১১–২১৫-এর বিষয়, এখানে
পুনরাবৃত্তি নয়)। বাদ: ভর্তির সিদ্ধান্ত, রুটিনের ঘর বণ্টন, উপস্থিতি।
শিক্ষার্থীকে নীরবে সরানো নয় — প্রতিটি বদলে কারণ বাধ্যতামূলক ও ইতিহাস
থাকে। সেকশন hard-delete কখনো নয় (খালি হলেও নিষ্ক্রিয়; ইতিহাস থাকে)।
কাজ শুধু `apps/api/src/modules/academic/sections/` ও এই বিষয়ের তিনটি
ডকে (নকশা/QA/Security)। Shared wiring, OpenAPI, PROGRESS,
`academic/index.js`-এ হাত নয়; মিলন Coordinator-এর কাজ। গ্রাহক ০,
আয় ০, পাইলট ০।

## প্রমাণিত ফাঁক (কোড বদলের আগে probe, ২০২৬-১২-২১)
`modules/academic/sections/` ডিরেক্টরিই ছিল না; `academic_section`
apps/packages-এ ০টি মিল। ক্লাস মডিউলে সদস্য-ভিত্তি আছে, কিন্তু ক্লাসের
ভেতরে শাখা, ধারণক্ষমতা-ভিত্তিক বণ্টন, শ্রেণি-শিক্ষক বা বদল-ইতিহাস
কোথাও ছিল না।

## অপরিবর্তনীয় নিয়ম (spec ২১৬–২২০)
1. **নাম/কোড অনন্য কোন পরিধিতে:** `(tenant, class)` পরিধিতে `code`,
   বাংলা নাম ও ইংরেজি নাম (trim + case-fold) অনন্য — নিষ্ক্রিয়
   সেকশনসহ। অন্য ক্লাস/tenant-এ একই কোড (যেমন "a") বৈধ।
2. **এক শিক্ষার্থী, এক সেকশন:** এক ক্লাসে শিক্ষার্থীর সর্বোচ্চ একটি
   সক্রিয় সেকশন-সদস্যপদ (`ALREADY_ALLOCATED`)। বদল মানেই পুরোনো সারি
   `ended` + নতুন সারি, একই `transferId` দিয়ে বাঁধা — ইতিহাস মোছা নয়।
3. **ধারণক্ষমতা:** থাকলে সক্রিয় সদস্য তার বেশি নয় (`SECTION_FULL`)।
   শেষ আসনের জন্য একসঙ্গে দুটি অনুরোধে একজনই পায় (service-এর
   লেনদেন-সীমানা synchronous; PostgreSQL-এ সেকশন সারি
   `SELECT … FOR UPDATE` + trigger — migration-এ লেখা)। ধারণক্ষমতা
   সক্রিয় সদস্যের নিচে নামানো যায় না।
4. **বণ্টন (allocate):** `balanced` নীতিতে ক্লাসের সক্রিয় সেকশনগুলোতে
   সবচেয়ে কম ভরা সেকশনে আগে — পুরো ব্যাচ এক লেনদেনে; একজনও আগে থেকে
   অন্য সেকশনে থাকলে বা মোট আসন না কুলালে কিছুই লেখা হয় না।
5. **শ্রেণি-শিক্ষক:** প্রতি সেকশনে সর্বোচ্চ একজন সক্রিয় `primary`
   (শ্রেণি-শিক্ষক); বদল মানে পুরোনো সারি `ended`, নতুন সারি। সহকারী
   (`assistant`) একাধিক হতে পারে। শিক্ষক ছাড়া সেকশন বৈধ — পর্দায়
   সৎভাবে "শিক্ষক নির্ধারিত নয়" দেখায়, বানানো নাম নয়।
6. **নিষ্ক্রিয়করণ:** সক্রিয় সদস্য থাকলে স্পষ্ট স্বীকৃতি
   (`acknowledgeMembers`) ছাড়া `SECTION_HAS_MEMBERS`। নিষ্ক্রিয়
   সেকশনে নতুন সদস্য, বদল করে ঢোকা বা শিক্ষক বদল নয়
   (`SECTION_INACTIVE`); ইতিহাস পড়া থাকে। পুনঃসক্রিয় করলে আগের
   ক্রমে ফেরে (সংঘর্ষ হলে শেষে)।
7. **কাঠামো-তালা:** সেকশনের `classId`/`institutionId` কখনো বদলায় না;
   সদস্য-ইতিহাস থাকলে `code`-ও নয় (`STRUCTURE_LOCKED`)। নাম,
   ধারণক্ষমতা, শিক্ষক বদলানো যায়।
8. **শিশু ও অভিভাবক:** সদস্য যোগ/বদল/শেষে শিক্ষার্থী অপ্রাপ্তবয়স্ক
   (`isMinor`, নিরাপদ default `true`) হলে অভিভাবক-জানানোর
   **অভিপ্রায়** (`guardianNotice: pending_host_delivery`) audit-এ
   লেখা হয় — পাঠানো হয়েছে বলে দাবি নয়, পৌঁছে দেওয়া host-এর কাজ।

## সিদ্ধান্ত
- **তথ্য মডেল:** `academic_sections`, `academic_section_memberships`
  (class_id denormalised — এক-ক্লাসে-এক-সেকশন partial unique index-এর
  জন্য), `academic_section_teachers`, `academic_section_audit`
  (append-only)। সব সারিতে `tenant_id`; composite `(tenant_id, id)`
  FK (ক্লাসের দিকেও — classes migration আগে চলতে হবে), RLS forced,
  app role-এর permissive policy নেই। Spec-এর
  `sections/section_memberships/section_teachers` নামের বদলে prefix —
  অন্য মডিউলের টেবিলের সঙ্গে সংঘর্ষ এড়াতে।
- **ক্লাস-যাচাই port:** host `classLookup(tenantId, classId)` দিলে
  সেকশন তৈরিতে ক্লাসের অস্তিত্ব, একই প্রতিষ্ঠান ও সক্রিয় অবস্থা
  যাচাই হয় (`NOT_FOUND`/`CLASS_INACTIVE`)। Port না থাকলে classId
  অস্বচ্ছ থাকে — wiring-এর সময় Coordinator-কে port বাঁধতেই হবে,
  নইলে ক্লাস-অস্তিত্ব অপ্রমাণিত (সৎ সীমায় লেখা)। সেকশন-বদল সবসময়
  একই ক্লাসের ভেতরে — অন্য ক্লাস/প্রতিষ্ঠান/tenant-এর সেকশনে বদল
  `NOT_FOUND` (অস্তিত্ব ফাঁস নয়), port থাকুক বা না থাকুক।
- **অনুমতি-সারণি:** তৈরি/সম্পাদনা/ক্রম/নিষ্ক্রিয়/সদস্য/বদল/শিক্ষক
  শুধু `owner`/`admin`। পড়া: owner/admin/staff সব সেকশনের মেটাডেটা;
  `teacher` শুধু নিজের সেকশন (primary/assistant); `student` শুধু
  নিজের সেকশন; `guardian` শুধু নিজের সন্তানের সেকশন (host session-এর
  `childIds` থেকে — body/query থেকে কখনো নয়)। অন্য সেকশন তাদের কাছে
  `NOT_FOUND`। **সদস্য-তালিকা** শুধু owner/admin ও ওই সেকশনের শিক্ষক
  (শিশু-তথ্য সীমা); শিক্ষার্থী/অভিভাবক/staff/ops সহপাঠীর তালিকা দেখে
  না। Ops (`isOps`) মেটাডেটা ও audit পড়ে, কখনো বদলায় না।
  Actor host session থেকে; body/query-র ভূমিকা/tenant উপেক্ষা।
- **দ্বৈত জমা:** তৈরি ও বদল `idempotencyKey`-তে একই ফল ফেরত
  (`duplicate: true`), ভিন্ন payload-এ `IDEMPOTENCY_CONFLICT`।
  একই সেকশনে আবার যোগ করলে একই সারি ফেরত। সম্পাদনায়
  `expectedVersion` মিল না হলে `VERSION_CONFLICT`।
- **Audit আগে:** প্রতিটি বদলে audit লেখা; host-এর audit sink ব্যর্থ
  হলে পুরো বদল (বণ্টন/বদলসহ) ফিরে যায় (`AUDIT_UNAVAILABLE`)।
  Audit-এ গোপন তথ্য নেই — কে, কী, কোন সেকশন, গণনা/কারণ-শ্রেণি।
- **যাচাই:** নাম ১–১২০ অক্ষর (বাংলা ও ইংরেজি দুটোই বাধ্যতামূলক), কোড
  `^[a-z0-9][a-z0-9-]{0,31}$`, ধারণক্ষমতা ১–৫০০ বা null, বদল/শেষের
  কারণ ১–৩০০ অক্ষর বাধ্যতামূলক (নীরব সরানো নয়), বণ্টন ব্যাচ সর্বোচ্চ
  ৫০০ শিক্ষার্থী, খোঁজার লেখা সর্বোচ্চ ১০০ অক্ষর, তালিকা পৃষ্ঠা
  সর্বোচ্চ ১০০। অজানা field ফেলে দেওয়া হয় (mass-assignment নয়)।
  ত্রুটি-বার্তা বাংলা+ইংরেজি, স্থির code-সহ।
- **ক্রম:** `ordinal` ক্লাসের সক্রিয় সেকশনগুলোর মধ্যে অনন্য; বদল
  শুধু পূর্ণ তালিকা দিয়ে (exact permutation), নইলে `ORDER_CONFLICT`,
  আংশিক লেখা হয় না।
- **হার সীমা:** বদলের অনুরোধ actor-প্রতি মিনিটে ১২০; তার বেশি
  `RATE_LIMITED` (429)।

## API ও পর্দা (ধাপ ২১৮)
`POST/GET /api/academic/sections`, `GET/PATCH /api/academic/sections/{id}`,
`POST …/{id}/deactivate|reactivate`, `POST /api/academic/sections/reorder`,
`POST /api/academic/sections/allocate`,
`POST/GET …/{id}/members`, `POST …/{id}/members/{membershipId}/end`,
`POST …/{id}/members/{membershipId}/move`,
`POST/GET …/{id}/teachers`, `POST …/{id}/teachers/{teacherId}/end`,
`GET …/{id}/audit` — pure handler; shared wiring/OpenAPI
Coordinator-এর, wired না হওয়া পর্যন্ত live দাবি নয়।
পর্দা: ক্লাসের ভেতরে সেকশন-বোর্ড ও শিক্ষার্থীর নিজ সেকশন-দৃশ্য —
বাংলা/ইংরেজি দুই লেবেল, খালি অবস্থা সৎ, পূর্ণ/শিক্ষকহীন অবস্থা
পাঠ্য-লেবেলে (রং-মাত্র নয়), touch target ≥৪৪px, মোবাইলে ভাঙে না,
HTML escape করা।

## সৎ সীমা
In-memory reference store; migration আসল PostgreSQL-এ চালানো হয়নি।
Session/wiring, `classLookup` port বাঁধা, অভিভাবক-জানানো পৌঁছে দেওয়া
ও অভিভাবক-শিশু সংযোগের আসল উৎস — Coordinator/host-এর কাজ। Wired না
হওয়া পর্যন্ত কোনো পথ live দাবি করা হয় না।
