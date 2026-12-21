# ধাপ ৩৯১–৩৯৫: চেকআউট — Architect নকশা

## উদ্দেশ্য ও সীমানা
ডিজিটাল পণ্য কেনার শেষ ধাপ: ঝুড়ি, সার্ভারের মূল্য, ছাড়ের সংকেত ও
পরিশোধের সৎ হিসাব। পরিশোধ যাচাই না হলে প্রবেশাধিকার নয়; টাকা কাটা
আর প্রবেশাধিকার — দুটোই প্রমাণসহ, অনুমানে নয়। বিদ্যমান shop core,
digital-shop ও product-catalog read-only; এই submodule
(`shop/checkout/`) তাদের ঘাটতি পূরণ করে: ক্রেতার ঝুড়ি, ছাড়ের
সংকেত, checkout session, payment attempt ও সার্ভার-হিসাব। পণ্যের
মূল্য এখানে সংরক্ষিত নয় — host-এর catalog পোর্ট থেকে প্রতিবার
পড়া হয়, তাই পর্দার সংখ্যা কখনো হিসাবের ভিত্তি নয়। অর্ডার/escrow/
ফেরত এই ধাপে নয় (পরের ধাপের বিষয়)।

## অবস্থা-যন্ত্র
Checkout session: `pending_payment → payment_verified → paid`;
`pending_payment → cancelled`; `pending_payment → expired`
(মেয়াদ শেষে, পরের পড়া/পরিশোধের চেষ্টায় সৎভাবে চিহ্নিত)।
`paid` কেবল তখনই, যখন পরিশোধ সরবরাহকারীর যাচাইয়ে পরিমাণ ও মুদ্রা
সার্ভারের মোটের সঙ্গে হুবহু মিলেছে **এবং** entitlement পোর্টে
প্রতিটি পণ্যের প্রবেশাধিকার দেওয়া হয়েছে। মোট ০ হলে পরিশোধ লাগে
না, কিন্তু entitlement পোর্ট ছাড়া তবু `pending_payment` — ভুয়া
প্রবেশাধিকার নয়। Payment attempt প্রতিটি চেষ্টায় append-only:
`port_unbound` / `verified` / `amount_mismatch` / `not_verified` /
`grant_failed` / `price_changed` / `coupon_invalid`।

## সার্ভার-হিসাবের নিয়ম
- মূল্য শুধু catalog পোর্ট থেকে: `getProduct({tenantId, productId})`
  ফেরত দেয় প্রকাশিত পণ্যের `priceMinor`, `currency`, `sellerId`,
  শিরোনাম bn/en, `audience`, `minAge`, `status`। পোর্ট যুক্ত না
  থাকলে বা পণ্য না মিললে সৎ 503/404 — বানানো মূল্য নয়।
- ক্রেতার পাঠানো মূল্য/মোট/ছাড়ের ক্ষেত্র (`priceMinor`, `totalMinor`,
  `amountMinor`, `discountMinor`, `discountPercent` ইত্যাদি) নীরবে
  ফেলা নয়, জোরে বাতিল (`CLIENT_AMOUNT_FORBIDDEN`)। শারীরিক পণ্যের
  ক্ষেত্রও বাতিল (`PHYSICAL_GOODS_FORBIDDEN`) — ডিজিটালই কেবল।
- ঝুড়িতে যোগের সময়ের মূল্য শুধু তুলনার জন্য থাকে; ঝুড়ির view
  প্রতিবার catalog-এর বর্তমান মূল্য দেখায় এবং বদলে গেলে
  `priceChanged: true` চিহ্ন দেয়। Session তৈরিতে লাইন-মূল্য
  snapshot হয়; পরিশোধের আগে catalog মূল্য বদলে গেলে
  `PRICE_CHANGED` (409), session `pending_payment`-ই থাকে, ক্রেতা
  নতুন session বানাবেন — পুরোনো মূল্যে চুপচাপ টাকা কাটা নয়,
  নতুন মূল্যেও নয়।
- এক session-এ এক মুদ্রা; মিশ্র মুদ্রার ঝুড়ি session-এ বাতিল।
  পরিমাণ (quantity) পূর্ণসংখ্যা, সীমার মধ্যে; মোট হিসাব পূর্ণসংখ্যা
  minor unit-এ, ভগ্নাংশ নয়, safe-integer সীমা ছাড়ালে বাতিল।
- নিজের পণ্য নিজে কেনা বাতিল (`SELF_PURCHASE_FORBIDDEN`)। অপ্রকাশিত
  বা অন্য tenant-এর পণ্য ঝুড়িতে ঢোকে না (`NOT_FOUND`)। দর্শক-
  উপযোগিতা (audience/minAge) host session-এর দাবি থেকে যাচাই হয়
  ঝুড়ি, session ও পরিশোধ — তিন জায়গাতেই।

## ছাড়ের সংকেত (coupon)
বিক্রেতা/admin নিজের tenant-এ coupon বানান: শতকরা (১–১০০) অথবা
নির্দিষ্ট minor পরিমাণ, মুদ্রা, সর্বোচ্চ মুক্তির সংখ্যা, ক্রেতাপ্রতি
একবার, ঐচ্ছিক মেয়াদ-শেষের মুহূর্ত, ঐচ্ছিক সর্বনিম্ন subtotal।
ছাড় সার্ভারে হিসাব হয় (শতকরায় floor, subtotal-এর বেশি নয়)।
মুক্তি গণনা হয় কেবল `paid` হলে — পরিত্যক্ত session coupon পোড়ায়
না; কিন্তু session তৈরিতে ও পরিশোধে দুইবারই বৈধতা যাচাই হয়, তাই
মাঝপথে মেয়াদ শেষ/সীমা পূর্ণ/অকার্যকর হলে পরিশোধে
`COUPON_INVALID`, টাকা কাটা নয়। একই ক্রেতার দ্বিতীয় মুক্তি বাতিল।
Coupon-এর অভ্যন্তরীণ সীমা/গণনা ক্রেতার view-তে যায় না।

## পরিশোধ (payment port)
- `payment.verify({tenantId, sessionId, paymentRef, amountMinor,
  currency})` → `{verified, amountMinor, currency}`। পোর্ট যুক্ত না
  থাকলে session `pending_payment` থাকে, attempt লেখা হয়, উত্তর
  সৎ 503 (`PAYMENT_PORT_UNBOUND`) — কখনো `paid` নয়, প্রবেশাধিকারও
  নয়। Entitlement পোর্ট যুক্ত না থাকলেও পরিশোধ যাচাই শুরু হয় না
  (টাকা কেটে সরবরাহ আটকে যাওয়ার পথ বন্ধ)।
- যাচাইয়ে পরিমাণ/মুদ্রা না মিললে `AMOUNT_MISMATCH`, attempt ব্যর্থ,
  session `pending_payment`, আবার চেষ্টার পথ খোলা। সরবরাহকারী
  `verified: true` না বললে `PAYMENT_NOT_VERIFIED`। মাঝপথে ছিন্ন
  (পোর্ট throw) হলেও একই সৎ ব্যর্থতা, অর্ধেক সাফল্য নয়।
- যাচাই সফল কিন্তু entitlement দেওয়া ব্যর্থ হলে session
  `payment_verified` থাকে; আবার `pay` ডাকলে পরিশোধ দ্বিতীয়বার
  যাচাই না করে শুধু entitlement চেষ্টা হয় — দ্বৈত টাকা কাটার পথ
  নেই। সব entitlement মিললেই `paid` ও coupon মুক্তি গণনা।
- Idempotency: session তৈরি ও পরিশোধে `idempotencyKey` বাধ্যতামূলক;
  একই চাবি+একই তথ্য = আগের ফল (`duplicate: true`), একই চাবি+ভিন্ন
  তথ্য = `IDEMPOTENCY_CONFLICT`। `paid` session-এ আবার পরিশোধ
  ডাকলে আগের ফলই ফেরত, নতুন attempt নয়।

## অনুমতি ও বিচ্ছিন্নতা
Actor/tenant/ভূমিকা/শিশু-দাবি host session থেকে; payload-এর
tenant/role/status/owner ক্ষেত্র whitelist-এ বাদ। ঝুড়ি ও session
কেবল মালিক ক্রেতার; অন্য ক্রেতা/অন্য tenant-এর কাছে `NOT_FOUND`
(অস্তিত্ব ফাঁস নয়)। বিক্রেতা নিজের পণ্যের বিক্রি-সারাংশ দেখেন
(কেবল `paid` session-এর snapshot থেকে গণনা, অন্যের পণ্য নয়)।
Ops বিতর্কের নথি (session + attempt + audit) দেখতে পারেন, বদলাতে
পারেন না। প্রতিটি বদলে audit; audit sink ব্যর্থ হলে পুরো বদল
rollback (`AUDIT_UNAVAILABLE`)। হার-সীমা প্রতি actor-এ।

## তথ্য মডেল
Spec-এর carts/cart_items/checkout_sessions/payment_attempts/coupons
এখানে `checkout_` prefix-এ (shop core ইতিমধ্যে নিজের টেবিলের মালিক):
`checkout_carts`, `checkout_cart_items`, `checkout_sessions`,
`checkout_session_items`, `checkout_payment_attempts`,
`checkout_coupons`, `checkout_coupon_redemptions`, `checkout_audit`,
`checkout_idempotency`। প্রতিটি সারিতে `tenant_id`, composite
`(tenant_id, id)` FK, FORCE RLS। DB CHECK-এ বাঁধা: মোটের হিসাব
(`subtotal - discount = total`), `paid` হলে যাচাইয়ের প্রমাণ অথবা
মোট ০, coupon-এর আকার। Attempt/audit/redemption append-only।

## API চুক্তি (factory, এখনো wired নয়)
Spec পথ: `POST /api/checkout/sessions`,
`POST /api/checkout/sessions/{id}/pay`,
`GET /api/checkout/sessions/{id}`। Architect-অনুমোদিত সম্প্রসারণ
একই prefix-এ: `GET /api/checkout/cart`,
`POST /api/checkout/cart/items`,
`DELETE /api/checkout/cart/items/{productId}`,
`POST /api/checkout/cart/clear`, `POST /api/checkout/coupons`,
`POST /api/checkout/sessions/{id}/cancel`,
`GET /api/checkout/sessions/{id}/audit`,
`GET /api/checkout/seller/summary`, পর্দার জন্য
`GET /api/checkout/cart/screen`,
`GET /api/checkout/sessions/{id}/screen`। ত্রুটি bn+en বার্তাসহ
স্থিতিশীল কোডে; বার্তায় সারির তথ্য, অন্যের পরিচয় বা সরবরাহকারীর
চাবি নয়। Payment reference ক্রেতার view-তে ফেরত যায় না।

## পর্দা
ঝুড়ি, চেকআউট, পরিশোধ ও ব্যর্থ-পরিশোধের বার্তা একই renderer-এ
সার্ভারের view থেকে; bn/en, অবস্থা পাঠ্যে (রঙ-নির্ভর নয়), সৎ খালি
অবস্থা, স্পর্শ-লক্ষ্য ≥৪৪px, সব মান HTML-escaped। `pending_payment`
পর্দা স্পষ্ট বলে পরিশোধ বাকি; ব্যর্থতায় আবার চেষ্টার পথ; সাফল্যের
লেখা কেবল `paid` অবস্থায়। মূল্য বদলের চিহ্ন পর্দায় দেখা যায়।

## প্রান্তিক অবস্থা
খালি ঝুড়িতে session (`EMPTY_CART`), মূল্য বদল (ঝুড়িতে চিহ্ন,
পরিশোধে 409), coupon অকার্যকর/মেয়াদ শেষ/সীমা পূর্ণ/দ্বিতীয়
মুক্তি, পরিশোধ মাঝপথে ছিন্ন, পোর্ট যুক্ত নয় (503, pending),
পরিমাণ অমিল, দ্বৈত জমা (idempotency), মেয়াদ শেষ session-এ
পরিশোধ, বাতিল session-এ পরিশোধ, মিশ্র মুদ্রা, নিজের পণ্য, শিশু-
উপযোগিতা, অন্যের ঝুড়ি/session দখলের চেষ্টা, মূল্য কমিয়ে পাঠানো।

## সৎ সীমা
গ্রাহক ০, আয় ০, pilot ০। In-memory reference store; migration
live PostgreSQL-এ চলেনি। Route factory shared wiring-এ যুক্ত নয় —
Coordinator-এর কাজ (catalog/payment/entitlement পোর্ট ও audit sink
বাঁধা, gate, OpenAPI)। পোর্ট যুক্ত না হলে কোনো session `paid` হয়
না এবং কোনো আয়ের দাবি এখানে নেই। কোড-স্তরে প্রমাণিত, live দাবি নয়।
