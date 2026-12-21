# ধাপ ২১১–২১৫ — ক্লাস: Architect নকশা

## পরিধি ও সীমানা
সব প্রতিষ্ঠান-ধরনের ক্লাস তৈরি, নামকরণ, ক্রম, সক্রিয়-নিষ্ক্রিয় অবস্থা ও
সদস্য-সংযোগের ভিত্তি। ধরন অনুযায়ী ক্লাসের অর্থ আলাদা, এক ছাঁচ অন্য ধরনে
চাপানো হয় না:

| প্রতিষ্ঠান-ধরন | ক্লাসের অর্থ (`kind`) |
|---|---|
| `kindergarten` | `level` (Play/Nursery/KG স্তর) |
| `primary_school`, `school` | `grade` (শ্রেণি) |
| `college` | `year` (বর্ষ) |
| `school_and_college` | `grade` / `year` |
| `madrasa` | `jamaat` (জামাত-স্তর) |
| `university` | `semester_cohort` (সেমিস্টার-দল) |
| `polytechnic` | `semester` (পর্ব) |
| `coaching` | `batch` (ব্যাচ) |
| `custom` | `custom` (প্রতিষ্ঠান নিজে অর্থ ঠিক করে) |

বাদ: শিক্ষার্থী ভর্তি (admission), রুটিন, ফল হিসাব, সেকশন (২১৬–২২০),
বিষয় (২২১–২২৫)। ক্লাস hard-delete কখনো নয় — নিষ্ক্রিয় করলেও সদস্য ও
ইতিহাস থাকে। কাজ শুধু `apps/api/src/modules/academic/classes/` ও এই
বিষয়ের তিনটি ডকে (নকশা/QA/Security)। Shared wiring, OpenAPI, PROGRESS,
institution মডিউলের onboarding-ক্লাসে হাত নয়; দুই স্তরের মিলন
Coordinator-এর কাজ। গ্রাহক ০, আয় ০, পাইলট ০।

## প্রমাণিত ফাঁক (কোড বদলের আগে probe, ২০২৬-১২-২১)
`modules/academic/` ডিরেক্টরিই ছিল না; `academic_class` apps/packages-এ
০টি মিল। Institution মডিউলে onboarding-এর সময় `institution_classes`
স্বয়ংক্রিয় তৈরি হয়, কিন্তু ক্লাসের নিজস্ব জীবনচক্র — ধরন-অনুযায়ী
অর্থ, ক্রম বদল, ধারণক্ষমতা, দায়িত্বপ্রাপ্ত শিক্ষক, সদস্য-সংযোগ,
নিষ্ক্রিয়করণের নিয়ম, ভূমিকা-ভিত্তিক দৃশ্যমানতা — কোথাও ছিল না।

## অপরিবর্তনীয় নিয়ম (spec ২১১–২১৫)
1. **নাম/কোড অনন্য কোন পরিধিতে:** `(tenant, institution, academicYear)`
   পরিধিতে `code`, বাংলা নাম ও ইংরেজি নাম (trim + case-fold স্বাভাবিকীকরণে)
   অনন্য — নিষ্ক্রিয় ক্লাসসহ, যাতে ইতিহাসের সঙ্গে সংঘর্ষ না হয়। অন্য
   tenant/প্রতিষ্ঠান/বছরে একই কোড বৈধ।
2. **ক্রম:** `ordinal` পরিধিতে সক্রিয় ক্লাসগুলোর মধ্যে অনন্য। ক্রম বদল
   শুধু পূর্ণ তালিকা দিয়ে (exact permutation); আংশিক/দ্বৈত/বাইরের id হলে
   `ORDER_CONFLICT`, আংশিক লেখা হয় না। একক সম্পাদনায় ordinal বদলানো
   যায় না — ক্রম বদলের একমাত্র পথ reorder।
3. **শিক্ষার্থীসহ নিষ্ক্রিয়:** সক্রিয় সদস্য থাকলে স্পষ্ট স্বীকৃতি
   (`acknowledgeMembers`) ছাড়া `CLASS_HAS_MEMBERS`। নিষ্ক্রিয় ক্লাসে নতুন
   সদস্য, শিক্ষক বদল বা অন্য কার্যক্রম নয় (`CLASS_INACTIVE`); সদস্য-ইতিহাস
   ও পড়া থাকে। পুনঃসক্রিয় করলে আগের ক্রমে ফেরে (ordinal সংরক্ষিত;
   সংঘর্ষ হলে তালিকার শেষে)।
4. **কাঠামো-তালা:** সদস্য (ইতিহাসসহ) থাকলে `kind`, প্রতিষ্ঠান-ধরন,
   শিক্ষাবর্ষ বা কোড বদলানো যায় না (`STRUCTURE_LOCKED`)। নাম, ধারণক্ষমতা
   (সক্রিয় শিক্ষার্থীর নিচে নয়), দায়িত্বপ্রাপ্ত শিক্ষক বদলানো যায়।
5. **ধারণক্ষমতা:** থাকলে সক্রিয় শিক্ষার্থী-সদস্য তার বেশি নয়
   (`CLASS_FULL`)। শিক্ষক/অভিভাবক সদস্য ধারণক্ষমতায় গণনা হয় না।

## সিদ্ধান্ত
- **তথ্য মডেল:** `academic_class_levels` (স্তর-দল, ঐচ্ছিক),
  `academic_classes`, `academic_class_memberships` (student/teacher/
  guardian, active/ended — শেষ করা সদস্য মোছা হয় না, পুনঃযোগে নতুন সারি),
  `academic_class_audit` (append-only)। সব সারিতে `tenant_id`; composite
  `(tenant_id, id)` FK, RLS forced, app role-এর permissive policy নেই।
  Spec-এর `classes/class_levels/class_memberships` নামের বদলে prefix —
  institution-এর টেবিলের সঙ্গে সংঘর্ষ এড়াতে।
- **অনুমতি-সারণি:** তৈরি/সম্পাদনা/ক্রম/নিষ্ক্রিয়/সদস্য-যোগ-শেষ শুধু
  `owner`/`admin`। পড়া: owner/admin/staff সব; `teacher` শুধু নিজের
  (দায়িত্বপ্রাপ্ত বা শিক্ষক-সদস্য) ক্লাস; `student`/`guardian` শুধু নিজের
  সদস্য-ক্লাস (শিশু-তথ্য সীমা); অন্য ক্লাস তাদের কাছে `NOT_FOUND`।
  সদস্য-তালিকা owner/admin ও ওই ক্লাসের শিক্ষক; শিক্ষার্থী অন্য
  শিক্ষার্থীর তালিকা দেখে না। Ops (`isOps`) শুধু পড়ে, কখনো বদলায় না।
  Actor host session থেকে; body/query-র ভূমিকা/tenant উপেক্ষা।
- **Tenant বিচ্ছিন্নতা:** অন্য tenant-এর ক্লাস পড়া/বদল/সদস্য-যোগ সব
  `NOT_FOUND` (অস্তিত্ব ফাঁস নয়)। Id এলোমেলো UUID; কোড দিয়ে খোঁজার
  endpoint নেই (কোড অনুমানে তথ্য টানা বন্ধ)।
- **দ্বৈত জমা:** তৈরি `idempotencyKey`-তে একই ফল ফেরত (`duplicate: true`),
  ভিন্ন payload-এ `IDEMPOTENCY_CONFLICT`। সদস্য-যোগে সক্রিয় সদস্য থাকলে
  একই সারি ফেরত। সম্পাদনায় `expectedVersion` মিল না হলে
  `VERSION_CONFLICT` (একসঙ্গে দুই সম্পাদনা নীরবে হারায় না)।
- **Audit আগে:** প্রতিটি বদলে audit লেখা; host-এর audit sink ব্যর্থ হলে
  পুরো বদল ফিরে যায় (`AUDIT_UNAVAILABLE`), আংশিক অবস্থা থাকে না।
  Audit-এ গোপন তথ্য নেই — শুধু কে, কী, কোন ক্লাস, আগের/পরের সারাংশ।
- **যাচাই:** নাম ১–১২০ অক্ষর (বাংলা ও ইংরেজি দুটোই বাধ্যতামূলক), কোড
  `^[a-z0-9][a-z0-9-]{0,31}$`, বছর ২০০০–২১০০, ধারণক্ষমতা ১–৫০০ বা null,
  খোঁজার লেখা সর্বোচ্চ ১০০ অক্ষর, তালিকা পৃষ্ঠা সর্বোচ্চ ১০০। অজানা
  field ফেলে দেওয়া হয় (mass-assignment নয়: `status`/`tenantId`/`role`
  body থেকে আসে না)। ত্রুটি-বার্তা বাংলা+ইংরেজি, স্থির code-সহ।
- **হার সীমা:** বদলের অনুরোধ actor-প্রতি মিনিটে ১২০; তার বেশি
  `RATE_LIMITED` (429)।

## API ও পর্দা (ধাপ ২১৩)
`POST/GET /api/academic/classes`, `GET/PATCH /api/academic/classes/{id}`,
`POST …/{id}/deactivate|reactivate`, `POST /api/academic/classes/reorder`,
`POST/GET …/{id}/members`, `POST …/{id}/members/{membershipId}/end`,
`POST/GET /api/academic/class-levels`, `GET …/{id}/audit` — pure handler;
shared wiring/OpenAPI Coordinator-এর, wired না হওয়া পর্যন্ত live দাবি নয়।
পর্দা: প্রশাসকের ক্লাস-তালিকা, শিক্ষকের নিজ ক্লাস, শিক্ষার্থীর ক্লাস-দৃশ্য
— বাংলা/ইংরেজি দুই লেবেল, খালি অবস্থা সৎ, অবস্থা পাঠ্য-লেবেলে (রং-মাত্র
নয়), touch target ≥৪৪px, মোবাইলে ভাঙে না, HTML escape করা।

## সৎ সীমা
In-memory reference store; migration আসল PostgreSQL-এ চালানো হয়নি।
Institution onboarding-ক্লাসের সঙ্গে একীকরণ, session/wiring, অভিভাবক-শিশু
সংযোগের আসল উৎস — Coordinator/host-এর কাজ। Wired না হওয়া পর্যন্ত কোনো
পথ live দাবি করা হয় না।
