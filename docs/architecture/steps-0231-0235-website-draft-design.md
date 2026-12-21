# ধাপ ২৩১–২৩৫ — ওয়েবসাইট খসড়া: Architect নকশা

## পরিধি ও সীমানা
প্রতিষ্ঠানের জনসমক্ষের ওয়েবসাইটের খসড়া পৃষ্ঠা, থিম নির্বাচন,
প্রতিষ্ঠানের আসল তথ্য বসানো, পূর্বরূপ এবং প্রকাশের আগের পর্যালোচনা —
স্কুল, কলেজ, মাদ্রাসা, বিশ্ববিদ্যালয়, পলিটেকনিক, কোচিংসহ সব
১০ প্রতিষ্ঠান-ধরনের জন্য (kindergarten, primary_school, school,
college, school_and_college, madrasa, university, polytechnic,
coaching, custom)। শিশু থাকতে পারে এমন ধরনে (kindergarten,
primary_school, school, school_and_college, madrasa, coaching)
শিশুর ছবির সম্মতি-নিয়ম কঠোর।

বাদ: ভুয়া শিক্ষক/ফল/সাফল্যের দাবি দিয়ে সাজানো (ব্যবস্থা বানানো তথ্য
বসায় না; খালি তথ্যে সৎ খালি অবস্থা), অন্য প্রতিষ্ঠানের লেখা-ছবি
নকল (media শুধু নিজ tenant-এর), খসড়া অবস্থায় জনসমক্ষে প্রকাশ
(public পথ শুধু অনুমোদিত snapshot দেখায়), আসল media আপলোড/storage,
DNS/domain, থিম-বাজার — host/অন্য ধাপের কাজ। কাজ শুধু
`apps/api/src/modules/site-builder/website-draft/` ও এই বিষয়ের তিন
ডকে। Shared wiring, OpenAPI, PROGRESS, site-builder-এর মূল
index/store-এ হাত নয়; মিলন Coordinator-এর। গ্রাহক ০, আয় ০, পাইলট ০।

## প্রমাণিত ফাঁক (কোড বদলের আগে probe, ২০২৬-১২-২১)
`site_drafts|site_pages|site_theme_settings|website-draft|publish-request|preview-token`
apps/packages-এ ০টি মিল। Site-builder সাধারণ ডিজিটাল সাইটের ভিত্তি
(টেমপ্লেট/ব্লক/প্রবন্ধ), institution onboarding শুধু ৮ পৃষ্ঠার শিরোনাম
বসায় — প্রতিষ্ঠানের খসড়ার জীবনচক্র (আসল তথ্য sync, থিম বদলে লেখা
অটুট, পূর্বরূপ-টোকেন, প্রকাশ-পর্যালোচনা, শিশু-ছবির সম্মতি,
প্রকাশিত snapshot বনাম খসড়া) কোথাও ছিল না।

## অপরিবর্তনীয় নিয়ম (spec ২৩১–২৩৫)
1. **খসড়া ≠ প্রকাশিত:** public পথ কেবল ops-অনুমোদিত, অপরিবর্তনীয়
   snapshot দেখায়। খসড়া সম্পাদনা প্রকাশিত সংস্করণ বদলায় না;
   unpublish করলে public বন্ধ, খসড়া ও ইতিহাস থাকে। Hard-delete নেই।
2. **আসল তথ্য বনাম সম্পাদনাযোগ্য:** প্রতিষ্ঠানের নাম/ধরন/যোগাযোগ/
   ক্লাস-বিষয় তালিকা `facts` হিসেবে উৎস (`source`) ও `syncedAt`সহ
   আসে; পৃষ্ঠার লেখা আলাদা সম্পাদনাযোগ্য। তথ্য না থাকলে খালি —
   বানানো শিক্ষক/ফল/সংখ্যা কখনো বসে না। Facts বদলালে পৃষ্ঠার লেখা
   মোছে না, লেখা বদলালে facts বদলায় না।
3. **থিম বদলে লেখা অটুট:** থিম শুধু token (রং/ছাঁচ); বদল বা থিম
   অবসরে (retired) গেলে পৃষ্ঠা/তথ্য অক্ষত, পূর্বরূপ fallback থিমে
   সতর্কবার্তাসহ দেখায়। অবসরপ্রাপ্ত/অজানা থিম বাছা যায় না।
4. **প্রকাশ-পর্যালোচনা এড়ানো যায় না:** owner/admin প্রকাশ-অনুরোধ
   করে (snapshot জমাট বাঁধে, পর্যালোচনা চলাকালে সম্পাদনা বন্ধ);
   শুধু ops অনুমোদন/প্রত্যাখ্যান করে — অনুরোধকারী নিজে অনুমোদন
   পারে না। Checklist আটকায়: নাম নেই, যোগাযোগ নেই, home পৃষ্ঠা
   খালি, থিম অবসরপ্রাপ্ত, placeholder লেখা (lorem/TODO/XXX),
   সম্মতিহীন শিশু-ছবি। খালি পৃষ্ঠা ও অনুবাদ-ঘাটতি সতর্কবার্তা।
5. **শিশুর ছবি:** `containsMinors` media-তে সম্মতির রেফারেন্স
   (`consentRef`) ছাড়া যোগই হয় না; alt-লেখা বাধ্যতামূলক; আকার
   ≤৫MB, mime allowlist (png/jpeg/webp/svg নয় — script-ঝুঁকি),
   https URL, অন্য tenant-এর media প্রত্যাখ্যান।

## সিদ্ধান্ত
- **তথ্য মডেল:** `site_drafts` (প্রতি tenant+institution একটি),
  `site_pages`, `site_theme_settings`, `site_draft_revisions`,
  `site_publish_requests`, `site_published_snapshots`,
  `site_preview_tokens` (শুধু hash), `site_draft_audit`
  (append-only)। সব সারিতে `tenant_id`, composite `(tenant_id,id)`
  FK, RLS forced, app role-এর permissive policy নেই।
- **অনুমতি-সারণি:** তৈরি/থিম/facts/media/প্রকাশ-অনুরোধ/unpublish
  শুধু `owner`/`admin`; পৃষ্ঠা সম্পাদনা owner/admin/`editor`/`staff`;
  পড়া ও পূর্বরূপ owner/admin/editor/staff/`teacher`; `student`/
  `guardian`/অন্য ভূমিকা খসড়া দেখেই না (`NOT_FOUND`)। Ops খসড়া
  পড়ে ও প্রকাশ পর্যালোচনা করে, সম্পাদনা কখনো নয়। Actor host
  session থেকে; body/query-র ভূমিকা/tenant/status উপেক্ষা।
- **Tenant বিচ্ছিন্নতা:** অন্য tenant-এর খসড়া পড়া/বদল/পূর্বরূপ/
  প্রকাশ সব `NOT_FOUND`। Id এলোমেলো UUID; slug দিয়ে খসড়া খোঁজার
  পথ নেই। Public পথ tenant+institution দিয়ে শুধু snapshot।
- **পূর্বরূপ-লিংক:** টোকেন এলোমেলো, DB-তে শুধু SHA-256 hash,
  মেয়াদ ≤৩০ মিনিট, প্রত্যাহারযোগ্য, নির্দিষ্ট draft+version-এ
  বাঁধা (খসড়া বদলালে পুরোনো লিংক মরে), ভুল টোকেনে `NOT_FOUND`,
  চেষ্টায় হার-সীমা। টোকেন audit/উত্তরে (ইস্যু ছাড়া) ফাঁস হয় না।
- **Script ঢোকানো বন্ধ:** পৃষ্ঠার লেখা plain text; raw HTML, script,
  event-handler, `javascript:` URL প্রত্যাখ্যান; পর্দা সব মান escape
  করে; লিংক শুধু https/mailto/tel।
- **দ্বৈত জমা ও সংঘর্ষ:** তৈরি ও প্রকাশ-অনুরোধ `idempotencyKey`-তে
  একই ফল, ভিন্ন payload-এ `IDEMPOTENCY_CONFLICT`। সম্পাদনায়
  `expectedVersion` মিল না হলে `VERSION_CONFLICT` — দুই সম্পাদকের
  কাজ নীরবে হারায় না। Revision ইতিহাস (সর্বোচ্চ ৫০) থেকে restore
  নতুন version তৈরি করে, ইতিহাস মোছে না।
- **Audit আগে:** প্রতিটি বদলে audit; host sink ব্যর্থ হলে পুরো বদল
  ফিরে যায় (`AUDIT_UNAVAILABLE`)। Audit-এ টোকেন/গোপন তথ্য নেই।
- **যাচাই:** পৃষ্ঠা সর্বোচ্চ ৩০, slug `^[a-z][a-z0-9-]{0,62}$`
  অনন্য, শিরোনাম ≤১২০, লেখা ≤২০০০০ অক্ষর, ক্লাস/বিষয় তালিকা
  ≤২০০টি করে, অজানা field ফেলে দেওয়া হয়। ত্রুটি বাংলা+ইংরেজি,
  স্থির code-সহ। বদলের হার actor-প্রতি মিনিটে ১২০।

## API ও পর্দা (ধাপ ২৩৩)
`POST/GET /api/site/website-draft`, `GET/PATCH …/{id}`,
`POST …/{id}/pages`, `PATCH …/{id}/pages/{slug}`,
`POST …/{id}/theme|facts|media|preview-token|publish-request|unpublish|restore`,
`POST …/publish-request/{requestId}/approve|reject` (ops),
`GET /api/site/public/{tenantId}/{institutionId}` — pure handler;
shared wiring/OpenAPI Coordinator-এর, wired না হওয়া পর্যন্ত live
দাবি নয়। পর্দা: সম্পাদক-তালিকা, মোবাইল পূর্বরূপ, প্রকাশ-পর্যালোচনা
checklist — বাংলা/ইংরেজি, খালি অবস্থা সৎ, অবস্থা পাঠ্য-লেবেলে,
touch target ≥৪৪px, HTML escape করা।

## সৎ সীমা
In-memory reference store; migration আসল PostgreSQL-এ চালানো হয়নি।
Session/wiring, আসল media আপলোড ও সম্মতি-নথির যাচাই, facts-এর আসল
উৎস (institution/class/subject মডিউল) থেকে sync, domain/DNS —
Coordinator/host-এর কাজ। Wired না হওয়া পর্যন্ত live দাবি নয়।
