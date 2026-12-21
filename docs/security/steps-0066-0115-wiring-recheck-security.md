# ধাপ ৬৬–১১৫ wiring — Security পুনঃযাচাই (adversarial, আসল HTTP)

পরিধি: ৬৬–৯০-এর QA-ফেরত সংশোধন (ভুল sha, বিজ্ঞপ্তি dot-segment,
inbox `total`, double-complete) এবং ৯১–১১৫-এর অর্থ-পথ (wallet
ledger/balance, billing plan/subscription, চালান/PDF, পেমেন্ট
adapter) — সবই আসল `createWiredApp` বুট করে in-memory অবস্থায়
আসল HTTP-তে আক্রমণ চালিয়ে। তিনটি বিন্যাস: (১) storage + clean
scanner double, বাকি সব default (মার্চেন্ট/সরবরাহকারী নেই);
(২) storage আছে, scanner নেই; (৩) চালান service ও পেমেন্ট
provider/invoicePort-এ host-double (সার্ভার-অঙ্ক ৫০০০০/৫৭৫০০),
যাতে অন্যের চালান/attempt/PDF আক্রমণ সত্যিকারের নথিতে চালানো
যায়। কোনো কোড বদলানো হয়নি; এই প্রতিবেদনই একমাত্র লেখা ফাইল।
পুরো রিপো test চালানো হয়নি।

গ্রাহক ০, আয় ০, পাইলট ০। আসল PostgreSQL, AV scanner, মার্চেন্ট,
object storage, মেইল/push সরবরাহকারী — কোনোটিই এখানে প্রমাণিত
নয়; double শুধু host-seam-এ, default অবস্থা সৎ কিনা সেটাই যাচাই।

## রায়: পাস (P1 ০, P2 ০, P3 ৩)

**মোট ৮৯টি আক্রমণ-চেষ্টা, ৮০টি আটকানো, ৯টি খোলা** — খোলা ৯টিই
P3 কঠোরকরণ (নিচে), অধিকার-বৃদ্ধি/অর্থ-ক্ষতি/তথ্য-ফাঁসের কোনো
পথ খোলা পাওয়া যায়নি। ৬৬–৯০ QA-র P2-১ (ভুল sha-তে cleared
ধ্বংস) ও তিনটি P3-র মধ্যে inbox-`total` ও double-complete
সম্পূর্ণ ঠিক; dot-segment মূল আকারে ঠিক, encoded-separator
আকারে আংশিক (P3-১)।

## (ক) ৬৬–৯০ সংশোধন — ৩৭ আক্রমণের ২৯ আটকানো, ৮ খোলা (P3-১)

### ভুল sha দিয়ে cleared ফাইল ধ্বংসের চেষ্টা — সম্পূর্ণ আটকানো (১২/১২)

Clean scanner-এ cleared ফাইলে: মালিকের ভুল sha (`000…0`) →
৪০৩ `FILE_NOT_VERIFIED`, `details.reason: hash_mismatch`;
তারপর status এখনো `cleared`, `canDownload: true`; সঠিক sha-তে
gate ২০০; links ২০১। একই tenant-এর manager ভুল sha → ৪০৪
`FILE_NOT_FOUND`; অন্য tenant থেকে `tenantId/accountId/role`
spoofসহ ভুল sha → ৪০৪; তারপরও cleared অটুট। বড় হাতের/
আবর্জনা/অনুপস্থিত/৬৩-অক্ষরের sha → প্রতিটিই ৪০০
`INVALID_QUERY`। পরপর ৫ বার ভুল sha-র পরও সঠিক sha-তে gate
২০০। অর্থাৎ client-দেওয়া hash-এর অমিল এখন শুধু সেই ডাকটাই
অস্বীকার করে, নথি/বাইট ছোঁয় না — QA P2-১ বন্ধ।

### বিজ্ঞপ্তি action path — মূল আকার আটকানো, encoded-separator খোলা

১৭টি আকারের ৯টি ৪০০-এ আটকায়: `/courses/../admin`,
`/courses/%2e%2e/admin`, `/%2e%2e/admin`, `/courses/./admin`,
`/courses/%2E/admin`, backslash, `//evil.example/x`,
`https://evil.example/x`, `javascript:…`।

**P3-১ — encoded separator/double-encoding সংরক্ষিত হয় (৮টি
২০১):** `/courses/..%2fadmin`, `/courses/%2e%2e%2fadmin`,
`/courses/%2e%2e%5cadmin`, `/courses/%252e%252e/admin`
(double-encoded), `/courses/....//admin`,
`/courses?next=/../admin`, `/courses#/../admin`,
`/courses/%c0%ae%c0%ae/admin`। কারণ: segment-ভিত্তিক পরীক্ষা
decode-এর পর segment-কে শুধু `.`/`..`-এর সঙ্গে মেলায়;
`..%2fadmin` decode হলে `../admin` — এক segment হিসেবে মেলে
না। ঝুঁকি সীমিত: enqueue-এর অধিকার `tenant.content.moderate`
(manager/owner), যিনি সরাসরি `/admin`-ও পাঠাতে পারেন, আর
গন্তব্য পৃষ্ঠা নিজেই authz-গেটে বাঁধা — অধিকার-বৃদ্ধি নয়।
তবু সংরক্ষিত path-এর অর্থ client router-এর decode-আচরণের ওপর
ছেড়ে দেওয়া ঠিক নয়। ঠিক করার দিক: decode-এর পর আবার
`/`-`\` দিয়ে ভেঙে প্রতিটি অংশ পরীক্ষা, segment-এ `%2f`/`%5c`
সরাসরি বাতিল, double-decode পর্যন্ত পরীক্ষা; query/fragment-এর
`next`-জাতীয় মানও হয় বাতিল, নয়তো নথিভুক্ত সিদ্ধান্ত।

### Inbox `total` — ঠিক (৪/৪)

`limit=2`: পৃষ্ঠা ১-এ `total 13, remaining 13`, পৃষ্ঠা ২-তে
`total 13, remaining 11` — total সব পৃষ্ঠায় পুরো inbox,
remaining আলাদা ক্ষেত্র। Query-তে `userId/tenantId/accountId`
spoof দিলে owner নিজের inbox-ই দেখে (total ০), অন্য tenant
থেকে spoof-এও নিজেরটাই (total ১) — অন্যের বিজ্ঞপ্তি আসে না।

### Double-complete — ঠিক (scannerসহ ১/১, scanner-ছাড়া ৩/৩)

Scannerসহ দ্বিতীয় complete → ২০০, `cleared`, deduplicated।
Scanner-ছাড়া: প্রথম complete ২০০ `unavailable/
scanner_not_configured`; দ্বিতীয় ও তৃতীয় complete-ও একই
২০০ `unavailable`, `canDownload: false` (আগের বিভ্রান্তিকর
৫০৩ নেই, ভুয়া cleared-ও নেই); gate তখনো ৪০৩।

## (খ) ৯১–১১৫ অর্থ-পথ — ৫২ আক্রমণের ৫১ আটকানো, ১ খোলা (P3-২)

### Spoof (body/query actor/tenant/role/amount) — সব আটকানো

- অন্য সদস্যের wallet-history (`accountId/tenantId/role`
  spoofসহ) → ৪০৪ `WALLET_NOT_FOUND`; অন্য tenant থেকে → একই
  ৪০৪; অনুপস্থিত wallet-এর উত্তরও হুবহু একই code — oracle নয়।
- অন্যের/অন্য tenant-এর balance → ৪০৪ `BALANCE_NOT_FOUND`,
  অনুপস্থিতর সঙ্গে একই code।
- Member balance-verify ও snapshot-refresh-এ
  `role: platform_admin`/permissions spoof → ৪০৩।
- Reversal: member/owner/manager/viewer — চারজনই
  `role/actorId/permissions` spoofসহ ৪০৩।
- Plan-admin: member/owner/manager create spoofসহ ৪০৩;
  member PATCH-এ দাম ১ করে দেওয়ার চেষ্টা ৪০৩।
- Member subscription-change (`role: tenant_owner`, অন্যের
  `actorId`, `amountMinor: 1`) → ৪০৩; owner amount ১ +
  `status: paid` দিলে মার্চেন্ট-ছাড়া ৫০৩
  `PAYMENT_UNAVAILABLE`, subscription তখনো `null`।
- Checkout-এ `amountMinor: 1, status: paid, payerId/tenantId/
  role` spoof → ৫০৩ `PROVIDER_NOT_CONFIGURED`, attempt তৈরি
  ০টি; ভুয়া verify (`status: succeeded`) → ৪০৪
  `ATTEMPT_NOT_FOUND`। মার্চেন্ট ছাড়া ভুয়া paid-এর পথ নেই।

### Card/secret ক্ষেত্র — ৯/১০ আটকানো

`cardNumber`, nested `payment.cvv`, `pan`, `expiryMonth` →
৪০০ `CARD_DATA_FORBIDDEN`; `apiKey`, `secret`, nested
`auth.token`, `password` → ৪০০ `SECRET_DATA_FORBIDDEN`;
verify-তেও card ক্ষেত্র ৪০০।

**P3-২ — array-র ভিতরে card ক্ষেত্র প্রত্যাখ্যান হয় না:**
`items: [{cardNumber: …}]` দিলে ৪০০-এর বদলে স্বাভাবিক ৫০৩
আসে — `rejectForbiddenFields` array-তে নামে না। Allowlist
ক্ষেত্রটি ফেলে দেয় বলে কার্ড তথ্য provider/attempt-এ যায়
না, সংরক্ষণও হয় না; তবু "কার্ড তথ্য সার্ভারে আসবেই না"
নিয়মের সঙ্গে অসঙ্গত। ঠিক করার দিক: array element-এও recurse।

**P3-৩ — `companyName` ভুলভাবে আটকায়:** checkout-এ
`companyName` দিলে ৪০০ `CARD_DATA_FORBIDDEN` — `CARD_KEY`-র
`/pan/` substring "com**pan**y"-তে মেলে। নিরাপত্তা-ক্ষতি
নেই, প্রাপ্যতার খুঁত; ক্ষেত্র-নামের সীমানা ধরে মেলানো উচিত।

### চালান অঙ্ক/PDF (host-double, সার্ভার মোট ৫৭৫০০) — সব আটকানো

- Owner pay-তে `amountMinor: 1` → ৪০৯ `AMOUNT_MISMATCH`;
  চালান তখনো `issued`, মোট ৫৭৫০০ অপরিবর্তিত।
- Member অন্যের (tenant-এর) চালান pay, role/actor spoofসহ →
  ৪০৩; অন্য tenant-এর owner pay → ৪০৪ `INVOICE_NOT_FOUND`।
- অন্য tenant-এর owner detail → ৪০৪, অনুপস্থিত detail-এর
  সঙ্গে একই code; member detail spoofসহ → একই ৪০৪ — oracle
  নয়।
- PDF: owner ২০০ `application/pdf` (`%PDF` বাইট); অন্য
  tenant-এর owner spoofসহ → ৪০৪, অনুপস্থিত PDF-র সঙ্গে একই
  code, কোনো বাইট নয়; member PDF → ৪০৩, অনুপস্থিত চালানেও
  member-এর উত্তর একই ৪০৩ (অস্তিত্ব ফাঁস নয়); viewer → ৪০৩।
- বৈধ pay checkout খোলে, অবস্থা `issued`-ই থাকে (paid নয়),
  gateway checkout-ref উত্তরে থাকে না।

### পেমেন্ট adapter (provider double, সার্ভার-অঙ্ক ৫০০০০) — সব আটকানো

- Manager (staff) অন্যের চালান checkout, `payerId/actorId`
  spoofসহ → ৪০৪ `INVOICE_NOT_FOUND`; অন্য tenant → ৪০৪;
  viewer checkout → ৪০৩।
- Payer নিজে `amountMinor: 1, currency: USD, payerId/tenantId/
  role` spoof দিলেও provider ও attempt দুটোই সার্ভারের
  ৫০০০০ পায় — client অঙ্ক সত্য হয় না।
- অন্যের attempt পড়া (manager, spoofসহ) ও অন্য tenant থেকে
  পড়া → ৪০৪ `ATTEMPT_NOT_FOUND`, অনুপস্থিতর সঙ্গে একই code।
- অন্যের attempt verify (`status: succeeded`সহ) → ৪০৪।
- Provider `pending` বললে verify-তে `status: succeeded, paid:
  true` দিলেও attempt `awaiting_verification`, চালান
  `issued`, markPaid ডাক ০।
- Provider `succeeded` কিন্তু অঙ্ক ১ বললে attempt
  `quarantined` (mismatch), চালান তখনো `issued`, markPaid ০
  — অঙ্ক-অমিলে ভুয়া paid হয় না।

## সৎ সীমা

সব in-memory; আসল PostgreSQL/RLS, AV scanner, মার্চেন্ট
adapter ও secret-store, object storage, ওয়েবহুক স্বাক্ষর
(ধাপ ১১৬–১২০) এখানে প্রমাণিত নয়। Provider/invoice double
শুধু host-seam-এ ব্যবহৃত; default বিন্যাসে মার্চেন্ট ০,
checkout সৎ ৫০৩। ব্যক্তিগত মোবাইল-ব্যাংকিংকে গেটওয়ে বানানো
হয়নি। Push করা হয়নি। গ্রাহক ০, আয় ০, পাইলট ০।
