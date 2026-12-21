# ধাপ ১১১–১১৫ — পেমেন্ট অ্যাডাপ্টার: Architect নকশা

## পরিধি ও সীমানা
লাইসেন্সপ্রাপ্ত সরবরাহকারীর সঙ্গে একটিমাত্র অভ্যন্তরীণ চুক্তি: চেকআউট শুরু,
সার্ভার-যাচাই, প্রচেষ্টার অবস্থা, দ্বৈত জমা রোধ। যা নয়: কার্ডের তথ্য ধরা/
সংরক্ষণ, লাইসেন্স ছাড়া অর্থ ধরা, ব্যক্তিগত মোবাইল-ব্যাংকিংকে গেটওয়ে বানানো,
ওয়েবহুক যাচাই (ধাপ ১১৬–১২০), ফেরত/পেআউট (নিজ নিজ বিষয়)।
কাজ শুধু `apps/api/src/modules/payments/adapter/` ও এই বিষয়ের তিনটি ডকে
(নকশা/QA/Security)। Shared wiring, OpenAPI, PROGRESS, অন্য বিষয়ে হাত নয়।
গ্রাহক ০, আয় ০, পাইলট ০, মার্চেন্ট অ্যাকাউন্ট ০।

## প্রমাণিত ফাঁক (কোড বদলের আগে probe)
বিদ্যমান `payments` মডিউল শক্তিশালী gateway-framework (idempotent settlement,
exact-amount echo, webhook HMAC), কিন্তু ধাপ ১১১–১১৫-এর চুক্তি নেই:
১. `payments/adapter` মডিউলই নেই; `POST /api/payments/checkout`,
   `POST /api/payments/verify`, `GET /api/payments/attempts/{id}` পথ নেই।
২. অঙ্ক/মুদ্রা কলার দেয় (`createPayment({amountMinor})`) — চালান থেকে
   সার্ভার পড়ে না, চালানের সঙ্গে বাঁধন নেই, পরিশোধিত অবস্থা চালানে
   ফেরত লেখার পথ নেই।
৩. প্রচেষ্টা (attempt) ধারণা, সরবরাহকারীর পাতা থেকে ফিরে সার্ভার-যাচাই
   (`fetchStatus`), পরিশোধ/মধ্যবর্তী/সফল-ব্যর্থ পর্দার মডেল নেই।

## সিদ্ধান্ত
- **কোনো সরবরাহকারী বানানো নয়:** মডিউল কোনো gateway/endpoint আবিষ্কার করে
  না। Host আসল adapter নিবন্ধন করে (`registerProvider`, host-only, route
  নয়); গোপন চাবি adapter-এর closure/host secret-store-এ থাকে — নিবন্ধন
  বস্তুতে secret/apiKey/password জাতীয় ক্ষেত্র দিলে প্রত্যাখ্যান, public
  view-তে কখনো নয়। সরবরাহকারী না থাকলে/বন্ধ থাকলে সৎ
  `PROVIDER_NOT_CONFIGURED`/`PROVIDER_DISABLED` (503), কোনো প্রচেষ্টা তৈরি
  হয় না, সফল বলে চালানো হয় না।
- **অঙ্কের সত্য চালান:** checkout-এ শুধু `invoiceId` আসে; অঙ্ক/মুদ্রা/
  ভাড়াটে/পরিশোধক সার্ভার `invoicePort` থেকে পড়ে। ব্রাউজারের পাঠানো
  amount/currency উপেক্ষা। অন্য ভাড়াটে/পরিশোধকের চালান = নেই-এর মতো
  (`INVOICE_NOT_FOUND`, oracle নয়)। পরিশোধিত চালান আবার নয় (409)।
  কার্ড-ক্ষেত্র (card/cvv/pan/expiry) এলে প্রত্যাখ্যান — কার্ড কখনো এখানে নয়।
- **প্রচেষ্টা আগে, সরবরাহকারী পরে:** idempotency চাবি
  (tenant+পরিশোধক+চাবি) প্রচেষ্টা লিখে দাবি করা হয় সরবরাহকারী ডাকার
  আগে; একই চাবি+একই payload = একই প্রচেষ্টা replay (সরবরাহকারী দ্বিতীয়বার
  ডাকা হয় না), একই চাবি+ভিন্ন payload = `IDEMPOTENCY_CONFLICT`। একই
  চালানে সক্রিয় প্রচেষ্টা থাকলে ভিন্ন চাবিতেও নতুন চেকআউট নয় (409,
  বিদ্যমান প্রচেষ্টার পরিচয়সহ) — দ্বৈত চার্জের পথ বন্ধ। সরবরাহকারী
  throw করলে `provider_error` (ফল অজানা) — অন্ধ পুনঃচার্জ নয়, যাচাই পথ।
- **সফল দাবি ≠ পরিশোধিত:** checkout-এ সরবরাহকারী `succeeded` বললেও
  অবস্থা `awaiting_verification`। পরিশোধিত কেবল `verify`-এ সার্ভার-থেকে-
  সার্ভার `fetchStatus`-এর উত্তরে অঙ্ক+মুদ্রা+চালান-reference+session
  হুবহু মিললে। Echo অনুপস্থিত ⇒ `pending_verification` (দাবি, প্রমাণ নয়);
  echo ভুল ⇒ `quarantined` (mismatch-শ্রেণি লেখা, পরে হুবহু সঠিক উত্তরে
  মীমাংসা হতে পারে); ব্যর্থ/বাতিলের পর সফল দাবি ⇒
  `quarantined` contradiction (মানুষের পর্যালোচনা, স্বয়ংক্রিয় নয়)।
  `fetchStatus` না থাকলে সৎ `pending_verification`, ভুয়া সফল নয়।
- **মীমাংসা একবারই:** হুবহু মিলের পর `ledgerPort.postDoubleEntry`
  (debit provider-clearing / credit invoice-receivable, সমান অঙ্ক) ও
  `invoicePort.markPaid` — দুটোই প্রচেষ্টা-ভিত্তিক idempotency চাবিতে;
  কোনোটি ব্যর্থ/অনুপস্থিত হলে `settlement_pending`, পরিশোধিত বলা হয় না,
  পুনঃযাচাই একই চাবিতে আবার চেষ্টা করে। দুটো সফল হলেই `verified_paid`।
  খতিয়ান/চালান টেবিল অন্য বিষয়ের মালিকানা — এখানে port মাত্র, টেবিল নয়।
- **ভূমিকা:** `tenant_owner`/`buyer` পরিশোধ ও যাচাই; `platform_admin`
  শুধু পড়তে পারে (সরবরাহকারী চালু/বন্ধ host-সিদ্ধান্ত, route নয়);
  অন্য ভূমিকা 403। Actor সেশন থেকে, body থেকে কখনো নয়। অন্যের প্রচেষ্টা
  = `ATTEMPT_NOT_FOUND`।
- **ফেরত-ঠিকানা:** `returnUrl` কেবল host-দেওয়া allowlist origin-এ,
  https বাধ্যতামূলক — open-redirect নয়। সরবরাহকারীর redirect-ও https।
- **পর্দা (১১৩):** pure screen-model — পরিশোধ/মধ্যবর্তী (সরবরাহকারীর
  পাতায় যাওয়া)/সফল/ব্যর্থ/অপেক্ষমাণ/আটকানো/সরবরাহকারী-নেই; সফল পর্দা
  কেবল `verified_paid`-এ। বাংলা+ইংরেজি লেবেল দুটোই, মোবাইলে text-label
  (রঙ-নির্ভর নয়), touch target ≥৪৪px।
- **প্রান্তিক (১১৪):** মাঝপথে ফেরা (awaiting থাকে, যাচাইয়ে মীমাংসা),
  দ্বৈত জমা (replay), অঙ্ক/মুদ্রা অমিল (quarantine), সরবরাহকারী অনুপস্থিত
  (503, প্রচেষ্টা নয়), যাচাইয়ের উত্তর হারানো (502 retryable, অবস্থা
  অক্ষত), TTL পেরোনো (redirect বাতিল, কিন্তু যাচাই এখনো চলে — টাকা
  সরে থাকলে হুবহু মিলে মীমাংসা), হার-সীমা (পরিশোধক-প্রতি checkout cap)।
- **Migration:** `adapter/migrations/0001` — `payment_attempts` +
  `payment_provider_events` (append-only পর্যবেক্ষণ, গোপন/raw payload নয়),
  `UNIQUE(tenant,payer,idempotency_key)`, verified⇒verified_at CHECK,
  tenant RLS FORCE। `ledger_entries`/`idempotency_keys` অন্য বিষয়ের —
  এখানে তৈরি নয়। জীবন্ত PostgreSQL-এ চালানো হয়নি — স্থির পাঠই প্রমাণ।

## হুমকি ও উত্তর
| হুমকি | উত্তর |
|---|---|
| ব্রাউজারে অঙ্ক বদলে কম পরিশোধ | অঙ্ক চালান থেকে সার্ভার পড়ে, client অঙ্ক উপেক্ষা |
| ভুয়া সফল ফেরত-ঠিকানা | ফেরত মানেই যাচাই নয়; সার্ভার `fetchStatus` + হুবহু echo |
| অন্যের চালান পরিশোধিত দেখানো | tenant+পরিশোধক বাঁধন, অন্যেরটা not-found |
| দ্বৈত জমা/দ্বৈত চার্জ | চাবি আগে দাবি, replay, সক্রিয় প্রচেষ্টায় 409 |
| সরবরাহকারীর গোপন চাবি ফাঁস | নিবন্ধনে secret ক্ষেত্র নিষেধ, view/event/log-এ নয় |
| Open redirect | returnUrl allowlist + https, provider redirect https |
| কার্ড তথ্য সংগ্রহ | কার্ড-ক্ষেত্র প্রত্যাখ্যান, সরবরাহকারীর পাতাতেই পরিশোধ |
| মার্চেন্ট ছাড়া ভুয়া সফল | config-gated 503, প্রচেষ্টাই তৈরি হয় না |

## Coordinator অনুসরণীয় (এই ধাপে করা হয়নি)
Shared wiring-এ তিনটি route বসানো, OpenAPI, PROGRESS; আসল মার্চেন্ট
adapter + গোপন চাবি secret-store থেকে নিবন্ধন; `invoicePort`/`ledgerPort`
আসল চালান/খতিয়ান মডিউলে বাঁধা; migration ক্রমে বসানো ও জীবন্ত PG প্রমাণ;
ওয়েবহুক পথ ধাপ ১১৬–১২০-এর সঙ্গে মেলানো।
