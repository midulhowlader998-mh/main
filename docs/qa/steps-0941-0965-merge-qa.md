# ধাপ ৯৪১–৯৬৫ — merge QA (Coordinator)

পাঁচটি module merge হয়েছে। অন্য স্ট্রিম সক্রিয় আছে কি না
প্রথমে যাচাই করা হয়েছে (৯৪১–৯৬৫-এর wiring আগে থেকে ছিল
না, PROGRESS-এ ৯৪০ পর্যন্তই ছিল, যৌথ ফাইলে বাইরের লেখা
নেই), তারপর প্রতিটি মডিউলের নিজের পরীক্ষা Coordinator নিজে
চালিয়ে গণনা করেছেন। গ্রাহক ০, আয় ০, পাইলট ০।

## মডিউল (গণনা + spec-মিল)

- **হেল্পডেস্ক (৯৪১–৯৪৫):** `platform/helpdesk` —
  ২৬/২৬ পাস, ২১টি operation। বিজ্ঞপ্তি/ফাইল/সদস্যপদ
  port অসংযুক্ত থাকলে বিজ্ঞপ্তি `not_sent`, সংযুক্তি
  `not_verified` ও নামানো আটকানো,
  `assigneeMembershipProven: false`, `slaClaim: false`।
- **হালকা CRM (৯৪৬–৯৫০):** `platform/crm-light` —
  ২৬/২৬ পাস, ২৭টি operation। বিজ্ঞপ্তি port অসংযুক্ত
  থাকলে বার্তা ও স্মরণ `not_sent`; সম্মতি ছাড়া
  ইমেইল/ফোন নয়, কাঁচা মান সংরক্ষিতই হয় না (আড়াল
  করা রূপ), গণবার্তার পথই নেই।
- **নিলাম (৯৫১–৯৫৫):** `platform/auction` —
  ৩৩/৩৩ পাস, ২২টি operation। শারীরিক+ডিজিটাল দুটোই
  (Midul-এর সংশোধন: digital-only বাধা নয়);
  moderation port অসংযুক্ত থাকলে
  `pending_moderation`, escrow অসংযুক্ত থাকলে দর
  `pending_escrow`, `held: false`, সর্বোচ্চ দরে গোনা
  হয় না; payment অসংযুক্ত থাকলে বিজয়ীর পরিশোধ
  pending, `paid: false`, `handoverVerified: false`।
- **অলাভজনক অনুদান (৯৫৬–৯৬০):**
  `platform/nonprofit-donation` — ৩১/৩১ পাস, ২৭টি
  operation। যাচাই port অসংযুক্ত থাকলে প্রতিষ্ঠান
  `pending_verification`, উদ্দেশ্য প্রকাশ/অনুদান
  বন্ধ; payment অসংযুক্ত থাকলে অনুদান
  `pending_payment`, `paid: false`, রসিদ নম্বর নেই,
  প্রকাশিত মোটে যোগ হয় না, `fundsDelivered: false`।
- **SaaS পণ্য পৃষ্ঠা (৯৬১–৯৬৫):**
  `platform/saas-product-page` — ২৩/২৩ পাস, ১৮টি
  operation। মূল্য হাতে লেখা যায় না (মূল্যের ক্ষেত্রই
  নেই); billing port অসংযুক্ত থাকলে মূল্য pending,
  লেবেল `null`, প্রকাশ `publish_pending`, জনসমক্ষে
  নয়, `checkoutStatus: not_started`।

মোট মডিউল পরীক্ষা ২৬+২৬+৩৩+৩১+২৩ = ১৩৯/১৩৯ পাস,
মোট ১১৫টি operation।

## Merge-এর আগে অডিট-ফাঁস যাচাই

পাঁচ মডিউলেরই `auditTrail` ও `stats` নিজের ভাড়াটের
সারিতে ছাঁকা — অন্য ভাড়াটের অডিট সারি বা সংখ্যা
কোথাও যায় না, সংশোধন লাগেনি। কোনো পরীক্ষা দুর্বল
করা হয়নি।

## Wiring

- নতুন `apps/api/src/server/wiring-steps-0941-0965.js`
  (আগের চক্রের ধাঁচে): হেল্পডেস্ক ২১, CRM ২৭,
  নিলাম ২২, অনুদান ২৭, SaaS পৃষ্ঠা ১৮ = ১১৫টি
  operation, প্রতিটি ঠিক একবার, সবই বিদ্যমান catalog
  gate `tenant.resource.read`-এ — নতুন RBAC code
  ছাড়া (gate প্রয়োজনীয়, যথেষ্ট নয় — প্রতিটি
  মডিউল নিজের ভূমিকা-ছক আবার যাচাই করে)। মডিউল নাম
  platform (ভুয়া নাম নেই), catalog ৪৯-ই থাকে। Router
  ৩৫৭১ → ৩৬৮৬। এই চক্রে DELETE ০টি।
- সংঘর্ষ (route): জীবন্ত পৃষ্ঠের সঙ্গে হুবহু,
  parameter-pattern ও literal/parameter overlap —
  তিনটিই গণনা করে শূন্য, কোনো পরিবারে উপসর্গ
  লাগেনি, পুরোনো surface অক্ষত। ভিতরেও হুবহু,
  pattern ও literal/parameter overlap তিনটিই শূন্য।
- ভূমিকা tenant membership থেকে ও বয়সের শ্রেণি
  child-safety store থেকে প্রতি অনুরোধে
  (adult/minor/unknown ও child/teen/adult/unknown);
  অজানা বয়স প্রাপ্তবয়স্ক প্রমাণ নয় — নিলাম/অনুদানের
  প্রাপ্তবয়স্ক ঘোষণা ও শিশু-নির্দেশিত বিষয়ের
  শিশু-সুরক্ষা নিয়ম তবু লাগে। মালিক/পরিচালক
  হেল্পডেস্কে queue_admin, manager/teacher agent,
  বাকিরা member (observer বসানো হয় না); CRM-এ
  মালিক/পরিচালক team_lead, manager/teacher
  sales_member, বাকিরা observer (data_admin বসানো
  হয় না); নিলাম/অনুদানে মালিক/পরিচালক tenant_admin,
  বাকিরা member (editor বসানো হয় না); SaaS পৃষ্ঠায়
  মালিক/পরিচালক tenant_admin, বাকিরা viewer (editor/
  billing_admin বসানো হয় না)। staff grant
  নিজে-নিবন্ধিত/নিজে-দাবি করা পরিচয় হিসাবে বাঁধা
  নয় = denied: কোনো tenant ব্যবহারকারী super_admin,
  staff, qa বা verifier নন — CRM-এর audit/stats
  (super_admin-মাত্র) সবার কাছে বাতিল, বাকি
  audit/stats নিজের ভাড়াটেরই ও ভূমিকা-ছকে আটকানো।
  নিজের পৃষ্ঠা নিজে প্রকাশ হয় না (`SELF_PUBLISH`)।
  মুখের কথায় sent/verified/paid/held/প্রকাশিত/মূল্য/
  কর্মী দাবি হয় না।
- Audit: পাঁচ মডিউলের কোনোটিতেই audit sink port নেই
  (প্রতিটির অভ্যন্তরীণ append-only audit), তাই
  `auditChain:false` সৎভাবে ঘোষিত।
- সৎ আটকানো port: হেল্পডেস্কের বিজ্ঞপ্তি/ফাইল/
  সদস্যপদ বাঁধা নয় (`not_sent`, `not_verified`);
  CRM-এর বিজ্ঞপ্তি বাঁধা নয় (`not_sent`); নিলামের
  moderation/escrow/payment বাঁধা নয়
  (`pending_moderation`, `pending_escrow`,
  `held: false`, `paid: false`); অনুদানের যাচাই/
  payment বাঁধা নয় (`pending_verification`,
  `pending_payment`, `paid: false`,
  `fundsDelivered: false`); SaaS-এর billing/publish
  বাঁধা নয় (মূল্য pending, লেবেল `null`,
  `publish_pending`)।

## গোনা ফল

- Merge regression আসল HTTP-তে ২/২
  (`steps-0941-0965-merge.test.js`): ১১৫টি route ঠিক
  একবার ও gate মিল, বেনামি ৪০১, portsBound সৎ,
  DELETE ০টি; শৃঙ্খল — হেল্পডেস্কে সদস্যের সারি
  বাতিল, queue_admin-এর সারি, সদস্যের টিকিট
  `not_sent`, ভূমিকার দাবি `FORBIDDEN_FIELD`,
  manager agent হয়ে জবাব, অন্য সদস্যের কাছে টিকিট
  ৪০৪, audit/stats সদস্যের কাছে বাতিল ও
  queue_admin-এর কাছে নিজের ভাড়াটের; CRM-এ
  সম্মত যোগাযোগ (কাঁচা ইমেইল ফেরত নয়), observer
  সদস্যের লেখা বাতিল, বার্তা
  `not_sent/port_unbound`, audit/stats সবার কাছে
  বাতিল; নিলামে শারীরিক পণ্য
  `pending_moderation/pending_port_unbound`, অন্য
  সদস্যের কাছে ৪০৪, বীজ-খোলা (service-এ বীজ, port
  tenant wiring-এ বাঁধা নয়) নিলামে দর
  `pending_escrow`, `held: false`, সর্বোচ্চ দর
  `null`, audit/stats সদস্যের কাছে বাতিল; অনুদানে
  প্রতিষ্ঠান `pending_verification`, যাচাই
  `pending_port_unbound`, অযাচাইকৃত উদ্দেশ্য প্রকাশ
  `ORG_NOT_VERIFIED`, বীজ-যাচাইকৃত+প্রকাশিত
  উদ্দেশ্যে অনুদান `pending_payment`, `paid: false`,
  রসিদ `null`, `fundsDelivered: false`, audit/stats
  সদস্যের কাছে বাতিল; SaaS পৃষ্ঠায় viewer-এর তৈরি
  বাতিল, মূল্য ক্ষেত্র `FORBIDDEN_FIELD`, খসড়ায়
  মূল্য pending ও লেবেল `null`, নিজের প্রকাশ
  `SELF_PUBLISH`, দ্বিতীয় অ্যাডমিনের প্রকাশ
  `publish_pending`, viewer-এর কাছে প্রকাশিত পৃষ্ঠা
  ৪০৪, audit/stats viewer-এর কাছে বাতিল।
- pg-proof পুনঃগণনা: scope ২১২ → ২১৭ (২১৬ মডিউল
  scope + platform; নতুন platform-helpdesk,
  platform-crm-light, platform-auction,
  platform-nonprofit-donation,
  platform-saas-product-page), migration ২৯৪ → ২৯৯,
  প্রতিটির down আছে (disk থেকে গণনা; আসল PostgreSQL
  প্রয়োগ প্রমাণিত নয়, `DATABASE_URL` ছাড়া live
  proof pending বলেই থামে)। আগের ৩২টি merge test-এর
  router গণনা ও pg-proof পরীক্ষার scope গণনা নতুন
  গোনা মানে হালনাগাদ — কোনো পরীক্ষা দুর্বল করা
  হয়নি।
- Syntax ২১৮৪/২১৮৪, OpenAPI ৩৬৮৬ operation (৬৬৯
  আসল schema, ৩০১৭ envelope-only), ৩২৬৯ path, ৪৯
  মডিউল, drift নেই; পুরো রিপো ৭৫৭৩/৭৫৭৩ পাস,
  ব্যর্থ ০, typecheck ত্রুটি ০।

## আটকানো (সৎ)

আসল PostgreSQL migration/RLS ও জীবন্ত pg-proof,
হেল্পডেস্কের আসল বিজ্ঞপ্তি/ফাইল যাচাই/সদস্যপদ
যাচাই, CRM-এর আসল বার্তা/স্মরণ পাঠানো, নিলামের আসল
moderation/escrow জামানত/payment ও হস্তান্তর যাচাই,
অনুদানের আসল যাচাই/payment ও settlement (প্রতিষ্ঠানে
পৌঁছানো), SaaS-এর আসল বিলিং মূল্য/প্রকাশ ও checkout/
নিবন্ধন, super-admin/staff grant, ওয়েব/মোবাইল পর্দা
আসল যন্ত্রে, স্থায়ী সংগ্রহ। কোনোটিই পাস বলে চালানো
হয়নি। গ্রাহক ০, আয় ০, পাইলট ০।
