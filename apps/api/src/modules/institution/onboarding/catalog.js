// Institution onboarding catalog (steps 206-210): every education
// type gets its own profile — one type's structure is never imposed
// on another. Labels bn+en; `minors` marks types that may hold
// children (child-safety gate before publication); `selection`
// names what the structure step must collect for that type.
export const INSTITUTION_TYPE_PROFILES = Object.freeze({
  kindergarten: { bn: "কিন্ডারগার্টেন", en: "Kindergarten",
    minors: true, selection: "classes", eiinApplicable: false },
  primary_school: { bn: "প্রাথমিক বিদ্যালয়", en: "Primary school",
    minors: true, selection: "classes", eiinApplicable: true },
  school: { bn: "বিদ্যালয়", en: "School",
    minors: true, selection: "classes", eiinApplicable: true },
  college: { bn: "কলেজ", en: "College",
    minors: false, selection: "classes", eiinApplicable: true },
  school_and_college: { bn: "স্কুল ও কলেজ", en: "School and college",
    minors: true, selection: "classes", eiinApplicable: true },
  madrasa: { bn: "মাদ্রাসা", en: "Madrasa",
    minors: true, selection: "classes", eiinApplicable: true },
  university: { bn: "বিশ্ববিদ্যালয়", en: "University",
    minors: false, selection: "departments", eiinApplicable: false },
  polytechnic: { bn: "পলিটেকনিক", en: "Polytechnic",
    minors: false, selection: "technologies", eiinApplicable: true },
  coaching: { bn: "কোচিং", en: "Coaching centre",
    minors: true, selection: "batches", eiinApplicable: false },
  custom: { bn: "কাস্টম প্রতিষ্ঠান", en: "Custom institution",
    minors: false, selection: "customClasses", eiinApplicable: false },
});
export const ONBOARDING_TYPES =
  Object.freeze(Object.keys(INSTITUTION_TYPE_PROFILES));

// Mandatory wizard steps, in order. EIIN documents / theme polish
// may come later; these five gate completion and publication.
export const ONBOARDING_STEPS = Object.freeze([
  "profile", "subdomain", "structure", "admin", "website",
]);
export const STEP_LABELS = Object.freeze({
  profile: { bn: "প্রতিষ্ঠানের তথ্য", en: "Institution profile" },
  subdomain: { bn: "Subdomain দাবি", en: "Claim subdomain" },
  structure: { bn: "শ্রেণি/বিভাগ কাঠামো", en: "Class/department structure" },
  admin: { bn: "প্রশাসক নির্ধারণ", en: "Designate administrator" },
  website: { bn: "খসড়া ওয়েবসাইট", en: "Draft website" },
});

// Draft website pages: titles only, derived from the institution's
// own name. No invented teachers, results or notices — empty pages
// stay honestly empty until the institution fills them.
export const WEBSITE_PAGES = Object.freeze([
  { slug: "home", bn: "প্রচ্ছদ", en: "Home" },
  { slug: "about", bn: "আমাদের সম্পর্কে", en: "About us" },
  { slug: "admissions", bn: "ভর্তি", en: "Admissions" },
  { slug: "academics", bn: "শিক্ষা কার্যক্রম", en: "Academics" },
  { slug: "teachers", bn: "শিক্ষকবৃন্দ", en: "Teachers" },
  { slug: "notices", bn: "নোটিশ", en: "Notices" },
  { slug: "results", bn: "ফলাফল", en: "Results" },
  { slug: "contact", bn: "যোগাযোগ", en: "Contact" },
]);

// Reserved subdomain words: system panels and trust words an
// institution must never claim (official/government impersonation).
export const RESERVED_SUBDOMAINS = Object.freeze([
  "admin", "api", "app", "auth", "dashboard", "developer", "ebook",
  "gov", "government", "help", "institute", "login", "mail",
  "ministry", "official", "ops", "platform", "register", "root",
  "student", "support", "system", "teacher", "www",
]);
