# ধাপ ৬১–৬৫ — সুনাম খাতা: Security যাচাই

## রায়

**পাস (মডিউল স্তরে), সৎ সীমাসহ।** আক্রমণ-probe-এর সব চেষ্টা
আটকেছে। দুটি সীমা খোলা থাকে এবং লুকানো হয়নি: (১) shared
wiring এখনো `actorRole` পাঠায় না বলে সার্ভিস-স্তরের ভূমিকা-যাচাই
সেখানে ঐচ্ছিক (HTTP permission gate-ই তখন সীমানা, reputation-owned
`routes.js` সবসময় role পাঠায়); (২) বড় সমন্বিত farm শনাক্তকরণে
identity-র account-age/IP/device সংকেত লাগে, যা এই মডিউলে ভান
করা হয় না।

## পদ্ধতি ও গণনা

- কোড বদলের আগে probe-এ ৯টি ফাঁক প্রমাণিত হয়েছিল (নকশা ডকে
  তালিকা: dispute-চক্র, ভূমিকা-যাচাইহীনতা, flag-ছাড়া moderation,
  target অখণ্ডতা, backdating, metadata PII/অপবাদ, brigading,
  ব্যাখ্যার অনুপস্থিতি, DB বিধির অভাব)।
- বদলের পর স্বাধীন আক্রমণ-probe (repo-র বাইরে): **৩০টি চেষ্টা,
  ৩০টি আটকানো, ০টি খোলা।**
- মডিউল পরীক্ষা ৪৭/৪৭ পাস (QA ডকে গণনা); তার মধ্যে
  নিরাপত্তা-সংক্রান্ত নতুন পরীক্ষা: ভূমিকা, একবারই dispute,
  appeal জানালা/পৃথক বিচারক, moderation সীমা, target অখণ্ডতা,
  backdating, metadata, brigading, retaliation, ব্যাখ্যা-গোপনীয়তা।

| আক্রমণ শ্রেণি | চেষ্টা | খোলা |
|---|---|---|
| নিজের সুনাম বাড়ানো (self-review, caller ওজন, duplicate reference, system ঘটনা member হিসেবে) | ৪ | ০ |
| জাল bookkeeping / backdating / metadata PII | ৪ | ০ |
| অন্যের ব্যাখ্যা/actor পরিচয় ফাঁস (member, anon, public profile) | ৪ | ০ |
| Dispute অপব্যবহার (অন্যের ঘটনা, পক্ষের সিদ্ধান্ত, member সিদ্ধান্ত, বিজয়ীর appeal, একই বিচারক, final-এর পর পুনরায়, দ্বিতীয় appeal) | ৭ | ০ |
| Moderation অপব্যবহার (পক্ষ, member, দ্বৈত, flag-ছাড়া) | ৪ | ০ |
| Brigading ও প্রতিশোধ | ২ | ০ |
| Kill-switch দখল | ১ | ০ |
| খাতা বদল/মোছা (hash-chain) | ২ | ০ |
| Route-এ actor/ভূমিকা spoofing | ২ | ০ |

## মূল সুরক্ষা (কোডে যেখানে)

- **Append-only:** update/delete API নেই; সংশোধন নতুন entry;
  hash-chain (`ledger.js`) বদল/মোছা/ক্রম বদল ধরে; DB-তে 0001-এর
  trigger + 0002-এর RLS deny-all (policy ছাড়া ENABLE+FORCE)।
- **মানহানি:** reference আবশ্যক, metadata সমতল scalar ও
  PII-আকারের key নিষিদ্ধ (স্থায়ী খাতায় অপবাদের মুক্ত পাঠ্য জমে
  না, ব্যাখ্যায় metadata দেখানোও হয় না), negative-burst ও
  retaliatory flag (গণনার বাইরে, moderator review-পথসহ),
  dispute-এ ঘটনা suspend, অর্থবহ reason আবশ্যক।
- **আপিল:** এক ঘটনায় একটাই dispute (suspend-চক্র বন্ধ), appeal
  একবার, হারানো পক্ষের, ৩০ দিনের মধ্যে, final বিচারক প্রথম
  সিদ্ধান্তদাতা নন, পক্ষ নিজের বিচার করতে পারে না।
- **গোপনীয়তা:** ব্যাখ্যা শুধু subject/ops-moderator; subject
  ছদ্ম `actorRef` দেখে, actor id/reference/metadata নয়; public
  profile aggregate মাত্র।
- **অখণ্ডতা:** target-এর subject/ধরন মিল, bookkeeping জাল
  নিষিদ্ধ, moderation শুধু flag-pending ও একবার, সার্ভার-সময়
  (backdating প্রত্যাখ্যান, ঐতিহাসিক আমদানি system/ops + স্পষ্ট)।

## অবশিষ্ট ঝুঁকি ও Coordinator অনুসরণীয়

১. Wiring-এ moderate/dispute-transition/kill-switch ডাকে
`actorRole` পাঠানো ও explanation route বসানো (বা `routes.js`
গ্রহণ) — ততদিন সার্ভিস-স্তরের ভূমিকা-যাচাই ঐচ্ছিক, HTTP gate-ই
সীমানা। ২. Sanction/content_removed-এ reason আবশ্যক করা
(wiring reason forward করলে; এখন অনুপস্থিতি ব্যাখ্যায় প্রকাশ
পায়)। ৩. Migration 0002 জীবন্ত DB-তে চালিয়ে RLS যাচাই।
৪. Farm শনাক্তকরণে identity সংকেত, credential-এ asymmetric
signing (Ed25519) — আলাদা বিষয়ের সিদ্ধান্ত। Push করা হয়নি।
