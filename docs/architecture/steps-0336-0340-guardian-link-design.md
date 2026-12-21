# ধাপ ৩৩৬–৩৪০ — অভিভাবক সংযোগ: Architect নকশা

গ্রাহক ০, আয় ০, পাইলট ০। মডিউল:
`apps/api/src/modules/safety/guardian-link/` (নতুন, বিচ্ছিন্ন;
বিদ্যমান child-safety অপরিবর্তিত)। Routes factory তৈরি, shared
router/OpenAPI-তে **wired নয়** — Coordinator wiring করবেন।

## মূল নিয়ম (ব্যর্থতা আগে)

- সংযোগ কেবল তিন পথে: (ক) শিক্ষার্থীর নিজের দেওয়া সংকেত
  (`student_code`), (খ) অভিভাবকের অনুরোধে শিক্ষার্থীর সম্মতি
  (`student_consent`), (গ) বাঁধা evidence port-এ যাচাই + safety
  officer-এর সিদ্ধান্ত (`verified_evidence`)।
- প্রশাসক/মালিক জোর করে সংযোগ বসাতে, গ্রহণ করতে বা ছিন্ন করতে
  পারবে না; বিতর্কে কেবল প্রবেশ-নথি দেখতে পারবে। Ops-এর কোনো
  প্রবেশ নেই। Session-এর দাবি (`linkedChildIds` ইত্যাদি) কখনো
  প্রবেশ দেয় না — কেবল সক্রিয় সংযোগ দেয়।
- শিক্ষার্থী বা অভিভাবক যেকোনো মুহূর্তে ছিন্ন করতে পারবে;
  ছিন্ন করা **সঙ্গে সঙ্গে** কার্যকর (পরের তালিকা/access-check
  থেকেই বাদ)। Safety officer কারণসহ ছিন্ন করতে পারবে।
- অভিভাবক কেবল দেখতে পারবে (`view_summary`, `view_progress`,
  `view_attendance`); শিক্ষার্থীর হয়ে জমা/সম্পাদনা/বার্তা
  `VIEW_ONLY` বাতিল ও নথিভুক্ত।
- প্রতিটি অভিভাবক-প্রবেশ (অনুমোদিত ও বাতিল, খালি তালিকাসহ)
  access log-এ যায়; audit hook ব্যর্থ হলে প্রবেশ বন্ধ
  (fail-closed) ও বদল rollback।
- শিক্ষার্থীর অস্বীকৃতি স্থায়ী: একই অভিভাবক আবার অনুরোধ
  করতে পারবে না (`STUDENT_DECLINED`); শিক্ষার্থী চাইলে নিজে
  সংকেত দিতে পারবে।
- একই সন্তানে একাধিক অভিভাবক চলবে, সর্বোচ্চ ৪ জন সক্রিয়;
  একই জুটির দ্বিতীয় সক্রিয়/অপেক্ষমাণ সংযোগ বাতিল।
- সংকেত কেবল hash আকারে সংরক্ষিত, তৈরির সময় একবারই দেখানো
  হয়; ভুল সংকেত গণনা হয়, সীমা পেরোলে আমন্ত্রণ বন্ধ
  (`INVITE_LOCKED`), মেয়াদ শেষে `INVITE_EXPIRED`। লক্ষ্যভিত্তিক
  সংকেত কেবল নাম করা অভিভাবকই গ্রহণ করতে পারবে।
- Evidence/document port না বাঁধা থাকলে প্রমাণ-পথ সৎভাবে
  আটকানো: `503 EVIDENCE_UNAVAILABLE`, কিছুই তৈরি হয় না।
  Port-এর ফল ঠিক `true` না হলে যাচাই হয় না।
- শিশুর তথ্য সর্বনিম্ন: জন্মতারিখ, যোগাযোগ, ঠিকানা, ছবি,
  অবস্থান — কোনো ক্ষেত্রই নেওয়া/রাখা হয় না। সন্তানের তালিকায়
  কেবল অস্পষ্ট শিক্ষার্থী-পরিচয়, সম্পর্ক, ভিত্তি ও view scope;
  profile port বাঁধা নেই বলে নাম বানানো হয় না। Evidence ref
  কেবল safety officer দেখবে।

## তথ্য মডেল

Schedule-এর ধারণা (`guardian_links`, `link_invites`,
`link_consents`, `guardian_access_logs`) child-safety-এর
বিদ্যমান `guardian_links` টেবিলের সঙ্গে সংঘর্ষ এড়াতে prefix
সহ: `guardian_link_invites`, `guardian_link_links`,
`guardian_link_consents`, `guardian_link_access_logs`,
`guardian_link_audit`। প্রতিটি সারিতে `tenant_id`, যৌগিক
`(tenant_id, id)` FK, RLS enable+force (child-safety-এর মতো;
scoped policy Coordinator wiring-এ যোগ করবেন)। সম্মতি,
access log ও audit append-only; DELETE মানে status বদলে
ছিন্ন করা, সারি মোছা নয়। Migration আসল PostgreSQL-এ এখনো
চালানো হয়নি — সৎ আটকানো।

## API চুক্তি

Schedule-এর চার পথ: `POST /api/guardian/links/invite`,
`POST /api/guardian/links/accept`,
`DELETE /api/guardian/links/{id}`, `GET /api/guardian/children`।
Architect-হালনাগাদে যোগ (অস্বীকৃতি, প্রমাণ-পথ, বিতর্ক-নথি ও
পর্দার জন্য অপরিহার্য): `POST /api/guardian/links/decline`,
`POST /api/guardian/links/evidence`,
`POST /api/guardian/links/{id}/evidence-decision`,
`GET /api/guardian/links`, `GET /api/guardian/invites`,
`GET /api/guardian/links/{id}/access-log`,
`POST /api/guardian/access-check`,
`GET /api/guardian/screens/{invite,consent,children,unlink}`।
Actor/tenant কেবল host session থেকে; body-র
role/tenant/status/জন্মতারিখ/যোগাযোগ whitelist-এ ফেলে দেওয়া
হয়। ত্রুটি: স্থিতিশীল code + bn/en বার্তা।

## পর্দা

আমন্ত্রণ, সম্মতি, সংযুক্ত সন্তানের তালিকা, ছিন্ন করার পর্দা —
bn/en, সৎ খালি অবস্থা, অবস্থা লেখা হিসেবে, ≥44px স্পর্শ-লক্ষ্য,
সব মান HTML-escape; সংকেত/hash/evidence ref/জন্মতারিখ/যোগাযোগ
কখনো পর্দায় নয়।

## Wiring নির্দেশ (Coordinator)

1. `safety/index.js`-এ `export * as guardianLink from
   "./guardian-link/index.js";` যোগ করে registry-তে নথিভুক্ত
   করুন; `createGuardianLinkRoutes(service)` shared router-এ
   বসান ও OpenAPI হালনাগাদ করুন।
2. `new GuardianLinkService({ auditSink, evidencePort })` —
   আসল audit sink ও document/evidence যাচাই port বাঁধুন;
   না বাঁধলে প্রমাণ-পথ 503 আটকানোই থাকবে (সেটাই সঠিক)।
3. Migration চালিয়ে `app.tenant_id`-ভিত্তিক scoped RLS policy
   যোগ করুন ও আসল PostgreSQL-এ বিচ্ছিন্নতা প্রমাণ করুন।
4. সন্তানের নাম/সারাংশ দেখাতে profile/learning port বাঁধুন;
   ততদিন তালিকা অস্পষ্ট পরিচয়েই থাকবে।

## আটকানো (সৎ)

আসল PostgreSQL/RLS প্রমাণ, evidence port-এর আসল আচরণ,
profile port, shared wiring/OpenAPI, আসল যন্ত্রে পর্দা যাচাই —
কোনোটিই হয়নি। গ্রাহক ০, আয় ০, পাইলট ০।

## Coordinator merge হালনাগাদ (ধাপ ৩১৬–৩৪০)

Coordinator merge-এ `safety/guardian-link` বিজয়ী (১৬/১৬); সংঘর্ষের `safety/parent-link` (১৩/১৩) রিপোর বাইরে `retired-duplicates-316-340/safety-parent-link`-এ সংরক্ষিত, তার নকশা নথিও সেখানে। ১৫টি পথ `/api/v1/guardian/*`-এ wired, gate `tenant.resource.read`, audit chain বাঁধা (action dot-নামে), সক্রিয় সংযোগ এই চক্রের সব guardian-প্রবেশে verified প্রমাণ। `evidencePort` বাঁধা নয় — প্রমাণ-পথ সৎ ৫০৩; safety_officer self-registered অ্যাকাউন্টে বাঁধা নয়। বিস্তারিত `docs/qa/steps-0316-0340-merge-qa.md`।
গ্রাহক ০, আয় ০, পাইলট ০।
