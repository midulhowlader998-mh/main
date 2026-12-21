import { test } from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { MODULES, MODULE_SLUGS, MODULE_STATE_UNKNOWN } from "../src/modules.js";
import {
  homeScreen, loginScreen, moduleScreen, notificationsScreen,
  profileScreen, registerScreen, screenForRoute, settingsScreen, systemsScreen,
} from "../src/screens.js";
import { ApiError } from "../src/api-client.js";

const here = fileURLToPath(new URL(".", import.meta.url));
const mobileRoot = join(here, "..");
const signedOut = { status: "signedOut", accountId: null, emailVerified: null, error: null };
const signedIn = { status: "signedIn", accountId: "a1", emailVerified: false, error: null };

test("module catalog matches the API module directories and the web catalog (no drift)", async () => {
  const apiModules = (await readdir(join(mobileRoot, "..", "api", "src", "modules"),
    { withFileTypes: true }))
    .filter((e) => e.isDirectory()).map((e) => e.name).sort();
  assert.deepEqual([...MODULE_SLUGS].sort(), apiModules);
  assert.equal(MODULES.length, 49); // +academic (211-215)

  const web = await import("../../web/src/modules.js");
  assert.deepEqual(
    MODULES.map((m) => [m.slug, m.group, m.title.bn, m.title.en, m.body.bn, m.body.en]),
    web.MODULES.map((m) => [m.slug, m.group, m.title.bn, m.title.en, m.body.bn, m.body.en]));
});

test("systems screen: unknown state is honest, wired only on literal server true", () => {
  const unknown = systemsScreen({ locale: "bn", session: signedOut, modulesState: MODULE_STATE_UNKNOWN });
  assert.equal(unknown.cards.length, 49);
  assert.ok(unknown.cards.every((c) => c.stateKind === "unknown"));
  assert.match(unknown.cards[0].stateLabel, /জানা যায়নি/);

  const records = new Map([
    ["learning", { name: "learning", wired: true, routes: 12 }],
    ["wallet", { name: "wallet", wired: false, status: "loaded" }],
    ["books", { name: "books", wired: false, status: "load-failed", loadError: { code: "X" } }],
  ]);
  const ready = systemsScreen({ locale: "en", session: signedOut,
    modulesState: { status: "ready", records, error: null } });
  const bySlug = Object.fromEntries(ready.cards.map((c) => [c.slug, c]));
  assert.equal(bySlug.learning.stateKind, "wired");
  assert.equal(bySlug.wallet.stateKind, "not-wired");
  assert.equal(bySlug.books.stateKind, "load-failed");
  assert.equal(bySlug.chat.stateKind, "not-reported");

  const errored = systemsScreen({ locale: "en", session: signedOut,
    modulesState: { status: "error", records: null, error: new ApiError({ kind: "network" }) } });
  assert.match(errored.modulesError, /Cannot reach/);
  assert.ok(errored.cards.every((c) => c.stateKind === "unknown"));
});

test("every screen: exactly one language toggle, 5 tabs, no fake counts", () => {
  const screens = [
    homeScreen({ locale: "bn", session: signedOut, modulesState: MODULE_STATE_UNKNOWN }),
    systemsScreen({ locale: "en", session: signedIn, modulesState: MODULE_STATE_UNKNOWN }),
    loginScreen({ locale: "bn", session: signedOut }),
    registerScreen({ locale: "en", session: signedOut }),
    moduleScreen({ locale: "bn", session: signedOut, modulesState: MODULE_STATE_UNKNOWN, slug: "learning" }),
    notificationsScreen({ locale: "bn", session: signedIn, result: { status: "loading" } }),
    profileScreen({ locale: "en", session: signedIn }),
    settingsScreen({ locale: "bn", session: signedOut, theme: "dark" }),
  ];
  for (const screen of screens) {
    assert.equal(screen.header.toggle.id, "language-toggle", screen.name);
    assert.equal(screen.tabs.length, 5, screen.name);
    const json = JSON.stringify(screen);
    // No invented user/revenue/balance numbers in any model.
    assert.doesNotMatch(json, /"(users|revenue|balance|earnings)":\s*\d/, screen.name);
  }
  // Locked tabs visible but locked when signed out.
  const home = screens[0];
  assert.equal(home.tabs.find((t) => t.id === "notifications").locked, true);
  assert.equal(home.tabs.find((t) => t.id === "home").locked, false);
});

test("auth screens: secure password fields, never prefilled, bn/en labels, honest errors", () => {
  const bn = loginScreen({ locale: "bn", session: signedOut,
    fieldErrors: { email: "err.email" },
    error: new ApiError({ kind: "http", status: 501, code: "AUTH_NOT_CONFIGURED",
      messageBn: "চালু হয়নি", messageEn: "not configured" }) });
  const password = bn.fields.find((f) => f.name === "password");
  assert.equal(password.secure, true);
  assert.equal(password.value, "");
  assert.match(bn.fields.find((f) => f.name === "email").error, /ইমেইল/);
  assert.equal(bn.error, "চালু হয়নি"); // server message verbatim
  assert.equal(bn.submit.busy, false);

  const en = registerScreen({ locale: "en", session: signedOut, submitting: true });
  assert.equal(en.submit.label, "Creating account…");
  assert.equal(en.submit.busy, true);
  assert.ok(en.fields.every((f) => f.value === ""));
  assert.equal(en.fields.find((f) => f.name === "termsAccepted").kind, "checkbox");
});

test("home/profile: unverified notice, session error surfaced, no invented profile", () => {
  const home = homeScreen({ locale: "en", session: signedIn, modulesState: MODULE_STATE_UNKNOWN });
  assert.match(home.emailUnverifiedNotice, /not verified/);
  assert.deepEqual(home.actions.map((a) => a.id), ["tenants", "systems"]);

  const errored = homeScreen({ locale: "en",
    session: { status: "error", accountId: null, emailVerified: null, error: new ApiError({ kind: "network" }) },
    modulesState: MODULE_STATE_UNKNOWN });
  assert.match(errored.sessionError, /Cannot reach/);

  const profile = profileScreen({ locale: "bn", session: signedIn, profile: null });
  assert.equal(profile.displayName, null); // nothing invented
  assert.equal(profile.avatarUrl, null); // shell shows initial, not a fake photo
  assert.ok(profile.logout);
  const real = profileScreen({ locale: "bn", session: signedIn,
    profile: { displayName: "Midul", handle: "midul_1", avatarUrl: "" } });
  assert.equal(real.displayName, "Midul");
  assert.equal(real.avatarUrl, null);
});

test("notifications: loading/error/empty/ready from real result only", () => {
  const loading = notificationsScreen({ locale: "en", session: signedIn, result: { status: "loading" } });
  assert.equal(loading.state, "loading"); assert.deepEqual(loading.items, []);
  const empty = notificationsScreen({ locale: "en", session: signedIn, result: { status: "ready", items: [] } });
  assert.equal(empty.state, "empty"); assert.match(empty.emptyLabel, /No notifications/);
  const ready = notificationsScreen({ locale: "en", session: signedIn,
    result: { status: "ready", items: [{ id: "n1" }] } });
  assert.equal(ready.state, "ready"); assert.equal(ready.items.length, 1);
  const errored = notificationsScreen({ locale: "bn", session: signedIn,
    result: { status: "error", error: new ApiError({ kind: "timeout" }) } });
  assert.equal(errored.state, "error"); assert.deepEqual(errored.items, []);
});

test("screenForRoute applies the guard and builds the right screen", () => {
  const ctx = { locale: "bn", session: signedOut, modulesState: MODULE_STATE_UNKNOWN,
    result: { status: "loading" }, theme: "light" };
  const guarded = screenForRoute({ name: "notifications" }, ctx);
  assert.equal(guarded.screen.name, "login");
  assert.equal(guarded.redirectedFrom.name, "notifications");
  const open = screenForRoute({ name: "module", params: { slug: "books" } }, ctx);
  assert.equal(open.screen.name, "module");
  assert.equal(open.screen.slug, "books");
  assert.equal(screenForRoute({ name: "bogus" }, ctx).screen.name, "not-found");
});

test("structure: code only — no APK/AAB/IPA, no native dirs, no secrets, no storage of tokens", async () => {
  const files = [];
  async function walk(dir) {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) await walk(path);
      else files.push(path);
    }
  }
  await walk(mobileRoot);
  const rel = files.map((f) => f.slice(mobileRoot.length + 1)).sort();
  assert.ok(rel.length >= 10, rel.join(","));
  for (const f of rel) {
    assert.doesNotMatch(f, /\.(apk|aab|ipa|keystore|jks|p12)$/i, f);
    assert.doesNotMatch(f, /(^|\/)(android|ios|node_modules)\//, f);
  }
  const sources = await Promise.all(
    rel.filter((f) => f.endsWith(".js")).map(async (f) => [f, await readFile(join(mobileRoot, f), "utf8")]));
  for (const [f, src] of sources) {
    if (f.startsWith("tests/")) continue;
    // No credential storage, no Authorization construction, no hardcoded secrets.
    assert.doesNotMatch(src, /AsyncStorage|SecureStore|localStorage|sessionStorage/, f);
    assert.doesNotMatch(src, /["']authorization["']\s*:/i, f);
    assert.doesNotMatch(src, /Bearer\s/, f);
    // Hardcoded credential literal (error keys like "err.password" and the
    // weak-password denylist are not credentials and must not match).
    assert.doesNotMatch(src,
      /(api[_-]?key|client[_-]?secret|access[_-]?token)\s*[:=]\s*["'][^"']{8,}["']/i, f);
  }
  const pkg = JSON.parse(await readFile(join(mobileRoot, "package.json"), "utf8"));
  assert.deepEqual(pkg.dependencies ?? {}, {}); // zero-dependency core
  assert.match(pkg.description, /no APK/);
});
