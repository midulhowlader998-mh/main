# ধাপ ৩৫১–৩৫৫ — প্রতিষ্ঠান ড্যাশবোর্ড: Architect নকশা

গ্রাহক ০, আয় ০, পাইলট ০। মডিউল:
`apps/api/src/modules/institution/institution-dashboard/` (নতুন,
বিচ্ছিন্ন; বিদ্যমান institution মডিউল অপরিবর্তিত)। Routes factory
তৈরি, shared router/OpenAPI-তে **wired নয়** — Coordinator wiring
করবেন।

## মূল নিয়ম (ব্যর্থতা আগে)

- সমষ্টি কেবল নিজ প্রতিষ্ঠান থেকে: প্রতিষ্ঠান প্রশাসক কেবল নিজের
  প্রতিষ্ঠান; মালিক নিজ tenant-এর ভেতরে; শিক্ষক কেবল নিজের
  শ্রেণির সমষ্টি; অভিভাবক/শিক্ষার্থী এই পর্দা নয়; **ops কোনো
  tenant তথ্য পাবে না** (ops দাবি admin ভূমিকার সঙ্গে এলেও বাতিল)।
- কোনো ভুয়া তথ্য নয়: প্রতিটি সংখ্যা বাঁধা source port থেকে।
  Port না বাঁধা থাকলে অংশের অবস্থা `blocked_no_source`, মান
  `null` (বানানো শূন্য নয়); বাঁধা port শূন্য দিলে সৎ শূন্য/খালি;
  port ব্যর্থ হলে `unavailable` — পুরোনো সংখ্যা নতুন বলে নয়।
- ব্যক্তিগত শিশু/শিক্ষার্থীর তথ্য কখনো নয়: port-এর উত্তরে
  individual ক্ষেত্র (`studentId`, নাম, যোগাযোগ, অভিভাবক,
  ব্যক্তিগত নম্বর ইত্যাদি) থাকলে পুরো অংশ
  `source_contract_violation` হিসেবে বাতিল, আংশিক ফাঁস নয়।
- ছোট দল আড়াল (k=৫): মূল্যায়িত দল ১–৪ হলে ফলের ভাঙন আড়াল
  (মান `null` + পতাকা); বিয়োগ করে বের করা ঠেকাতে পরের ছোট
  শ্রেণিটিও আড়াল (secondary suppression); একটিমাত্র শ্রেণি হলে
  প্রতিষ্ঠান-স্তরের ফলের ভাঙনও আড়াল। শাখাভিত্তিক ভর্তির
  ভাঙনেও একই নিয়ম। শূন্য মূল্যায়িত সৎ শূন্য, আড়াল নয়।
- বড় সংখ্যার পেছনে যাচাইযোগ্য ভাঙন: শ্রেণির শিক্ষার্থী-যোগফল
  মোট ভর্তির সঙ্গে মিলিয়ে `reconciliation` দেওয়া হয়; অমিল
  লুকানো হয় না, পর্দায় সতর্কবার্তা আসে।
- প্রান্তিক অবস্থা: নতুন প্রতিষ্ঠানের খালি তথ্য (সৎ খালি),
  একটি মাত্র শ্রেণি, তথ্য হালনাগাদে ব্যর্থতা (অংশভিত্তিক
  `unavailable`/`partial`), অনেক শাখা/শ্রেণির ভার (শ্রেণি
  তালিকা pagination, সীমা ২০০; port-এ সর্বোচ্চ ১০০০ শ্রেণি/
  ২০০ শাখা, বেশি হলে চুক্তি-লঙ্ঘন)।
- Actor/tenant কেবল host session থেকে; payload/query-তে
  role/tenantId/isOps/classIds বাদ। `institutionId` কেবল
  নির্বাচক — নিজের প্রতিষ্ঠান না হলে `NOT_FOUND` (অন্য
  প্রতিষ্ঠানের অস্তিত্বও ফাঁস নয়)।
- প্রতিটি অনুমোদিত পাঠ ও বাতিল audit hook-এ যায়; বাঁধা audit
  sink ব্যর্থ হলে পাঠ fail-closed (`503 AUDIT_UNAVAILABLE`)।
  পাঠের rate limit: প্রতি actor মিনিটে ১২০।

## তথ্য মডেল

Schedule-এর টেবিল: `institution_summaries`,
`institution_metrics_snapshots`, `institution_widgets`; সঙ্গে
snapshot-এর শ্রেণি-ভাঙনের জন্য `institution_class_metrics` ও
`institution_dashboard_audit`। প্রতিটি সারিতে `tenant_id` +
`institution_id`, যৌগিক `(tenant_id, id)` FK, RLS enable+force
(scoped policy Coordinator wiring-এ)। ব্যক্তিগত শিশুর কোনো
কলামই নেই; আড়াল করা ভাঙনে মেট্রিক `NULL` — CHECK দিয়ে বাঁধা।
Migration আসল PostgreSQL-এ এখনো চালানো হয়নি — সৎ আটকানো।
In-memory reference store snapshot (প্রতিষ্ঠানপ্রতি সর্বোচ্চ ১০০)
ও widget layout রাখে; dashboard পাঠে admin-এর জন্য snapshot
নথিভুক্ত হয়, শিক্ষকের পাঠে নয়।

## Source port চুক্তি (Coordinator বাঁধবেন)

`sources.{enrollment,teachers,classes,courses,results,admissions}`
— প্রতিটি `async ({tenantId, institutionId}) ->` সমষ্টি-মাত্র
payload (আকার service-এর validator-এ বাঁধা; ঋণাত্মক/ভগ্নাংশ
সংখ্যা, উত্তীর্ণ > মূল্যায়িত, দ্বৈত শ্রেণি/শাখা — সব চুক্তি-লঙ্ঘন)।
Port কেবল tenant+institution scope পায়, actor-এর ব্যক্তিগত
তথ্য নয়।

## API চুক্তি

- `GET /api/dashboard/institution?institutionId=` — মূল পর্দা
  (অংশভিত্তিক অবস্থা, reconciliation, widget layout)।
- `GET /api/dashboard/institution/classes?institutionId=&limit=&offset=`
  — শ্রেণিভিত্তিক বিবরণ, আড়াল-সহ ফল।
- `GET /api/dashboard/institution/reports?institutionId=&limit=`
  — প্রতিবেদনের তালিকা (আসল প্রাপ্যতা অনুযায়ী) + নিজ
  প্রতিষ্ঠানের snapshot।
- Architect-অনুমোদিত সংযোজন: `PUT /api/dashboard/institution/widgets`
  — কেবল নিজের widget সাজানো (allowlist), tenant তথ্য বহন করে না।

পর্দা: মূল ড্যাশবোর্ড, শ্রেণিভিত্তিক বিবরণ, প্রতিবেদনের তালিকা —
bn/en, মোবাইল-প্রথম, ≥৪৪px touch target, অবস্থা লেখায় (রঙে
নয়), সব মান escaped, API-র সংখ্যাই পর্দায়।

## আটকানো (সৎ)

- Shared router/OpenAPI wiring, আসল source port বাঁধা, RLS scoped
  policy, migration আসল PostgreSQL-এ চালানো — Coordinator-এর।
- আসল প্রতিষ্ঠানের তথ্যে end-to-end প্রমাণ wiring-এর আগে সম্ভব
  নয়; বর্তমান প্রমাণ কেবল নিজস্ব পরীক্ষা (QA নথি)।

## Wiring অবস্থা (merge)

Shared wiring হয়েছে (`wiring-steps-0341-0365.js`, merge QA
`docs/qa/steps-0341-0365-merge-qa.md`): ছয় source-ই আসল
store-এ বাঁধা, audit chain বাঁধা, institutionId = নিজ tenant,
ছোট-দল দমন অটল, ops-এর tenant তথ্য নেই। আসল PostgreSQL
migration/RLS প্রমাণিত নয়।
