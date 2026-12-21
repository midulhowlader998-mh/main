# ধাপ ৯১–১১৫ — Coordinator merge QA

পাঁচ বিষয়: ওয়ালেট খতিয়ান (৯১–৯৫), ব্যালেন্স (৯৬–১০০), বিলিং
প্ল্যান (১০১–১০৫), চালান (১০৬–১১০), পেমেন্ট অ্যাডাপ্টার
(১১১–১১৫)। প্রতিটি বিষয়ের Architect/QA/Security ডক আগেই ছিল
(`docs/architecture/steps-009*-…-design.md`,
`docs/qa/steps-009*-qa.md`, `docs/security/steps-009*-security.md`);
ওয়ালেট দলের প্রতিবেদন না এলেও তার তিনটি ডক ও কোড tree-তে ছিল,
এই merge-এ যাচাই করে wiring সম্পূর্ণ করা হয়েছে।

## যা বসানো হয়েছে (shared wiring)

- **৯১–৯৫:** `GET /api/v1/wallet/ledger-history`
  (`tenant.wallet.read`) ও `POST /api/v1/wallet/ledger/:id/reverse`
  (`platform.wallet.operate`) একই WalletService-এ mount।
  আগে route দুটি `walletRoutes`-এ gate ছাড়া ঢুকে money-wiring-এর
  fail-closed startup ভাঙছিল (এক পর্যায়ে পুরো repo ১৪১ ব্যর্থ);
  এখন আলাদা `walletLedgerRoutes` + dotted gate map, handler নিজেও
  gate পুনঃযাচাই করে — tenant owner নিজের লেনদেন উল্টাতে পারে না।
- **৯৬–১০০:** balance-এর ৩ route (`tenant.wallet.read` /
  `platform.wallet.operate`), একই wallet service-এর adapter দিয়ে;
  ops derivation-এ `balance:ops` + `wallet:ops` দুটোই। Snapshot
  store বাঁধা নেই: পড়া খতিয়ান পুনঃহিসাব থেকে, refresh সৎ ৫০৩।
  Mismatch alert tenant audit chain-এ যায় (অঙ্ক ছাড়া)।
  `packages/db` pg-proof scope গণনা ৪১→৪২ (নতুন balance scope)।
- **১০১–১০৫:** billing plan-এর ৫ route; নতুন RBAC code
  `platform.billing.plan.manage` (sensitive, non-delegatable,
  শুধু platform_super_admin; catalog ৭৩ = platform ২৭ + tenant ৪৬,
  বাংলা label ও migration 0008সহ)। Tenant type tenant record-এর
  `kind` থেকে, membership প্রতি অনুরোধে পুনঃপড়া। Usage port ও
  পেমেন্ট অ্যাডাপ্টার নেই: সীমা-কমানো বদল `USAGE_UNVERIFIED`,
  প্ল্যান বদল সৎ ৫০৩ `PAYMENT_UNAVAILABLE`, entitlement নড়ে না।
- **১০৬–১১০:** চালান সংঘর্ষের Coordinator সিদ্ধান্ত — দুটি
  চালান-ব্যবস্থা live নয়, আবার legacy পড়া সরালে পরিশোধিত চালান
  হারাত। তাই **একটি একীভূত পৃষ্ঠ**: list/detail legacy (নিজের
  account, member-পাঠযোগ্য আগের মতোই) + নতুন মডিউল (tenant-owner)
  মিশিয়ে; pay/pdf নতুন মডিউলের। `app.js`-এ `bodyBytes` binary
  পথ (শুধু `application/pdf`, sanitized attachment নাম, JSON-এ
  base64 নয়)। Price-book/tax/accounting-ledger/gateway port
  বাঁধা নেই: draft/issue/pay fail-closed ৫০৩, অবস্থা বদলায় না।
- **১১১–১১৫:** payment adapter-এর ৩ route
  (`tenant.payment.write/read`)। অঙ্কের সত্য legacy চালান
  (payer = চালানের accountId, মোট server record থেকে; client
  অঙ্ক উপেক্ষিত, card/secret ক্ষেত্র প্রত্যাখ্যান)। মার্চেন্ট ০:
  checkout সৎ ৫০৩ `PROVIDER_NOT_CONFIGURED`, কোনো attempt তৈরি
  হয় না। Settlement/ledger port বাঁধা নেই — যাচাই-করা পেমেন্টও
  `settlement_pending`-ই থাকত, ভুয়া `verified_paid` নয়।
  Provider নিবন্ধন host-only, route নয়।

মোট route ১৭টি ঠিক একবার (খতিয়ান ২ + ব্যালেন্স ৩ + প্ল্যান ৫ +
চালান ৪ + অ্যাডাপ্টার ৩); নিট নতুন operation ১৫ (চালানের দুটি
পড়া legacy-র জায়গায়)। Actor সবসময় verified session থেকে;
body/query-র actor/tenant/role/amount ক্ষেত্র কখনো বিশ্বাস নয়।
অন্যের/অন্য tenant-এর নথি missing-এর মতোই ৪০৪।

## গোনা ফল (Coordinator নিজে চালিয়ে)

- Merge regression আসল HTTP-তে: `steps-0091-0115-merge.test.js`
  **৫/৫ পাস** (route table/gate/anon ৪০১, খতিয়ান+ব্যালেন্স ও
  ops gate, প্ল্যান gate + tenantType সত্য + পেমেন্ট ৫০৩, একীভূত
  চালান + মার্চেন্ট-ছাড়া ৫০৩, PDF binary পথ)।
- মডিউল পরীক্ষা: wallet ledger ১০/১০, balance ১৫/১৫, billing
  plan ২২/২২, invoice ১৭/১৭, payment adapter ২৪/২৪; wiring
  পরীক্ষা যথাক্রমে ৬/৬, ১০/১০, ৭/৭, ৮/৮, ৭/৭।
- পুরো repo এক চালানোয় `npm test`: **২৭৭৯/২৭৭৯ পাস, ব্যর্থ ০,
  skipped ০** (exit 0)। `npm run typecheck`: ত্রুটি ০।
- OpenAPI পুনরুৎপাদন: **১০৬৬ operation** (৫৭৭ আসল schema, ৪৮৯
  envelope-only), ৯২১ path, ৪১ মডিউল, drift নেই
  (`openapi:check` পাস)।
- pg-proof: scope ৪২ (৪১ মডিউল + platform শেষে), পরীক্ষা পাস।
- QA/Security পুনঃযাচাই: `docs/qa/steps-0066-0115-wiring-recheck-qa.md`
  (জীবন্ত HTTP probe ১৯৯/১৯৯), 
  `docs/security/steps-0066-0115-wiring-recheck-security.md`
  (আক্রমণ আটকানো, খোলা P3 সংশোধিত)।

## আটকানো (সৎ, পাস বলে চালানো হয়নি)

- আসল লাইসেন্সধারী প্রোভাইডার/মার্চেন্ট ০: ওয়ালেট
  `pending_provider`, checkout ৫০৩, কোনো আসল অর্থ চলাচল
  প্রমাণিত নয়। ব্যক্তিগত মোবাইল-ব্যাংকিং gateway হিসেবে বাঁধা
  হয়নি।
- আসল PostgreSQL-এ migration প্রয়োগ (wallet 0005, balance
  0001, plans/invoices/adapter 0001, rbac 0008) ও RLS/trigger
  প্রমাণ নেই; snapshot/plan/invoice/attempt store স্মৃতিতে।
- চালানের price-book/tax/accounting-ledger/gateway port,
  settlement port, usage গণনা — কোনোটিই বাঁধা নেই, সংশ্লিষ্ট
  পথ fail-closed।
- ব্রাউজার/মোবাইলে পর্দার চাক্ষুষ যাচাই এই merge-এ হয়নি
  (balance ওয়েব পর্দা যোগ হয়েছে, পরীক্ষা পাস; আসল যন্ত্রে
  দেখা বাকি)।

গ্রাহক ০, আয় ০, পাইলট ০। পরের বিষয় PROGRESS-এ: ১১৬–১৪০।
