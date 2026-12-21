// Step 365: security -- no existence leak through empty states,
// tenant isolation of overrides, no client-side fact forgery.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createEmptyStateService, createEmptyStateRoutes,
} from "../index.js";

const memberA = { accountId: "u1", role: "member", tenantId: "tenant-a" };
const memberB = { accountId: "u2", role: "member", tenantId: "tenant-b" };
const admin = { accountId: "a1", role: "platform_admin" };

const override = {
  context: "course_list", state: "empty", tenantId: "tenant-a",
  nextAction: { type: "navigate", href: "/courses" },
  messages: {
    bn: { title: "এই প্রতিষ্ঠানে এখনো কোর্স নেই",
      message: "প্রশাসক কোর্স যোগ করলে এখানে দেখা যাবে।",
      actionLabel: "কোর্স দেখুন" },
    en: { title: "No courses in this institution yet",
      message: "Courses will appear here when an administrator adds them.",
      actionLabel: "Browse courses" },
  },
};

test("no-permission answer identical whether data exists or not", () => {
  const svc = createEmptyStateService();
  const none = svc.resolve({ actor: memberA, context: "results",
    permission: "denied", itemCount: 0 });
  const many = svc.resolve({ actor: memberA, context: "results",
    permission: "denied", itemCount: 999 });
  const unknownCtx = svc.resolve({ actor: memberA, context: "payroll_secret",
    permission: "denied", itemCount: 999 });
  assert.deepEqual(many, none);
  assert.deepEqual(unknownCtx, none);
  assert.equal(none.isEmpty, false);
  assert.doesNotMatch(JSON.stringify(none), /999|results|payroll/);
});

test("error/blocked answers reveal no context, count or internals", () => {
  const svc = createEmptyStateService();
  for (const loadStatus of ["error", "blocked"]) {
    const a = svc.resolve({ actor: memberA, context: "results",
      loadStatus, itemCount: 0 });
    const b = svc.resolve({ actor: memberA, context: "shop_list",
      loadStatus, itemCount: 500 });
    assert.deepEqual(a, b, loadStatus);
    assert.equal(a.context, null);
  }
});

test("tenant override visible only to its own tenant", () => {
  const svc = createEmptyStateService({ extraTemplates: [structuredClone(override)] });
  const own = svc.resolve({ actor: memberA, context: "course_list" });
  assert.match(own.title.en, /institution/);
  const other = svc.resolve({ actor: memberB, context: "course_list" });
  const plain = createEmptyStateService()
    .resolve({ actor: memberB, context: "course_list" });
  assert.deepEqual(other, plain); // override existence not revealed
  assert.doesNotMatch(JSON.stringify(other), /tenant-a|institution/);
});

test("admin catalog carries no raw tenant ids; non-admin blocked", () => {
  const svc = createEmptyStateService({ extraTemplates: [structuredClone(override)] });
  const catalog = svc.catalogForAdmin(admin);
  assert.equal(catalog.count, 17);
  assert.doesNotMatch(JSON.stringify(catalog), /tenant-a/);
  assert.ok(catalog.templates.some((r) => r.tenantScoped === true));
  assert.throws(() => svc.catalogForAdmin(memberA), (e) => e.code === "FORBIDDEN");
  assert.throws(() => svc.catalogForAdmin(null), (e) => e.code === "UNAUTHENTICATED");
});

test("client cannot forge facts via query: role/tenant/count ignored", async () => {
  const handle = createEmptyStateRoutes(createEmptyStateService());
  // Query claims admin + items exist; server facts say denied.
  const r = await handle({ method: "GET",
    path: "/api/ui/empty-states/results",
    actor: memberA,
    query: { role: "platform_admin", tenantId: "tenant-b", itemCount: "999" },
    facts: { permission: "denied", itemCount: 0 } });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.state, "no_permission");
  assert.doesNotMatch(JSON.stringify(r.body), /999|tenant-b/);
  // Query claims empty; server facts say real items exist.
  const ready = await handle({ method: "GET",
    path: "/api/ui/empty-states/results", actor: memberA,
    query: { itemCount: "0" }, facts: { itemCount: 4 } });
  assert.equal(ready.body.data.state, "ready");
});

test("no write route: template cannot be planted through the API", async () => {
  const handle = createEmptyStateRoutes(createEmptyStateService());
  for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
    const r = await handle({ method, path: "/api/ui/empty-states/results",
      actor: admin, facts: {} });
    assert.equal(r.status, 405, method);
  }
});

test("payloads carry no demo data, counts or secret-shaped fields", () => {
  const svc = createEmptyStateService();
  for (const facts of [{ itemCount: 0 }, { loadStatus: "error" },
    { permission: "denied" }, { loadStatus: "blocked" }]) {
    const r = svc.resolve({ actor: memberA, context: "dashboard_card", ...facts });
    assert.deepEqual(r.items, []);
    assert.equal(r.demoData, false);
    assert.doesNotMatch(JSON.stringify(r),
      /password|secret|token|tenant-a|demo (student|score|product)/i);
  }
});
