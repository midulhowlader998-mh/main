# ধাপ ৯৬–১০০ — ব্যালেন্স: Architect নকশা

## পরিধি ও সীমানা
খতিয়ান (ধাপ ৯১–৯৫, wallet-ledger দল) থেকে ব্যালেন্স হিসাব, আটকানো
(held) অর্থ বাদে ব্যবহারযোগ্য (available/usable) পরিমাণ, মোট
(total = available + held) প্রদর্শন এবং সংরক্ষিত snapshot মান
পুনঃহিসাবের সঙ্গে মিলিয়ে যাচাই — এই বিষয়ের কাজ। অর্থ জমা/খরচের
সিদ্ধান্ত, লেনদেন অনুমোদন, top-up/payout/escrow এখানে নয়; ব্যালেন্স
শুধু খতিয়ানের ফলাফল জানায়। কাজ শুধু
`apps/api/src/modules/balance/` ও এই বিষয়ের তিনটি ডকে
(নকশা/QA/Security)। Shared wiring, OpenAPI, PROGRESS, wallet মডিউলের
ভিতরে হাত নয়; wiring Coordinator-এর অনুসরণীয় তালিকায়।
গ্রাহক ০, আয় ০, পাইলট ০।

## প্রমাণিত অবস্থা (probe, কোড বদলের আগে)
বিদ্যমান wallet মডিউলে `getBalance` খতিয়ান থেকে derived মান দেয়
(available/held/points), কিন্তু: (১) মোট (total) মান ও তিন-মানের
বাংলা/ইংরেজি প্রদর্শন-রূপ (presentation) নেই; (২) সংরক্ষিত
snapshot মানের সঙ্গে পুনঃহিসাব মেলানোর স্তর নেই — `reconcile` শুধু
provider-রিপোর্ট করা available-এর সঙ্গে তুলনা করে, held/points বা
snapshot নয়; (৩) entry-ভিত্তিক স্বাধীন পুনঃহিসাব (recompute) করে
derived মানের সঙ্গে মেলানো হয় না, তাই খতিয়ান/derived অমিলে ভুয়া
মান দেখানোর ঝুঁকি অপরীক্ষিত; (৪) একই সঙ্গে লেনদেন ও ব্যালেন্স পড়ায়
অর্ধেক-পড়া (torn read) অবস্থার সৎ আচরণ সংজ্ঞায়িত নয়।

## সিদ্ধান্ত
- **খতিয়ানই সত্য:** ব্যালেন্স সবসময় entry পুনঃহিসাব থেকে আসে
  (credit − debit, bucket অনুযায়ী available/held/points)। সংরক্ষিত
  snapshot শুধু দ্রুত দেখানো/যাচাইয়ের ক্যাশ; snapshot কখনো সত্য নয়।
  Snapshot-এর `asOfEntryCount` বর্তমান entry সংখ্যার সমান অথচ মান
  ভিন্ন হলে তা অসঙ্গতি (mismatch) — মান দেখানো হবে না, সতর্কবার্তা
  (alert sink) যাবে। Snapshot পুরোনো (entry বেড়েছে) হলে তা শুধু
  `stale` চিহ্ন, ভুল নয়; দেখানো মান পুনঃহিসাবেরই। Ops snapshot
  refresh-ই মেরামতের পথ: তা পুনঃহিসাব থেকে লেখে বলে tampered cache
  তাকে আটকায় না, কিন্তু অমিল alert হয়ে তবেই overwritten হয়;
  খতিয়ান/derived অমিলে refresh-ও আটকায় (কিছু লেখা হয় না)।
- **ঋণাত্মক অসম্ভব:** কোনো bucket-এর পুনঃহিসাব ঋণাত্মক, entry-তে
  ভগ্নাংশ/শূন্য/ঋণাত্মক/unsafe অঙ্ক, মুদ্রা অমিল (points-এ `PTS`
  ছাড়া অন্য, অর্থে wallet-মুদ্রা ছাড়া অন্য), duplicate entry id,
  বা যোগফল safe-integer সীমা ছাড়ালে — সবই mismatch; কোনো মান
  দেখানো হয় না। অঙ্ক integer minor unit, হিসাব BigInt-এ, প্রদর্শন
  float ছাড়া exact (মুদ্রার fraction digit অনুযায়ী)।
- **Torn read:** adapter পথে derived মান দুইবার পড়া হয় (আগে/পরে);
  মাঝে বদলালে সর্বোচ্চ ৩ বার পুনঃচেষ্টা, তারপর `BALANCE_UNSTABLE`
  সৎ ত্রুটি — অর্ধেক মান নয়। স্থির অথচ পুনঃহিসাব অমিল হলে mismatch।
- **Interface (ledger দলের সঙ্গে একমাত্র চুক্তি):**
  `LedgerBalancePort.readWalletLedger(actor, walletId)` —
  actor-ভিত্তিক অনুমতি (tenant + owner/ops) ledger-পক্ষেই যাচাই হবে;
  অন্যের/অন্য tenant-এর wallet = `null` (missing-এর মতোই, IDOR
  oracle নয়)। ফেরত: walletId, currency, status, bucket-চিহ্নিত
  entry তালিকা, ঐচ্ছিক ledger-derived মান ও সংরক্ষিত snapshot।
  এই মডিউল wallet-এর টেবিল/ভিতরে হাত দেয় না। বিদ্যমান
  `WalletService`-এর public পদ্ধতি (`getWallet`/`getBalance`/
  `getStatement`) দিয়ে চলা structural adapter
  (`createWalletLedgerBalancePort`) দেওয়া আছে; ledger দল সরাসরি
  port বাস্তবায়ন করলে adapter লাগবে না।
- **অনুমতি:** পড়তে `balance:read` (legacy `wallet:read` গ্রহণযোগ্য)
  বা ops (`balance:ops`/`wallet:ops`)। Verify (পুনঃহিসাব প্রতিবেদন,
  অঙ্ক ছাড়া শুধু গণনা) ও snapshot refresh শুধু ops। অনুমতি না থাকলে
  port ডাকার আগেই 403 — অস্তিত্বের oracle নয়। Actor সবসময়
  host-bound session থেকে; body থেকে কখনো নয়।
- **পর্দা/API মিল (৯৮):** উত্তরেই তিন মান (মোট/আটকানো/ব্যবহারযোগ্য)
  + points আলাদা, বাংলা/ইংরেজি নাম ও exact formatted অঙ্ক দুই
  ভাষায়, খালি খতিয়ানে শূন্যের সৎ প্রদর্শন (`isEmpty`), wallet
  status-এর bn/en নাম। Points অর্থ নয়, মোটে মেশে না। ত্রুটির
  উত্তরে কোনো অঙ্ক থাকে না।
- **Migration:** `balance/migrations/0001` —
  `wallet_balance_snapshots` (tenant_id + FORCE RLS, অঙ্ক ≥ 0 CHECK,
  total generated column = available + held, UNIQUE(tenant, wallet))।
  Spec-এর `wallet_accounts`-এ stored মান বসানো ledger দলের এলাকা;
  disjoint থাকতে snapshot আলাদা টেবিলে। জীবন্ত PostgreSQL-এ চালানো
  হয়নি — স্থির পাঠই প্রমাণ। In-memory snapshot store শুধু
  dev/test, production persistence নয় বলে চিহ্নিত।
- **Kill-switch:** `enabled: false` হলে সব পড়া `BALANCE_DISABLED`
  (503), port ডাকা হয় না।

## হুমকি ও উত্তর
| হুমকি | উত্তর |
|---|---|
| অন্যের/অন্য tenant-এর ব্যালেন্স ফাঁস | port-পক্ষে owner/tenant যাচাই, অমিলে null = 404 একই রূপ; অনুমতি ছাড়া port-এর আগেই 403 |
| সংরক্ষিত মান হাতে বদলে সুবিধা | snapshot সত্য নয়; একই asOf-এ অমিল = mismatch, মান লুকানো + alert |
| খতিয়ান/derived অমিলে ভুয়া মান | স্বাধীন পুনঃহিসাব প্রতিবার; অমিলে মান নয়, সৎ ত্রুটি |
| একই সঙ্গে লেনদেনে torn read | দুইবার-পড়া স্থিরতা যাচাই, সীমিত পুনঃচেষ্টা, তারপর unstable ত্রুটি |
| API দিয়ে অঙ্ক অনুমান/oracle | ত্রুটিতে অঙ্ক নেই; verify ops-only ও অঙ্কহীন; not-found একই রূপ |
| অতিরিক্ত বড় সংখ্যায় ভুল প্রদর্শন | BigInt হিসাব, float-ছাড়া formatting, safe-integer সীমা ছাড়ালে mismatch |
| Points অর্থে মিশিয়ে দেখানো | আলাদা bucket/ক্ষেত্র, মোটে কখনো যোগ নয় |

## Coordinator অনুসরণীয় (এই ধাপে করা হয়নি)
Shared wiring-এ balance routes বসানো (actor session থেকে বাঁধা,
`balance:read` RBAC gate; adapter পথে ops actor-কে `balance:ops`-এর
পাশাপাশি `wallet:ops`-ও দিতে হবে, নইলে ledger নিজে 404 দেয় —
আসল WalletService probe-এ প্রমাণিত), OpenAPI, PROGRESS;
`packages/db` pg-proof-এর migration-scope গণনা ৪১→৪২ হালনাগাদ
(নতুন balance scope); ledger দলের সরাসরি
`LedgerBalancePort` বাস্তবায়ন অথবা adapter দিয়ে wiring; snapshot
টেবিলের PostgreSQL store + migration ক্রমে বসানো ও জীবন্ত PG প্রমাণ;
alert sink-কে অডিট খাতায় বাঁধা; মোবাইল পর্দায় presentation রূপের
ব্রাউজার যাচাই। কোনোটিই এই ধাপে প্রমাণিত বলে দাবি করা হয় না।
