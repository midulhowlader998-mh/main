// Website-draft catalog (steps 231-235): institution types, default
// pages and original themes. Themes are tokens only — switching or
// retiring a theme never touches page text or institution facts.
export const INSTITUTION_TYPES = Object.freeze({
  kindergarten: { bn: "কিন্ডারগার্টেন", en: "Kindergarten", minors: true },
  primary_school: { bn: "প্রাথমিক বিদ্যালয়", en: "Primary school", minors: true },
  school: { bn: "বিদ্যালয়", en: "School", minors: true },
  college: { bn: "কলেজ", en: "College", minors: false },
  school_and_college: { bn: "স্কুল ও কলেজ", en: "School and college", minors: true },
  madrasa: { bn: "মাদ্রাসা", en: "Madrasa", minors: true },
  university: { bn: "বিশ্ববিদ্যালয়", en: "University", minors: false },
  polytechnic: { bn: "পলিটেকনিক", en: "Polytechnic", minors: false },
  coaching: { bn: "কোচিং", en: "Coaching centre", minors: true },
  custom: { bn: "কাস্টম প্রতিষ্ঠান", en: "Custom institution", minors: false },
});

// Titles only, empty bodies: no invented teachers, results or claims.
export const DEFAULT_PAGES = Object.freeze([
  { slug: "home", titleBn: "প্রচ্ছদ", titleEn: "Home" },
  { slug: "about", titleBn: "আমাদের সম্পর্কে", titleEn: "About us" },
  { slug: "admissions", titleBn: "ভর্তি", titleEn: "Admissions" },
  { slug: "academics", titleBn: "শিক্ষা কার্যক্রম", titleEn: "Academics" },
  { slug: "teachers", titleBn: "শিক্ষকবৃন্দ", titleEn: "Teachers" },
  { slug: "notices", titleBn: "নোটিশ", titleEn: "Notices" },
  { slug: "results", titleBn: "ফলাফল", titleEn: "Results" },
  { slug: "contact", titleBn: "যোগাযোগ", titleEn: "Contact" },
]);

export const THEMES = Object.freeze([
  { id: "classic-green", nameBn: "ধ্রুপদি সবুজ", nameEn: "Classic green",
    tokens: { primary: "#14532d", surface: "#f7f5ee", text: "#1a1a1a" }, available: true },
  { id: "modern-blue", nameBn: "আধুনিক নীল", nameEn: "Modern blue",
    tokens: { primary: "#1e40af", surface: "#f8fafc", text: "#0f172a" }, available: true },
  { id: "warm-paper", nameBn: "উষ্ণ কাগজ", nameEn: "Warm paper",
    tokens: { primary: "#92400e", surface: "#fffbeb", text: "#292524" }, available: true },
  { id: "minimal-slate", nameBn: "সরল স্লেট", nameEn: "Minimal slate",
    tokens: { primary: "#334155", surface: "#ffffff", text: "#111827" }, available: true },
  { id: "deep-maroon", nameBn: "গভীর মেরুন", nameEn: "Deep maroon",
    tokens: { primary: "#7f1d1d", surface: "#fff7f7", text: "#1f2937" }, available: true },
]);
export const DEFAULT_THEME_ID = "classic-green";
export const MAX_PAGES = 30;
export const MAX_MEDIA_BYTES = 5 * 1024 * 1024;
export const MEDIA_MIME = Object.freeze(["image/png", "image/jpeg", "image/webp"]);
