// Empty-state registry (steps 361-365): honest templates for every
// list screen. An empty state says why there is nothing and what the
// real next step is -- it never fills the screen with demo students,
// demo scores or demo products. Both locales are mandatory for every
// template; a message without its pair cannot be registered.
// States are distinct and never collapsed into each other:
//   empty           permitted, loaded, genuinely nothing yet
//   filtered_empty  permitted, loaded, the filter matched nothing
//   blocked         a dependency/feature is unavailable (not empty)
//   error           loading failed (not empty, never shown as empty)
//   no_permission   viewer may not see this (reveals nothing about
//                   whether data exists behind it)
//   loading         not loaded yet (never claims empty)
export const EMPTY_STATES = Object.freeze([
  "empty", "filtered_empty", "blocked", "error", "no_permission", "loading",
]);
export const CONTEXTS = Object.freeze([
  "course_list", "mistake_notebook", "results",
  "dashboard_card", "shop_list", "generic_list",
]);
export const CONTEXT_RE = /^[a-z][a-z0-9_]{1,47}$/;
// Next-action destinations are internal paths only: no scheme, no
// protocol-relative URL, no traversal, no query smuggling tenant ids.
export const HREF_RE = /^\/(?!\/)[a-z0-9\-_/]*$/;
const FAKE_WORDS = /(demo|sample|placeholder|নমুনা|সাজানো)/i;

const t = (context, state, href, actionType, bn, en) => Object.freeze({
  context, state, tenantId: null,
  nextAction: Object.freeze({ href, type: actionType }),
  messages: Object.freeze({
    bn: Object.freeze(bn), en: Object.freeze(en),
  }),
});

// Per-context templates for the two genuinely-empty states.
export const CONTEXT_TEMPLATES = Object.freeze([
  t("course_list", "empty", "/courses", "navigate",
    { title: "এখনো কোনো কোর্স নেই",
      message: "আপনার তালিকায় এখনো কোনো কোর্স যোগ হয়নি। কোর্স বেছে নিলে এখানে দেখা যাবে।",
      actionLabel: "কোর্স দেখুন" },
    { title: "No courses yet",
      message: "No course has been added to your list yet. Courses you choose will appear here.",
      actionLabel: "Browse courses" }),
  t("course_list", "filtered_empty", "/courses", "clear_filter",
    { title: "এই ছাঁকনিতে কোনো কোর্স মেলেনি",
      message: "ছাঁকনি বদলালে বা মুছে দিলে সব কোর্স আবার দেখা যাবে।",
      actionLabel: "ছাঁকনি মুছুন" },
    { title: "No courses match this filter",
      message: "Change or clear the filter to see all courses again.",
      actionLabel: "Clear filter" }),
  t("mistake_notebook", "empty", "/practice", "navigate",
    { title: "ভুলের খাতা এখনো খালি",
      message: "অনুশীলনে কোনো ভুল হলে তা এখানে জমা হবে, যাতে পরে আবার দেখতে পারেন।",
      actionLabel: "অনুশীলন শুরু করুন" },
    { title: "Your mistake notebook is empty",
      message: "Mistakes from practice will be saved here so you can review them later.",
      actionLabel: "Start practising" }),
  t("mistake_notebook", "filtered_empty", "/mistakes", "clear_filter",
    { title: "এই ছাঁকনিতে কোনো ভুল মেলেনি",
      message: "ছাঁকনি মুছে দিলে জমা হওয়া সব ভুল আবার দেখা যাবে।",
      actionLabel: "ছাঁকনি মুছুন" },
    { title: "No mistakes match this filter",
      message: "Clear the filter to see all saved mistakes again.",
      actionLabel: "Clear filter" }),
  t("results", "empty", "/exams", "navigate",
    { title: "এখনো কোনো ফলাফল নেই",
      message: "কোনো পরীক্ষা শেষ হলে তার ফলাফল এখানে দেখা যাবে।",
      actionLabel: "পরীক্ষা দেখুন" },
    { title: "No results yet",
      message: "When an exam is finished, its result will appear here.",
      actionLabel: "View exams" }),
  t("results", "filtered_empty", "/results", "clear_filter",
    { title: "এই ছাঁকনিতে কোনো ফলাফল মেলেনি",
      message: "ছাঁকনি মুছে দিলে সব ফলাফল আবার দেখা যাবে।",
      actionLabel: "ছাঁকনি মুছুন" },
    { title: "No results match this filter",
      message: "Clear the filter to see all results again.",
      actionLabel: "Clear filter" }),
  t("dashboard_card", "empty", "/dashboard", "navigate",
    { title: "এই কার্ডে এখনো তথ্য নেই",
      message: "সংশ্লিষ্ট কাজ শুরু হলে আসল তথ্য এখানে দেখা যাবে।",
      actionLabel: "ড্যাশবোর্ডে যান" },
    { title: "Nothing on this card yet",
      message: "Real information will appear here once the related activity begins.",
      actionLabel: "Go to dashboard" }),
  t("dashboard_card", "filtered_empty", "/dashboard", "clear_filter",
    { title: "এই ছাঁকনিতে কিছু মেলেনি",
      message: "ছাঁকনি মুছে দিলে কার্ডের সব তথ্য আবার দেখা যাবে।",
      actionLabel: "ছাঁকনি মুছুন" },
    { title: "Nothing matches this filter",
      message: "Clear the filter to see everything on this card again.",
      actionLabel: "Clear filter" }),
  t("shop_list", "empty", "/shop", "navigate",
    { title: "দোকানে এখনো কোনো পণ্য নেই",
      message: "পণ্য যোগ হলে এখানে দেখা যাবে। এখন কেনার মতো কিছু নেই।",
      actionLabel: "দোকান দেখুন" },
    { title: "No products in the shop yet",
      message: "Products will appear here when added. There is nothing to buy right now.",
      actionLabel: "View shop" }),
  t("shop_list", "filtered_empty", "/shop", "clear_filter",
    { title: "এই ছাঁকনিতে কোনো পণ্য মেলেনি",
      message: "ছাঁকনি মুছে দিলে সব পণ্য আবার দেখা যাবে।",
      actionLabel: "ছাঁকনি মুছুন" },
    { title: "No products match this filter",
      message: "Clear the filter to see all products again.",
      actionLabel: "Clear filter" }),
  t("generic_list", "empty", "/", "navigate",
    { title: "এখানে এখনো কিছু নেই",
      message: "নতুন কিছু যোগ হলে এখানে দেখা যাবে।",
      actionLabel: "মূল পাতায় যান" },
    { title: "Nothing here yet",
      message: "New items will appear here when they are added.",
      actionLabel: "Go to home" }),
  t("generic_list", "filtered_empty", "/", "clear_filter",
    { title: "এই ছাঁকনিতে কিছু মেলেনি",
      message: "ছাঁকনি মুছে দিলে সবকিছু আবার দেখা যাবে।",
      actionLabel: "ছাঁকনি মুছুন" },
    { title: "Nothing matches this filter",
      message: "Clear the filter to see everything again.",
      actionLabel: "Clear filter" }),
]);

// Context-independent templates for the non-empty states. They are
// deliberately generic: error/blocked/no-permission wording must not
// hint at what data exists, how much, or whose it is.
export const STATE_TEMPLATES = Object.freeze([
  t("generic_list", "blocked", "/dashboard", "navigate",
    { title: "এই অংশ এখন ব্যবহার করা যাচ্ছে না",
      message: "প্রয়োজনীয় সেবা এখন পাওয়া যাচ্ছে না বলে এই অংশ দেখানো যাচ্ছে না। এটি খালি থাকার কারণে নয়।",
      actionLabel: "ড্যাশবোর্ডে যান" },
    { title: "This section is unavailable",
      message: "A required service is unavailable, so this section cannot be shown. This is not because it is empty.",
      actionLabel: "Go to dashboard" }),
  t("generic_list", "error", null, "retry",
    { title: "তথ্য আনা যায়নি",
      message: "তথ্য আনতে সমস্যা হয়েছে। এর মানে এই নয় যে এখানে কিছু নেই। আবার চেষ্টা করুন।",
      actionLabel: "আবার চেষ্টা করুন" },
    { title: "Could not load",
      message: "Loading failed. That does not mean there is nothing here. Please try again.",
      actionLabel: "Try again" }),
  t("generic_list", "no_permission", "/dashboard", "navigate",
    { title: "এই অংশ দেখার অনুমতি নেই",
      message: "আপনার ভূমিকা দিয়ে এই অংশ দেখা যায় না। অনুমতি দরকার হলে প্রতিষ্ঠানের প্রশাসকের সঙ্গে যোগাযোগ করুন।",
      actionLabel: "ড্যাশবোর্ডে যান" },
    { title: "You do not have access to this section",
      message: "Your role cannot view this section. Contact your institution administrator if you need access.",
      actionLabel: "Go to dashboard" }),
  t("generic_list", "loading", null, "none",
    { title: "তথ্য আনা হচ্ছে",
      message: "অপেক্ষা করুন, তথ্য আনা হচ্ছে।",
      actionLabel: "" },
    { title: "Loading",
      message: "Please wait while information is loaded.",
      actionLabel: "" }),
]);

export const CORE_TEMPLATES = Object.freeze(
  [...CONTEXT_TEMPLATES, ...STATE_TEMPLATES]);

export function validateTemplate(entry) {
  const problems = [];
  if (!entry || typeof entry !== "object") return ["not_an_object"];
  if (!CONTEXT_RE.test(entry.context ?? "")) problems.push("bad_context");
  if (!EMPTY_STATES.includes(entry.state)) problems.push("bad_state");
  if (entry.tenantId !== null && entry.tenantId !== undefined &&
      (typeof entry.tenantId !== "string" || !entry.tenantId ||
       entry.tenantId.length > 128)) problems.push("bad_tenant");
  const action = entry.nextAction ?? {};
  if (!["navigate", "clear_filter", "retry", "none"].includes(action.type))
    problems.push("bad_action_type");
  if (action.type === "navigate" || action.type === "clear_filter") {
    if (typeof action.href !== "string" || !HREF_RE.test(action.href) ||
        action.href.includes("..")) problems.push("bad_href");
  } else if (action.href !== null && action.href !== undefined) {
    problems.push("href_not_allowed_for_action");
  }
  for (const locale of ["bn", "en"]) {
    const m = entry.messages?.[locale];
    if (!m) { problems.push(`missing_${locale}`); continue; }
    for (const field of ["title", "message"]) {
      const v = m[field];
      if (typeof v !== "string" || !v.trim() || v.length > 280)
        problems.push(`bad_${locale}_${field}`);
      else {
        if (FAKE_WORDS.test(v)) problems.push(`fake_word_${locale}_${field}`);
        // No digits in empty-state copy: a number here would be an
        // invented count presented as if it were real data.
        if (/[0-9০-৯]/.test(v)) problems.push(`digit_${locale}_${field}`);
      }
    }
    if (locale === "bn" && m.title && !/[\u0980-\u09FF]/.test(m.title))
      problems.push("bn_not_bangla");
    if (locale === "en" && m.title && /[\u0980-\u09FF]/.test(m.title))
      problems.push("en_not_english");
    const label = m.actionLabel;
    if (action.type === "none") {
      if (label) problems.push(`label_for_none_${locale}`);
    } else if (typeof label !== "string" || !label.trim() || label.length > 60) {
      problems.push(`bad_${locale}_actionLabel`);
    }
  }
  return problems;
}

export function validateRegistry(entries = CORE_TEMPLATES) {
  const problems = [];
  const seen = new Set();
  for (const entry of entries) {
    for (const p of validateTemplate(entry))
      problems.push(`${entry?.context}/${entry?.state}:${p}`);
    const key = `${entry?.tenantId ?? ""}|${entry?.context}|${entry?.state}`;
    if (seen.has(key)) problems.push(`duplicate:${key}`);
    seen.add(key);
  }
  // Coverage: every context has both empty variants; every non-empty
  // state has its generic template.
  for (const context of CONTEXTS)
    for (const state of ["empty", "filtered_empty"])
      if (!entries.some((e) => !e.tenantId && e.context === context && e.state === state))
        problems.push(`missing:${context}/${state}`);
  for (const state of ["blocked", "error", "no_permission", "loading"])
    if (!entries.some((e) => !e.tenantId && e.state === state))
      problems.push(`missing:state/${state}`);
  return { ok: problems.length === 0, problems, count: entries.length };
}
