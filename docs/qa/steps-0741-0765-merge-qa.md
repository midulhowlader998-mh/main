# ধাপ ৭৪১–৭৬৫ — merge QA (Coordinator)

পাঁচ টিমের কাজে নিজেদের ফাইলে সংঘর্ষ পাওয়া যায়নি, প্রতি
বিষয়ে একটাই সংস্করণ। অন্য স্ট্রিম সক্রিয় আছে কি না প্রথমে
যাচাই করা হয়েছে (PROGRESS ও যৌথ ফাইলের হ্যাশ স্থিতিশীল,
৭৪১–৭৬৫-এর wiring আগে থেকে ছিল না, বাইরের লেখা নেই),
তারপর প্রতিটি মডিউলের নিজের পরীক্ষা Coordinator নিজে
চালিয়ে গণনা করেছেন। গ্রাহক ০, আয় ০, পাইলট ০।

## মডিউল (গণনা + spec-মিল)
- **ভূমিকা যাচাই (৭৪১–৭৪৫):**
  `developer/role-verification` — ৩৪/৩৪ পাস, ১১টি
  operation। কর্তৃপক্ষ পোর্ট অসংযুক্ত থাকলে সিদ্ধান্ত সৎ
  ৫০৩ ও যাচাই সবসময় অনুমতি-নেই
  (`authority_unbound`), প্রমাণ-তথ্য
  `evidenceVerified:false`, চার-চোখ ও মেয়াদ বাধ্যতামূলক,
  স্থায়ী অনুমতি নেই।
- **ত্রুটি তালিকা (৭৪৬–৭৫০):** `developer/defect-list`
  — ২৬/২৬ পাস, ২১টি operation। গুরুত্বের মেঝে/ছাদ,
  জীবনচক্র, আলাদা যাচাইকারী ছাড়া বন্ধ নয়, যাচাই-পোর্ট
  অসংযুক্ত থাকলে বন্ধ সৎ ৫০৩ `VERIFICATION_UNBOUND`,
  প্রকাশ গেট fail-closed (রেকর্ডহীন পরিধি ও খোলা
  critical/high-এ বন্ধ)।
- **প্রকাশ প্রক্রিয়া (৭৫১–৭৫৫):**
  `developer/release-process` — ৩৩/৩৩ পাস, ১৯টি
  operation। সাত দরজা, স্বাধীন দরজা নির্মাতা নিজে নয়,
  চার-চোখ অনুমোদন, ধাপে প্রকাশ ঘোষণামূলক মাত্র ও
  সবখানে `live:false`, প্রমাণ-পোর্ট অসংযুক্ত থাকলে
  সত্যায়িত-মাত্র, যাচাই-দাবি নেই।
- **ঘটনা মোকাবিলা (৭৫৬–৭৬০):**
  `platform/incident-handling` — ৩৬/৩৬ পাস, ২২টি
  operation। শিশু-নিরাপত্তা ঘটনায় গুরুত্বের মেঝে high,
  ছাড়পত্র অপেক্ষমাণে সমাধান/বন্ধ আটকানো, সময়রেখা
  append-only ও hash-যাচাই, বিজ্ঞপ্তি পোর্ট অসংযুক্তে
  `not_sent/port_unbound`।
- **সতর্কতা (৭৬১–৭৬৫):** `platform/alerting` —
  ৩৫/৩৫ পাস, ১৩টি operation। সংকেত পোর্ট অসংযুক্তে
  অবস্থা সৎ `unknown` ও মান null, ভুয়া সুস্থ নয়,
  জানানো `not_sent`, dedup ও প্রয়োজনীয় নমুনা, নিয়ম
  শুধু ব্যবস্থাপকের।

মোট মডিউল পরীক্ষা ৩৪+২৬+৩৩+৩৬+৩৫ = ১৬৪/১৬৪ পাস।

## Wiring
- নতুন `apps/api/src/server/wiring-steps-0741-0765.js`
  (আগের চক্রের ধাঁচে): ভূমিকা যাচাই ১১, ত্রুটি তালিকা
  ২১, প্রকাশ প্রক্রিয়া ১৯, ঘটনা মোকাবিলা ২২, সতর্কতা
  ১৩ = ৮৬টি operation, প্রতিটি ঠিক একবার, সবই বিদ্যমান
  catalog gate `tenant.resource.read`-এ — নতুন RBAC
  code ছাড়া (gate প্রয়োজনীয়, যথেষ্ট নয় — প্রতিটি
  মডিউল নিজের ভূমিকা-ছক আবার যাচাই করে)। মডিউল নাম
  developer ও platform (ভুয়া নাম নেই), catalog ৪৯-ই
  থাকে। Router ২৮০৯ → ২৮৯৫। এই চক্রে DELETE নেই।
  স্থির segment `:id`/`:releaseId`/`:gate`/`:actionId`/
  `:alertRef`/`:ruleKey`-এর আগে বসে (ভূমিকার
  grants/verify/matrix/screen, ত্রুটির
  policy/defects/summary/publish-gate/screen, প্রকাশের
  candidates/screen, ঘটনার status/screen, সতর্কতার
  alerts/rules/health/summary/evaluate-all কখনো id
  হিসেবে ধরা পড়ে না)।
- সংঘর্ষ (route): জীবন্ত পৃষ্ঠের সঙ্গে হুবহু ও
  parameter-pattern মিল দুটোই গণনা করে শূন্য, ভিতরের
  সংঘর্ষও শূন্য — কোনো পরিবারে উপসর্গ লাগেনি।
- ভূমিকা tenant membership থেকে ও বয়সের শ্রেণি
  child-safety store থেকে প্রতি অনুরোধে (adult/minor/
  unknown ও child/teen/adult/unknown); অজানা বয়স
  প্রাপ্তবয়স্ক প্রমাণ নয়, মুখের কথায় টাকা/প্রাপ্তবয়স্ক/
  ops দাবি হয় না। ভূমিকা যাচাইয়ে সবাই member (নিজের
  আবেদন ও নিজের যাচাই মাত্র); সুবিধাপ্রাপ্ত সদস্য
  (মালিক/পরিচালক/কর্মী/শিক্ষক) ত্রুটি ও প্রকাশে
  ডেভেলপার, ঘটনায় support, সতর্কতায় ops_operator;
  সাধারণ সদস্যের ওই চার পৃষ্ঠে ভূমিকা নেই, বাতিল।
  কর্মী grant না থাকলে বাতিল: কোনো tenant ব্যবহারকারী
  super_admin, qa, architect, reviewer, security
  reviewer, incident commander, child-safety officer
  বা ops manager নন — অনুমতির সিদ্ধান্ত, ত্রুটির
  triage/যাচাই-বন্ধ/পুনঃখোলা/মওকুফ/গুরুত্ব-সিদ্ধান্ত,
  প্রকাশ অনুমোদন, commander-এর কাজ, শিশু-ছাড়পত্র,
  postmortem অনুমোদন, সতর্কতার নিয়ম লেখা এবং
  audit/stats সবই বাতিল, নিজে অনুমোদন/যাচাই হয় না।
- Audit: পাঁচ মডিউলের কোনোটিতেই audit sink port নেই
  (প্রতিটির অভ্যন্তরীণ append-only audit), তাই
  `auditChain:false` সৎভাবে ঘোষিত।
- সৎ আটকানো port: ভূমিকা যাচাইয়ের কর্তৃপক্ষ পোর্ট
  বাঁধা নয় (আবেদন অপেক্ষমাণ, `evidenceVerified:false`,
  যাচাই সবসময় `granted:false` ও কারণ
  `authority_unbound`, সিদ্ধান্ত বাতিল); ত্রুটির
  যাচাই-পোর্ট বাঁধা নয় (নীতিতে `verificationBound:
  false`, প্রকাশ গেট fail-closed বন্ধ, যাচাই-বন্ধ
  tenant ডেভেলপারের কাছে বাতিল ও মডিউলের নিজের
  পরীক্ষায় সৎ ৫০৩ `VERIFICATION_UNBOUND` প্রমাণিত);
  প্রকাশের প্রমাণ-পোর্ট বাঁধা নয় (দরজা সত্যায়িত-মাত্র,
  `evidenceVerified:false`, সরবরাহ ঘোষণামূলক
  `live:false` ও `appliedCount:null`, অনুমোদন বাতিল
  বলে ধাপে প্রকাশ শুরু হয় না); ঘটনার বিজ্ঞপ্তি পোর্ট
  বাঁধা নয় (প্রতি বিজ্ঞপ্তি `not_sent/port_unbound`,
  শিশু ঘটনা low দিয়ে খুললেও high মেঝে ও ছাড়পত্র
  অপেক্ষমাণ, public অবস্থায় শিশু ঘটনার শিরোনাম
  লুকানো); সতর্কতার সংকেত ও বিজ্ঞপ্তি পোর্ট বাঁধা নয়
  (স্বাস্থ্য `unknown`, মান null, বানানো সংকেতে
  সতর্কতা জ্বলে না, কিছুই পাঠানো হয় না)।

## গোনা ফল
- Merge regression আসল HTTP-তে ২/২
  (`steps-0741-0765-merge.test.js`): ৮৬টি route ঠিক
  একবার ও gate মিল, বেনামি ৪০১, portsBound সৎ, DELETE
  নেই; শৃঙ্খল — ভূমিকা যাচাইয়ে আবেদন অপেক্ষমাণ ও
  প্রমাণ অযাচাই, যাচাই `authority_unbound`-এ বাতিল,
  সিদ্ধান্ত ও audit/stats বাতিল, দেহে ভূমিকার দাবি
  `FORBIDDEN_FIELD`, সদস্য matrix পড়েন কিন্তু অন্যের
  যাচাই বাতিল; ত্রুটিতে নীতিতে যাচাই অসংযুক্ত,
  রেকর্ডহীন পরিধিতে গেট `scope_unregistered` বন্ধ,
  critical অর্থ-ত্রুটিতে গেট বন্ধ ও আটকানো ১,
  triage/যাচাই-বন্ধ/মওকুফ ও audit/stats বাতিল, সদস্য
  বাতিল; প্রকাশে খসড়া `live:false` ও
  `appliedCount:null`, সাধারণ দরজা সত্যায়িত কিন্তু
  প্রমাণ অযাচাই, স্বাধীন দরজা ও অনুমোদন বাতিল, ধাপে
  প্রকাশ শুরু হয় না, audit/stats ও সদস্য বাতিল;
  ঘটনায় শিশু ঘটনা low থেকে high মেঝে, বিজ্ঞপ্তি
  `not_sent/port_unbound`, commander বসানো ও ছাড়পত্র
  বাতিল, triage commander ছাড়া আটকানো, public
  অবস্থায় শিরোনাম লুকানো, audit/stats ও সদস্য বাতিল;
  সতর্কতায় স্বাস্থ্যে সংকেত অসংযুক্ত ও নিয়ম শূন্য,
  নিয়ম লেখা বাতিল, evaluate-all বানানো সংকেত আনে
  না, সতর্কতা শূন্য, audit/stats ও সদস্য বাতিল।
  কোনো host seam লাগেনি — প্রতিটি দাবি আসল HTTP-তে
  যাচাই।
- pg-proof পুনঃগণনা: scope ১৭১ → ১৭৬ (১৭৫ মডিউল
  scope + platform; নতুন developer-role-verification,
  developer-defect-list, developer-release-process,
  platform-incident-handling, platform-alerting),
  migration ২৫৩ → ২৫৮, প্রতিটির down আছে (আসল
  PostgreSQL প্রয়োগ প্রমাণিত নয়; `DATABASE_URL`
  ছাড়া live proof pending বলেই থামে)। আগের ২৪টি
  merge test-এর router গণনা ও pg-proof পরীক্ষার scope
  গণনা নতুন গোনা মানে হালনাগাদ — কোনো পরীক্ষা দুর্বল
  করা হয়নি।
- Syntax ১৮৭৬/১৮৭৬, OpenAPI ২৮৯৫ operation (৬৬৯
  আসল schema, ২২২৬ envelope-only), ২৫৮২ path, ৪৯
  মডিউল, drift নেই; পুরো রিপো ৬৩৯৮/৬৩৯৮ পাস, ব্যর্থ
  ০, typecheck ত্রুটি ০।

## আটকানো (সৎ)
আসল PostgreSQL migration/RLS ও জীবন্ত pg-proof, আসল
কর্তৃপক্ষ পোর্ট ও তার জীবন্ত যাচাই এবং অন্য মডিউলের
grant পোর্ট এখানে বাঁধা, ত্রুটির আসল পুনঃপরীক্ষা/
রিগ্রেশন প্রমাণ ও সংযুক্তির সংগ্রহ/স্ক্যান, প্রকাশের
প্রমাণ-যাচাই পোর্ট ও আসল সার্ভারে প্রকাশ/রোলব্যাক
মহড়া, ঘটনার আসল বিজ্ঞপ্তি পোর্ট ও জরুরি নিয়ন্ত্রণ,
সতর্কতার আসল সংকেত উৎস ও বিজ্ঞপ্তি পৌঁছানো,
super-admin/qa/architect/reviewer/security-reviewer/
commander/child-safety-officer/ops-manager grant,
ওয়েব/মোবাইল পর্দা আসল যন্ত্রে, স্থায়ী সংগ্রহ।
কোনোটিই পাস বলে চালানো হয়নি।
গ্রাহক ০, আয় ০, পাইলট ০।
