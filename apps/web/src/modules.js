/** Module catalog for dashboard navigation (Wave 14 Dev3).
 *
 * The slug list mirrors the API module directories
 * (apps/api/src/modules/*) — a test reads that directory and fails if
 * this catalog and the server modules drift apart, so navigation can
 * never silently omit a module or link to one that does not exist.
 *
 * Honesty rules:
 *  - This catalog carries names/descriptions only. It claims NOTHING
 *    about whether a module is wired, open or usable: that state comes
 *    live from the server (GET /health/modules, see src/api.js
 *    `modules()`) and is rendered by `moduleState()` below. Without a
 *    server answer the state is "unknown", never assumed wired.
 *  - "API wired" is not "web page ready": no per-module web UI exists
 *    yet, and every module page says so explicitly instead of showing
 *    sample data. */
import { normalizeLocale } from "./i18n.js";

export const MODULE_GROUPS = Object.freeze([
  "account", "education", "money", "market", "community", "platform",
]);

/** slug -> [group, bn title, en title, bn body, en body] */
const CATALOG = {
  "identity": ["account", "পরিচয় ও অ্যাকাউন্ট", "Identity & account",
    "অ্যাকাউন্ট, প্রোফাইল, লগইন ও যাচাই।", "Accounts, profile, sign-in and verification."],
  "tenant": ["account", "প্রতিষ্ঠান (টেন্যান্ট)", "Tenant",
    "প্রতিষ্ঠানের সদস্য, সেটিংস ও প্রসঙ্গ।", "Institution membership, settings and context."],
  "rbac": ["account", "ভূমিকা ও অনুমতি", "Roles & permissions",
    "কে কী করতে পারবে তার নিয়ম।", "Who may do what, by role and permission."],
  "sso": ["account", "একক লগইন (SSO)", "Single sign-on",
    "অন্য অ্যাপে একই অ্যাকাউন্ট দিয়ে লগইন।", "Sign in to other apps with the same account."],
  "institution": ["education", "শিক্ষাপ্রতিষ্ঠান", "Institution",
    "প্রতিষ্ঠানের কাঠামো, ক্লাস ও সদস্য ব্যবস্থাপনা।", "Institution structure, classes and members."],
  "academic": ["education", "ক্লাস ও শিক্ষা কাঠামো", "Classes & academic structure",
    "সব প্রতিষ্ঠান-ধরনের ক্লাস, ক্রম ও সদস্য-সংযোগ।", "Classes, order and membership for every institution type."],
  "admission": ["education", "ভর্তি", "Admission",
    "ভর্তির আবেদন, চক্র ও অফার।", "Admission applications, cycles and offers."],
  "attendance": ["education", "হাজিরা", "Attendance",
    "উপস্থিতি ও ছুটির হিসাব।", "Attendance and leave records."],
  "exam": ["education", "পরীক্ষা", "Exam",
    "পরীক্ষা, উত্তর দেওয়া ও ফলাফল।", "Exams, attempts and results."],
  "fees": ["education", "ফি", "Fees",
    "ফির পরিকল্পনা, চালান ও রসিদ।", "Fee plans, invoices and receipts."],
  "learning": ["education", "শেখা", "Learning",
    "পাঠ, অনুশীলন ও অগ্রগতি।", "Lessons, practice and progress."],
  "courses": ["education", "কোর্স", "Courses",
    "কোর্সের তালিকা, ভর্তি ও সার্টিফিকেট।", "Course catalog, enrolment and certificates."],
  "books": ["education", "বই", "Books",
    "বইয়ের তালিকা, পড়া ও লাইব্রেরি।", "Book catalog, reading and library."],
  "language": ["education", "ভাষা শেখা", "Language learning",
    "ভাষার প্যাক, অনুশীলন ও পুনরাবৃত্তি।", "Language packs, drills and spaced repetition."],
  "wallet": ["money", "ওয়ালেট", "Wallet",
    "ব্যালান্স, পয়েন্ট ও অর্থ লেনদেনের হিসাব।", "Balance, points and money records."],
  "balance": ["money", "ব্যালান্স যাচাই", "Balance",
    "খতিয়ান থেকে আবার হিসাব করা ওয়ালেট ব্যালান্স ও যাচাই।",
    "Wallet balance recomputed from the ledger, with verification."],
  "billing": ["money", "বিলিং", "Billing",
    "সাবস্ক্রিপশন, চালান ও পেমেন্ট গেটওয়ে।", "Subscriptions, invoices and payment gateways."],
  "payments": ["money", "পেমেন্ট", "Payments",
    "পেমেন্ট করা, যাচাই ও ফেরত।", "Making, verifying and refunding payments."],
  "earning": ["money", "আয়", "Earning",
    "ডিজিটাল পণ্য বিক্রি ও আয়ের হিসাব।", "Selling digital products and earnings records."],
  "ads": ["money", "বিজ্ঞাপন", "Ads",
    "বিজ্ঞাপনদাতার অ্যাকাউন্ট ও প্রচার।", "Advertiser accounts and campaigns."],
  "shop": ["market", "দোকান", "Shop",
    "ডিজিটাল পণ্যের দোকান ও অর্ডার।", "Digital-goods storefront and orders."],
  "freelance": ["market", "ফ্রিল্যান্স কাজ", "Freelance",
    "ডিজিটাল কাজের অফার ও অর্ডার।", "Digital-work gigs and orders."],
  "creator": ["market", "ক্রিয়েটর", "Creator",
    "কনটেন্ট প্রকাশ ও দর্শক।", "Publishing content and audience."],
  "portfolio": ["market", "পোর্টফোলিও", "Portfolio",
    "কাজ ও দক্ষতার প্রকাশ্য প্রোফাইল।", "A public profile of work and skills."],
  "jobs": ["market", "চাকরি", "Jobs",
    "চাকরির বিজ্ঞপ্তি ও আবেদন।", "Job listings and applications."],
  "booking": ["market", "বুকিং", "Booking",
    "অনলাইন সেবার সময় বুকিং।", "Booking time for online services."],
  "community": ["community", "কমিউনিটি", "Community",
    "গ্রুপ, পোস্ট ও প্রশ্নোত্তর।", "Groups, posts and questions."],
  "chat": ["community", "চ্যাট", "Chat",
    "বার্তা আদান-প্রদান।", "Messaging between accounts."],
  "communication": ["education", "প্রাতিষ্ঠানিক নোটিশ", "Institution notices",
    "প্রতিষ্ঠানের নোটিশ, লক্ষ্য-দর্শক ও পড়া-চিহ্ন। পর্দা এখনো তৈরি নয়।",
    "Institution notices, audiences and read marks. Screen not built yet."],
  "certificate": ["education", "সার্টিফিকেট", "Certificates",
    "সম্পন্নতার প্রমাণে প্রতিষ্ঠানের সার্টিফিকেট ইস্যু ও যাচাই। পর্দা এখনো তৈরি নয়।",
    "Institution certificates issued from completion records, with public verification. Screen not built yet."],
  "safety": ["education", "শিশু নিরাপত্তা", "Child safety",
    "অভিভাবক সংযোগ, যোগাযোগের নিয়ম ও নিরাপত্তা প্রতিবেদন। পর্দা এখনো তৈরি নয়।",
    "Guardian links, contact rules and safety reports. Screen not built yet."],
  "support": ["community", "সহায়তা", "Support",
    "সহায়তার অনুরোধ ও উত্তর।", "Support requests and replies."],
  "notifications": ["community", "বিজ্ঞপ্তি", "Notifications",
    "আপনার জন্য বিজ্ঞপ্তি।", "Notifications for your account."],
  "site-builder": ["platform", "ওয়েবসাইট তৈরি", "Site builder",
    "প্রতিষ্ঠানের ওয়েবসাইট ও থিম।", "Institution websites and themes."],
  "miniapps": ["platform", "মিনি অ্যাপ", "Mini apps",
    "ছোট অ্যাপের দোকান ও ইনস্টল।", "Mini-app store and installs."],
  "developer": ["platform", "ডেভেলপার", "Developer",
    "থিম/প্লাগইন প্রকাশ ও API কী।", "Publishing themes/plugins and API keys."],
  "domains": ["platform", "ডোমেইন", "Domains",
    "সাবডোমেইন ও নিজস্ব ডোমেইন।", "Subdomains and custom domains."],
  "search": ["platform", "খোঁজ", "Search",
    "প্ল্যাটফর্মজুড়ে খোঁজ।", "Search across the platform."],
  "reputation": ["platform", "সুনাম", "Reputation",
    "বিশ্বাস ও সুনামের হিসাব।", "Trust and reputation records."],
  "files": ["platform", "ফাইল", "Files",
    "ফাইল আপলোড ও সংরক্ষণ।", "File upload and storage."],
  "automation": ["platform", "অটোমেশন", "Automation",
    "স্বয়ংক্রিয় কাজের ধাপ।", "Automated workflows."],
  "analytics": ["platform", "বিশ্লেষণ", "Analytics",
    "ব্যবহারের হিসাব ও প্রতিবেদন।", "Usage records and reports."],
  "audit": ["platform", "নিরীক্ষা লগ", "Audit log",
    "কার্যকলাপের প্রমাণ-লগ।", "Tamper-evident activity log."],
  "ai": ["platform", "কৃত্রিম বুদ্ধিমত্তা", "AI",
    "AI সহায়তা ও শিক্ষক।", "AI assistance and tutoring."],
  "avatars": ["platform", "প্রোফাইল ছবি", "Profile photo",
    "প্রোফাইল ছবি আপলোড ও প্রকাশ।", "Profile photo upload and publishing."],
  "platform": ["platform", "প্ল্যাটফর্ম সুরক্ষা", "Platform safeguards",
    "হার সীমা, মহড়া, ত্রুটি বার্তা, API চুক্তি, তথ্য মডেল ও মাইগ্রেশন।",
    "Rate limits, drills, error messages, API contract, data model and migrations."],
  "design": ["platform", "নকশা ও অ্যাক্সেসিবিলিটি", "Design & accessibility",
    "সবার জন্য ব্যবহারযোগ্য পর্দার নিয়ম ও পরীক্ষার রিপোর্ট।",
    "Accessibility rules and check reports for every screen."],
  "observability": ["platform", "পর্যবেক্ষণ", "Observability",
    "স্বাস্থ্য, ত্রুটি ও সতর্কতার হিসাব।", "Health, error and alert records."],
  "backup": ["platform", "ব্যাকআপ", "Backup",
    "এনক্রিপ্ট করা ব্যাকআপ ও যাচাই।", "Encrypted backups and verification."],
};

export const MODULES = Object.freeze(Object.entries(CATALOG).map(
  ([slug, [group, bnTitle, enTitle, bnBody, enBody]]) => Object.freeze({
    slug, group,
    title: Object.freeze({ bn: bnTitle, en: enTitle }),
    body: Object.freeze({ bn: bnBody, en: enBody }),
  })));

export const MODULE_SLUGS = Object.freeze(MODULES.map((m) => m.slug));

export function moduleBySlug(slug) {
  return MODULES.find((m) => m.slug === slug) ?? null;
}

export function modulesInGroup(group) {
  return MODULES.filter((m) => m.group === group);
}

export function moduleTitle(locale, mod) {
  return mod.title[normalizeLocale(locale)];
}
export function moduleBody(locale, mod) {
  return mod.body[normalizeLocale(locale)];
}

/** Live module state as owned by main.js:
 * { status: "unknown"|"checking"|"ready"|"error",
 *   records: Map<slug, serverRecord> | null,   // from /health/modules
 *   error: { message, code } | null }
 * A server record is { name, status, wired, routes, loadError }.
 * Only a literal `wired: true` from the server counts as wired; a
 * missing record, a failed load or no answer at all never does. */
export const MODULE_STATE_UNKNOWN = Object.freeze(
  { status: "unknown", records: null, error: null });

export function moduleState(modulesState, slug) {
  if (!modulesState || modulesState.status !== "ready" || !modulesState.records) {
    return { kind: "unknown", routes: null, loadErrorCode: null };
  }
  const record = modulesState.records.get(slug);
  if (!record) return { kind: "not-reported", routes: null, loadErrorCode: null };
  if (record.wired === true) {
    return {
      kind: "wired",
      routes: Number.isInteger(record.routes) && record.routes >= 0 ? record.routes : null,
      loadErrorCode: null,
    };
  }
  if (record.status === "load-failed" || record.status === "no-entry") {
    return {
      kind: "load-failed", routes: null,
      loadErrorCode: typeof record.loadError?.code === "string" ? record.loadError.code : null,
    };
  }
  return { kind: "not-wired", routes: null, loadErrorCode: null };
}
