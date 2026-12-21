# ধাপ ১২১–১২৫ — ফেরত (refund): Architect নকশা

## পরিধি ও সীমানা
পরিশোধিত ডিজিটাল সেবার অর্থ আংশিক/পুরো ফেরতের নিয়ন্ত্রিত পথ: আবেদন,
অনুমোদন/প্রত্যাখ্যান, লাইসেন্সপ্রাপ্ত সরবরাহকারীর মাধ্যমে ফেরত, চালান ও
সুবিধায় (entitlement) প্রভাব, খতিয়ানে উল্টো এন্ট্রি। যা নয়: পরিশোধ হয়নি
এমন চালানে ফেরত, সরবরাহকারী এড়িয়ে হাতে টাকা দেওয়ার রেকর্ড, শারীরিক পণ্য
ফেরত, কার্ড/ব্যাংক তথ্য সংগ্রহ, ব্যক্তিগত মোবাইল-ব্যাংকিংকে গেটওয়ে বানানো।
কাজ শুধু `apps/api/src/modules/payments/refunds/` ও এই বিষয়ের তিনটি ডকে
(নকশা/QA/Security)। Shared wiring, OpenAPI, PROGRESS, অন্য বিষয়ে হাত নয়।
গ্রাহক ০, আয় ০, পাইলট ০, মার্চেন্ট অ্যাকাউন্ট ০।

## প্রমাণিত ফাঁক (কোড বদলের আগে probe)
১. `payments/refunds` মডিউলই নেই; `POST /api/billing/invoices/{id}/refunds`,
   `GET /api/billing/refunds`, `POST /api/admin/refunds/{id}/approve` পথ নেই।
২. চালান (১০৬–১১০) `paid`/`void` অবস্থা ও credit-note জানে, কিন্তু ফেরত
   আবেদন/অনুমোদন/সরবরাহকারী-ফেরত/সুবিধা-প্রত্যাহারের কোনো পথ নেই।
৩. পেমেন্ট অ্যাডাপ্টার (১১১–১১৫) checkout/verify জানে; ফেরতের provider
   চুক্তি (`createRefund`/`fetchRefundStatus`) নেই। ওয়েবহুক যাচাই
   (১১৬–১২০) এই মডিউলের নয় — স্বাক্ষর-যাচাইয়ের পর host এখানে event দেয়।

## সিদ্ধান্ত
- **কোনো সরবরাহকারী বানানো নয়:** host আসল merchant adapter নিবন্ধন করে
  (`registerProvider`, host-only, route নয়); গোপন চাবি adapter closure/host
  secret-store-এ — নিবন্ধনে secret-আকৃতির ক্ষেত্র দিলে প্রত্যাখ্যান, public
  view/event-এ কখনো নয়। সরবরাহকারী না থাকলে অনুমোদিত ফেরত
  `approved_awaiting_provider` অবস্থায় সৎভাবে আটকে থাকে (পর্দায়
  not-configured), সম্পন্ন বলে চালানো হয় না; সরবরাহকারী এলে একই
  approve পথে পুনঃপাঠানো যায়, দ্বিতীয় অনুমোদন লাগে না।
- **অঙ্কের ছাদ সার্ভারে:** পরিশোধিত অঙ্ক/মুদ্রা/পরিশোধক `invoicePort`
  থেকে সার্ভার পড়ে; ব্রাউজারের paid-অঙ্ক/মুদ্রা উপেক্ষা। গণনাযোগ্য
  অবস্থার (pending/approved/provider-pending/awaiting-verification/
  settlement-pending/quarantined/provider-error/completed) সব ফেরতের যোগ
  + নতুন আবেদন ≤ পরিশোধিত অঙ্ক, নইলে `REFUND_EXCEEDS_PAID` (422)।
  প্রত্যাখ্যাত/provider-প্রত্যাখ্যাত ফেরত ছাদ ছেড়ে দেয়; অজানা-ফল
  `provider_error` ছাদ ধরে রাখে (টাকা সরে থাকতে পারে)। পরিশোধ হয়নি/
  void চালান `INVOICE_NOT_REFUNDABLE` (409); অন্য ভাড়াটে/পরিশোধকের
  চালান = নেই-এর মতো (`INVOICE_NOT_FOUND`, oracle নয়)।
- **অনুমোদন:** ক্রেতা/`tenant_owner` (নিজের পরিশোধ) বা `platform_admin`
  আবেদন করে; অনুমোদন কেবল `platform_admin`। আবেদনকারী নিজে অনুমোদন
  দিলে তা প্রথম অনুমোদন মাত্র — অবস্থা `pending_second_approval`,
  দ্বিতীয় ভিন্ন admin লাগে; একই admin দুইবার গণনা হয় না। অন্যের
  আবেদনে এক অনুমোদনই যথেষ্ট। প্রত্যাখ্যানে কারণ বাধ্যতামূলক, অবস্থা
  `rejected` (ছাদ মুক্ত)।
- **সরবরাহকারীর দাবি ≠ সম্পন্ন:** `createRefund`-এ `succeeded` দাবি এলেও
  অবস্থা `awaiting_verification`। সম্পন্ন কেবল সার্ভার-যাচাই
  (`fetchRefundStatus`) বা স্বাক্ষর-যাচাই-পরবর্তী host event-এ অঙ্ক+মুদ্রা+
  চালান-reference+provider-refund-id হুবহু মিললে। Echo অনুপস্থিত ⇒
  `pending_verification`; echo ভুল ⇒ `quarantined`; provider প্রত্যাখ্যান
  ⇒ `provider_rejected` (ছাদ মুক্ত), কিন্তু সফল-দাবির পর প্রত্যাখ্যান ⇒
  contradiction quarantine (মানুষের পর্যালোচনা)। `fetchRefundStatus`
  না থাকলে সৎ `pending_verification`, ভুয়া সম্পন্ন নয়।
- **মীমাংসা একবারই, তিন port:** হুবহু মিলের পর
  `ledgerPort.postDoubleEntry` (debit invoice-receivable / credit
  provider-clearing — মূল পরিশোধের উল্টো, সমান অঙ্ক),
  `invoicePort.recordRefund`, `entitlementPort.applyRefundEffect`
  (ফেরতের পর সুবিধা চালু থাকা ঠেকাতে; সুবিধা না থাকলে host no-op
  নিবন্ধন করে) — তিনটিই `refund:{id}:settlement` idempotency চাবিতে।
  কোনোটি ব্যর্থ/অনুপস্থিত হলে `settlement_pending`, সম্পন্ন বলা হয় না,
  পুনঃযাচাই একই চাবিতে আবার চেষ্টা করে। খতিয়ান/চালান/সুবিধা টেবিল অন্য
  বিষয়ের মালিকানা — এখানে port মাত্র, টেবিল নয়।
- **দ্বৈত জমা রোধ:** আবেদনের idempotency চাবি (tenant+আবেদনকারী+চাবি)
  ছাদ-যাচাইসহ synchronous claim; একই চাবি+একই payload = replay, ভিন্ন
  payload = `IDEMPOTENCY_CONFLICT`। Provider পাঠানো
  `refund:{id}` চাবিতে; dispatch claim অবস্থা বদলে synchronous, তাই
  concurrent approve-এ provider একবারই ডাকা হয়। Provider throw ⇒
  `provider_error`, একই চাবিতে পুনঃপাঠানো (provider নিজে dedupe করে)।
- **ভূমিকা/পর্দা:** আবেদন পর্দা, admin অনুমোদন পর্দা, অবস্থা তালিকা —
  pure screen-model, সফল পর্দা কেবল `completed`-এ; বাংলা+ইংরেজি লেবেল,
  text-label (রঙ-নির্ভর নয়), touch target ≥৪৪px, দ্বিতীয়-অনুমোদন ও
  সরবরাহকারী-নেই অবস্থা সৎভাবে আলাদা। Actor সেশন থেকে, body থেকে নয়।
  কার্ড/secret ক্ষেত্র (nested/array-সহ, token-boundary মিল — অ্যাডাপ্টারের
  `forbidden-fields` পুনঃব্যবহার) প্রত্যাখ্যান। আবেদনে হার-সীমা।
- **Migration:** `refunds/migrations/0001` — `refunds` + `refund_lines` +
  `refund_events` (append-only পর্যবেক্ষণ, গোপন/raw payload নয়),
  `UNIQUE(tenant,requester,idempotency_key)`,
  completed⇒verified_at+provider_refund_id CHECK, tenant RLS FORCE।
  `ledger_entries`/`invoices` অন্য বিষয়ের — এখানে তৈরি নয়। জীবন্ত
  PostgreSQL-এ চালানো হয়নি — স্থির পাঠই প্রমাণ।

## হুমকি ও উত্তর
| হুমকি | উত্তর |
|---|---|
| নিজের আবেদন নিজে অনুমোদন | প্রথম অনুমোদন মাত্র; দ্বিতীয় ভিন্ন admin বাধ্যতামূলক |
| অন্যের পরিশোধে ফেরত | tenant+পরিশোধক বাঁধন, অন্যেরটা not-found |
| দ্বৈত ফেরতে দ্বিগুণ টাকা | ছাদ-যোগ সার্ভারে, idempotency claim, dispatch একবার |
| ফেরতের পরও সুবিধা চালু | entitlement port ছাড়া completed নয় |
| পরিশোধিতের বেশি ফেরত | গণনাযোগ্য যোগ + নতুন ≤ পরিশোধিত, 422 |
| মার্চেন্ট ছাড়া ভুয়া ফেরত | `approved_awaiting_provider`, সম্পন্ন দাবি নয় |
| ভুয়া সফল দাবি/webhook | সার্ভার-যাচাই + হুবহু echo; স্বাক্ষর host যাচাই করে |
| গোপন চাবি/কার্ড ফাঁস | নিবন্ধন/body-তে secret/card ক্ষেত্র নিষেধ, view-তে নয় |

## Coordinator অনুসরণীয় (এই ধাপে করা হয়নি)
Shared wiring-এ route বসানো (spec-এর তিনটি + প্রত্যাখ্যানের সঙ্গী
`POST /api/admin/refunds/{id}/reject`), OpenAPI, PROGRESS; আসল মার্চেন্ট
adapter + গোপন চাবি secret-store থেকে নিবন্ধন; `invoicePort`/`ledgerPort`/
`entitlementPort` আসল মডিউলে বাঁধা; ওয়েবহুক (১১৬–১২০) স্বাক্ষর যাচাইয়ের
পর `applyProviderEvent` ডাকা; migration ক্রমে বসানো ও জীবন্ত PG প্রমাণ।
