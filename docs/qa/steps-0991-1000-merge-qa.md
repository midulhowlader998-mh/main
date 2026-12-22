# ধাপ ৯৯১–১০০০ — merge QA (Coordinator)

শেষ দুটি module merge হয়েছে; এতে ধাপ ১–১০০০
code-level gated সম্পূর্ণ। অন্য স্ট্রিম সক্রিয় আছে কি
না প্রথমে যাচাই করা হয়েছে (৯৯১–১০০০-এর wiring আগে
থেকে ছিল না, PROGRESS-এ ৯৯০ পর্যন্তই ছিল, যৌথ ফাইলে
বাইরের লেখা নেই; module ফাইলের mtime/hash স্থির হওয়া
পর্যন্ত অপেক্ষা করে তারপর প্রতিটি মডিউলের নিজের
পরীক্ষা Coordinator নিজে চালিয়ে গণনা করেছেন)।
গ্রাহক ০, আয় ০, পাইলট ০। code-level pass মানেই
end-to-end প্রমাণ নয় — আটকানো তালিকা নিচে স্পষ্ট।

## মডিউল (গণনা + spec-মিল)

- **সাইট বিশ্লেষণ (৯৯১–৯৯৫):**
  `platform/site-analytics` — ২৬/২৬ পাস, ২০টি
  operation, migration-এ ৮ টেবিল RLS ও down।
  সংগ্রহ-পোর্ট অসংযুক্ত হলে ঘটনা গৃহীত হয় না এবং
  সারসংক্ষেপ/পৃষ্ঠা/লক্ষ্য/রপ্তানিতে সংখ্যা `null` ও
  `dataStatus: "unavailable"` — ভুয়া
  visitor/view/conversion বানানো হয় না; সম্মতি ছাড়া
  অনুসরণ নয়, প্রাপ্তবয়স্ক নিশ্চয়তা ছাড়া সম্মতিও নয়,
  ছোট দলে k=৫ suppression, রোবটের দেখা মানুষের
  গণনায় ঢোকে না, কাঁচা IP/email/phone সংরক্ষণ হয় না।
- **সাইট রপ্তানি (৯৯৬–১০০০):**
  `platform/site-export` — ৩৪/৩৪ পাস (অডিট-সংশোধন
  পরীক্ষা ফাইলসহ), ১২টি operation, migration-এ
  ৫ টেবিল RLS ও down। শারীরিক দোকান, হোটেল, ভ্রমণ,
  রেস্তোরাঁ ও রিয়েল-এস্টেট সাইট রপ্তানি হয়; বাদ শুধু
  ডেটিং, জুয়া/বাজি, নিষিদ্ধ পণ্য/সেবা ও শিশু-ক্ষতিকর
  (`SITE_KIND_EXCLUDED`)। পাসওয়ার্ড হ্যাশ, গোপন চাবি,
  টোকেন ও অন্য ব্যবহারকারীর ব্যক্তিগত তথ্য প্যাকেজে
  যায় না; সাইট-যাচাই/সংগ্রাহক/সংরক্ষণ পোর্ট অসংযুক্ত
  হলে সৎ pending/503 — ভুয়া প্যাকেজ বা ভুয়া নামানোর
  লিংক নয়; টোকেন একবারের ও শুধু হ্যাশ আকারে।

মোট মডিউল পরীক্ষা ২৬+৩৪ = ৬০/৬০ পাস, মোট ৩২টি
operation।

## Merge-এর আগে অডিট-ফাঁস ও digital-only যাচাই

- সাইট বিশ্লেষণের `auditLog` ও `stats` নিজের
  ভাড়াটে+সাইটের সারিতেই ছাঁকা এবং `privacy.review`
  অনুমতি ছাড়া মেলে না; সাইট রপ্তানির `auditTrail` ও
  `stats` নিজের ভাড়াটের সারিতে ছাঁকা — কর্মী হলেও
  অন্য ভাড়াটের সারি নয়। দুটোই Coordinator নিজে পড়ে
  যাচাই করেছেন, cross-tenant leak পাওয়া যায়নি,
  সংশোধন লাগেনি।
- **digital-only বাধা:** দুই মডিউলের কোথাও শারীরিক
  পণ্য/দোকান আটকানোর নিয়ম নেই বলে খুঁজে যাচাই করা
  হয়েছে; শারীরিক দোকানের সাইট রপ্তানির অনুরোধ আসল
  HTTP-তে গৃহীত ও সৎ pending প্রমাণিত (নিচে), ডেটিং
  `SITE_KIND_EXCLUDED`। ডেটিং ও জুয়া/বাজি বাদই থাকে।

## Wiring

- নতুন `apps/api/src/server/wiring-steps-0991-1000.js`
  (আগের চক্রের ধাঁচে): সাইট বিশ্লেষণ ২০, সাইট রপ্তানি
  ১২ = ৩২টি operation, প্রতিটি ঠিক একবার, সবই
  `tenant.resource.read` (নতুন RBAC code নয়); মডিউল
  নাম platform, catalog ৪৯-ই থাকে। Router
  ৩৭৭২ → ৩৮০৪। জীবন্ত পৃষ্ঠের সঙ্গে ও ভিতরে হুবহু,
  parameter-pattern ও literal/parameter overlap
  সংঘর্ষ তিনটিই গণনা করে শূন্য — কোনো উপসর্গ লাগেনি,
  পুরোনো surface অক্ষত। DELETE ৪টি (বিশ্লেষণে
  সদস্য/লক্ষ্য/তথ্য সরানো, রপ্তানিতে প্রত্যাহার)।
- ভূমিকা tenant membership থেকে ও বয়সের শ্রেণি
  child-safety store থেকে প্রতি অনুরোধে
  (adult/minor/unknown ও child/teen/adult/unknown),
  অজানা বয়স প্রাপ্তবয়স্ক প্রমাণ নয়। মালিক/পরিচালক
  দুই মডিউলেই tenant_admin; বিশ্লেষণে বাকিরা member
  (সাইটের ভূমিকা শুধু সাইটের সদস্যপদ থেকে), রপ্তানিতে
  বাকিরা readonly_member (তালিকা/পড়া মাত্র)। staff
  grant নিজে-নিবন্ধিত/নিজে-দাবি করা পরিচয় হিসাবে
  বাঁধা নয় = denied — কোনো tenant ব্যবহারকারী staff,
  super_admin, qa, verifier, support, ops_observer বা
  security_reviewer নন। মুখের কথায়
  visitor/view/conversion/consent/verified/ready/
  download/কর্মী দাবি হয় না।
- বাঁধা বনাম আটকানো সৎ: দুই মডিউলের কোনোটিতেই audit
  sink port নেই (অভ্যন্তরীণ append-only audit,
  `auditChain: false` ঘোষিত); বিশ্লেষণের মালিকানা ও
  সংগ্রহ port বাঁধা নয় (`OWNERSHIP_UNKNOWN`
  fail-closed, সংখ্যা null/unavailable, ঘটনা
  `COLLECTION_UNAVAILABLE`), রপ্তানির সাইট-যাচাই,
  সংগ্রাহক ও সংরক্ষণ port বাঁধা নয়
  (`SITE_DIRECTORY_UNBOUND` ৫০৩; সাইট বাঁধা থাকলেও
  সংগ্রাহক/সংরক্ষণ ছাড়া রপ্তানি pending,
  `pendingReason: "port_unbound"`, নামানোর লিংক/টোকেন
  তৈরি হয় না)।

## গোনা ফল

- Merge regression আসল HTTP-তে ২/২
  (`steps-0991-1000-merge.test.js`): ৩২টি route ঠিক
  একবার ও gate মিল, বেনামি ৪০১, portsBound সৎ,
  DELETE ৪টি; শৃঙ্খল — বিশ্লেষণে সাইট বসানো
  `OWNERSHIP_UNKNOWN` ৫০৩, service-এ মালিকানা port
  বীজ-বসিয়ে (পরে সরিয়ে) মালিক বসা, সারসংক্ষেপে
  `dataStatus: "unavailable"` ও views/visitors null,
  পৃষ্ঠা/লক্ষ্য/রপ্তানিতেও unavailable ও report null,
  সম্মতির পরও ঘটনা `COLLECTION_UNAVAILABLE` ৫০৩,
  অসদস্যের কাছে সারসংক্ষেপ/audit/stats ৪০৪, মালিকের
  audit/stats নিজের ভাড়াটে+সাইটের; রপ্তানিতে অনুরোধ
  `SITE_DIRECTORY_UNBOUND` ৫০৩, শুধু সাইট-যাচাই port
  বীজ-বসিয়ে **শারীরিক দোকানের সাইট রপ্তানির অনুরোধ
  ২০২ গৃহীত ও সৎ pending (`pendingReason:
  "port_unbound"`, downloadAvailable false, checksum
  null)**, process blocked port_unbound, নামানো
  `EXPORT_NOT_READY` ৪০৯ ও উত্তরে টোকেন/লিংক নেই,
  ডেটিং `SITE_KIND_EXCLUDED` ৪০৩, readonly সদস্য
  তালিকা দেখতে পারে কিন্তু চাইতে পারে না, audit/stats
  সদস্যের কাছে বাতিল ও মালিকের কাছে নিজের ভাড়াটের
  (মোট ১)।
- pg-proof পুনঃগণনা: scope ২২২ → ২২৪ (২২৩ মডিউল
  scope + platform; নতুন platform-site-analytics,
  platform-site-export), migration ৩০৪ → ৩০৬,
  প্রতিটির down আছে (disk থেকে গণনা; আসল PostgreSQL
  প্রয়োগ প্রমাণিত নয়, `DATABASE_URL` ছাড়া live
  proof pending বলেই থামে)। আগের ৩৪টি merge test-এর
  router গণনা ও pg-proof পরীক্ষার scope গণনা নতুন
  গোনা মানে হালনাগাদ — কোনো পরীক্ষা দুর্বল করা হয়নি।
- Syntax ২২৩৮/২২৩৮, OpenAPI ৩৮০৪ operation (৬৬৯
  আসল schema, ৩১৩৫ envelope-only), ৩৩৭০ path, ৪৯
  মডিউল, drift নেই; পুরো রিপো ৭৭৬৬/৭৭৬৬ পাস,
  ব্যর্থ ০, typecheck ত্রুটি ০। ধাপ ১–১০০০
  code-level gated সম্পূর্ণ।

## আটকানো (সৎ)

আসল PostgreSQL migration/RLS ও জীবন্ত pg-proof,
মেইল/SMS/push সরবরাহকারী, লাইসেন্সধারী
merchant/payment/payout/escrow, KYC ও বয়স যাচাই,
object storage ও ফাইল scanner, DNS/TLS ও আসল যন্ত্রে
WebAuthn, super-admin/staff grant, বিশ্লেষণের আসল
সংগ্রহ-উৎস ও মালিকানা যাচাই, রপ্তানির আসল সাইট
তালিকা/সংগ্রাহক/সংরক্ষণ, ওয়েব/মোবাইল পর্দা আসল
যন্ত্রে, স্থায়ী সংগ্রহ। কোনোটিই পাস বলে চালানো
হয়নি। গ্রাহক ০, আয় ০, পাইলট ০।
