# ধাপ ৭৬–৮০ — মেইল সৎ অবস্থা: Architect নকশা

## পরিধি ও সীমানা

শুধু মেইল (email channel) পাঠানোর সত্যতা ও অবস্থার স্বচ্ছতা।
নতুন মেইল-বিষয়বস্তু, প্রচারণা, SMS/push/in-app আচরণ এই ধাপে নয়।
কাজ শুধু mail-owned নতুন ফাইলে; shared wiring, OpenAPI, PROGRESS
বা অন্য বিষয়ের ফাইলে হাত নয়। Route table মাউন্ট করা Coordinator-এর
কাজ — এখানে live দাবি করা হয় না। আসল সরবরাহকারী অ্যাকাউন্ট নেই,
তাই আসল মেইল পৌঁছানোর প্রমাণ এই ধাপে সম্ভব নয় এবং দাবিও নয়।

## যা আগে থেকেই আছে (যাচাই করে পাওয়া, আবার বানানো হয়নি)

- অবস্থা-যন্ত্র (`service.js`): `queued → sending → sent →
  delivered|bounced` (শেষ দুটি শুধু provider receipt-এ),
  `no_provider` (সরবরাহকারী নেই, পাঠানো হয়নি, requeueable),
  `suppressed`, `failed`, `cancelled`; retry backoff,
  idempotency/dedupe (SEC-17 scope), kill-switch।
- সরবরাহকারী স্তর: `providers.js` (providerMessageId ছাড়া সাফল্য
  নয়), `mail-config.js` (অসম্পূর্ণ config = ত্রুটি, গোপন মান
  ফাঁস নয়, `configured_unverified`), `mail-transports.js`
  (Resend/SMTP, CRLF প্রতিরোধ, secret scrub, TLS ছাড়া credential নয়)।
- SQL (`migrations/0001`): external `sent/delivered/bounced`-এ
  `provider_message_id` বাধ্যতামূলক, `delivered`-এ `delivered_at`,
  tenant RLS। মেইলের বহির্গমন খাতা এই `notification_deliveries`-ই
  (email সারি); আলাদা সত্য-উৎস বানানো হবে না।
- Baseline পরীক্ষা: মডিউলে ৪৪/৪৪ পাস (কাজ শুরুর আগে গোনা)।

## ফাঁক (এই ধাপে পূরণ)

1. মেইল-নির্দিষ্ট অবস্থা API/পর্দা নেই: admin শুধু global stats ও
   পুরো notification (vars/rendered body — OTP/রিসেট লিংকসহ!)
   দেখতে পান। গোপন-ছাঁকনি করা outbox দৃশ্য দরকার।
2. ব্যবহারকারীর কাছে সৎ বার্তার একক উৎস নেই — প্রতিটি প্রবাহ
   নিজে "পাঠানো হয়েছে" লিখলে `no_provider`-তেও ভুয়া সাফল্য যাবে।
3. Backlog (জমে থাকা সারি, সবচেয়ে পুরোনো queued-এর বয়স,
   `no_provider` সংখ্যা) ও সরবরাহকারীর সৎ অবস্থা
   (not_configured / configured_unverified / প্রমাণিত) একসঙ্গে
   সতর্কবার্তা আকারে দেখা যায় না।
4. প্রক্রিয়া মাঝপথে মরলে delivery `sending`-এ চিরকাল আটকে থাকে —
   পুনরুদ্ধার নেই, পর্দা চিরকাল "পাঠানো হচ্ছে" মিথ্যা বলে।
5. নষ্ট/অসঙ্গত সারি (যেমন `sent` কিন্তু provider id নেই) পর্দায়
   সত্য বলে দেখানো হতো; উপস্থাপন স্তরে নামিয়ে `unknown` করতে হবে।

## সিদ্ধান্ত

### অবস্থার অর্থ (অপরিবর্তনীয়)

| অবস্থা | অর্থ | পাঠানো বলা যাবে? |
|---|---|---|
| queued | সারিতে, চেষ্টা হয়নি/পুনঃচেষ্টা নির্ধারিত | না |
| sending | চেষ্টা চলমান | না |
| no_provider | সরবরাহকারী নেই; **পাঠানো হয়নি** | না |
| suppressed | পছন্দে বন্ধ, কারণসহ | না |
| failed | স্থায়ী ব্যর্থতা/চেষ্টা শেষ, কারণসহ | না |
| cancelled | বাতিল | না |
| sent | সরবরাহকারী গ্রহণ করেছে (provider id আছে) | "গ্রহণ করেছে" মাত্র |
| delivered | provider receipt-এ পৌঁছেছে | হ্যাঁ |
| bounced | provider receipt-এ ফেরত | না |
| unknown (উপস্থাপন) | সারি অসঙ্গত/অজানা অবস্থা | না, সতর্কবার্তা |

`sent/delivered/bounced` দাবির শর্ত: `providerMessageId` থাকতে
হবে; `delivered`-এ `deliveredAt`, `sent`-এ `sentAt`-ও। শর্ত না
মিললে উপস্থাপন `unknown` + `inconsistent: true`। কোনো মেইল
সারি থেকে মোছা হয় না (delete পথ নেই); terminal সারি ইতিহাস।

### সরবরাহকারীর সৎ অবস্থা

`not_configured` (কিছুই যাবে না) / `configured_unverified`
(config ঠিক, প্রমাণ নেই — "চালু" বলা যাবে না) / `proven`
(শুধু caller-দেওয়া প্রমাণে: provider acceptance বা SMTP verify,
সময়সহ)। Kill-switch চালু থাকলে আলাদা সতর্কবার্তা: সারি আটকে
আছে, পাঠানো হয়নি।

### API (mail-owned route table, মাউন্ট Coordinator-এর)

- `GET /api/v1/mail/status` — সরবরাহকারী অবস্থা + গণনা + backlog।
- `GET /api/v1/mail/outbox?status=&templateId=&limit=&offset=&locale=`
  — ছাঁকনি করা তালিকা + অবস্থা-গণনা + খালি অবস্থার সৎ বার্তা।
- `GET /api/v1/mail/outbox/:deliveryId` — একটি মেইলের সৎ অবস্থা।
- `POST /api/v1/mail/requeue-no-provider` — সরবরাহকারী থাকলেই
  `no_provider → queued`; উত্তরে শুধু সংখ্যা, "পাঠানো" দাবি নয়।
- `POST /api/v1/mail/recover-stuck` — নির্ধারিত বয়সের বেশি
  `sending` → `queued` (idempotencyKey=deliveryId থাকায় provider
  পক্ষে দ্বৈত-পাঠ প্রতিরোধের সুযোগ থাকে)।

অনুমতি: session-এর `accountId` ছাড়া 401। Platform
(`platform.system.configure`, injected `can()` দিয়ে, default
deny) সব tenant দেখতে পারে; tenant admin (`tenant.content.moderate`
+ bound `ctx.tenantId`) শুধু নিজের tenant। অন্য tenant-এর
delivery = 404 (অস্তিত্বের oracle নয়)। Body/query থেকে tenant,
actor, status জোর করে বসানো যায় না — query-র `tenantId` শুধু
platform scope-এ ছাঁকনি, tenant scope-এ উপেক্ষিত।

### গোপনীয়তা

Outbox দৃশ্যে কখনো নয়: body/subject/vars (OTP, রিসেট লিংক),
পুরো গ্রাহক ঠিকানা (masked `a***@domain`), পুরো
providerMessageId (শেষ ৪ অক্ষর), কাঁচা `lastError` (শুধু নিরাপদ
কারণ-শ্রেণি; অজানা হলে সৎ `unknown`)। বাংলা/ইংরেজি লেখা একই
তথ্য বলবে; মোবাইল-সারি আকারে (ছোট ক্ষেত্র, এক লাইনের সারাংশ)।

### প্রান্তিক অবস্থা

সরবরাহকারী মাঝপথে নীরব (timeout → retry, `sent` নয়), দ্বৈত
enqueue (idempotency/dedupe আগের মতোই), ভুল ঠিকানা (`failed`,
কারণসহ), সারি জমা (backlog গণনা+বয়স), কারণ অজানা ব্যর্থতা
(সৎ অজানা), অসঙ্গত সারি (`unknown`), অজানা status ছাঁকনি
(400), limit/offset সীমাবদ্ধ (1–100 / ≥0)।

## হুমকি (Security ইনপুট)

অন্যের মেইল/গোপন লিংক দেখা, গ্রাহক বদল, provider চাবি লগে/উত্তরে
যাওয়া, মেইল ব্যবস্থা দিয়ে অযাচিত বার্তা (enqueue এই ধাপে নতুন
করে খোলা হয় না; বিদ্যমান moderate+tenant-member বাধা অটল),
গণনা ফুলিয়ে/কমিয়ে দেখানো, cross-tenant oracle, requeue/recover
অপব্যবহারে দ্বৈত পাঠ।

## Coordinator-এর অনুসরণীয় কাজ (এই ধাপের বাইরে)

Route table মাউন্ট + OpenAPI, admin পর্দায় এই view-model বাঁধা,
PostgreSQL-এ migration 0005 চালানো ও `mail_outbox` view থেকে
পড়া, আসল সরবরাহকারী অ্যাকাউন্ট ও প্রথম আসল মেইলের প্রমাণ,
receipt webhook wiring। এগুলো ছাড়া live পর্দা/মেইল দাবি নয়।
