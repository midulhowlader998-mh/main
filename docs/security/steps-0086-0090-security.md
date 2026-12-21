# ধাপ ৮৬–৯০ — ফাইল যাচাই: Security যাচাই

## আক্রমণ-চেষ্টা ও ফল (সব পরীক্ষায় গোনা)
| চেষ্টা | ফল |
|---|---|
| exe/html/svg/script নাম বদলে png/txt | আটকানো (`active_content`) |
| PNG header + লেজে script (polyglot) | আটকানো (trailing/active) |
| Bare ZIP docx সেজে; macro/dangerous/nested/encrypted/traversal/bomb ZIP | আটকানো, প্রতিটির আলাদা reason |
| PDF `/OpenAction` সক্রিয় বিষয় | আটকানো |
| Scanner অনুপস্থিত/ত্রুটি/timeout-এ ছাড়া পাওয়া | নয় — `unavailable`, gate ৪০৩ |
| Unverified বা অন্য hash-এর clean verdict | নয় — retryable unavailable |
| Infected-এর পর দ্বিতীয় scanner/revalidate দিয়ে laundering | প্রত্যাখ্যান, একই hash terminal |
| Cleared-এর পর bytes বদলে পুরোনো ছাড়া ব্যবহার | hash-অমিলে unavailable, আসল bytes পুনরায় enqueue ছাড়া নয় |
| যাচাই চলাকালে সরাসরি download-gate | ৪০৩ `FILE_NOT_VERIFIED` |
| অন্য tenant/private non-owner অবস্থা দেখা | ৪০৪, অস্তিত্ব ফাঁস নয় |
| Body-তে actor বদলে owner সাজা | উপেক্ষিত, সেশন actor-ই সত্য (৪০৪) |
| আটকানো ফাইলের threat detail/storage key ফাঁস | user view-তে নেই; detail ops-only |
| Revalidate spam | cooldown ৬০সে + cap ১০ + owner/admin মাত্র |
| বড় ফাইলে marker-scan CPU DoS | native `Buffer.indexOf` (naive scan নয়) |

## অবশিষ্ট ঝুঁকি (সৎ)
- আসল AV scanner এখনো wired নয়: ততদিন কোনো ফাইলই cleared হবে না
  (fail-closed) — এটি নিরাপত্তা-সঠিক, কিন্তু পণ্য-প্রবাহ Coordinator
  wiring ছাড়া অসম্পূর্ণ।
- বিদ্যমান `files.recordScanResult`-এ infected→clean laundering পথ
  এখনো আছে; এই স্তরের gate সব download/link পথে বসালে তা
  অকার্যকর, তবে service স্তরেও বন্ধ করা Coordinator-এর কাজ।
- In-memory store: bytes queued/unavailable অবস্থায় মেমরিতে থাকে;
  স্থায়ী queue/object-storage host-এর। Migration জীবন্ত PG-তে
  চালানো হয়নি।
- অন্তর্নির্মিত inspection antivirus নয়; EICAR ধরা শুধু পথ চলার
  প্রমাণ। Clean দাবি কেবল আসল scanner verdict-এ।

## রায়
এই বিষয়ের সীমানায় Security পাস: ধরন-ভান, gate এড়ানো, scanner
ব্যর্থে চুপচাপ ছাড়া, laundering ও তথ্য-ফাঁসের সব গোনা চেষ্টা
আটকানো। Wiring/scanner/PG প্রমাণ বাকি — তা ছাড়া "live সম্পন্ন"
দাবি নয়।
