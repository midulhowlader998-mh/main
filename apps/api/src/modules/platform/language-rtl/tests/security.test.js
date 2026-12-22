import { test } from "node:test";
import assert from "node:assert/strict";
import { LanguageRtlService, createLanguageRtlRoutes,
  languageRtlScreen } from "../index.js";

const admin = { tenantId: "t1", actorId: "root1", role: "super_admin" };
const reviewer = { tenantId: "t1", actorId: "rev1", role: "reviewer" };
const translator = { tenantId: "t1", actorId: "tr1", role: "translator" };
const tenantAdmin = { tenantId: "t1", actorId: "ta1", role: "tenant_admin" };
const member = { tenantId: "t1", actorId: "m1", role: "member" };

test("ভুয়া reviewed/live দাবি দেহে পাঠানোই যায় না", () => {
  const s = new LanguageRtlService();
  for (const extra of [{ reviewed: true }, { reviewerId: "rev1" },
    { status: "reviewed" }, { direction: "ltr" }, { live: true },
    { coverage: 100 }, { tenantId: "t2" }, { role: "super_admin" },
    { isAdmin: true }]) {
    assert.throws(() => s.submitTranslation(translator,
      { locale: "ar", key: "nav.home", text: "بيت", source: "machine",
        ...extra }), (e) => e.code === "FORBIDDEN_FIELD");
  }
  assert.equal(s.coverage("ar").reviewed, 0);
  assert.equal(s.getLocale(member, "ar").live, false);
});

test("নিজের অনুবাদ নিজে পর্যালোচনা নয়, ভূমিকা ছাড়া জমা নয়", () => {
  const s = new LanguageRtlService();
  s.submitTranslation(admin,
    { locale: "ar", key: "nav.home", text: "بيت", source: "machine" });
  assert.throws(() => s.reviewTranslation(admin,
    { locale: "ar", key: "nav.home", decision: "approved" }),
    (e) => e.code === "SELF_REVIEW");
  assert.throws(() => s.submitTranslation(member,
    { locale: "ar", key: "nav.settings", text: "x", source: "human" }),
    (e) => e.code === "FORBIDDEN");
  assert.throws(() => s.reviewTranslation(translator,
    { locale: "ar", key: "nav.home", decision: "approved" }),
    (e) => e.code === "FORBIDDEN");
  assert.equal(s.coverage("ar").machineUnreviewed, 1);
});

test("অনুবাদে স্ক্রিপ্ট, মার্কআপ ও দিক-চিহ্ন ঢোকে না", () => {
  const s = new LanguageRtlService();
  for (const text of ["<script>alert(1)</script>", "<b>بيت</b>",
    "بيت\u202eevil", "javascript:alert(1)", "x onload=evil",
    "بيت\u2066x"]) {
    assert.throws(() => s.submitTranslation(translator,
      { locale: "ar", key: "nav.home", text, source: "machine" }),
      (e) => e.code === "PLAIN_TEXT_ONLY");
  }
  assert.equal(s.coverage("ar").missing, 10);
});

test("স্থানধারক বাদ বা বদল হলে অনুবাদ আটকায়", () => {
  const s = new LanguageRtlService();
  // মূল লেখায় স্থানধারক নেই এমন চাবিতে নতুন স্থানধারকও নয়।
  assert.throws(() => s.submitTranslation(translator,
    { locale: "ar", key: "nav.home", text: "بيت {name}",
      source: "human" }), (e) => e.code === "PLACEHOLDER_MISMATCH");
});

test("অপর্যালোচিত লেখা সদস্য সরাসরি পায় না", () => {
  const s = new LanguageRtlService();
  s.submitTranslation(translator,
    { locale: "ar", key: "nav.home", text: "بيت", source: "machine" });
  assert.throws(() => s.getTranslation(member, "ar", "nav.home"),
    (e) => e.code === "NOT_FOUND");
  assert.equal(s.getTranslation(reviewer, "ar", "nav.home").status,
    "machine_unreviewed");
  // planned ভাষার যন্ত্র-লেখা সদস্যের resolve-এও আসে না।
  assert.throws(() => s.resolveText(member,
    { locale: "ar", key: "nav.home", preview: true }),
    (e) => e.code === "LOCALE_NOT_LIVE");
});

test("ভাষা সেটিং দিয়ে অন্য ভাড়াটের পছন্দ দেখা/বদলানো যায় না", async () => {
  const s = new LanguageRtlService();
  s.setTenantPreference(tenantAdmin,
    { defaultLocale: "en", allowedLocales: ["en", "bn"],
      fallbackLocale: "bn" });
  s.setUserPreference(member, { locale: "en" });
  const other = { tenantId: "t2", actorId: "m1", role: "member" };
  assert.equal(s.getTenantPreference(other).defaultLocale, "bn");
  assert.equal(s.resolvePreference(other).locale, "bn");
  const handle = createLanguageRtlRoutes(s);
  // দেহে tenantId বসিয়ে অন্যের পছন্দ বদলের চেষ্টা আটকায়।
  const attack = await handle({ method: "PUT",
    path: "/api/platform/language-rtl/tenant-preference",
    actor: { tenantId: "t2", actorId: "ta9", role: "tenant_admin" },
    body: { tenantId: "t1", defaultLocale: "bn",
      allowedLocales: ["bn"], fallbackLocale: "bn" } });
  assert.equal(attack.status, 400);
  assert.equal(s.getTenantPreference(member).defaultLocale, "en");
});

test("দিক বদলে লুকানো নিয়ন্ত্রণ প্রকাশ পায় না", () => {
  const s = new LanguageRtlService();
  const screen = languageRtlScreen(s.screenData(member, "ar"), "bn");
  // সদস্যের preview নেই, planned ভাষা বেছে নেওয়ার নিয়ন্ত্রণও নেই।
  assert.equal(screen.previewDir, null);
  assert.equal(screen.canPreviewRtl, false);
  assert.equal(screen.canSetTenantPreference, false);
  for (const card of screen.localeCards)
    if (!card.live) assert.equal(card.selectable, false);
  const staff = languageRtlScreen(s.screenData(reviewer, "ar"), "bn");
  assert.equal(staff.previewDir, "rtl");
  assert.equal(staff.localeCards.find((c) => c.code === "ar")
    .selectable, false);
});

test("ভাঙা পরিচয় ও অজানা ভূমিকা প্রত্যাখ্যাত", () => {
  const s = new LanguageRtlService();
  for (const actor of [null, {}, { tenantId: "t1" },
    { tenantId: "t 1", actorId: "m1", role: "member" },
    { tenantId: "t1", actorId: "m1", role: "root" }]) {
    assert.throws(() => s.listLocales(actor),
      (e) => e.code === "FORBIDDEN");
  }
});

test("locale অবস্থা শুধু super_admin, কারণ ছাড়া নয়", () => {
  const s = new LanguageRtlService();
  assert.throws(() => s.setLocaleStatus(reviewer, "ar",
    { status: "preview", reason: "পরীক্ষা" }),
    (e) => e.code === "FORBIDDEN");
  assert.throws(() => s.setLocaleStatus(admin, "ar",
    { status: "preview", reason: "" }),
    (e) => e.code === "REASON_REQUIRED");
  assert.throws(() => s.setLocaleStatus(admin, "xx",
    { status: "preview", reason: "পরীক্ষা" }),
    (e) => e.code === "NOT_FOUND");
  assert.equal(s.getLocale(member, "ar").status, "planned");
});

test("পর্দায় নাম escape হয়, কাঁচা HTML নয়", () => {
  const s = new LanguageRtlService();
  const data = s.screenData(member);
  data.locales[0].nameBn = "<img src=x onerror=evil>";
  const screen = languageRtlScreen(data, "bn");
  assert.ok(!screen.localeCards[0].name.includes("<img"));
  assert.ok(screen.localeCards[0].name.includes("&lt;img"));
});

test("ঝড়-জমায় সীমা ও অডিট থাকে, reviewed বাড়ে না", () => {
  const s = new LanguageRtlService({ maxTranslations: 25 });
  let blocked = 0;
  for (let i = 0; i < 40; i++) {
    try {
      s.submitTranslation(translator,
        { locale: "ar", key: `storm.key_${i}`, text: "نص",
          source: "machine" });
    } catch { blocked++; }
  }
  assert.ok(blocked > 0);
  assert.equal(s.coverage("ar").reviewed, 0);
  assert.ok(s.auditTrail(admin).total > 0);
});
