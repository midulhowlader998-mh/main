# ধাপ ২৮১–২৮৫ — শিশু নিরাপত্তা: Architect নকশা

## পরিধি ও সীমানা
শিশু শিক্ষার্থীর তথ্য-সীমা, অভিভাবক সংযোগ ও যাচাই, শিক্ষক-শিশু
যোগাযোগের নিয়ম, অনুপযুক্ত বিষয়বস্তু/আচরণের প্রতিবেদন, পর্যালোচনা,
ব্যবস্থা ও আপিল। স্কুল, কলেজ, মাদ্রাসা, বিশ্ববিদ্যালয়, পলিটেকনিক,
কোচিং — ধরন তথ্য হিসেবে থাকে, কোনো এক ধরনের ছাঁচ অন্য ধরনে
চাপানো হয় না; যেখানে শিশু আছে সেখানে এই নিয়ম।

বাদ (spec অনুযায়ী): শিশুর ব্যক্তিগত তথ্য বাণিজ্যিক কাজে ব্যবহার
(export/marketing পর্দাই নেই), অভিভাবক ছাড়া গোপন যোগাযোগের পথ,
প্রতিবেদন চাপা দেওয়া, সামাজিক ফিডের কোনো পথ। কাজ শুধু
`apps/api/src/modules/safety/child-safety/` ও এই বিষয়ের তিনটি
ডকে (নকশা/QA/Security)। Shared wiring, OpenAPI, PROGRESS, পাশের
মডিউলের ফাইলে হাত নয় — মিলন Coordinator-এর কাজ। গ্রাহক ০, আয় ০,
পাইলট ০।

## প্রমাণিত ফাঁক (কোড বদলের আগে probe, ২০২৬-১২-২১)
`modules/safety/` ছিল না; `child_profiles`/`guardian_links`/
`safety_reports` apps/packages-এ শুধু প্রতিষ্ঠান-onboarding-এর
অন্য অর্থে মিলেছিল, শিশু-নিরাপত্তা মডিউল হিসেবে ০টি। অভিভাবক
যাচাই, যোগাযোগ-নিয়ম বা প্রতিবেদন-পর্যালোচনার কোনো ব্যবস্থা ছিল না।

## অপরিবর্তনীয় নিয়ম (spec ২৮১–২৮৫)
1. **তথ্য-সীমা:** শুধু জন্ম-বছর সংরক্ষিত; সঠিক জন্মতারিখ, অবস্থান,
   ছবি, ঠিকানা, যোগাযোগের তথ্য নেওয়াই হয় না (route whitelist ফেলে
   দেয়, schema-তে column-ই নেই)। জন্ম-বছর কখনো উত্তরে নয় — শুধু
   বয়স-শ্রেণি (`under_13`/`13_15`/`16_17`/`adult`)।
2. **অভিভাবক = যাচাই করা সংযোগই:** pending/rejected/revoked সংযোগ
   বা session-এর `childStudentIds` দাবি কোনো প্রবেশ দেয় না। নিজের
   সংযোগ নিজে অনুমোদন অসম্ভব (`SELF_APPROVAL`), যাচাই করা
   অভিভাবক সর্বোচ্চ ৪ জন। ১৮ বছর হলে অভিভাবকের প্রবেশ সঙ্গে সঙ্গে
   বন্ধ (fail-closed, transition লেখা না হলেও), transition-এ
   সংযোগ `expired_adult` হয়। প্রমাণ-সংযোগ (`evidenceRef`) শুধু
   owner/admin/safety_officer দেখে।
3. **গোপন যোগাযোগ নেই:** `private_direct_message` সব প্রাপ্তবয়স্ক
   ভূমিকার জন্য নিষিদ্ধ (`PRIVATE_CONTACT_FORBIDDEN`) এবং অস্বীকৃত
   চেষ্টা audit-এ থাকে। শিক্ষক শুধু host session-এ নির্ধারিত
   শিশুর সঙ্গে প্রতিষ্ঠান/অভিভাবক-অনুলিপি/ঘোষণা চ্যানেলে;
   safety_officer শুধু safeguarding উদ্দেশ্যে প্রতিষ্ঠান চ্যানেলে।
4. **প্রতিবেদন চাপা দেওয়া অসম্ভব:** DELETE পথই নেই; manager
   প্রতিবেদনের অবস্থা বদলাতে পারে না; খারিজে কারণ বাধ্যতামূলক;
   high/critical বন্ধ/খারিজে দ্বিতীয় পর্যালোচক লাগে
   (`SECOND_REVIEWER_REQUIRED`)। গুরুত্বের মেঝে: grooming/self-harm
   → critical, অনুপযুক্ত আচরণ → অন্তত high — প্রতিবেদনকারীর কম
   বলা গুরুত্ব কমায় না। প্রমাণ ছাড়া গুরুতর প্রতিবেদন গৃহীত হয়,
   `evidenceMissing` সৎভাবে চিহ্নিত। একই ঘটনার একাধিক প্রতিবেদন
   `incidentKey`-তে যুক্ত থাকে, বাতিল নয়।
5. **প্রতিবেদনকারীর গোপনীয়তা:** পরিচয় ও প্রমাণ শুধু
   safety_officer-এর; manager নামহীন দৃশ্য পায়; যার বিরুদ্ধে
   প্রতিবেদন সে কখনো দেখে না (`NOT_FOUND`); বেনামি প্রতিবেদনে
   প্রতিবেদনকারীর id সংরক্ষিতই হয় না। নিজের বিরুদ্ধে/নিজের করা
   প্রতিবেদন নিজে পর্যালোচনা নিষিদ্ধ (`CONFLICT_OF_INTEREST`)।
   Audit-এ শুধু code/গণনা — বিবরণ, প্রমাণ, জন্ম-বছর নয়।
6. **সৎ কার্যকারিতা:** অভিভাবক-জানানো `pending_provider` ইচ্ছা
   মাত্র (provider wired নয়, "পাঠানো হয়েছে" দাবি নয়);
   suspension/content-removal/বহিঃকর্তৃপক্ষে পাঠানো
   `recorded_recommendation` — বাইরের সংস্থাকে সত্যিই জানানো
   হয়েছে এমন দাবি নয়।

## সিদ্ধান্ত
- **তথ্য মডেল:** spec-এর নামেই `child_profiles`, `guardian_links`,
  `safety_reports`, `safety_actions`, সঙ্গে append-only
  `safety_audit` ও `safety_notifications`। সব সারিতে `tenant_id`;
  composite `(tenant_id, id)` FK, RLS forced, app role-এর
  permissive policy নেই। শিশু `(tenant, child_user_id)` অনন্য;
  জীবিত (pending/verified) সংযোগ অভিভাবক×শিশুতে অনন্য।
- **অনুমতি-সারণি:** শিশু নিবন্ধন/সংযোগ-সিদ্ধান্ত owner/admin/
  safety_officer। শিশু পড়া: তারা সব; শিশু নিজে; যাচাই করা
  অভিভাবক; নির্ধারিত শিক্ষক সীমিত দৃশ্য (অভিভাবক-তালিকা/প্রতিবেদন
  ছাড়া)। staff/অচেনা/অন্য tenant/ops-এর কাছে শিশু `NOT_FOUND` —
  ops শুধু সমষ্টিগত গণনা পায়। প্রতিবেদন পর্যালোচনা/ব্যবস্থা শুধু
  safety_officer; আপিল প্রতিবেদনকারী/শিশু/অভিভাবক/ব্যবস্থার
  লক্ষ্য ব্যক্তি (কারণসহ)। Actor শুধু host session থেকে;
  body/query-র ভূমিকা/tenant উপেক্ষা।
- **অবস্থা-প্রবাহ:** submitted→triaged→investigating→action_taken→
  closed; মাঝপথে dismissed (কারণ+প্রয়োজনে দ্বিতীয় পর্যালোচক);
  closed/dismissed/action_taken→appealed→investigating/closed।
  ধাপ লাফানো নেই (`INVALID_TRANSITION`)। পর্যালোচনা-সারি গুরুত্ব
  অনুযায়ী, তারপর পুরোনো আগে।
- **দ্বৈত জমা ও দুই সম্পাদক:** শিশু নিবন্ধন, সংযোগ অনুরোধ ও
  প্রতিবেদনে `idempotencyKey` একই ফল ফেরত (`duplicate: true`),
  ভিন্ন payload-এ `IDEMPOTENCY_CONFLICT`। বদলে `expectedVersion`
  মিল না হলে `VERSION_CONFLICT`। Audit sink ব্যর্থ হলে পুরো বদল
  ফিরে যায় (`AUDIT_UNAVAILABLE`)।
- **যাচাই:** নাম ১–১২০, বয়স ৩–১৭ (নইলে `NOT_A_CHILD`), বিবরণ
  ১০–২০০০, প্রমাণ-সংযোগ সর্বোচ্চ ৫টি, অজানা field ফেলে দেওয়া হয়।
  ত্রুটি বাংলা+ইংরেজি, স্থির code-সহ।
- **হার সীমা:** বদল actor-প্রতি মিনিটে ১২০, প্রতিবেদন মিনিটে ২০;
  বেশি হলে `RATE_LIMITED` (429)।

## API ও পর্দা (ধাপ ২৮৩)
`POST/GET /api/child-safety/children`, `GET …/children/{id}`,
`POST …/children/{id}/adult-transition|contact-check`,
`POST/GET …/guardian-links`, `POST …/guardian-links/{id}/decision|revoke`,
`POST/GET …/reports`, `GET …/reports/{id}`,
`POST …/reports/{id}/transition|actions`, `GET …/notifications|stats|audit`,
`GET …/report-form/screen` — pure handler; shared wiring/OpenAPI
Coordinator-এর, wired না হওয়া পর্যন্ত live দাবি নয়। পর্দা:
অভিভাবকের সংযুক্ত-শিশু দৃশ্য, নিরাপত্তা-দায়িত্বপ্রাপ্তের
পর্যালোচনা-সারি, প্রতিবেদন ফরম — বাংলা/ইংরেজি, খালি অবস্থা সৎ,
touch target ≥৪৪px, HTML escape; বিবরণ/প্রমাণ/প্রতিবেদনকারী/
জন্ম-বছর পর্দায় কখনো নয়।

## সৎ সীমা
In-memory reference store; migration আসল PostgreSQL-এ চালানো
হয়নি। Session/wiring/OpenAPI, শিক্ষক-শিশু নির্ধারণের আসল বাঁধা,
প্রমাণ-ফাইলের আসল সংরক্ষণ, অভিভাবকের পরিচয়-নথি যাচাইয়ের আসল
প্রক্রিয়া, mail/SMS provider ও বহিঃকর্তৃপক্ষে সত্যিকারের পাঠানো —
Coordinator/host-এর কাজ। বেনামি প্রতিবেদনকারী পরে নিজে অবস্থা
টানতে পারে না (পরিচয়ই সংরক্ষিত নয় — গোপনীয়তার মূল্য, সৎভাবে
লেখা); অবস্থা অভিভাবক/safety_officer-এর দৃশ্যে থাকে। Wired না
হওয়া পর্যন্ত কোনো পথ live দাবি করা হয় না।
