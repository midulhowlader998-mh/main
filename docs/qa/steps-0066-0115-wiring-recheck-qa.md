# ধাপ ৬৬–৯০ wiring ফেরত-সংশোধন ও ধাপ ৯১–১১৫ মাউন্ট — QA পুনঃযাচাই

পরিধি: (ক) আগের প্রতিবেদন `docs/qa/steps-0066-0090-wiring-qa.md`-এর
P2 ২টি ও P3 ৩টি সংশোধন জীবন্ত HTTP probe-এ বন্ধ কিনা এবং পুরোনো
পাস আচরণে regression আছে কিনা; (খ) ধাপ ৯১–১১৫-এর ১৭টি route
মাউন্ট, gate, প্রোভাইডার/মার্চেন্ট ছাড়া সৎ অবস্থা, চালান
list/detail দ্বৈত নয়, PDF binary পথ, OpenAPI উপস্থিতি।
QA কোনো কোড বদলায়নি; এই প্রতিবেদনই একমাত্র লেখা ফাইল।
পুরো রিপো test চালানো হয়নি (coordinator চালিয়েছেন
২৭৭৪/২৭৭৬; ব্যর্থ ২টি — web balance পৃষ্ঠা, Developer ঠিক
করছেন, ও automation webhook order-dependent — এই probe-এর
পরিধির বাইরে, এখানে পাস দাবি করা হয় না)।

গ্রাহক ০, আয় ০, পাইলট ০। সব probe in-memory mode-এ আসল
`createWiredApp` বুট করে আসল HTTP-তে চালানো (চারটি বিন্যাস:
সরবরাহকারী/storage/scanner ছাড়া; storage আছে scanner নেই;
storage + clean scanner; চালানের host-port-এ test-double
price/tax/ledger/gateway)। আসল PostgreSQL, লাইসেন্সধারী
ওয়ালেট প্রোভাইডার, মার্চেন্ট, object storage, AV scanner,
মেইল/push সরবরাহকারী — কোনোটিই এখানে প্রমাণিত নয়; আটকানো
অবস্থা সৎ কিনা এবং সংশোধন জীবন্ত পথে কাজ করে কিনা, সেটাই
যাচাই হয়েছে।

## রায়: পাস (P1 ০, P2 ০, P3 ০)

নিজে লেখা জীবন্ত HTTP probe (repo-র বাইরে `/tmp`-তে):
**১৯৯ check-এর ১৯৯ পাস, ০ ব্যর্থ** (দুইবার পূর্ণ চালানে একই
ফল)। আগের P2 ২টি ও P3 ৩টি — পাঁচটিই বন্ধ।

## (ক) ধাপ ৬৬–৯০ ফেরত-সংশোধন

### P2-১ — ভুল sha দিয়ে download-gate: বন্ধ

Clean scanner-এ cleared ফাইলে মালিকের ভুল sha
(`000…0`) দিয়ে gate → **৪০৩ `FILE_NOT_VERIFIED`**
(`reason: hash_mismatch`, অস্বীকার ঠিক আছে), কিন্তু তারপর:

- status → `cleared`, `canDownload: true`, `content_changed`
  নেই — নথি/বাইট অক্ষত;
- সঠিক sha-তে gate আবার → ২০০;
- `POST …/links` → ২০১, redeem → ২০০, cap ১-এ দ্বিতীয়
  redeem → ৪০৩;
- revalidate → ৪০৯ `REVALIDATION_NOT_ALLOWED` (ইতিমধ্যে
  যাচাইকৃত), আগের `CONTENT_BYTES_REQUIRED` স্থায়ী-আটকানো
  অবস্থা আর নেই।

অন্য সদস্য (manager, private ফাইল) ভুল sha-তে ৪০৪ পায় —
অস্তিত্বের oracle-ও নেই।

### P2-২ — ওয়েব আপলোড ফর্মে context: বন্ধ

- স্থির যাচাই: `apps/web/src/remaining-pages.js`-এর
  `files-upload` ফর্মে এখন `context`
  (select: attachment/document/profile_photo/course_material/
  media) প্রথম ক্ষেত্র; `apps/web/src/api.js`-এর
  `filesInitiateUpload` সেটি স্পষ্টভাবে পাঠায়।
- জীবন্ত: ফর্মের হুবহু আকারে (context/filename/contentType/
  sizeBytes/sha256/visibility + idempotencyKey)
  `POST /api/v1/files/uploads` → storageসহ **২০১**;
  storage ছাড়া **৫০৩ `STORAGE_NOT_CONFIGURED`** (আগের
  ৪২২ `UPLOAD_CONTEXT_INVALID` নয়), কোনো upload/file নথি
  তৈরি হয়নি (count ০ / total ০)।

### P3 তিনটি: বন্ধ

- **Dot-segment:** `/courses/../admin`,
  `/courses/%2e%2e/admin`, `/./admin` — তিনটিই enqueue-এ
  **৪০০**; `//evil…` ও `javascript:…`-ও ৪০০ (আগের মতো);
  স্বাভাবিক `/courses/c1` → ২০১।
- **Inbox `total`:** ৪টি নতুন বিজ্ঞপ্তি enqueue-এর পর
  limit=২ পৃষ্ঠা ১-এ `total ৫, remaining ৫`, cursor-এর
  পৃষ্ঠা ২-তে `total ৫, remaining ৩` — total অর্থ স্থির,
  remaining আলাদা ক্ষেত্রে কমে; পৃষ্ঠা দুটি disjoint।
- **Double-complete:** scanner ছাড়া প্রথম complete ২০০
  (`unavailable`, `canDownload: false`), দ্বিতীয় complete-ও
  **২০০** (আগের ৫০৩ `UPLOAD_TRANSFER_NOT_CONFIGURED` নয়);
  clean scanner-এও দ্বিতীয় complete ২০০ — দুই অবস্থাতেই
  একই idempotent উত্তর।

### পুরোনো পাস আচরণে regression: পাওয়া যায়নি

একই probe-এ আবার যাচাই: অডিট member ৪০৩ / manager ২০০ /
coverage `totalMandatory: 26`; মেইল manager status
`not_configured`, `sent: 0`, member ৪০৩; বিজ্ঞপ্তি read-all
idempotent (দ্বিতীয়বার marked ০); scanner ছাড়া gate ৪০৩ ও
links ৪০৩ (fail-closed); clean scanner-এ cleared → link →
redeem cap পর্যন্ত। সব পাস।

## (খ) ধাপ ৯১–১১৫ মাউন্ট — ১৭ route

### Route টেবিল ও anon

১৭টি route-এর প্রতিটি router-এ **ঠিক একবার** মাউন্ট এবং
permission gate প্রত্যাশিত মানের সঙ্গে মিলেছে (ওয়ালেট
ledger-history/reverse ২, balance read/verify/refresh ৩,
billing plans/subscription/admin-create/admin-patch/change ৫,
চালান list/detail/pay/pdf ৪, payments
checkout/verify/attempt ৩)। Anon ডাকে **১৭/১৭-তেই ৪০১**।

### Member/owner/ops gate (জীবন্ত)

- **ওয়ালেট/balance (৯১–১০০):** member-এর ওয়ালেট খোলে
  `pending_provider` (প্রোভাইডার ছাড়া সৎ); নিজের ইতিহাস
  ২০০ খালি তালিকা, অন্যের ওয়ালেটে ইতিহাস/balance দুটোই
  ৪০৪ (একই উত্তর, oracle নেই); balance নিজের ২০০, সব মান
  ০, `isEmpty: true`, snapshot অনুপস্থিত বলে সৎ। Reversal
  member/owner/viewer — body-তে ভুয়া ops দাবিসহ — ৪০৩;
  আসল ops অনুপস্থিত transaction-এ ৪০৪ (ভুয়া reversal নয়)।
  Balance verify member/owner ৪০৩, ops ২০০; snapshot
  refresh member ৪০৩, ops **৫০৩** (snapshot store বাঁধা
  নেই — ভুয়া সাফল্য নয়)।
- **বিলিং প্ল্যান (১০১–১০৫):** member/owner/viewer প্ল্যান
  তৈরি ৪০৩ (ভুয়া admin দাবিসহ), ops ২০১ খসড়া; খসড়া
  tenant-এর তালিকায় লুকানো, ops প্রকাশের পর member তালিকায়
  ১টি; member patch ৪০৩। মার্চেন্ট ছাড়া owner-এর
  subscription change → **৫০৩ `PAYMENT_UNAVAILABLE`**,
  subscription তারপরও `null` (অবস্থা বদলায়নি); member/viewer
  change ৪০৩।
- **চালান (১০৬–১১০):** list member/owner ২০০ খালি (সৎ);
  অনুপস্থিত detail owner/member ৪০৪; অনুপস্থিত pay owner
  ৪০৪, viewer ৪০৩; অনুপস্থিত pdf owner ৪০৪, member ৪০৩।
  `invoices106.portsConfigured`-এর চারটি port-ই `false` —
  price-book/tax/ledger/gateway বাঁধা নেই বলে সৎভাবে
  দেখানো, ভুয়া চালান/পরিশোধ নয়।
- **পেমেন্ট অ্যাডাপ্টার (১১১–১১৫):** মার্চেন্ট ছাড়া checkout
  → **৫০৩ `PROVIDER_NOT_CONFIGURED`**, attempt গণনা ০
  (ক্লায়েন্টের পাঠানো অঙ্ক ১ সত্য হয়নি); কার্ড ক্ষেত্র
  ৪০০-এ প্রত্যাখ্যান; অনুপস্থিত verify/attempt ৪০৪;
  viewer checkout ৪০৩; শেষেও attempt ০।

### চালান list/detail দ্বৈত নয়, PDF binary পথ

Host-port test-double দিয়ে আসল চালান seed করে (খসড়া →
জারি `INV-000001`, মোট ৫৭,৫০০ পয়সা সার্ভার-হিসাবে):

- list-এ চালানটি **ঠিক একবার** (legacy + নতুন মডিউল
  মিলিয়ে দ্বৈত নয়); detail owner ২০০ `issued`, member
  ৪০৩/৪০৪ (নতুন-মডিউল পড়ার অধিকার নেই, oracle নেই)।
- খসড়ার PDF → ৪০৯; জারি চালানের PDF → **২০০ binary**,
  ৮৮৭ byte, `%PDF-` দিয়ে শুরু, `content-type:
  application/pdf`, `content-disposition: attachment;
  filename="INV-000001.pdf"`, `x-content-type-options:
  nosniff`, `cache-control: no-store`; member PDF ৪০৩,
  viewer অস্বীকৃত।
- Pay (test-double gateway) → ২০০ অথচ চালান `issued`-ই
  থাকে (checkout মানেই পরিশোধিত নয়), উত্তরে gateway
  গোপন ref নেই; viewer pay ৪০৩।

### OpenAPI

`docs/api/openapi.json`: **৯২১ path, ১০৬৬ operation**।
নতুন ১৭টি operation গুনে যাচাই — **১৭/১৭ উপস্থিত**
(`:id`/`:walletId` → `{id}`/`{walletId}` আকারে)।

## সৎ সীমা

সবকিছু in-memory; আসল PostgreSQL, লাইসেন্সধারী ওয়ালেট
প্রোভাইডার, আসল মার্চেন্ট/gateway, price-book/কর/খতিয়ান
port, object storage, AV scanner, মেইল/push সরবরাহকারী
জীবন্ত প্রমাণিত নয় — সার্ভার সেই অবস্থাগুলো সৎভাবে বলছে
কিনা (৫০৩/pending/খালি) এবং সংশোধনগুলো জীবন্ত পথে কাজ
করে কিনা, সেটাই এখানে প্রমাণিত। চালানের PDF/pay পথে
host-port test-double ব্যবহার হয়েছে, আসল gateway নয়।
পুরো-রিপো ব্যর্থ ২টি (web balance পৃষ্ঠা, automation
webhook order-dependent) coordinator/Developer-এর হাতে,
এই রায়ে ঢাকা পড়েনি। Push করা হয়নি।
গ্রাহক ০, আয় ০, পাইলট ০।
