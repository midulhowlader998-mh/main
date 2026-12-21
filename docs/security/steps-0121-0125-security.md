# ধাপ ১২১–১২৫ — ফেরত: Security যাচাই

সরাসরি service/route স্তরে আক্রমণ-পথে পরীক্ষা (পর্দা এড়িয়ে):
**৫টি security পরীক্ষা, সব পাস** (মোট ২১/২১-এর মধ্যে)।

| হুমকি | প্রমাণিত উত্তর |
|---|---|
| নিজের আবেদন নিজে অনুমোদন | প্রথম অনুমোদন মাত্র, `pending_second_approval`, provider ডাকা হয় না; একই admin দুইবার গণনা নয়; দ্বিতীয় ভিন্ন admin-এ dispatch একবার |
| অন্যের পরিশোধে ফেরত | অন্য পরিশোধক/ভাড়াটের আবেদন `INVOICE_NOT_FOUND`, পড়া `REFUND_NOT_FOUND`, তালিকা খালি (oracle নয়) |
| দ্বৈত ফেরতে দ্বিগুণ টাকা | ছাদ-যোগ সার্ভারে (concurrent-এও একটিই পাস), idempotency replay/conflict, concurrent approve-এ provider ঠিক ১ বার |
| ফেরতের পরও সুবিধা চালু | entitlement port অনুপস্থিত/ব্যর্থ হলে `settlement_pending`, `completed` নয় |
| ভূমিকা বদলে চেষ্টা | staff আবেদন/অনুমোদন 403; buyer অনুমোদন/প্রত্যাখ্যান/verify 403; actor body থেকে নয় (route পরীক্ষা) |
| ভুয়া সফল দাবি | dispatch-এর `succeeded` দাবি `awaiting_verification`; echo অমিলে quarantine, খতিয়ান ০ |
| গোপন চাবি/কার্ড ফাঁস | body-তে nested `cardNumber`/`apiKey` প্রত্যাখ্যান; নিবন্ধনে `apiKey` প্রত্যাখ্যান; view/event/provider-তালিকায় secret নেই (string-scan পরীক্ষা) |
| মার্চেন্ট ছাড়া ভুয়া ফেরত | `approved_awaiting_provider` সৎ অপেক্ষা, সম্পন্ন দাবি নয়; endpoint আবিষ্কার করা হয়নি |
| অপব্যবহার | আবেদনকারী-প্রতি হার-সীমা (১০/মিনিট) `RATE_LIMITED` |

## তথ্য-সীমা
Refund view/event-এ গোপন তথ্য, raw provider payload, কার্ড তথ্য নেই;
event append-only পর্যবেক্ষণ (অবস্থা+echo অঙ্ক মাত্র)। Migration-এ
secret column নেই, tenant RLS FORCE,
completed⇒verified_at+completed_at+provider_refund_id CHECK,
`UNIQUE(tenant,requester,idempotency_key)`।

## সৎ সীমা / Coordinator অনুসরণীয়
আসল মার্চেন্ট adapter, secret-store থেকে চাবি, shared wiring-এ route
বসানোর সময় session-actor বাঁধন, জীবন্ত PG-তে RLS ও ছাদ-লেনদেন প্রমাণ,
ওয়েবহুক স্বাক্ষর যাচাই (ধাপ ১১৬–১২০) শেষে `applyProviderEvent` ডাকা —
এগুলো এই ধাপে প্রমাণিত নয়। ব্যক্তিগত মোবাইল-ব্যাংকিংকে গেটওয়ে
বানানো হয়নি, লাইসেন্স ছাড়া অর্থ ধরা/ফেরত হয় না।
