# ধাপ ৩৪১–৩৪৫ — শিক্ষক ড্যাশবোর্ড: Architect নকশা

গ্রাহক ০, আয় ০, পাইলট ০। মডিউল:
`apps/api/src/modules/learning/teacher-dashboard/` — routes factory
আছে, shared wiring হয়নি (Coordinator-এর কাজ); live দাবি করা হচ্ছে না।

## উদ্দেশ্য ও কঠোর নিয়ম

শিক্ষকের নিজের শ্রেণি, বিষয়, বাকি খাতা, দুর্বল বিষয় ও আসন্ন কাজ এক
পর্দায় সৎ সংখ্যায়। নিয়ম:

- প্রতিটি সংখ্যা কেবল বাঁধা source port-এর আসল সারি থেকে গণনা করা;
  caller-এর পাঠানো সংখ্যা, সাজানো পরিসংখ্যান বা অনুমান কখনো নয়।
- প্রতিটি কার্ডের সংখ্যার পেছনে আসল তালিকা/বিবরণের পথ (`href`) থাকে;
  সংখ্যা আছে কিন্তু তালিকা নেই — এমন অবস্থা নেই।
- Port না বাঁধা, ব্যর্থ বা ভুল আকারের উত্তর দিলে সেই অংশ সৎ
  `blocked` (সংখ্যা `null`), পুরোনো বা বানানো সংখ্যা নয়। একটি অংশ
  ব্যর্থ হলেও বাকি অংশ চলে (অর্ধেক লোড ব্যর্থ প্রান্তিক অবস্থা);
  তবে মূল scope (assignment) না পেলে পুরো উত্তর ৫০৩, কারণ কার
  শ্রেণি দেখানো হবে তা-ই জানা নেই।
- শিক্ষক কেবল নিজের দায়িত্বপ্রাপ্ত শ্রেণি দেখেন। অন্য শিক্ষকের
  শ্রেণি তালিকায় আসে না, সরাসরি চাইলে ৪০৪ (অস্তিত্ব ফাঁস নয়)।
  শিক্ষার্থী/অভিভাবক/ops এই পর্দা দেখেন না (৪০৩)। প্রতিষ্ঠান
  প্রশাসকের সব-শ্রেণি সমষ্টি কেবল `assignments.listForTenant` port
  বাঁধা থাকলে; না বাঁধা থাকলে সৎ ৫০৩, শিক্ষকের পথ দিয়ে নয়।
- শিশু-তথ্য সর্বনিম্ন: উত্তরে শিক্ষার্থীর নাম, যোগাযোগ, বয়স,
  যন্ত্র বা ব্যক্তিগত পরিচয় নেই — কেবল শ্রেণি/বিষয় পরিচয়, শিরোনাম,
  গণনা ও জমার পরিচয়সূত্র। Port বেশি ক্ষেত্র পাঠালেও ছেঁটে ফেলা হয়।
- ছোট-দল দমন (small-group suppression): ৫ জনের কম দলের গড় বা
  দুর্বল-বিষয় সংখ্যা দেখানো হয় না (`suppressed`, সংখ্যা `null`) —
  ছোট শ্রেণিতে গড় থেকে ব্যক্তিকে চেনা যাওয়া ঠেকাতে। শ্রেণির মোট
  শিক্ষার্থী ৫-এর কম জানা থাকলে দুর্বল বিষয় ও গড় দুটোই দমন হয়।
- এই মডিউলে কোনো লেখার পথ নেই: নম্বর বদল, খাতা দেখা শেষ ঘোষণা
  বা assignment বদল এখান থেকে সম্ভব নয় (অন্য পদ্ধতি ৪০৫)।
- Actor, tenant ও ভূমিকা কেবল host session থেকে; query/body-র
  `tenantId`/`teacherId`/`role`/সংখ্যা ফেলে দেওয়া হয়।
- প্রতিটি সফল পাঠে audit hook; hook ব্যর্থ হলে ৫০৩ ও কোনো তথ্য
  ফেরত নয় (fail-closed)।

## Source port চুক্তি (Coordinator বাঁধবেন)

সব port-এ প্রথম যুক্তি `tenantId`; tenant মেলানো port-এর দায়িত্ব,
তবু service ফেরত সারি নিজের শ্রেণি-পরিধি দিয়ে আবার ছাঁটে
(defence in depth)।

| Port | ফেরত | না বাঁধা/ব্যর্থ হলে |
|---|---|---|
| `assignments.listForTeacher(tenantId, teacherId)` | `[{classId, subjectId?, classTitleBn, classTitleEn, subjectTitleBn?, subjectTitleEn?, status?}]` | পুরো ড্যাশবোর্ড ৫০৩ `ASSIGNMENTS_UNAVAILABLE` |
| `assignments.listForTenant(tenantId)` (কেবল প্রশাসক) | একই আকার | প্রশাসকের উত্তর ৫০৩ `ADMIN_SCOPE_UNAVAILABLE` |
| `roster.countForClass(tenantId, classId)` | `{learnerCount}` বা সংখ্যা | ওই শ্রেণির গণনা `blocked`; মোট শিক্ষার্থীও `blocked` (আংশিক যোগফলকে মোট বলে চালানো নয়) |
| `marking.listPending(tenantId, {teacherId, classIds})` | `[{id, classId, subjectId?, kind, submittedAt?}]` | বাকি-খাতা অংশ `blocked`; `/pending` পথে ৫০৩ |
| `weakTopics.listForClass(tenantId, classId)` | `[{topicId, titleBn, titleEn, affectedLearners, mistakeCount?}]` | ওই শ্রেণির দুর্বল-বিষয় অংশ `blocked` |
| `results.summaryForClass(tenantId, classId)` | `{assessedLearners, averagePercent}` | গড় অংশ `blocked` |
| `upcoming.listForTeacher(tenantId, teacherId, classIds)` | `[{id, classId, kind, titleBn, titleEn, dueAt?}]` | আসন্ন-কাজ অংশ `blocked` |
| `widgets.listForTeacher(tenantId, teacherId)` | `[{key, position, visible}]` | উপস্থাপনার default ক্রম, `source:"default"` লেখা থাকে (কোনো সংখ্যা নয়) |
| `auditSink(row)` | — | ৫০৩ `AUDIT_UNAVAILABLE`, তথ্য ফেরত নয় |

`status:"inactive"` assignment বাদ যায়। ভুল আকারের সারি বাদ যায় ও
`degraded:true` চিহ্ন থাকে — নীরবে হারিয়ে যায় না। একই
শ্রেণি+বিষয় দ্বৈত সারি একবারই গণনা হয়।

## API পথ (factory, wired নয়)

- `GET /api/dashboard/teacher?limit&offset&locale&format=screen`
  — কার্ড: শ্রেণি সংখ্যা (+তালিকা), মোট শিক্ষার্থী, বাকি খাতা
  সংখ্যা (+প্রথম সারিগুলো ও `/pending` পথ), আসন্ন কাজ; শ্রেণি
  তালিকার প্রতিটি সারিতে নিজের গণনা/অবস্থা ও বিবরণের পথ।
  `limit` ১–১০০ (default ৫০), `offset` ≥০; বাইরে গেলে ৪২২।
  অনেক শ্রেণি থাকলেও মোট সংখ্যা আসল সারি থেকেই, পৃষ্ঠা ছাঁটা।
- `GET /api/dashboard/teacher/classes/{id}` — নিজের শ্রেণির বিবরণ:
  শিক্ষার্থী গণনা, বাকি খাতা (ওই শ্রেণির সারি), দুর্বল বিষয়
  (দমন নিয়মসহ), গড় (দমন নিয়মসহ)। নিজের নয়/নেই → ৪০৪।
- `GET /api/dashboard/teacher/pending?classId&limit&offset` —
  বাকি খাতার আসল তালিকা ও মোট; `classId` নিজের না হলে ৪০৪।
  খালি তালিকা মানেই সৎ "সব খাতা দেখা শেষ" — কেবল port বাঁধা ও
  সারি শূন্য হলেই এই বার্তা; blocked অবস্থায় এই দাবি নয়।

ত্রুটি: স্থির code + bn/en বার্তা; বার্তায় অন্যের পরিচয় বা সারির
তথ্য থাকে না। Rate limit প্রতি actor-এ বাঁধা (৪২৯)।

## পর্দা

মূল পর্দা, শ্রেণির বিবরণ, বাকি খাতার তালিকা — একই service view
থেকে screen model ও HTML, তাই পর্দার সংখ্যা আর API-র সংখ্যা একই।
bn/en, সৎ খালি/blocked/suppressed অবস্থা লেখায় (কেবল রঙে নয়),
সব মান escape করা, স্পর্শ-লক্ষ্য ≥৪৪px, ছোট পর্দায় কার্ড ভাঙে না
(flex-wrap)। শ্রেণি ছাড়া শিক্ষকের পর্দায় সৎ খালি বার্তা, ভুয়া
শ্রেণি/ছাত্র নয়।

## তথ্য মডেল (migration, আসল PostgreSQL-এ চালানো হয়নি)

Spec-এর নামগুলো `teacher_dashboard_` উপসর্গে (পাশের topic একই
module-এ সমান্তরালে কাজ করে বলে): `teacher_dashboard_assignments`,
`teacher_dashboard_class_summaries`,
`teacher_dashboard_pending_marking_queue`,
`teacher_dashboard_widgets`, `teacher_dashboard_audit`। প্রতিটি
সারিতে `tenant_id`; RLS enable+force, app role-এর জন্য permissive
policy নেই (Coordinator wiring-এ scoped policy যোগ করবেন)।
`class_summaries`-এ CHECK: মূল্যায়িত ৫-এর কম হলে গড় `NULL` —
দমন নিয়ম তথ্যস্তরেও বাঁধা। Pending সারিতে শিক্ষার্থীর পরিচয়/
নাম/যোগাযোগের কোনো কলাম নেই, কেবল জমার পরিচয়সূত্র। Summary
হলো source থেকে হিসাবের সংরক্ষিত অনুলিপি, দ্বিতীয় সত্য নয়।

## প্রান্তিক অবস্থা → প্রত্যাশিত আচরণ

- শ্রেণি ছাড়া শিক্ষক: ২০০, খালি তালিকা, সংখ্যা শূন্য (আসল সারি
  থেকে), সৎ খালি বার্তা; বাকি খাতা/আসন্ন অংশও খালি বা blocked।
- সব খাতা দেখা শেষ: pending মোট ০ ও খালি তালিকা, বার্তা সৎ।
- অনেক শ্রেণি: পৃষ্ঠা-ছাঁটা তালিকা, মোট আসল; মোট শিক্ষার্থী কেবল
  সব শ্রেণির গণনা পেলেই, নইলে blocked।
- অর্ধেক লোড ব্যর্থ: ব্যর্থ অংশ blocked + সংখ্যা null, বাকি অংশ
  আসল সংখ্যাসহ; পুরো পর্দা ভাঙে না, ভুয়া সাফল্যও নয়।
- ছোট শ্রেণি: গড়/দুর্বল বিষয় suppressed, সংখ্যা ফাঁস নয়।
- Port অন্য শিক্ষকের সারি ফেরত দিলে: পরিধির বাইরের সারি ছাঁটা,
  গণনায় আসে না।

## আটকানো (সৎ)

Shared wiring/OpenAPI, আসল port বাঁধা, আসল PostgreSQL-এ
migration/RLS প্রমাণ, আসল যন্ত্রে মোবাইল পর্দা — হয়নি।
গ্রাহক ০, আয় ০, পাইলট ০।

## Wiring অবস্থা (merge)

Shared wiring হয়েছে (`wiring-steps-0341-0365.js`, merge QA
`docs/qa/steps-0341-0365-merge-qa.md`): assignments/roster/
marking/weakTopics/results আসল store-এ বাঁধা, audit chain বাঁধা;
upcoming/widgets আটকানো সৎ (blocked/default)। আসল PostgreSQL
migration/RLS প্রমাণিত নয়।
