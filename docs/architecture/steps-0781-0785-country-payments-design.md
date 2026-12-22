# ধাপ ৭৮১–৭৮৫: দেশভিত্তিক পেমেন্ট — নকশা

## পরিধি ও সীমানা

প্রতিটি দেশের পেমেন্ট মাধ্যম সেই দেশের নিয়ম, মুদ্রা ও
যাচাইসহ আলাদাভাবে চালু করা — এক দেশ করে, প্রমাণসহ; একসঙ্গে
সব দেশ নয়। পরিধিতে: দেশ নির্বাচন, স্থানীয় মাধ্যম, মুদ্রা,
কর/চালানের ঘোষণা, ফেরত-চলবে কিনা, KYC ও লাইসেন্স দরজা,
অপ্রাপ্তবয়স্ক বিধিনিষেধ, পাওয়া-যাওয়া ও চেষ্টা। পরিধির
বাইরে: আসল অর্থ-স্থানান্তর/খাতা (বিদ্যমান `payments` মডিউলের
কাজ), যে দেশে আইনি ও ব্যাংকিং প্রস্তুতি নেই সেখানে চালু করা
সম্পূর্ণ নিষিদ্ধ। সব নতুন কোড
`apps/api/src/modules/platform/country-payments/`-এর ভিতরে;
বিদ্যমান `payments` ও `developer/revenue-share` প্যাটার্ন হিসেবে
শুধু পড়া হয়েছে, ছোঁয়া হয়নি। যৌথ ফাইলে হাত দেওয়া হয়নি —
সার্ভারে যুক্ত করা, OpenAPI ও PROGRESS সমন্বয়কারীর কাজ।

## ঘোষণামূলক মাধ্যম (দেশ ধরে)

- মাধ্যম চেনা যায় দেশ (ISO-2 বড় হাতের) + `methodKey` দিয়ে।
  ঘোষণায়: নাম, ধরন (`card`, `mobile_money`, `bank_transfer`,
  `wallet`, `cash_voucher`), অস্বচ্ছ `providerRef`/`licenceRef`
  (গোপন তথ্য নয়), মুদ্রা (ISO-3), সর্বনিম্ন/সর্বোচ্চ পরিমাণ
  (পূর্ণসংখ্যা minor, max >= min), কর `taxBps` (০–১০০০০),
  চালান লাগবে কিনা, ফেরত চলবে কিনা, KYC স্তর
  (`none`/`basic`/`full`), ন্যূনতম বয়স, প্রাপ্তবয়স্ক বয়স
  (১৬–২১), অপ্রাপ্তবয়স্ক চলবে কিনা ও তার সর্বোচ্চ সীমা,
  অভিভাবক-সম্মতি লাগবে কিনা, চালু/বন্ধ।
- অপ্রাপ্তবয়স্ক চললে তার সীমা বাধ্যতামূলক ও মূল সীমার ভিতরে,
  ন্যূনতম বয়স প্রাপ্তবয়স্ক বয়সের নিচে; না চললে সীমা থাকাই
  যাবে না — দ্ব্যর্থক ঘোষণা প্রত্যাখ্যাত।
- তৈরি/বদল শুধু `payments_manager`/`super_admin`, কারণসহ,
  সংস্করণ মিলিয়ে (`expectedVersion`)। সময়-ভিত্তিক কিছু নেই:
  ক্রম বোঝাতে শুধু ক্রম-সংখ্যা (seq), তারিখ/সময় ক্ষেত্র নেই।

## লাইসেন্স দরজা (চালু করা)

মাধ্যম চালু করতে licence port দিয়ে যাচাই বাধ্যতামূলক: echo-তে
`verified`, `status: active` এবং দেশ/প্রদানকারী/লাইসেন্স
পরিচয় হুবহু মিলতে হবে। port অসংযুক্ত হলে সৎ ৫০৩
(`LICENCE_PORT_UNBOUND`), যাচাই না হলে ৪০৯
(`LICENCE_NOT_VERIFIED`) — দুই ক্ষেত্রেই config বদলায় না,
অর্ধেক-চালু অবস্থা থাকে না। বন্ধ config যাচাই ছাড়া রাখা যায়
(ঘোষণা মাত্র, ব্যবহারযোগ্য নয়)। দেহে `licenceVerified`,
`paid`, `kycLevel`, `ageYears`, `guardianConsent`, secret/
apiKey/cardNumber জাতীয় ক্ষেত্র পাঠানোই যায় না
(`FORBIDDEN_FIELD`)।

## পাওয়া-যাওয়া (availability) ও অপ্রাপ্তবয়স্ক

প্রতিবার নতুন করে সব দরজা: মাধ্যম চালু, মুদ্রা ও সীমা,
লাইসেন্স আবার (পরে বাতিল হলে available থাকে না), KYC স্তর
kyc port থেকে, বয়স ও অভিভাবক-সম্মতি age port থেকে, provider
port যুক্ত কিনা। কারণগুলো আলাদা করে আসে (`method_disabled`,
`currency_mismatch`, `licence_not_active`, `kyc_unknown`,
`kyc_insufficient`, `age_unknown`, `below_min_age`,
`minor_not_allowed`, `minor_amount_exceeded`,
`guardian_consent_required`, `provider_unbound` ইত্যাদি)।
KYC/বয়স port অসংযুক্ত, ব্যর্থ বা অন্যের echo হলে অজানা ধরে
unavailable — প্রাপ্তবয়স্ক বা যাচাইকৃত ধরে নেওয়া হয় না।
available হলেও `paid: false` সবসময়; paid শুধু চেষ্টার ফলে।

## চেষ্টা ও সৎ unavailable / paid

- provider port অসংযুক্ত থাকলে চেষ্টা নথিভুক্ত হয় সৎ
  `unavailable` (কারণসহ), `paid: false`, পথে ৫০৩। ভুয়া
  সাফল্য বা paid কোথাও নয়।
- provider `pending`/`requires_action` + `providerChargeRef`
  দিলে `initiated_pending`, paid নয়। `failed` হলে
  `provider_failed`।
- সাফল্য-দাবি শুধু `providerChargeRef` ও পরিমাণ/মুদ্রার হুবহু
  echo (চেষ্টা/দেশ মিলসহ) থাকলে `confirmed`, `paid: true`।
  echo অমিল, পরিচয়হীন দাবি, অজানা উত্তর বা port ব্যর্থ হলে
  `pending_verification`, paid নয় — ব্রাউজার/দেহের দাবিতে
  কখনো paid নয় (বিদ্যমান payments-এর একই সততা-নিয়ম)।
- দ্বৈত চেষ্টায় idempotency চাবি: একই চাবি ও একই বিবরণে
  একটিই চেষ্টা, ভিন্ন বিবরণে দ্বন্দ্ব-ত্রুটি।
- provider পেলোডে শুধু চেষ্টা/দেশ/মাধ্যম/প্রদানকারী-পরিচয়/
  পরিমাণ/মুদ্রা/ক্রেতা-পরিচয় — গোপন বা কার্ডের তথ্য নেই।

## পর্দা, পথ, অডিট

- পর্দা-মডেল মোবাইল-প্রথম, একটিমাত্র বাংলা|EN বদল; মাধ্যম,
  ব্যবহারযোগ্যতা, KYC ও অপ্রাপ্তবয়স্ক লেখা, চেষ্টার অবস্থা ও
  কারণ; provider/licence অসংযুক্ত হলে সৎ লেখা, বানানো সংখ্যা
  নয়। চালু থাকলেও provider অসংযুক্ত হলে "ব্যবহারযোগ্য নয়"।
- পথ-কারখানায় ১০টি পথ (`COUNTRY_PAYMENTS_ROUTES`): methods,
  method detail, admin PUT, availability, initiate, attempts,
  attempt detail, summary এবং admin audit, stats। ভাড়াটে/
  অভিনেতা/ভূমিকা হোস্ট অধিবেশন থেকে, দেহ থেকে কখনো নয়।
- ভূমিকা: `buyer`/`student`/`parent`/`institution_admin`
  (পাঠ, availability, চেষ্টা; নিজের চেষ্টা শুধু),
  `payments_manager` (config ও অডিটসহ), `super_admin`
  (পরিসংখ্যানসহ)। সব ত্রুটি বাংলা ও ইংরেজি দুই ভাষায়; অন্য
  ভাড়াটের/অন্যের রেকর্ড একই `NOT_FOUND`।
- kill-switch-এ চালু করা ও চেষ্টা বন্ধ; মাধ্যম বন্ধ করা ও পাঠ
  তবু চলে। অডিট append-only (চালু, unavailable-এর কারণ,
  অস্বীকৃত পাঠসহ), `auditChain: false` সৎভাবে ঘোষিত।

## মাইগ্রেশন ও আটকানো

মাইগ্রেশন `0001_country_payments.sql` (+ down): ৩ টেবিল
(`country_payment_configs`, `country_payment_attempts`,
`country_payment_audit`), প্রতিটিতে RLS ENABLE + FORCE ও
ভাড়াটে নীতি। DB CHECK-এও: max >= min, অপ্রাপ্তবয়স্ক সীমা
ঠিক তখনই যখন অপ্রাপ্তবয়স্ক চলে, `paid` ঠিক তখনই যখন
`confirmed` ও provider প্রমাণ আছে, `unavailable`-এ provider
পরিচয় নেই। কোনো জীবন্ত ডেটাবেসে প্রয়োগ হয়নি। আটকানো:
আসল PostgreSQL migration/RLS প্রমাণ, আসল licence/KYC/age/
provider port বাঁধা ও মার্চেন্ট হিসাব, ওয়েবহুক-যাচাইসহ
শেষ-থেকে-শেষ পরীক্ষামূলক লেনদেন, যৌথ সার্ভার/OpenAPI/
PROGRESS মিলন, ওয়েব/মোবাইল পর্দা, স্থায়ী সংগ্রহ।
গ্রাহক ০, আয় ০, পাইলট ০।
