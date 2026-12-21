# ধাপ ১১১–১১৫ — পেমেন্ট অ্যাডাপ্টার: Security যাচাই

সরাসরি service/route স্তরে আক্রমণ-পথে পরীক্ষা (পর্দা এড়িয়ে):
**৫টি security পরীক্ষা, সব পাস** (মোট ২৪/২৪-এর মধ্যে)।

| হুমকি | প্রমাণিত উত্তর |
|---|---|
| ব্রাউজারে অঙ্ক বদলে কম পরিশোধ | client `amountMinor:1` উপেক্ষা; সরবরাহকারী চালানের ৫০০০০ পায় |
| ভুয়া সফল ফেরত-ঠিকানা | ফেরত/দাবি প্রমাণ নয়; `fetchStatus` pending ⇒ চালান অপরিশোধিত, খতিয়ান ০ |
| অন্যের চালান নিজের নামে পরিশোধিত | অন্য পরিশোধক/ভাড়াটের checkout `INVOICE_NOT_FOUND`, attempt `ATTEMPT_NOT_FOUND` (oracle নয়) |
| সরবরাহকারীর গোপন চাবি ফাঁস | নিবন্ধনে `apiKey` ক্ষেত্র প্রত্যাখ্যান; provider view/event-এ secret নেই (string-scan পরীক্ষা) |
| ভূমিকা বদলে চেষ্টা | staff/admin checkout+verify 403; admin শুধু পড়তে পারে; actor body থেকে নয় |
| কার্ড তথ্য সংগ্রহ | `cardNumber` এলে `CARD_DATA_FORBIDDEN` |
| Open redirect | returnUrl allowlist-বাইরে/http প্রত্যাখ্যান; সরবরাহকারীর http redirect `PROVIDER_BAD_RESPONSE` |
| দ্বৈত চার্জ | চাবি আগে দাবি, concurrent-এও সরবরাহকারী ১ বার; সক্রিয় প্রচেষ্টায় 409 |
| মার্চেন্ট ছাড়া ভুয়া সফল | config-gated 503, প্রচেষ্টা তৈরি হয় না; endpoint আবিষ্কার করা হয়নি |
| অপব্যবহার | পরিশোধক-প্রতি checkout হার-সীমা (১০/মিনিট) `RATE_LIMITED` |

## তথ্য-সীমা
Attempt view/event-এ গোপন তথ্য, raw provider payload, কার্ড তথ্য নেই;
event append-only পর্যবেক্ষণ (অবস্থা+echo অঙ্ক মাত্র)। Migration-এ
secret column নেই, tenant RLS FORCE, verified⇒verified_at+session CHECK।

## সৎ সীমা / Coordinator অনুসরণীয়
আসল মার্চেন্ট adapter, secret-store থেকে চাবি, shared wiring-এ route
বসানোর সময় session-actor বাঁধন, জীবন্ত PG-তে RLS প্রমাণ, ওয়েবহুক
স্বাক্ষর যাচাই (ধাপ ১১৬–১২০) — এগুলো এই ধাপে প্রমাণিত নয়। ব্যক্তিগত
মোবাইল-ব্যাংকিংকে গেটওয়ে বানানো হয়নি, লাইসেন্স ছাড়া অর্থ ধরা হয় না।
