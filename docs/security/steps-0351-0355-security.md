# ধাপ ৩৫১–৩৫৫ — প্রতিষ্ঠান ড্যাশবোর্ড: Security যাচাই

গ্রাহক ০, আয় ০, পাইলট ০। অপব্যবহার-চেষ্টা
`tests/security.test.js`-এ বাস্তব service/route অনুরোধ দিয়ে
চালানো হয়েছে: ১৬টি পরীক্ষা, সব পাস (মোট স্যুট ৩৪/৩৪)।

## চেষ্টা ও ফল

- **অন্য প্রতিষ্ঠানের তথ্য**: একই tenant-এর অন্য প্রতিষ্ঠান
  চাইলে `404 NOT_FOUND`, কোনো তথ্য নয়; cross-tenant actor-ও
  `NOT_FOUND`। Snapshot/report অন্য প্রতিষ্ঠানে ফাঁস নয়।
- **Ops**: ops ভূমিকা ও `isOps` পতাকা — admin ভূমিকা দাবি করলেও
  সব endpoint-এ `403 FORBIDDEN`; ops কোনো tenant তথ্য পায় না।
- **অভিভাবক/শিক্ষার্থী/অন্য ভূমিকা**: `403`; লগইন ছাড়া `401`।
- **ক্ষমতা বাড়ানো**: payload/query-তে role/tenantId/isOps/
  classIds বসিয়ে অভিভাবকের admin হওয়ার চেষ্টা route স্তরে
  বাদ — `403`, data নেই। Institution-হীন admin মালিক-সমতুল্য
  নয় (`403`); মালিক কেবল নিজ tenant-এর ভেতরে।
- **শিক্ষকের পরিধি**: কেবল নিজের শ্রেণির সমষ্টি; প্রতিষ্ঠান-মোট,
  ভর্তি ইত্যাদি `not_in_scope` ও `null`; widget বদলাতে পারে না;
  অন্য প্রতিষ্ঠান `NOT_FOUND`; শিক্ষকের পাঠে snapshot তৈরি হয় না।
- **সমষ্টি থেকে ব্যক্তিগত ফল**: ছোট দল (১–৪) আড়াল + secondary
  suppression, বিয়োগে বের করা যায় না; একটিমাত্র ছোট শ্রেণিতে
  প্রতিষ্ঠান-ভাঙনও আড়াল (QA পরীক্ষায় যাচাই)।
- **ব্যক্তিগত শিশুর তথ্য ফাঁস**: source port individual ক্ষেত্র
  (`studentId`, নাম, নম্বর, ইমেইল, অভিভাবক) পাঠালে পুরো অংশ
  `source_contract_violation` বাতিল; উত্তরে ওই মানগুলো নেই
  (stringify করে যাচাই)। Schema-তেও ব্যক্তিগত কলাম নেই।
- **Audit**: অনুমোদিত পাঠ ও বাতিল দুটোই audit hook-এ; sink
  ব্যর্থ হলে পাঠ fail-closed `503`, তথ্য দেখানো হয় না।
- **Scope সীমা**: source port কেবল `{tenantId, institutionId}`
  পায় — actor-এর ব্যক্তিগত তথ্য নয়। Rate limit মিনিটে ১২০ পাঠ।

## আটকানো / বাকি ঝুঁকি

- RLS scoped policy ও migration আসল PostgreSQL-এ চালানো বাকি
  (Coordinator wiring); ততদিন DB-স্তরের বিচ্ছিন্নতা অপ্রমাণিত।
- Source port-এর নিজের tenant-scoping Coordinator-কে নিশ্চিত
  করতে হবে; এই মডিউল scope পাঠায় ও উত্তর যাচাই করে, কিন্তু
  port ভুল tenant-এর সমষ্টি ফেরালে তা ধরতে পারে না।
- Shared router wired নয় — live আক্রমণ-পৃষ্ঠ এখনো তৈরি হয়নি।
