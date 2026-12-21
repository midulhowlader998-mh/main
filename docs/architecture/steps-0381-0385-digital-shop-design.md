# ধাপ ৩৮১–৩৮৫: ডিজিটাল দোকান — Architect নকশা

## পরিধি ও সীমা
কেবল ডিজিটাল পণ্যের দোকান-কাঠামো: কোর্স, বই, টেমপ্লেট, প্লাগইন, সেবা
(`course|book|template|plugin|service`)। শারীরিক পণ্য, পৌঁছে দেওয়া, মজুদের
কোনো ক্ষেত্র (ওজন, ঠিকানা, মজুদ, কুরিয়ার, ট্র্যাকিং) মডেল/API/টেবিলে নেই;
এমন ক্ষেত্র পাঠালে সার্ভার `PHYSICAL_GOODS_FORBIDDEN` দিয়ে বাতিল করে, নীরবে
ফেলে দেয় না। পরে শারীরিক পণ্য যোগের পথ রাখা হয়নি। সামাজিক ফিড নেই;
আছে শ্রেণি (category) ও খোঁজ (search), সাজানো কেবল নাম/দামে — জনপ্রিয়তা বা
বিক্রির ভুয়া ক্রম নেই।

বিদ্যমান `apps/api/src/modules/shop/` (অর্ডার/এসক্রো/রিফান্ড) শুধু পড়া হয়েছে,
ছোঁয়া হয়নি। নতুন কাজ বিচ্ছিন্ন `shop/digital-shop/`-এ: দোকান-মুখ
(storefront), সেটিংস, শ্রেণি, তালিকা (listing), পর্যালোচনা-দরজা, কেনার
অভিপ্রায় (purchase intent)। কোনো shared ফাইল বদলানো হয়নি; routes factory
তৈরি কিন্তু **wired নয়** — Coordinator wiring করবেন।

## সততার নিয়ম
- গ্রাহক ০, আয় ০, পাইলট ০। বিক্রি/আয়/রেটিং/ক্রেতা-সংখ্যার কোনো ক্ষেত্রই
  মডেলে নেই, তাই ভুয়া দাবি দেখানো অসম্ভব। তালিকার সংখ্যা আসল গণনা থেকে।
- টাকা এই মডিউল নেয় না। `paymentPort` ও `entitlementPort` host বাঁধবেন;
  কোনো একটি অবাঁধা থাকলে কেনার অভিপ্রায় `pending_payment`-এই থাকে এবং
  confirm `503 PAYMENT_PORT_UNBOUND` / `ENTITLEMENT_PORT_UNBOUND` দেয় —
  অধিকার (entitlement) দেওয়া হয় না, "কেনা হয়েছে" বলা হয় না।
- Port বাঁধা থাকলে confirm-এ port-এর যাচাইয়ে পরিমাণ ও মুদ্রা হুবহু মিলতে
  হবে; না মিললে `AMOUNT_MISMATCH`, অবস্থা বদলায় না। বিনামূল্যের (০) তালিকাতেও
  entitlement port লাগে।

## তথ্য মডেল (সব টেবিলে tenant_id, RLS enable+force)
- `digital_shop_stores`: tenant, owner, slug (tenant-এ অনন্য, বন্ধ ছাড়া),
  নাম bn/en, বিবরণ bn/en, মুদ্রা, status `draft|open|closed|suspended`,
  seller_verification `unverified|pending|verified|rejected`।
- `digital_shop_store_settings`: default locale, সহায়তা-ইমেইল, ফেরত-নীতি
  bn/en। পর্যালোচনা-দরজা এড়ানোর কোনো সেটিং নেই।
- `digital_shop_categories`: দোকানের নিজের শ্রেণি, নাম bn/en, ক্রম, সক্রিয়।
- `digital_shop_listings`: kind, শিরোনাম/বিবরণ bn/en, দাম (পূর্ণসংখ্যা minor,
  ভগ্নাংশ বাতিল), মুদ্রা = দোকানের মুদ্রা, delivery
  `download|access_grant|license_key`, asset_ref (ব্যক্তিগত, প্রকাশ্য উত্তরে
  কখনো নয়), status
  `draft|pending_review|approved|published|rejected|paused|archived`,
  পর্যালোচক ও বাতিলের কারণ।
- `digital_shop_purchase_intents`: ক্রেতা, তালিকা, পরিমাণ/মুদ্রার snapshot,
  status `pending_payment|completed|cancelled`, idempotency key (ক্রেতা-প্রতি
  অনন্য), payment_ref (confirm-এর পরেই)।
- `digital_shop_audit`: append-only ঘটনা-খাতা।

## নিয়ম ও অনুমতির ছক
| কাজ | কে | শর্ত |
|---|---|---|
| দোকান তৈরি | লগইন করা বিক্রেতা | slug অনন্য; শুরুতে draft + unverified |
| বিক্রেতা যাচাই সিদ্ধান্ত | পর্যালোচক (`shop.seller.verify`) | নিজের দোকানে নয় |
| দোকান খোলা | মালিক | seller verified না হলে `SELLER_NOT_VERIFIED` |
| সেটিংস/শ্রেণি/তালিকা বদল | কেবল মালিক | অন্যের হলে `NOT_FOUND` (অস্তিত্ব ফাঁস নয়) |
| তালিকা পর্যালোচনায় পাঠানো | মালিক | draft/rejected থেকে |
| পর্যালোচনা (অনুমোদন/বাতিল) | পর্যালোচক (`shop.listing.review`) | বিক্রেতা নিজে নয়; বাতিলে কারণ বাধ্যতামূলক |
| প্রকাশ | মালিক | approved + verified + দোকান open, তিনটিই |
| প্রকাশ্য পড়া | সবাই (tenant-এর ভেতরে) | কেবল open দোকানের published তালিকা; asset_ref/owner/যাচাই-তথ্য বাদ |
| কেনার অভিপ্রায় | ক্রেতা | নিজের তালিকা নয়; published + open; idempotent |
| দোকান বন্ধ/স্থগিত | মালিক বন্ধ; পর্যালোচক স্থগিত | বন্ধ/স্থগিত দোকানের তালিকা প্রকাশ্যে অদৃশ্য, কেনা যায় না |

Tenant বিচ্ছিন্নতা: প্রতিটি খোঁজ tenant-সীমায়; অন্য tenant-এর id দিলে
`NOT_FOUND`। Actor কেবল host session থেকে; body-র ownerId/tenantId/role/
isReviewer কখনো পড়া হয় না। `can(accountId, code)` host দেবেন, default deny।

## API চুক্তি (routes factory, wired নয়)
ধাপের চারটি: `GET /api/store`, `GET /api/store/categories`,
`GET /api/store/listings`, `PUT /api/store/settings`। Architect-অনুমোদিত
সম্প্রসারণ (মূল প্রবাহের জন্য অপরিহার্য, এখানেই লিপিবদ্ধ):
`POST /api/store`, `POST /api/store/open|close`,
`POST /api/store/seller-verification`, `POST /api/store/categories`,
`POST /api/store/listings`, `POST /api/store/listings/{id}/submit-review|review|publish|pause`,
`POST /api/store/purchase-intents`,
`POST /api/store/purchase-intents/{id}/confirm|cancel`,
`GET /api/store/screen` (bn/en পর্দা)।

## প্রান্তিক অবস্থা (আগে থেকে বাঁধা)
পণ্যহীন নতুন দোকান → সৎ খালি অবস্থা, সংখ্যা ০; যাচাই বাকি বিক্রেতা → খোলা/
প্রকাশ ব্যর্থ, কারণ দেখানো হয়; শ্রেণিতে পণ্য নেই → খালি তালিকা, ভুয়া পণ্য
নয়; দোকান বন্ধ → প্রকাশ্যে "বন্ধ" অবস্থা, তালিকা/কেনা বন্ধ; দ্বৈত জমা →
idempotency key-তে একই অভিপ্রায় ফেরত, ভিন্ন তথ্যে `IDEMPOTENCY_CONFLICT`;
ভুল ইনপুট → ক্ষেত্র ধরে bn/en বার্তা; port অবাঁধা → `pending_payment` সৎভাবে।

## পর্দা
দোকানের মূল পর্দা, শ্রেণি-তালিকা, বিক্রেতার সেটিংস-অবস্থা একই renderer-এ;
API-র আসল সংখ্যাই দেখায়। bn/en, মোবাইলে এক কলাম, ≥44px স্পর্শ-লক্ষ্য,
অবস্থা লেখায় (রঙে নয়), সব মান escape করা। বিক্রি/আয়ের দাবি পর্দায় নেই।

## আটকানো (সৎভাবে)
আসল PostgreSQL-এ migration/RLS প্রমাণ, payment/entitlement port বাঁধা,
routes wiring, আসল বিক্রেতা-যাচাই সরবরাহকারী — এগুলো এই ধাপে হয়নি;
Coordinator/host-এর কাজ। কোড-স্তরের পরীক্ষা পাস মানেই পণ্য শেষ নয়।
