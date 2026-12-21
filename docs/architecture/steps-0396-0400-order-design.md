# ধাপ ৩৯৬–৪০০: অর্ডার — Architect নকশা

## উদ্দেশ্য ও সীমানা
কেনার পর অর্ডারের অবস্থা, ডিজিটাল প্রবেশাধিকার (entitlement),
রসিদ ও ফেরতের নিয়ম। অর্ডার কেনাবেচার হিসাবের প্রমাণ: প্রতিটি
অবস্থা-বদল অডিটে লেখা, ইতিহাস বদলানো যায় না, সংশোধন নতুন
নথিতে (ফেরত-নথি, বিতর্ক-নথি) হয়। বিদ্যমান shop core
(checkout/order/escrow) read-only; এই submodule
(`shop/order/`) আলাদা, prefixed টেবিলে। এক অর্ডারে এক বিক্রেতা
(checkout বিক্রেতা অনুযায়ী ভাগ করে পাঠায়) — বিক্রেতা-পরিধি
তাতে পরিষ্কার থাকে। শারীরিক সরবরাহ নেই: shipping/ঠিকানা/
tracking ক্ষেত্র পাঠালে বাতিল, "delivered" অবস্থাই নেই।

## অবস্থা-যন্ত্র (সৎ)
`pending_payment → paid_pending_fulfilment → fulfilled`
- `pending_payment`: পরিশোধ যাচাই হয়নি — যাচাই-পোর্ট যুক্ত না
  থাকলে, বা পোর্ট ব্যর্থ/অনির্দিষ্ট হলে এখানেই থাকে। কোনো
  প্রবেশাধিকার নেই, রসিদ নেই।
- `payment_failed`: পোর্ট স্পষ্টভাবে অযাচাই বলেছে, অথবা যাচাই
  করা পরিমাণ/মুদ্রা অর্ডারের সঙ্গে মেলেনি। প্রবেশাধিকার নেই।
- `paid_pending_fulfilment`: পরিশোধ যাচাই হয়েছে (বা ঘোষিত
  বিনামূল্যের অর্ডার), entitlement পোর্ট যুক্ত নয় বা দেওয়া
  বাকি। রসিদ আছে, প্রবেশাধিকার এখনো নেই — "হয়ে গেছে" নয়।
- `fulfilment_failed`: entitlement পোর্ট চেষ্টা করে ব্যর্থ
  (আংশিক সফল হতে পারে; সফল item-এর প্রবেশ সত্য, বাকিটা নয়)।
  আবার চেষ্টা করা যায়, সফল item দ্বিতীয়বার দেওয়া হয় না।
- `fulfilled`: সব (ফেরত-না-হওয়া) item-এর entitlement পোর্ট
  সফলভাবে দিয়েছে। এটাই একমাত্র পূর্ণ সফল অবস্থা।
- `refund_requested → refund_pending → refunded /
  partially_refunded`: ফেরতের আবেদন ক্রেতার; সিদ্ধান্ত
  ক্রেতা/বিক্রেতা-নয় প্রশাসক/ops-এর; অনুমোদন মানেই টাকা
  ফেরত নয় — refund পোর্ট যাচাই করা ফেরত না দিলে
  `refund_pending`-এ থাকে। অনুমোদনের সঙ্গে সংশ্লিষ্ট item-এর
  প্রবেশ স্থগিত (suspended), যাচাই করা ফেরতের পর বাতিল
  (revoked)। শুধু আবেদনে প্রবেশ স্থগিত হয় না — সিদ্ধান্ত
  বাকি থাকতে ক্রেতা শাস্তি পান না। প্রত্যাখ্যানে অর্ডার
  আগের অবস্থায় ফেরে। আংশিক entitlement-এ দেওয়া item-এর
  প্রবেশ সত্য, বাকি item-এর নয়।
- `cancelled`: শুধু `pending_payment`/`payment_failed` থেকে।
  পরিশোধ যাচাই হওয়ার পর বাতিল নয়, ফেরতের পথ।
- বিতর্ক (dispute) আলাদা পতাকা (`none/open/resolved`), মূল
  অবস্থা ঢাকে না; প্রশাসক মীমাংসা করেন — ফিরিয়ে দেওয়া অথবা
  অনুমোদিত ফেরতের পথে পাঠানো।

অবস্থা-বদলের তালিকা কোডে `ORDER_TRANSITIONS` হিসেবে বাঁধা;
তালিকার বাইরের বদল `INVALID_TRANSITION`।

## সততার দরজা (পোর্ট)
- অর্ডার তৈরি শুধু host checkout-এর ডাকে (ভূমিকা
  `checkout`/`system`/ops); ক্রেতা নিজে "পরিশোধ হয়েছে" বলে
  অর্ডার বানাতে পারেন না। `status`/`paymentVerified`/
  `delivered`/`entitlementRef` জাতীয় ক্ষেত্র পাঠালে বাতিল।
- পরিশোধ: host-এর payment-verifier পোর্ট
  `verify({tenantId, buyerId, sellerId, paymentRef, amountMinor,
  currency, checkoutRef})` → `{verified:true, amountMinor,
  currency}`। পরিমাণ/মুদ্রা অর্ডারের সঙ্গে মিলতেই হবে।
  পোর্ট যুক্ত না থাকলে অর্ডার `pending_payment` — ভুয়া
  সফল নয়। বিনামূল্য শুধু স্পষ্ট `isFree:true` ও মোট ০ হলে;
  তখন paymentRef থাকা চলবে না।
- প্রবেশাধিকার: `EntitlementGranter` host পোর্টে
  `grant({…, idempotencyKey})` → `{granted:true,
  entitlementRef}`। পোর্ট যুক্ত না থাকলে
  `paid_pending_fulfilment`। entitlementRef কখনো উত্তরে যায়
  না; উত্তরে শুধু অবস্থা (active/suspended/revoked/pending)।
- ফেরতের টাকা: refund-processor পোর্ট
  `process({…, amountMinor, currency})` →
  `{refunded:true, refundRef, amountMinor, currency}` মিললে
  তবেই `refunded`। পোর্ট যুক্ত না থাকলে `refund_pending`।
  প্রবেশ বাতিল স্থানীয়ভাবে সঙ্গে সঙ্গে কার্যকর (access যাচাই
  এখানেই আটকায়); পোর্টে revoke ব্যর্থ/যুক্ত না থাকলে
  `revocationPending:true` সৎভাবে থাকে।
- রসিদ রপ্তানি: exporter পোর্ট যুক্ত না থাকলে সৎ 503;
  বানানো লিংক/PDF নয়।
- মোট হিসাব সার্ভারে: item-এর `quantity × unitPriceMinor`
  যোগফলই মোট; পাঠানো `totalMinor` মিললে তবেই গ্রহণ।
  ফেরতের পরিমাণ সার্ভার item থেকে হিসাব করে, ক্রেতার পাঠানো
  পরিমাণ নেওয়া হয় না। ভুয়া ছাড়ের ক্ষেত্র বাতিল।
- একই checkout দুবার: idempotency চাবি (tenant+ক্রেতা) একই
  তথ্যে একই অর্ডার ফেরত দেয়, ভিন্ন তথ্যে সংঘর্ষ। একই
  `paymentRef` দ্বিতীয় অর্ডারে বাতিল।

## অনুমতি ও বিচ্ছিন্নতা
- ক্রেতা: শুধু নিজের অর্ডার (`GET /api/orders/me`), নিজের
  অর্ডারে ফেরতের আবেদন/বিতর্ক, নিজের প্রবেশ যাচাই।
- বিক্রেতা: শুধু নিজের পণ্যের অর্ডার (sold তালিকা ও বিবরণ);
  ক্রেতার ইমেইল/নাম সংরক্ষণই হয় না, শুধু পরিচয়সূত্র।
- প্রশাসক (`institution_admin`/`owner`)/ops: একই tenant-এর
  মধ্যে ফেরতের সিদ্ধান্ত ও বিতর্ক মীমাংসা; নিজে ক্রেতা বা
  বিক্রেতা হলে সেই অর্ডারের সিদ্ধান্ত নয়।
- অন্যের/অন্য tenant-এর অর্ডার সব ভূমিকায় `NOT_FOUND`
  (অস্তিত্ব ফাঁস নয়)। Actor/tenant/ভূমিকা host session থেকে;
  payload-এর role/tenantId/buyerId-spoof whitelist-এ বাদ।
- শিশু-সুরক্ষা: item-এর audience/minAge checkout-এর দেওয়া
  ক্রেতা-দাবি (host session থেকে) দিয়ে সার্ভারে যাচাই;
  adults-only/guardian-consent ছাড়া অর্ডার তৈরি বাতিল।
- গোপন ক্ষেত্র উত্তরে নয়: `paymentRef`, `entitlementRef`,
  `checkoutRef`, idempotency চাবি, asset/download ঠিকানা।
  রসিদে paymentRef-এর মুখোশ-রূপ (শেষাংশ) শুধু।

## রসিদ
পরিশোধ যাচাইয়ের পর একবার জারি, অপরিবর্তনীয় স্ন্যাপশট:
রসিদ-নম্বর, item তালিকা, মোট, মুদ্রা, integrity hash
(SHA-256)। পড়ার সময় hash আবার হিসাব করে মেলানো হয়;
না মিললে `RECEIPT_INTEGRITY_FAILED`। ফেরত হলে মূল রসিদ
বদলায় না — ফেরতের পরিমাণ ও নিট হিসাব আলাদা adjustment
হিসেবে দেখায়, সংখ্যা অর্ডারের সঙ্গে মেলে। ক্রেতা রসিদ
বানাতে পারেন না (POST পথই নেই); অন্যের রসিদ `NOT_FOUND`।

## তথ্য মডেল
`shop_order_orders`, `_items`, `_entitlements`, `_receipts`,
`_refund_requests`, `_audit`, `_idempotency` — spec-এর
orders/order_items/entitlements/receipts/refund_requests-এর
prefixed রূপ। প্রতিটি সারিতে `tenant_id`, composite
`(tenant_id, id)` FK, FORCE RLS; অবস্থা/পরিমাণের CHECK;
tenant-এ অনন্য paymentRef, অর্ডারে অনন্য রসিদ ও item-প্রতি
entitlement। Audit append-only।

## API চুক্তি (factory, এখনো wired নয়)
Spec পথ: `GET /api/orders/me`, `GET /api/orders/{id}`,
`POST /api/orders/{id}/refund-request`,
`GET /api/orders/{id}/receipt`।
Architect-অনুমোদিত সম্প্রসারণ একই prefix-এ: `POST /api/orders`
(checkout), `GET /api/orders/sold`, `GET /api/orders` (প্রশাসক),
`POST …/verify-payment`, `POST …/fulfil`, `POST …/cancel`,
`POST …/refund-decision`, `POST …/refund-process`,
`POST …/dispute`, `POST …/dispute-resolve`,
`GET …/access`, `GET …/audit`, `POST …/receipt/export`,
`GET …/screen`, `GET …/refund-screen`,
`GET /api/orders/me/screen`।
ত্রুটি bn+en বার্তাসহ স্থিতিশীল কোডে; বার্তায় সারির তথ্য নয়।

## পর্দা
আমার অর্ডারের তালিকা, অর্ডারের বিবরণ, রসিদ, ফেরত চাওয়ার
পর্দা — একই renderer-এ সার্ভারের view থেকে; bn/en, অবস্থা
পাঠ্যে (রঙ-নির্ভর নয়), সৎ খালি/pending/ব্যর্থ অবস্থা,
স্পর্শ-লক্ষ্য ≥৪৪px, সব মান HTML-escaped। Pending অর্ডার
পর্দায় pending-ই দেখায়, সফল সাজানো হয় না।

## প্রান্তিক অবস্থা
পরিশোধ যাচাই কিন্তু entitlement ব্যর্থ/যুক্ত নয়; আংশিক
entitlement; ফেরতের পর প্রবেশের চেষ্টা; একই অর্ডার দুবার;
একই paymentRef দুই অর্ডারে; রসিদ রপ্তানি ব্যর্থ/যুক্ত নয়;
রসিদ না-থাকা অবস্থায় চাওয়া; পরিমাণ মেলেনি এমন যাচাই;
ফেরতের পোর্ট পরিমাণ মেলায়নি; দ্বৈত ফেরত-আবেদন; নিজের
অর্ডারে নিজে সিদ্ধান্ত; অন্যের অর্ডার/রসিদ; অন্য tenant;
ভুয়া অবস্থা/ছাড়/shipping ক্ষেত্র; শিশুর adults-only কেনা;
audit sink ব্যর্থতায় আংশিক লেখা নয় (sync বদলে snapshot
rollback; পোর্ট-সফলতার পর পুনঃচেষ্টা idempotent)।

## সৎ সীমা
গ্রাহক ০, আয় ০, pilot ০। In-memory reference store;
migration live PostgreSQL-এ চলেনি। Route factory shared
wiring-এ যুক্ত নয় — Coordinator-এর কাজ। Payment/entitlement/
refund/export পোর্ট host যুক্ত না করলে সংশ্লিষ্ট ধাপ pending
বা 503 — আসল টাকা/প্রবেশের প্রমাণ এখানে নেই, কোড-স্তরে
প্রমাণিত।
