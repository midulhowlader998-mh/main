/** Wave 18 Dev4: remaining module pages (attendance … rbac).
 * Real API shapes only (fake fetch), BN/EN, honest empty/error/
 * not-configured states, one-time SSO secret, no tenantId sent,
 * money never shown paid on request alone. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { LOCALES, t } from "../src/i18n.js";
import { escapeHtml, parseRoute, renderApp } from "../src/app.js";
import { createApiClient } from "../src/api.js";
import { MODULE_SLUGS } from "../src/modules.js";
import { BUILT_MODULE_PAGES, PAGE_NAMES } from "../src/pages.js";
import {
  REMAINING_FORMS, REMAINING_PAGE_NAMES, formatMinor18, validateRemainingForm,
} from "../src/remaining-pages.js";

const ANON = { status: "anonymous", me: null, profile: null, profileError: null, error: null };
const AUTHED = {
  status: "authenticated",
  me: { accountId: "acct-1", tenantId: "t1", authMethod: "cookie" },
  profile: { accountId: "acct-1", handle: "midul_h", displayName: "Midul",
    email: "midul@example.com", emailVerified: true, status: "active",
    verificationLevel: "none" },
  profileError: null, emailVerified: true, error: null,
};
const ready = (data, errors = {}, extra = {}) =>
  ({ status: "ready", data, errors, ...extra });
const render = (name, locale, state, auth = AUTHED) =>
  renderApp({ hash: `#/${name}`, locale, auth, pageState: { [name]: state } });

test("routes: 19 remaining pages, one toggle, nav, every module built except avatars/platform/design/observability/backup", () => {
  assert.equal(REMAINING_PAGE_NAMES.length, 19);
  for (const name of REMAINING_PAGE_NAMES) {
    assert.ok(PAGE_NAMES.includes(name), name);
    assert.equal(parseRoute(`#/${name}`).name, name);
    assert.equal(BUILT_MODULE_PAGES[name], `#/${name}`);
    for (const locale of LOCALES) {
      const html = render(name, locale, ready({}));
      assert.ok(html.includes(t(locale, `${name}.title`)), `${locale} ${name}`);
      assert.equal((html.match(/data-action="lang"/g) ?? []).length, 1, "one toggle");
      assert.ok(html.includes(`href="#/${name}"`), "nav link");
      const mod = renderApp({ hash: `#/modules/${name}`, locale, auth: AUTHED });
      assert.ok(mod.includes(`href="#/${name}"`), `${name} module page links real page`);
      assert.ok(!mod.includes(t(locale, "module.uiNotBuilt")));
    }
  }
  // Identity's built page is security settings (#/settings/security,
  // Wave 22) alongside the auth/profile screens. Avatars (steps
  // 56-60), the steps 141-165 platform/observability/backup and
  // the steps 166-170 design, steps 211-215 academic and
  // steps 256-260 communication and steps 276-285 certificate/safety modules
  // are in the catalog but have no built web page yet —
  // exactly those gaps, counted honestly (UI-not-built, no fake data).
  assert.deepEqual(MODULE_SLUGS.filter((s) => !BUILT_MODULE_PAGES[s]),
    ["academic", "communication", "certificate", "safety", "avatars",
      "platform", "design", "observability", "backup"]);
  assert.equal(PAGE_NAMES.length, 40); // 39 module pages + security settings
});

test("honest states: checking, empty, per-section error, anon gates", () => {
  for (const name of REMAINING_PAGE_NAMES) {
    for (const locale of LOCALES) {
      const checking = render(name, locale, { status: "checking", data: {}, errors: {} });
      assert.ok(checking.includes(t(locale, "page.checking")), `${name} checking`);
      const empty = render(name, locale, ready({}));
      assert.ok(!/testimonial|success stor/i.test(empty), `${name} no fake claims`);
    }
  }
  const errState = ready({ routines: [] },
    { sessions: { message: "অনুমতি নেই", code: "PERMISSION_DENIED" } });
  const html = render("attendance", "bn", errState);
  assert.ok(html.includes("PERMISSION_DENIED"), "server code shown in its section");
  assert.ok(html.includes(t("bn", "page.none")), "loaded empty section still stated");
  assert.ok(html.includes('data-action="retry-page" data-page="attendance"'));
  // Signed-out: tenant/personal pages gate; public catalogs still render.
  for (const name of ["attendance", "admission", "language", "ads", "automation",
    "analytics", "domains", "files", "audit", "sso", "billing", "payments", "rbac",
    "balance"]) {
    const anon = render(name, "en", ready({}), ANON);
    assert.ok(anon.includes(escapeHtml(t("en", "page.signIn"))), `${name} anon gate`);
    assert.ok(!anon.includes("data-page-form="), `${name} no form signed out`);
  }
  for (const name of ["books", "courses", "miniapps", "earning", "ai"]) {
    const anon = render(name, "en", ready({ catalog: [], store: [], scopes: [],
      listings: { items: [] }, status: { configured: false } }), ANON);
    assert.ok(anon.includes(t("en", `${name}.title`)), `${name} public section signed out`);
  }
});

test("attendance/admission: real rows, actions, forms, escaping", () => {
  const state = ready({
    routines: [{ id: "r1", title: "Term <script>x</script>", groupId: "class-6a",
      status: "draft", startsOn: "2026-12-01", endsOn: "2026-12-31" }],
    sessions: [{ id: "s1", title: "Math", date: "2026-12-20", status: "open", groupId: "class-6a" }],
    leave: [{ id: "l1", type: "sick", personId: "p1", startsOn: "2026-12-21",
      endsOn: "2026-12-22", status: "pending" }],
  });
  const html = render("attendance", "en", state);
  assert.ok(!html.includes("<script>x"), "routine title escaped");
  assert.ok(html.includes('data-action="attendance-publish-routine" data-id="r1"'));
  assert.ok(html.includes('data-action="attendance-check-in" data-id="s1"'));
  assert.ok(html.includes('data-action="attendance-cancel-leave" data-id="l1"'));
  assert.ok(html.includes('data-page-form="attendance-routine"'));
  assert.ok(html.includes('data-page-form="attendance-leave"'));
  const adm = render("admission", "en", ready({
    cycles: [{ id: "cy1", title: "Class 6", program: "school", session: "2027",
      capacity: 120, status: "open" }],
  }));
  assert.ok(adm.includes("Class 6") && adm.includes("120"));
  assert.ok(adm.includes('data-action="admission-close-cycle" data-id="cy1"'));
  assert.ok(adm.includes('data-page-form="admission-apply"'));
});

test("books/courses: catalog money, enrol/save, cert result, no paid claim", () => {
  const books = render("books", "en", ready({
    catalog: [{ id: "b1", title: "Book <b>One</b>", author: "A", category: "self",
      language: "bn", priceMinor: 25000, currency: "BDT", status: "published" }],
    library: [{ bookId: "b1", title: "Book One" }],
    continueReading: { items: [{ bookId: "b1", bookTitle: "Book One", percent: 40 }] },
    bookmarks: [{ id: "bm1", bookId: "b1", chapterId: "ch1", label: "mark" }],
    entitlements: [{ bookId: "b1", source: "purchase", status: "active" }],
  }));
  assert.ok(!books.includes("<b>One</b>"), "book title escaped");
  assert.ok(books.includes("250.00 BDT"));
  assert.ok(books.includes('data-action="books-save" data-id="b1"'));
  assert.ok(books.includes('data-action="books-remove-bookmark" data-id="bm1"'));
  const courses = render("courses", "en", ready({
    catalog: [{ id: "c1", title: "Spoken English", slug: "spoken", level: "beginner",
      language: "en", priceMinor: 50000, currency: "BDT", status: "published" }],
    mine: [{ id: "c2", title: "Draft course", slug: "draft", priceMinor: 0,
      currency: "BDT", status: "draft" }],
    enrolments: [{ id: "e1", courseId: "c1", status: "pending_payment" }],
  }, {}, { certResult: { valid: false, status: "revoked", code: "CERT-1" } }));
  assert.ok(courses.includes("500.00 BDT"));
  assert.ok(courses.includes("pending_payment"), "server status verbatim, not active");
  assert.ok(courses.includes('data-action="courses-enrol" data-id="c1"'));
  assert.ok(courses.includes('data-action="courses-publish" data-id="c2"'));
  assert.ok(courses.includes("revoked"), "cert result as server said");
  assert.ok(courses.includes('data-page-form="courses-verify-cert"'));
});

test("language/ai: due cards grade, vocab, not-configured AI honest", () => {
  const lang = render("language", "en", ready({
    enrollments: [{ languageCode: "en", sourceLanguageCode: "bn", dailyGoalXp: 20 }],
    vocab: { items: [{ id: "v1", term: "apple", meaningBn: "আপেল", languageCode: "en", cefr: "A1" }] },
    frames: { items: [{ id: "f1", pattern: "I want {object}.", languageCode: "en", cefr: "A1" }] },
    due: { items: [{ card: { id: "cd1" }, prompt: { term: "apple" }, answer: { meaningBn: "আপেল" } }] },
    progress: { languageCode: "en", cefrContentMastery: null },
  }, {}, { languageCode: "en" }));
  assert.ok(lang.includes("apple") && lang.includes("আপেল"));
  assert.ok(lang.includes('data-action="language-review" data-id="cd1" data-grade="5"'));
  assert.ok(lang.includes('data-action="language-add-card" data-id="v1"'));
  const ai = render("ai", "en", ready({
    status: { configured: false, providerConfigured: false, modelsConfigured: false, modelCount: 0 },
  }, { usage: { message: "no ledger", code: "AI_LEDGER_NOT_CONFIGURED" } }));
  assert.ok(ai.includes("false"), "not configured shown as-is");
  assert.ok(ai.includes("AI_LEDGER_NOT_CONFIGURED"));
  assert.ok(ai.includes('data-page-form="ai-tutor"'));
  const answered = render("ai", "bn", ready({ status: { configured: true } }, {},
    { aiResult: { text: "উত্তর <script>x</script>", model: "m1", mode: "socratic" } }));
  assert.ok(!answered.includes("<script>x"), "AI answer escaped");
  assert.ok(answered.includes("m1"));
});

test("ads/automation/analytics: campaigns, workflows, summary", () => {
  const ads = render("ads", "en", ready({
    advertisers: [{ id: "ad1", name: "Shop", contactEmail: "a@example.com", status: "active" }],
    campaigns: [{ id: "cp1", name: "Launch", pricingModel: "cpc", bidMinor: 150,
      totalBudgetMinor: 100000, currency: "BDT", status: "draft" }],
  }, {}, { advertiserId: "ad1" }));
  assert.ok(ads.includes("1.50 BDT") && ads.includes("1000.00 BDT"));
  assert.ok(ads.includes('data-action="ads-submit-campaign" data-id="cp1"'));
  const auto = render("automation", "en", ready({
    catalogue: { triggers: [{ id: "manual", kind: "trigger" }], actions: [{ id: "notify.send" }] },
    workflows: [{ id: "w1", status: "enabled", version: 2,
      definition: { name: "Welcome", trigger: { type: "manual" } } }],
    runs: [{ id: "rn1", workflowId: "w1", status: "succeeded" }],
    templates: [{ id: "tp1", name: "Tpl", slug: "tpl", priceMinor: 0, currency: "BDT", status: "published" }],
    stats: { workflows: 1, runs: 3, succeeded: 3, failed: 0 },
  }));
  assert.ok(auto.includes("Welcome") && auto.includes("manual"));
  assert.ok(auto.includes('data-action="automation-run" data-id="w1"'));
  assert.ok(auto.includes('data-action="automation-install-template" data-id="tp1"'));
  const an = render("analytics", "en", ready({
    summary: { total: 42, uniqueSubjects: 7 }, count: { count: 42 },
    timeseries: { rows: [{ bucket: "2026-12-20", count: 5 }] },
  }));
  assert.ok(an.includes("42") && an.includes("2026-12-20"));
  assert.ok(an.includes('data-page-form="analytics-event"'));
});

test("domains/files/audit: slug, custom domain, quota, chain verify", () => {
  const dom = render("domains", "en", ready({
    slug: { slug: { slug: "my-school", status: "active" } },
    custom: [{ domain: "school.example.com", status: "pending_dns", sslStatus: "none" }],
  }, {}, { slugCheck: { slug: "other", available: false, reason: "reserved" } }));
  assert.ok(dom.includes("my-school") && dom.includes("pending_dns"));
  assert.ok(dom.includes('data-action="domains-verify" data-id="school.example.com"'));
  assert.ok(dom.includes("reserved"));
  const files = render("files", "en", ready({
    files: [{ id: "f1", filename: "a.pdf", contentType: "application/pdf",
      sizeBytes: 1234, status: "pending", scanStatus: "pending", visibility: "private" }],
    quota: { usedBytes: 1234, fileCount: 1 },
  }));
  assert.ok(files.includes("a.pdf") && files.includes("1234"));
  assert.ok(files.includes(t("en", "files.note")),
    "upload-record-only honesty note (scan-state is platform-gated)");
  assert.ok(files.includes('data-action="files-abort" data-id="f1"'));
  const audit = render("audit", "en", ready({
    entries: { entries: [{ seq: 9, action: "user.role_changed", actorId: "a1", outcome: "success" }] },
    head: { seq: 9, hash: "abc123" }, verify: { ok: true, count: 9 },
  }, {}, { exportResult: { count: 2, totalMatching: 9, truncated: true, format: "json" } }));
  assert.ok(audit.includes("user.role_changed") && audit.includes("abc123"));
  assert.ok(audit.includes("true"), "truncated export labelled");
});

test("miniapps/sso: store install state, secret shown once from memory", () => {
  const mini = render("miniapps", "en", ready({
    store: [{ slug: "calc", name: "Calculator", category: "tools", version: "1.0.0" },
      { slug: "notes", name: "Notes", category: "tools", version: "2.0.0" }],
    scopes: [{ name: "profile.read", description: "Read profile", risk: "low" }],
    installs: { installs: [{ slug: "calc", version: "1.0.0", status: "active" }] },
    myApps: [{ slug: "mine", name: "Mine", status: "draft" }],
  }));
  assert.ok(mini.includes('data-action="miniapps-uninstall" data-id="calc"'));
  assert.ok(mini.includes('data-action="miniapps-install" data-id="notes"'));
  assert.ok(mini.includes("profile.read"));
  const sso = render("sso", "en", ready({
    clients: [{ clientId: "cl1", name: "My App", clientType: "confidential",
      status: "active", redirectUris: ["https://app.example.com/cb"],
      allowedScopes: ["openid", "profile"] }],
    consents: [{ clientId: "cl2", clientName: "Other", scopes: ["openid"] }],
  }, {}, { freshSecret: "s3cr3t-once" }));
  assert.ok(sso.includes("s3cr3t-once"), "one-time secret from memory state");
  assert.ok(sso.includes(t("en", "sso.secretOnce")));
  assert.ok(sso.includes('data-action="sso-rotate" data-id="cl1"'));
  assert.ok(sso.includes('data-action="sso-revoke-consent" data-id="cl2"'));
  const noSecret = render("sso", "en", ready({ clients: [], consents: [] }));
  assert.ok(!noSecret.includes("s3cr3t"), "no secret invented");
});

test("billing/payments/earning/rbac: money states verbatim, permissions", () => {
  const billing = render("billing", "en", ready({
    prices: { items: [{ id: "p1", productRef: "pro", amountMinor: 99900,
      currency: "BDT", interval: "month", active: true }] },
    invoices: { items: [{ id: "i1", status: "open", totalMinor: 99900, currency: "BDT" }] },
  }));
  assert.ok(billing.includes("999.00 BDT") && billing.includes("open"));
  assert.ok(billing.includes('data-action="billing-subscribe" data-id="p1"'));
  const payments = render("payments", "en", ready({
    providers: [{ id: "bkash", name: "bKash", status: "not_configured", configured: false }],
    payments: [{ id: "pay1", providerId: "bkash", amountMinor: 5000,
      currency: "BDT", status: "pending", reference: "order-1" }],
    refunds: [{ id: "rf1", amountMinor: 1000, currency: "BDT", status: "pending" }],
  }, {}, { refundPaymentId: "pay1" }));
  assert.ok(payments.includes("not_configured") && payments.includes("pending"));
  assert.ok(!payments.includes("succeeded"), "never shown paid on request");
  const earning = render("earning", "en", ready({
    listings: { items: [{ id: "li1", title: "Ebook", category: "book",
      priceMinor: 30000, currency: "BDT", status: "published" }] },
    balance: { currency: "BDT", availableMinor: 12000, heldMinor: 5000 },
    myListings: { items: [{ id: "li2", title: "Mine", priceMinor: 1000, currency: "BDT", status: "draft" }] },
    myOrders: { items: [{ id: "o1", listingId: "li1", status: "pending_payment", totalMinor: 30000, currency: "BDT" }] },
    ledger: { items: [{ id: "le1", kind: "sale", amountMinor: 30000, currency: "BDT" }] },
    payouts: { items: [{ id: "po1", amountMinor: 10000, currency: "BDT", status: "requested", destinationRef: "****1234" }] },
    affiliate: { code: "midul", status: "active" },
  }));
  assert.ok(earning.includes("120.00 BDT") && earning.includes("50.00 BDT"),
    "available and held separate");
  assert.ok(earning.includes("pending_payment") && earning.includes("****1234"));
  assert.ok(earning.includes('data-action="earning-order" data-id="li1"'));
  const rbac = render("rbac", "en", ready({
    effective: { permissions: ["tenant.read", "tenant.rbac.read"] },
    matrix: { roles: [{ code: "tenant_owner", scope: "tenant", permissions: ["a", "b"] }] },
    assignments: [{ id: "as1", roleCode: "custom_x", userId: "u2", scope: "tenant", status: "active" }],
    customRoles: [{ code: "custom_x", name: "Helper", permissions: ["tenant.read"] }],
  }, {}, { checkResult: { permission: "tenant.rbac.assign", allowed: false, reason: "no grant" } }));
  assert.ok(rbac.includes("tenant.rbac.read") && rbac.includes("tenant_owner"));
  assert.ok(rbac.includes("false") && rbac.includes("no grant"));
  assert.ok(rbac.includes('data-action="rbac-revoke-assignment" data-id="as1"'));
});

test("validators: remaining forms", () => {
  assert.deepEqual(validateRemainingForm("attendance-leave",
    { personId: "p1", type: "sick", startsOn: "2026-12-21", endsOn: "2026-12-22" }).errors, {});
  assert.ok(validateRemainingForm("attendance-leave",
    { personId: "p1", type: "holiday", startsOn: "21-12", endsOn: "" }).errors.type);
  assert.deepEqual(validateRemainingForm("sso-client",
    { name: "App", clientType: "public", redirectUris: "https://a.example.com/cb, https://b.example.com/cb",
      allowedScopes: "openid, profile" }).values.redirectUris.length, 2);
  assert.ok(validateRemainingForm("automation-create", { definition: "not json" }).errors.definition);
  assert.deepEqual(validateRemainingForm("automation-create",
    { definition: '{"name":"W","trigger":{"type":"manual"},"steps":[]}' }).errors, {});
  assert.ok(validateRemainingForm("payments-create",
    { providerId: "x", amountMinor: "-5", currency: "BDT" }).errors.amountMinor);
  assert.ok(validateRemainingForm("miniapps-create",
    { slug: "a", name: "A", version: "1.0.0", entryUrl: "javascript:alert(1)" }).errors.entryUrl);
  assert.equal(formatMinor18(12345, "BDT"), "123.45 BDT");
  assert.equal(formatMinor18(500, "JPY"), "500 JPY");
  assert.equal(formatMinor18(1.5, "BDT"), "—");
  for (const kind of Object.keys(REMAINING_FORMS)) {
    const [page] = REMAINING_FORMS[kind];
    assert.ok(REMAINING_PAGE_NAMES.includes(page), `${kind} page`);
  }
});

test("api: wave18 endpoints, CSRF, idempotency, shapes, no tenantId", async () => {
  const calls = [];
  const ok = (data, status = 200) =>
    ({ ok: true, status, json: async () => ({ data, requestId: "r" }) });
  const listFor = (url) => {
    for (const field of ["routines", "sessions", "leave", "cycles", "books",
      "library", "bookmarks", "entitlements", "courses", "enrolments",
      "advertisers", "campaigns", "workflows", "runs", "templates",
      "domains", "files", "apps", "scopes", "clients", "consents",
      "providers", "payments", "refunds", "assignments", "customRoles"]) {
      if (url.includes(field === "leave" ? "/attendance/leave" : field)) return { [field]: [] };
    }
    return null;
  };
  const api = createApiClient({
    cookieReader: () => "__Host-csrf=tok123",
    fetchImpl: async (url, opts) => {
      calls.push({ url, opts });
      if (url.includes("/books/continue-reading") || url.includes("/language/vocab")
        || url.includes("/language/frames") || url.includes("/language/cards/due")
        || url.includes("/billing/prices") || url.includes("/billing/invoices")
        || url.includes("/earning/")) return ok({ items: [] });
      const listed = listFor(url);
      if (listed && opts.method === "GET") return ok(listed);
      return ok({ id: "x", clientSecret: "once" });
    },
  });
  assert.deepEqual(await api.attendanceRoutines(), []);
  assert.deepEqual(await api.admissionCycles(), []);
  assert.deepEqual(await api.booksCatalog(), []);
  assert.deepEqual(await api.coursesCatalog(), []);
  assert.deepEqual(await api.languageVocab(), { items: [] });
  assert.deepEqual(await api.adsAdvertisers(), []);
  assert.deepEqual(await api.automationWorkflows(), []);
  assert.deepEqual(await api.domainsCustom(), []);
  assert.deepEqual(await api.filesList(), []);
  assert.deepEqual(await api.miniappsStore(), []);
  assert.deepEqual(await api.ssoClients(), []);
  assert.deepEqual(await api.billingPrices(), { items: [] });
  assert.deepEqual(await api.paymentsList(), []);
  assert.deepEqual(await api.earningListings(), { items: [] });
  assert.deepEqual(await api.rbacAssignments(), []);
  // A malformed list answer is an error, never an empty list.
  const bad = createApiClient({ fetchImpl: async () => ok({ nope: true }) });
  await assert.rejects(() => bad.booksCatalog(), /bad|response/i);

  await api.attendanceCreateRoutine({ groupId: "g1", title: "T" });
  let last = calls.at(-1);
  assert.match(last.url, /\/api\/v1\/attendance\/routines$/);
  assert.equal(last.opts.headers["x-csrf-token"], "tok123");
  assert.ok(!JSON.parse(last.opts.body).tenantId, "no tenantId sent");
  await api.paymentsCreate({ providerId: "bkash", amountMinor: 100, currency: "BDT" }, "idem-1");
  last = calls.at(-1);
  assert.match(last.url, /\/api\/v1\/payments$/);
  assert.equal(JSON.parse(last.opts.body).idempotencyKey, "idem-1");
  await api.earningOrder("li 1", "idem-2");
  assert.equal(JSON.parse(calls.at(-1).opts.body).listingId, "li 1");
  await api.ssoRegisterClient({ name: "App", clientType: "public", redirectUris: [] });
  assert.match(calls.at(-1).url, /\/api\/v1\/sso\/clients$/);
  await api.domainsVerify("school.example.com");
  assert.match(calls.at(-1).url, /\/domains\/custom\/school\.example\.com\/verify$/);
  await api.languageReviewCard("cd1", 4, "attempt-1");
  assert.deepEqual(JSON.parse(calls.at(-1).opts.body), { grade: 4, clientAttemptId: "attempt-1" });
});

test("browser wiring: wave18 jobs/forms/actions, secret memory-only", () => {
  const main = readFileSync(new URL("../src/main.js", import.meta.url), "utf8");
  for (const name of REMAINING_PAGE_NAMES) {
    assert.ok(main.includes(`${name}: [[`) || main.includes(`"${name}"`),
      `${name} wired in loadPage`);
  }
  assert.ok(main.includes("WAVE18_ACTIONS"));
  assert.ok(main.includes("validateRemainingForm"));
  assert.ok(main.includes("freshSecret: null"), "secret cleared on navigation");
  assert.ok(!/localStorage\.setItem\([^)]*(secret|clientSecret)/i.test(main),
    "secret never stored");
  const pages = readFileSync(new URL("../src/remaining-pages.js", import.meta.url), "utf8");
  assert.ok(!/secretHash|storageKey/.test(pages), "no hash/storage fields rendered");
});

// Regression (steps 66-90 wiring QA P2-2): the web upload form must
// carry the mandatory upload context, or the live start route
// answers 422 UPLOAD_CONTEXT_INVALID.
test("files-upload form carries context; api forwards it", async () => {
  const base = { filename: "a.png", contentType: "image/png",
    sizeBytes: "100", sha256: "a".repeat(64), visibility: "private" };
  const missing = validateRemainingForm("files-upload", base);
  assert.ok(missing.errors.context, "context required in form");
  const bad = validateRemainingForm("files-upload",
    { ...base, context: "nope" });
  assert.ok(bad.errors.context, "unknown context refused in form");
  const good = validateRemainingForm("files-upload",
    { ...base, context: "attachment" });
  assert.deepEqual(good.errors, {});
  assert.equal(good.values.context, "attachment");
  for (const ctx of ["document", "profile_photo", "course_material",
    "media"])
    assert.deepEqual(validateRemainingForm("files-upload",
      { ...base, context: ctx }).errors, {}, ctx);
  // Rendered form actually shows the field in both locales.
  for (const locale of LOCALES) {
    const html = render("files", locale, ready({}));
    assert.ok(html.includes('name="context"'), `${locale} context field`);
    assert.ok(html.includes(t(locale, "f.context")), `${locale} label`);
  }
  // The API path sends context in the start payload.
  const calls = [];
  const api = createApiClient({ fetchImpl: async (url, opts) => {
    calls.push({ url, opts });
    return { ok: true, status: 201,
      json: async () => ({ data: { upload: {} }, requestId: "r" }) };
  } });
  await api.filesInitiateUpload(good.values, "idem-ctx");
  const sent = JSON.parse(calls.at(-1).opts.body);
  assert.equal(sent.context, "attachment");
  assert.match(calls.at(-1).url, /\/api\/v1\/files\/uploads$/);
});

// Steps 96-100: balance page — total/held/usable/points separate,
// honest zero on an empty ledger, no figures without a wallet id,
// API bound to GET /api/v1/balance/wallets/:walletId.
test("balance: separate rows, empty zero, no-id honest, api path", async () => {
  const view = {
    walletId: "w-1", currency: "BDT", status: "active",
    availableMinor: 700, heldMinor: 300, totalMinor: 1000,
    usableMinor: 700, points: 42, entryCount: 3, isEmpty: false,
    presentation: {
      statusLabel: { bn: "সক্রিয়", en: "Active" }, emptyLabel: null,
    },
  };
  for (const locale of LOCALES) {
    const html = render("balance", locale, ready({ balance: view }, {}, { walletId: "w-1" }));
    for (const key of ["balance.total", "balance.held", "balance.usable", "balance.points"])
      assert.ok(html.includes(t(locale, key)), `${locale} ${key} label`);
    assert.ok(html.includes("10.00 BDT"), "total separate");
    assert.ok(html.includes("3.00 BDT"), "held separate");
    assert.ok(html.includes("7.00 BDT"), "usable separate");
    assert.ok(html.includes(">42<"), "points separate, not money");
    assert.ok(!html.includes(t(locale, "balance.empty")), "not empty");
    assert.ok(html.includes('data-page-form="balance-load"'));
  }
  const empty = render("balance", "bn", ready({
    balance: { ...view, availableMinor: 0, heldMinor: 0, totalMinor: 0,
      usableMinor: 0, points: 0, entryCount: 0, isEmpty: true,
      presentation: { statusLabel: { bn: "সক্রিয়", en: "Active" },
        emptyLabel: { bn: t("bn", "balance.empty"), en: t("en", "balance.empty") } } },
  }, {}, { walletId: "w-1" }));
  assert.ok(empty.includes(t("bn", "balance.empty")), "honest zero stated");
  assert.ok(empty.includes("0.00 BDT"), "server-proved zero shown");
  // No wallet id / no data: honest message, no invented figures.
  for (const locale of LOCALES) {
    const noId = render("balance", locale, ready({}));
    assert.ok(noId.includes(t(locale, "balance.noWalletId")), `${locale} no-id`);
    assert.ok(!/\d+\.\d{2} BDT/.test(noId), `${locale} no fake figure`);
  }
  const err = render("balance", "en", ready({},
    { balance: { message: "not found", code: "BALANCE_WALLET_NOT_FOUND" } },
    { walletId: "w-x" }));
  assert.ok(err.includes("BALANCE_WALLET_NOT_FOUND"), "server error verbatim");
  assert.ok(validateRemainingForm("balance-load", { walletId: "w-1" }).errors
    && !validateRemainingForm("balance-load", { walletId: "w-1" }).errors.walletId);
  assert.ok(validateRemainingForm("balance-load", {}).errors.walletId);
  const calls = [];
  const api = createApiClient({ fetchImpl: async (url, opts) => {
    calls.push({ url, opts });
    return { ok: true, status: 200,
      json: async () => ({ data: view, requestId: "r" }) };
  } });
  assert.deepEqual(await api.balanceWallet("w 1/x"), view);
  assert.equal(calls.at(-1).url, "/api/v1/balance/wallets/w%201%2Fx");
  assert.equal(calls.at(-1).opts.method, "GET");
  const main = readFileSync(new URL("../src/main.js", import.meta.url), "utf8");
  assert.ok(main.includes("api.balanceWallet("), "main binds balance API");
  assert.ok(main.includes('"balance-load"'), "load form wired");
});
