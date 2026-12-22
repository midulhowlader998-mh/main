import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { LanguageRtlService, LANGUAGE_RTL_ROUTES, CORE_KEYS,
  languageRtlScreen, languageRtlErrorScreen, createLanguageRtlRoutes,
  errorMessages, iconFlips, logicalProperty,
  validateStyleDeclaration, formatNumber, isolateBidi,
  stripBidiControls } from "../index.js";

const admin = { tenantId: "t1", actorId: "root1", role: "super_admin" };
const reviewer = { tenantId: "t1", actorId: "rev1", role: "reviewer" };
const translator = { tenantId: "t1", actorId: "tr1", role: "translator" };
const tenantAdmin = { tenantId: "t1", actorId: "ta1", role: "tenant_admin" };
const member = { tenantId: "t1", actorId: "m1", role: "member" };
const otherTenant = { tenantId: "t2", actorId: "m9", role: "member" };

test("registry: শুধু bn/en live, ar/ur/fa/he planned RTL", () => {
  const s = new LanguageRtlService();
  const list = s.listLocales(member);
  assert.equal(list.total, 6);
  assert.deepEqual(list.live, ["bn", "en"]);
  assert.deepEqual(list.rtl, ["ar", "ur", "fa", "he"]);
  for (const code of list.rtl) {
    const loc = s.getLocale(member, code);
    assert.equal(loc.status, "planned");
    assert.equal(loc.live, false);
    assert.equal(loc.direction, "rtl");
    assert.equal(loc.coverage.reviewed, 0);
    assert.equal(loc.coverage.missing, CORE_KEYS.length);
  }
  assert.equal(s.getLocale(member, "bn").coverage.reviewedPercent, 100);
  assert.equal(s.getLocale(member, "en").direction, "ltr");
});

test("দিক-নিয়ম: যৌক্তিক প্রান্ত, আইকন উল্টানো, ভৌত শৈলী নিষিদ্ধ", () => {
  assert.equal(logicalProperty("margin-left"), "margin-inline-start");
  assert.equal(logicalProperty("text-align:right"), "text-align:end");
  assert.equal(logicalProperty("color"), null);
  assert.equal(iconFlips("back", "rtl"), true);
  assert.equal(iconFlips("arrow_end", "rtl"), true);
  assert.equal(iconFlips("clock", "rtl"), false);
  assert.equal(iconFlips("logo", "rtl"), false);
  assert.equal(iconFlips("play", "rtl"), false);
  assert.equal(iconFlips("back", "ltr"), false);
  assert.deepEqual(validateStyleDeclaration(
    { "margin-inline-start": "1rem", color: "red" }), []);
  assert.equal(validateStyleDeclaration({ "margin-left": "1rem" })
    .length, 1);
  assert.equal(validateStyleDeclaration("x").length, 1);
});

test("সংখ্যার রূপ ও bidi বিচ্ছিন্নকরণ", () => {
  assert.match(formatNumber("bn", 1234567), /[০-৯]/);
  assert.equal(formatNumber("en", 1234567), "1,234,567");
  assert.equal(formatNumber("xx", 1), null);
  assert.equal(formatNumber("bn", Number.NaN), null);
  const isolated = isolateBidi("Midul\u202e123");
  assert.ok(!isolated.includes("\u202e"));
  assert.ok(isolated.startsWith("\u2066") && isolated.endsWith("\u2069"));
  assert.equal(stripBidiControls("a\u2066b\u2069"), "ab");
});

test("bn/en মূল লেখা অক্ষত, fallback সৎ, ভাঙা চাবি নয়", () => {
  const s = new LanguageRtlService();
  const bn = s.resolveText(member, { locale: "bn", key: "nav.home" });
  assert.equal(bn.text, "প্রধান পাতা");
  assert.equal(bn.fallback, false);
  assert.equal(bn.notice, null);
  const en = s.resolveText(member, { locale: "en", key: "nav.home" });
  assert.equal(en.text, "Home");
  // কোথাও নেই এমন চাবি: চাবির নাম নয়, সৎ missing।
  const missing = s.resolveText(member,
    { locale: "bn", key: "no.such_key" });
  assert.equal(missing.text, null);
  assert.equal(missing.status, "missing");
  assert.ok(missing.notice.bn && missing.notice.en);
  assert.throws(() => s.resolveText(member,
    { locale: "bn", key: "bad key!" }), (e) => e.code === "VALIDATION");
});

test("planned RTL সদস্যের জন্য live নয়, কর্মী preview সৎ", () => {
  const s = new LanguageRtlService();
  assert.throws(() => s.resolveText(member,
    { locale: "ar", key: "nav.home" }),
    (e) => e.code === "LOCALE_NOT_LIVE" && e.status === 409);
  assert.throws(() => s.previewDirection(member, "ar"),
    (e) => e.code === "FORBIDDEN");
  const preview = s.previewDirection(reviewer, "ar");
  assert.equal(preview.direction, "rtl");
  assert.equal(preview.live, false);
  assert.ok(preview.notice.bn && preview.notice.en);
  assert.equal(preview.strings.length, CORE_KEYS.length);
  // অনুবাদ নেই বলে fallback বাংলা লেখা, বিজ্ঞপ্তিসহ।
  assert.equal(preview.strings[0].resolvedLocale, "bn");
  assert.equal(preview.strings[0].fallback, true);
  assert.equal(preview.strings[0].requestedDirection, "rtl");
  assert.ok(preview.sampleNumber);
});

test("যন্ত্র-অনুবাদ সৎ unreviewed, পর্যালোচনায় reviewed", () => {
  const s = new LanguageRtlService();
  const submitted = s.submitTranslation(translator,
    { locale: "ar", key: "nav.home", text: "الصفحة الرئيسية",
      source: "machine" });
  assert.equal(submitted.status, "machine_unreviewed");
  assert.equal(submitted.machineUnreviewed, true);
  assert.equal(s.coverage("ar").machineUnreviewed, 1);
  assert.equal(s.coverage("ar").reviewed, 0);
  // preview-তে যন্ত্র-লেখা বিজ্ঞপ্তিসহ, reviewed বলে নয়।
  const resolved = s.resolveText(reviewer,
    { locale: "ar", key: "nav.home", preview: true });
  assert.equal(resolved.machineUnreviewed, true);
  assert.ok(resolved.notice.bn.includes("যন্ত্র"));
  const reviewed = s.reviewTranslation(reviewer,
    { locale: "ar", key: "nav.home", decision: "approved" });
  assert.equal(reviewed.status, "reviewed");
  assert.equal(reviewed.source, "machine"); // উৎস লুকানো হয় না
  assert.equal(reviewed.reviewerId, "rev1");
  assert.equal(s.coverage("ar").reviewed, 1);
});

test("মানুষের খসড়া, প্রত্যাখ্যান ও আবার জমা", () => {
  const s = new LanguageRtlService();
  const draft = s.submitTranslation(translator,
    { locale: "ur", key: "nav.home", text: "مرکزی صفحہ",
      source: "human" });
  assert.equal(draft.status, "draft_unreviewed");
  assert.throws(() => s.reviewTranslation(reviewer,
    { locale: "ur", key: "nav.home", decision: "rejected" }),
    (e) => e.code === "REASON_REQUIRED");
  const rejected = s.reviewTranslation(reviewer,
    { locale: "ur", key: "nav.home", decision: "rejected",
      reason: "শব্দ ঠিক নয়" });
  assert.equal(rejected.status, "rejected");
  // প্রত্যাখ্যাত লেখা fallback-এ যায়, দেখানো হয় না।
  const resolved = s.resolveText(reviewer,
    { locale: "ur", key: "nav.home", preview: true });
  assert.equal(resolved.resolvedLocale, "bn");
  const again = s.submitTranslation(translator,
    { locale: "ur", key: "nav.home", text: "ہوم", source: "human" });
  assert.equal(again.status, "draft_unreviewed");
  assert.equal(again.revision, rejected.revision + 1);
});

test("locale live গেট: সব মূল লেখা পর্যালোচিত না হলে নয়", () => {
  const s = new LanguageRtlService();
  assert.throws(() => s.setLocaleStatus(admin, "ar",
    { status: "live", reason: "সরাসরি চালু" }),
    (e) => e.code === "INVALID_STATE"); // planned থেকে সরাসরি নয়
  s.setLocaleStatus(admin, "ar",
    { status: "preview", reason: "দিক পরীক্ষা" });
  assert.throws(() => s.setLocaleStatus(admin, "ar",
    { status: "live", reason: "চালু করি" }),
    (e) => e.code === "LOCALE_NOT_READY"
      && e.details.coverage.reviewed === 0);
  for (const key of CORE_KEYS) {
    s.submitTranslation(translator,
      { locale: "ar", key, text: `نص ${key}`, source: "machine" });
    s.reviewTranslation(reviewer,
      { locale: "ar", key, decision: "approved" });
  }
  const live = s.setLocaleStatus(admin, "ar",
    { status: "live", reason: "সব পর্যালোচিত" });
  assert.equal(live.live, true);
  const resolved = s.resolveText(member,
    { locale: "ar", key: "nav.home" });
  assert.equal(resolved.direction, "rtl");
  assert.equal(resolved.fallback, false);
  // bn/en বন্ধ করা যায় না।
  assert.throws(() => s.setLocaleStatus(admin, "bn",
    { status: "suspended", reason: "বন্ধ" }),
    (e) => e.code === "LOCALE_LOCKED");
});

test("ভাড়াটে পছন্দ: মূল/অনুমোদিত/fallback, শুধু live ভাষা", () => {
  const s = new LanguageRtlService();
  assert.deepEqual(s.getTenantPreference(member).allowedLocales,
    ["bn", "en"]);
  const set = s.setTenantPreference(tenantAdmin,
    { defaultLocale: "en", allowedLocales: ["bn", "en"],
      fallbackLocale: "bn", expectedRevision: 0 });
  assert.equal(set.revision, 1);
  assert.equal(s.resolvePreference(member).locale, "en");
  assert.equal(s.resolvePreference(member).source, "tenant");
  assert.throws(() => s.setTenantPreference(tenantAdmin,
    { defaultLocale: "ar", allowedLocales: ["ar", "bn"],
      fallbackLocale: "bn" }), (e) => e.code === "LOCALE_NOT_LIVE");
  assert.throws(() => s.setTenantPreference(tenantAdmin,
    { defaultLocale: "en", allowedLocales: ["bn"],
      fallbackLocale: "bn" }), (e) => e.code === "VALIDATION");
  assert.throws(() => s.setTenantPreference(member,
    { defaultLocale: "bn", allowedLocales: ["bn", "en"],
      fallbackLocale: "bn" }), (e) => e.code === "FORBIDDEN");
  assert.throws(() => s.setTenantPreference(tenantAdmin,
    { defaultLocale: "bn", allowedLocales: ["bn", "en"],
      fallbackLocale: "bn", expectedRevision: 0 }),
    (e) => e.code === "REVISION_CONFLICT");
});

test("সদস্যের পছন্দ ও ক্রম: স্পষ্ট > নিজের > ভাড়াটে > bn", () => {
  const s = new LanguageRtlService();
  assert.equal(s.resolvePreference(member).locale, "bn");
  s.setTenantPreference(tenantAdmin,
    { defaultLocale: "en", allowedLocales: ["bn", "en"],
      fallbackLocale: "bn" });
  assert.equal(s.resolvePreference(member).locale, "en");
  const own = s.setUserPreference(member, { locale: "bn" });
  assert.equal(own.locale, "bn");
  assert.equal(own.source, "user");
  const explicit = s.resolvePreference(member,
    { explicitLocale: "en" });
  assert.equal(explicit.locale, "en");
  assert.equal(explicit.source, "explicit");
  assert.throws(() => s.setUserPreference(member, { locale: "ar" }),
    (e) => e.code === "LOCALE_NOT_LIVE");
  const reset = s.resetUserPreference(member);
  assert.equal(reset.hadPreference, true);
  assert.equal(reset.locale, "en"); // ভাড়াটে মূলে ফিরল
});

test("অনুমোদন হারালে সংরক্ষিত পছন্দ সৎভাবে ফেরে", () => {
  const s = new LanguageRtlService();
  s.setUserPreference(member, { locale: "en" });
  s.setTenantPreference(tenantAdmin,
    { defaultLocale: "bn", allowedLocales: ["bn"],
      fallbackLocale: "bn" });
  const resolved = s.resolvePreference(member);
  assert.equal(resolved.locale, "bn");
  assert.equal(resolved.preferenceSuspended, true);
  assert.throws(() => s.resolvePreference(member,
    { explicitLocale: "en" }), (e) => e.code === "LOCALE_NOT_ALLOWED");
  assert.throws(() => s.setUserPreference(member, { locale: "en" }),
    (e) => e.code === "LOCALE_NOT_ALLOWED");
});

test("দ্বৈত জমা ও দ্বৈত অবস্থা-বদল সৎ duplicate", () => {
  const s = new LanguageRtlService();
  const body = { locale: "fa", key: "nav.home", text: "خانه",
    source: "human" };
  const first = s.submitTranslation(translator, body);
  const second = s.submitTranslation(translator, body);
  assert.equal(second.duplicate, true);
  assert.equal(second.revision, first.revision);
  s.setLocaleStatus(admin, "fa",
    { status: "preview", reason: "পরীক্ষা" });
  const again = s.setLocaleStatus(admin, "fa",
    { status: "preview", reason: "আবার" });
  assert.equal(again.duplicate, true);
});

test("প্রত্যাহারে fallback ফেরে, পর্যালোচিত সরাসরি বদল নয়", () => {
  const s = new LanguageRtlService();
  s.submitTranslation(translator,
    { locale: "he", key: "nav.home", text: "בית", source: "human" });
  s.reviewTranslation(reviewer,
    { locale: "he", key: "nav.home", decision: "approved" });
  assert.throws(() => s.submitTranslation(translator,
    { locale: "he", key: "nav.home", text: "אחר", source: "human" }),
    (e) => e.code === "TRANSLATION_LOCKED");
  const withdrawn = s.withdrawTranslation(reviewer,
    { locale: "he", key: "nav.home", reason: "ভুল অর্থ" });
  assert.equal(withdrawn.status, "withdrawn");
  const resolved = s.resolveText(reviewer,
    { locale: "he", key: "nav.home", preview: true });
  assert.equal(resolved.resolvedLocale, "bn");
  assert.equal(resolved.fallback, true);
});

test("লেখা বন্ধে নতুন কাজ নয়, প্রত্যাহার/reset চলে", () => {
  const s = new LanguageRtlService({ writesEnabled: false });
  assert.throws(() => s.submitTranslation(translator,
    { locale: "ar", key: "nav.home", text: "بيت", source: "human" }),
    (e) => e.code === "MODULE_DISABLED" && e.status === 503);
  assert.throws(() => s.setUserPreference(member, { locale: "en" }),
    (e) => e.code === "MODULE_DISABLED");
  assert.equal(s.resetUserPreference(member).locale, "bn");
  assert.equal(s.resetTenantPreference(tenantAdmin).hadPreference,
    false);
  const killed = new LanguageRtlService({
    killSwitch: { isEnabled: () => false } });
  assert.equal(killed.isFrozen(), true);
  const broken = new LanguageRtlService({
    killSwitch: { isEnabled: () => { throw new Error("x"); } } });
  assert.equal(broken.isFrozen(), true); // সন্দেহে বন্ধ, খোলা নয়
});

test("live ভাষায় নতুন যন্ত্র-লেখা বিজ্ঞপ্তিসহ, স্থগিতে fallback", () => {
  const s = new LanguageRtlService();
  s.setLocaleStatus(admin, "ar",
    { status: "preview", reason: "দিক পরীক্ষা" });
  for (const key of CORE_KEYS) {
    s.submitTranslation(translator,
      { locale: "ar", key, text: `نص ${key}`, source: "human" });
    s.reviewTranslation(reviewer,
      { locale: "ar", key, decision: "approved" });
  }
  s.setLocaleStatus(admin, "ar", { status: "live", reason: "চালু" });
  s.setTenantPreference(tenantAdmin,
    { defaultLocale: "ar", allowedLocales: ["ar", "bn"],
      fallbackLocale: "bn" });
  s.setUserPreference(member, { locale: "ar" });
  s.submitTranslation(translator,
    { locale: "ar", key: "extra.banner", text: "جديد",
      source: "machine" });
  const machine = s.resolveText(member,
    { locale: "ar", key: "extra.banner" });
  assert.equal(machine.machineUnreviewed, true);
  assert.ok(machine.notice.bn && machine.notice.en);
  // স্থগিত হলে সংরক্ষিত পছন্দ সৎভাবে bn-তে ফেরে, ar live নয়।
  s.setLocaleStatus(admin, "ar",
    { status: "suspended", reason: "সমস্যা পাওয়া গেছে" });
  const resolved = s.resolvePreference(member);
  assert.equal(resolved.locale, "bn");
  assert.equal(resolved.preferenceSuspended, true);
  assert.throws(() => s.resolveText(member,
    { locale: "ar", key: "nav.home" }),
    (e) => e.code === "LOCALE_NOT_LIVE");
});

test("লেখা বন্ধ থাকলেও প্রত্যাহার ও locale স্থগিত চলে", () => {
  const s = new LanguageRtlService();
  s.submitTranslation(translator,
    { locale: "ur", key: "nav.home", text: "ہوم", source: "machine" });
  s.setLocaleStatus(admin, "ur",
    { status: "preview", reason: "পরীক্ষা" });
  for (const key of CORE_KEYS) {
    if (key !== "nav.home")
      s.submitTranslation(translator,
        { locale: "ur", key, text: `متن ${key}`, source: "human" });
    s.reviewTranslation(reviewer,
      { locale: "ur", key, decision: "approved" });
  }
  s.setLocaleStatus(admin, "ur", { status: "live", reason: "চালু" });
  s.writesEnabled = false;
  const withdrawn = s.withdrawTranslation(reviewer,
    { locale: "ur", key: "nav.home", reason: "ভুল অনুবাদ" });
  assert.equal(withdrawn.status, "withdrawn");
  const suspended = s.setLocaleStatus(admin, "ur",
    { status: "suspended", reason: "নিরাপত্তা" });
  assert.equal(suspended.status, "suspended");
  assert.throws(() => s.setLocaleStatus(admin, "ur",
    { status: "preview", reason: "ফেরত" }),
    (e) => e.code === "MODULE_DISABLED");
});

test("পর্দা: মোবাইল, এক বদল, planned সৎ লেবেল দুই ভাষায়", () => {
  const s = new LanguageRtlService();
  const bn = languageRtlScreen(s.screenData(member), "bn");
  assert.equal(bn.languageToggle.count, 1);
  assert.equal(bn.layout, "mobile_first_cards");
  assert.equal(bn.minTouchTargetPx, 44);
  assert.equal(bn.dir, "ltr");
  const ar = bn.localeCards.find((c) => c.code === "ar");
  assert.equal(ar.live, false);
  assert.ok(ar.statusLabel.includes("চালু নয়"));
  assert.equal(ar.directionLabel, "ডান থেকে বাম");
  assert.equal(ar.selectable, false);
  assert.ok(ar.missingLabel);
  assert.equal(bn.localeCards.find((c) => c.code === "bn").selectable,
    true);
  const en = languageRtlScreen(s.screenData(member), "en");
  assert.equal(en.headline, "Language and direction");
  assert.ok(en.localeCards.find((c) => c.code === "ar")
    .statusLabel.includes("not live"));
  // কর্মী preview পর্দায় দিক rtl, লেবেল তবু সৎ।
  const staff = languageRtlScreen(s.screenData(reviewer, "ar"), "bn");
  assert.equal(staff.previewDir, "rtl");
  assert.ok(staff.previewNotice.includes("চালু নয়"));
  assert.equal(languageRtlErrorScreen("FORBIDDEN", "en").state, "error");
});

test("পথ-কারখানা: তালিকা, পছন্দ, পর্দা, ত্রুটি দুই ভাষায়", async () => {
  const s = new LanguageRtlService();
  const handle = createLanguageRtlRoutes(s);
  assert.equal(LANGUAGE_RTL_ROUTES.length, 17);
  const list = await handle({ method: "GET",
    path: "/api/platform/language-rtl/locales", actor: member });
  assert.equal(list.status, 200);
  assert.deepEqual(list.body.live, ["bn", "en"]);
  const put = await handle({ method: "PUT",
    path: "/api/platform/language-rtl/me/language", actor: member,
    body: { locale: "en" } });
  assert.equal(put.body.locale, "en");
  const planned = await handle({ method: "PUT",
    path: "/api/platform/language-rtl/me/language", actor: member,
    body: { locale: "ar" } });
  assert.equal(planned.status, 409);
  assert.ok(planned.body.error.messages.bn);
  assert.ok(planned.body.error.messages.en);
  const screen = await handle({ method: "GET",
    path: "/api/platform/language-rtl/screen", actor: member,
    query: { locale: "en" } });
  assert.equal(screen.body.screen.headline, "Language and direction");
  const missing = await handle({ method: "GET",
    path: "/api/platform/language-rtl/nope", actor: member });
  assert.equal(missing.status, 405);
  const outside = await handle({ method: "GET",
    path: "/api/other", actor: member });
  assert.equal(outside.status, 404);
  assert.ok(errorMessages("LOCALE_NOT_LIVE").bn);
});

test("মাইগ্রেশন ফাইল: RLS, CHECK, down, সময়-কলাম নেই", () => {
  const sql = readFileSync(new URL(
    "../migrations/0001_language_rtl.sql", import.meta.url), "utf8");
  const down = readFileSync(new URL(
    "../migrations/0001_language_rtl.down.sql", import.meta.url), "utf8");
  for (const table of ["language_rtl_locales",
    "language_rtl_translations", "language_rtl_tenant_preferences",
    "language_rtl_user_preferences", "language_rtl_audit"]) {
    assert.ok(sql.includes(`CREATE TABLE ${table}`), table);
    assert.ok(sql.includes(
      `ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY`), table);
    assert.ok(sql.includes(
      `ALTER TABLE ${table} FORCE ROW LEVEL SECURITY`), table);
    assert.ok(down.includes(`DROP TABLE IF EXISTS ${table}`), table);
  }
  assert.ok(sql.includes("direction = 'rtl'"));
  assert.ok(sql.includes("reviewer_id <> submitted_by"));
  assert.ok(sql.includes("NOT applied to any live database"));
  assert.ok(!/timestamptz|timestamp|created_at|updated_at/.test(sql));
});

test("অডিট ও পরিসংখ্যান: ০/০/০ সৎ", () => {
  const s = new LanguageRtlService();
  s.setUserPreference(member, { locale: "en" });
  assert.throws(() => s.auditTrail(member),
    (e) => e.code === "FORBIDDEN");
  const audit = s.auditTrail(admin);
  assert.equal(audit.auditChain, false);
  assert.ok(audit.entries.some(
    (e) => e.action === "language.user_preference_set"));
  const stats = s.stats(admin);
  assert.deepEqual(stats.live, ["bn", "en"]);
  assert.deepEqual(stats.rtlPlanned, ["ar", "ur", "fa", "he"]);
  assert.equal(stats.customers, 0);
  assert.equal(stats.revenue, 0);
  assert.equal(stats.pilot, 0);
  // অন্য ভাড়াটের পছন্দ আলাদা।
  assert.equal(s.resolvePreference(otherTenant).locale, "bn");
});
