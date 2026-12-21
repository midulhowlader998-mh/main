# ধাপ ৮৬–৯০ — ফাইল যাচাই: Architect নকশা

## পরিধি ও সীমানা
আপলোড করা ফাইল ঘোষিত ধরনের কিনা, ভিতরে ক্ষতিকর/সক্রিয় বিষয় আছে
কিনা, যাচাই শেষে ছাড়া বা আটকানো — এই সিদ্ধান্তই এই বিষয়। বিষয়বস্তুর
মান/সত্যতা সংশ্লিষ্ট মডিউলের। কাজ শুধু
`apps/api/src/modules/files/verification/` ও এই বিষয়ের তিনটি ডকে
(নকশা/QA/Security)। Shared wiring, OpenAPI, PROGRESS, অন্য বিষয়ে হাত
নয়; wiring Coordinator-এর অনুসরণীয় তালিকায়। গ্রাহক ০, আয় ০, পাইলট ০।

## প্রমাণিত ফাঁক (probe, কোড বদলের আগে)
বিদ্যমান `files` মডিউলে scan-অবস্থা সৎ (pending, unverified clean
প্রত্যাখ্যান, no-scanner-এ pending), কিন্তু probe-এ প্রমাণিত:
১. **Verdict laundering:** infected → দ্বিতীয় scanner-এর clean দিলে
   ফাইল `available` হয় (একই bytes/hash)।
২. **Header-only sniff:** polyglot PNG (header ঠিক, লেজে script),
   bare-ZIP header-এর docx, `<script>`-সহ txt, EOF-ছাড়া PDF — সবই
   `uploaded` হয়; গঠন/লেজ/archive-ভিতর যাচাই নেই।
৩. **Hash-বাঁধন নেই:** scan verdict কোন bytes-এর ওপর তা বাঁধা নয়।
৪. **Queue/retry/timeout নেই:** scanner অনুপস্থিত/ব্যর্থ হলে attempt,
   backoff, পুনঃযাচাইয়ের নিয়ম নেই।
৫. `scanDetail` মুক্ত-পাঠ্য user view-তে যায় (তথ্য-ফাঁসের পথ);
   বাংলা/ইংরেজি যাচাই-চিহ্ন/অবস্থা-API আলাদা করে নেই।

## সিদ্ধান্ত
- **আসল চিহ্নই সিদ্ধান্ত:** declared type/MIME বিশ্বাস নয়; signature +
  গঠন (PNG IEND/লেজ, JPEG EOI, GIF trailer, WebP RIFF আকার, PDF
  %%EOF + `/JavaScript|/OpenAction|/Launch|/EmbeddedFile` নিষিদ্ধ,
  MP4 ftyp), text-এ UTF-8/control/script-নিষেধ, ZIP central
  directory (docx/xlsx/pptx আবশ্যিক অংশ, macro `vbaProject.bin`,
  বিপজ্জনক entry, traversal, encrypted, nested archive, bomb
  অনুপাত/সংখ্যা) ও EICAR test-signature। অজানা binary = আটকানো
  (fail-closed)।
- **ভুয়া clean নয়:** অন্তর্নির্মিত পরীক্ষা শুধু আটকাতে বা scanner-এর
  কাছে পাঠাতে পারে। `cleared` কেবল নামযুক্ত scanner-এর
  host-verified verdict-এ, scanned sha256 = বর্তমান hash হলে।
  Scanner না থাকলে/ত্রুটি/timeout/unverified/hash-অমিল ⇒
  `unavailable` (আটকানো, retryable; backoff ৩০সে×২ⁿ, সর্বোচ্চ ৩
  auto-attempt, তারপর manual revalidate cooldown ৬০সে + cap ১০)।
- **আটকানো ফাইল:** infected/type-mismatch/active/corrupt একই hash-এ
  terminal — পুনঃযাচাই প্রত্যাখ্যান (scanner-shopping/laundering
  বন্ধ); সংশোধিত ফাইল নতুন upload। Bytes বদলালে পুরোনো clearance
  বাতিল, নতুন যাচাই। Download/preview/link প্রতিবার
  `assertUsable` gate (বর্তমান hashসহ) পার হতে হবে; সরাসরি ঠিকানা
  দিয়ে এড়ানো যাবে না — host-কে gate ডাকতেই হবে (wiring তালিকা)।
- **তথ্য-সীমা:** user view-তে status + reason-category + bn/en বার্তা
  মাত্র; storage key, scanner detail, threat নাম নয় (ops-only
  `opsInspect`)। Cross-tenant/private non-owner = missing-এর মতোই।
- **পর্দা/API মিল (৮৮):** তিন অবস্থা চলছে/ছাড়া/আটকানো + অজানা সৎ
  আটকানো; unavailable পর্দায় আটকানোই। Routes pure handler, actor
  সেশন থেকে, body থেকে কখনো নয়।
- **Migration:** `verification/migrations/0001` — jobs টেবিল,
  `UNIQUE(tenant,file,sha256)`, cleared ⇒ scanner+scanned_at+
  scanned_sha256=sha256 CHECK, tenant RLS FORCE। জীবন্ত PostgreSQL-এ
  চালানো হয়নি — স্থির পাঠই প্রমাণ।

## হুমকি ও উত্তর
| হুমকি | উত্তর |
|---|---|
| ধরন-ভান (exe→png, zip→docx) | signature+গঠন, mismatch terminal |
| Polyglot/লেজে script | terminator-পরবর্তী data + active marker আটকানো |
| Macro/বিপজ্জনক archive entry | central-directory যাচাই, encrypted/nested fail-closed |
| Scanner ব্যর্থে চুপচাপ ছাড়া | unavailable, gate বন্ধ, retry হিসাবসহ |
| Verdict laundering / scanner-shopping | terminal hash, revalidate প্রত্যাখ্যান |
| Bytes বদলে পুরোনো clearance | hash-বাঁধন, content_changed-এ unavailable (আসল bytes পুনরায় enqueue না হলে নয়) |
| সরাসরি ঠিকানায় ফাইল | assertUsable gate প্রতিবার (host wiring বাধ্যতামূলক) |
| আটকানো ফাইলের তথ্য ফাঁস | reason-category মাত্র, detail ops-only, tenant বিচ্ছিন্নতা |

## Coordinator অনুসরণীয় (এই ধাপে করা হয়নি)
Shared wiring-এ verification routes বসানো, OpenAPI, PROGRESS;
আসল AV scanner port + callback signature যাচাই; object-storage থেকে
bytes এনে `enqueue` ও প্রতিটি download/link-redemption-এ
`assertUsable`; বিদ্যমান `files.recordScanResult`-এর laundering পথ
বন্ধ করা (এই স্তর gate হলে তা অকার্যকর, তবু service স্তরেও বন্ধ
করা উচিত); migration ক্রমে বসানো ও জীবন্ত PG প্রমাণ।
