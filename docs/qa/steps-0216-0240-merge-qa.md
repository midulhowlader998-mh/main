# ধাপ ২১৬–২৪০ Coordinator merge QA

তারিখ: ২০২৬-১২-২১। পরিধি: সেকশন (২১৬–২২০), বিষয়
(২২১–২২৫), শিক্ষক আমন্ত্রণ (২২৬–২৩০), ওয়েবসাইট খসড়া
(২৩১–২৩৫), রুটিন (২৩৬–২৪০) — পাঁচ বিষয়ের shared wiring,
pg-proof পুনঃগণনা, OpenAPI, PROGRESS। Push করা হয়নি।
গ্রাহক ০, আয় ০, পাইলট ০।

## মডিউল পরীক্ষা (Coordinator নিজে চালিয়ে গোনা)

| বিষয় | ফল |
|---|---|
| সেকশন | ২৯/২৯ |
| বিষয় | ২৮/২৮ |
| শিক্ষক আমন্ত্রণ | ২৭/২৭ |
| ওয়েবসাইট খসড়া | ২৪/২৪ |
| রুটিন | ২২/২২ |
| মোট | ১৩০/১৩০, ব্যর্থ ০ |

## Wiring সিদ্ধান্ত

- ৮৮টি নতুন operation, প্রতিটি ঠিক একবার (সেকশন ১৬, বিষয়
  ২৩, শিক্ষক আমন্ত্রণ ১২, ওয়েবসাইট খসড়া ২১, রুটিন ১৬);
  router ১১৫৭ → ১২৪৫। নতুন RBAC code যোগ হয়নি — বিদ্যমান
  catalog gate প্রয়োজনীয়, মডিউল নিজে সঠিক ভূমিকা আবার যাচাই
  করে। Route মডিউল নাম academic/institution/site-builder;
  ভুয়া sections/subjects/routine/teacher-invitations/
  website-draft মডিউল নাম নেই, catalog ৪৬-ই থাকে (নতুন নাম
  নেই)। `academic/index.js`-এ sections/subjects/routine,
  `institution/index.js`-এ teacherInvitations,
  `site-builder/index.js`-এ websiteDraft namespace যোগ।
  Hard-delete একটাই: রুটিনের খসড়া পর্ব মোছা (নকশা অনুযায়ী)।
- Gate: সেকশন/বিষয়/রুটিন পড়া `tenant.institution.read`,
  লেখা `tenant.institution.manage`; বিষয়ের ঐচ্ছিক বাছাই/ছাড়া
  read gate-এ (শিক্ষার্থী/অভিভাবক নিজের বাছাই, মডিউল সীমা
  যাচাই করে)। শিক্ষক আমন্ত্রণে তৈরি/বাতিল/পুনঃপাঠানো/যাচাই/
  শেষ manage, তালিকা/সদস্য/audit read, mine/গ্রহণ/প্রত্যাখ্যান
  `authenticated` (আমন্ত্রিত এখনো tenant সদস্য নয়)। ওয়েবসাইট
  খসড়া পড়া read (শিক্ষার্থী/অভিভাবকের কাছে খসড়া ৪০৪),
  manager লেখা manage, পৃষ্ঠা তৈরি/সম্পাদনা
  `tenant.resource.update` (manager→staff সম্পাদক), ops
  অনুমোদন/প্রত্যাখ্যান `platform.tenant.review`, public
  snapshot `public` (অপ্রকাশিত/অজানা একই ৪০৪)।
- ভূমিকা: session-বাঁধা tenant membership থেকে প্রতি অনুরোধে
  নতুন করে পড়া (owner/admin নিজ নামে, manager→staff,
  member→student, viewer→guardian — ক্লাস ২১১–২১৫-এর একই
  ম্যাপিং)। মডিউলের সংকীর্ণ `teacher` দৃশ্য HTTP-তে বাঁধা
  হয়নি — manager/staff-এর read-all-ই বিদ্যমান শিক্ষা-কর্মী
  অর্থ; শুধু tenant সদস্য শিক্ষক teacher staff grant না
  থাকলে student হিসেবে পড়ে (সৎ সীমা)। অভিভাবকের childIds ও
  রুটিনের classIds/sectionIds আসল ক্লাস/সেকশন সদস্যতা থেকে
  তৈরি; body/query-র role/tenant বিশ্বাস করা হয় না। Ops
  read-all tenant route-এ বাঁধা হয়নি; ops শুধু ওয়েবসাইট
  প্রকাশ-পর্যালোচনায়, অনুরোধকারী নিজে অনুমোদন পারে না।
- আমন্ত্রিত প্রবাহ: গ্রহণ/প্রত্যাখ্যানে tenant আমন্ত্রণের
  নিজের নথি থেকে (body থেকে কখনো নয়), ভূমিকা জোর করে
  `invitee` — অন্য tenant-এর manager এখানে manager ক্ষমতা
  পায় না; মডিউল আমন্ত্রিতের পরিচয় আবার যাচাই করে। `mine`
  সব tenant জুড়ে নিজের আমন্ত্রণ জড়ো করে।
- বাঁধা port: পাঁচটিরই auditSink আসল per-tenant audit
  chain-এ (ব্যর্থ হলে মডিউলের ভেতরে rollback); সেকশনের
  `classLookup` ও বিষয়ের `classDirectory`/
  `enrollmentDirectory`/`guardianDirectory` আসল ক্লাস store-এ
  (অজানা ক্লাসে সেকশন ৪০৪, ভর্তি ছাড়া বাছাই আটক, অভিভাবক
  সত্যতা = একই ক্লাসে guardian+student সদস্যতা); রুটিনের
  `assignmentChecker` বিষয়ের শিক্ষক-নির্ধারণে (ভুল শিক্ষকে
  ৪০৯ `ASSIGNMENT_MISMATCH`); আমন্ত্রণের `subjectDirectory`
  বিষয় store-এ (দায়িত্ব যাচাই হয়)। প্রতিটি সফল উত্তরে
  `portsBound` সৎ অবস্থা জানায়।
- আটকানো port (সৎ অবস্থা, ভুয়া সাফল্য নয়): আমন্ত্রণের
  `notifier` বাঁধা নয় — আসল মেইল সরবরাহকারী নেই বলে
  delivery `not_sent_no_provider`, কখনো "sent" নয়;
  `institutionDirectory` বাঁধা নয় (institutionId onboarding/
  institution নথির সঙ্গে provisioning-এ যুক্ত হয়নি);
  `accountDirectory` বাঁধা নয় (identity email getter দেয়
  না) — তাই ইমেইল আমন্ত্রণ HTTP-তে গ্রহণ এখনো আটকানো,
  account আমন্ত্রণ অ্যাপের ভেতরে গ্রহণ চলে ও সদস্যপদ
  `pending_verification` (শিশু-তথ্য প্রবেশ নেই)। ওয়েবসাইটের
  facts manager-দেওয়া উৎসসহ নথি, media byte আপলোড/সম্মতি
  যাচাই এখানে নয়; খসড়া public নয়, ops অনুমোদনের পরেই
  snapshot public।
- ভুয়া port প্রমাণ (wiring প্রমাণ মাত্র, জীবন্ত প্রদানকারী
  নয়): notifier বাঁধলে delivery সর্বোচ্চ `queued`, কাঁচা
  টোকেন শুধু notifier-এ (HTTP উত্তরে নয়), accountDirectory
  বাঁধলে যাচাই-করা ইমেইলের আমন্ত্রণ গ্রহণ চলে, টোকেন
  পুনঃব্যবহার আটক।

## pg-proof পুনঃগণনা

- Scope ৬৮ → ৭৩, migration ১৪৮ → ১৫৩ — ডিস্ক থেকে গোনা।
  নতুন পাঁচ scope: academic-routine, academic-sections,
  academic-subjects, institution-teacher-invitations,
  site-builder-website-draft (প্রতিটিতে ১টি migration,
  প্রতিটির down আছে), platform scope শেষে। Fake-pool harness
  শুধু আবিষ্কার/orchestration প্রমাণ করে; আসল PostgreSQL-এ
  migration/RLS প্রয়োগ প্রমাণিত নয়।

## গোনা ফল

- Merge regression আসল HTTP-তে ৪/৪ (route/gate একবার করে ও
  বেনামি প্রত্যাখ্যান, ক্লাস→সেকশন→বিষয়→রুটিন শৃঙ্খল
  শিক্ষার্থী-পরিধিসহ, আমন্ত্রণ+ওয়েবসাইট সৎ প্রবাহ, ভুয়া-port
  wiring); আগের তিন merge স্যুটসহ সংশ্লিষ্ট ২০/২০।
- Syntax ১০৭৭/১০৭৭ ফাইল parse।
- OpenAPI পুনরুৎপাদন: ১২৪৫ operation (৬৬৯ আসল schema,
  ৫৭৬ envelope-only — নতুন ৮৮টিই envelope-only), ১০৭৪
  path, ৪৬ মডিউল; `openapi:check` drift নেই।
- পুরো রিপো `npm test` ৩৪২০/৩৪২০ পাস, ব্যর্থ ০;
  typecheck ত্রুটি ০।
- HTTP smoke: `GET /health` ২০০; বেনামি
  `/academic/sections`, `/academic/subjects`,
  `/academic/routines`, `/institution/teacher-invitations/mine`,
  `/site/website-draft` সব ৪০১; অজানা public সাইট ৪০৪।
  Router ১২৪৫, discovered ৪৬, wired ৪৫ (avatars আবিষ্কৃত,
  import নয় — আগের অবস্থা)।

## প্রমাণিত নয় / আটকানো

- আসল PostgreSQL migration/RLS ও জীবন্ত pg-proof।
- আসল মেইল সরবরাহকারী (আমন্ত্রণ পৌঁছানো প্রমাণিত নয়),
  institutionDirectory ও accountDirectory (ইমেইল আমন্ত্রণ
  গ্রহণ আটকানো), পরিচয়-যাচাইয়ের আসল উৎস।
- Teacher staff grant ও সংকীর্ণ teacher দৃশ্য; ওয়েবসাইট
  facts-এর আসল উৎস থেকে sync, media আপলোড ও সম্মতি-নথি
  যাচাই, domain/DNS।
- রুটিন বিজ্ঞপ্তি পৌঁছানো (outbox pending মাত্র), অভিভাবক
  জানানো পৌঁছে দেওয়া, ওয়েব/মোবাইল পর্দা, স্থায়ী সংগ্রহ
  (নতুন সার্ভিস in-memory)।
- গ্রাহক ০, আয় ০, পাইলট ০। Push করা হয়নি।
