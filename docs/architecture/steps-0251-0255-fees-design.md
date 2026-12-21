# ধাপ ২৫১–২৫৫ — ফি: Architect নকশা

## পরিধি ও সীমানা
প্রতিষ্ঠানের ফি-খাত নির্ধারণ, শিক্ষার্থীর ওপর ফি ধার্য, ছাড়ের নিয়ম,
পরিশোধের অবস্থা ও রসিদের ভিত্তি — স্কুল, কলেজ, মাদ্রাসা,
বিশ্ববিদ্যালয়, পলিটেকনিক ও কোচিং সবার জন্য, ডিজিটাল সেবার সীমায়।
বাদ: নগদ টাকা নিজে ধারণ, ঋণ, পরিশোধ না হলেও পরিশোধিত দেখানো,
আয়/গ্রাহকের দাবি। কাজ শুধু `apps/api/src/modules/fees/` ও এই
বিষয়ের তিনটি ডকে (নকশা/QA/Security)। Shared wiring, OpenAPI,
PROGRESS-এ হাত নয় — মিলন Coordinator-এর কাজ। গ্রাহক ০, আয় ০, পাইলট ০।

## প্রমাণিত অবস্থা (কোড বদলের আগে probe, ২০২৬-১২-২১)
আগের wave-এ ফি মডিউল ইতিমধ্যে শক্তিশালী ছিল (২১/২১ পরীক্ষা পাস):
খাতসহ plan, ধার্য (invoice) snapshot, চার-চোখে যাচাই ছাড়া নগদ
পরিশোধিত নয়, gateway শুধু host verifier-এর প্রমাণে, মওকুফ আলাদা,
রসিদ শুধু settled-এ, দ্বৈত-রোধ SEC-17, PostgreSQL migration ০০০১–০০০৪
ও write-through। Spec-এর `billing` মডিউলের `fee_heads/fee_charges/
fee_payments/fee_discounts` নামের বদলে বিদ্যমান `fees_plans`
(items JSONB-তে খাত), `fees_invoices`, `fees_collections` এবং নতুন
`fees_discounts` — live টেবিলের নাম বদলালে সব writer ভাঙবে, লাভ নেই।
প্রমাণিত ফাঁক ছিল: (১) খাত কোন ক্লাসে প্রযোজ্য তা ছিল না, বাংলা-ইংরেজি
খাত-নাম ছিল না; (২) ছাড় (discount) ছিল না — শুধু সরাসরি মওকুফ,
ছাড় নিজে অনুমোদনের পথ বন্ধ করার ব্যবস্থা ছিল না; (৩) অভিভাবক
নিজের সন্তানের বকেয়া দেখতে পারত না (শুধু payer নিজে); (৪) ফি-বোর্ড/
বকেয়া/রসিদের পর্দা ছিল না; (৫) রসিদ জাল যাচাইয়ের পথ ছিল না।

## অপরিবর্তনীয় নিয়ম (spec ২৫১–২৫৫)
1. **ভুয়া পরিশোধিত নয়:** pending/quarantined টাকা বকেয়া কমায় না,
   আয়ে গণনা হয় না; ছাড়/মওকুফ টাকা নয় — আলাদা লাইনে প্রকাশিত;
   পুরো ছাড়ে `waived`, কখনো `paid` নয়; `settlementBasis`-এ
   payment/discount/waiver-এর মিশ্রণ স্পষ্ট।
2. **খাত-প্রযোজ্যতা:** খাতের `classIds` খালি = সব ক্লাস; ক্লাস ধরে
   ধার্য করলে শুধু প্রযোজ্য খাত snapshot হয়। ধার্যের পর খাতের
   পরিমাণ বদল/plan বন্ধ হলেও পুরোনো ধার্য বদলায় না।
3. **ছাড় চার-চোখে:** staff অনুরোধ (fixed/percent, সার্ভারে গণনা,
   percent মোটের ওপর floor — কখনো round-up নয়), অন্য admin অনুমোদন;
   নিজের ছাড় নিজে অনুমোদন/প্রত্যাখ্যান অসম্ভব (`FOUR_EYES_REQUIRED`)।
   Pending ছাড় কিছুই কমায় না; অনুমোদনের মুহূর্তে বকেয়া-সীমা আবার
   যাচাই হয়। অনুমোদিত ছাড় বাতিল (reverse) অন্য admin, কারণসহ —
   বকেয়া সৎভাবে আবার খোলে। ছাড় বকেয়া−pending-এর বেশি হতে পারে না।
4. **শিশুর ফি-তথ্য:** শিক্ষার্থী শুধু নিজের; অভিভাবক শুধু host
   session-এর `childAccountIds` দাবিতে থাকা সন্তানের — body/query-র
   দাবি উপেক্ষা। অন্যের বকেয়া/রসিদ/statement সব `NOT_FOUND`।
5. **রসিদ:** শুধু settled টাকায়, tenant-প্রতি অনন্য নম্বর;
   `verifyReceipt` জাল নম্বরে `NOT_FOUND`, reversed হলে `valid:false`।

## সিদ্ধান্ত
- **তথ্য মডেল:** migration `0005_fees_discounts_class.sql` —
  `fees_invoices.class_id`, `discount_minor` (waiver+discount ≤ total
  CHECK), `fees_discounts` (composite FK, forced RLS, অনুমোদনে
  `decided_by <> requested_by` DB CHECK), cap/paid-guard trigger এখন
  discount-aware (`total − waiver − discount`)। Down migration-এ
  সতর্কতা: ছাড়ের পরিমাণ হারাবে।
- **অনুমতি-সারণি:** plan/মওকুফ/void/reverse owner-admin; ধার্য/সংগ্রহ/
  ছাড়-অনুরোধ accountant+; ছাড় অনুমোদন/প্রত্যাখ্যান/reverse admin
  (অনুরোধকারী/অনুমোদনকারী ছাড়া অন্য); পড়া staff tenant-জুড়ে,
  payer নিজের, অভিভাবক নিজের সন্তানের; ops শুধু পড়ে।
- **দ্বৈত জমা:** ছাড়-অনুরোধও SEC-17 idempotency (invoice-resource
  scope) — একই key একই ফল, ভিন্ন payload সংঘর্ষ।
- **হার সীমা:** অর্থ-বদল actor-প্রতি মিনিটে ৬০০ (`RATE_LIMITED` ৪২৯);
  পড়া সবসময় খোলা।
- **ছাড় route ইচ্ছাকৃতভাবে নয়:** write-through-এর mutating তালিকা
  shared wiring-এ; Coordinator সেখানে ৫টি ছাড়-method ও `discounts`
  collection (`upsertDiscount`) যোগ করে migration ০০০৫ চালানোর
  আগে route খুললে অনুমোদিত ছাড় restart-এ হারিয়ে যেত অথচ চূড়ান্ত
  দেখাত — সেই ভুয়া সাফল্য এড়াতে service-only রাখা হয়েছে।
  Statement ও receipt-verify read-only বলে route দেওয়া হয়েছে
  (মোট ২৩ route)।

## API ও পর্দা (ধাপ ২৫৩)
বিদ্যমান ২১ route + `GET /api/v1/fees/payers/:id/statement`,
`GET /api/v1/fees/receipts/:number/verify`; ধার্যে `classId`।
পর্দা (`screen.js`): প্রশাসকের ফি-বোর্ড, অভিভাবকের বকেয়া-দৃশ্য,
রসিদ — বাংলা/ইংরেজি খাত-নাম, pending "পরিশোধিত নয়" লেবেলে,
ছাড়/মওকুফ আলাদা লাইনে, খালি অবস্থা সৎ, ≥৪৪px, HTML escape।

## সৎ সীমা
In-memory reference store-এ যুক্তি প্রমাণিত; migration ০০০৫ আসল
PostgreSQL-এ চালানো হয়নি। ছাড়ের write-through wiring, session-এ
`childAccountIds` বাঁধা, OpenAPI — Coordinator/host-এর কাজ; wired না
হওয়া পর্যন্ত ছাড় live দাবি নয়। Gateway/merchant কোনোটাই এখানে
বানানো হয়নি — verifier না থাকলে সৎ `PROVIDER_NOT_CONFIGURED`।
শিক্ষার্থী প্রতিষ্ঠান ছাড়লে বকেয়া রেকর্ডে থাকে (settled টাকা void
করা যায় না); ছাড়/মওকুফের সিদ্ধান্ত প্রতিষ্ঠানের, ব্যবস্থা শুধু হিসাব রাখে।
