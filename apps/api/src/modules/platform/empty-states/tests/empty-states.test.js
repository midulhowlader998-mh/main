// Steps 361-364: registry, core flow, screen/API, edges.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CORE_TEMPLATES, CONTEXTS, validateRegistry, validateTemplate,
  createEmptyStateService, createEmptyStateRoutes, screenForEmptyState,
} from "../index.js";

const member = { accountId: "u1", role: "member", tenantId: "t1" };
const admin = { accountId: "a1", role: "platform_admin" };

// --- 361: registry ---
test("registry: all contexts x empty variants + 4 state templates, bn+en", () => {
  const v = validateRegistry();
  assert.equal(v.ok, true, v.problems.join(","));
  assert.equal(v.count, 16);
  for (const e of CORE_TEMPLATES) {
    assert.match(e.messages.bn.title, /[\u0980-\u09FF]/);
    assert.doesNotMatch(e.messages.en.title, /[\u0980-\u09FF]/);
    assert.ok(e.messages.bn.message.length > 0);
    assert.ok(e.messages.en.message.length > 0);
  }
});

test("registry validation rejects missing locale, external href, digits, demo copy", () => {
  const base = structuredClone(CORE_TEMPLATES[0]);
  const noEn = structuredClone(base); delete noEn.messages.en;
  assert.ok(validateTemplate(noEn).includes("missing_en"));
  const ext = structuredClone(base);
  ext.nextAction = { type: "navigate", href: "https://evil.example/x" };
  assert.ok(validateTemplate(ext).includes("bad_href"));
  const protoRel = structuredClone(base);
  protoRel.nextAction = { type: "navigate", href: "//evil.example" };
  assert.ok(validateTemplate(protoRel).includes("bad_href"));
  const digits = structuredClone(base);
  digits.messages.en.message = "You have 5 courses waiting";
  assert.ok(validateTemplate(digits).includes("digit_en_message"));
  const demo = structuredClone(base);
  demo.messages.en.title = "Demo courses";
  assert.ok(validateTemplate(demo).includes("fake_word_en_title"));
});

// --- 362: core flow ---
test("core: every list context resolves honest empty with next action, no items", () => {
  const svc = createEmptyStateService();
  for (const context of CONTEXTS) {
    const r = svc.resolve({ actor: member, context, itemCount: 0 });
    assert.equal(r.state, "empty", context);
    assert.equal(r.isEmpty, true);
    assert.deepEqual(r.items, []);
    assert.equal(r.demoData, false);
    assert.match(r.title.bn, /[\u0980-\u09FF]/);
    assert.ok(r.title.en.length > 0);
    assert.ok(r.nextAction.href.startsWith("/"));
    assert.ok(r.nextAction.label.bn.length > 0);
    assert.ok(r.nextAction.label.en.length > 0);
  }
});

test("core: filtered-empty differs from empty, next step is clear filter", () => {
  const svc = createEmptyStateService();
  const plain = svc.resolve({ actor: member, context: "course_list" });
  const filtered = svc.resolve({ actor: member, context: "course_list", filterActive: true });
  assert.equal(filtered.state, "filtered_empty");
  assert.notEqual(filtered.title.bn, plain.title.bn);
  assert.equal(filtered.nextAction.type, "clear_filter");
});

test("core: real items classify ready, never an empty state", () => {
  const svc = createEmptyStateService();
  const r = svc.resolve({ actor: member, context: "results", itemCount: 3 });
  assert.equal(r.state, "ready");
  assert.equal(r.isEmpty, false);
  assert.equal(r.itemCount, 3);
});

test("honest placeholder: unconnected card says so, no demo figures", () => {
  const svc = createEmptyStateService();
  const r = svc.honestPlaceholder({ actor: member });
  assert.equal(r.state, "empty");
  assert.deepEqual(r.items, []);
  assert.doesNotMatch(r.message.bn + r.message.en, /[0-9০-৯]/);
});

// --- 363: screen/API ---
test("routes: GET context returns data + bn screen; en locale switches", async () => {
  const handle = createEmptyStateRoutes(createEmptyStateService());
  const bn = await handle({ method: "GET", path: "/api/ui/empty-states/mistake_notebook",
    actor: member, facts: { itemCount: 0 } });
  assert.equal(bn.status, 200);
  assert.equal(bn.body.data.state, "empty");
  assert.match(bn.body.screen.heading, /[\u0980-\u09FF]/);
  assert.equal(bn.body.screen.role, "status");
  assert.equal(bn.body.screen.nextAction.minTouchTargetPx, 44);
  const en = await handle({ method: "GET", path: "/api/ui/empty-states/mistake_notebook",
    actor: member, query: { locale: "en" }, facts: { itemCount: 0 } });
  assert.doesNotMatch(en.body.screen.heading, /[\u0980-\u09FF]/);
  assert.equal(en.body.screen.headings.bn, bn.body.screen.headings.bn);
});

test("screen: each state has text label, a11y role/live, no colour-only", () => {
  const svc = createEmptyStateService();
  const cases = [
    [{ itemCount: 0 }, "empty", "status", "polite"],
    [{ itemCount: 0, filterActive: true }, "filtered_empty", "status", "polite"],
    [{ loadStatus: "blocked" }, "blocked", "status", "polite"],
    [{ loadStatus: "error" }, "error", "alert", "assertive"],
    [{ permission: "denied" }, "no_permission", "status", "polite"],
    [{ loadStatus: "loading" }, "loading", "status", "polite"],
  ];
  for (const [facts, state, role, live] of cases) {
    const s = screenForEmptyState(
      svc.resolve({ actor: member, context: "shop_list", ...facts }), "bn");
    assert.equal(s.state, state);
    assert.equal(s.role, role, state);
    assert.equal(s.ariaLive, live, state);
    assert.ok(s.stateLabel.length > 0, state);
    assert.equal(s.colourOnly, false);
    assert.equal(s.iconDecorative, true);
    assert.deepEqual(s.items, []);
    assert.equal(s.ariaBusy, state === "loading");
  }
});

test("screen: ready renders no empty state; loading has no action button", () => {
  const svc = createEmptyStateService();
  const ready = screenForEmptyState(
    svc.resolve({ actor: member, context: "results", itemCount: 2 }), "en");
  assert.equal(ready.renderEmptyState, false);
  const loading = screenForEmptyState(
    svc.resolve({ actor: member, context: "results", loadStatus: "loading" }), "en");
  assert.equal(loading.nextAction, null);
  assert.equal(loading.isEmpty, false);
});

test("routes: admin catalog admin-only; unknown path 404; write method 405", async () => {
  const handle = createEmptyStateRoutes(createEmptyStateService());
  const ok = await handle({ method: "GET", path: "/api/admin/empty-states/templates", actor: admin });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.data.count, 16);
  const denied = await handle({ method: "GET", path: "/api/admin/empty-states/templates", actor: member });
  assert.equal(denied.status, 403);
  const anon = await handle({ method: "GET", path: "/api/ui/empty-states/results" });
  assert.equal(anon.status, 401);
  const nf = await handle({ method: "GET", path: "/api/ui/nope", actor: member });
  assert.equal(nf.status, 404);
  const post = await handle({ method: "POST", path: "/api/ui/empty-states/results", actor: member });
  assert.equal(post.status, 405);
});

// --- 364: edges ---
test("edge: error and blocked are never empty, even with zero items/filter", () => {
  const svc = createEmptyStateService();
  for (const loadStatus of ["error", "blocked"]) {
    const r = svc.resolve({ actor: member, context: "course_list",
      itemCount: 0, filterActive: true, loadStatus });
    assert.equal(r.state, loadStatus);
    assert.equal(r.isEmpty, false);
  }
  const err = svc.resolve({ actor: member, context: "course_list",
    loadStatus: "error", requestId: "req-12345678" });
  assert.equal(err.nextAction.type, "retry");
  assert.equal(err.nextAction.href, null);
  assert.equal(err.requestId, "req-12345678");
  const badId = svc.resolve({ actor: member, context: "course_list",
    loadStatus: "error", requestId: "<script>" });
  assert.equal("requestId" in badId, false);
});

test("edge: unknown context falls back generic, input never echoed", () => {
  const svc = createEmptyStateService();
  const r = svc.resolve({ actor: member, context: "secret_admin_panel", itemCount: 0 });
  assert.equal(r.state, "empty");
  assert.equal(r.knownContext, false);
  assert.equal(r.context, null);
  assert.doesNotMatch(JSON.stringify(r), /secret_admin_panel/);
});

test("edge: legacy template missing one locale served with fallback flag", () => {
  const svc = createEmptyStateService({ legacyTemplates: [{
    context: "course_list", state: "empty", tenantId: "t1",
    nextAction: { type: "navigate", href: "/courses" },
    messages: { bn: { title: "কোর্স নেই", message: "এখনো কোর্স যোগ হয়নি।",
      actionLabel: "কোর্স দেখুন" } },
  }] });
  const r = svc.resolve({ actor: member, context: "course_list" });
  assert.equal(r.localeFallback, true);
  assert.ok(r.title.bn.length > 0 && r.title.en.length > 0);
});

test("edge: invalid facts rejected, unauthenticated rejected", () => {
  const svc = createEmptyStateService();
  assert.throws(() => svc.resolve({ context: "results" }),
    (e) => e.code === "UNAUTHENTICATED");
  assert.throws(() => svc.resolve({ actor: member, context: "results", itemCount: -1 }),
    (e) => e.code === "VALIDATION_FAILED");
  assert.throws(() => svc.resolve({ actor: member, context: "results", permission: "maybe" }),
    (e) => e.code === "VALIDATION_FAILED");
  assert.throws(() => svc.resolve({ actor: member, context: "results", loadStatus: "weird" }),
    (e) => e.code === "VALIDATION_FAILED");
});

test("edge: duplicate/invalid registration rejected host-side", () => {
  const svc = createEmptyStateService();
  assert.throws(() => svc.register(structuredClone(CORE_TEMPLATES[0])),
    (e) => e.code === "DUPLICATE");
  const bad = structuredClone(CORE_TEMPLATES[0]);
  bad.context = "new_context"; delete bad.messages.bn;
  assert.throws(() => svc.register(bad), (e) => e.code === "VALIDATION_FAILED");
});
