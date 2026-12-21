# ধাপ ৬১–৬৫ — সুনাম খাতা: Architect নকশা

## পরিধি ও সীমানা

ভালো/খারাপ আচরণের ঘটনা থেকে সুনাম-মান, প্রতিটি বদলের কারণ,
মানের ভিত্তিতে সুবিধা খোলা/বন্ধের সংযোগ (মান ও স্তর দেওয়া পর্যন্ত;
শাস্তি বা হিসাব-বন্ধের সিদ্ধান্ত স্বয়ংক্রিয় নয়, সংশ্লিষ্ট বিষয়ের)।
কাজ শুধু `apps/api/src/modules/reputation/` ও এই বিষয়ের তিনটি
ডকে (নকশা/QA/Security)। Shared wiring, OpenAPI, PROGRESS ও অন্য
বিষয়ে হাত নয়; wiring-এ যা লাগবে তা Coordinator-এর অনুসরণীয়
তালিকায় লেখা থাকবে। গ্রাহক ০, আয় ০, পাইলট ০; ডিজিটাল-সীমা অটল।

বিদ্যমান মডিউল ইতিমধ্যে শক্ত: append-only hash-chain খাতা
(`ledger.js`, update/delete API নেই, সংশোধন নতুন entry),
স্থির ওজন (caller ওজন দিতে পারে না), ১৮০-দিন half-life decay,
একই actor-এর পুনরাবৃত্তিতে `1/√n`, sanction-এ ২৯৯ cap,
self-review/duplicate/velocity আটকানো, reciprocal/3-cycle/burst
flag, dispute (suspend→upheld/rejected→একবার appeal→final),
derived badge, privacy + signed portable credential, kill-switch,
PostgreSQL adapter ও migration 0001 (append-only triggerসহ)।
এগুলো আবার বানানো হয় না; নিচের প্রমাণিত ফাঁকগুলো বন্ধ হয়।

## প্রমাণিত ফাঁক (probe চালিয়ে, কোড বদলের আগে)

১. **কারণের তালিকা নেই:** `getScore` শুধু যোগফল দেয়; কোন ঘটনায়
কত বদলাল, কেন কোনো ঘটনা গণনায় নেই, আপিল করা যাবে কিনা —
বিষয় (subject) নিজের খাতার ব্যাখ্যাই পায় না (ধাপ ৬১–৬৩-এর মূল
দাবি)। বাংলা/ইংরেজি প্রদর্শন-স্তরও নেই।
২. **Dispute-চক্রে মান লুকানো:** dispute খুললেই ঘটনা suspend হয়,
withdraw করলে ফেরে, আবার খোলা যায় — probe-এ ৩ বার চক্র চলেছে।
final সিদ্ধান্তের পরও নতুন dispute খোলা যায়। অর্থাৎ খারাপ ঘটনা
অনির্দিষ্টকাল suspend রাখা সম্ভব।
৩. **ভূমিকা যাচাই সার্ভিস স্তরে নেই:** `moderateEvent`,
`transitionDispute` (সিদ্ধান্ত), `setEnabled` — যেকোনো তৃতীয়
পক্ষ ডাকলেই চলে (probe: random ব্যবহারকারী dispute upheld করেছে,
flag clear করেছে, kill-switch বন্ধ করেছে)। HTTP wiring gate করে,
কিন্তু সার্ভিস নিজে ভূমিকা জানেই না — defense-in-depth নেই।
৪. **Flag ছাড়া ঘটনাও moderate-reject করা যায়**, আর একই ঘটনায়
clear-এর পর reject (বা উল্টোটা) দুটোই লেখা যায়।
৫. **Target যাচাই নেই:** `sanction_lifted` অন্য subject-এর নামে বা
review-কে target করে লেখা যায় (probe: review গণনা থেকে বাদ
গেছে, sanction রয়ে গেছে)। `dispute_opened/resolved`,
`event_cleared/rejected` সরাসরি `recordEvent` দিয়ে জাল করা যায়।
৬. **Backdating:** সার্ভিস স্তরে পুরোনো `createdAt` দিলে ঘটনা
dispute-জানালার (৯০ দিন) বাইরে জন্মায় এবং velocity/ring জানালা
এড়ায় (probe: ২০০ দিন আগের ১-তারকা, dispute বন্ধ)। Wiring
`createdAt` ফেলে দেয়, সার্ভিস নিজে আটকায় না।
৭. **মানহানি-ঝুঁকি:** metadata মুক্ত-আকার — nested PII
(`contact.email`), `phoneNumber`, অপবাদমূলক মুক্ত পাঠ্য ঢোকে;
dispute/সিদ্ধান্তের reason ১ অক্ষর হলেও চলে; appeal-এর সময়সীমা
নেই; প্রথম সিদ্ধান্তদাতাই appeal-এর final সিদ্ধান্ত দিতে পারেন।
৮. **Brigading:** ৩০ জন আলাদা actor এক ঘণ্টায় ১-তারকা দিলে
কোনো flag ছাড়াই মান ০ (probe)। Positive burst flag আছে,
negative burst ও প্রতিশোধমূলক (retaliatory) negative নেই।
৯. **DB স্তরে:** dispute-এর "একবারই" বিধি, reason-দৈর্ঘ্য ও
RLS deny-all নেই (টেবিল service-path-এর, কিন্তু DB বিধি নয়)।
`reputation_scores` টেবিল নেই — সিদ্ধান্ত নিচে।

## সিদ্ধান্ত

### খাতা ও মান (অপরিবর্তিত ভিত্তি)

Append-only অটল: কোনো entry বদল/মোছা নয়; সংশোধন শুধু নতুন
entry (`event_reversed`, `event_rejected`, `event_cleared`,
`sanction_lifted`, dispute note)। মান সবসময় খাতা থেকে পুনঃহিসাব
(`computeScore`); **সংরক্ষিত score টেবিল বানানো হয় না** — সংরক্ষিত
মান খাতা থেকে সরে গেলেই DoD-র "যোগফল ও দেখানো মান মেলে" ভাঙে।
স্পেসের `reputation_scores` তাই derived ফল হিসেবে থাকে, টেবিল
নয়; এই বিচ্যুতি সচেতন ও লিখিত। ওজন/decay/diminishing/cap
আগের মতোই; নতুন করে শুধু contribution-breakdown একই হিসাব
থেকে বের হয় যাতে ব্যাখ্যার সারির যোগফল হুবহু `raw`-এর সমান হয়।

### ব্যাখ্যা (ধাপ ৬২–৬৩ মূল পথ)

`service.getExplanation(subjectId, {viewerId, viewerRole, context})`:
শুধু subject নিজে বা ops/moderator/system দেখতে পায়, অন্য কেউ
`FORBIDDEN`। প্রতিটি entry-র সারি: ধরন (বাংলা+ইংরেজি label),
তারিখ, context, ওজন, decay, পুনরাবৃত্তি-ভাজক, contribution,
অবস্থা (`counted`, `flagged_pending`, `dispute_suspended`,
`dispute_upheld`, `rejected`, `reversed`, `sanction_lifted`,
`duplicate_verification`, `other_context`, `record_only`) এবং
আপিল-তথ্য (disputable কিনা, জানালা শেষের তারিখ, চলমান dispute-এর
অবস্থা)। সারির contribution যোগফল ও `raw` মিলিয়ে
`totals.matches` প্রমাণসহ ফেরে। খালি খাতায় `isEmpty` ও সৎ
বার্তা: ৫০০ হলো নিরপেক্ষ শুরু, অর্জিত মান নয়। Sanction cap
লাগলে তা আলাদা করে বলা হয়।

গোপনীয়তা: subject actor-এর আসল id, `referenceId` বা metadata
দেখে না — শুধু ছদ্ম `actorRef` (hash-এর অংশ), যাতে প্রতিশোধের
পথ না খোলে; ops/moderator actorId ও referenceId দেখেন।
System-এর ক্ষতিকর ঘটনায় (sanction/content_removed) metadata-তে
reason থাকলে subject তা দেখে (due-process notice); না থাকলে
`reasonMissing: true` সৎভাবে থাকে।

`presentation.js`: একই ব্যাখ্যা থেকে বাংলা/ইংরেজি মোবাইল-পাঠযোগ্য
সারি (label, অবস্থা, contribution চিহ্নসহ, আপিল-নির্দেশনা)।
পর্দা API-র সত্যই বলে; লুকানো কাজ সার্ভারেও আটকানো।

### মানহানি ও আপিল সুরক্ষা

- **এক ঘটনায় একটাই dispute, চিরকাল:** withdraw/final-এর পর
  পুনরায় খোলা নয় (`DUPLICATE_DISPUTE`)। Withdraw তাই চূড়ান্ত
  সিদ্ধান্ত — ব্যাখ্যার আপিল-নির্দেশনায় তা বলা থাকে। Appeal
  আগের মতোই একবার, হারানো পক্ষের, তবে **সিদ্ধান্তের ৩০ দিনের
  মধ্যে** এবং **final সিদ্ধান্ত প্রথম সিদ্ধান্তদাতা দিতে পারবেন
  না** (পৃথক বিচারক)। Bookkeeping (ওজন-০) ও flag-pending ঘটনা
  dispute করা যায় না (flag-এর পথ moderation; গণনায় না থাকায়
  ক্ষতিও নেই)।
- **Reason অর্থবহ হতে হবে:** dispute, সিদ্ধান্ত, appeal ও
  moderate-reject-এ ছাঁটা (trim) ১০–১০০০ অক্ষর; নিয়ন্ত্রণ/BiDi
  অক্ষর নয়। Metadata সমতল scalar মাত্র, সর্বোচ্চ ৮টি key,
  PII-ধাঁচের key (substringসহ) ও nested object নিষিদ্ধ, পাঠ্য
  সর্বোচ্চ ২০০ অক্ষর — অপবাদের মুক্ত-পাঠ্য খাতায় জমে না এবং
  ব্যাখ্যায় metadata কখনো দেখানো হয় না।
- **Brigading/retaliation flag:** এক subject-এর ওপর ঘণ্টায়
  ১০টির বেশি negative ঘটনা এলে পরেরগুলো `negative_burst` flag
  পেয়ে গণনার বাইরে থাকে moderator clear না করা পর্যন্ত
  (reject নয় — সৎ অভিযোগের review-পথ থাকে)। A→B negative-এর
  ১৪ দিনের মধ্যে B→A negative এলে `retaliatory_negative` flag।
- **ভূমিকা সার্ভিস স্তরেও:** `moderateEvent`/`transitionDispute`/
  `setEnabled`-এ `actorRole` দিলে যাচাই হয় (moderation ও dispute
  সিদ্ধান্তে moderator/ops/system; kill-switch-এ ops/system)।
  Wiring এখনো role পাঠায় না বলে অনুপস্থিত role-এ পুরোনো আচরণ
  থাকে (HTTP gate-ই তখন সীমানা) — এটি সৎ সীমা, Coordinator
  wiring-এ role পাঠালেই পূর্ণ হয় (অনুসরণীয় তালিকা)। নতুন
  reputation-owned `routes.js` সবসময় role পাঠায়।
- **Moderation শুধু flag-pending ঘটনায়**, একবারই; clear/reject-এর
  পর আবার moderation নয়। সরাসরি `recordEvent` দিয়ে
  `event_cleared/event_rejected/dispute_opened/dispute_resolved`
  লেখা নিষিদ্ধ (সেগুলো শুধু moderation/dispute পথে জন্মায়)।
- **Target অখণ্ডতা:** target-এর subject মিলতে হবে;
  `sanction_lifted` শুধু sanction-কে, `event_reversed` শুধু
  ওজনবহ ঘটনাকে target করবে।
- **সময় সার্ভারের:** `recordEvent`-এ ৫ মিনিটের বেশি পুরোনো
  `createdAt` প্রত্যাখ্যান; ঐতিহাসিক আমদানি শুধু
  `historicalImport: true` + system/ops ভূমিকায়। Ledger-এর
  সরাসরি `append` বিশ্বস্ত অভ্যন্তরীণ পথ (hydrate/আমদানি) —
  HTTP থেকে পৌঁছানো যায় না, নথিভুক্ত সীমা।

### API (reputation-owned, wiring Coordinator-এর)

`routes.js`-এ `createReputationRoutes(service, {can})`: public
profile, `GET /me/score`, `GET /me/explanation?locale=bn|en`,
`POST /events` (actor সেশন থেকে, `createdAt` ফেলা হয়),
`POST /events/:id/moderate`, dispute খোলা/transition। Actor
কখনো body থেকে নয়; ভূমিকা `can(accountId, code)` থেকে।
এই টেবিল এখনো shared wiring-এ বসানো হয়নি — বসানো ও OpenAPI
Coordinator-এর কাজ, এখানে দাবি করা হয় না।

### Migration 0002

0001 বদলানো হয় না। 0002: পাঁচ টেবিলে RLS ENABLE+FORCE,
policy ছাড়া (deny-all; service/BYPASSRLS পথই একমাত্র), dispute
`UNIQUE(event_id)`, reason দৈর্ঘ্য CHECK, idempotency-key দৈর্ঘ্য
CHECK। Down migration উল্টোটা করে। জীবন্ত PostgreSQL-এ চালানো
হয়নি — fake-pool পরীক্ষা ও স্থির পাঠই প্রমাণ, তার বেশি দাবি নয়।

## হুমকি ও উত্তর (Security নকশা-পর্যায়)

| হুমকি | উত্তর |
|---|---|
| নিজের সুনাম নিজে বাড়ানো | self-event নিষিদ্ধ, স্থির ওজন, reference আবশ্যক, velocity, ring/burst flag |
| ভুয়া/অপবাদমূলক ঘটনা ঢোকানো | reference, metadata সীমা, negative-burst/retaliation flag, dispute-suspend, একবারই dispute |
| অন্যের খাতা বদলানো/দেখা | ব্যাখ্যা subject/ops মাত্র, actor ছদ্মনাম, public aggregate মাত্র, target-subject মিল |
| হিসাব গোপনে বদলানো | hash-chain, append-only trigger, পুনঃহিসাব ব্যাখ্যা, verifyLedger |
| বিচারক নিজেই পক্ষ | self-adjudication নিষিদ্ধ, appeal-এ পৃথক final বিচারক, ভূমিকা যাচাই |
| সময় পেছিয়ে আপিল এড়ানো | সার্ভার-সময়, backdate প্রত্যাখ্যান |

অবশিষ্ট ঝুঁকি (সৎ): বড় সমন্বিত farm শনাক্তকরণে account-age/IP/
device সংকেত লাগে (identity-র, এখানে ভান করা হয় না); ওজন ও
সীমা বাস্তব তথ্যে tune হয়নি; credential HMAC (asymmetric নয়);
wiring role না পাঠানো পর্যন্ত সার্ভিস-স্তরের ভূমিকা-যাচাই
ঐচ্ছিক; জীবন্ত DB/HTTP-তে এই ধাপের নতুন পথ Coordinator wiring-এর
আগে প্রমাণিত নয়।

## Coordinator অনুসরণীয় (এই ধাপে করা হয়নি)

১. `platform-wiring.js`-এ moderate/dispute-transition/kill-switch
ডাকে `actorRole` পাঠানো এবং `GET /me/explanation` route যোগ করা
(বা `routes.js` টেবিল গ্রহণ)। ২. OpenAPI-তে explanation route।
৩. Sanction/content_removed-এ reason আবশ্যক করা (wiring reason
forward করলে)। ৪. Migration 0002 জীবন্ত DB-তে চালিয়ে যাচাই।
