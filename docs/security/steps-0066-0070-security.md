# ধাপ ৬৬–৭০ — অডিট খাতা: Security যাচাই

## রায়

**পাস (মডিউল স্তরে), সৎ সীমাসহ।** আক্রমণ-probe-এর সব চেষ্টা
আটকেছে। দুটি সীমা খোলা থাকে এবং লুকানো হয়নি: (১) shared wiring
এখনো viewer/actorRole পাঠায় না বলে সার্ভিস-স্তরের ভূমিকা-যাচাই
সেখানে ঐচ্ছিক (HTTP permission gate-ই তখন সীমানা, audit-owned
`routes.js` সবসময় viewer/role পাঠায়); (২) flood সীমা in-memory,
বহু-instance-এ host/DB limiter লাগবে। এছাড়া keyed chain-এর key
host-কে দিতে হবে; key ছাড়া chain শুধু সঙ্গতি প্রমাণ করে, উৎস নয়
(verify ফলাফলে `keyed` ক্ষেত্রে তা বলা থাকে)।

## পদ্ধতি ও গণনা

- কোড বদলের আগে probe-এ ১০টি ফাঁক প্রমাণিত হয়েছিল (নকশা ডকে
  তালিকা: catalog/coverage অনুপস্থিতি, idempotent retry ভাঙা,
  flood সীমাহীনতা, ভূমিকা-যাচাইহীনতা, hold overwrite/ভুয়া
  release, redaction ফাঁক ও PII key-নাম, secret-আকারের পরিচয়,
  আকার যাচাই দুর্বলতা, জাল load, DB backstop অগভীরতা)।
- বদলের পর স্বাধীন আক্রমণ-probe (repo-র বাইরে): **২৩টি চেষ্টা,
  ২৩টি আটকানো, ০টি খোলা** (QA probe-এর ৬টি প্রবাহসহ মোট ২৯/২৯)।
- মডিউল পরীক্ষা ৫৩/৫৩ পাস (QA ডকে গণনা); তার মধ্যে
  নিরাপত্তা-সংক্রান্ত নতুন পরীক্ষা: viewer/actorRole, hold
  অখণ্ডতা, flood, redaction সম্প্রসারণ, secret পরিচয়, load
  যাচাই, route spoof।

| আক্রমণ শ্রেণি | চেষ্টা | খোলা |
|---|---|---|
| অন্য ভাড়াটে/অনুমতিহীন পড়া ও export (cross-tenant, member, platform_ops export) | ৩ | ০ |
| ভূমিকাহীন hold/retention/kill-switch, hold overwrite, ভুয়া release | ৫ | ০ |
| খাতা ভরানো (actor flood; denied নথি একবারই) | ১ | ০ |
| গোপন মান জমা (JWT actor, secret context, PII key-নাম, PEM, URL credential, code-বাক্য, compound key) | ৭ | ০ |
| জাল/বদলানো নথি (idempotency context swap, foreign load, tamper) | ৩ | ০ |
| Route spoof ও HTTP append জালিয়াতি | ১ | ০ |
| আকার-আক্রমণ (changes মুক্ত পাঠ্য, BiDi, খালি prefix filter) | ৩ | ০ |

## মূল সুরক্ষা (কোডে যেখানে)

- **অপরিবর্তনীয়তা:** update/delete API নেই; hash-chain
  (`hash.js`, ঐচ্ছিক keyed HMAC) বদল/মোছা/ক্রম ধরে; DB-তে
  0001 trigger + RLS, 0003 deep redaction backstop; retention
  শুধু anchored prefix, legal hold-এ সম্পূর্ণ বন্ধ; load
  ভাড়াটে/seq/hash-আকার যাচাই করে।
- **গোপন মান নয়:** hash-আগে redaction (key stem/segment, মান
  pattern, key-নাম নিজেই), secret-আকারের actor/resource/context
  প্রত্যাখ্যান, IP শুধু fingerprint, context allowlist।
- **ভাড়াটে সীমানা ও ভূমিকা:** সব পথ tenant-বাঁধা; viewer
  tenant-মিল (platform ভূমিকা ছাড়া), export সংকীর্ণ ভূমিকা,
  hold/retention/kill-switch-এ actorRole, route-এ session থেকে
  tenant/actor ও default-deny `can()`, append route নেই।
- **অপব্যবহার:** per-actor/tenant sliding-window সীমা, প্রথম
  লঙ্ঘন একবার denied নথি, আকার/গভীরতা সীমা, idempotency
  conflict, kill-switch history সীমা ও বাদ-গণনা।
- **সৎ ব্যর্থতা:** hold overwrite/release-অনুপস্থিতি ত্রুটি,
  coverage অনুপস্থিতি প্রকাশ করে, verify truncation-পরীক্ষা
  হয়েছে কিনা বলে, খালি ফলাফল খালিই দেখায়।

## অবশিষ্ট ঝুঁকি ও Coordinator অনুসরণীয়

১. Wiring-এ viewer/actorRole পাঠানো ও coverage route বসানো (বা
`routes.js` গ্রহণ) এবং OpenAPI — ততদিন সার্ভিস-স্তরের
ভূমিকা-যাচাই ঐচ্ছিক, HTTP gate-ই সীমানা। ২. প্রতিটি মডিউল থেকে
২৬টি বাধ্যতামূলক ঘটনার নির্গমন বসিয়ে coverage-গণনায় প্রমাণ।
৩. Migration 0003 জীবন্ত DB-তে চালিয়ে যাচাই। ৪. বহু-instance
rate limit ও chainKey/ipHashKey host config-এ। Push করা হয়নি।
