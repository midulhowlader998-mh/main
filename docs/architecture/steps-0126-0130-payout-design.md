# ধাপ ১২৬–১৩০ — পেআউট: Architect নকশা

## পরিধি ও সীমানা
ডিজিটাল সেবা বিক্রি থেকে জমা আয় যাচাই করা প্রাপকের কাছে পাঠানোর
নিয়ন্ত্রিত পথ: আবেদন, খতিয়ান থেকে ব্যালেন্স যাচাই, অঙ্ক আটক
(reservation/hold), প্রাপক-তথ্য যাচাই, অ্যাডমিন অনুমোদন, ব্যাচ,
লাইসেন্সপ্রাপ্ত সরবরাহকারীর মাধ্যমে পাঠানো ও অবস্থা। বাইরে: নিজেরা
ব্যাংক হিসাব ধরে অর্থ রাখা, যাচাই ছাড়া প্রাপক বদল, আয় না থাকলে
অগ্রিম, কাঁচা ব্যাংক/কার্ড তথ্য সংরক্ষণ। কাজ শুধু
`apps/api/src/modules/payments/payouts/` ও এই বিষয়ের তিনটি ডকে।
Shared wiring, OpenAPI, PROGRESS, wallet/balance/earning মডিউলের
ভিতরে হাত নয়। গ্রাহক ০, আয় ০, পাইলট ০।

## প্রমাণিত অবস্থা (probe, কোড বদলের আগে)
- Wallet মডিউলে (ধাপ ৯১–৯৫ + SEC-03) payout primitive আগে থেকেই
  আছে: ops-যাচাই করা destination, fresh step-up, available→held
  hold, provider ছাড়া `no_licensed_provider` প্রত্যাখ্যান, settle/
  release double-entry। সেটি wallet-স্তরের যান্ত্রিক পথ।
- কিন্তু সৃষ্টিকর্তা/বিক্রেতা আয়ের পেআউটের ব্যবসায়িক স্তর নেই:
  আবেদন সারি, অ্যাডমিন অনুমোদন, প্রাপক বদলে দ্বিতীয় অনুমোদন,
  অনুমোদনকারী ≠ প্রেরক পৃথকীকরণ, ব্যাচ, ফেরতের কারণে ব্যালেন্স
  কমলে আটক, spec পথ `POST/GET /api/payouts/requests`,
  `POST /api/admin/payouts/{id}/approve` — কোনোটিই নেই।
- Spec-এর টেবিল তালিকার `ledger_entries`/`creator_balances` অন্য
  দলের (wallet/balance) সত্য; disjoint থাকতে এই মডিউল সেগুলো
  নতুন করে বানায় না, port দিয়ে পড়ে। নিজের টেবিল:
  `payout_requests`, `payout_batches`, `payout_approvals`।

## সিদ্ধান্ত
- **খতিয়ানই সত্য:** ব্যালেন্স প্রতিবার port থেকে আসা entry-র
  যোগফল (credit − debit, BigInt, integer minor unit)। সংরক্ষিত
  সংখ্যা বিশ্বাস করা হয় না। ভগ্নাংশ/শূন্য/ঋণাত্মক/unsafe অঙ্ক,
  মুদ্রা অমিল, duplicate entry id, ঋণাত্মক যোগফল = `LEDGER_MISMATCH`,
  কোনো মান/আবেদন নয়। মুদ্রা খতিয়ান হিসাব থেকে আসে; client-এর
  মুদ্রা দাবি মিল না হলে প্রত্যাখ্যান।
- **আটক (hold):** আবেদন গৃহীত হলেই অঙ্ক reservation হিসেবে আটকে
  যায় একই lock-এর ভিতরে ব্যালেন্স যাচাইসহ — একই ব্যালেন্সে দুটি
  আবেদন দ্বিতীয়টি ব্যর্থ হয়, একই টাকা দুইবার তোলা যায় না।
  ব্যবহারযোগ্য = খতিয়ান যোগফল − সক্রিয় reservation। বাতিল/
  প্রত্যাখ্যান/সরবরাহকারীর নিশ্চিত ব্যর্থতায় আটক ছাড়ে; অজানা
  ফলাফলে (provider error) আটক থাকে, অন্ধ পুনঃপ্রেরণ নয় —
  reconcile-ই পথ।
- **ফেরতে ব্যালেন্স কমলে:** অনুমোদন ও প্রেরণের আগে coverage আবার
  মাপা হয় (আগের আবেদন আগে, FIFO)। আয় ফেরত গিয়ে reservation
  ঢাকতে না পারলে `INSUFFICIENT_AFTER_REFUND` সৎ আটক, অবস্থায়
  `blockedReason` লেখা থাকে; টাকা বানিয়ে পাঠানো হয় না।
- **প্রাপক:** শুধু destination port-এর `verified` রেকর্ড, মালিক ও
  tenant মিলসহ; snapshot-এ id + version + masked ref/last4 মাত্র,
  কাঁচা হিসাব নম্বর কখনো নয় (body-তে এলে প্রত্যাখ্যান)। আবেদনের
  পর প্রাপক বদলালে (version অমিল) পুনঃযাচাই + **দ্বিতীয় অনুমোদন**
  (ভিন্ন অ্যাডমিন) বাধ্যতামূলক; যাচাই না থাকলে অনুমোদনই হয় না।
  প্রেরণের আগেও প্রাপক আবার যাচাই হয়।
- **পৃথকীকরণ:** সৃষ্টিকর্তা নিজের আবেদন অনুমোদন/প্রত্যাখ্যান/
  প্রেরণ করতে পারে না; একই অ্যাডমিন দুই অনুমোদন দিতে পারে না;
  অনুমোদনকারী প্রেরণ (dispatch) করতে পারে না — অ্যাডমিন একা
  অনুমোদন ও পাঠানো দুটোই অসম্ভব। সব সিদ্ধান্তে fresh step-up
  (host-bound `stepUpVerifiedAt`, body দাবি কখনো নয়)।
- **সরবরাহকারী:** host নিবন্ধন করে (routed নয়, secret-shaped ক্ষেত্র
  প্রত্যাখ্যান, secret সংরক্ষণ/echo নয়)। **কোনো লাইসেন্সপ্রাপ্ত
  সরবরাহকারী যুক্ত নেই** — প্রেরণ চেষ্টায় আবেদন `approved` অবস্থায়
  `blockedReason: no_licensed_provider` নিয়ে আটকে থাকে, 503 সৎ
  ত্রুটি, `paid` কখনো নয়। সরবরাহকারী থাকলেও `paid` শুধু তখনই,
  যখন নিশ্চিতকরণে অঙ্ক+মুদ্রা+প্রাপক হুবহু echo মেলে এবং খতিয়ানে
  settlement entry পড়ে; echo না থাকলে `pending_verification`,
  ভুল echo হলে `quarantined` (মানব পর্যালোচনা), settlement ব্যর্থ
  হলে `settlement_pending`। Idempotency চাবি tenant+সৃষ্টিকর্তা+
  operation scope-এ; পুনরাবৃত্তিতে একই আবেদন, ভিন্ন payload-এ
  conflict। সরবরাহকারীর কাছে যায় scope-এর hash-ভিত্তিক চাবি।
- **ব্যাচ:** অনুমোদিত আবেদন এক মুদ্রা/tenant-এ ব্যাচ হয়, মোট অঙ্ক
  সার্ভার হিসাব করে, একটি আবেদন একটি ব্যাচেই। ব্যাচ প্রেরণে
  প্রতিটি item-এর আলাদা ফল; আংশিক সাফল্য আংশিক বলেই লেখা হয়।
- **অনুমতি:** `payout:request/read/approve/dispatch`। Actor
  host-bound session থেকে; body/query পরিচয় পড়া হয় না। অন্যের/
  অন্য tenant-এর আবেদন = একই 404 (oracle নয়)। আবেদন তৈরিতে
  হার-সীমা (rate limit) মডিউলেই; kill-switch-এ সব 503।
- **পর্দা/API মিল (১২৮):** উত্তরে bn/en status নাম, exact
  formatted অঙ্ক দুই ভাষায়, সৎ blocked/pending অবস্থা (success
  শুধু `paid`-এ), খালি তালিকার bn/en বার্তা, touch target ≥44px
  screen model। ত্রুটিতে অঙ্ক/গোপন তথ্য থাকে না।
- **Migration:** `payouts/migrations/0001` — requests/batches/
  approvals, FORCE RLS tenant isolation, অঙ্ক > 0 CHECK, `paid`
  হতে provider id + settlement entry বাধ্যতামূলক CHECK, একই
  অ্যাডমিনের দ্বৈত অনুমোদন UNIQUE, idempotency UNIQUE। জীবন্ত
  PostgreSQL-এ চালানো হয়নি — স্থির পাঠই প্রমাণ। In-memory store
  শুধু dev/test reference, production persistence নয়।

## হুমকি ও উত্তর
| হুমকি | উত্তর |
|---|---|
| অন্যের আয় নিজের হিসাবে তোলা | আবেদন শুধু নিজের খতিয়ান/নিজের যাচাই করা প্রাপকে; অন্যের আবেদন 404 |
| প্রাপক বদলে টাকা ঘোরানো | version snapshot, বদলে পুনঃযাচাই + দ্বিতীয় অনুমোদন, প্রেরণের আগে ফের যাচাই |
| দ্বৈত আবেদনে দ্বিগুণ পেআউট | lock-ভিতরে reservation + idempotency scope; একই ব্যালেন্স দ্বিতীয়বার নয় |
| অ্যাডমিন একা অনুমোদন+পাঠানো | অনুমোদনকারী ≠ প্রেরক, সৃষ্টিকর্তা নিজে সিদ্ধান্ত নয়, step-up |
| সরবরাহকারী ছাড়া ভুয়া paid | provider না থাকলে blocked 503; paid-এ echo + settlement entry দুটোই লাগে |
| ফেরতে আয় কমে গেলেও পাঠানো | অনুমোদন/প্রেরণে FIFO coverage পুনঃযাচাই, সৎ আটক |
| কাঁচা ব্যাংক/কার্ড/secret ফাঁস | body scan প্রত্যাখ্যান, masked snapshot, উত্তরে/অডিটে গোপন তথ্য নয় |
| অপব্যবহার/হার | আবেদন হার-সীমা, অঙ্ক/তালিকা/ব্যাচ আকারের সীমা, kill-switch |

## Coordinator অনুসরণীয় (এই ধাপে করা হয়নি)
Shared wiring-এ payout routes বসানো (actor session থেকে, RBAC-তে
`payout:*` gate), OpenAPI, PROGRESS; ledger/destination port-কে
আসল wallet/balance স্তরে বাঁধা — **একটাই hold পথ বাছতে হবে**:
এই মডিউলের reservation অথবা wallet `requestPayout`-এর hold,
দুটো একসঙ্গে নয় (দ্বৈত আটক হবে); settlement entry wallet
খতিয়ানে `payout_settle` হিসেবে বসানো; PostgreSQL store +
migration ক্রম + জীবন্ত PG প্রমাণ (নতুন migration scope গণনা
shared pg-proof পরীক্ষায় হালনাগাদসহ); অডিট sink বাঁধা; মোবাইল/
ওয়েব পর্দায় screen model-এর ব্রাউজার যাচাই; লাইসেন্সপ্রাপ্ত
সরবরাহকারী চুক্তি + merchant হিসাব (না হলে প্রেরণ blocked-ই
থাকবে)। কোনোটিই এই ধাপে প্রমাণিত বলে দাবি করা হয় না।
