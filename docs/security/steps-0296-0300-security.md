# ধাপ ২৯৬–৩০০ — বই: Security যাচাই

আক্রমণকারীর চোখে পরীক্ষা:
`apps/api/src/modules/books/book-catalog/tests/security.test.js` —
**১৪টি আক্রমণ-পরীক্ষা, ১৪টিই আটক, ০টি খোলা।**
সরাসরি service ও route handler ডেকে যাচাই করা হয়েছে, শুধু পর্দায়
লুকানো আছে কিনা তা নয়। গ্রাহক ০, আয় ০, পাইলট ০।

## আটকানো আক্রমণ (১৪)

1. অন্য প্রকাশকের বই সম্পাদনা/অধ্যায়/জমা/প্রত্যাহার/মালিকানা
   বদল — খসড়া অদৃশ্য বলে সব `NOT_FOUND`।
2. পাঠক/reviewer ভূমিকায় বই তৈরি বা প্রকাশ — `FORBIDDEN`;
   মালিক নিজে reviewer সেজে অনুমোদন — `SELF_REVIEW_FORBIDDEN`।
3. অন্য tenant-এর বই পড়া/বদল/প্রবেশ/audit — সব `NOT_FOUND`;
   তালিকা ও গণনায় অন্য tenant-এর সারি ০।
4. খসড়া/in_review বই পাঠকের কাছে অস্তিত্বসহ অদৃশ্য।
5. Entitlement ছাড়া paid বিষয়বস্তু: catalog উত্তরে `contentRef`
   নেই, ফাইল চাইলে `PAYMENT_REQUIRED`, প্রবেশ `pending_payment`-এই
   থাকে — ভুয়া paid কোনো পথে নয়।
6. Body-তে `paid`/`status`/`role`/`tenantId`/`readerCount`
   বসিয়ে পাশ কাটানো — route whitelist ফেলে দেয়।
7. শিশু নিরাপত্তা: `adults_only`/`guardian_required`/`minAge`
   session-দাবি ধরে সার্ভারে আটক; নমুনা অধ্যায়ও অনুপযুক্ত
   পাঠকের কাছে locked।
8. অধিকার-বিবৃতি ও licence নির্দেশ পাঠকের উত্তরে ও audit-এ
   কখনো নয়; শুধু মালিক/admin/reviewer দেখে।
9. Ops শুধু metadata পড়ে — বিষয়বস্তু নয়, বদল নয়, প্রবেশ নয়,
   ফাইল নয়।
10. Audit sink ব্যর্থ হলে পুরো বদল ফিরে যায়
    (`AUDIT_UNAVAILABLE`), আংশিক লেখা থাকে না।
11. লগইনহীন ও বিকৃত actor (ভুল tenant আকারসহ) বাতিল।
12. হার সীমা: actor-প্রতি ১২০ বদলের সীমা পেরোলে হলে
    `RATE_LIMITED` (429)।
13. মালিক নিজের বইয়ের প্রবেশ নিতে পারে না; মালিকানা বদলে
    কারণ বাধ্যতামূলক ও audit-এ লেখা থাকে।
14. প্রত্যাহারের পর reviewer-এর বিষয়বস্তু-প্রবেশও বন্ধ; পাঠক
    audit/review তালিকা পায় না।

এর বাইরে QA পরীক্ষায় যাচাই: ফাইল সরবরাহ port বাঁধা না থাকলে
`FILE_DELIVERY_BLOCKED` (কাঁচা `contentRef` লিংক হিসেবে যায় না,
URL বানানো হয় না), delivery audit-এ URL থাকে না, দ্বৈত
slug/ISBN ও ভুল ISBN checksum আটক, নমুনা-সীমা পেরোনো আটক।

## সৎ সীমা

এই যাচাই in-memory reference store ও pure route handler-এর ওপর;
আসল PostgreSQL RLS, session বাঁধা, entitlement (পেমেন্ট) port,
ফাইল সংরক্ষণ/signed URL-এর মেয়াদ ও ভাগ-করা-লিংক প্রতিরোধ,
বয়স-দাবির আসল উৎস — Coordinator/host বাঁধার পর আবার যাচাই
লাগবে। Migration-এ composite tenant FK ও forced RLS আছে, কিন্তু
আসল ডাটাবেসে চালানো হয়নি বলে live প্রমাণ দাবি করা হয়নি।
