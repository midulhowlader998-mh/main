# ধাপ ৯১–৯৫ — ওয়ালেট খতিয়ান: Architect নকশা

## পরিধি ও সীমানা
প্রতিটি অর্থ-চলাচল দ্বৈত নথিতে, কোনো নথি বদল/মোছা নয়, ভুল হলে
উল্টো নথি (reversal), প্রতিটি নথির কারণ ও সংযোগ — এই বিষয়। বাইরের
পেমেন্ট গ্রহণ/উত্তোলনের সরবরাহকারী সংযোগ এখানে নয়; লাইসেন্সধারী
প্রোভাইডার না থাকলে ওয়ালেট `pending_provider`, কোনো ব্যালেন্স তৈরি
হয় না (ভুয়া অর্থ নয়)। কাজ শুধু
`apps/api/src/modules/wallet/` ও এই বিষয়ের তিনটি ডকে। Shared
wiring, OpenAPI, PROGRESS, অন্য বিষয়ে হাত নয়। গ্রাহক ০, আয় ০,
পাইলট ০।

## প্রমাণিত ফাঁক (probe, কোড বদলের আগে)
বিদ্যমান wallet মডিউল শক্ত ছিল (দ্বৈত নথি, idempotency SEC-17,
tenant/owner বিচ্ছিন্নতা, append-only DB trigger), কিন্তু probe-এ:
১. **Reversal পথই নেই:** `kind: 'reversal'` টাইপে থাকলেও সংশোধনী
   নথি করার কোনো method/route ছিল না — ভুল শোধরানোর উপায় নেই।
২. **ইতিহাসে কারণ/সংযোগ নেই:** statement শুধু কাঁচা entry
   (id/account/direction/amount); ধরন, কারণ, reference, বাংলা/ইংরেজি
   লেবেল, running balance কিছুই নয়; topup-এর metadata ফাঁকা।
৩. **অপরিবর্তনীয়তা ভাঙা যায়:** ফেরত পাওয়া statement entry বদলে
   দিলে ব্যালেন্স ৩০০০→৯৯৯৯৯৯ হয়ে যেত (একই object reference)।
৪. **Pagination ঢিলা:** `cursor: "1abc"` গৃহীত, `limit: NaN` ফাঁকা
   তালিকা + `nextCursor: "0"` (অসীম loop-এর পথ)।
৫. লেনদেনে একাধিক মুদ্রা/ভুয়া wallet-leg/যোগফল-overflow যাচাই
   postTransaction-এ ছিল না; integrity check শুধু যোগফল ও শেষ
   ব্যালেন্স দেখত।

## সিদ্ধান্ত
- **একটিমাত্র লেখার পথ:** `postTransaction` (অভ্যন্তরীণ) — সব মডিউল
  service দিয়েই লেখে, সরাসরি টেবিলে লেখার পথ নেই। প্রতিটি
  লেনদেন: ≥২ leg, **একটিই মুদ্রা**, ক্ষুদ্রতম এককে ধনাত্মক
  পূর্ণসংখ্যা, debit=credit হুবহু (BigInt যোগ, overflow প্রত্যাখ্যান),
  duplicate/malformed leg নয়, points bucket-এ শুধু PTS ও অর্থ
  bucket-এ PTS নয়, wallet-leg অবশ্যই এই tenant-এর আসল wallet ও
  তার নিজের মুদ্রায়। যেকোনো যাচাই ব্যর্থ হলে কিছুই লেখা হয় না
  (অর্ধেক নথি নয়)। User account কখনো ঋণাত্মক নয়।
- **কারণ ও সংযোগ:** প্রতিটি transaction-এ `reason` (system চলাচলে
  reason-code যেমন `topup.confirmed`, points/reversal-এ লিখিত কারণ)
  ও metadata-তে ব্যবসায়িক সংযোগ (topupId/escrowId+reference/
  payoutId)। ইতিহাসে (`getLedgerHistory`) মালিক দেখেন ধরনের
  বাংলা/ইংরেজি লেবেল, bucket, চিহ্নসহ অঙ্ক, কারণ, reference,
  সংশোধনী-সংযোগ দুই দিকেই ও bucket-এর running balance। Payload
  hash, idempotency key, provider ref, প্রতিপক্ষের wallet id
  ইতিহাসে যায় না। খালি ইতিহাস সৎ খালি তালিকা।
- **অপরিবর্তনীয়তা:** posted transaction freeze করা; statement/
  history/reversal ফেরত দেয় copy। PostgreSQL-এ 0001-এর append-only
  trigger আগের মতোই। (Inject করা store object-এর মালিক host —
  সেটি সরাসরি বদলানো host-এর ক্ষমতা, integrity check তা ধরে।)
- **সংশোধনী (reversal):** `reverseTransaction` — শুধু ops, কারণ
  (৩–৫০০ অক্ষর) ও idempotency key আবশ্যক, আসল লেনদেনের হুবহু উল্টো
  leg, `reversesTransactionId` সংযোগ, একই মূলের একটিই reversal
  (একই key+কারণে replay একই নথি ফেরত, ভিন্ন কারণে conflict, নতুন
  key-তে প্রত্যাখ্যান), reversal-এর reversal নয়, অন্য tenant-এর
  লেনদেন অস্তিত্বহীন (404)। অর্থ খরচ হয়ে গেলে reversal প্রত্যাখ্যান
  (`INSUFFICIENT_FUNDS`) — ঋণাত্মক ব্যালেন্স বানানো হয় না, ops-কে
  আগে মিলান করতে হয়। Reversal topup/escrow/payout-এর status
  বদলায় না; সেগুলোর মিলান ops-এর স্পষ্ট দায়িত্ব, নীরব পার্শ্বপ্রভাব
  নয়। সমান্তরাল দুই reversal-এ lock-এর কারণে একটিই বসে।
- **Integrity check শক্ত:** `verifyLedgerIntegrity` এখন প্রতিটি
  লেনদেনের ভারসাম্য/এক-মুদ্রা/leg-বৈধতা, entry↔transaction↔tenant
  সংযোগ, duplicate id, reversal সংযোগের হুবহু-উল্টো ও এককত্ব, এবং
  লেখার ক্রমে কোনো user account ঋণাত্মক হয়েছিল কিনা — সব যাচাই
  করে; ফলাফলে transactions/entries/walletsChecked/reversals গণনা।
- **Migration 0005:** `reason` + `reverses_transaction_id` কলাম,
  reversal-সংযোগ CHECK (reversal হলে সংযোগ+কারণ আবশ্যক, নইলে
  সংযোগ নয়, self-reversal নয়), এক-reversal unique index,
  entry মুদ্রা-আকার CHECK, entry-tenant composite FK, এবং deferred
  constraint trigger — ভারসাম্যহীন/বহু-মুদ্রা/এক-leg লেনদেন COMMIT-ই
  হতে পারে না। জীবন্ত PostgreSQL-এ চালানো হয়নি — স্থির পাঠই প্রমাণ।
- **পর্দা/API মিল (৯৩):** নতুন wallet-owned route আলাদা
  `walletLedgerRoutes` export-এ (`walletRoutes`-এ নয় — shared
  wiring সেটি fail-closed mount করে, gate map ছাড়া route ঢুকলে
  server startup ভাঙে; যাচাইয়ে ধরা পড়ে আলাদা করা হয়েছে):
  `GET /api/v1/wallet/ledger-history` (`wallet:read`) ও
  `POST /api/v1/wallet/ledger/:id/reverse` (`wallet:ops`)। Actor
  সেশন থেকে, body থেকে কখনো নয়। Pagination কঠোর (limit ১–১০০
  পূর্ণসংখ্যা, cursor শুধু অঙ্ক)।

## হুমকি ও উত্তর
| হুমকি | উত্তর |
|---|---|
| নথি বদল/মোছা | freeze+copy, DB append-only trigger, integrity check |
| অন্যের/অন্য tenant-এর খতিয়ান দেখা বা উল্টানো | owner/ops + tenant বাঁধন, নইলে 404 |
| একই সংশোধনী দুইবার / দ্বৈত সুবিধা | এক-reversal নিয়ম service+DB unique, idempotent replay |
| ঋণাত্মক/ভগ্নাংশ/শূন্য/অতিবড় অঙ্ক | ধনাত্মক পূর্ণসংখ্যা, BigInt যোগ, overflow প্রত্যাখ্যান |
| মুদ্রা না মেলা / points-অর্থ মেশানো | এক-মুদ্রা লেনদেন, bucket-মুদ্রা বাঁধন, wallet-মুদ্রা মিল |
| ভুয়া wallet/অন্য tenant-এর হিসাবে leg | leg-এর wallet অস্তিত্ব+tenant+মুদ্রা যাচাই |
| খরচ-হওয়া অর্থ উল্টে ঋণাত্মক ব্যালেন্স | reversal প্রত্যাখ্যান, কিছুই লেখা হয় না |
| ইতিহাসে গোপন তথ্য ফাঁস | hash/key/provider-ref/প্রতিপক্ষ বাদ |
| সরাসরি SQL-এ ভারসাম্যহীন নথি | deferred balanced-commit trigger (0005) |
| প্রোভাইডার ছাড়া ভুয়া ব্যালেন্স | আগের মতোই pending_provider, অর্থ চলে না |

## Coordinator অনুসরণীয় (এই ধাপে করা হয়নি)
Shared wiring-এ `walletLedgerRoutes` mount করা (`ledger-history` →
`tenant.wallet.read`, `ledger/:id/reverse` → `platform.wallet.operate`),
OpenAPI, PROGRESS; ওয়ালেট পর্দায় ইতিহাসের অংশ বাঁধা (বাংলা/ইংরেজি
লেবেল API থেকেই আসে, মোবাইল পাঠযোগ্যতা ব্রাউজারে যাচাই বাকি);
migration 0005 ক্রমে প্রয়োগ ও জীবন্ত PostgreSQL প্রমাণ; আসল
লাইসেন্সধারী প্রোভাইডার সংযোগ (আলাদা বিষয়)।
