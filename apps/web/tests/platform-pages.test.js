/** Wave 17 Dev3: site-builder / developer / search / reputation /
 * support / notifications web pages. Real API shapes only (fake
 * fetch), BN/EN, honest empty/error/not-registered states, the raw
 * API key shown once from memory, tenant context never sent. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { LOCALES, t } from "../src/i18n.js";
import { escapeHtml, parseRoute, renderApp } from "../src/app.js";
import { createApiClient } from "../src/api.js";
import {
  BUILT_MODULE_PAGES, buildNotificationPreferences, isInviteNotification,
  validateApiKeyCreate,
  validateCsat, validateListingCreate, validateSearch, validateSiteCreate,
  validateSupportCreate,
} from "../src/pages.js";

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
const PAGES = ["site-builder", "developer", "search", "reputation", "support", "notifications"];

test("routes: six wave17 pages, one toggle, nav + built-module map", () => {
  for (const name of PAGES) {
    assert.equal(parseRoute(`#/${name}`).name, name);
    assert.equal(BUILT_MODULE_PAGES[name], `#/${name}`);
    for (const locale of LOCALES) {
      const html = renderApp({ hash: `#/${name}`, locale, auth: AUTHED });
      assert.ok(html.includes(t(locale, `${name}.title`)), `${locale} ${name}`);
      assert.equal((html.match(/data-action="lang"/g) ?? []).length, 1, "one toggle");
      assert.ok(html.includes(`href="#/${name}"`), "nav link");
      const mod = renderApp({ hash: `#/modules/${name}`, locale, auth: AUTHED });
      assert.ok(mod.includes(`href="#/${name}"`), `${name} module page links real page`);
      assert.ok(!mod.includes(t(locale, "module.uiNotBuilt")));
    }
  }
});

test("site-builder: templates + my sites, publish only draft, anon gate", () => {
  const state = ready({
    templates: [{ kind: "blog", label: "Blog", description: "Articles <b>x</b>",
      contentTypes: ["post"], taxonomies: ["tag"], pages: ["home"] }],
    mySites: [
      { id: "s1", slug: "my-blog", name: "My <script>Blog", templateKind: "blog",
        status: "draft", myRole: "owner", domain: { hostname: "blog.example.com", status: "pending_dns" } },
      { id: "s2", slug: "live", name: "Live", templateKind: "company",
        status: "published", myRole: "admin", domain: null },
      { id: "s3", slug: "held", name: "Held", templateKind: "wiki",
        status: "suspended", myRole: "viewer", domain: null },
    ],
  });
  for (const locale of LOCALES) {
    const html = renderApp({ hash: "#/site-builder", locale, auth: AUTHED,
      pageState: { "site-builder": state } });
    assert.ok(html.includes("Blog") && html.includes("post"));
    assert.ok(!html.includes("<script>Blog"), "site name escaped");
    assert.ok(html.includes("pending_dns"), "domain state shown as server said");
    assert.ok(html.includes('data-action="publish-site" data-id="s1"'));
    assert.ok(html.includes('data-action="unpublish-site" data-id="s2"'));
    assert.ok(!html.includes('data-id="s3"'), "suspended site gets no publish button");
    assert.ok(html.includes('data-page-form="site-create"'));
    const anon = renderApp({ hash: "#/site-builder", locale, auth: ANON,
      pageState: { "site-builder": ready({ templates: state.data.templates }) } });
    assert.ok(anon.includes(escapeHtml(t(locale, "page.signIn"))));
    assert.ok(!anon.includes('data-page-form="site-create"'));
  }
  const empty = renderApp({ hash: "#/site-builder", locale: "en", auth: AUTHED,
    pageState: { "site-builder": ready({ templates: [], mySites: [] }) } });
  assert.ok(empty.includes(t("en", "site-builder.noTemplates")));
  assert.ok(empty.includes(t("en", "site-builder.noSites")));
});

test("developer: listings, not-registered, review states, key shown once", () => {
  const base = {
    listings: [{ slug: "aurora", kind: "theme", name: "Aurora", description: "Clean",
      currentVersion: "1.2.0", permissions: [], networkHosts: [],
      price: { amountMinor: 500, currency: "USD" }, canInstall: true }],
    me: null,
    myListings: [{ slug: "mine", kind: "plugin", ownerId: "acct-1", currentVersion: null,
      versions: [
        { version: "1.0.0", status: "submitted", manifest: {}, review: null },
        { version: "1.1.0", status: "approved", manifest: {}, review: { decision: "approved" } },
      ] }],
    apiKeys: [
      { id: "k1", prefix: "mk_live_ab", scopes: ["listings.read"],
        createdAt: "2026-12-20", expiresAt: null, revokedAt: null },
      { id: "k2", prefix: "mk_live_cd", scopes: [], createdAt: "2026-12-19",
        expiresAt: null, revokedAt: "2026-12-20" },
    ],
  };
  for (const locale of LOCALES) {
    const html = renderApp({ hash: "#/developer", locale, auth: AUTHED,
      pageState: { developer: ready(base, {}, { freshApiKey: "mk_secret_<once>" }) } });
    assert.ok(html.includes("Aurora") && html.includes("5.00 USD"));
    assert.ok(html.includes(t(locale, "developer.notRegistered")));
    assert.ok(html.includes('data-action="developer-register"'));
    assert.ok(html.includes(t(locale, "developer.nonePublished")),
      "submitted/approved is never claimed published");
    assert.ok(html.includes('data-action="publish-listing-version" data-id="mine" data-version="1.1.0"'),
      "only the approved version can publish");
    assert.ok(!html.includes('data-version="1.0.0"'), "submitted version has no publish button");
    assert.ok(html.includes('data-action="revoke-api-key" data-id="k1"'));
    assert.ok(!html.includes('data-action="revoke-api-key" data-id="k2"'),
      "revoked key cannot be revoked again");
    assert.ok(html.includes("mk_secret_&lt;once&gt;"), "fresh key shown once, escaped");
    assert.ok(html.includes(t(locale, "developer.keyOnce")));
    const anon = renderApp({ hash: "#/developer", locale, auth: ANON,
      pageState: { developer: ready({ listings: base.listings }) } });
    assert.ok(anon.includes("Aurora") && anon.includes(escapeHtml(t(locale, "page.signIn"))));
    assert.ok(!anon.includes("mk_live_ab"), "no keys signed out");
  }
});

test("search: not-searched, real results + suggestions, empty, error", () => {
  for (const locale of LOCALES) {
    const fresh = renderApp({ hash: "#/search", locale, auth: ANON,
      pageState: { search: ready({}) } });
    assert.ok(fresh.includes(t(locale, "search.notSearched")));
    assert.ok(fresh.includes('data-page-form="search-run"'));
    const hit = renderApp({ hash: "#/search", locale, auth: AUTHED,
      pageState: { search: ready({}, {}, {
        query: "algebra", mode: "all", sort: "relevance",
        suggestions: [{ term: "algebra", count: 3 }],
        results: { total: 1, limit: 20, offset: 0, corrections: {}, facets: {},
          results: [{ id: "d1", type: "course", title: "Algebra <i>1</i>", tags: ["math"],
            category: "education", language: "en", level: null, tenantId: null,
            priceMinor: null, publishedAt: "2026-12-01", score: 2.5 }] },
      }) } });
    assert.ok(hit.includes("Algebra &lt;i&gt;1&lt;/i&gt;"));
    assert.ok(hit.includes("2.5") && hit.includes("math"));
    const none = renderApp({ hash: "#/search", locale, auth: ANON,
      pageState: { search: ready({}, {}, {
        results: { total: 0, results: [] }, suggestions: [] }) } });
    assert.ok(none.includes(t(locale, "search.noResults")));
    assert.ok(none.includes(t(locale, "search.noSuggestions")));
    const failed = renderApp({ hash: "#/search", locale, auth: ANON,
      pageState: { search: ready({}, {}, {
        searchError: { message: "search is disabled", code: "SEARCH_DISABLED" } }) } });
    assert.ok(failed.includes("search is disabled") && failed.includes("SEARCH_DISABLED"));
  }
});

test("reputation: score/badges/privacy/disputes/profile, anon gate", () => {
  const state = ready({
    score: { subjectId: "acct-1", score: 640, tier: "trusted", confidence: 0.5,
      events: 12, distinctActors: 7, byContext: {}, counts: {} },
    badges: [{ badgeId: "verified_identity", awardedAt: "2026-12-01", revokedAt: null }],
    privacy: { visibility: "public", showBadges: true, visibleContexts: ["general"],
      sharePortableCredential: false },
    disputes: [{ id: "dp1", eventId: "e1", state: "open", reason: "wrong <event>" }],
  }, {}, { profile: { subjectId: "acct-2", score: 500, tier: "new", confidence: 0,
    events: 0, distinctActors: 0, byContext: {}, badges: [] } });
  for (const locale of LOCALES) {
    const html = renderApp({ hash: "#/reputation", locale, auth: AUTHED,
      pageState: { reputation: state } });
    assert.ok(html.includes("640") && html.includes("trusted"));
    assert.ok(html.includes("verified_identity"));
    assert.ok(html.includes('value="public" selected'), "privacy reflects server value");
    assert.ok(html.includes('name="showBadges" type="checkbox" value="on" checked'));
    assert.ok(!html.includes('name="sharePortableCredential" type="checkbox" value="on" checked'),
      "credential sharing stays off until opted in");
    assert.ok(html.includes("wrong &lt;event&gt;"));
    assert.ok(html.includes('data-page-form="reputation-profile"'));
    const anon = renderApp({ hash: "#/reputation", locale, auth: ANON,
      pageState: { reputation: ready({}) } });
    assert.ok(anon.includes(escapeHtml(t(locale, "page.signIn"))));
    assert.ok(anon.includes('data-page-form="reputation-profile"'),
      "public profile lookup stays available signed out");
    assert.ok(!anon.includes('data-page-form="reputation-privacy"'));
  }
});

test("support: tickets, detail messages, reply/CSAT rules, anon gate", () => {
  const ticket = { id: "tk1", subject: "Cannot <login>", category: "account",
    priority: "high", status: "resolved", createdAt: "2026-12-20", csat: null,
    messages: [{ id: "m1", authorRole: "agent", visibility: "public",
      body: "Fixed now", createdAt: "2026-12-20" }] };
  const state = ready({ tickets: [ticket] }, {}, { ticket });
  for (const locale of LOCALES) {
    const html = renderApp({ hash: "#/support", locale, auth: AUTHED,
      pageState: { support: state } });
    assert.ok(html.includes("Cannot &lt;login&gt;") && html.includes("Fixed now"));
    assert.ok(html.includes('data-action="open-ticket" data-id="tk1"'));
    assert.ok(html.includes('data-page-form="support-create"'));
    assert.ok(html.includes('data-page-form="support-reply"'));
    assert.ok(html.includes('data-page-form="support-csat"'),
      "CSAT offered after resolution");
    const closed = renderApp({ hash: "#/support", locale, auth: AUTHED,
      pageState: { support: ready({ tickets: [] }, {},
        { ticket: { ...ticket, status: "closed", csat: { rating: 5 } } }) } });
    assert.ok(!closed.includes('data-page-form="support-reply"'), "closed: no reply form");
    assert.ok(!closed.includes('data-page-form="support-csat"'), "CSAT is immutable once given");
    const anon = renderApp({ hash: "#/support", locale, auth: ANON,
      pageState: { support: ready({}) } });
    assert.ok(anon.includes(escapeHtml(t(locale, "page.signIn"))));
    assert.ok(!anon.includes('data-page-form="support-create"'));
  }
  const empty = renderApp({ hash: "#/support", locale: "en", auth: AUTHED,
    pageState: { support: ready({ tickets: [] }) } });
  assert.ok(empty.includes(t("en", "support.noTickets")));
  assert.ok(empty.includes(t("en", "support.noDetail")));
});

test("notifications: inbox unread/read, preferences reflect server, anon gate", () => {
  const items = [
    { deliveryId: "d1", notificationId: "n1", templateId: "welcome", category: "social",
      subject: "Hello <you>", body: "Welcome", createdAt: "2026-12-20",
      deliveredAt: "2026-12-20", readAt: null },
    { deliveryId: "d2", notificationId: "n2", templateId: "receipt", category: "transactional",
      subject: "Receipt", body: "Done", createdAt: "2026-12-19",
      deliveredAt: "2026-12-19", readAt: "2026-12-19" },
    // Wave 27: invite notification recognised by server templateId
    // only; the row links to my-invites on #/tenants.
    { deliveryId: "d3", notificationId: "n3", templateId: "tenant_invite",
      category: "transactional", subject: "Invite <b>now</b>",
      body: "You were invited", createdAt: "2026-12-20",
      deliveredAt: "2026-12-20", readAt: null },
  ];
  const state = ready({
    inbox: { items, unreadCount: 2 }, inboxItems: items,
    preferences: { locale: "en",
      channels: { in_app: true, email: false, sms: true, push: true },
      categories: { security: true, transactional: true, learning: true,
        social: false, marketing: false },
      quietHours: { enabled: true, start: "23:00", end: "06:00", utcOffsetMinutes: 360 } },
  });
  for (const locale of LOCALES) {
    const html = renderApp({ hash: "#/notifications", locale, auth: AUTHED,
      pageState: { notifications: state } });
    assert.ok(html.includes("Hello &lt;you&gt;"));
    assert.ok(html.includes('data-action="mark-notification-read" data-id="n1"'));
    assert.ok(!html.includes('data-action="mark-notification-read" data-id="n2"'),
      "already-read gets no button");
    assert.equal((html.match(/<a class="btn btn-primary" href="#\/tenants">/g) ?? []).length, 1,
      "exactly the invite row links to my-invites");
    assert.ok(html.includes(escapeHtml(t(locale, "notifications.viewInvites"))));
    assert.ok(html.includes("Invite &lt;b&gt;now&lt;/b&gt;"), "subject escaped");
    assert.ok(html.includes('name="channels:in_app" type="checkbox" value="on" checked'));
    assert.ok(!html.includes('name="channels:email" type="checkbox" value="on" checked'));
    assert.ok(html.includes('value="23:00"') && html.includes('value="06:00"'));
    assert.ok(html.includes('name="quietEnabled" type="checkbox" value="on" checked'));
    const anon = renderApp({ hash: "#/notifications", locale, auth: ANON,
      pageState: { notifications: ready({}) } });
    assert.ok(anon.includes(escapeHtml(t(locale, "page.signIn"))));
    assert.ok(!anon.includes('data-page-form="notifications-preferences"'));
  }
  // Dashboard panel links to the real inbox instead of an empty state.
  // Template-id recognition: invite token only, never body text.
  assert.equal(isInviteNotification({ templateId: "tenant_invite" }), true);
  assert.equal(isInviteNotification({ templateId: "invite" }), true);
  assert.equal(isInviteNotification({ templateId: "member-invite-v2" }), true);
  assert.equal(isInviteNotification({ templateId: "welcome" }), false);
  assert.equal(isInviteNotification({ templateId: "invited_friends" }), false);
  assert.equal(isInviteNotification({ subject: "invite", body: "invite" }), false);
  assert.equal(isInviteNotification(null), false);
  const dash = renderApp({ hash: "#/dashboard", locale: "en", auth: AUTHED });
  assert.ok(dash.includes('href="#/notifications"'));
  assert.ok(dash.includes(t("en", "dash.openNotifications")));
  assert.ok(!dash.includes(t("en", "empty.notifications")));
});

test("validators: site/listing/key/search/support/csat/preferences", () => {
  assert.deepEqual(validateSiteCreate({ slug: "My-Blog", name: "Blog", templateKind: "blog" }).errors, {});
  assert.ok(validateSiteCreate({ slug: "-bad", name: "", templateKind: "dating" }).errors.templateKind,
    "forbidden template kinds are not offered");
  assert.deepEqual(validateListingCreate({ kind: "theme", slug: "aurora-x", name: "Aurora",
    version: "1.0.0", entry: "index.js" }).errors, {});
  assert.ok(validateListingCreate({ kind: "theme", slug: "admin", name: "Aurora",
    version: "1.0", entry: "../evil.js" }).errors.entry);
  assert.ok(validateListingCreate({ kind: "app", slug: "ok-slug", name: "Ok Name",
    version: "1.0.0", entry: "a.js" }).errors.kind);
  assert.deepEqual(validateApiKeyCreate({ scopes: "listings.read, listings.read" }).values,
    { scopes: ["listings.read"] });
  assert.ok(validateApiKeyCreate({ scopes: "*" }).errors.scopes, "wildcards refused");
  assert.deepEqual(validateSearch({ query: " x ", mode: "any", sort: "newest" }).values,
    { query: "x", mode: "any", sort: "newest" });
  assert.ok(validateSearch({ query: "" }).errors.query);
  assert.equal(validateSearch({ query: "x", mode: "bogus", sort: "bogus" }).values.mode, "all");
  assert.deepEqual(validateSupportCreate({ subject: "S", body: "B",
    category: "general", priority: "normal" }).errors, {});
  assert.ok(validateSupportCreate({ subject: "S", body: "B",
    category: "nope", priority: "whenever" }).errors.category);
  assert.deepEqual(validateCsat({ rating: "5" }).values, { rating: 5 });
  assert.ok(validateCsat({ rating: 6 }).errors.rating);
  const prefs = buildNotificationPreferences(
    [["channels:in_app", "on"], ["categories:security", "on"], ["quietEnabled", "on"]],
    { locale: "en", quietStart: "22:00", quietEnd: "07:00" });
  assert.deepEqual(prefs.errors, {});
  assert.equal(prefs.values.channels.email, false, "unchecked means off");
  assert.equal(prefs.values.quietHours.enabled, true);
  assert.ok(buildNotificationPreferences([], { quietStart: "22:00", quietEnd: "22:00" })
    .errors.quietEnd, "quiet start=end refused");
});

test("api: wave17 endpoints, CSRF, shapes, no tenantId, honest 404", async () => {
  const calls = [];
  const ok = (data, status = 200) =>
    ({ ok: true, status, json: async () => ({ data, requestId: "r" }) });
  const api = createApiClient({
    cookieReader: () => "__Host-csrf=tok123",
    fetchImpl: async (url, opts) => {
      calls.push({ url, opts });
      if (url.endsWith("/site-builder/templates")) return ok({ templates: [] });
      if (url.endsWith("/site-builder/my/sites")) return ok({ sites: [] });
      if (url.endsWith("/developer/listings")) return ok({ listings: [] });
      if (url.endsWith("/developer/me")) {
        return { ok: false, status: 404, json: async () => ({
          error: { code: "NOT_FOUND", message: { en: "no", bn: "না" } }, requestId: "r" }) };
      }
      if (url.endsWith("/developer/my/listings")) return ok({ listings: [] });
      if (url.endsWith("/developer/api-keys") && opts.method === "GET") return ok({ apiKeys: [], scopes: [] });
      if (url.includes("/reputation/me/badges")) return ok({ badges: [] });
      if (url.includes("/reputation/me/disputes")) return ok({ disputes: [] });
      if (url.includes("/support/tickets?")) return ok({ tickets: [], total: 0 });
      if (url.includes("/notifications/inbox?")) return ok({ items: [], unreadCount: 0 });
      if (url.endsWith("/notifications/preferences") && opts.method === "GET") {
        return ok({ preferences: { locale: "bn" } });
      }
      if (url.includes("/search/suggest") || url.includes("/search/me/suggest")) {
        return ok({ suggestions: [] });
      }
      return ok({ id: "x", key: "mk_once" });
    },
  });
  assert.deepEqual(await api.siteTemplates(), []);
  assert.deepEqual(await api.siteMySites(), []);
  assert.deepEqual(await api.developerListings(), []);
  assert.equal(await api.developerMe(), null, "404 = not registered, not an error page");
  assert.deepEqual(await api.developerMyListings(), []);
  assert.deepEqual(await api.developerApiKeys(), []);
  assert.deepEqual(await api.reputationMyBadges(), []);
  assert.deepEqual(await api.supportTickets(), []);
  assert.deepEqual(await api.notificationsInbox(), { items: [], unreadCount: 0 });
  assert.deepEqual(await api.notificationsPreferences(), { locale: "bn" });

  await api.siteCreate({ slug: "a-b", name: "A", templateKind: "blog", locale: "bn" });
  let last = calls.at(-1);
  assert.match(last.url, /\/api\/v1\/site-builder\/sites$/);
  assert.equal(last.opts.headers["x-csrf-token"], "tok123");
  await api.sitePublish("s 1");
  assert.match(calls.at(-1).url, /\/sites\/s%201\/publish$/);
  await api.developerRegister();
  assert.deepEqual(JSON.parse(calls.at(-1).opts.body), {},
    "identity supplies name/email server-side");
  await api.developerPublishVersion("mine", "1.1.0");
  assert.match(calls.at(-1).url, /\/listings\/mine\/versions\/1\.1\.0\/publish$/);
  await api.developerCreateApiKey(["listings.read"]);
  assert.deepEqual(JSON.parse(calls.at(-1).opts.body), { scopes: ["listings.read"] });
  await api.developerRevokeApiKey("k1");
  assert.equal(calls.at(-1).opts.method, "DELETE");
  assert.equal(calls.at(-1).opts.headers["x-csrf-token"], "tok123");

  await api.searchRun({ query: "x", mode: "all", sort: "relevance" }, false);
  assert.match(calls.at(-1).url, /\/api\/v1\/search$/);
  await api.searchRun({ query: "x", mode: "all", sort: "relevance" }, true);
  assert.match(calls.at(-1).url, /\/api\/v1\/search\/me$/);
  await api.reputationProfile("acct-2", false);
  assert.match(calls.at(-1).url, /\/reputation\/profiles\/acct-2$/);
  await api.reputationProfile("acct-2", true);
  assert.match(calls.at(-1).url, /\/reputation\/member-profiles\/acct-2$/);
  await api.reputationSetPrivacy({ visibility: "public", showBadges: true,
    sharePortableCredential: false });
  assert.equal(calls.at(-1).opts.method, "PATCH");

  await api.supportCreateTicket({ subject: "S", body: "B", category: "general",
    priority: "normal", channel: "web" }, "idem-9");
  assert.equal(JSON.parse(calls.at(-1).opts.body).idempotencyKey, "idem-9");
  await api.supportReply("tk1", "hello");
  assert.match(calls.at(-1).url, /\/support\/tickets\/tk1\/replies$/);
  await api.notificationsMarkRead("n1");
  assert.match(calls.at(-1).url, /\/notifications\/inbox\/n1\/read$/);
  for (const c of calls.filter((x) => /support|notifications/.test(x.url))) {
    assert.doesNotMatch(c.opts.body ?? "", /tenantId/, "tenant comes from session only");
  }
  const bad = createApiClient({ fetchImpl: async () => ok({ nope: true }) });
  await assert.rejects(() => bad.siteTemplates(), (e) => e.kind === "bad_response");
  await assert.rejects(() => bad.notificationsInbox(), (e) => e.kind === "bad_response");
});

test("browser wiring: loads/actions/forms wired, key never stored", () => {
  const main = readFileSync(new URL("../src/main.js", import.meta.url), "utf8");
  for (const needle of ["api.siteTemplates()", "api.siteMySites()",
    "api.developerListings()", "api.developerMe()", "api.reputationMyScore()",
    "api.supportTickets()", "api.notificationsInbox()",
    "publish-site", "developer-register", "publish-listing-version",
    "revoke-api-key", "open-ticket", "mark-notification-read",
    "site-create", "developer-listing", "developer-api-key", "search-run",
    "reputation-profile", "reputation-privacy", "support-create",
    "support-reply", "support-csat", "notifications-preferences",
    "freshApiKey: null"])
    assert.ok(main.includes(needle), needle);
  assert.doesNotMatch(main, /store\.set\([^)]*freshApiKey/);
  assert.doesNotMatch(main, /localStorage\.setItem\([^)]*(freshApiKey|apiKey|token)/i);
});
