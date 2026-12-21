# ধাপ ২০৬–২১০ — প্রতিষ্ঠান অনবোর্ডিং: Architect নকশা

## পরিধি ও সীমানা
ধাপে ধাপে (wizard) প্রতিষ্ঠান অনবোর্ডিং: মাঝপথে ছেড়ে ফিরে আসা,
ধরন অনুযায়ী কাঠামো, প্রশাসক নির্ধারণ/হস্তান্তর, subdomain দাবি,
খসড়া ওয়েবসাইট, সম্পূর্ণতা গণনা, অসম্পূর্ণ প্রতিষ্ঠান জনসমক্ষে
না দেখানো। সব শিক্ষা-ধরন (১০টি): `kindergarten`,
`primary_school`, `school`, `college`, `school_and_college`,
`madrasa`, `university`, `polytechnic`, `coaching`, `custom`
(spec-এর ছয়টি — স্কুল, কলেজ, মাদ্রাসা, বিশ্ববিদ্যালয়,
পলিটেকনিক, কোচিং — এর ভেতরে; একটির ছাঁচ অন্যটিতে চাপানো নয়)।
বাদ: আইনি স্বীকৃতি দেওয়া, EIIN/সরকারি নথি যাচাই ছাড়া সত্য ধরা,
শিক্ষার্থী/শিক্ষক ভর্তি (পরের বিষয়), আসল DNS/tenant তৈরি
(Coordinator wiring)। কাজ শুধু
`apps/api/src/modules/institution/onboarding/` ও এই বিষয়ের
তিনটি ডকে (নকশা/QA/Security)। Shared wiring, OpenAPI, PROGRESS,
বিদ্যমান institution ফাইলে হাত নয়। গ্রাহক ০, আয় ০, পাইলট ০।

## প্রমাণিত ফাঁক (কোড বদলের আগে probe, ২০২৬-১২-২১)
বিদ্যমান `institution/service.js` এক-ধাপে (`onboard()`) ক্লাস/
সেকশন/বিষয়/টার্ম বানায় — ১০ ধরনের templateসহ — কিন্তু
`onboarding_steps|wizard|draft website|subdomain claim|setup
completeness|public visible|eiin verified` খুঁজে institution
মডিউল ও web-এ **০টি** মিল: ধাপ-অগ্রগতি সংরক্ষণ/resume,
subdomain দাবি/সংরক্ষিত শব্দ, প্রশাসক হস্তান্তর, খসড়া
ওয়েবসাইট, অসম্পূর্ণ-প্রকাশ-রোধ, EIIN যাচাই-অবস্থা — কিছুই
ছিল না। এই বিষয় বিদ্যমান `InstitutionService`-কে structure
port হিসেবে ব্যবহার করে (preview/onboard), নতুন করে template
বানায় না।

## অপরিবর্তনীয় নিয়ম (spec ২০৬–২১০)
1. **অসম্পূর্ণ প্রতিষ্ঠান প্রকাশিত নয়।** বাধ্যতামূলক ধাপ
   (profile, subdomain, structure, admin, website) সব পাস না
   হলে `complete` হয় না; সম্পন্ন হলেও প্রকাশ আলাদা ops
   অনুমোদনে, নিজের অনুমোদন নিজে নয়। Public পাঠে অপ্রকাশিত
   = 404 (অস্তিত্বও ফাঁস নয়)।
2. **EIIN যাচাই ছাড়া সত্য নয়।** EIIN শুধু দাবি হিসেবে থাকে,
   `eiinStatus: unverified`; `verified` কেবল verification
   port-এর প্রমাণে। প্রকাশিত তালিকায় যাচাই-অবস্থা স্পষ্ট
   লেখা থাকে — ভুয়া প্রতিষ্ঠান বিশ্বাস পায় না।
3. **Subdomain অনন্য ও সংরক্ষিত-মুক্ত।** সংরক্ষিত শব্দ,
   hyphen-token, leet/look-alike ভাঁজে মিল — সব আটকায়; দ্বিতীয়
   দাবি সংঘর্ষ; সম্পন্নের পর বদল ops-অনুমোদিত অনুরোধে, পুরোনো
   নাম ছেড়ে দেওয়া হয় না (hijack রোধে held)।

## সিদ্ধান্ত
- **ধাপ ও ক্রম:** profile → subdomain → structure → admin →
  website; প্রতিটি ধাপ আলাদা লেনদেন-সমতুল্য: যাচাই পুরো পাস
  না হলে আগের অবস্থা অপরিবর্তিত (আংশিক লেখা নেই)। ক্রম
  ভাঙলে `STEP_OUT_OF_ORDER` (পরের করণীয়সহ)। অগ্রগতি =
  সম্পন্ন বাধ্যতামূলক ধাপ/৫, `nextStep` সার্ভার থেকে হিসাব।
- **ধরন বদল:** structure বসার আগে মুক্ত; বসার পর বদলালে
  structure অবৈধ হয় — port-এর `resetStructure` না থাকলে
  সৎ `STRUCTURE_RESET_UNAVAILABLE` (নীরবে পুরোনো কাঠামো
  রেখে নতুন ধরন দাবি নয়)। Website খসড়া তখন আবার বানাতে হয়।
- **কাঠামো port:** `structurePort.preview/commit/resetStructure`;
  default adapter বিদ্যমান `InstitutionService` চালায় (আসল
  গণনা: ক্লাস/সেকশন/বিষয়/লিংক/টার্ম)। Commit মাঝপথে ব্যর্থ
  হলে ধাপ অসম্পন্ন থাকে, গণনা লেখা হয় না, একই fingerprint-এ
  পুনঃচেষ্টা দ্বৈত বানায় না। University=বিভাগ,
  polytechnic=টেকনোলজি, custom=স্পষ্ট `customClasses` বাধ্যতামূলক।
- **প্রশাসক:** স্রষ্টা owner। অন্য প্রশাসক নির্ধারণ = pending
  assignment; সেই অ্যাকাউন্ট নিজে গ্রহণ না করলে লেখার অধিকার
  নেই (অন্যের নামে ভূমিকা চাপানো নয়)। অর্ধেক সেটআপে
  হস্তান্তর: owner অনুরোধ → নতুন admin গ্রহণ → পুরোনো owner
  লেখা হারায়; গ্রহণের আগে পুরোনোই দায়িত্বে।
- **একই নাম:** নাম অনন্য নয় (একই নামের দুটি প্রতিষ্ঠান বৈধ),
  তবে একই নাম+ধরন+জেলা হলে সতর্কতা পতাকা। একই EIIN
  প্রকাশিত/যাচাইকৃত প্রতিষ্ঠানে থাকলে `EIIN_ALREADY_CLAIMED`
  (মালিকের পরিচয় ফাঁস নয়); খসড়ায় থাকলে ops-review পতাকা।
- **শিশু নিরাপত্তা:** kindergarten/primary/school/
  school_and_college/madrasa/coaching = অপ্রাপ্তবয়স্ক থাকতে
  পারে; প্রকাশে `childSafetyAcknowledged` বাধ্যতামূলক,
  অনবোর্ডিংয়ে কোনো শিক্ষার্থীর তথ্য নেওয়া হয় না।
- **সমকালীনতা:** `expectedVersion` optimistic lock; দ্বৈত জমা/
  পুরোনো পর্দা থেকে লেখা `VERSION_CONFLICT`। Create
  idempotency-key বাঁধা (একই key+payload = একই খসড়া, ভিন্ন
  payload = সংঘর্ষ)।
- **Port-ভিত্তিক সৎ সীমা:** `subdomainPort` (tenant মডিউলের
  আসল প্রাপ্যতা), `verificationPort` (EIIN/নথি যাচাই) host
  দেয়; অনুপস্থিত/ব্যর্থ হলে নির্দিষ্ট 503, ভুয়া সাফল্য নয়।
  Port-এর ত্রুটি-বার্তা (গোপন থাকতে পারে) উত্তরে যায় না।
- **ভূমিকা:** actor শুধু host session থেকে; body-র
  role/owner/status/verified/isPublic উপেক্ষা। অন্যের খসড়া
  পড়া/লেখা = `NOT_FOUND`। Ops পড়তে ও প্রকাশ/বদল অনুমোদন
  করতে পারে, খসড়া সম্পাদনা পারে না। Audit hash-chain বাঁধা।
  Create হার-সীমা ঘণ্টায় ৫/অ্যাকাউন্ট।

## API ও পর্দা (ধাপ ২০৮)
`POST /api/institutions/onboarding`, `GET …/onboarding/mine`,
`GET …/onboarding/{id}`, `PUT …/onboarding/{id}/steps/{step}`,
`POST …/onboarding/{id}/complete|admin/accept|transfer|
transfer/accept|subdomain/change-request`,
`POST …/onboarding/{id}/ops/approve-publication|
ops/approve-subdomain-change`,
`GET /api/institutions/public/{subdomain}` — pure handler;
shared wiring/OpenAPI Coordinator-এর, wired না হওয়া পর্যন্ত
live দাবি নয়। পর্দা: wizard ধাপ-তালিকা, বাংলা/ইংরেজি দুই
লেবেল, অসম্পূর্ণ-প্রকাশিত-নয় সতর্কতা, EIIN যাচাই-অবস্থা
পাঠ্যে (রং-মাত্র নয়), touch target ≥৪৪px, মোবাইল-প্রথম।

## তথ্য মডেল
`institution_onboarding_drafts`, `institution_onboarding_steps`,
`institution_subdomain_claims`, `institution_admin_assignments`,
`institution_onboarding_audit` — subdomain অনন্য (heldসহ),
যাচাইকৃত EIIN আংশিক-অনন্য, RLS forced, app role-এর permissive
policy নেই, audit মোছা যায় না (`ON DELETE RESTRICT`)।
নিজের down migration শুধু নিজের পাঁচ টেবিল ফেলে।
