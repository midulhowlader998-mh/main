# ধাপ ৬৪১–৬৬৫ — merge QA (Coordinator)

পাঁচ টিমের কাজে নিজেদের ফাইলে সংঘর্ষ পাওয়া যায়নি, প্রতি
বিষয়ে একটাই সংস্করণ। অন্য স্ট্রিম সক্রিয় আছে কি না প্রথমে
যাচাই করা হয়েছে (PROGRESS ও যৌথ ফাইলের হ্যাশ স্থিতিশীল,
৬৪১–৬৬৫-এর wiring আগে থেকে ছিল না, বাইরের লেখা নেই),
তারপর প্রতিটি মডিউলের নিজের পরীক্ষা Coordinator নিজে
চালিয়ে গণনা করেছেন। গ্রাহক ০, আয় ০, পাইলট ০।

## মডিউল (গণনা + spec-মিল)
- **প্রম্পট নিরাপত্তা (৬৪১–৬৪৫):** `developer/prompt-safety`
  — ২৭/২৭ পাস, ১১টি operation। injection নিয়ম বাংলা/
  ইংরেজি ও লুকানো আকার খুলে, গোপন/PII ছাঁটাই,
  শিশু-নিরাপত্তা সব বয়সে block, allow/block/review
  সিদ্ধান্ত দুই ভাষার কারণসহ, কাঁচা লেখা সংরক্ষিত নয়,
  ভুল-ধরা আপিলের রেকর্ড।
- **AI সহকারী (৬৪৬–৬৫০):** `developer/ai-assistant` —
  ২৭/২৭ পাস, ১৮টি operation। সহকারী সংজ্ঞা ও ঘোষণামূলক
  tool allowlist (যথেচ্ছ কোড/ঠিকানা/প্রশ্নের পথ নেই),
  ভাড়াটে-বিচ্ছিন্ন অধিবেশন, পরিণতিমূলক কাজে মানব
  অনুমোদন, opt-in ছাঁটা স্মৃতি শুধু প্রাপ্তবয়স্কে,
  টোকেন-খাতা শুধু সরবরাহকারীর usage echo থেকে।
- **অটোমেশন বাজার (৬৫১–৬৫৫):**
  `developer/automation-market` — ২৭/২৭ পাস, ২৫টি
  operation। পুরোপুরি declarative ছাঁচ (trigger ও action
  নির্দিষ্ট allowlist থেকে, কোড/script/URL/গোপন নয়),
  অনুমতি derived, ইনস্টলের আগে হুবহু সম্মতি, শুধু
  public+approved+published+অনুমোদন-প্রমাণ থাকা ছাঁচ
  তালিকায়, স্লাগ ঠিকানা।
- **অন্য সাইটে লগইন (৬৫৬–৬৬০):** `identity/sso-provider`
  — ৩৮/৩৮ পাস, ১৯টি operation। OAuth2/OIDC-ধাঁচের
  authorization-code প্রবাহ, redirect URI https ও হুবহু
  অনুমতি-তালিকা, স্কোপ নির্দিষ্ট ৫টি, PKCE S256 সবার
  জন্য, কোড/টোকেন হ্যাশে ও একবারই ব্যবহারযোগ্য,
  সম্মতি পর্দায় হুবহু কোন তথ্য যাবে তা দুই ভাষায়।
- **হোস্টিং কাঠামো (৬৬১–৬৬৫):**
  `developer/hosting-structure` — ৩৮/৩৮ পাস, ২০টি
  operation। ঘোষণামূলক কাঠামো-পরিকল্পনা (শেল নির্দেশ
  নয়, পরিবেশ-চাবির শুধু নাম), সম্পদ-কোটা প্ল্যাটফর্মের
  ছাদের ভিতরে, স্থাপন-রেকর্ড খাতায় মাত্র, ডোমেইন বাঁধন
  ও SSL অনুরোধের খাতা; `ready` মানে কাঠামো সম্পূর্ণ,
  লাইভ নয়।

মোট মডিউল পরীক্ষা ২৭+২৭+২৭+৩৮+৩৮ = ১৫৭/১৫৭ পাস।

## Wiring
- নতুন `apps/api/src/server/wiring-steps-0641-0665.js`
  (আগের চক্রের ধাঁচে): প্রম্পট নিরাপত্তা ১১, AI সহকারী
  ১৮, অটোমেশন বাজার ২৫, অন্য সাইটে লগইন ১৯, হোস্টিং
  কাঠামো ২০ = ৯৩টি operation, প্রতিটি ঠিক একবার, সবই
  বিদ্যমান catalog gate `tenant.resource.read`-এ — নতুন
  RBAC code ছাড়া (gate প্রয়োজনীয়, যথেষ্ট নয় — প্রতিটি
  মডিউল নিজের ভূমিকা-ছক আবার যাচাই করে)। মডিউল নাম
  developer/identity (ভুয়া নাম নেই), catalog ৪৯-ই থাকে।
  Router ২৪৪৩ → ২৫৩৬। এই চক্রে DELETE route নেই — সব
  সরানো অবস্থা-বদল (বন্ধ, অধিবেশন বন্ধ, আনইনস্টল,
  সম্মতি/টোকেন প্রত্যাহার, ডোমেইন খোলা, স্থগিত); কোনো
  ঘটনা/আপিল/সহকারী/অধিবেশন/ছাঁচ/ক্লায়েন্ট/সম্মতি/
  পরিকল্পনা/স্থাপন/ডোমেইন hard delete নয়। স্থির segment
  `:id`/`:slug`/`:hostname`-এর আগে বসে (safety check/
  events/appeals/policy/screen, ai-assistant assistants/
  sessions/actions/screen, automation-market categories/
  developers/private/my-*, sso clients/consents/screen,
  hosting-structure plans/deployments/domains/screen
  কখনো id বা স্লাগ হিসেবে ধরা পড়ে না)। কাঁচা টোকেন/
  ক্লায়েন্ট-পরিচয় শুধু Authorization শিরোনামে, client
  IP শুধু host-resolved `ctx.ip` থেকে মডিউলে যায়।
- সংঘর্ষ (route): জীবন্ত পৃষ্ঠের সঙ্গে হুবহু ও
  parameter-pattern মিল দুটোই গণনা করে শূন্য, ভিতরের
  সংঘর্ষও শূন্য — কোনো পরিবারে উপসর্গ লাগেনি। SSO-র
  `/oauth/...` ও `/.well-known/openid-configuration`
  spec পথ অন্য সব spec পথের মতোই `/api/v1`-এর নিচে
  বসেছে, মডিউল dispatch-এ নিজের spec পথই পায়।
- ভূমিকা tenant membership থেকে ও বয়সের শ্রেণি
  child-safety store থেকে প্রতি অনুরোধে; প্রম্পট/AI
  সহকারীর বিষয় ও SSO অভিনেতা adult/minor/unknown এবং
  অটোমেশন বাজার child/teen/adult/unknown পায় — অজানা
  বয়স প্রাপ্তবয়স্ক প্রমাণ নয়, তাই যাচাই করা প্রম্পটে
  যোগাযোগ-তথ্য block, প্রাপ্তবয়স্ক-মাত্র সহকারী বন্ধ ও
  স্মৃতি চাপা, বাজারে শুধু everyone-মানের ছাঁচ, SSO
  ক্লায়েন্ট নিবন্ধন ও email/phone/offline_access স্কোপ
  অপ্রমাণিত বয়সে বন্ধ। সুবিধাপ্রাপ্ত সদস্য (মালিক/
  পরিচালক/কর্মী/শিক্ষক) পাঁচ পৃষ্ঠেই ডেভেলপার; সাধারণ
  সদস্য সহকারী/বাজার/SSO সম্মতি পৃষ্ঠে member ভূমিকায়,
  প্রম্পট নিরাপত্তা ও হোস্টিংয়ে তার কোনো ভূমিকা নেই,
  বাতিল। কর্মী grant না থাকলে বাতিল: কোনো tenant
  ব্যবহারকারী safety reviewer, market manager, security
  operator, hosting reviewer বা super admin নন — নীতি
  লেখা, আপিলের সিদ্ধান্ত, বাজারের sync/withdraw/রিপোর্ট
  কাজ ও audit/stats সবই বাতিল, নিজে নীতি/তালিকা/আপিল
  অনুমোদন হয় না।
- Audit: পাঁচ মডিউলের কোনোটিতেই audit sink port নেই
  (প্রতিটির অভ্যন্তরীণ append-only audit), তাই
  `auditChain:false` সৎভাবে ঘোষিত।
- সৎ আটকানো port: শ্রেণিবিন্যাসকারী বাঁধা নয় (রক্ষী
  নিয়মভিত্তিক-মাত্র, প্রতি যাচাইয়ে `rules_only` ঘোষিত;
  যুক্ত থাকলেও তা শুধু কঠোর করতে পারে); AI সরবরাহকারী
  বাঁধা নয় (জিজ্ঞাসা সৎ ৫০৩ `PROVIDER_UNBOUND`, বানানো
  উত্তর নয়, usage খাতায় ভুক্তি নেই) ও tool executor
  বাঁধা নয় (অনুমোদিত পরিণতিমূলক কাজ
  `approved_pending_execution`-এই থাকে, চলে না);
  অটোমেশনের entitlement/install/runtime/verifier বাঁধা
  নয় (paid অধিকার অপেক্ষমাণ `pending`, ভুয়া owned নয়;
  ইনস্টল সৎ ৫০৩ `INSTALL_UNBOUND` ও run সৎ ৫০৩
  `RUNTIME_UNBOUND`, কোনো ইনস্টল/run রেকর্ড তৈরি হয় না;
  রেটিং unavailable, সংখ্যা null); SSO-র signing ও
  profile port বাঁধা নয় (`idToken: null` সৎভাবে,
  access/refresh টোকেন অস্বচ্ছ ও হ্যাশে, discovery-তে
  স্বাক্ষর-অ্যালগরিদমের তালিকা খালি, userinfo-তে শুধু
  `sub` — বানানো নাম/ইমেইল নয়); হোস্টিংয়ের ডোমেইন-
  যাচাই ও SSL port বাঁধা নয় (ডোমেইন
  `pending_verification`-এই থাকে, যাচাই সৎ ৫০৩
  `DOMAIN_PORT_UNBOUND`; SSL অনুরোধ অপেক্ষমাণই থাকে,
  যাচাই ছাড়া অনুরোধই হয় না; পরিকল্পনা/স্থাপন/ডোমেইন
  সবখানে `live:false`)।

## গোনা ফল
- Merge regression আসল HTTP-তে ২/২
  (`steps-0641-0665-merge.test.js`): ৯৩টি route ঠিক
  একবার ও gate মিল, বেনামি ৪০১, portsBound সৎ, SSO
  oauth/well-known পথ `/api/v1`-এর নিচে, DELETE শূন্য;
  শৃঙ্খল — প্রম্পটের body ভূমিকা-দাবি প্রত্যাখ্যাত
  `FORBIDDEN_FIELD`, সাধারণ প্রম্পট `allow` ও
  `rules_only`, যোগাযোগ-তথ্য অজানা বয়সে `block` ও
  কাঁচা মান উত্তরে নেই, আপিল জমা হয় কিন্তু সিদ্ধান্ত/
  নীতি-লেখা/audit/stats/সদস্য বাতিল; সহকারী তৈরি ও
  চালু, স্মৃতি অজানা বয়সে চাপা, জিজ্ঞাসা সৎ ৫০৩
  `PROVIDER_UNBOUND`, প্রাপ্তবয়স্ক-মাত্র সহকারী অজানা
  বয়সে `AGE_RESTRICTED`, audit/stats বাতিল, আর
  host-বসানো stub সরবরাহকারীসহ দ্বিতীয় app-এ (বয়সের
  প্রমাণ child-safety store-এ host-বসানো) অনুমোদিত
  পরিণতিমূলক কাজ `approved_pending_execution`-এই থাকে;
  বাজারে অজানা বয়সে শুধু everyone ছাঁচ (adult ছাঁচ একই
  ৪০৪), paid অধিকার `pending` ও ইনস্টল প্রত্যাখ্যাত
  `ENTITLEMENT_PENDING`, হুবহু সম্মতিতে ফ্রি ইনস্টল সৎ
  ৫০৩ `INSTALL_UNBOUND` ও নতুন রেকর্ড নেই, host-বসানো
  ইনস্টলের run সৎ ৫০৩ `RUNTIME_UNBOUND` ও run-রেকর্ড
  শূন্য, sync/withdraw/audit/stats বাতিল, সদস্য তালিকা
  দেখেন; SSO ক্লায়েন্ট নিবন্ধন অজানা বয়সে
  `MINOR_SCOPE_DENIED` ও সদস্যের জন্য বাতিল, host-বসানো
  ক্লায়েন্টে email স্কোপ বাতিল কিন্তু openid+profile
  সম্মতি সম্পূর্ণ, টোকেন অস্বচ্ছ ও `idToken: null` ও
  refresh নেই, userinfo-তে শুধু `sub`, discovery-তে
  স্বাক্ষর-তালিকা খালি, audit/stats বাতিল; হোস্টিং
  পরিকল্পনা খসড়া থেকে ready হলেও `live:false`,
  স্থাপন-রেকর্ড লাইভ নয়, ডোমেইন `pending_verification`
  ও যাচাই সৎ ৫০৩ `DOMAIN_PORT_UNBOUND` এবং অবস্থা
  অপেক্ষমাণই, যাচাই ছাড়া SSL অনুরোধ/ইস্যু
  `DOMAIN_NOT_VERIFIED`, ব্যবহারে চলমান হিসাব
  unavailable, audit/stats/সদস্য বাতিল। host seam শুধু
  কর্মী grant দিয়ে তৈরি হওয়া setup অবস্থা বসিয়েছে
  (বাজারের ছাঁচ/ইনস্টল, SSO ক্লায়েন্ট, stub
  সরবরাহকারী, বয়সের প্রমাণ) — প্রতিটি দাবি আসল
  HTTP-তে যাচাই।
- pg-proof পুনঃগণনা: scope ১৫১ → ১৫৬ (১৫৫ মডিউল
  scope + platform; নতুন developer-prompt-safety,
  developer-ai-assistant, developer-automation-market,
  identity-sso-provider, developer-hosting-structure),
  migration ২৩৩ → ২৩৮, প্রতিটির down আছে (আসল
  PostgreSQL প্রয়োগ প্রমাণিত নয়; `DATABASE_URL` ছাড়া
  live proof pending বলেই থামে)। আগের ২০টি merge
  test-এর router গণনা ও pg-proof পরীক্ষার scope গণনা
  নতুন গোনা মানে হালনাগাদ — কোনো পরীক্ষা দুর্বল করা
  হয়নি।
- Syntax ১৭১৮/১৭১৮, OpenAPI ২৫৩৬ operation (৬৬৯
  আসল schema, ১৮৬৭ envelope-only), ২২৫৭ path, ৪৯
  মডিউল, drift নেই; পুরো রিপো ৫৭৪৫/৫৭৪৫ পাস, ব্যর্থ
  ০, typecheck ত্রুটি ০।

## আটকানো (সৎ)
আসল PostgreSQL migration/RLS ও জীবন্ত pg-proof,
শ্রেণিবিন্যাসকারী port (আসল ML শ্রেণিবিন্যাস প্রমাণ
হয়নি; নিয়মভিত্তিক রক্ষীই জীবন্ত), AI সরবরাহকারী ও tool
executor (আসল উত্তর, usage echo বা কাজ চালানো প্রমাণ
হয়নি; অনুমোদন-পথ stub সরবরাহকারী দিয়ে দেখানো),
অটোমেশনের entitlement/install/runtime/verifier port
(আসল কেনা-অধিকার, ইনস্টল, run বা যাচাইকৃত রেটিং প্রমাণ
হয়নি; ছাঁচ host-বসানো, sync জীবন্ত পথে বাতিলই),
SSO-র signing key ও profile সেবা (স্বাক্ষরিত id_token
বা প্রোফাইল তথ্য প্রমাণ হয়নি; ক্লায়েন্ট host-বসানো
কারণ নিবন্ধন অজানা বয়সে বন্ধ, মূল `/.well-known`
পথ বসানো হয়নি — discovery `/api/v1`-এর নিচে),
হোস্টিংয়ের ডোমেইন-যাচাই ও SSL port এবং আসল চালুকরণ
(verified ডোমেইন, issued সনদ বা লাইভ সাইট প্রমাণ
হয়নি), safety/market/security/reviewer/super-admin
grant, প্রমাণিত প্রাপ্তবয়স্ক/অপ্রাপ্তবয়স্কের জীবন্ত
তালিকা (অজানা বয়সের সীমা জীবন্ত দেখানো গেছে), ওয়েব/
মোবাইল পর্দা আসল যন্ত্রে, স্থায়ী সংগ্রহ। কোনোটিই পাস
বলে চালানো হয়নি। গ্রাহক ০, আয় ০, পাইলট ০।
