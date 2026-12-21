# ধাপ ৭৬–৮০ — মেইল সৎ অবস্থা: Security যাচাই

## রায়

**পাস (মডিউল স্তরে)।** নিচের প্রতিটি আক্রমণ-চেষ্টা চালিয়ে দেখা
হয়েছে; কোনো পথ খোলা পাওয়া যায়নি। Route table এখনো মাউন্ট হয়নি
— মাউন্টের সময় Coordinator-কে session/tenant binding ও `can()`
আসল RBAC-তে বাঁধতে হবে, নইলে এই যাচাই live পথে প্রযোজ্য নয়।

## আক্রমণ-চেষ্টা ও ফল (গোনা)

| # | চেষ্টা | ফল |
|---|---|---|
| 1 | Session ছাড়া outbox/status/requeue/recover | 401, সবগুলোতে |
| 2 | সাধারণ member হিসেবে outbox | 403 |
| 3 | Tenant admin অন্য tenant-এর delivery id দিয়ে detail | 404 (অস্তিত্বের oracle নয়) |
| 4 | Tenant admin `?tenantId=অন্য` দিয়ে পরিধি বাড়ানো | উপেক্ষিত; শুধু নিজের tenant-এর গণনা/তালিকা |
| 5 | Platform scope-এ injection-আকারের tenantId | মিল ০, ত্রুটি/ফাঁস নয় |
| 6 | Tenant admin requeue/recover (platform কাজ) | 403 |
| 7 | Recover threshold ছোট করে চলমান পাঠ ছিনিয়ে নেওয়া | 400 (সর্বনিম্ন ৬০ সেকেন্ড, provider timeout-এর ওপরে) |
| 8 | OTP কোড/রিসেট লিংক outbox উত্তরে খোঁজা | নেই — subject/body/vars উপস্থাপনেই আসে না |
| 9 | পুরো গ্রাহক ঠিকানা / পুরো providerMessageId খোঁজা | masked (`m***@domain`, `…1234`) |
| 10 | কাঁচা provider ত্রুটিতে গোপন মান বসিয়ে উত্তরে খোঁজা | নেই — শুধু নিরাপদ ত্রুটি-শ্রেণি, অজানা হলে `unknown` |
| 11 | `describeProvider`-এ API key বসিয়ে passthrough | নেই — শুধু state/provider নাম ওঠে |
| 12 | ভুয়া proof (`config_saved`) দিয়ে "proven" দাবি | হয় না; `configured_unverified`-ই থাকে |
| 13 | অসঙ্গত সারি (sent কিন্তু provider id নেই) সত্য বলে দেখানো | `unknown` + inconsistent চিহ্ন |
| 14 | Concurrent processQueue ×৩-এ দ্বৈত পাঠ | transport ডাক ঠিক ১ বার |
| 15 | একই idempotency key-তে দ্বৈত enqueue | outbox-এ ১টি মেইল |
| 16 | Kill-switch চালু রেখে "পাঠানো হয়েছে" দেখানো | queued-ই থাকে, সতর্কবার্তায় NOT sent |

আগের স্তরের যাচাই অটল আছে (এই ধাপে বদলানো হয়নি, regression-এ
সবুজ): providerMessageId ছাড়া সাফল্য নয়, CRLF header injection
প্রতিরোধ, secret scrub, TLS ছাড়া SMTP credential নয়, অসম্পূর্ণ
config-এ ত্রুটি, SEC-17 idempotency scope, tenant RLS। Migration
0005-এর view `security_invoker=true` — owner-ক্ষমতায় RLS পেরোনোর
পথ বন্ধ; view-তে গোপন কলাম নেই।

## অবশিষ্ট ঝুঁকি (সৎভাবে)

- Enqueue পথ এই ধাপে নতুন করে খোলা হয়নি; অযাচিত মেইলের বাধা
  বিদ্যমান wiring-এর moderate + tenant-member যাচাই — মাউন্টের
  সময় তা অটল রাখতে হবে। মডিউল স্তরে sender-ভিত্তিক rate limit
  নেই; অপব্যবহারের হার-সীমা Coordinator/পরবর্তী ধাপের সিদ্ধান্ত।
- SMTP idempotency key মানে না: timeout-এর পর retry বা stuck
  recovery-তে দ্বৈত পাঠ সম্ভব। অবস্থা সৎ থাকে, কিন্তু গ্রাহক
  দুটি মেইল পেতে পারেন — সরবরাহকারী বাছাইয়ে বিবেচ্য।
- `lastError` সংরক্ষণে কাঁচা provider বার্তা থাকে (উপস্থাপনে
  ছাঁকা)। DB/লগ অ্যাক্সেস পেলে সেখানে গ্রাহক ঠিকানা থাকতে পারে;
  সংরক্ষণেই ছাঁকনি পরবর্তী শক্তকরণ।
- আসল সরবরাহকারী, receipt webhook-এর স্বাক্ষর যাচাই ও জীবন্ত
  PostgreSQL-এ RLS/view আচরণ এই ধাপে প্রমাণিত নয়।
