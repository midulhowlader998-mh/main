# ধাপ ৯৬–১০০ — ব্যালেন্স: Security যাচাই

## আক্রমণ-চেষ্টা ও ফল (সব পরীক্ষায় চালানো)
| চেষ্টা | ফল |
|---|---|
| অন্য owner-এর wallet পড়া | 404 `BALANCE_NOT_FOUND` (missing-এর মতোই) |
| অন্য tenant থেকে পড়া | একই 404; অস্তিত্বের oracle নেই |
| অনুমতি ছাড়া পড়া | 403, ledger port ডাকাই হয় না (call-count প্রমাণ) |
| Reader দিয়ে verify/snapshot refresh | 403 (ops-only); verify উত্তরে অঙ্ক নেই, শুধু গণনা |
| সংরক্ষিত snapshot হাতে বদলে বেশি দেখানো | একই asOf-এ অমিল = mismatch, মান লুকানো, alert; ops refresh পুনঃহিসাব থেকে মেরামত করে alertসহ |
| ভবিষ্যৎ asOf snapshot (খতিয়ানের চেয়ে বেশি entry) | mismatch (entry শুধু বাড়ে) |
| Ledger-derived মান পুনঃহিসাবের চেয়ে বেশি | mismatch; ত্রুটি/alert-এ কোনো অঙ্ক নেই |
| ঋণাত্মক bucket / ভগ্নাংশ / শূন্য / unsafe অঙ্ক / মুদ্রা অমিল / duplicate entry / overflow | সব mismatch, কোনো মান দেখানো হয় না |
| লেনদেন চলাকালে torn read | সীমিত পুনঃচেষ্টা, তারপর `BALANCE_UNSTABLE`; অর্ধেক মান নয় |
| বিশাল খতিয়ান দিয়ে সম্পদ ক্ষয় | entry-cap (default ১,০০,০০০) service ও adapter paging দুই জায়গায়; ছাড়ালে সৎ 413 |
| Kill-switch চালু অবস্থায় পড়া | 503, port ডাকা হয় না |
| Body/query দিয়ে পরিচয় ভান (routes) | actor শুধু host-bound session থেকে; body/query পরিচয় পড়াই হয় না |

## সিদ্ধান্ত ও সীমা
- অনুমতি: `balance:read` (legacy `wallet:read` গ্রহণযোগ্য),
  ops: `balance:ops`/`wallet:ops`। RBAC-তে নতুন permission বসানো
  Coordinator-এর wiring কাজ। Adapter পথে ops-এর দুটোই লাগবে
  (`balance:ops` এই মডিউলের gate, `wallet:ops` ledger-এর নিজের
  যাচাই) — আসল WalletService probe-এ `balance:ops` একা 404 পেয়েছে,
  যা নিরাপদ দিকেই ব্যর্থ হয়।
- Tenant/owner যাচাইয়ের দায়িত্ব `LedgerBalancePort` বাস্তবায়নের
  (ledger দল); এই মডিউল চুক্তি পরীক্ষা করে double দিয়ে, আসল
  বাস্তবায়ন wiring-এর সময় যাচাই করতে হবে। Adapter পথে বিদ্যমান
  `WalletService`-এর নিজের owner/tenant যাচাইয়ের ওপর নির্ভর করা হয়।
- Snapshot টেবিলে tenant RLS FORCE + অঙ্ক ≥ 0 CHECK + total
  generated column; জীবন্ত PostgreSQL-এ চালানো হয়নি — স্থির পাঠই
  প্রমাণ, live প্রমাণ Coordinator-এর তালিকায়।
- Alert sink host-কে অডিট খাতায় বাঁধতে হবে; sink ব্যর্থ হলেও
  mismatch সফলতায় বদলায় না (পরীক্ষিত আচরণের অংশ)।
- Rate-limit/abuse নিয়ন্ত্রণ shared server স্তরের; এই মডিউলে
  oracle-বন্ধ নকশাই মূল প্রতিরোধ।

## ফল
উপরের সব চেষ্টা আটকানো — পরীক্ষা ১৫/১৫ পাস
(`balance/tests/balance.test.ts`)। খোলা পথ পাওয়া যায়নি এই স্তরে;
live wiring/PG/ব্রাউজার প্রমাণ বাকি বলে QA ডকে লেখা আছে।
