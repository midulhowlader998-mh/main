# ধাপ ৩৮৬–৩৯০: পণ্য — Architect নকশা

## উদ্দেশ্য ও সীমানা
ডিজিটাল পণ্যের (ফাইল, কোর্স/সেবার প্রবেশাধিকার, সফটওয়্যার, টেমপ্লেট,
অডিও, ভিডিও, নথি, ডেটাসেট, লাইসেন্স) বিবরণ, সার্ভার-মূল্য,
অধিকার/লাইসেন্স ঘোষণা ও প্রকাশ-অবস্থা। শারীরিক পণ্য নেই — ধরন
তালিকায় নেই, শিপিং/ওজন/ঠিকানা জাতীয় ক্ষেত্র পাঠালে বাতিল।
বিদ্যমান shop core (checkout/order/escrow) read-only; এই submodule
(`shop/product-catalog/`) তার ঘাটতি পূরণ করে: bn+en বিবরণ,
অধিকার ঘোষণা, মালিক-নয় পর্যালোচক, মূল্য-ইতিহাস, সংস্করণ স্ন্যাপশট,
সম্পদ-মেটাডেটা ও ফাইল-সরবরাহ পোর্ট। Checkout এই ধাপে নয়।

## অবস্থা-যন্ত্র
`draft → in_review → published ⇄ paused`, `in_review → draft`
(প্রত্যাখ্যান, কারণ বাধ্যতামূলক), যেকোনো সক্রিয় অবস্থা থেকে
`archived` (কারণসহ) ও ops-এর `suspended`; suspended থেকে আবার
`in_review` হয়ে পর্যালোচনা ছাড়া প্রকাশ নয়। প্রকাশিত পণ্যের
বিষয়বস্তু হিমায়িত — বদল শুধু মূল্য (ইতিহাসসহ) অথবা নতুন edition,
যা আবার পর্যালোচনায় যায়। প্রতিটি প্রকাশে version স্ন্যাপশট জমে।

## প্রকাশ-দরজা (submit ও approve — দুইবার যাচাই)
- bn+en শিরোনাম ও বিবরণ, ধরন (ডিজিটাল তালিকা), delivery ধরন।
- অন্তত একটি সম্পদ (asset): অস্বচ্ছ `assetRef` (URL নয়),
  download হলে ফাইলের নাম, অনুমোদিত MIME, আকার সীমার মধ্যে,
  SHA-256 checksum। ফাইল ছাড়া প্রকাশ অসম্ভব।
- অধিকার ঘোষণা: `rightsBasis` (`own_work`/`licensed`/
  `public_domain`) + `rightsStatement`; licensed হলে `licenceRef`
  বাধ্যতামূলক। ক্রেতার ব্যবহার-শর্ত bn+en (`licenceTermsBn/En`)।
- মূল্য সার্ভারে: `priceMinor` পূর্ণসংখ্যা ≥ ০; ০ হলে স্পষ্ট
  `isFree: true` ঘোষণা লাগবে; ঋণাত্মক/ভগ্নাংশ বাতিল। মুদ্রা
  তিন-অক্ষরের কোড।
- দর্শক-উপযোগিতা (`all_ages`/`guardian_required`/`adults_only`)
  + `minAge`; যাচাই host session-এর দাবি থেকে, payload থেকে নয়।
- পর্যালোচক মালিক হতে পারবেন না (`SELF_REVIEW_FORBIDDEN`) —
  admin হলেও নয়। ভূমিকা: `product_reviewer`/`institution_admin`/
  `owner`, একই tenant-এর মধ্যে।

## সততার নিয়ম
- ভুয়া ছাড় নেই: `compareAt`/`discountPercent` জাতীয় ক্ষেত্র
  বাতিল; পর্দা/API কখনো ছাড় দেখায় না। মূল্য বদল শুধু
  append-only মূল্য-ইতিহাসে, আগের মূল্য দিয়ে ছাড় সাজানো হয় না।
- ভুয়া বিক্রি/রেটিং নেই: `salesCount`/`buyerCount`/`rating`
  ক্ষেত্র বাতিল, উত্তরে কোনো বিক্রি-সংখ্যা থাকে না (এই মডিউলে
  অর্ডার নেই, তাই সংখ্যা বানানো যাবে না)।
- ক্রেতার পাঠানো মূল্য বিশ্বাস নয়: quote সবসময় সার্ভারের
  সংরক্ষিত মূল্য ফেরত দেয়; payload-এর মূল্য/ভূমিকা/tenant/
  status/owner ক্ষেত্র whitelist-এ বাদ পড়ে।
- ফাইলের আসল ঠিকানা কখনো উত্তরে নয়: `assetRef` মালিক/
  পর্যালোচক/ops কারো view-তেই যায় না। সরবরাহ শুধু host-এর
  file-delivery পোর্টে, entitlement পোর্ট নিশ্চিত করার পর;
  কোনো পোর্ট যুক্ত না থাকলে সৎ 503, বানানো URL নয়।
- অন্যের সম্পদ নকল: একই tenant-এ একই `assetRef` দ্বিতীয়
  পণ্যে বসানো বাতিল (`DUPLICATE_ASSET`)।
- একই নাম: একই মালিকের একই স্বাভাবিকীকৃত শিরোনাম (bn বা en)
  দ্বিতীয়বার বাতিল; slug tenant-জুড়ে অনন্য (archived ছাড়া)।

## তথ্য মডেল
`product_catalog_products`, `_assets`, `_prices` (ইতিহাস),
`_versions`, `_reviews`, `_audit`, `_idempotency` — spec-এর
products/product_versions/product_assets/product_prices/
product_licenses-এর prefixed রূপ (shop core ইতিমধ্যে
`shop_products` ইত্যাদির মালিক)। প্রতিটি সারিতে `tenant_id`,
composite `(tenant_id, id)` FK, FORCE RLS; প্রকাশ-দরজার মূল
ক্ষেত্র DB CHECK-এও বাঁধা। Review/version/price/audit append-only।

## API চুক্তি (factory, এখনো wired নয়)
Spec পথ: `POST /api/store/products`, `PUT /api/store/products/{id}`,
`POST /api/store/products/{id}/publish` (মালিক প্রকাশের জন্য
পাঠান → `in_review`), `GET /api/store/products/{slug}`।
Architect-অনুমোদিত সম্প্রসারণ একই prefix-এ: তালিকা, asset
যোগ/সরানো, `review`, `price`, `pause`/`resume`, `archive`,
`suspend`, `edition`, `quote`, asset `delivery`, `reviews`,
`versions`, `prices`, `audit`, `screen`। Actor/tenant/ভূমিকা/
শিশু-দাবি host session থেকে; অপ্রকাশিত পণ্য ক্রেতা/অন্য
বিক্রেতা/অন্য tenant-এর কাছে `NOT_FOUND` (অস্তিত্ব ফাঁস নয়)।
ত্রুটি bn+en বার্তাসহ স্থিতিশীল কোডে; বার্তায় সারির তথ্য নয়।

## পর্দা
তৈরি/বিবরণ/মূল্য/পর্যালোচনা একই renderer-এ সার্ভারের view থেকে;
bn/en, অবস্থা পাঠ্যে (রঙ-নির্ভর নয়), সৎ খালি অবস্থা, স্পর্শ-লক্ষ্য
≥৪৪px, সব মান HTML-escaped, ছাড়/বিক্রি-সংখ্যা পর্দায় নেই।

## প্রান্তিক অবস্থা
ফাইল ছাড়া প্রকাশ (দরজায় বাতিল), মূল্য ০ ঘোষণা ছাড়া/ঋণাত্মক/
ভগ্নাংশ, একই নাম/slug/assetRef, সীমার বড় ফাইল (413, আংশিক
সংরক্ষণ নয়), URL-আকারের assetRef, দ্বৈত জমা (idempotency),
মাঝপথে ব্যর্থতা (snapshot rollback — অর্ধেক লেখা নয়),
অনুমতিহীন ভূমিকা, অন্য tenant, নিজে পর্যালোচনা, মূল্য বদলে
quote, অপ্রকাশিত টানা, সরাসরি ফাইল-লিংক চাওয়া।

## সৎ সীমা
গ্রাহক ০, আয় ০, pilot ০। In-memory reference store; migration
live PostgreSQL-এ চলেনি। Route factory shared wiring-এ যুক্ত
নয় — Coordinator-এর কাজ। Entitlement/file-delivery পোর্ট host
যুক্ত না করলে সরবরাহ 503। কোড-স্তরে প্রমাণিত, live দাবি নয়।
