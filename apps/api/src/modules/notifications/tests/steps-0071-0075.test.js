import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  NotificationService, createNotificationRoutes,
  presentInbox, badgeText, deliveryStatusLabel, labelsFor,
} from "../index.js";

const welcome = (over = {}) => ({
  tenantId: "t1", userId: "u1", templateId: "welcome",
  vars: { name: "Midul" }, ...over,
});
async function delivered(svc, over = {}) {
  const out = svc.enqueue(welcome(over));
  await svc.processQueue();
  return out;
}

// ---- step 72: main flow, count == list, preferences honoured ----
test("unread count and list agree through read and mark-all (double tap)", async () => {
  const svc = new NotificationService();
  for (let i = 0; i < 3; i++) await delivered(svc, { idempotencyKey: `k${i}` });
  assert.equal(svc.unreadCount("t1", "u1"), 3);
  assert.equal(svc.listInbox("t1", "u1", { unreadOnly: true }).length, 3);
  const first = svc.listInbox("t1", "u1")[0];
  svc.markRead("t1", "u1", first.notificationId);
  svc.markRead("t1", "u1", first.notificationId); // idempotent
  assert.equal(svc.unreadCount("t1", "u1"), 2);
  assert.deepEqual(svc.markAllRead("t1", "u1"), { marked: 2, unreadCount: 0 });
  assert.deepEqual(svc.markAllRead("t1", "u1"), { marked: 0, unreadCount: 0 });
  assert.equal(svc.listInbox("t1", "u1").length, 3);
});

test("empty inbox is honest in BN and EN, badge hidden at zero", () => {
  const svc = new NotificationService();
  const page = svc.listOwnInboxPage("u1", { tenantId: "t1" });
  assert.deepEqual(page.items, []);
  assert.equal(page.unreadCount, 0);
  assert.equal(page.nextCursor, null);
  assert.equal(presentInbox(page, "bn").emptyMessage, "কোনো বিজ্ঞপ্তি নেই।");
  assert.equal(presentInbox(page, "en").emptyMessage, "No notifications.");
  assert.equal(badgeText(0), null);
  assert.equal(badgeText(7), "7");
  assert.equal(badgeText(150), "99+");
});

test("category is fixed by template: relabelling cannot bypass opt-out", () => {
  const svc = new NotificationService();
  svc.setPreferences("t1", "u1", { categories: { learning: false } });
  assert.throws(() => svc.enqueue({
    tenantId: "t1", userId: "u1", templateId: "learning_reminder",
    vars: { name: "A", lesson: "L", minutes: 5 }, category: "security",
  }), (e) => e.code === "INVALID_REQUEST");
  const out = svc.enqueue({
    tenantId: "t1", userId: "u1", templateId: "learning_reminder",
    vars: { name: "A", lesson: "L", minutes: 5 },
  });
  assert.equal(out.deliveries[0].status, "suppressed");
});

test("opting out after enqueue stops dispatch; security still goes", async () => {
  const svc = new NotificationService();
  svc.enqueue(welcome());
  svc.setPreferences("t1", "u1", { channels: { in_app: false } });
  await svc.processQueue();
  assert.equal(svc.listInbox("t1", "u1").length, 0);
  assert.equal(svc.stats().byStatus.suppressed, 1);
  const sec = new NotificationService();
  sec.enqueue({ tenantId: "t1", userId: "u1", templateId: "otp_code",
    vars: { name: "A", code: "123456", minutes: 5 } });
  sec.setPreferences("t1", "u1", { channels: { in_app: false } });
  await sec.processQueue();
  assert.equal(sec.listInbox("t1", "u1").length, 1);
});

// ---- step 74: edges ----
test("huge inbox pages by cursor with no dupes or gaps", async () => {
  const svc = new NotificationService();
  for (let i = 0; i < 25; i++)
    await delivered(svc, { idempotencyKey: `p${i}`, vars: { name: `N${i}` } });
  const seen = [];
  let cursor = null;
  for (let pageNo = 0; pageNo < 5; pageNo++) {
    const page = svc.listInboxPage("t1", "u1", { limit: 10, cursor });
    assert.equal(page.unreadCount, 25);
    seen.push(...page.items.map((i) => i.notificationId));
    cursor = page.nextCursor;
    if (!cursor) break;
  }
  assert.equal(seen.length, 25);
  assert.equal(new Set(seen).size, 25);
});

test("limit and cursor are validated, never silently clamped", async () => {
  const svc = new NotificationService();
  await delivered(svc);
  for (const limit of [-1, 0, 101, 1.5, "10", Infinity])
    assert.throws(() => svc.listInbox("t1", "u1", { limit }),
      (e) => e.code === "INVALID_REQUEST", `limit ${limit}`);
  assert.throws(() => svc.listInboxPage("t1", "u1", { cursor: "junk!!" }),
    (e) => e.code === "INVALID_CURSOR");
  const other = new NotificationService();
  await delivered(other, { tenantId: "t2", userId: "u2" });
  const foreign = other.listInboxPage("t2", "u2", { limit: 1 });
  assert.equal(foreign.nextCursor, null);
});

test("same event twice: idempotency + dedupe keep one inbox item", async () => {
  const svc = new NotificationService();
  const a = await delivered(svc, { idempotencyKey: "same", dedupeKey: "d1" });
  const b = svc.enqueue(welcome({ idempotencyKey: "same" }));
  const c = svc.enqueue(welcome({ dedupeKey: "d1" }));
  assert.equal(b.duplicate, true);
  assert.equal(c.deduped, true);
  assert.equal(b.notification.id, a.notification.id);
  await svc.processQueue();
  assert.equal(svc.unreadCount("t1", "u1"), 1);
});

test("input bounds: vars, ids, keys, priority, schedule, destinations", () => {
  const svc = new NotificationService();
  const badInputs = [
    welcome({ vars: "x" }),
    welcome({ vars: { name: { nested: 1 } } }),
    welcome({ vars: { name: "x".repeat(2001) } }),
    welcome({ tenantId: { x: 1 } }),
    welcome({ userId: "" }),
    welcome({ idempotencyKey: { a: 1 } }),
    welcome({ idempotencyKey: "k".repeat(201) }),
    welcome({ priority: 100000 }),
    welcome({ priority: 1.5 }),
    welcome({ scheduledFor: new Date(Date.now() + 400 * 86400000).toISOString() }),
    welcome({ channels: ["email"], destinations: { email: 42 } }),
    welcome({ channels: ["email"], destinations: { fax: "123" } }),
  ];
  for (const input of badInputs)
    assert.throws(() => svc.enqueue(input),
      (e) => e.code === "INVALID_REQUEST", JSON.stringify(input).slice(0, 60));
  assert.equal(svc.stats().notifications, 0);
});

test("action target: internal path only, deleted subject is honest", async () => {
  const svc = new NotificationService();
  for (const path of ["javascript:alert(1)", "//evil.example/x",
      "https://evil.example", "/\\evil", "relative/path", "/a b"])
    assert.throws(() => svc.enqueue(welcome({
      action: { type: "lesson", id: "l1", path } })),
      (e) => e.code === "INVALID_REQUEST", path);
  const out = await delivered(svc, {
    action: { type: "lesson", id: "l1", path: "/lessons/l1" } });
  const alive = svc.openOwnNotification("u1", out.notification.id,
    { tenantId: "t1", targetExists: () => true });
  assert.equal(alive.item.action.path, "/lessons/l1");
  assert.equal(alive.targetMissing, false);
  const out2 = await delivered(svc, { idempotencyKey: "second",
    action: { type: "lesson", id: "gone", path: "/lessons/gone" } });
  const dead = svc.openOwnNotification("u1", out2.notification.id,
    { tenantId: "t1", targetExists: () => false });
  assert.equal(dead.item.action, null);
  assert.equal(dead.targetMissing, true);
  assert.equal(dead.unreadCount, 0); // still marked read
  assert.equal(labelsFor("bn").targetMissing.includes("আর নেই"), true);
});

test("push with no provider is honestly not sent (BN/EN label)", async () => {
  const svc = new NotificationService();
  const out = svc.enqueue(welcome({
    channels: ["push"], destinations: { push: "device-token-123456" } }));
  const summary = await svc.processQueue();
  assert.equal(summary.noProvider, 1);
  assert.equal(summary.sent, 0);
  const view = svc.getNotification(out.notification.id);
  assert.equal(view.deliveries[0].status, "no_provider");
  assert.match(deliveryStatusLabel(view.deliveries[0], "bn"), /পাঠানো হয়নি/);
  assert.match(deliveryStatusLabel(view.deliveries[0], "en"), /not sent/);
});

// ---- step 75: security ----
test("another user/tenant cannot list, read, mark-all or open", async () => {
  const svc = new NotificationService();
  const out = await delivered(svc);
  assert.equal(svc.listInbox("t1", "u2").length, 0);
  assert.equal(svc.listInbox("t2", "u1").length, 0);
  assert.equal(svc.unreadCount("t2", "u1"), 0);
  assert.throws(() => svc.markRead("t1", "u2", out.notification.id),
    (e) => e.code === "NOT_FOUND");
  assert.throws(() => svc.openOwnNotification("u2", out.notification.id,
    { tenantId: "t1" }), (e) => e.code === "NOT_FOUND");
  assert.deepEqual(svc.markAllRead("t1", "u2"), { marked: 0, unreadCount: 0 });
  assert.equal(svc.unreadCount("t1", "u1"), 1); // untouched
});

test("preference scope cannot be forged with separator characters", () => {
  const svc = new NotificationService();
  svc.setPreferences("a:b", "c", { locale: "en" });
  assert.equal(svc.getPreferences("a:b", "c").locale, "en");
  assert.equal(svc.getPreferences("a", "b:c").locale, "bn");
});

test("views redact OTP vars, rendered secret and raw destinations", () => {
  const svc = new NotificationService();
  const out = svc.enqueue({
    tenantId: "t1", userId: "u1", templateId: "otp_code",
    vars: { name: "A", code: "987654", minutes: 5 },
    channels: ["email", "sms", "push"],
    destinations: { email: "victim@example.com",
      sms: "+8801712345678", push: "device-token-abcdef" },
  });
  const view = svc.getNotification(out.notification.id);
  const blob = JSON.stringify(view);
  assert.equal(blob.includes("987654"), false);
  assert.equal(blob.includes("victim@example.com"), false);
  assert.equal(blob.includes("+8801712345678"), false);
  assert.equal(blob.includes("device-token-abcdef"), false);
  assert.equal(view.notification.vars.code, "[redacted]");
});

test("harmful text in vars is escaped for HTML surfaces", async () => {
  const svc = new NotificationService();
  await delivered(svc, { vars: { name: '<img src=x onerror="alert(1)">' } });
  const page = svc.listOwnInboxPage("u1", { tenantId: "t1" });
  const screen = presentInbox(page, "en");
  assert.equal(screen.items[0].subjectHtml.includes("<img"), false);
  assert.match(screen.items[0].subjectHtml, /&lt;img/);
  assert.equal(screen.badge, "1");
});

test("processQueue limit is bounded", async () => {
  const svc = new NotificationService();
  await assert.rejects(() => svc.processQueue({ limit: -5 }),
    (e) => e.code === "INVALID_REQUEST");
  await assert.rejects(() => svc.processQueue({ limit: 100000 }),
    (e) => e.code === "INVALID_REQUEST");
});

// ---- step 73: routes + screen agreement ----
function routesFor(svc, over = {}) {
  return createNotificationRoutes(svc, {
    can: () => true,
    isMember: (t, u) => t === "t1" && ["u1", "u2", "admin"].includes(u),
    ...over,
  });
}
const find = (routes, method, path) =>
  routes.find((r) => r.method === method && r.path === path);

test("routes: inbox page, mark-all double tap, open deleted target", async () => {
  const svc = new NotificationService();
  const routes = routesFor(svc, { targetExists: () => false });
  const enqueue = find(routes, "POST", "/api/v1/notifications");
  const created = await enqueue.handler({
    accountId: "admin", tenantId: "t1",
    body: { userId: "u1", templateId: "welcome", vars: { name: "A" },
      action: { type: "lesson", id: "gone", path: "/lessons/gone" },
      // spoof attempts that must be ignored:
      tenantId: "t2", senderId: "u2", category: "security",
      channels: ["email"], destinations: { email: "x@y.example" } },
  });
  assert.equal(created.status, 201);
  assert.equal(created.body.notification.tenantId, "t1");
  assert.equal(created.body.notification.senderId, "admin");
  assert.equal(created.body.notification.category, "transactional");
  assert.equal(created.body.deliveries.length, 1);
  assert.equal(created.body.deliveries[0].channel, "in_app");

  const inbox = find(routes, "GET", "/api/v1/notifications/inbox");
  const page = await inbox.handler(
    { accountId: "u1", tenantId: "t1", query: {} });
  assert.equal(page.body.unreadCount, 1);
  assert.equal(page.body.screen.badge, "1");
  assert.equal(page.body.screen.items[0].targetMissing, true);
  assert.equal(page.body.screen.items[0].action, null);

  const open = find(routes, "POST",
    "/api/v1/notifications/inbox/:notificationId/open");
  const opened = await open.handler({ accountId: "u1", tenantId: "t1",
    params: { notificationId: created.body.notification.id } });
  assert.equal(opened.body.targetMissing, true);
  assert.match(opened.body.targetMissingMessage, /আর নেই/);
  assert.equal(opened.body.unreadCount, 0);

  const readAll = find(routes, "POST", "/api/v1/notifications/inbox/read-all");
  assert.deepEqual((await readAll.handler(
    { accountId: "u1", tenantId: "t1" })).body,
    { marked: 0, unreadCount: 0 });
});

test("routes: anon 401, non-member prefs 403, enqueue gate + invite forge", async () => {
  const svc = new NotificationService();
  const routes = routesFor(svc, { can: () => false });
  const inbox = find(routes, "GET", "/api/v1/notifications/inbox");
  await assert.rejects(() => inbox.handler({ tenantId: "t1", query: {} }),
    (e) => e.status === 401);
  const prefs = find(routes, "GET", "/api/v1/notifications/preferences");
  await assert.rejects(() => prefs.handler(
    { accountId: "stranger", tenantId: "t1" }), (e) => e.status === 403);
  const enqueue = find(routes, "POST", "/api/v1/notifications");
  await assert.rejects(() => enqueue.handler({
    accountId: "u1", tenantId: "t1",
    body: { userId: "u2", templateId: "welcome", vars: { name: "A" } },
  }), (e) => e.status === 403);
  const allowed = routesFor(svc);
  await assert.rejects(() => find(allowed, "POST", "/api/v1/notifications")
    .handler({ accountId: "admin", tenantId: "t1", body: {
      userId: "u1", templateId: "tenant_invite",
      vars: { tenantName: "X", tenantSlug: "x", role: "owner" } } }),
    (e) => e.code === "TEMPLATE_NOT_ENQUEUEABLE");
  await assert.rejects(() => find(allowed, "POST", "/api/v1/notifications")
    .handler({ accountId: "admin", tenantId: "t1", body: {
      userId: "outsider", templateId: "welcome", vars: { name: "A" } } }),
    (e) => e.status === 422);
});

test("migration 0006: action path, bounds, unread index, down reverses", () => {
  const up = readFileSync(new URL(
    "../migrations/0006_notifications_inbox_action.sql", import.meta.url), "utf8");
  const down = readFileSync(new URL(
    "../migrations/0006_notifications_inbox_action.down.sql", import.meta.url), "utf8");
  assert.match(up, /ADD COLUMN IF NOT EXISTS action jsonb/);
  assert.match(up, /NOT LIKE '\/\/%'/);
  assert.match(up, /priority BETWEEN -100 AND 100/);
  assert.match(up, /read_at IS NULL OR status = 'delivered'/);
  assert.match(up, /notification_deliveries_unread/);
  assert.match(down, /DROP COLUMN IF EXISTS action/);
  assert.match(down, /DROP INDEX IF EXISTS notification_deliveries_unread/);
});

// Regression (steps 66-90 wiring QA P3): dot-segments in an action
// path are refused, never stored for a router to normalize later.
test("action path dot-segments refused, plain paths still accepted", async () => {
  const svc = new NotificationService();
  for (const path of ["/courses/../admin", "/courses/./l1", "/..",
      "/courses/%2e%2e/admin", "/courses/%2E/admin", "/a/b/.."])
    assert.throws(() => svc.enqueue(welcome({
      action: { type: "lesson", id: "l1", path } })),
      (e) => e.code === "INVALID_REQUEST", path);
  assert.equal(svc.stats().notifications, 0);
  const ok = await delivered(svc, {
    action: { type: "lesson", id: "l1", path: "/courses/c1/lessons/l1" } });
  assert.equal(ok.notification.action.path, "/courses/c1/lessons/l1");
});

// Regression (steps 66-115 wiring security recheck P3-1): encoded
// separators, double encoding, overlong UTF-8 and query/fragment
// traversal must not smuggle a dot-segment past the action check,
// while ordinary paths (query/fragment included) stay valid.
test("action path encoded/double-encoded traversal refused, valid paths kept", async () => {
  const svc = new NotificationService();
  for (const path of [
    "/courses/..%2fadmin", "/courses/%2e%2e%2fadmin",
    "/courses/%2e%2e%5cadmin", "/courses/%252e%252e/admin",
    "/courses/%252e%252e%252fadmin", "/courses/....//admin",
    "/courses?next=/../admin", "/courses#/../admin",
    "/courses/%c0%ae%c0%ae/admin", "/courses/%c0%ae%c0%ae%c0%afadmin",
    "/courses?next=%252e%252e%252fadmin", "/courses#%2e%2e%2fadmin",
    "/%2fevil.example/x",
  ])
    assert.throws(() => svc.enqueue(welcome({
      action: { type: "lesson", id: "l1", path } })),
      (e) => e.code === "INVALID_REQUEST", path);
  assert.equal(svc.stats().notifications, 0);
  const valid = [
    "/courses/c1/lessons/l1",
    "/courses/c1?tab=lessons&next=/courses/c2#top",
    "/courses?search=hello%20world&version=1.2",
    "/files/report%2Epdf",
    "/files/a%2Fb",
    "/courses/v1.2/l1#section-1",
  ];
  for (const [i, path] of valid.entries()) {
    const ok = await delivered(svc, { idempotencyKey: `valid-${i}`,
      action: { type: "lesson", id: "l1", path } });
    assert.equal(ok.notification.action.path, path);
  }
});

// Regression (steps 66-90 wiring QA P3): inbox total means the whole
// inbox on every page; remaining carries the after-cursor count.
test("inbox total is stable across cursor pages, remaining shrinks", async () => {
  const svc = new NotificationService();
  for (let i = 0; i < 4; i++)
    await delivered(svc, { idempotencyKey: `t${i}` });
  const p1 = svc.listInboxPage("t1", "u1", { limit: 2 });
  assert.equal(p1.items.length, 2);
  assert.equal(p1.total, 4);
  assert.equal(p1.remaining, 4);
  const p2 = svc.listInboxPage("t1", "u1",
    { limit: 2, cursor: p1.nextCursor });
  assert.equal(p2.items.length, 2);
  assert.equal(p2.total, 4);
  assert.equal(p2.remaining, 2);
  assert.equal(p2.nextCursor, null);
});
