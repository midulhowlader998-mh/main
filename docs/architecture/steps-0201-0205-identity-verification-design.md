# ধাপ ২০১–২০৫ — পরিচয় যাচাই: Architect নকশা

## পরিধি ও সীমানা
প্রতিষ্ঠান, শিক্ষক, শিক্ষার্থী, অভিভাবক ও কর্মীর পরিচয়-দাবি যাচাই:
বিষয় অনুযায়ী প্রয়োজনীয় নথি, যাচাইকারীর সারি, সিদ্ধান্ত, প্রত্যাখ্যানের
কারণ (বাংলা/ইংরেজি) ও সংশোধিত পুনঃজমা। বাদ: সরকারি পরিচয়পত্র ইস্যু,
নিজে বায়োমেট্রিক মিল তৈরি, যাচাই ছাড়া কাউকে বিশ্বস্ত ঘোষণা। কাজ শুধু
`apps/api/src/modules/identity/verification/` ও এই বিষয়ের তিনটি ডকে
(নকশা/QA/Security)। Shared wiring, OpenAPI, PROGRESS-এ হাত নয়।
গ্রাহক ০, আয় ০, পাইলট ০।

## প্রমাণিত ফাঁক (কোড বদলের আগে probe, ২০২৬-১২-২১)
`verification_cases`/`verification_documents`/`verification_decisions`
apps/packages-এ **০টি** মিল। বিদ্যমান `identity_verification_requests`
টেবিল ও `POST /api/v1/identity/verifications` শুধু অনুরোধ-খসড়া:
নথি, যাচাইকারীর সিদ্ধান্ত, কারণ, পুনঃজমা, সারি — কিছুই নেই। সেই stub
route Coordinator এই মডিউলের handler-এ তুলে দেবেন; wired না হওয়া
পর্যন্ত live দাবি নয়।

## সৎ blocked অবস্থা — KYC প্রোভাইডার
কোনো স্বয়ংক্রিয় KYC প্রোভাইডার যুক্ত **নেই**। `kycPort` না থাকলে
provider-check সৎ **503 `KYC_PROVIDER_NOT_CONFIGURED`**, আবেদন
অপরিবর্তিত, পর্দায়ও সেই ঘোষণা দৃশ্যমান। প্রোভাইডার থাকলেও তার সংকেত
(match/no_match/inconclusive) শুধু যাচাইকারীর জন্য রেকর্ড হয় —
**নিজে থেকে অনুমোদন কখনো নয়**; মানুষের সিদ্ধান্ত বাধ্যতামূলক।
প্রোভাইডার ব্যর্থ হলে 503, কাঁচা ত্রুটি-বার্তা ফাঁস হয় না।

## অপরিবর্তনীয় নিয়ম (spec ২০১–২০৫)
1. **সিদ্ধান্ত ছাড়া বিশ্বস্ত নয়** — অবস্থা বদলায় শুধু রেকর্ড করা
   যাচাইকারী-সিদ্ধান্তে; সিদ্ধান্ত append-only (DB trigger-এ update/
   delete আটকানো), পুরোনো সিদ্ধান্ত পুনঃজমাতেও সংরক্ষিত।
2. **কারণ ছাড়া প্রত্যাখ্যান নয়** — reasonCode বাধ্যতামূলক (DB
   CHECK-ও), `other` হলে বিস্তারিত লাগে; কারণ বাংলা+ইংরেজি দুটোই।
3. **নিজের আবেদন নিজে নয়, অন্য ভাড়াটের নয়** — self-review
   `SELF_REVIEW_FORBIDDEN`; অন্য আবেদনকারী/ভাড়াটের কাছে আবেদনের
   অস্তিত্বই ফাঁস হয় না (`CASE_NOT_FOUND`)।
4. **নথির সরাসরি লিংক নেই** — fileRef কোনো view-তে যায় না; প্রবেশ
   শুধু ৫-মিনিটের, একবার-ব্যবহার্য, actor-বাঁধা grant দিয়ে, bytes
   আসে `filePort` হয়ে (না থাকলে সৎ 503)।
5. **অনুমোদিত পরিচয় অন্য ভূমিকা দেয় না** — শিক্ষক যাচাই কর্মী/অন্য
   বিষয়কে যাচাই করে না; অন্যের হয়ে জমা শুধু tenant/platform admin।

## সিদ্ধান্ত
- **নথি-নীতি (policy `identity-verification-v1`, আবেদনে pin করা):**
  প্রতিষ্ঠান=নিবন্ধন সনদ+ট্রেড লাইসেন্স; শিক্ষক=জাতীয় পরিচয়পত্র+শিক্ষা
  সনদ; শিক্ষার্থী=জন্ম সনদ+অভিভাবকের পরিচয়পত্র; অভিভাবক=জাতীয়
  পরিচয়পত্র; কর্মী=জাতীয় পরিচয়পত্র+নিয়োগপত্র।
- **অবস্থা:** `submitted → under_review → approved/rejected`;
  প্রত্যাখ্যাত → সংশোধিত পুনঃজমা (`submitted`, submissionCount+১,
  পুরোনো নথি superseded); ৩০ দিনে `expired`; বন্ধ অ্যাকাউন্টের
  ঝুলন্ত আবেদন সিদ্ধান্তের মুহূর্তে `withdrawn` (অনুমোদন নয়)।
- **নথি যাচাই:** JPEG/PNG/WebP/PDF মাত্র (SVG/HTML/executable নয়),
  ১KB–১০MB, magic-byte ঘোষিত ধরনের সঙ্গে মিলতে হবে, দ্বৈত extension
  নয়, অসম্পূর্ণ আপলোড নয়, checksum SHA-256 আকারে; মোবাইল ক্যামেরা
  (`mobile_camera`) গ্রহণযোগ্য উৎস।
- **সংঘর্ষ:** একই পরিচয়ে একটি চলমান আবেদন (`DUPLICATE_ACTIVE_CASE`,
  DB partial unique index-ও); idempotency key-তে replay, ভিন্ন
  payload-এ সংঘর্ষ; সিদ্ধান্তে `expectedVersion` — দুই যাচাইকারীর
  একজনেরটাই লাগে।
- **Port-ভিত্তিক, ভুয়া সফল নয়:** `accountPort` (বন্ধ অ্যাকাউন্ট),
  `auditPort` (mutation-এর আগে; ব্যর্থ হলে কিছুই বদলায় না),
  `filePort`, ঐচ্ছিক `kycPort` — অনুপস্থিত হলে নির্দিষ্ট 503।
- **ভূমিকা:** যাচাইকারী `identity_reviewer`/`tenant_admin`/
  `platform_admin` (শেষজন সব ভাড়াটে); actor host session থেকে,
  body/query-র role/tenant/status উপেক্ষা। জমা ঘণ্টায় ১০, সিদ্ধান্ত
  ঘণ্টায় ১২০ (actor প্রতি)।

## API ও পর্দা (ধাপ ২০৩)
`POST /api/identity/verifications` (spec), `GET …/queue`,
`GET …/{id}`, `POST …/{id}/claim|decisions|resubmit|provider-check`,
`POST …/{id}/documents/{docId}/access` — pure handler; shared
wiring/OpenAPI Coordinator-এর। পর্দা: আবেদনকারীর অবস্থা + যাচাইকারীর
সারি, বাংলা/ইংরেজি লেবেল, খালি অবস্থা সৎ, KYC-blocked ঘোষণা,
touch target ≥৪৪px, রং-মাত্র নয় পাঠ্য অবস্থা।

## তথ্য মডেল
`verification_cases`, `verification_documents`,
`verification_decisions`, `verification_access_grants` — RLS forced,
app role-এর permissive policy নেই; case/document FK
`ON DELETE RESTRICT` (ইতিহাস মোছা যায় না); সিদ্ধান্তে কারণ-CHECK ও
append-only trigger। নিজের down migration শুধু নিজের টেবিল ফেলে
(`reversible_with_data_loss`)।
