# ধাপ ১১৬–১৪০ Coordinator merge QA

তারিখ: ২০২৬-১২-২১। পরিধি: ওয়েবহুক যাচাই (১১৬–১২০), ফেরত
(১২১–১২৫), পেআউট (১২৬–১৩০), কর হিসাব (১৩১–১৩৫), অনুসন্ধান
কাঠামো (১৩৬–১৪০) — পাঁচ বিষয়ের shared wiring, OpenAPI, PROGRESS।
Push করা হয়নি। গ্রাহক ০, আয় ০, পাইলট ০, মার্চেন্ট ০।

## মডিউল পরীক্ষা (Coordinator নিজে চালিয়ে গোনা)

| বিষয় | ফল |
|---|---|
| ওয়েবহুক | ৩৩/৩৩ |
| ফেরত | ২১/২১ |
| পেআউট | ২৩/২৩ |
| কর | ২০/২০ |
| অনুসন্ধান core | ২৬/২৬ |
| মোট | ১২৩/১২৩, ব্যর্থ ০ |

## Wiring সিদ্ধান্ত

- ২৬টি নতুন route, প্রতিটি ঠিক একবার, বিদ্যমান RBAC catalog gate-এ
  (নতুন code যোগ হয়নি): ওয়েবহুক ৪ (`POST
  /api/v1/webhooks/payments/:provider` public:signature-verified,
  admin তালিকা/বিস্তারিত `platform.payment.read`, reprocess
  `platform.payment.operate`), ফেরত ৪ (`tenant.billing.write/read`,
  admin `platform.billing.refund`), পেআউট ১৩ (`tenant.wallet.read/
  write`, admin `platform.wallet.operate`), কর ৩ (নিয়ম
  `platform.billing.plan.manage`, preview `tenant.billing.read` +
  মডিউলে owner-only), অনুসন্ধান ২ (`authenticated`, reindex
  `platform.system.configure`)। Route বিদ্যমান payments/billing/
  search মডিউল নামে — ভুয়া catalog entry নেই। সংঘর্ষ পরীক্ষা:
  পুরনো `POST /api/v1/billing/refunds`, `POST /api/v1/search`,
  wallet/earning/creator payout পথ অক্ষত; নতুন পথগুলো আলাদা
  method/segment।
- কাঁচা দেহ ওয়েবহুক: `router.js`-এ `rawBody` পতাকা শুধু
  `public:signature-verified` route-এ অনুমোদিত (নইলে boot-এই
  TypeError), `registry.js` পতাকা পৌঁছে দেয়, `app.js` JSON
  parse/content-type গেট ছাড়া হুবহু বাইট handler-কে দেয়, সীমা
  ২৫৬KiB (মডিউলের cap)। হার-সীমা strict bucket-এ
  `/api/v1/webhooks/payments/:provider` যোগ।
- Actor সব জায়গায় সেশন + membership পুনঃপাঠ থেকে; body/query-র
  actor/tenant/role/অঙ্ক কখনো পড়া হয় না। ফেরতের কার্ড/গোপন ক্ষেত্র
  allowlist-এর আগেই পুরো body scan-এ প্রত্যাখ্যান; কর preview-তে
  ক্লায়েন্ট কর-ক্ষেত্র মডিউলেই প্রত্যাখ্যান (বাদ দেওয়া নয়)।

## Port বাঁধন — বাঁধা ও সৎ আটকানো

- বাঁধা (আসল, একই store): ওয়েবহুক `attemptPort` → payment-adapter
  attempt store (find + transition, ঘটনা লগসহ); ফেরত
  `invoicePort` → পুরনো billing চালান (পরিশোধিত অঙ্ক/মুদ্রা/
  পরিশোধক সার্ভার থেকে, provider ক্ষেত্র সৎ null)।
- আটকানো সৎ: ওয়েবহুক সরবরাহকারী/গোপন চাবি (মার্চেন্ট ০, অজানা
  সরবরাহকারী ৪০৪), ledger/invoice মীমাংসা port
  (settlement_pending ৫০২, ভুয়া পরিশোধ নয়); ফেরত মার্চেন্ট
  adapter + ledger/entitlement port
  (`approved_awaiting_provider`); কর tenant-profile port (ভাড়াটে
  রেকর্ডে দেশ/অঞ্চল নেই — preview ৫০৩, কোনো হার বসানো হয়নি,
  চালানের tax port-ও তাই আটকানো); অনুসন্ধান `sourcePort`
  (reindex ৫০৩, সূচি অক্ষত) ও বিষয়বস্তু মডিউল থেকে enqueue
  (core সূচি host-পথে খাওয়ানো, এখন সৎ খালি)।
- পেআউট একটাই hold পথ: এই মডিউলের reservation-ই সৃষ্টিকর্তা
  আয়ের পেআউটের আটক; wallet `requestPayout` শুধু ওয়ালেট
  ব্যালেন্সের। দ্বৈত আটক ঠেকাতে ledger/destination port ওয়ালেট
  entry-তে বাঁধা হয়নি — entry-স্তরের আয় খতিয়ান ও destination
  সংস্করণ না থাকায় default port null ফেরত দেয় (ব্যালেন্স/আবেদন
  ৪০৪ `PAYOUT_NOT_FOUND`, কোনো reservation তৈরি হয় না),
  লাইসেন্সপ্রাপ্ত সরবরাহকারী ০, `paid` অসম্ভব। সিদ্ধান্ত
  `wiring-steps-0126-0130.js` ও `wiring.js` header-এ নথিভুক্ত;
  host আসল port দিলে `payoutDeps.ledger/destinations` দিয়ে বসে।

## আসল HTTP smoke (merge regression ৩/৩)

`apps/api/src/server/tests/steps-0116-0140-merge.test.js`:
route তালিকা ২৬টি ঠিক একবার + gate, বেনামি ৪০১ (ওয়েবহুক receiver
public, অজানা সরবরাহকারী ৪০৪), সৎ default পতাকা; কাঁচা দেহ —
অদ্ভুত ফাঁক/unicode-escapeসহ হুবহু বাইটে স্বাক্ষর ও text/plain
content-type-এ held_unmatched ২০২, পুনঃপাঠে একই রেকর্ড, বদলানো
দেহে পুরোনো স্বাক্ষর ৪০০ `SIGNATURE_INVALID`, স্বাক্ষর-মেলা বিকৃত
JSON ৪০০ `MALFORMED_BODY` (আগাম INVALID_JSON নয়); ফেরত অনুপস্থিত
চালান ৪০৪, কার্ড ক্ষেত্র ৪০০, তালিকা সৎ খালি, সদস্যের approve
৪০৩; পেআউট ব্যালেন্স ৪০৪, নিজের তালিকা/অ্যাডমিন সারি সৎ খালি,
provider configured=false, সদস্যের সারি ৪০৩; কর নিয়ম সৎ খালি,
preview ৫০৩, ক্লায়েন্ট কর ৪২২, সদস্য preview ৪০৩; অনুসন্ধান সৎ
খালি, বাদ-ধরন ৪০০, reindex ৫০৩/৪০৩, host enqueue-এর পর বাংলা
"গণিত" প্রশ্নে ইংরেজি কোর্স ১টি মিল; ওয়েবহুক admin তালিকা সৎ
খালি, সদস্য ৪০৩।

## গোনা ফল

- OpenAPI পুনরুৎপাদন: ১০৯২ operation (৬০৩ আসল schema, ৪৮৯
  envelope-only), ৯৪৩ path, ৪১ মডিউল, ১৯ part, `openapi:check`
  drift নেই। Documented গণনা পরীক্ষা ৫৭৭ → ৬০৩ হালনাগাদ
  (+২৬ নতুন)।
- পুরো রিপো `npm test`: ২৯০৫/২৯০৫ পাস, ব্যর্থ ০ (প্রথম চালানোয়
  OpenAPI গণনা ২টি ব্যর্থ ছিল, হালনাগাদের পর পুনঃচালানোয় পাস)।
- `npm run typecheck`: ত্রুটি ০।
- PROGRESS হালনাগাদ: ১১৬–১৪০ কোড-স্তর পাস সারি + গোনা প্রমাণ,
  পরের ধাপ ১৪১–১৬৫ (হার সীমা, পর্যবেক্ষণ, ব্যাকআপ, পুনরুদ্ধার
  মহড়া, ত্রুটি বার্তা)।

## প্রমাণিত নয় (আটকানো, পাস বলে চালানো হয়নি)

আসল মার্চেন্ট/লাইসেন্সপ্রাপ্ত সরবরাহকারী ও গোপন চাবি, হিসাব
খতিয়ান double-entry ও mark-paid/recordRefund/entitlement,
entry-স্তরের আয় খতিয়ান ও destination সংস্করণ, tenant-profile
দেশ/অঞ্চল ও আসল কর নিয়মের উৎস নথি, বিষয়বস্তু থেকে অনুসন্ধান
enqueue ও আসল sourcePort, পাঁচ migration-এর জীবন্ত PostgreSQL
প্রয়োগ ও RLS প্রমাণ, ব্রাউজার/মোবাইল পর্দা যাচাই।
