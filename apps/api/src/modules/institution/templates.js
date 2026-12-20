/**
 * Onboarding templates for EVERY education institution type (aligned with
 * tenant module kinds). Non-education kinds (shop, creator_space) are
 * rejected here — they do not onboard classes/sections/subjects/terms.
 *
 * A template is a *starting structure the admin selects from*, not an
 * official curriculum claim: class/section/subject/term defaults are
 * editable after onboarding, and every selection is validated against the
 * template (unknown codes are rejected, never silently invented).
 *
 * Class:   { code, nameEn, nameBn, ordinal, stage, sections?, subjects? }
 *          sections/subjects override the type defaults for that class
 *          (e.g. HSC streams as sections, group subjects in class 9-10).
 * Subject: { code, nameEn, nameBn, kind: "compulsory" | "optional" }
 * Terms:   default term pattern per type (count + naming); dates are
 *          derived from the academic year and can be overridden.
 */

const S = (code, nameEn, nameBn, kind = "compulsory") => ({ code, nameEn, nameBn, kind });
const C = (code, nameEn, nameBn, ordinal, stage, extra = {}) =>
  ({ code, nameEn, nameBn, ordinal, stage, ...extra });

const BANGLA = S("bangla", "Bangla", "বাংলা");
const ENGLISH = S("english", "English", "ইংরেজি");
const MATH = S("math", "Mathematics", "গণিত");
const SCIENCE = S("science", "Science", "বিজ্ঞান");
const BGS = S("bgs", "Bangladesh & Global Studies", "বাংলাদেশ ও বিশ্বপরিচয়");
const RELIGION = S("religion", "Religion & Moral Education", "ধর্ম ও নৈতিক শিক্ষা");
const ICT = S("ict", "ICT", "তথ্য ও যোগাযোগ প্রযুক্তি");
const ARTS = S("arts", "Arts & Crafts", "চারু ও কারুকলা", "optional");
const PHYSICAL = S("physical", "Physical Education", "শারীরিক শিক্ষা", "optional");

const PRIMARY_SUBJECTS = [BANGLA, ENGLISH, MATH, SCIENCE, BGS, RELIGION, ARTS, PHYSICAL];
const JUNIOR_SUBJECTS = [BANGLA, ENGLISH, MATH, SCIENCE, BGS, RELIGION, ICT, ARTS, PHYSICAL];
// Class 9-10 group subjects ride on the common core; group is a section.
const SSC_COMMON = [BANGLA, ENGLISH, MATH, BGS, RELIGION, ICT];
const SSC_SECTIONS = ["Science", "Humanities", "Business Studies"];
const SSC_GROUP_SUBJECTS = {
  Science: [S("physics", "Physics", "পদার্থবিজ্ঞান"), S("chemistry", "Chemistry", "রসায়ন"),
    S("biology", "Biology", "জীববিজ্ঞান", "optional"), S("higher-math", "Higher Mathematics", "উচ্চতর গণিত", "optional")],
  Humanities: [S("history", "History of Bangladesh", "বাংলাদেশের ইতিহাস"),
    S("geography", "Geography & Environment", "ভূগোল ও পরিবেশ"),
    S("civics", "Civics & Citizenship", "পৌরনীতি ও নাগরিকতা", "optional")],
  "Business Studies": [S("accounting", "Accounting", "হিসাববিজ্ঞান"),
    S("finance", "Finance & Banking", "ফিন্যান্স ও ব্যাংকিং"),
    S("entrepreneurship", "Entrepreneurship", "ব্যবসায় উদ্যোগ", "optional")],
};
const HSC_SECTIONS = ["Science", "Humanities", "Business Studies"];
const HSC_COMMON = [BANGLA, ENGLISH, ICT];
const HSC_GROUP_SUBJECTS = {
  Science: [S("physics", "Physics", "পদার্থবিজ্ঞান"), S("chemistry", "Chemistry", "রসায়ন"),
    S("biology", "Biology", "জীববিজ্ঞান", "optional"), S("higher-math", "Higher Mathematics", "উচ্চতর গণিত", "optional")],
  Humanities: [S("history", "History", "ইতিহাস"), S("geography", "Geography", "ভূগোল"),
    S("logic", "Logic", "যুক্তিবিদ্যা", "optional"), S("islamic-history", "Islamic History & Culture", "ইসলামের ইতিহাস ও সংস্কৃতি", "optional")],
  "Business Studies": [S("accounting", "Accounting", "হিসাববিজ্ঞান"),
    S("business-org", "Business Organization & Management", "ব্যবসায় সংগঠন ও ব্যবস্থাপনা"),
    S("finance", "Finance, Banking & Insurance", "ফিন্যান্স, ব্যাংকিং ও বীমা", "optional")],
};

const numbered = (from, to, stage, subjects, extra = {}) =>
  Array.from({ length: to - from + 1 }, (_, i) => from + i).map((n) =>
    C(`class-${n}`, `Class ${n}`, `${n}ম শ্রেণি`, n, stage, { subjects, ...extra }));

const sscClasses = () => [9, 10].map((n) => C(`class-${n}`, `Class ${n}`, `${n}ম শ্রেণি`, n, "secondary",
  { sections: SSC_SECTIONS, subjects: SSC_COMMON, groupSubjects: SSC_GROUP_SUBJECTS }));
const hscClasses = () => [11, 12].map((n) =>
  C(`class-${n}`, n === 11 ? "HSC 1st Year" : "HSC 2nd Year",
    n === 11 ? "এইচএসসি ১ম বর্ষ" : "এইচএসসি ২য় বর্ষ", n, "higher_secondary",
    { sections: HSC_SECTIONS, subjects: HSC_COMMON, groupSubjects: HSC_GROUP_SUBJECTS }));

/** University departments / polytechnic technologies the admin can select.
 *  Classes are generated per department/technology × year/semester. */
export const UNIVERSITY_DEPARTMENTS = Object.freeze([
  { code: "cse", nameEn: "Computer Science & Engineering", nameBn: "কম্পিউটার সায়েন্স ও ইঞ্জিনিয়ারিং",
    subjects: [S("programming", "Programming Fundamentals", "প্রোগ্রামিং"), S("data-structures", "Data Structures", "ডেটা স্ট্রাকচার"), MATH, ENGLISH] },
  { code: "eee", nameEn: "Electrical & Electronic Engineering", nameBn: "তড়িৎ ও ইলেকট্রনিক প্রকৌশল",
    subjects: [S("circuits", "Electrical Circuits", "বৈদ্যুতিক বর্তনী"), S("electronics", "Electronics", "ইলেকট্রনিক্স"), MATH, ENGLISH] },
  { code: "bba", nameEn: "Business Administration", nameBn: "ব্যবসায় প্রশাসন",
    subjects: [S("management", "Principles of Management", "ব্যবস্থাপনা"), S("marketing", "Marketing", "বিপণন"), S("accounting", "Accounting", "হিসাববিজ্ঞান"), ENGLISH] },
  { code: "english-dept", nameEn: "English", nameBn: "ইংরেজি",
    subjects: [S("literature", "English Literature", "ইংরেজি সাহিত্য"), S("linguistics", "Linguistics", "ভাষাবিজ্ঞান"), BANGLA] },
  { code: "bangla-dept", nameEn: "Bangla", nameBn: "বাংলা",
    subjects: [S("bangla-literature", "Bangla Literature", "বাংলা সাহিত্য"), S("bangla-grammar", "Bangla Grammar", "বাংলা ব্যাকরণ"), ENGLISH] },
  { code: "economics", nameEn: "Economics", nameBn: "অর্থনীতি",
    subjects: [S("microeconomics", "Microeconomics", "ব্যষ্টিক অর্থনীতি"), S("macroeconomics", "Macroeconomics", "সামষ্টিক অর্থনীতি"), MATH, ENGLISH] },
  { code: "law", nameEn: "Law", nameBn: "আইন",
    subjects: [S("jurisprudence", "Jurisprudence", "আইনশাস্ত্র"), S("constitutional-law", "Constitutional Law", "সাংবিধানিক আইন"), ENGLISH] },
  { code: "pharmacy", nameEn: "Pharmacy", nameBn: "ফার্মেসি",
    subjects: [S("pharmaceutics", "Pharmaceutics", "ফার্মাসিউটিক্স"), S("pharmacology", "Pharmacology", "ফার্মাকোলজি"), S("chemistry", "Chemistry", "রসায়ন"), ENGLISH] },
]);

export const POLYTECHNIC_TECHNOLOGIES = Object.freeze([
  { code: "computer", nameEn: "Computer Technology", nameBn: "কম্পিউটার টেকনোলজি",
    subjects: [S("programming", "Programming", "প্রোগ্রামিং"), S("hardware", "Computer Hardware", "কম্পিউটার হার্ডওয়্যার"), MATH, ENGLISH] },
  { code: "civil", nameEn: "Civil Technology", nameBn: "সিভিল টেকনোলজি",
    subjects: [S("surveying", "Surveying", "জরিপ"), S("construction", "Construction", "নির্মাণ"), MATH, ENGLISH] },
  { code: "electrical", nameEn: "Electrical Technology", nameBn: "ইলেকট্রিক্যাল টেকনোলজি",
    subjects: [S("circuits", "Electrical Circuits", "বৈদ্যুতিক বর্তনী"), S("machines", "Electrical Machines", "বৈদ্যুতিক মেশিন"), MATH, ENGLISH] },
  { code: "mechanical", nameEn: "Mechanical Technology", nameBn: "মেকানিক্যাল টেকনোলজি",
    subjects: [S("thermodynamics", "Thermodynamics", "তাপগতিবিদ্যা"), S("drawing", "Engineering Drawing", "প্রকৌশল অঙ্কন"), MATH, ENGLISH] },
  { code: "electronics", nameEn: "Electronics Technology", nameBn: "ইলেকট্রনিক্স টেকনোলজি",
    subjects: [S("electronics", "Electronics", "ইলেকট্রনিক্স"), S("digital", "Digital Electronics", "ডিজিটাল ইলেকট্রনিক্স"), MATH, ENGLISH] },
  { code: "architecture", nameEn: "Architecture Technology", nameBn: "আর্কিটেকচার টেকনোলজি",
    subjects: [S("drawing", "Architectural Drawing", "স্থাপত্য অঙ্কন"), S("design", "Design Studio", "ডিজাইন স্টুডিও"), MATH, ENGLISH] },
]);

const MADRASA_SUBJECTS = [S("quran", "Quran & Tajweed", "কুরআন ও তাজউইদ"),
  S("arabic", "Arabic", "আরবি"), BANGLA, ENGLISH, MATH];
const MADRASA_SENIOR = [...MADRASA_SUBJECTS,
  S("fiqh", "Fiqh", "ফিকহ"), S("hadith", "Hadith", "হাদিস"), S("aqaid", "Aqaid & Fiqh", "আকাইদ ও ফিকহ")];

export const INSTITUTION_TYPES = Object.freeze([
  "kindergarten", "primary_school", "school", "college", "school_and_college",
  "madrasa", "university", "polytechnic", "coaching", "custom",
]);

/**
 * Per-type template. `classes` is a function because university/polytechnic
 * classes depend on selected departments/technologies and years/semesters.
 * `terms`: { count, nameEn(i), nameBn(i), startMonth } — academic-year
 * anchored; admin may override count/names/dates at onboarding.
 * `defaultSections`: section names when a class defines none.
 */
export const TEMPLATES = Object.freeze({
  kindergarten: {
    classes: () => [
      C("play", "Play Group", "প্লে গ্রুপ", 1, "pre_primary"),
      C("nursery", "Nursery", "নার্সারি", 2, "pre_primary"),
      C("kg", "Kindergarten", "কেজি", 3, "pre_primary"),
    ],
    subjects: [BANGLA, ENGLISH, MATH, S("drawing", "Drawing", "অঙ্কন", "optional"),
      S("rhymes", "Rhymes & Songs", "ছড়া ও গান", "optional")],
    defaultSections: ["A"],
    terms: { count: 3, label: "Term", labelBn: "টার্ম", startMonth: 1 },
  },
  primary_school: {
    classes: () => numbered(1, 5, "primary", PRIMARY_SUBJECTS),
    subjects: PRIMARY_SUBJECTS, defaultSections: ["A", "B"],
    terms: { count: 3, label: "Term", labelBn: "টার্ম", startMonth: 1 },
  },
  school: {
    classes: () => [...numbered(6, 8, "junior_secondary", JUNIOR_SUBJECTS), ...sscClasses()],
    subjects: JUNIOR_SUBJECTS, defaultSections: ["A", "B"],
    terms: { count: 3, label: "Term", labelBn: "টার্ম", startMonth: 1 },
  },
  college: {
    classes: () => hscClasses(),
    subjects: HSC_COMMON, defaultSections: HSC_SECTIONS,
    terms: { count: 2, label: "Term", labelBn: "টার্ম", startMonth: 7 },
  },
  school_and_college: {
    classes: () => [...numbered(6, 8, "junior_secondary", JUNIOR_SUBJECTS), ...sscClasses(), ...hscClasses()],
    subjects: JUNIOR_SUBJECTS, defaultSections: ["A", "B"],
    terms: { count: 3, label: "Term", labelBn: "টার্ম", startMonth: 1 },
  },
  madrasa: {
    classes: () => [
      ...numbered(1, 5, "ebtedayee", MADRASA_SUBJECTS).map((c) =>
        ({ ...c, code: `ebtedayee-${c.ordinal}`, nameEn: `Ebtedayee ${c.ordinal}`, nameBn: `ইবতেদায়ি ${c.ordinal}ম` })),
      ...numbered(6, 10, "dakhil", MADRASA_SENIOR).map((c) =>
        ({ ...c, code: `dakhil-${c.ordinal}`, nameEn: `Dakhil ${c.ordinal}`, nameBn: `দাখিল ${c.ordinal}ম` })),
      C("alim-1", "Alim 1st Year", "আলিম ১ম বর্ষ", 11, "alim",
        { sections: ["General", "Science"], subjects: MADRASA_SENIOR }),
      C("alim-2", "Alim 2nd Year", "আলিম ২য় বর্ষ", 12, "alim",
        { sections: ["General", "Science"], subjects: MADRASA_SENIOR }),
      C("fazil-1", "Fazil 1st Year", "ফাজিল ১ম বর্ষ", 13, "fazil", { subjects: MADRASA_SENIOR }),
      C("fazil-2", "Fazil 2nd Year", "ফাজিল ২য় বর্ষ", 14, "fazil", { subjects: MADRASA_SENIOR }),
      C("fazil-3", "Fazil 3rd Year", "ফাজিল ৩য় বর্ষ", 15, "fazil", { subjects: MADRASA_SENIOR }),
      C("kamil-1", "Kamil 1st Year", "কামিল ১ম বর্ষ", 16, "kamil", { subjects: MADRASA_SENIOR }),
      C("kamil-2", "Kamil 2nd Year", "কামিল ২য় বর্ষ", 17, "kamil", { subjects: MADRASA_SENIOR }),
    ],
    subjects: MADRASA_SUBJECTS, defaultSections: ["A"],
    terms: { count: 2, label: "Term", labelBn: "টার্ম", startMonth: 1 },
  },
  university: {
    // selectedUnits = department codes; years 1-4 × 2 semesters per dept.
    unitCatalog: UNIVERSITY_DEPARTMENTS, unitLabel: "department",
    classes: (units) => units.flatMap((d) =>
      [1, 2, 3, 4].flatMap((y) => [1, 2].map((sem) =>
        C(`${d.code}-y${y}s${sem}`, `${d.nameEn} — Year ${y} Semester ${sem}`,
          `${d.nameBn} — ${y}ম বর্ষ ${sem}ম সেমিস্টার`, (y - 1) * 2 + sem, "undergraduate",
          { unitCode: d.code, subjects: d.subjects })))),
    subjects: [], defaultSections: ["A"],
    terms: { count: 2, label: "Semester", labelBn: "সেমিস্টার", startMonth: 1 },
  },
  polytechnic: {
    unitCatalog: POLYTECHNIC_TECHNOLOGIES, unitLabel: "technology",
    classes: (units) => units.flatMap((t) =>
      [1, 2, 3, 4, 5, 6, 7, 8].map((sem) =>
        C(`${t.code}-sem${sem}`, `${t.nameEn} — Semester ${sem}`,
          `${t.nameBn} — ${sem}ম সেমিস্টার`, sem, "diploma",
          { unitCode: t.code, subjects: t.subjects }))),
    subjects: [], defaultSections: ["A", "B"],
    terms: { count: 2, label: "Semester", labelBn: "সেমিস্টার", startMonth: 1 },
  },
  coaching: {
    classes: () => [
      ...numbered(6, 10, "school_batch", [BANGLA, ENGLISH, MATH, SCIENCE, ICT])
        .map((c) => ({ ...c, code: `batch-${c.ordinal}`, nameEn: `Class ${c.ordinal} Batch`, nameBn: `${c.ordinal}ম শ্রেণি ব্যাচ` })),
      C("batch-ssc", "SSC Batch", "এসএসসি ব্যাচ", 11, "exam_batch",
        { sections: SSC_SECTIONS, subjects: SSC_COMMON, groupSubjects: SSC_GROUP_SUBJECTS }),
      C("batch-hsc", "HSC Batch", "এইচএসসি ব্যাচ", 12, "exam_batch",
        { sections: HSC_SECTIONS, subjects: HSC_COMMON, groupSubjects: HSC_GROUP_SUBJECTS }),
      C("batch-admission", "Admission Batch", "ভর্তি ব্যাচ", 13, "admission_batch",
        { sections: ["Medical", "Engineering", "University"],
          subjects: [BANGLA, ENGLISH, MATH, S("physics", "Physics", "পদার্থবিজ্ঞান"),
            S("chemistry", "Chemistry", "রসায়ন"), S("biology", "Biology", "জীববিজ্ঞান"), S("gk", "General Knowledge", "সাধারণ জ্ঞান")] }),
      C("batch-job", "Job Preparation Batch", "চাকরি প্রস্তুতি ব্যাচ", 14, "job_batch",
        { sections: ["BCS", "Bank", "Primary"],
          subjects: [BANGLA, ENGLISH, MATH, S("gk", "General Knowledge", "সাধারণ জ্ঞান"), ICT] }),
    ],
    subjects: [BANGLA, ENGLISH, MATH], defaultSections: ["Morning", "Evening"],
    terms: { count: 4, label: "Batch Term", labelBn: "ব্যাচ টার্ম", startMonth: 1 },
  },
  custom: {
    // No invented structure: admin must supply explicit classes.
    classes: () => [], subjects: [], defaultSections: ["A"],
    terms: { count: 2, label: "Term", labelBn: "টার্ম", startMonth: 1 },
  },
});
