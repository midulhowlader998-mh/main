# ধাপ ১৯১–২১৫ Coordinator merge QA

তারিখ: ২০২৬-১২-২১। পরিধি: বন্ধ সুইচ (১৯১–১৯৫), গোপন তথ্য
সুরক্ষা (১৯৬–২০০), পরিচয় যাচাই (২০১–২০৫), প্রতিষ্ঠান
অনবোর্ডিং (২০৬–২১০), ক্লাস (২১১–২১৫) — পাঁচ বিষয়ের shared
wiring, pg-proof পুনঃগণনা, OpenAPI, PROGRESS। Push করা হয়নি।
গ্রাহক ০, আয় ০, পাইলট ০।

## মডিউল পরীক্ষা (Coordinator নিজে চালিয়ে গোনা)

| বিষয় | ফল |
|---|---|
| বন্ধ সুইচ | ২৭/২৭ |
| গোপন তথ্য সুরক্ষা | ২৬/২৬ |
| পরিচয় যাচাই | ২৪/২৪ |
| প্রতিষ্ঠান অনবোর্ডিং | ২৬/২৬ |
| ক্লাস | ২৭/২৭ |
| মোট | ১৩০/১৩০, ব্যর্থ ০ |

## Wiring সিদ্ধান্ত

- ৩৯টি নতুন operation, প্রতিটি ঠিক একবার (বন্ধ সুইচ ৩, গোপন
  তথ্য ২, পরিচয় যাচাই ৮, অনবোর্ডিং ১৩, ক্লাস ১৩); পুরনো
  stub অবসরে নিট router ১১১৯ → ১১৫৭ (+৩৮)। নতুন RBAC code
  যোগ হয়নি — বিদ্যমান catalog gate প্রয়োজনীয়, মডিউল নিজে
  সঠিক ভূমিকা আবার যাচাই করে। Route মডিউল নাম
  platform/identity/institution/academic; ভুয়া kill-switch/
  secrets/verification/onboarding/classes মডিউল নাম নেই।
  নতুন `academic/index.js` namespace re-export ও
  `platform/index.js`/`institution/index.js`-এ namespace যোগ;
  ওয়েব/মোবাইল catalog ৪৫ → ৪৬ (academic যোগ, পর্দা
  UI-not-built সৎ, ভুয়া তথ্য নয়)।
- সংঘর্ষ ১ (পরিচয় যাচাই): identity core-এর পুরনো
  `POST /api/v1/identity/verifications` স্তর/evidenceRef stub
  (২০২, নথি/সিদ্ধান্ত/কারণ নেই) design অনুযায়ী অবসর দিয়ে
  নতুন নথি-ভিত্তিক handler বসানো। পুরনো আকারের body এখন
  ৪০০। services নামে দ্বিতীয় সংঘর্ষ: infra ফাইল-যাচাইয়ের
  `verificationWiring` নাম অক্ষত রেখে নতুনটির নাম
  `identityVerificationWiring`।
- সংঘর্ষ ২ (ভূমিকা): architect ও identity_reviewer ভূমিকার
  জন্য বিদ্যমান staff grant নেই; self-registered অ্যাকাউন্টে
  বাঁধলে ক্ষমতা বাড়ত, তাই বাঁধা হয়নি। বন্ধ সুইচ/গোপন তথ্য
  platform_super_admin/ops/auditor-এ, পরিচয় যাচাই platform
  admin (সব tenant) ও session-বাঁধা tenant-এর owner/admin
  (শুধু নিজের)-এ সীমিত। অনবোর্ডিংয়ে আবেদনকারীর tenant
  নেই বলে wizard `authenticated` gate + মডিউলের
  owner/pending-admin যাচাই; ops অনুমোদন
  `platform.tenant.review` gate-এ, নিজের অনুমোদন নিজে নয়।
  ক্লাসের ভূমিকা session-বাঁধা tenant-এর membership থেকে
  প্রতি অনুরোধে নতুন করে পড়া (owner/admin লেখা, manager
  শুধু পড়া, member=student, viewer=guardian); body/query-র
  role/tenant/status বিশ্বাস করা হয় না। Tenant প্রসঙ্গ না
  থাকলে পরিচয় যাচাই ও ক্লাস সৎ ৪০৩ `TENANT_REQUIRED` —
  ভুয়া tenant বানানো হয়নি।
- বাঁধা port: পরিচয় যাচাইয়ে accountPort আসল identity
  সার্ভিসে (বন্ধ অ্যাকাউন্ট closed) ও auditPort আসল
  per-tenant audit chain-এ (mutation-এর আগে লেখা, ব্যর্থ হলে
  mutation নয়); অনবোর্ডিংয়ে structurePort আসল
  InstitutionService adapter-এ (১০ ধরন, গোনা কাঠামো) ও
  subdomainPort সংরক্ষিত-নাম checker + জীবন্ত tenant slug
  পরীক্ষায় (দখল করা slug ৪০৯, সংরক্ষিত ৪২২); ক্লাসে
  auditSink আসল audit chain-এ (সারসংক্ষেপ metadata মাত্র,
  ব্যর্থ হলে rollback)। প্রতিটি সফল উত্তরে `portsBound`
  সৎ অবস্থা জানায়।
- আটকানো port (সৎ ৫০৩/খালি, ভুয়া সাফল্য নয়): বন্ধ সুইচে
  কোনো flag seed নেই (তালিকা সৎ খালি), auditPort host-বাঁধা
  ছাড়া পরিবর্তন ৫০৩ `AUDIT_NOT_CONFIGURED` ও অবস্থা অপরিবর্তিত
  (security-নামের flag নিবন্ধনই নিষিদ্ধ; প্রতি-ফিচারে
  assertEnabled বাঁধন দাবি করা হয়নি)। গোপন তথ্যে ঘোষিত
  সংজ্ঞা ০, vault/consumer/audit বাঁধা নয়; rotate-এ মান-বহন
  ক্ষেত্র ৪০০ `SECRET_VALUE_IN_REQUEST` (মান ফেরত আসে না),
  অঘোষিত নাম ৪০৪। পরিচয় যাচাইয়ে KYC প্রদানকারী বাঁধা নয়
  (provider-check ৫০৩, অনুমোদন মানুষের হাতেই) ও filePort
  বাঁধা নয় (document access ৫০৩
  `FILE_ACCESS_NOT_CONFIGURED`, fileRef কখনো ফেরত নয়)।
  অনবোর্ডিংয়ে EIIN যাচাই প্রদানকারী বাঁধা নয় (৫০৩,
  EIIN অযাচাই দাবি, public view-তে লুকানো); খসড়া সম্পূর্ণ
  হলেও public নয় — ops অনুমোদনের আগে public ৪০৪, অনুমোদনের
  পরেও `verificationStatus: unverified`। tenant/DNS
  provisioning বাঁধা হয়নি; অনবোর্ডিংয়ের কাঠামো/ক্লাস জীবন্ত
  tenant/institution/academic রেকর্ডে মেশানো হয়নি (দ্বিগুণ
  গণনা নয়)। ক্লাসে DELETE route নেই (deactivate মাত্র,
  সক্রিয় সদস্য থাকলে ৪০৯)।
- ভুয়া port প্রমাণ (wiring প্রমাণ মাত্র, জীবন্ত প্রদানকারী
  নয়): audit port বাঁধলে বন্ধ সুইচ toggle সফল ও audit ঘটনা
  গোনা, member বাংলা বার্তাসহ disabled দেখে, admin-এর কারণ
  ফাঁস হয় না; KYC port match সংকেত দিলেও case submitted-ই
  থাকে (auto-approve নয়); EIIN port প্রমাণ দিলে profile
  verified।

## pg-proof পুনঃগণনা

- Scope ৬৩ → ৬৮, migration ১৪৩ → ১৪৮ — ডিস্ক থেকে গোনা।
  নতুন পাঁচ scope: academic-classes, identity-verification,
  institution-onboarding, platform-kill-switch,
  platform-secrets (প্রতিটিতে ১টি migration, প্রতিটির down
  আছে), platform scope শেষে। Fake-pool harness শুধু
  আবিষ্কার/orchestration প্রমাণ করে; আসল PostgreSQL-এ
  migration/RLS প্রয়োগ প্রমাণিত নয়।

## গোনা ফল

- Merge regression আসল HTTP-তে ৬/৬ (route/gate একবার করে,
  বেনামি প্রত্যাখ্যান, পাঁচ বিষয়ের জীবন্ত প্রবাহ, ভুয়া-port
  wiring)।
- সংশ্লিষ্ট স্যুট (pg-proof, OpenAPI, আগের দুই merge, নতুন
  merge, ওয়েব/মোবাইল catalog) ৭২/৭২।
- Syntax ১০৩৯/১০৩৯ ফাইল parse।
- OpenAPI পুনরুৎপাদন: ১১৫৭ operation (৬৬৯ আসল schema =
  ৬৩০ + নতুন ৩৯, ৪৮৮ envelope-only), ১০০১ path, ৪৬
  মডিউল; `openapi:check` drift নেই।
- পুরো রিপো `npm test` ৩২৮৬/৩২৮৬ পাস, ব্যর্থ ০ (প্রথম
  চালনায় wiring তালিকায় academic বাদ পড়ায় ২টি ব্যর্থ —
  তালিকা সংশোধন করে পুনঃচালনায় সব পাস); typecheck ত্রুটি ০।
- HTTP smoke: `GET /health` ২০০; বেনামি
  `/admin/flags`, `/flags/effective`, `/admin/secrets/status`,
  `/academic/classes`, `/institutions/onboarding/mine`,
  `/identity/verifications/queue` সব ৪০১; অজানা public
  প্রতিষ্ঠান ৪০৪। Router ১১৫৭, discovered ৪৬, wired ৪৫
  (avatars আবিষ্কৃত, import নয় — আগের অবস্থা)।

## প্রমাণিত নয় / আটকানো

- আসল PostgreSQL migration/RLS ও জীবন্ত pg-proof।
- বন্ধ সুইচের audit port ও প্রতি-ফিচারে assertEnabled বাঁধন;
  ঘোষিত গোপন সংজ্ঞা ও আসল vault/consumer/audit।
- আসল KYC প্রদানকারী ও filePort দিয়ে নথির byte পাওয়া।
- EIIN যাচাই প্রদানকারী; অনবোর্ডিং থেকে tenant/DNS
  provisioning ও কাঠামো জীবন্ত রেকর্ডে যোগ।
- Architect/identity-reviewer staff grant; ওয়েব/মোবাইল
  পর্দা (catalog-এর বাইরে); স্থায়ী সংগ্রহ (নতুন সার্ভিস
  in-memory)।
- গ্রাহক ০, আয় ০, পাইলট ০। Push করা হয়নি।
