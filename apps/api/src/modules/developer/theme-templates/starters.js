// ধাপ ৬৭২ নিজেদের বানানো মৌলিক স্টার্টার ছাঁচ: কোনো বাইরের বা পেইড
// থিমের নকল নয় — সাধারণ পৃষ্ঠা-কাঠামো ও রঙের ঘোষণা মাত্র, এই
// প্রকল্পের নিজের কোডে লেখা। এগুলোও একই জমা → পর্যালোচনা → প্রকাশ
// গেট পেরিয়ে যাবে; এখানে থাকা মানেই প্রকাশিত নয়।
const base = (over) => ({
  version: "1.0.0", visibility: "public", originalWorkAttestation: true,
  sourceDeclaration: "Designed from scratch for this platform as a plain declarative starter; no external or paid theme was copied.",
  license: "platform-starter", minPlatformVersion: "1.0.0", priceMinor: 0,
  layout: { regions: ["header", "nav", "main", "footer"], mobileStack: true, maxWidth: "72rem" },
  settingsSchema: [
    { key: "accent", type: "color", default: "#0b5d3b" },
    { key: "show_notice", type: "boolean", default: true },
  ],
  ...over,
});
const page = (id, path, titleBn, titleEn, sections) =>
  ({ id, path, titleBn, titleEn, sections });
const sec = (id, type, headingBn, headingEn) => ({ id, type, headingBn, headingEn });

export const ORIGINAL_STARTERS = Object.freeze([
  base({
    slug: "starter-shikkha", category: "education", siteTypes: ["institution", "course"],
    nameBn: "শিক্ষা শুরু", nameEn: "Education Starter",
    descriptionBn: "প্রতিষ্ঠান ও কোর্সের জন্য সহজ শুরু।",
    descriptionEn: "A plain start for institutions and courses.",
    tokens: { "--bg": "#ffffff", "--ink": "#14201a", "--accent": "#0b5d3b", "--on-accent": "#ffffff" },
    contrastPairs: [
      { foreground: "--ink", background: "--bg" },
      { foreground: "--on-accent", background: "--accent" },
    ],
    pages: [
      page("home", "/", "হোম", "Home", [
        sec("welcome", "hero", "স্বাগতম", "Welcome"),
        sec("highlights", "cards", "বিশেষ দিক", "Highlights"),
        sec("notice", "notice", "নোটিশ", "Notice"),
      ]),
      page("courses", "/courses", "কোর্সসমূহ", "Courses", [
        sec("course-list", "list", "কোর্সের তালিকা", "Course list"),
      ]),
      page("contact", "/contact", "যোগাযোগ", "Contact", [
        sec("contact-form", "form_shell", "বার্তা পাঠান", "Send a message"),
      ]),
    ],
    screenshotAltBn: "শিক্ষা ছাঁচের পূর্বরূপ", screenshotAltEn: "Education starter preview",
  }),
  base({
    slug: "starter-dokan", category: "shop", siteTypes: ["shop"],
    nameBn: "দোকান শুরু", nameEn: "Shop Starter",
    descriptionBn: "ছোট দোকানের জন্য সহজ শুরু।",
    descriptionEn: "A plain start for a small shop.",
    tokens: { "--bg": "#fffaf2", "--ink": "#241a10", "--accent": "#8a3b00", "--on-accent": "#ffffff" },
    contrastPairs: [
      { foreground: "--ink", background: "--bg" },
      { foreground: "--on-accent", background: "--accent" },
    ],
    pages: [
      page("home", "/", "হোম", "Home", [
        sec("welcome", "hero", "আমাদের দোকানে স্বাগতম", "Welcome to our shop"),
        sec("featured", "cards", "বাছাই করা পণ্য", "Featured products"),
      ]),
      page("products", "/products", "পণ্যসমূহ", "Products", [
        sec("product-list", "list", "পণ্যের তালিকা", "Product list"),
      ]),
      page("about", "/about", "আমাদের কথা", "About us", [
        sec("story", "text", "আমাদের গল্প", "Our story"),
      ]),
    ],
    screenshotAltBn: "দোকান ছাঁচের পূর্বরূপ", screenshotAltEn: "Shop starter preview",
  }),
  base({
    slug: "starter-porichiti", category: "portfolio", siteTypes: ["portfolio", "creator"],
    nameBn: "পরিচিতি শুরু", nameEn: "Portfolio Starter",
    descriptionBn: "নিজের কাজ দেখানোর সহজ শুরু।",
    descriptionEn: "A plain start for showing your work.",
    tokens: { "--bg": "#f7f8fa", "--ink": "#161c24", "--accent": "#1d4e89", "--on-accent": "#ffffff" },
    contrastPairs: [
      { foreground: "--ink", background: "--bg" },
      { foreground: "--on-accent", background: "--accent" },
    ],
    pages: [
      page("home", "/", "হোম", "Home", [
        sec("intro", "hero", "আমি কে", "Who I am"),
        sec("work", "gallery", "আমার কাজ", "My work"),
      ]),
      page("about", "/about", "আমার কথা", "About me", [
        sec("bio", "text", "সংক্ষিপ্ত পরিচিতি", "Short biography"),
      ]),
    ],
    screenshotAltBn: "পরিচিতি ছাঁচের পূর্বরূপ", screenshotAltEn: "Portfolio starter preview",
  }),
  base({
    slug: "starter-somproday", category: "community", siteTypes: ["community"],
    nameBn: "সম্প্রদায় শুরু", nameEn: "Community Starter",
    descriptionBn: "দল ও সম্প্রদায়ের সহজ শুরু।",
    descriptionEn: "A plain start for groups and communities.",
    tokens: { "--bg": "#ffffff", "--ink": "#1c1a26", "--accent": "#4b2e83", "--on-accent": "#ffffff" },
    contrastPairs: [
      { foreground: "--ink", background: "--bg" },
      { foreground: "--on-accent", background: "--accent" },
    ],
    pages: [
      page("home", "/", "হোম", "Home", [
        sec("welcome", "hero", "একসঙ্গে এগিয়ে চলি", "Moving forward together"),
        sec("updates", "list", "সর্বশেষ খবর", "Latest updates"),
      ]),
      page("rules", "/rules", "নিয়মাবলি", "Rules", [
        sec("rule-list", "text", "সবার জন্য নিয়ম", "Rules for everyone"),
      ]),
    ],
    screenshotAltBn: "সম্প্রদায় ছাঁচের পূর্বরূপ", screenshotAltEn: "Community starter preview",
  }),
  base({
    slug: "starter-onushthan", category: "event", siteTypes: ["event"],
    nameBn: "অনুষ্ঠান শুরু", nameEn: "Event Starter",
    descriptionBn: "অনুষ্ঠানের তথ্য জানানোর সহজ শুরু।",
    descriptionEn: "A plain start for event information.",
    tokens: { "--bg": "#ffffff", "--ink": "#221016", "--accent": "#8c1d40", "--on-accent": "#ffffff" },
    contrastPairs: [
      { foreground: "--ink", background: "--bg" },
      { foreground: "--on-accent", background: "--accent" },
    ],
    pages: [
      page("home", "/", "হোম", "Home", [
        sec("welcome", "hero", "অনুষ্ঠানে স্বাগতম", "Welcome to the event"),
        sec("schedule", "list", "সময়সূচি", "Schedule"),
      ]),
      page("faq", "/faq", "জিজ্ঞাসা", "Questions", [
        sec("faq-list", "faq", "সাধারণ জিজ্ঞাসা", "Common questions"),
      ]),
    ],
    screenshotAltBn: "অনুষ্ঠান ছাঁচের পূর্বরূপ", screenshotAltEn: "Event starter preview",
  }),
  base({
    slug: "starter-sadharan", category: "general", siteTypes: ["general", "ebook"],
    nameBn: "সাধারণ শুরু", nameEn: "General Starter",
    descriptionBn: "যেকোনো সাইটের সহজ শুরু।",
    descriptionEn: "A plain start for any site.",
    tokens: { "--bg": "#ffffff", "--ink": "#1a1a1a", "--accent": "#0b5d3b", "--on-accent": "#ffffff" },
    contrastPairs: [
      { foreground: "--ink", background: "--bg" },
      { foreground: "--on-accent", background: "--accent" },
    ],
    pages: [
      page("home", "/", "হোম", "Home", [
        sec("welcome", "hero", "স্বাগতম", "Welcome"),
        sec("intro", "text", "পরিচিতি", "Introduction"),
        sec("next", "call_to_action", "শুরু করুন", "Get started"),
      ]),
    ],
    screenshotAltBn: "সাধারণ ছাঁচের পূর্বরূপ", screenshotAltEn: "General starter preview",
  }),
]);
/** প্রতিবার গভীর অনুলিপি: মূল তালিকা বদলানো যাবে না। */
export const originalStarterTemplates = () => structuredClone(ORIGINAL_STARTERS);
