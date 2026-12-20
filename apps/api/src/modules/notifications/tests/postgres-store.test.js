import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
// Real packages/db adapter over a recording fake pool: transaction
// framing, withTenant set_config and DbError wrapping are genuine,
// only the server is scripted. No live PostgreSQL is claimed.
import { createPostgresAdapter } from "../../../../../../packages/db/src/index.js";
import { PostgresNotificationsStore } from "../postgres-store.js";
import { NotificationService } from "../service.js";
import { defaultPreferences } from "../preferences.js";

function fakeStore(script) {
  const calls = [];
  const queue = [...script];
  async function query(text, params = []) {
    calls.push({ sql: text, params });
    if (["BEGIN", "COMMIT", "ROLLBACK"].includes(text.trim()) ||
        text.includes("set_config('app.tenant_id'")) {
      return { rows: [], rowCount: 0 };
    }
    const entry = queue.shift();
    assert.ok(entry, `unscripted statement: ${text}`);
    assert.ok(text.includes(entry.match),
      `expected statement containing ${JSON.stringify(entry.match)}, got: ${text}`);
    if (entry.error) throw entry.error;
    return { rows: entry.rows ?? [], rowCount: (entry.rows ?? []).length };
  }
  const pool = {
    query,
    async connect() { return { query, release() {} }; },
    async end() {},
  };
  return { store: new PostgresNotificationsStore(createPostgresAdapter({ pool })), calls, queue };
}

const AT = "2026-12-20T10:00:00.000Z";
const notification = {
  id: "ntf_1", tenantId: "ten_1", userId: "acc_1", senderId: null,
  templateId: "welcome", category: "transactional", locale: "bn",
  vars: { name: "Midul" },
  rendered: { subject: "স্বাগতম", body: "hello" },
  idempotencyKey: "idem-1", dedupeKey: "dedupe-1", priority: 0,
  createdAt: AT,
};
const notificationRow = {
  id: "ntf_1", tenant_id: "ten_1", user_id: "acc_1", sender_id: null,
  template_id: "welcome", category: "transactional", locale: "bn",
  vars: { name: "Midul" }, rendered: { subject: "স্বাগতম", body: "hello" },
  priority: 0, idempotency_key: "idem-1", payload_hash: "hash_1",
  dedupe_key: "dedupe-1", created_at: new Date(AT),
};
const delivery = {
  id: "dlv_1", notificationId: "ntf_1", tenantId: "ten_1", userId: "acc_1",
  channel: "email", status: "queued", reason: null,
  destination: "user@example.com", attempts: 0, nextAttemptAt: AT,
  provider: null, providerMessageId: null, sentAt: null,
  deliveredAt: null, readAt: null, lastError: null,
  createdAt: AT, updatedAt: AT,
};
const deliveryRow = {
  id: "dlv_1", notification_id: "ntf_1", tenant_id: "ten_1",
  user_id: "acc_1", channel: "email", status: "queued", reason: null,
  destination: "user@example.com", attempts: 0,
  next_attempt_at: new Date(AT), provider: null, provider_message_id: null,
  sent_at: null, delivered_at: null, read_at: null, last_error: null,
  created_at: new Date(AT), updated_at: new Date(AT),
};

test("constructor refuses a missing packages/db adapter", () => {
  assert.throws(() => new PostgresNotificationsStore(null), TypeError);
  assert.throws(() => new PostgresNotificationsStore({}), TypeError);
});

test("insertNotification writes notification + deliveries in tenant context", async () => {
  const { store, calls } = fakeStore([
    { match: "INSERT INTO notifications", rows: [notificationRow] },
    { match: "INSERT INTO notification_deliveries", rows: [deliveryRow] },
  ]);
  const out = await store.insertNotification(notification, [delivery],
    { payloadHash: "hash_1" });
  assert.equal(out.created, true);
  assert.deepEqual(out.notification, notification);
  assert.deepEqual(out.deliveries, [delivery]);
  assert.ok(calls.some((c) => c.sql.includes("set_config('app.tenant_id'") &&
    c.params[0] === "ten_1"));
  const insert = calls.find((c) => c.sql.includes("INSERT INTO notifications ("));
  assert.match(insert.sql,
    /ON CONFLICT \(tenant_id, COALESCE\(sender_id, user_id\), idempotency_key\)/);
  assert.equal(insert.params[11], "hash_1");
});

test("SEC-17 replay returns original + stored payload hash, inserts nothing", async () => {
  const { store, calls } = fakeStore([
    { match: "INSERT INTO notifications", rows: [] },
    { match: "FROM notifications", rows: [notificationRow] },
    { match: "FROM notification_deliveries", rows: [deliveryRow] },
  ]);
  const out = await store.insertNotification(
    { ...notification, id: "ntf_2" }, [delivery], { payloadHash: "hash_1" });
  assert.equal(out.created, false);
  assert.equal(out.notification.id, "ntf_1");
  assert.equal(out.payloadHash, "hash_1");
  assert.ok(!calls.some((c) => c.sql.includes("INSERT INTO notification_deliveries")));
});

test("claimDelivery only claims a queued row", async () => {
  const { store, calls } = fakeStore([
    { match: "UPDATE notification_deliveries SET status = 'sending'",
      rows: [{ ...deliveryRow, status: "sending" }] },
    { match: "UPDATE notification_deliveries SET status = 'sending'", rows: [] },
  ]);
  const claimed = await store.claimDelivery("ten_1", "dlv_1", AT);
  assert.equal(claimed.status, "sending");
  assert.match(calls.find((c) => c.sql.includes("'sending'")).sql,
    /AND status = 'queued'/);
  assert.equal(await store.claimDelivery("ten_1", "dlv_1", AT), null);
});

test("recordReceipt is conditional on sent + provider message id", async () => {
  const sentRow = {
    ...deliveryRow, status: "sent", provider: "smtp",
    provider_message_id: "pm_1", sent_at: new Date(AT),
  };
  const { store, calls } = fakeStore([
    { match: "UPDATE notification_deliveries SET status = $4",
      rows: [{ ...sentRow, status: "delivered", delivered_at: new Date(AT) }] },
    { match: "UPDATE notification_deliveries SET status = $4", rows: [] },
    { match: "FROM notification_deliveries",
      rows: [{ ...sentRow, status: "delivered", delivered_at: new Date(AT) }] },
    { match: "UPDATE notification_deliveries SET status = $4", rows: [] },
    { match: "FROM notification_deliveries", rows: [sentRow] },
  ]);
  const first = await store.recordReceipt("ten_1", {
    deliveryId: "dlv_1", providerMessageId: "pm_1",
    status: "delivered", at: AT,
  });
  assert.equal(first.duplicate, false);
  assert.equal(first.delivery.status, "delivered");
  assert.match(calls.find((c) => c.sql.includes("status = $4")).sql,
    /provider_message_id = \$3[\s\S]*status = 'sent'/);
  const replay = await store.recordReceipt("ten_1", {
    deliveryId: "dlv_1", providerMessageId: "pm_1",
    status: "delivered", at: AT,
  });
  assert.equal(replay.duplicate, true);
  await assert.rejects(store.recordReceipt("ten_1", {
    deliveryId: "dlv_1", providerMessageId: "forged",
    status: "delivered", at: AT,
  }), (err) => err.code === "RECEIPT_MISMATCH");
  await assert.rejects(store.recordReceipt("ten_1", {
    deliveryId: "dlv_1", providerMessageId: "pm_1", status: "queued", at: AT,
  }), (err) => err.code === "INVALID_RECEIPT");
});

test("preferences upsert round-trips; kill switch shape matches the service", async () => {
  const prefs = defaultPreferences();
  const { store } = fakeStore([
    { match: "INSERT INTO notification_preferences", rows: [{
      tenant_id: "ten_1", user_id: "acc_1", locale: prefs.locale,
      channels: prefs.channels, categories: prefs.categories,
      quiet_hours: prefs.quietHours,
    }] },
    { match: "FROM notification_kill_switches", rows: [
      { scope: "global", enabled: false }, { scope: "sms", enabled: true },
    ] },
    { match: "INSERT INTO notification_kill_switches" },
    { match: "FROM notification_kill_switches", rows: [
      { scope: "global", enabled: true }, { scope: "sms", enabled: true },
    ] },
  ]);
  assert.deepEqual(await store.upsertPreferences("ten_1", "acc_1", prefs, AT), prefs);
  const killSwitch = await store.loadKillSwitch();
  assert.deepEqual(killSwitch, {
    global: false,
    channels: { in_app: false, email: false, sms: true, push: false },
  });
  const updated = await store.setKillSwitch({ enabled: true, by: "ops_1", at: AT });
  assert.equal(updated.global, true);
  await assert.rejects(store.setKillSwitch({ channel: "fax", enabled: true }),
    (err) => err.code === "INVALID_REQUEST");
});

test("hydrate rebuilds SEC-17 scope maps; service dedupes a replay enqueue", async () => {
  const { store, queue } = fakeStore([
    { match: "FROM notifications", rows: [notificationRow] },
    { match: "FROM notification_deliveries", rows: [{
      ...deliveryRow, id: "dlv_0", channel: "in_app", status: "delivered",
      destination: "acc_1", delivered_at: new Date(AT),
    }] },
    { match: "FROM notification_attempts", rows: [] },
    { match: "FROM notification_preferences", rows: [] },
  ]);
  const hydrated = await store.hydrate("ten_1");
  assert.equal(queue.length, 0);
  const scope = JSON.stringify(
    ["ten_1", "account:acc_1", "notification.enqueue", "idem-1"]);
  assert.deepEqual(hydrated.idempotency.get(scope),
    { notificationId: "ntf_1", payloadHash: "hash_1" });
  const service = new NotificationService({
    store: hydrated, clock: () => new Date(AT),
  });
  assert.equal(service.unreadCount("ten_1", "acc_1"), 1);
  assert.equal(service.getNotification("ntf_1").notification.templateId, "welcome");
});

test("migration 0004 drops attempt uniqueness for requeue resets", () => {
  const up = readFileSync(new URL(
    "../migrations/0004_notifications_pg_adapter.sql", import.meta.url), "utf8");
  const down = readFileSync(new URL(
    "../migrations/0004_notifications_pg_adapter.down.sql", import.meta.url), "utf8");
  assert.match(up, /DROP CONSTRAINT notification_attempts_delivery_id_attempt_key/);
  assert.match(down, /UNIQUE \(delivery_id, attempt\)/);
});
