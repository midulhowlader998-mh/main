# ধাপ ২৩১–২৩৫ — ওয়েবসাইট খসড়া: Security যাচাই

পরীক্ষা: `site-builder/website-draft/tests/security.test.js` —
**১০/১০ পাস** (মোট তালিকা ২৪/২৪)। সব আক্রমণ পর্দা এড়িয়ে সরাসরি
service/API স্তরে চালানো হয়েছে।

## হুমকি ধরে ফলাফল (spec ২৩৫)
- **খসড়া লিংক ফাঁস — আটকানো।** পূর্বরূপ-টোকেন এলোমেলো (৩২ byte),
  সংরক্ষণে শুধু SHA-256 hash; কাঁচা টোকেন audit/সংরক্ষিত অবস্থায়
  নেই (পরীক্ষায় যাচাই)। মেয়াদ সর্বোচ্চ ৩০ মিনিট, প্রত্যাহারযোগ্য,
  draft version-এ বাঁধা — খসড়া বদলালেই পুরোনো লিংক মরে। ভুল/
  মেয়াদোত্তীর্ণ/প্রত্যাহৃত টোকেনে `NOT_FOUND`; অনুমানে হার-সীমা
  caller-প্রতি মিনিটে ৩০।
- **স্ক্রিপ্ট ঢুকিয়ে পৃষ্ঠা দখল — আটকানো।** `<script>`, `<img
  onerror>`, raw HTML, `javascript:` URL, event-handler — ৫ ধরনই
  `UNSAFE_CONTENT`; আংশিক লেখা থাকে না। পর্দা সব মান escape করে;
  media URL https-only, svg mime নিষিদ্ধ।
- **অন্য tenant-এর ছবি/খসড়া — আটকানো।** অন্য tenant-এর media
  `NOT_FOUND`, অন্য tenant-এর admin দিয়ে পড়া/সম্পাদনা/প্রকাশ-
  অনুরোধ সব `NOT_FOUND`, তালিকায় সারি ০। DB-তে composite
  `(tenant_id,id)` FK, media-তে `owner_tenant_id = tenant_id` CHECK,
  forced RLS, app role-এর permissive policy নেই।
- **শিশুর ছবি সম্মতি ছাড়া — আটকানো।** `containsMinors` media
  `consentRef` ছাড়া যোগই হয় না (`CONSENT_REQUIRED`); DB CHECK-ও
  একই নিয়ম ধরে; checklist-এও blocker হিসেবে আবার যাচাই।
- **ভুয়া দাবি/পর্যালোচনা এড়ানো — আটকানো।** খসড়া public পথে
  কখনো দেখা যায় না (অনুমোদনের আগে ৪০৪); placeholder লেখা
  প্রকাশ আটকায়; প্রকাশ-অনুরোধে snapshot জমাট ও সম্পাদনা বন্ধ;
  শুধু ops অনুমোদন করে, অনুরোধকারী নিজে পারে না (API body-তে
  `status: approved`/`isOps: true` বসিয়েও pending-ই থাকে);
  দ্বিতীয় অনুমোদন `NOT_FOUND`। Ops সম্পাদনা পারে না।
- **ভূমিকা-সীমা।** student/guardian খসড়া দেখেই না (`NOT_FOUND`,
  তালিকা খালি); teacher শুধু পড়ে/পূর্বরূপ; editor থিম/facts/
  প্রকাশ পারে না; actor না থাকলে ৪০১। Hard-delete পথ নেই (DELETE
  ৪০৫)।
- **Audit.** তৈরি→সম্পাদনা→টোকেন→অনুরোধ→অনুমোদন ক্রমসহ লেখা
  থাকে, টোকেন/গোপন তথ্য ফাঁস হয় না; audit পড়া শুধু owner/admin/
  ops; sink ব্যর্থ হলে বদলই হয় না।
- **Public snapshot-এ ফাঁস নেই:** tenantId, createdBy, requestedBy,
  token hash, audit, draft id — কোনোটিই public উত্তরে নেই।
- **হার সীমা:** বদল actor-প্রতি মিনিটে ১২০, তার বেশি
  `RATE_LIMITED` (৪২৯)।

## সৎ সীমা
Session থেকে actor বাঁধা, আসল PostgreSQL-এ RLS/FK প্রয়োগ, media
আপলোড ও সম্মতি-নথির আসল যাচাই Coordinator/host-এর; এখানে চুক্তি ও
আক্রমণ-প্রতিরোধ যুক্তি প্রমাণিত। Wired না হওয়া পর্যন্ত live দাবি নেই।
