# ধাপ ২৯৬–৩০০ — বই: Architect নকশা

## পরিধি ও সীমানা
ডিজিটাল বইয়ের তালিকা, লেখক ও প্রকাশকের তথ্য, অধ্যায়-কাঠামো,
নমুনা-অংশের সীমা, পড়ার প্রবেশ ও মূল্য/বিনামূল্যের অবস্থা, অধিকার
ঘোষণা ও প্রকাশ-পর্যালোচনা, সংস্করণ — শিক্ষামূলক ও সাধারণ ডিজিটাল
বই, ডিজিটাল সীমার ভেতরে। বাদ: শারীরিক বই পাঠানো, অনুমতি ছাড়া
অন্যের বই তোলা, ভুয়া পাঠক-সংখ্যা, শিশুদের অনুপযুক্ত বইয়ে প্রবেশ,
আসল পেমেন্ট সংগ্রহ, ফাইল সংরক্ষণ/signed URL।
কাজ শুধু `apps/api/src/modules/books/book-catalog/` ও এই বিষয়ের তিনটি
নথিতে (নকশা/QA/Security)। Shared wiring, OpenAPI, PROGRESS, পাশের
books ফাইলে হাত নয় — মিলন Coordinator-এর কাজ।
গ্রাহক ০, আয় ০, পাইলট ০।

## প্রমাণিত ফাঁক (কোড বদলের আগে probe)
বিদ্যমান `books/` মডিউলে তালিকা, অধ্যায়-লেখা, entitlement, অগ্রগতি,
bookmark, kill switch আছে — সেগুলো নতুন বলে চালানো হচ্ছে না এবং
duplicate সত্তা/route বানানো হচ্ছে না (নতুন route-এর prefix
`/api/book-catalog/`, টেবিলের prefix `book_catalog_`)। কিন্তু
`rightsDeclaration`, `coverRef`, `childSuitability`, `minAge`,
`reviewer`, `idempotency`, `edition`, `sample`, `fileRef`,
`publisher` — books মডিউলে প্রতিটির ০টি মিল। অর্থাৎ: (১) অধিকার
ঘোষণা ও আলাদা reviewer-এর পর্যালোচনা নেই — মালিক নিজেই
`status: published` বসাতে পারে; (২) প্রচ্ছদ, প্রকাশক, বাংলা+ইংরেজি
শিরোনাম/বিবরণ নেই; (৩) শিশু-উপযোগিতার চিহ্ন নেই; (৪) প্রকাশিত
বই সরাসরি সম্পাদনা করা যায় — সংস্করণ/snapshot নেই, ক্রেতার
মূল্য-snapshot নেই; (৫) নমুনা শুধু প্রথম N অধ্যায়ের গণনা, অধ্যায়ভিত্তিক
নমুনা-চিহ্ন ও অনুপাত-সীমা নেই; (৬) ISBN অনন্য নয় — একই বই দুইবার
তোলা যায়; (৭) audit-rollback, idempotency, version-conflict নেই।
এই ফাঁকগুলোই এই গভীর স্তর: বই-তালিকা/সংস্করণ/অধ্যায়/প্রবেশাধিকার-এর
প্রকাশনা-শাসন স্তর। অধ্যায়ের লেখা (body) এখানে নয় — `contentRef`
শুধু ফাইল-নির্দেশ, আসল ফাইল host-এর।

## অপরিবর্তনীয় নিয়ম (spec ২৯৬–৩০০)
1. **অবস্থা-প্রবাহ:** `draft → in_review → published → archived`;
   `in_review → draft` শুধু reviewer-এর প্রত্যাখ্যানে (কারণ
   বাধ্যতামূলক) বা মালিকের প্রত্যাহারে। ধাপ লাফানো নেই
   (`INVALID_TRANSITION`)। খসড়া/in_review বই পাঠক ও অন্য
   প্রকাশকের কাছে `NOT_FOUND` — অস্তিত্বও ফাঁস নয়।
2. **অধিকার ও পর্যালোচনা আলাদা মানুষ:** প্রতিটি বইয়ে অধিকার
   ঘোষণা (`own_work`/`licensed`/`public_domain` + বিবৃতি;
   `licensed` হলে licence নির্দেশ বাধ্যতামূলক)। প্রকাশ শুধু
   `book_reviewer`/`institution_admin`/`owner` ভূমিকার, এবং তিনি
   বইয়ের মালিক হতে পারবেন না (`SELF_REVIEW_FORBIDDEN`)। প্রতিটি
   সিদ্ধান্ত append-only ইতিহাসে। জমা ও অনুমোদন — দুই জায়গাতেই
   প্রকাশ-দরজা: প্রচ্ছদ, বাংলা+ইংরেজি বিবরণ, লেখক, প্রকাশক,
   অধিকার ঘোষণা, শিশু-উপযোগিতা, ≥১ অধ্যায়, প্রতিটি অধ্যায়ে
   `contentRef`, নমুনা-সীমা (`PUBLISH_GATE_FAILED`, ঘাটতির
   তালিকাসহ)। অধ্যায়হীন/প্রচ্ছদহীন/অধিকারহীন প্রকাশ অসম্ভব।
3. **নমুনা-সীমা:** নমুনা অধ্যায় শুধু শুরু থেকে ধারাবাহিক
   (অবস্থান ১..k) এবং সংখ্যায় সর্বোচ্চ `max(১, মোটের ২০%-এর
   নিচের পূর্ণসংখ্যা)`। সীমা পেরোলে প্রকাশ আটক; নমুনার বাইরের
   অধ্যায় প্রবেশ ছাড়া কখনো খোলে না।
4. **কাঠামো জমে যায়:** অধ্যায়/শিরোনাম/প্রচ্ছদ/উপযোগিতা/অধিকার
   শুধু খসড়ায় বদলায়; in_review/published/archived-এ
   `BOOK_LOCKED`। প্রকাশিত বই বদলাতে নতুন edition (খসড়া,
   `supersedesId`সহ, অধ্যায় অনুলিপিসহ) আবার পর্যালোচনা দিয়ে
   যাবে; পুরোনো edition ও তার পাঠক অক্ষত। প্রতিটি প্রকাশে
   version-snapshot (শিরোনাম/মূল্য/অধ্যায়-গণনা/অধিকার-ভিত্তি) জমে।
5. **মূল্য ও প্রবেশের অধিকার:** মূল্য integer minor unit, float নয়;
   ০ = বিনামূল্যে। প্রকাশিত বইয়ের মূল্য বদলানো যায় (audit-সহ),
   কিন্তু পাঠকের snapshot (মূল্য/মুদ্রা/edition) ও প্রবেশ বদলায় না।
   Paid প্রবেশ `pending_payment` — entitlement port সত্য বললেই
   `active`; port না থাকলে কখনো ভুয়া paid নয়। এক পাঠক-বইয়ে
   একটাই প্রবেশ-সারি; দ্বৈত জমা একই ফল (`duplicate: true`)।
   প্রত্যাহার (archive, কারণ বাধ্যতামূলক) হলেও সক্রিয় পাঠকের
   প্রবেশ ও অগ্রগতি থাকে, নতুন প্রবেশ আটক (`BOOK_WITHDRAWN`)।
   Admin কারণসহ প্রবেশ বাতিল (refund) করতে পারে — তখন বিষয়বস্তু
   আবার locked।
6. **শিশু নিরাপত্তা:** প্রতিটি বইয়ে `childSuitability`
   (`all_ages`/`guardian_required`/`adults_only`) ও `minAge`।
   Host session-এর `isChild`/`ageYears`/`guardianConsent` দাবি
   ধরে সার্ভারে যাচাই (`CHILD_NOT_SUITABLE`)। Body-তে বয়স/সম্মতি
   বসিয়ে পাশ কাটানো যায় না — দাবি শুধু session থেকে।
7. **বিষয়বস্তুর গোপনীয়তা:** অধ্যায়ের `contentRef` শুধু
   মালিক/admin, পর্যালোচনার সময় reviewer, সক্রিয় পাঠক, আর
   নমুনা অধ্যায়ে সবার (প্রকাশিত বইয়ে)। প্রবেশ ছাড়া/pending/
   বাতিল পাঠকের উত্তরে `contentRef: null` + `locked: true`।
   ফাইল-লিংক সরাসরি ছড়ানোর পথ নেই। পাঠক-সংখ্যা শুধু আসল সক্রিয়
   প্রবেশ থেকে গণনা; body-র `readerCount`/`rating` whitelist-এ
   ফেলে দেওয়া হয়। অধিকার-বিবৃতি শুধু মালিক/admin/reviewer দেখে;
   সাধারণ পাঠক শুধু অধিকার-ভিত্তি দেখে।

## সিদ্ধান্ত
- **তথ্য মডেল:** `book_catalog_books`, `book_catalog_chapters`,
  `book_catalog_access`, `book_catalog_publication_reviews`,
  `book_catalog_versions`, `book_catalog_audit`,
  `book_catalog_idempotency`। Spec-এর `books`/`book_chapters`/
  `book_access` নামে `book_catalog_` prefix — বিদ্যমান
  `books`/`book_chapters`/`book_entitlements`-এর সঙ্গে সংঘর্ষ
  এড়াতে। সব সারিতে `tenant_id`; composite `(tenant_id, id)` FK,
  RLS forced, app role-এর permissive policy নেই। Slug ও ISBN
  tenant-এ অনন্য (archived বাদে) — একই বই দুইবার তোলা আটক
  (`DUPLICATE_SLUG`/`DUPLICATE_ISBN`); ISBN-13 checksum যাচাই।
- **অনুমতি-সারণি:** তৈরি `publisher`/`author`/`institution_admin`/
  `owner`; সম্পাদনা/অধ্যায়/জমা শুধু মালিক বা admin; প্রকাশ/
  প্রত্যাখ্যান শুধু মালিক-নন reviewer/admin; প্রবেশ নেওয়া যেকোনো
  লগইন করা পাঠক (নিজের বইয়ে মালিক নয়); পড়া: প্রকাশিত সবাই,
  খসড়া শুধু মালিক/admin/reviewer, archive শুধু সক্রিয় পাঠক+
  মালিক/admin। Ops (`isOps`) শুধু পড়ে (contentRef ছাড়া), কখনো
  বদলায় না। Tenant/ভূমিকা/বয়স-দাবি শুধু host session থেকে;
  body/query-র ভূমিকা/tenant/status/মূল্য-গণনা উপেক্ষা।
- **Tenant বিচ্ছিন্নতা:** অন্য tenant-এর বই পড়া/বদল/প্রবেশ/audit
  সব `NOT_FOUND`; তালিকা ও গণনায় অন্য tenant-এর সারি ০।
- **দ্বৈত জমা ও দুই সম্পাদক:** তৈরি ও প্রবেশ `idempotencyKey`-তে
  একই ফল, ভিন্ন payload-এ `IDEMPOTENCY_CONFLICT`। বদলে
  `expectedVersion` মিল না হলে `VERSION_CONFLICT`।
- **Audit আগে:** প্রতিটি বদলে audit; host audit sink ব্যর্থ হলে
  পুরো বদল ফিরে যায় (`AUDIT_UNAVAILABLE`)। Audit-এ contentRef,
  অধিকার-বিবৃতি বা idempotency key নেই।
- **অগ্রগতি:** প্রবেশে edition-এর মোট অধ্যায়-গণনা snapshot;
  `markChapterRead` শুধু সক্রিয় প্রবেশ ও ওই বইয়ের অধ্যায়ে,
  দ্বৈত পাঠ গণনায় বাড়ে না; শতাংশ গণনা থেকে derived। প্রত্যাহারের
  পরও সক্রিয় পাঠকের অগ্রগতি চলতে থাকে।
- **যাচাই:** শিরোনাম ১–২০০ অক্ষর (বাংলা+ইংরেজি), বিবরণ ≤৫০০০,
  slug ছোট-হাতের, মূল্য ≥০ integer, মুদ্রা ৩ অক্ষর, অধ্যায়ের
  অবস্থান অনন্য ও ধনাত্মক, `minAge` ০–২৫, ভাষা `bn`/`en`/`other`।
  অজানা field ফেলে দেওয়া হয়। ত্রুটি বাংলা+ইংরেজি, স্থির code-সহ।
- **হার সীমা:** বদল actor-প্রতি সীমা ১২০; বেশি হলে
  `RATE_LIMITED` (429)।

## API ও পর্দা (ধাপ ২৯৮)
`POST/GET /api/book-catalog/books`, `GET/PATCH …/{id}`,
`POST …/{id}/chapters|submit|withdraw|review|price|archive|edition|transfer|acquire`,
`DELETE …/{id}/chapters/{chapterId}`,
`POST …/{id}/chapters/{chapterId}/read|reorder|file`,
`POST …/{id}/access/revoke`, `GET …/{id}/reviews|versions|audit|screen`,
`GET /api/book-catalog/my-books`
— pure handler; shared wiring/OpenAPI Coordinator-এর, wired না
হওয়া পর্যন্ত live দাবি নয়। পর্দা: প্রকাশকের বই-সম্পাদক তালিকা,
পাঠকের তালিকা ও বই-বিবরণ (অধ্যায়, নমুনা/locked চিহ্ন, পড়ার
অগ্রগতি) — বাংলা/ইংরেজি, খালি অবস্থা সৎ, touch target ≥৪৪px,
HTML escape, contentRef পর্দায় কখনো নয়।

## ফাইল সরবরাহ (port)
অধ্যায়ের ফাইল/PDF শুধু host-এর `fileDelivery.deliver` port দিয়ে,
সার্ভারের অধ্যায়-প্রবেশ যাচাইয়ের পর। Port বাঁধা না থাকলে বা port
ব্যর্থ হলে সৎ `FILE_DELIVERY_BLOCKED` (503); কাঁচা `contentRef`
লিংক হিসেবে দেওয়া হয় না, URL বানানো হয় না। Locked অধ্যায়ে
`PAYMENT_REQUIRED` — port ডাকাই হয় না। Delivery audit-এ URL থাকে না।

## সৎ সীমা
In-memory reference store; migration আসল PostgreSQL-এ চালানো
হয়নি। Session/wiring/OpenAPI, entitlement (পেমেন্ট) port বাঁধা,
প্রচ্ছদ/অধ্যায় ফাইলের আসল সংরক্ষণ ও signed URL, বয়স-দাবির আসল
উৎস (identity/শিশু-নিরাপত্তা বিষয়), বিদ্যমান books entitlement-এর
সঙ্গে মিলন — Coordinator/host-এর কাজ। Wired না হওয়া পর্যন্ত কোনো
পথ live দাবি করা হয় না।
