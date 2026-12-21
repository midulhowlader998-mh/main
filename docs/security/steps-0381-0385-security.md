# ধাপ ৩৮১–৩৮৫ Security: ডিজিটাল দোকান

## চালানো অপব্যবহার-চেষ্টা (৯টি নিরাপত্তা পরীক্ষা, সব আটকানো)
- **ভুয়া দোকান/আত্ম-যাচাই:** বিক্রেতা নিজে নিজেকে verified করতে পারে না
  (`FORBIDDEN`); `can()` বিক্রেতাকে ক্ষমতা দিলেও স্পষ্ট guard
  `SELF_REVIEW_FORBIDDEN` আটকায় — যাচাই ও তালিকা-পর্যালোচনা দুটোতেই।
  যাচাই ছাড়া দোকান খোলে না, পণ্য প্রকাশ হয় না (সার্ভার-স্তরে)।
- **অন্যের দোকানের সেটিং বদল:** অন্য বিক্রেতার settings পড়া/বদল, শ্রেণি/
  তালিকা যোগ, pause, close — সব `NOT_FOUND` (অস্তিত্বও ফাঁস হয় না)।
- **শারীরিক পণ্য ঢোকানো:** weight/shipping/stock/courier/inventory ক্ষেত্র
  service ও HTTP দুই স্তরেই `PHYSICAL_GOODS_FORBIDDEN`; টেবিলে এমন কলামই
  নেই, kind-তালিকায় শারীরিক ধরন নেই — সীমা ভাঙার পথ মডেলেই বন্ধ।
- **Tenant বিচ্ছিন্নতা:** একই account id অন্য tenant-এ দোকান/তালিকা দেখে
  না, সেটিং বদলাতে পারে না, কিনতে পারে না — সব `NOT_FOUND`; একই slug
  অন্য tenant-এ বৈধ (বিচ্ছিন্নতা প্রমাণ)। Migration-এ প্রতি টেবিলে
  tenant_id, RLS enable+force, `app.tenant_id`-ভিত্তিক policy, যৌগিক FK।
- **ক্ষমতা বানানো:** `can()` default deny — unwired বসালে পর্যালোচক-ক্ষমতা
  কারো হয় না; body-র ownerId/tenantId/role পড়াই হয় না, actor কেবল host
  session থেকে।
- **গোপন ফাঁস:** প্রকাশ্য উত্তরে assetRef, owner id, পর্যালোচক, যাচাই-তথ্য
  নেই (পরীক্ষায় string-খোঁজে যাচাই); পর্দায় সব মান escape (XSS পরীক্ষা)।
- **টাকার সততা:** payment/entitlement port অবাঁধা থাকলে confirm 503,
  অভিপ্রায় `pending_payment`, অধিকার দেওয়া হয় না; বাঁধা থাকলে পরিমাণ/
  মুদ্রা হুবহু মিল ছাড়া সম্পন্ন নয়; অন্য ক্রেতার অভিপ্রায় confirm/cancel
  `NOT_FOUND`; নিজের পণ্য নিজে কেনা নিষিদ্ধ। বিক্রি/আয়/রেটিং ক্ষেত্র
  মডেলেই নেই (গ্রাহক ০, আয় ০, পাইলট ০)।
- **DB স্তরের বাঁধন:** খোলা দোকান মানেই verified বিক্রেতা (CHECK),
  পর্যালোচক ≠ বিক্রেতা (CHECK), completed মানেই payment_ref +
  entitlement_id দুটোই (CHECK), idempotency অনন্য-সূচক।

## আটকানো / বাকি
আসল PostgreSQL-এ RLS আচরণ চালিয়ে প্রমাণ হয়নি (migration লেখা, চলেনি);
routes wired নয়, তাই আসল session/RBAC-এর সঙ্গে মিলন Coordinator-এর
wiring-এর পর যাচাই লাগবে; আসল payment/entitlement port ও বিক্রেতা-যাচাই
সরবরাহকারী যুক্ত হয়নি। শিশু-সংক্রান্ত তথ্য এই মডিউলে নেই।
