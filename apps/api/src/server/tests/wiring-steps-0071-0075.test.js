/**
 * Steps 71-75 notifications wiring: cursor inbox page (replacement
 * for comms-wiring's clamped GET /inbox), mark-all and
 * open/targetExists routes, session actor/tenant binding,
 * other-user/other-tenant 404, and the honest push no_provider
 * state. Real NotificationService behind the handlers (no fake
 * success); membership is an explicit map. Live HTTP mounting in
 * comms-wiring is the coordinator's step and is NOT claimed here.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  NotificationService, createPushProvider,
} from "../../modules/notifications/index.js";
import {
  createNotificationInboxWiring, pushStatus,
} from "../wiring-steps-0071-0075.js";

const INBOX = "/api/v1/notifications/inbox";
const READ_ALL = "/api/v1/notifications/inbox/read-all";
const OPEN = "/api/v1/notifications/inbox/:notificationId/open";

// u1 is a member of t1 only; u2 of t1 and t2.
const MEMBERS = { t1: new Set(["u1", "u2"]), t2: new Set(["u2"]) };
const tenant = {
  membershipRole: async (tenantId, accountId) =>
    MEMBERS[tenantId]?.has(accountId) ? "member" : null,
};

function setup(deps = {}) {
  const service = new NotificationService(deps.serviceOptions ?? {});
  const wiring = createNotificationInboxWiring(
    { notifications: service, tenant, ...deps.wiring });
  const route = (method, path) => {
    const found = wiring.routes.find(
      (r) => r.method === method && r.path === path);
    assert.ok(found, `route ${method} ${path} exists`);
    return found;
  };
  const call = (method, path, ctx = {}) => route(method, path).handler(
    { params: {}, query: {}, body: {}, ...ctx });
  const inbox = (ctx = {}) => call("GET", INBOX,
    { accountId: "u1", tenantId: "t1", ...ctx });
  let seq = 0;
  const seed = async (over = {}) => {
    const out = service.enqueue({
      tenantId: "t1", userId: "u1", templateId: "welcome",
      vars: { name: "Midul" }, idempotencyKey: `wire71-${++seq}`,
      ...over,
    });
    await service.processQueue({ limit: 100 });
    return out.notification.id;
  };
  const seedInvite = (over = {}) => seed({
    tenantId: "t9", templateId: "tenant_invite",
    vars: { tenantName: "School", tenantSlug: "school", role: "member" },
    ...over,
  });
  return { service, wiring, route, call, inbox, seed, seedInvite };
}
const rejects = (promise, status, code) => assert.rejects(promise,
  (e) => e.status === status && e.code === code
    && typeof e.messageBn === "string" && e.messageBn.length > 0);

test("route table: 3 unique authenticated routes, exact paths", () => {
  const { wiring } = setup();
  assert.deepEqual(
    wiring.routes.map((r) => [r.method, r.path, r.permission]),
    [
      ["GET", INBOX, "authenticated"],
      ["POST", READ_ALL, "authenticated"],
      ["POST", OPEN, "authenticated"],
    ]);
  assert.ok(wiring.routes.every((r) => typeof r.handler === "function"));
  // Factory refuses a service without the module-level methods.
  assert.throws(() => createNotificationInboxWiring({}),
    /missing listOwnInboxPage/);
  assert.throws(() => createNotificationInboxWiring(
    { notifications: { listOwnInboxPage() {} } }), /missing markAllOwnRead/);
});

test("anonymous is 401 on every route, before any service work", async () => {
  const { call, seed } = setup();
  const id = await seed();
  await rejects(call("GET", INBOX, { tenantId: "t1" }), 401, "UNAUTHENTICATED");
  await rejects(call("POST", READ_ALL, { tenantId: "t1" }), 401, "UNAUTHENTICATED");
  await rejects(call("POST", OPEN,
    { tenantId: "t1", params: { notificationId: id } }), 401, "UNAUTHENTICATED");
});

test("cursor page: 25 items, no dupes/gaps, count and list agree", async () => {
  const { inbox, seed } = setup();
  for (let i = 0; i < 25; i++) await seed({ vars: { name: `N${i}` } });
  const seen = [];
  let cursor = null;
  for (let pageNo = 0; pageNo < 5; pageNo++) {
    const { status, body } = await inbox(
      { query: { limit: "10", ...(cursor ? { cursor } : {}) } });
    assert.equal(status, 200);
    assert.equal(body.unreadCount, 25);
    assert.equal(body.screen.badge, "25");
    assert.equal(body.screen.empty, false);
    seen.push(...body.items.map((i) => i.notificationId));
    cursor = body.nextCursor;
    // total means the whole inbox on every page (QA P3 fix);
    // remaining is the after-cursor count.
    assert.equal(body.total, 25);
    assert.equal(body.remaining, 25 - pageNo * 10);
    if (!cursor) break;
  }
  assert.equal(cursor, null);
  assert.equal(seen.length, 25);
  assert.equal(new Set(seen).size, 25);
});

test("limit/cursor validated, never silently clamped like the old route", async () => {
  const { inbox, seed, call } = setup();
  await seed();
  for (const limit of ["0", "101", "-1", "1.5", "abc", "1e9"])
    await rejects(inbox({ query: { limit } }), 400, "INVALID_REQUEST");
  await rejects(inbox({ query: { cursor: "junk!!" } }), 400, "INVALID_CURSOR");
  // A well-formed cursor from another user's inbox does not match.
  const other = setup();
  for (let i = 0; i < 3; i++)
    await other.seed({ userId: "u2" });
  const foreign = (await other.call("GET", INBOX,
    { accountId: "u2", tenantId: "t1", query: { limit: "1" } })).body;
  assert.ok(foreign.nextCursor);
  await rejects(inbox({ query: { cursor: foreign.nextCursor } }),
    400, "INVALID_CURSOR");
  // Boundary limits are accepted.
  assert.equal((await inbox({ query: { limit: "1" } })).body.items.length, 1);
  assert.equal((await inbox({ query: { limit: "100" } })).status, 200);
});

test("session binding: query/body spoofs never widen the inbox", async () => {
  const { inbox, seed, seedInvite } = setup();
  await seed();                                   // u1 @ t1
  await seed({ userId: "u2" });                   // someone else @ t1
  await seed({ tenantId: "t2", userId: "u1" });   // u1, other tenant
  const inviteId = await seedInvite();            // u1 invite from t9
  const { body } = await inbox({
    query: { userId: "u2", tenantId: "t2", accountId: "u2" },
    body: { userId: "u2", tenantId: "t2" },
  });
  // Bound t1 items + own invite; never u2's, never t2's.
  assert.equal(body.items.length, 2);
  assert.equal(body.unreadCount, 2);
  assert.ok(body.items.some((i) => i.notificationId === inviteId));
});

test("non-member/stale tenant context and no membership source: invite-only", async () => {
  const { inbox, seed, seedInvite, service } = setup();
  await seed();                    // u1 @ t1 (member)
  const inviteId = await seedInvite();
  for (const ctx of [
    { tenantId: "t2" },            // u1 is not a member of t2
    { tenantId: null },            // no tenant context
    { tenantId: undefined },
  ]) {
    const { body } = await inbox(ctx);
    assert.deepEqual(body.items.map((i) => i.notificationId), [inviteId]);
    assert.equal(body.unreadCount, 1);
  }
  // No membership source injected at all: fail closed, same result.
  const bare = createNotificationInboxWiring({ notifications: service });
  const res = await bare.routes[0].handler(
    { accountId: "u1", tenantId: "t1", params: {}, query: {}, body: {} });
  assert.deepEqual(res.body.items.map((i) => i.notificationId), [inviteId]);
  assert.equal(await bare.boundTenantId(
    { accountId: "u1", tenantId: "t1" }), null);
});

test("empty inbox is honest BN/EN with badge hidden", async () => {
  const { inbox } = setup();
  const bn = (await inbox()).body;
  assert.deepEqual(bn.items, []);
  assert.equal(bn.total, 0);
  assert.equal(bn.unreadCount, 0);
  assert.equal(bn.nextCursor, null);
  assert.equal(bn.screen.empty, true);
  assert.equal(bn.screen.emptyMessage, "কোনো বিজ্ঞপ্তি নেই।");
  assert.equal(bn.screen.badge, null);
  const en = (await inbox({ query: { locale: "en" } })).body;
  assert.equal(en.screen.emptyMessage, "No notifications.");
  await rejects(inbox({ query: { locale: "fr" } }), 400, "INVALID_QUERY");
});

test("preference locale drives the screen when no locale is asked", async () => {
  const { inbox, service } = setup();
  service.setPreferences("t1", "u1", { locale: "en" });
  assert.equal((await inbox()).body.screen.title, "Notifications");
  assert.equal((await inbox({ query: { locale: "bn" } })).body.screen.title,
    "বিজ্ঞপ্তি");
});

test("read-all: own visible only, idempotent double tap, spoof ignored", async () => {
  const { call, inbox, seed, seedInvite, service } = setup();
  await seed(); await seed(); await seedInvite();
  await seed({ userId: "u2" });                 // must stay unread
  await seed({ tenantId: "t2", userId: "u1" }); // other tenant, untouched
  const first = await call("POST", READ_ALL, {
    accountId: "u1", tenantId: "t1",
    body: { userId: "u2", tenantId: "t2" },
  });
  assert.deepEqual(
    { marked: first.body.marked, unreadCount: first.body.unreadCount },
    { marked: 3, unreadCount: 0 });
  const second = await call("POST", READ_ALL,
    { accountId: "u1", tenantId: "t1" });
  assert.deepEqual(
    { marked: second.body.marked, unreadCount: second.body.unreadCount },
    { marked: 0, unreadCount: 0 });
  assert.equal((await inbox()).body.unreadCount, 0);
  assert.equal(service.unreadOwnCount("u2", { tenantId: "t1" }), 1);
  assert.equal(service.unreadOwnCount("u1", { tenantId: "t2" }), 1);
  // Invite-only context marks only the invite.
  const other = setup();
  await other.seed(); const inv = await other.seedInvite();
  const res = await other.call("POST", READ_ALL,
    { accountId: "u1", tenantId: null });
  assert.equal(res.body.marked, 1);
  assert.equal(other.service.unreadOwnCount("u1", { tenantId: "t1" }), 1);
  assert.ok(inv);
});

test("open: existing target kept, marked read, count drops", async () => {
  const action = { type: "lesson", id: "l1", path: "/lessons/l1" };
  const { call, seed } = setup({
    wiring: { targetExists: async (a, ctx) => {
      assert.deepEqual(a, action);
      assert.equal(ctx.accountId, "u1");
      return true;
    } },
  });
  const id = await seed({ action });
  await seed();
  const { status, body } = await call("POST", OPEN, {
    accountId: "u1", tenantId: "t1", params: { notificationId: id },
    body: { userId: "u2", tenantId: "t2" },
  });
  assert.equal(status, 200);
  assert.deepEqual(body.item.action, action);
  assert.equal(body.targetMissing, false);
  assert.equal(body.targetChecked, true);
  assert.equal(body.targetMissingMessage, null);
  assert.ok(body.item.readAt);
  assert.equal(body.unreadCount, 1);
});

test("open: deleted target -> action null, honest message, still read", async () => {
  const { call, seed, inbox } = setup({
    wiring: { targetExists: () => false },
  });
  const id = await seed(
    { action: { type: "lesson", id: "gone", path: "/lessons/gone" } });
  const bn = (await call("POST", OPEN, {
    accountId: "u1", tenantId: "t1", params: { notificationId: id },
  })).body;
  assert.equal(bn.item.action, null);
  assert.equal(bn.targetMissing, true);
  assert.equal(bn.targetChecked, true);
  assert.equal(bn.targetMissingMessage,
    "বিষয়টি আর নেই — হয়তো মুছে ফেলা হয়েছে।");
  assert.ok(bn.item.readAt);
  assert.equal(bn.unreadCount, 0);
  // Inbox screen strips the dead action the same way, in EN too.
  const page = (await inbox({ query: { locale: "en" } })).body;
  assert.equal(page.items[0].action, null);
  assert.equal(page.items[0].targetMissing, true);
  assert.equal(page.items[0].targetMissingMessage,
    "This item no longer exists — it may have been deleted.");
});

test("open: other user / other tenant / unknown id are all the same 404", async () => {
  const { call, seed, seedInvite } = setup();
  const mine = await seed();
  const theirs = await seed({ userId: "u2" });
  const otherTenant = await seed({ tenantId: "t2", userId: "u1" });
  const inviteId = await seedInvite();
  const open = (id, ctx = {}) => call("POST", OPEN, {
    accountId: "u1", tenantId: "t1", params: { notificationId: id }, ...ctx,
  });
  await rejects(open(theirs), 404, "NOT_FOUND");
  await rejects(open(otherTenant), 404, "NOT_FOUND");
  await rejects(open("no-such-id"), 404, "NOT_FOUND");
  // Stale/non-member context: bound-tenant item hides, invite opens.
  await rejects(open(mine, { tenantId: "t2" }), 404, "NOT_FOUND");
  const invite = await open(inviteId, { tenantId: null });
  assert.equal(invite.status, 200);
  assert.equal(invite.body.item.notificationId, inviteId);
});

test("open/inbox without targetExists: unchecked, never guessed missing", async () => {
  const { call, seed, inbox } = setup();
  const action = { type: "lesson", id: "l9", path: "/lessons/l9" };
  const id = await seed({ action });
  const body = (await call("POST", OPEN, {
    accountId: "u1", tenantId: "t1", params: { notificationId: id },
  })).body;
  assert.deepEqual(body.item.action, action);
  assert.equal(body.targetMissing, false);
  assert.equal(body.targetChecked, false);
  const page = (await inbox()).body;
  assert.deepEqual(page.items[0].action, action);
  assert.equal(page.items[0].targetMissing, false);
});

test("targetExists throwing: action kept, failure flagged, not missing", async () => {
  const { call, seed, inbox } = setup({
    wiring: { targetExists: () => { throw new Error("db down"); } },
  });
  const action = { type: "lesson", id: "l2", path: "/lessons/l2" };
  const id = await seed({ action });
  const page = (await inbox()).body;
  assert.deepEqual(page.items[0].action, action);
  assert.equal(page.items[0].targetMissing, false);
  assert.equal(page.items[0].targetCheckFailed, true);
  const body = (await call("POST", OPEN, {
    accountId: "u1", tenantId: "t1", params: { notificationId: id },
  })).body;
  assert.deepEqual(body.item.action, action);
  assert.equal(body.targetMissing, false);
  assert.equal(body.targetChecked, false);
  assert.equal(body.targetCheckFailed, true);
});

test("push no_provider is honest in the inbox body, BN and EN", async () => {
  const { inbox, seed, service } = setup();
  await seed();
  const { body } = await inbox();
  assert.deepEqual(body.push, {
    channel: "push", status: "no_provider", configured: false,
    message: {
      bn: "পুশ সরবরাহকারী যুক্ত নেই — এই বিজ্ঞপ্তি পাঠানো হয়নি।",
      en: "No push provider is configured — this was not sent.",
    },
  });
  // A push delivery with no provider really lands in no_provider,
  // never sent/delivered — the wiring claims nothing more.
  service.enqueue({
    tenantId: "t1", userId: "u1", templateId: "welcome",
    vars: { name: "Midul" }, channels: ["push"],
    destinations: { push: "device-token-123456" },
    idempotencyKey: "wire71-push",
  });
  await service.processQueue({ limit: 100 });
  assert.equal(service.stats().byStatus.no_provider, 1);
  assert.equal(service.stats().byStatus.sent ?? 0, 0);
  assert.equal(pushStatus(undefined).status, "no_provider");
  assert.equal(pushStatus(false).configured, false);
});

test("push status turns configured only with a real provider", async () => {
  const withProvider = setup({
    serviceOptions: {
      providers: { push: createPushProvider({
        transport: async () => ({ providerMessageId: "p1" }) }) },
    },
  });
  assert.deepEqual((await withProvider.inbox()).body.push, {
    channel: "push", status: "configured", configured: true, message: null,
  });
  // Coordinator override for wrappers that hide service.providers.
  const overridden = setup({ wiring: { pushConfigured: true } });
  assert.equal((await overridden.inbox()).body.push.status, "configured");
  const forcedOff = setup({
    serviceOptions: {
      providers: { push: createPushProvider({
        transport: async () => ({ providerMessageId: "p1" }) }) },
    },
    wiring: { pushConfigured: false },
  });
  assert.equal((await forcedOff.inbox()).body.push.status, "no_provider");
});

test("unreadOnly filter and count stay in agreement through open", async () => {
  const { inbox, call, seed } = setup();
  const a = await seed(); await seed(); await seed();
  await call("POST", OPEN, {
    accountId: "u1", tenantId: "t1", params: { notificationId: a },
  });
  const unread = (await inbox({ query: { unreadOnly: "true" } })).body;
  assert.equal(unread.items.length, 2);
  assert.equal(unread.total, 2);
  assert.equal(unread.unreadCount, 2);
  const all = (await inbox({ query: { unreadOnly: "false" } })).body;
  assert.equal(all.items.length, 3);
  assert.equal(all.unreadCount, 2);
  assert.equal(all.screen.badge, "2");
});
