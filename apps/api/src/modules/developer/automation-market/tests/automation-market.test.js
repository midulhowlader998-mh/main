import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { AutomationMarketService, AUTOMATION_MARKET_ROUTES,
  automationMarketScreen, automationConsentScreen,
  createAutomationMarketRoutes, errorMessages, ERROR_TEXT }
  from "../index.js";

const manager = { tenantId: "t1", actorId: "mgr1", role: "market_manager", ageBand: "adult" };
const manager2 = { tenantId: "t2", actorId: "mgr2", role: "market_manager", ageBand: "adult" };
const admin = { tenantId: "t1", actorId: "root1", role: "super_admin", ageBand: "adult" };
const dev = { tenantId: "t1", actorId: "dev1", role: "developer",
  developerSlug: "rahim-dev", ageBand: "adult" };
const member = { tenantId: "t9", actorId: "user1", role: "member", ageBand: "adult" };
const teen = { tenantId: "t9", actorId: "teen1", role: "member", ageBand: "teen" };
const child = { tenantId: "t9", actorId: "kid1", role: "member", ageBand: "child" };
const unknown = { tenantId: "t9", actorId: "who1", role: "member" };
const visitor = { role: "visitor" };
const base = (over = {}) => ({
  slug: "morning-reminder", titleBn: "সকালের মনে করানো", titleEn: "Morning Reminder",
  summaryBn: "প্রতিদিন সকালে বিজ্ঞপ্তি", summaryEn: "A notification every morning",
  categories: ["productivity"], tags: ["reminder", "daily"],
  visibility: "public", reviewState: "approved", publishState: "published",
  approvalRef: "review-decision-1", version: "1.0.0", ageRating: "everyone",
  trigger: { type: "schedule.daily", params: { timeOfDay: "morning" } },
  steps: [{ id: "notify", action: "notification.send",
    params: { messageKey: "good-morning" } }],
  price: { type: "free" },
  developer: { slug: "rahim-dev", displayName: "Rahim", actorId: "dev1" },
  ...over });
const paidTemplate = (over = {}) => base({ slug: "payment-alert",
  titleBn: "টাকার খবর", titleEn: "Payment Alert",
  summaryBn: "টাকা এলে জানান", summaryEn: "Know when payment arrives",
  categories: ["finance"], tags: ["money"], ageRating: "adult",
  trigger: { type: "payment.received", params: {} },
  steps: [
    { id: "save", action: "record.create", params: { collection: "payments" } },
    { id: "ping", action: "webhook.call", params: { destinationKey: "my-server" } }],
  price: { type: "paid", amountMinor: 49900, currency: "BDT" }, ...over });
const teenTemplate = (over = {}) => base({ slug: "form-to-sheet",
  titleBn: "ফর্ম থেকে তালিকা", titleEn: "Form To List",
  summaryBn: "ফর্মের উত্তর তালিকায়", summaryEn: "Form answers into a list",
  categories: ["education"], tags: ["form"], ageRating: "teen",
  trigger: { type: "form.submitted", params: { formKey: "admission" } },
  steps: [{ id: "save", action: "record.create", params: { collection: "answers" } }],
  developer: { slug: "karim-dev", displayName: "Karim", actorId: "dev9" }, ...over });
const seeded = (opts = {}) => {
  const s = new AutomationMarketService(opts);
  s.syncListing(manager, base());
  s.syncListing(manager, paidTemplate());
  s.syncListing(manager2, teenTemplate());
  return s;
};
const consentFor = async (s, actor, slug) => {
  const summary = await s.consentSummary(actor, slug);
  return { consent: true,
    acknowledgedPermissions: summary.permissions.map((p) => p.code) };
};

test("বাজারের তালিকা: শুধু অনুমোদিত+প্রকাশিত, বাকি সব বাইরে", async () => {
  const s = seeded();
  const hidden = [
    base({ slug: "private-one", visibility: "private" }),
    base({ slug: "draft-one", reviewState: "draft", publishState: "unpublished", approvalRef: null }),
    base({ slug: "rejected-one", reviewState: "rejected", publishState: "unpublished", approvalRef: null }),
    base({ slug: "yanked-one", publishState: "yanked" }),
    base({ slug: "unpublished-one", publishState: "unpublished" }),
  ];
  for (const h of hidden) s.syncListing(manager, h);
  const list = await s.listListings(member, {});
  assert.equal(list.total, 3);
  assert.deepEqual(list.listings.map((l) => l.slug).sort(),
    ["form-to-sheet", "morning-reminder", "payment-alert"]);
  for (const h of hidden)
    await assert.rejects(() => s.getListing(member, h.slug),
      (e) => e.code === "NOT_FOUND", h.slug);
  // প্রকাশ অনুমোদন ছাড়া নয়; অনুমোদনে প্রমাণ বাধ্যতামূলক।
  assert.throws(() => s.syncListing(manager,
    base({ slug: "no-approval", approvalRef: null })),
    (e) => e.code === "APPROVAL_REQUIRED");
  assert.throws(() => s.syncListing(manager,
    base({ slug: "sneaky", reviewState: "draft", approvalRef: null })),
    (e) => e.code === "APPROVAL_REQUIRED");
  // ডেভেলপার/সদস্য নিজে তালিকাভুক্ত হতে পারেন না।
  assert.throws(() => s.syncListing(dev, base({ slug: "self-listed" })),
    (e) => e.code === "FORBIDDEN");
  assert.throws(() => s.syncListing(member, base({ slug: "self-listed" })),
    (e) => e.code === "FORBIDDEN");
});

test("declarative allowlist: কোড/URL/অজানা action/param সব প্রত্যাখ্যাত", () => {
  const s = new AutomationMarketService();
  const bad = [
    base({ trigger: { type: "cron.raw", params: { expression: "* * * * *" } } }),
    base({ steps: [{ id: "x", action: "code.eval", params: {} }] }),
    base({ steps: [{ id: "x", action: "http.request",
      params: { url: "https://evil.example" } }] }),
    // webhook গন্তব্যে URL নয়, শুধু নিজের destinationKey।
    base({ ageRating: "adult", steps: [{ id: "x", action: "webhook.call",
      params: { destinationKey: "https://evil.example/hook" } }] }),
    base({ ageRating: "adult", steps: [{ id: "x", action: "webhook.call",
      params: { destinationKey: "ok-key", url: "https://evil.example" } }] }),
    base({ steps: [{ id: "x", action: "notification.send",
      params: { messageKey: "hi", script: "alert(1)" } }] }),
    base({ steps: [{ id: "x", action: "notification.send", params: {} }] }),
    base({ steps: [] }),
    base({ steps: [{ id: "x", action: "delay.wait", params: { minutes: 0 } }] }),
    base({ steps: [{ id: "x", action: "delay.wait", params: { minutes: 999999 } }] }),
    base({ steps: [
      { id: "same", action: "delay.wait", params: { minutes: 5 } },
      { id: "same", action: "delay.wait", params: { minutes: 6 } }] }),
    base({ steps: Array.from({ length: 21 }, (_, i) =>
      ({ id: `step-${i}`, action: "delay.wait", params: { minutes: 1 } })) }),
    base({ trigger: { type: "schedule.daily", params: { timeOfDay: "midnight" } } }),
    base({ steps: [{ id: "x", action: "condition.check",
      params: { field: "status", operator: "eq", value: "https://evil.example" } }] }),
  ];
  for (const b of bad)
    assert.throws(() => s.syncListing(manager, b),
      (e) => e.code === "INVALID_TEMPLATE", JSON.stringify(b.steps ?? b.trigger));
  // হাতে লেখা অনুমতি পাঠানো নিষিদ্ধ — অনুমতি derived।
  assert.throws(() => s.syncListing(manager,
    base({ permissions: ["notifications.send"] })),
    (e) => e.code === "FORBIDDEN_FIELD");
  assert.throws(() => s.syncListing(manager, base({ code: "run()" })),
    (e) => e.code === "FORBIDDEN_FIELD");
});

test("অনুমতি derived: trigger+action থেকে, সারাংশে হুবহু", async () => {
  const s = seeded();
  const summary = await s.consentSummary(member, "payment-alert");
  assert.deepEqual(summary.permissions.map((p) => p.code),
    ["records.write", "payments.read", "network.external"]);
  assert.deepEqual(summary.sensitivePermissions,
    ["payments.read", "network.external"]);
  assert.equal(summary.trigger.type, "payment.received");
  assert.deepEqual(summary.steps.map((x) => x.action),
    ["record.create", "webhook.call"]);
  const free = await s.consentSummary(member, "morning-reminder");
  assert.deepEqual(free.permissions.map((p) => p.code),
    ["automation.schedule", "notifications.send"]);
  assert.deepEqual(free.sensitivePermissions, []);
});

test("শিশু-নিরাপত্তা: বয়স-ব্যান্ড ও ছাঁচের কঠিন সীমা", async () => {
  const s = seeded();
  for (const actor of [child, unknown, visitor]) {
    const list = await s.listListings(actor, {});
    assert.deepEqual(list.listings.map((l) => l.slug), ["morning-reminder"]);
    await assert.rejects(() => s.getListing(actor, "payment-alert"),
      (e) => e.code === "NOT_FOUND");
    await assert.rejects(() => s.getListing(actor, "form-to-sheet"),
      (e) => e.code === "NOT_FOUND");
  }
  const teenList = await s.listListings(teen, {});
  assert.deepEqual(teenList.listings.map((l) => l.slug).sort(),
    ["form-to-sheet", "morning-reminder"]);
  // everyone ছাঁচে মাঝারি/সংবেদনশীল অনুমতি আসতেই পারে না।
  assert.throws(() => s.syncListing(manager, base({ slug: "kid-email",
    steps: [{ id: "mail", action: "email.send", params: { templateKey: "hi" } }] })),
    (e) => e.code === "INVALID_TEMPLATE");
  assert.throws(() => s.syncListing(manager, base({ slug: "kid-form",
    trigger: { type: "form.submitted", params: { formKey: "x-form" } } })),
    (e) => e.code === "INVALID_TEMPLATE");
  // teen ছাঁচে টাকা/বাইরে-পাঠানো নয়।
  assert.throws(() => s.syncListing(manager, teenTemplate({ slug: "teen-pay",
    steps: [{ id: "pay", action: "payment.request",
      params: { amountMinor: 100, currency: "BDT" } }] })),
    (e) => e.code === "INVALID_TEMPLATE");
  assert.throws(() => s.syncListing(manager, teenTemplate({ slug: "teen-hook",
    steps: [{ id: "hook", action: "webhook.call",
      params: { destinationKey: "my-server" } }] })),
    (e) => e.code === "INVALID_TEMPLATE");
  assert.throws(() => s.syncListing(manager, teenTemplate({ slug: "teen-money",
    trigger: { type: "payment.received", params: {} } })),
    (e) => e.code === "INVALID_TEMPLATE");
});

test("খোঁজ, ছাঁকনি, বিভাগ ও ক্রম আসল তথ্য থেকে", async () => {
  const s = seeded();
  assert.equal((await s.listListings(member, { q: "সকাল" })).total, 1);
  assert.equal((await s.listListings(member, { category: "finance" })).total, 1);
  assert.equal((await s.listListings(member, { price: "paid" })).total, 1);
  assert.equal((await s.listListings(member, { trigger: "form.submitted" })).total, 1);
  assert.equal((await s.listListings(member, { action: "webhook.call" })).total, 1);
  assert.equal((await s.listListings(member,
    { permission: "network.external" })).total, 1);
  const cats = s.categories(member);
  assert.equal(cats.total, 3);
  assert.deepEqual(cats.prices, { free: 2, paid: 1 });
  assert.ok(cats.triggers.some((t) => t.name === "payment.received" && t.count === 1));
  const byPrice = await s.listListings(member, { sort: "price_desc" });
  assert.equal(byPrice.listings[0].slug, "payment-alert");
  await assert.rejects(() => s.listListings(member, { trigger: "nope" }),
    (e) => e.code === "VALIDATION");
  const profile = await s.developerProfile(member, "rahim-dev");
  assert.equal(profile.total, 2);
  await assert.rejects(() => s.developerProfile(member, "nobody-dev"),
    (e) => e.code === "NOT_FOUND");
});

test("ইনস্টল: সম্মতি বাধ্যতামূলক, port অসংযুক্ত হলে সৎ ৫০৩", async () => {
  const s = seeded();
  await assert.rejects(() => s.install(member, "morning-reminder", {}),
    (e) => e.code === "CONSENT_REQUIRED" && e.status === 409);
  await assert.rejects(() => s.install(member, "morning-reminder",
    { consent: true, acknowledgedPermissions: ["notifications.send"] }),
    (e) => e.code === "PERMISSION_MISMATCH");
  const body = await consentFor(s, member, "morning-reminder");
  await assert.rejects(() => s.install(member, "morning-reminder", body),
    (e) => e.code === "INSTALL_UNBOUND" && e.status === 503);
  assert.equal(s.myInstalls(member).total, 0);
  const view = await s.getListing(member, "morning-reminder");
  assert.equal(view.installState, "unavailable");
  assert.equal(view.runtimeState, "not_installed");
  await assert.rejects(() => s.install(visitor, "morning-reminder", body),
    (e) => e.code === "FORBIDDEN");
});

test("paid অধিকার: port অসংযুক্ত হলে pending, ভুয়া owned নয়", async () => {
  const s = seeded({ installPort: async () => ({ installed: true }) });
  const view = await s.getListing(member, "payment-alert");
  assert.equal(view.entitlement.state, "pending");
  assert.equal(view.installState, "entitlement_pending");
  const body = await consentFor(s, member, "payment-alert");
  await assert.rejects(() => s.install(member, "payment-alert", body),
    (e) => e.code === "ENTITLEMENT_PENDING");
  assert.equal(s.myInstalls(member).total, 0);
  const notOwned = seeded({ installPort: async () => ({ installed: true }),
    entitlementChecker: async () => ({ owned: false }) });
  await assert.rejects(async () =>
    notOwned.install(member, "payment-alert",
      await consentFor(notOwned, member, "payment-alert")),
    (e) => e.code === "NOT_OWNED" && e.status === 403);
  const owned = seeded({ installPort: async () => ({ installed: true }),
    entitlementChecker: async () => ({ owned: true }) });
  const done = await owned.install(member, "payment-alert",
    await consentFor(owned, member, "payment-alert"));
  assert.equal(done.installed, true);
  assert.equal((await owned.getListing(member, "payment-alert")).installState,
    "installed");
});

test("ইনস্টল সফল ও দ্বৈত জমা: একটিই রেকর্ড, port একবারই", async () => {
  let calls = 0;
  const s = seeded({ installPort: async () => { calls += 1; return { installed: true }; } });
  const body = await consentFor(s, member, "morning-reminder");
  const first = await s.install(member, "morning-reminder", body);
  const again = await s.install(member, "morning-reminder", body);
  assert.equal(first.installed, true);
  assert.equal(again.duplicate, true);
  assert.equal(again.installRef, first.installRef);
  assert.equal(calls, 1);
  assert.equal(s.myInstalls(member).total, 1);
  // অন্য ভাড়াটের ইনস্টল দেখা যায় না।
  assert.equal(s.myInstalls({ ...member, tenantId: "t8" }).total, 0);
  assert.equal(s.myInstalls({ ...member, actorId: "user2" }).total, 0);
});

test("run: runtime অসংযুক্ত হলে সৎ ৫০৩, ভুয়া চলছে নয়, রেকর্ডও নয়", async () => {
  const s = seeded({ installPort: async () => ({ installed: true }) });
  await assert.rejects(() => s.run(member, "morning-reminder", {}),
    (e) => e.code === "NOT_INSTALLED" && e.status === 409);
  await s.install(member, "morning-reminder",
    await consentFor(s, member, "morning-reminder"));
  const view = await s.getListing(member, "morning-reminder");
  assert.equal(view.runtimeState, "unavailable");
  await assert.rejects(() => s.run(member, "morning-reminder", {}),
    (e) => e.code === "RUNTIME_UNBOUND" && e.status === 503);
  assert.equal(s.myRuns(member).total, 0);
});

test("run: port-নিশ্চিত অবস্থা হুবহু, idempotency-তে দুবার চলে না", async () => {
  let calls = 0;
  const s = seeded({ installPort: async () => ({ installed: true }),
    runtimePort: async () => { calls += 1; return { accepted: true, status: "queued" }; } });
  await s.install(member, "morning-reminder",
    await consentFor(s, member, "morning-reminder"));
  assert.equal((await s.getListing(member, "morning-reminder")).runtimeState, "ready");
  const run = await s.run(member, "morning-reminder", { idempotencyKey: "run-1" });
  assert.equal(run.status, "queued");
  const dup = await s.run(member, "morning-reminder", { idempotencyKey: "run-1" });
  assert.equal(dup.duplicate, true);
  assert.equal(dup.runRef, run.runRef);
  assert.equal(calls, 1);
  assert.equal(s.myRuns(member).total, 1);
  assert.equal(s.myRuns({ ...member, actorId: "user2" }).total, 0);
});

test("run: ব্যর্থ ও অনিশ্চিত উত্তর সৎভাবে", async () => {
  const failed = seeded({ installPort: async () => ({ installed: true }),
    runtimePort: async () => ({ accepted: true, status: "failed" }) });
  await failed.install(member, "morning-reminder",
    await consentFor(failed, member, "morning-reminder"));
  const run = await failed.run(member, "morning-reminder", {});
  assert.equal(run.status, "failed");
  assert.equal(failed.myRuns(member).runs[0].status, "failed");
  const vague = seeded({ installPort: async () => ({ installed: true }),
    runtimePort: async () => ({ ok: true }) });
  await vague.install(member, "morning-reminder",
    await consentFor(vague, member, "morning-reminder"));
  await assert.rejects(() => vague.run(member, "morning-reminder", {}),
    (e) => e.code === "RUNTIME_UNBOUND" && e.status === 503);
  assert.equal(vague.myRuns(member).total, 0);
  const throwing = seeded({ installPort: async () => ({ installed: true }),
    runtimePort: async () => { throw new Error("down"); } });
  await throwing.install(member, "morning-reminder",
    await consentFor(throwing, member, "morning-reminder"));
  await assert.rejects(() => throwing.run(member, "morning-reminder", {}),
    (e) => e.code === "RUNTIME_UNBOUND");
  assert.equal(throwing.myRuns(member).total, 0);
});

test("বিরতি, প্রত্যাহার ও আনইনস্টল run আটকায়", async () => {
  const s = seeded({ installPort: async () => ({ installed: true }),
    runtimePort: async () => ({ accepted: true, status: "completed" }) });
  await s.install(member, "morning-reminder",
    await consentFor(s, member, "morning-reminder"));
  s.setInstallState(member, "morning-reminder", "paused");
  assert.equal((await s.getListing(member, "morning-reminder")).runtimeState, "paused");
  await assert.rejects(() => s.run(member, "morning-reminder", {}),
    (e) => e.code === "INVALID_STATE");
  s.setInstallState(member, "morning-reminder", "active");
  assert.equal((await s.run(member, "morning-reminder", {})).status, "completed");
  s.withdrawListing(manager, "morning-reminder", "ক্ষতিকর পাওয়া গেছে");
  await assert.rejects(() => s.run(member, "morning-reminder", {}),
    (e) => e.code === "NOT_FOUND");
  assert.equal(s.myInstalls(member).installs[0].listingAvailable, false);
  assert.equal(s.uninstall(member, "morning-reminder").installed, false);
  assert.equal(s.uninstall(member, "morning-reminder").duplicate, true);
  assert.equal(s.myInstalls(member).total, 0);
});

test("ছাঁচ বদলালে পুনঃসম্মতি ছাড়া run নয়, upgrade-এ আবার চলে", async () => {
  const s = seeded({ installPort: async () => ({ installed: true }),
    runtimePort: async () => ({ accepted: true, status: "completed" }) });
  await s.install(member, "morning-reminder",
    await consentFor(s, member, "morning-reminder"));
  // নতুন সংস্করণে অনুমতি বাড়ল (adult ছাঁচে বদলে email যোগ)।
  s.syncListing(manager, base({ version: "2.0.0", ageRating: "adult",
    steps: [
      { id: "notify", action: "notification.send", params: { messageKey: "good-morning" } },
      { id: "mail", action: "email.send", params: { templateKey: "digest" } }] }));
  const view = await s.getListing(member, "morning-reminder");
  assert.equal(view.installState, "reconsent_required");
  assert.equal(view.runtimeState, "reconsent_required");
  await assert.rejects(() => s.run(member, "morning-reminder", {}),
    (e) => e.code === "CONSENT_REQUIRED");
  await assert.rejects(() => s.install(member, "morning-reminder",
    { consent: true, acknowledgedPermissions:
      ["automation.schedule", "notifications.send"] }),
    (e) => e.code === "PERMISSION_MISMATCH");
  const upgraded = await s.install(member, "morning-reminder",
    await consentFor(s, member, "morning-reminder"));
  assert.equal(upgraded.upgraded, true);
  assert.equal(s.myInstalls(member).total, 1);
  assert.equal((await s.run(member, "morning-reminder", {})).status, "completed");
});

test("রেটিং: যাচাই port ছাড়া unavailable, শুধু যাচাইকৃত ইনস্টল", async () => {
  const s = seeded();
  const view = await s.getListing(member, "morning-reminder");
  assert.deepEqual(view.rating,
    { state: "unavailable", average: null, count: null, distribution: null });
  assert.deepEqual(s.listReviews(member, "morning-reminder"),
    { slug: "morning-reminder", rating: view.rating, reviews: [], total: null });
  await assert.rejects(() => s.submitReview(member, "morning-reminder", { stars: 5 }),
    (e) => e.code === "INSTALL_UNBOUND" && e.status === 503);
  const unverified = seeded({
    installVerifier: async () => ({ verifiedInstall: false }) });
  await assert.rejects(
    () => unverified.submitReview(member, "morning-reminder", { stars: 5 }),
    (e) => e.code === "REVIEW_NOT_VERIFIED");
  const verified = seeded({
    installVerifier: async () => ({ verifiedInstall: true }) });
  assert.equal((await verified.getListing(member, "morning-reminder")).rating.state,
    "empty");
  await assert.rejects(() => verified.submitReview(dev, "morning-reminder", { stars: 5 }),
    (e) => e.code === "SELF_REVIEW");
  const review = await verified.submitReview(member, "morning-reminder",
    { stars: 4, text: "ভালো কাজ করে" });
  assert.equal(review.rating.average, 4);
  const updated = await verified.submitReview(member, "morning-reminder", { stars: 5 });
  assert.equal(updated.duplicate, true);
  assert.equal(updated.rating.count, 1);
  assert.equal(updated.rating.average, 5);
  verified.hideReview(manager, "morning-reminder", review.reviewRef, true);
  assert.equal(verified.listReviews(member, "morning-reminder").total, 0);
});

test("রিপোর্ট: দ্বৈত একীকরণ, হার-সীমা, পরিচালকের সারি", () => {
  const s = seeded({ maxReportsPerWindow: 2 });
  const first = s.reportListing(member, "morning-reminder", { reason: "broken" });
  const dup = s.reportListing(member, "morning-reminder", { reason: "broken" });
  assert.equal(dup.duplicate, true);
  assert.equal(dup.reportRef, first.reportRef);
  s.reportListing(member, "morning-reminder", { reason: "spam" });
  assert.throws(() => s.reportListing(member, "morning-reminder", { reason: "other" }),
    (e) => e.code === "RATE_LIMITED" && e.status === 429);
  assert.equal(s.myReports(member).total, 2);
  assert.equal(s.listReports(manager).total, 2);
  assert.equal(s.listReports(manager2).total, 0);
  const resolved = s.resolveReport(manager, first.reportRef,
    { status: "actioned", note: "দেখা হয়েছে" });
  assert.equal(resolved.status, "actioned");
  assert.throws(() => s.resolveReport(manager, first.reportRef,
    { status: "dismissed" }), (e) => e.code === "INVALID_STATE");
  assert.throws(() => s.reportListing(member, "morning-reminder", { reason: "nope" }),
    (e) => e.code === "VALIDATION");
});

test("ব্যক্তিগত দৃশ্য ও স্লাগ-দখল: ভাড়াটে বিচ্ছিন্নতা", () => {
  const s = seeded();
  s.syncListing(manager, base({ slug: "secret-one", visibility: "private" }));
  assert.equal(s.getPrivate(dev, "secret-one").slug, "secret-one");
  assert.equal(s.getPrivate(manager, "secret-one").approvalRef, "review-decision-1");
  assert.equal(s.getPrivate(dev, "secret-one").approvalRef, undefined);
  assert.throws(() => s.getPrivate({ ...dev, tenantId: "t2" }, "secret-one"),
    (e) => e.code === "NOT_FOUND");
  assert.throws(() => s.getPrivate(member, "secret-one"),
    (e) => e.code === "NOT_FOUND");
  assert.ok(s.listPrivate(dev).listings.some((l) => l.slug === "secret-one"));
  assert.throws(() => s.syncListing(manager2, base()),
    (e) => e.code === "SLUG_CONFLICT" && e.status === 409);
  assert.throws(() => s.withdrawListing(manager2, "morning-reminder", "কারণ"),
    (e) => e.code === "NOT_FOUND");
});

test("kill-switch: নতুন লেখা বন্ধ, বিরতি/আনইনস্টল/প্রত্যাহার চলে", async () => {
  const s = seeded({ installPort: async () => ({ installed: true }),
    runtimePort: async () => ({ accepted: true, status: "completed" }) });
  await s.install(member, "morning-reminder",
    await consentFor(s, member, "morning-reminder"));
  s.writesEnabled = false;
  assert.throws(() => s.syncListing(manager, base({ slug: "new-one" })),
    (e) => e.code === "MODULE_DISABLED" && e.status === 503);
  await assert.rejects(() => s.run(member, "morning-reminder", {}),
    (e) => e.code === "MODULE_DISABLED");
  assert.equal(s.setInstallState(member, "morning-reminder", "paused").state, "paused");
  assert.equal(s.uninstall(member, "morning-reminder").installed, false);
  assert.equal(s.withdrawListing(manager, "morning-reminder", "কারণ").withdrawn, true);
});

test("পর্দা ও পথ: মোবাইল, এক toggle, বাংলা/ইংরেজি, সৎ অবস্থা", async () => {
  const s = seeded();
  const handle = createAutomationMarketRoutes(s);
  const bn = await handle({ method: "GET",
    path: "/api/developer/automation-market", actor: member, query: {} });
  assert.equal(bn.status, 200);
  assert.equal(bn.body.screen.layout, "mobile-first");
  assert.equal(bn.body.screen.languageToggle.count, 1);
  assert.equal(bn.body.screen.headline, "অটোমেশন বাজার");
  const paid = bn.body.screen.cards.find((c) => c.slug === "payment-alert");
  assert.equal(paid.entitlementLabel, "অধিকার যাচাই অপেক্ষমাণ");
  assert.equal(paid.ratingLabel, "রেটিং এখনো পাওয়া যাচ্ছে না");
  assert.equal(paid.runtimeLabel, "ইনস্টল করা নেই, কিছু চলছে না");
  assert.ok(paid.steps.every((step) => step.labelBn && step.labelEn));
  const en = await handle({ method: "GET",
    path: "/api/developer/automation-market/morning-reminder",
    actor: member, query: { locale: "en" } });
  assert.equal(en.body.screen.headline, "Automation market");
  assert.equal(en.body.screen.languageToggle.selected, "en");
  assert.equal(en.body.screen.card.trigger.label, "Every day at a set time");
  const consent = await handle({ method: "GET",
    path: "/api/developer/automation-market/payment-alert/install",
    actor: member, query: {} });
  assert.equal(consent.body.screen.consentRequired, true);
  assert.equal(consent.body.screen.consentChecked, false);
  assert.ok(consent.body.screen.sensitiveWarning);
  const run = await handle({ method: "POST",
    path: "/api/developer/automation-market/morning-reminder/run",
    actor: member, body: {}, query: {} });
  assert.equal(run.status, 409);
  assert.equal(run.body.error.code, "NOT_INSTALLED");
  assert.ok(run.body.error.messages.bn && run.body.error.messages.en);
  const missing = await handle({ method: "GET",
    path: "/api/developer/automation-market/nope-nope", actor: member, query: {} });
  assert.equal(missing.status, 404);
  assert.equal(missing.body.screen.languageToggle.count, 1);
  const empty = automationMarketScreen({ listings: [] }, "bn");
  assert.equal(empty.emptyLabel, "এখনো কোনো অনুমোদিত অটোমেশন ছাঁচ নেই।");
  assert.ok(AUTOMATION_MARKET_ROUTES.every((r) => !r.includes(":id")));
  const summary = await s.consentSummary(member, "morning-reminder");
  const consentScreen = automationConsentScreen(summary, "en");
  assert.equal(consentScreen.headline,
    "Review steps and permissions before installing");
});

test("সব ত্রুটি দুই ভাষায়; পরিসংখ্যানে ০/০/০ ও port-অবস্থা সৎ", () => {
  for (const [code, text] of Object.entries(ERROR_TEXT)) {
    assert.ok(text.bn && text.en, code);
    assert.deepEqual(errorMessages(code), text);
  }
  const s = seeded();
  const stats = s.stats(admin);
  assert.equal(stats.customers, 0);
  assert.equal(stats.revenue, 0);
  assert.equal(stats.pilot, 0);
  assert.equal(stats.entitlementBound, false);
  assert.equal(stats.installBound, false);
  assert.equal(stats.runtimeBound, false);
  assert.equal(stats.installVerifyBound, false);
  assert.throws(() => s.stats(manager), (e) => e.code === "FORBIDDEN");
  assert.ok(s.auditTrail(manager).total > 0);
  assert.equal(s.auditTrail(manager).auditChain, false);
});

test("মাইগ্রেশন: RLS+FORCE সব টেবিলে, down আছে, ভুয়া সংখ্যার কলাম নেই", () => {
  const up = readFileSync(new URL(
    "../migrations/0001_automation_market.sql", import.meta.url), "utf8");
  const down = readFileSync(new URL(
    "../migrations/0001_automation_market.down.sql", import.meta.url), "utf8");
  const tables = [...up.matchAll(/CREATE TABLE (\w+)/g)].map((m) => m[1]);
  assert.ok(tables.length >= 10);
  for (const t of tables) {
    assert.ok(up.includes(`ALTER TABLE ${t} ENABLE ROW LEVEL SECURITY`), t);
    assert.ok(up.includes(`ALTER TABLE ${t} FORCE ROW LEVEL SECURITY`), t);
    assert.ok(down.includes(`DROP TABLE IF EXISTS ${t}`), t);
  }
  assert.ok(!/download_count|install_count|run_count/.test(up));
  assert.ok(!/\bcode\b|\bscript\b|webhook_url/.test(up.replace(/--.*$/gm, "")));
  assert.ok(up.includes("automation_market_step_guard"));
  assert.ok(up.includes("automation_market_permission_guard"));
});
