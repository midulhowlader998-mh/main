import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  ColorControlService, MODES, TOKENS, BRAND_TOKENS, CONTRAST_PAIRS,
  COLOR_CONTROL_ROUTES, validatePalette, contrastRatio, checkContrastPair,
  simulatedDistance, starterPalettes, createColorControlRoutes,
  paletteGalleryScreen, palettePreviewScreen, brandScreen,
} from "../index.js";

const admin1 = { tenantId: "t-one", actorId: "adm-1", role: "tenant_admin" };
const admin2 = { tenantId: "t-two", actorId: "adm-2", role: "tenant_admin" };
const member = { tenantId: "t-two", actorId: "mem-1", role: "member" };
const reviewer = { tenantId: "t-ops", actorId: "rev-1", role: "reviewer" };
const superAdmin = { tenantId: "t-ops", actorId: "sup-1", role: "super_admin" };
let seq = 0;
const svc = (opts = {}) => new ColorControlService({
  now: () => "t", idGen: () => `id-${++seq}`, ...opts,
});
const palette = (over = {}) => ({
  slug: "amar-rong", nameBn: "আমার রং", nameEn: "My Colours",
  descriptionBn: "পরীক্ষার প্যালেট।", descriptionEn: "A test palette.",
  visibility: "public", modes: structuredClone(starterPalettes()[0].modes),
  ...over,
});
function published(s, over = {}, actor = admin1) {
  const p = palette(over);
  s.createPalette(actor, p);
  s.submitPalette(actor, p.slug);
  s.reviewPalette(reviewer, p.slug, { decision: "approved" });
  s.publishPalette(actor, p.slug, { acknowledgeColorblindWarnings: true });
  return p;
}
const code = (fn) => { try { fn(); } catch (e) { return e.code; } return null; };

test("রূপ তিনটি, টোকেন পঁচিশটি, ব্র্যান্ড উপসেট ছয়টি, জোড়া একুশটি, পথ একুশটি গণনায় বাঁধা", () => {
  assert.equal(MODES.length, 3);
  assert.equal(TOKENS.length, 25);
  assert.equal(BRAND_TOKENS.length, 6);
  assert.equal(CONTRAST_PAIRS.length, 21);
  assert.equal(COLOR_CONTROL_ROUTES.length, 21);
  assert.equal(new Set(COLOR_CONTROL_ROUTES).size, 21);
  const catalog = svc().catalog(member);
  assert.equal(catalog.tokens.length, 25);
  assert.deepEqual(catalog.brandTokens, [...BRAND_TOKENS]);
});

test("বৈপরীত্য আসল WCAG অনুপাতে: কালো-সাদা ২১, একই রং ১, সীমানার দুই পাশ", () => {
  assert.equal(Math.round(contrastRatio("#000000", "#ffffff") * 100) / 100, 21);
  assert.equal(contrastRatio("#0b5d3b", "#0b5d3b"), 1);
  assert.equal(checkContrastPair("#767676", "#ffffff").ratio, 4.54);
  assert.equal(checkContrastPair("#767676", "#ffffff").pass, true);
  assert.equal(checkContrastPair("#777777", "#ffffff").ratio, 4.48);
  assert.equal(checkContrastPair("#777777", "#ffffff").pass, false);
  // বড় লেখায় ৩:১, AAA-তে ৭:১।
  assert.equal(checkContrastPair("#777777", "#ffffff", { largeText: true }).pass, true);
  assert.equal(checkContrastPair("#0b5d3b", "#ffffff").aaa, true);
  assert.equal(checkContrastPair("#767676", "#ffffff").aaa, false);
  // ছোট হেক্স স্বাভাবিক হয়, ক্রম বদলালে অনুপাত বদলায় না।
  assert.equal(checkContrastPair("#fff", "#000").foreground, "#ffffff");
  assert.equal(contrastRatio("#ffffff", "#14201a"), contrastRatio("#14201a", "#ffffff"));
});

test("নিজেদের তিনটি স্টার্টারই বৈপরীত্য পাস করে, সতর্কতা লুকানো নয়", () => {
  const starters = starterPalettes();
  assert.equal(starters.length, 3);
  for (const p of starters) {
    const v = validatePalette(p);
    assert.equal(v.ok, true, `${p.slug}: ${v.errors.join("; ")}`);
    assert.equal(v.contrast.total, 63);
    assert.equal(v.contrast.passed, 63);
    assert.ok(v.warnings.length > 0, "chart warnings are declared, not hidden");
    assert.ok(v.warnings.every((w) => w.labelBn && w.labelEn));
  }
  starters[0].modes.light.primary = "#000000";
  assert.notEqual(starterPalettes()[0].modes.light.primary, "#000000");
});

test("অনুপস্থিত টোকেন মূল মানে ভরে জানানো হয়, অজানা টোকেন ও রূপ প্রত্যাখ্যান", () => {
  const s = svc();
  const partial = palette({ modes: { light: { primary: "#175cd3", link: "#175cd3" } } });
  const preview = s.previewDraft(admin1, partial);
  assert.equal(preview.ok, true);
  assert.ok(preview.filledTokens.includes("dark.surface"));
  assert.ok(preview.filledTokens.includes("paper.ink"));
  assert.equal(preview.modes.light.primary, "#175cd3");
  assert.equal(s.listPalettes(admin1).total, 0, "preview writes nothing");
  const bad = validatePalette(palette({
    modes: { light: { "evil-token": "#ffffff" }, neon: {} },
  }));
  assert.equal(bad.ok, false);
  assert.ok(bad.errors.some((e) => e.includes("unknown token")));
  assert.ok(bad.errors.some((e) => e.includes("unknown mode")));
});

test("হালকা পৃষ্ঠে হালকা লেখা সংরক্ষণ আটকায়, পূর্বরূপে ব্যর্থতা সংখ্যাসহ দেখায়", () => {
  const s = svc();
  const modes = structuredClone(starterPalettes()[0].modes);
  modes.light.ink = "#eeeeee";
  const preview = s.previewDraft(admin1, palette({ modes }));
  assert.equal(preview.ok, false);
  const failure = preview.contrast.failures
    .find((f) => f.mode === "light" && f.foreground === "ink");
  assert.ok(failure.ratio < 4.5);
  assert.equal(failure.required, 4.5);
  assert.equal(code(() => s.createPalette(admin1, palette({ modes }))), "CONTRAST_FAILED");
  assert.equal(s.listPalettes(admin1).total, 0);
});

test("অবৈধ রং ও CSS ইনজেকশন ক্ষেত্রভিত্তিক ত্রুটিতে প্রত্যাখ্যান", () => {
  const s = svc();
  for (const value of ["red", "rgb(1,2,3)", "#fff; background:url(x)",
    "var(--x)", "#12345", "expression(alert(1))", "https://example.invalid/x.css"]) {
    const modes = structuredClone(starterPalettes()[0].modes);
    modes.light.primary = value;
    assert.equal(code(() => s.createPalette(admin1, palette({ modes }))),
      "INVALID_COLOR", value);
  }
  assert.equal(s.listPalettes(admin1).total, 0);
  assert.equal(code(() => s.contrastCheck(member,
    { pairs: [{ foreground: "red", background: "#ffffff" }] })), "INVALID_COLOR");
});

test("রং-অন্ধ সতর্কতা অনুকরণ-দূরত্বে আসে, অবস্থায় আইকন ও লেখা বাধ্যতামূলক", () => {
  // বেগুনি ও টিল প্রোটান দৃষ্টিতে কাছাকাছি চলে আসে।
  assert.ok(simulatedDistance("#5e35b1", "#00897b", "protanopia") < 15);
  const modes = structuredClone(starterPalettes()[0].modes);
  modes.light.success = "#5e35b1";
  modes.light.info = "#00897b";
  const v = validatePalette(palette({ modes }));
  assert.ok(v.warnings.some((w) => w.code === "COLORBLIND_CONFUSION"
    && w.tokens.includes("success") && w.vision === "protanopia"));
  // মূল রং বিপদ রঙের হুবহু হলে অর্থ-সংঘর্ষ সতর্কতা।
  const modes2 = structuredClone(starterPalettes()[0].modes);
  modes2.light.primary = modes2.light.danger;
  modes2.light.link = "#0b5d3b";
  const v2 = validatePalette(palette({ modes: modes2 }));
  assert.ok(v2.warnings.some((w) => w.code === "SEMANTIC_COLLISION"));
  // আইকন বদলে বা লেখা বাদ দিয়ে অবস্থা শুধু রঙে রাখা যায় না।
  const badIcon = validatePalette(palette({
    statusIndicators: { success: { icon: "dot", labelBn: "সফল", labelEn: "Success" } },
  }));
  assert.equal(badIcon.ok, false);
  const noLabel = validatePalette(palette({
    statusIndicators: { danger: { icon: "x-circle", labelBn: "বিপদ" } },
  }));
  assert.equal(noLabel.ok, false);
});

test("প্রকাশ-গেট: অনুমোদন ছাড়া নয়, সতর্কতা স্বীকার ছাড়া নয়, নিজের পর্যালোচনা নয়", () => {
  const s = svc();
  s.createPalette(admin1, palette());
  assert.equal(code(() => s.publishPalette(admin1, "amar-rong",
    { acknowledgeColorblindWarnings: true })), "INVALID_STATE");
  s.submitPalette(admin1, "amar-rong");
  assert.equal(code(() => s.reviewPalette(
    { tenantId: "t-ops", actorId: "adm-1", role: "reviewer" },
    "amar-rong", { decision: "approved" })), "SELF_REVIEW");
  assert.equal(code(() => s.reviewPalette(reviewer, "amar-rong",
    { decision: "rejected" })), "REASON_REQUIRED");
  s.reviewPalette(reviewer, "amar-rong", { decision: "approved" });
  // স্টার্টার-ভিত্তিক প্যালেটে চার্ট সতর্কতা আছে; স্বীকার ছাড়া প্রকাশ নয়।
  assert.equal(code(() => s.publishPalette(admin1, "amar-rong", {})),
    "COLORBLIND_ACK_REQUIRED");
  assert.equal(s.getPalette(admin1, "amar-rong").status, "approved");
  const done = s.publishPalette(admin1, "amar-rong",
    { acknowledgeColorblindWarnings: true });
  assert.equal(done.status, "published");
  assert.ok(done.warnings.length > 0);
  assert.equal(done.contrast.passed, 63);
});

test("প্রত্যাখ্যাত সম্পাদনায় খসড়ায় ফেরে, সংস্করণ-সংঘর্ষ ও জমা অবস্থায় সম্পাদনা আটকায়", () => {
  const s = svc();
  s.createPalette(admin1, palette());
  assert.equal(code(() => s.updatePalette(admin1, "amar-rong",
    { ...palette(), expectedRevision: 99 })), "REVISION_CONFLICT");
  const edited = s.updatePalette(admin1, "amar-rong",
    { ...palette({ nameEn: "My Colours 2" }), expectedRevision: 1 });
  assert.equal(edited.revision, 2);
  s.submitPalette(admin1, "amar-rong");
  assert.equal(code(() => s.updatePalette(admin1, "amar-rong",
    { ...palette(), expectedRevision: 2 })), "INVALID_STATE");
  s.reviewPalette(reviewer, "amar-rong", { decision: "rejected", reason: "নাম অস্পষ্ট" });
  const back = s.updatePalette(admin1, "amar-rong",
    { ...palette(), expectedRevision: 2 });
  assert.equal(back.status, "draft");
  assert.equal(back.review, null);
});

test("ব্র্যান্ড উপসেট: শুধু ছয় টোকেন, বাইরের টোকেনে প্রত্যাখ্যান ও আগের অবস্থা অক্ষত", () => {
  const s = svc();
  published(s);
  for (const token of ["ink", "surface", "success", "danger", "chart-1", "border"]) {
    assert.equal(code(() => s.applyBrand(admin2, {
      slug: "amar-rong", overrides: { light: { [token]: "#000000" } },
      acknowledgeColorblindWarnings: true,
    })), "BRAND_SUBSET_ONLY", token);
  }
  assert.equal(s.getBrand(admin2).slug, null);
  const applied = s.applyBrand(admin2, {
    slug: "amar-rong",
    overrides: { light: { primary: "#175cd3", link: "#175cd3" } },
    acknowledgeColorblindWarnings: true,
  });
  assert.equal(applied.modes.light.primary, "#175cd3");
  assert.equal(applied.modes.light.ink, "#14201a", "non-brand tokens stay from the palette");
  assert.equal(applied.live, false);
  assert.equal(applied.materialization, "pending_unbound");
});

test("ব্র্যান্ড বৈপরীত্য ব্যর্থ হলে প্রয়োগ নয়, পূর্বরূপে ব্যর্থতা দেখায়", () => {
  const s = svc();
  published(s);
  const preview = s.previewBrand(admin2, {
    slug: "amar-rong",
    overrides: { light: { primary: "#f2c94c", "on-primary": "#ffffff" } },
  });
  assert.equal(preview.ok, false);
  assert.ok(preview.contrast.failures.some((f) => f.foreground === "on-primary"));
  assert.equal(s.getBrand(admin2).slug, null, "preview writes nothing");
  assert.equal(code(() => s.applyBrand(admin2, {
    slug: "amar-rong",
    overrides: { light: { primary: "#f2c94c", "on-primary": "#ffffff" } },
    acknowledgeColorblindWarnings: true,
  })), "CONTRAST_FAILED");
  assert.equal(s.getBrand(admin2).slug, null);
});

test("অপ্রকাশিত বা ব্যক্তিগত প্যালেট অন্য প্রতিষ্ঠান প্রয়োগ করতে পারে না", () => {
  const s = svc();
  s.createPalette(admin1, palette());
  // অন্য প্রতিষ্ঠানের কাছে অপ্রকাশিত প্যালেট নেই বলেই উত্তর; মালিকের কাছে কারণ স্পষ্ট।
  assert.equal(code(() => s.applyBrand(admin2,
    { slug: "amar-rong", acknowledgeColorblindWarnings: true })), "NOT_FOUND");
  assert.equal(code(() => s.applyBrand(admin1,
    { slug: "amar-rong", acknowledgeColorblindWarnings: true })), "NOT_PUBLISHED");
  assert.equal(code(() => s.getPalette(member, "amar-rong")), "NOT_FOUND");
  const s2 = svc();
  published(s2, { slug: "gopon-rong", visibility: "private" });
  assert.equal(code(() => s2.getPalette(member, "gopon-rong")), "NOT_FOUND");
  assert.equal(code(() => s2.applyBrand(admin2,
    { slug: "gopon-rong", acknowledgeColorblindWarnings: true })), "NOT_FOUND");
  // মালিক প্রতিষ্ঠান নিজের ব্যক্তিগত প্রকাশিত প্যালেট প্রয়োগ পারে।
  assert.equal(s2.applyBrand(admin1,
    { slug: "gopon-rong", acknowledgeColorblindWarnings: true }).slug, "gopon-rong");
});

test("প্রয়োগ পুনরাবৃত্তি-নিরাপদ, আগেরটিতে ফেরা ও মূল রঙে প্রত্যাহার চলে", () => {
  const s = svc();
  published(s);
  published(s, { slug: "ditiyo-rong" });
  const first = s.applyBrand(admin2, {
    slug: "amar-rong", overrides: { light: { primary: "#175cd3", link: "#175cd3" } },
    acknowledgeColorblindWarnings: true, idempotencyKey: "k-1",
  });
  const again = s.applyBrand(admin2, {
    slug: "amar-rong", overrides: { light: { primary: "#175cd3", link: "#175cd3" } },
    acknowledgeColorblindWarnings: true, idempotencyKey: "k-1",
  });
  assert.deepEqual(again, first);
  assert.equal(code(() => s.applyBrand(admin2, {
    slug: "ditiyo-rong", acknowledgeColorblindWarnings: true, idempotencyKey: "k-1",
  })), "IDEMPOTENCY_CONFLICT");
  s.applyBrand(admin2, { slug: "ditiyo-rong", acknowledgeColorblindWarnings: true });
  const rolled = s.rollbackBrand(admin2);
  assert.equal(rolled.slug, "amar-rong");
  assert.equal(rolled.modes.light.primary, "#175cd3");
  const reverted = s.revertBrandToDefault(admin2);
  assert.equal(reverted.slug, null);
  assert.equal(reverted.hadBrand, true);
  assert.equal(code(() => s.rollbackBrand(admin2)), "NO_PREVIOUS_BRAND");
});

test("প্রত্যাহারে চলতি বরাদ্দ চিহ্নিত, আবার প্রয়োগ নয়, মূল রঙে ফেরা খোলা", () => {
  const s = svc();
  published(s);
  s.applyBrand(admin2, { slug: "amar-rong", acknowledgeColorblindWarnings: true });
  assert.equal(code(() => s.yankPalette(reviewer, "amar-rong", {})), "REASON_REQUIRED");
  const yanked = s.yankPalette(reviewer, "amar-rong", { reason: "পাঠযোগ্যতার অভিযোগ" });
  assert.equal(yanked.affectedAssignments, 1);
  assert.equal(s.getBrand(admin2).fallbackRequired, true);
  assert.equal(code(() => s.applyBrand(admin2,
    { slug: "amar-rong", acknowledgeColorblindWarnings: true })), "PALETTE_YANKED");
  assert.equal(s.revertBrandToDefault(admin2).hadBrand, true);
});

test("পর্দা: সৎ খালি অবস্থা, একটিমাত্র ভাষা-বদল, নমুনায় নাম ও হেক্স, অবস্থায় আইকন-লেখা", () => {
  const empty = paletteGalleryScreen({ palettes: [], total: 0 }, "bn");
  assert.equal(empty.state, "empty");
  assert.equal(empty.languageToggle.count, 1);
  assert.equal(empty.layout, "mobile_first_cards");
  assert.equal(empty.minTouchTargetPx, 44);
  const s = svc();
  published(s, { nameBn: "<b>আমার</b> রং" });
  const gallery = paletteGalleryScreen(s.listPalettes(member), "en");
  assert.equal(gallery.cards[0].name, "My Colours");
  assert.equal(gallery.cards[0].contrastLabel, "Contrast checks: 63/63");
  assert.equal(gallery.cards[0].swatches.length, 3);
  assert.equal(gallery.cards[0].swatches[0].tokens.length, 25);
  assert.ok(gallery.cards[0].swatches[0].tokens
    .every((t) => t.label && t.color.startsWith("#")));
  const preview = palettePreviewScreen(s.previewPalette(member, "amar-rong"), "bn");
  assert.equal(preview.statusSamples.length, 4);
  assert.ok(preview.statusSamples.every((x) => x.icon && x.label));
  assert.equal(preview.chartSeries.length, 6);
  assert.ok(preview.chartSeries.every((x) => x.pattern && x.label));
  assert.equal(preview.live, false);
  const brand = brandScreen(s.getBrand(admin2), "bn");
  assert.equal(brand.state, "default");
  assert.equal(brand.brandTokens.length, 6);
});

test("পথ-কারখানা HTTP আকারে পুরো প্রবাহ, ত্রুটিতে বাংলা ও ইংরেজি বার্তা", async () => {
  const s = svc();
  const handle = createColorControlRoutes(s);
  const check = await handle({
    method: "POST", path: "/api/developer/color-control/contrast-check",
    actor: member, body: { pairs: [{ foreground: "#777777", background: "#ffffff" }] },
  });
  assert.equal(check.status, 200);
  assert.equal(check.body.results[0].pass, false);
  assert.equal(check.body.results[0].ratio, 4.48);
  const created = await handle({
    method: "POST", path: "/api/developer/color-control", actor: admin1, body: palette(),
  });
  assert.equal(created.status, 201);
  await handle({ method: "POST", path: "/api/developer/color-control/amar-rong/submit", actor: admin1 });
  await handle({ method: "POST", path: "/api/developer/color-control/amar-rong/review",
    actor: reviewer, body: { decision: "approved" } });
  const noAck = await handle({ method: "POST",
    path: "/api/developer/color-control/amar-rong/publish", actor: admin1, body: {} });
  assert.equal(noAck.status, 422);
  assert.equal(noAck.body.error.code, "COLORBLIND_ACK_REQUIRED");
  assert.ok(noAck.body.error.messages.bn && noAck.body.error.messages.en);
  const pub = await handle({ method: "POST",
    path: "/api/developer/color-control/amar-rong/publish", actor: admin1,
    body: { acknowledgeColorblindWarnings: true } });
  assert.equal(pub.status, 200);
  const applied = await handle({ method: "POST",
    path: "/api/developer/color-control/brand/apply", actor: admin2,
    body: { slug: "amar-rong", overrides: { light: { primary: "#175cd3", link: "#175cd3" } },
      acknowledgeColorblindWarnings: true } });
  assert.equal(applied.status, 200);
  assert.equal(applied.body.live, false);
  const screen = await handle({ method: "GET",
    path: "/api/developer/color-control/brand/screen", actor: admin2, query: { locale: "en" } });
  assert.equal(screen.body.screen.languageToggle.selected, "en");
  const missing = await handle({ method: "GET",
    path: "/api/developer/color-control/naei", actor: member });
  assert.equal(missing.status, 404);
  assert.ok(missing.body.error.messages.bn);
  const wrongMethod = await handle({ method: "DELETE",
    path: "/api/developer/color-control", actor: admin1 });
  assert.equal(wrongMethod.status, 405);
  const broken = await handle({ method: "GET",
    path: "/api/developer/color-control/%E0%A4%A", actor: member });
  assert.equal(broken.status, 404);
});

test("মাইগ্রেশন পাঠে যাচাই: চার টেবিলে বাধ্যতামূলক সারি-নিরাপত্তা, প্রকাশ-গেট ও down", () => {
  const sql = readFileSync(new URL("../migrations/0001_color_control.sql", import.meta.url), "utf8");
  const down = readFileSync(new URL("../migrations/0001_color_control.down.sql", import.meta.url), "utf8");
  for (const table of ["color_control_palettes", "color_control_brand_assignments",
    "color_control_contrast_log", "color_control_audit"]) {
    assert.ok(sql.includes(`ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY`), table);
    assert.ok(sql.includes(`ALTER TABLE ${table} FORCE ROW LEVEL SECURITY`), table);
    assert.ok(down.includes(`DROP TABLE IF EXISTS ${table}`), table);
  }
  assert.ok(sql.includes("colorblind_acknowledged"));
  assert.ok(sql.includes("is_live = false"));
  assert.ok(sql.includes("NOT applied to any live database"));
});

test("পরিসংখ্যানে আসল গণনা, বসানোর পোর্ট অপেক্ষমাণ, গ্রাহক আয় পাইলট শূন্য", () => {
  const s = svc();
  published(s);
  s.applyBrand(admin2, { slug: "amar-rong", acknowledgeColorblindWarnings: true });
  const stats = s.stats(superAdmin);
  assert.equal(stats.palettes, 1);
  assert.equal(stats.byStatus.published, 1);
  assert.equal(stats.brandAssignments, 1);
  assert.ok(stats.contrastChecksLogged >= 3);
  assert.equal(stats.materializationPort, "unbound_pending");
  assert.equal(stats.auditChain, false);
  assert.equal(stats.customers, 0);
  assert.equal(stats.revenueMinor, 0);
  assert.equal(stats.pilotTenants, 0);
  assert.equal(code(() => s.stats(member)), "FORBIDDEN");
});
