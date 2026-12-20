import { test } from "node:test";
import assert from "node:assert/strict";
import {
  NotificationService, TemplateRegistry, createDefaultTemplates,
  createEmailProvider, createSmsProvider, createPushProvider,
  createRetryPolicy, isQuietTime, quietHoursEnd, validatePreferences,
} from "../index.js";

// 2026-12-20T04:00Z = 10:00 in Dhaka (UTC+6), outside default quiet hours.
function harness({ providers = {}, retryPolicy, dedupeWindowMs } = {}) {
  let now = new Date("2026-12-20T04:00:00Z");
  let seq = 0;
  const svc = new NotificationService({
    providers, retryPolicy, dedupeWindowMs,
    clock: () => new Date(now),
    random: () => 0.5, // zero jitter: exact backoff assertions
    idGen: () => `id-${++seq}`,
  });
  return { svc, setNow: (iso) => { now = new Date(iso); },
           advanceMs: (ms) => { now = new Date(now.getTime() + ms); } };
}
const welcome = (over = {}) => ({
  tenantId: "t1", userId: "u1", templateId: "welcome",
  vars: { name: "Midul" }, channels: ["in_app"], ...over,
});
const okEmail = (seen = []) => createEmailProvider({
  name: "ses", transport: async (p) => { seen.push(p); return { providerMessageId: "ses-123" }; },
});

// ---- templates ----------------------------------------------------------
test("templates render BN and EN, strict on missing vars", () => {
  const reg = createDefaultTemplates();
  assert.equal(reg.list().length, 6);
  assert.match(reg.render("welcome", "bn", { name: "মিদুল" }).subject, /স্বাগতম/);
  // Wave 27 tenant invite template, both locales.
  const inviteVars = { tenantName: "শিখর", tenantSlug: "shikhor", role: "সদস্য" };
  assert.match(reg.render("tenant_invite", "bn", inviteVars).body, /শিখর/);
  assert.match(reg.render("tenant_invite", "en",
    { ...inviteVars, role: "member" }).subject, /Invitation/);
  assert.match(reg.render("welcome", "en", { name: "Midul" }).subject, /Welcome/);
  assert.throws(() => reg.render("welcome", "bn", {}),
    (e) => e.code === "MISSING_TEMPLATE_VAR");
  assert.throws(() => reg.render("nope", "bn", {}), (e) => e.code === "TEMPLATE_NOT_FOUND");
  assert.throws(() => reg.render("welcome", "fr", { name: "x" }), (e) => e.code === "INVALID_LOCALE");
});

test("template registration requires both locales and placeholder parity", () => {
  const reg = new TemplateRegistry();
  assert.throws(() => reg.register({ id: "x", locales: { en: { subject: "s", body: "b" } } }),
    /locale "bn"/);
  assert.throws(() => reg.register({ id: "x", locales: {
    bn: { subject: "s {{a}}", body: "b" }, en: { subject: "s", body: "b" } } }), /has extra \{\{a\}\}/);
  reg.register({ id: "x", category: "social", locales: {
    bn: { subject: "s {{a}}", body: "b {{a}}" }, en: { subject: "s {{a}}", body: "b {{a}}" } } });
  assert.throws(() => reg.register({ id: "x", locales: {
    bn: { subject: "s", body: "b" }, en: { subject: "s", body: "b" } } }), /already registered/);
});

test("email HTML rendering escapes variable values", () => {
  const reg = createDefaultTemplates();
  const r = reg.render("welcome", "en", { name: "<script>alert(1)</script>" });
  assert.ok(!r.bodyHtml.includes("<script>") && r.bodyHtml.includes("&lt;script&gt;"));
});

// ---- in-app -------------------------------------------------------------
test("in-app: queued -> delivered only after dispatch, inbox + read state", async () => {
  const { svc } = harness();
  const { notification, deliveries } = svc.enqueue(welcome());
  assert.equal(deliveries[0].status, "queued");
  assert.equal(svc.unreadCount("t1", "u1"), 0); // not in inbox before dispatch
  const summary = await svc.processQueue();
  assert.deepEqual([summary.delivered, summary.sent], [1, 0]);
  assert.equal(svc.getNotification(notification.id).deliveries[0].status, "delivered");
  assert.equal(svc.unreadCount("t1", "u1"), 1);
  const inbox = svc.listInbox("t1", "u1");
  assert.match(inbox[0].subject, /স্বাগতম/); // default locale bn
  svc.markRead("t1", "u1", notification.id);
  assert.equal(svc.unreadCount("t1", "u1"), 0);
  assert.throws(() => svc.markRead("t1", "someone-else", notification.id),
    (e) => e.code === "NOT_FOUND");
});

// ---- honest provider states ---------------------------------------------
test("email with NO provider -> no_provider, never sent/delivered; requeue after configuring", async () => {
  const { svc } = harness(); // no providers at all
  const { notification } = svc.enqueue(welcome({
    channels: ["email"], destinations: { email: "a@b.com" } }));
  const summary = await svc.processQueue();
  assert.deepEqual([summary.noProvider, summary.sent, summary.delivered], [1, 0, 0]);
  let d = svc.getNotification(notification.id).deliveries[0];
  assert.equal(d.status, "no_provider");
  assert.equal(d.providerMessageId, null);
  assert.equal(svc.requeueNoProvider(), 0); // still no provider: stays put
  svc.setProvider("email", okEmail());
  assert.equal(svc.requeueNoProvider(), 1);
  await svc.processQueue();
  d = svc.getNotification(notification.id).deliveries[0];
  assert.equal(d.status, "sent"); // accepted != delivered
  assert.equal(d.deliveredAt, null);
});

test("adapter without transport and bad provider response never report sent", async () => {
  const noTransport = harness({ providers: { email: createEmailProvider({}) } });
  const a = noTransport.svc.enqueue(welcome({ channels: ["email"], destinations: { email: "a@b.com" } }));
  await noTransport.svc.processQueue();
  assert.equal(noTransport.svc.getNotification(a.notification.id).deliveries[0].status, "no_provider");

  const bad = harness({ providers: { email: createEmailProvider({
    transport: async () => ({}) }) } }); // resolves but no providerMessageId
  const b = bad.svc.enqueue(welcome({ channels: ["email"], destinations: { email: "a@b.com" } }));
  const s = await bad.svc.processQueue();
  const d = bad.svc.getNotification(b.notification.id).deliveries[0];
  assert.equal(s.sent, 0);
  assert.equal(d.status, "queued"); // retryable, not sent
  assert.equal(d.providerMessageId, null);
});

test("delivered only via matching receipt; duplicate receipt idempotent; bounce works", async () => {
  const { svc } = harness({ providers: { email: okEmail() } });
  const { notification } = svc.enqueue(welcome({
    channels: ["email"], destinations: { email: "a@b.com" } }));
  await svc.processQueue();
  const d = svc.getNotification(notification.id).deliveries[0];
  assert.throws(() => svc.recordReceipt({ deliveryId: d.id, providerMessageId: "wrong", status: "delivered" }),
    (e) => e.code === "RECEIPT_MISMATCH");
  const r = svc.recordReceipt({ deliveryId: d.id, providerMessageId: "ses-123", status: "delivered" });
  assert.equal(r.delivery.status, "delivered");
  assert.ok(r.delivery.deliveredAt);
  assert.equal(svc.recordReceipt({ deliveryId: d.id, providerMessageId: "ses-123", status: "delivered" }).duplicate, true);
  assert.throws(() => svc.recordReceipt({ deliveryId: d.id, providerMessageId: "ses-123", status: "bounced" }),
    (e) => e.code === "INVALID_RECEIPT");
});

test("sms + push adapters validate destinations and carry rendered variants", async () => {
  const seen = [];
  const { svc } = harness({ providers: {
    sms: createSmsProvider({ name: "sms-gw", transport: async (p) => { seen.push(p); return { providerMessageId: "sms-1" }; } }),
    push: createPushProvider({ name: "fcm", transport: async (p) => { seen.push(p); return { providerMessageId: "push-1" }; } }),
  } });
  svc.setPreferences("t1", "u1", { locale: "en" });
  const { notification } = svc.enqueue({
    tenantId: "t1", userId: "u1", templateId: "otp_code",
    vars: { name: "Midul", code: "123456", minutes: 5 },
    channels: ["sms", "push"],
    destinations: { sms: "+8801712345678", push: "device-token-abcdef" },
  });
  const s = await svc.processQueue();
  assert.equal(s.sent, 2);
  assert.match(seen[0].body, /123456/);
  assert.equal(seen[1].title, "Verification code");
  assert.equal(seen[1].data.notificationId, notification.id);

  const badDest = svc.enqueue(welcome({ channels: ["sms"], destinations: { sms: "01712345678" } }));
  await svc.processQueue();
  const d = svc.getNotification(badDest.notification.id).deliveries[0];
  assert.equal(d.status, "failed"); // not E.164: permanent, no retry burn
  assert.equal(d.attempts, 1);
});

test("missing destination is an honest immediate failure", async () => {
  const { svc } = harness({ providers: { email: okEmail() } });
  const { deliveries } = svc.enqueue(welcome({ channels: ["email"] }));
  assert.equal(deliveries[0].status, "failed");
  assert.equal(deliveries[0].reason, "missing_destination");
  assert.equal((await svc.processQueue()).considered, 0);
});

// ---- idempotency + dedupe ------------------------------------------------
test("idempotency: replay returns original, different payload conflicts", async () => {
  const { svc } = harness();
  const first = svc.enqueue(welcome({ idempotencyKey: "k1" }));
  const replay = svc.enqueue(welcome({ idempotencyKey: "k1" }));
  assert.equal(replay.duplicate, true);
  assert.equal(replay.notification.id, first.notification.id);
  assert.equal(svc.stats().notifications, 1);
  assert.throws(() => svc.enqueue(welcome({ idempotencyKey: "k1", vars: { name: "Other" } })),
    (e) => e.code === "IDEMPOTENCY_CONFLICT");
});

test("dedupe window suppresses repeats, then expires", () => {
  const { svc, advanceMs } = harness({ dedupeWindowMs: 60000 });
  const first = svc.enqueue(welcome({ dedupeKey: "resend-otp-u1" }));
  const again = svc.enqueue(welcome({ dedupeKey: "resend-otp-u1", idempotencyKey: "fresh" }));
  assert.equal(again.deduped, true);
  assert.equal(again.notification.id, first.notification.id);
  advanceMs(61000);
  const later = svc.enqueue(welcome({ dedupeKey: "resend-otp-u1" }));
  assert.equal(later.deduped, false);
  assert.notEqual(later.notification.id, first.notification.id);
});

// ---- preferences + quiet hours -------------------------------------------
test("channel/category opt-out suppresses visibly; security bypasses opt-out", async () => {
  const { svc } = harness({ providers: { email: okEmail() } });
  svc.setPreferences("t1", "u1", { channels: { email: false }, categories: { marketing: false } });
  const a = svc.enqueue(welcome({ channels: ["email", "in_app"], destinations: { email: "a@b.com" } }));
  assert.equal(a.deliveries.find((d) => d.channel === "email").status, "suppressed");
  assert.equal(a.deliveries.find((d) => d.channel === "email").reason, "channel_opt_out");
  const otp = svc.enqueue({ tenantId: "t1", userId: "u1", templateId: "otp_code",
    vars: { name: "M", code: "111111", minutes: 5 },
    channels: ["email"], destinations: { email: "a@b.com" } });
  assert.equal(otp.deliveries[0].status, "queued"); // security is critical
  await svc.processQueue();
  assert.equal(svc.getNotification(otp.notification.id).deliveries[0].status, "sent");
});

test("quiet hours wrap midnight, defer non-critical, security goes through", async () => {
  const q = { enabled: true, start: "22:00", end: "07:00", utcOffsetMinutes: 360 };
  assert.equal(isQuietTime(q, new Date("2026-12-20T17:00:00Z")), true);  // 23:00 Dhaka
  assert.equal(isQuietTime(q, new Date("2026-12-20T04:00:00Z")), false); // 10:00 Dhaka
  assert.equal(isQuietTime(q, new Date("2026-12-20T00:30:00Z")), true);  // 06:30 Dhaka
  assert.equal(quietHoursEnd(q, new Date("2026-12-20T17:00:00Z")).toISOString(),
    "2026-12-21T01:00:00.000Z"); // 07:00 Dhaka next day

  const { svc, setNow } = harness();
  svc.setPreferences("t1", "u1", { quietHours: q });
  setNow("2026-12-20T17:00:00Z"); // 23:00 Dhaka
  const reminder = svc.enqueue({ tenantId: "t1", userId: "u1", templateId: "learning_reminder",
    vars: { name: "M", lesson: "Math", minutes: 10 }, channels: ["in_app"] });
  assert.equal(reminder.deliveries[0].reason, "quiet_hours");
  assert.equal(reminder.deliveries[0].nextAttemptAt, "2026-12-21T01:00:00.000Z");
  assert.equal((await svc.processQueue()).considered, 0); // not due yet
  const otp = svc.enqueue({ tenantId: "t1", userId: "u1", templateId: "otp_code",
    vars: { name: "M", code: "222222", minutes: 5 }, channels: ["in_app"] });
  assert.equal(otp.deliveries[0].reason, null);
  await svc.processQueue();
  assert.equal(svc.getNotification(otp.notification.id).deliveries[0].status, "delivered");
  setNow("2026-12-21T01:00:00Z"); // quiet hours over
  await svc.processQueue();
  assert.equal(svc.getNotification(reminder.notification.id).deliveries[0].status, "delivered");
});

test("preference validation rejects bad locale, channel, quiet window", () => {
  assert.throws(() => validatePreferences({ locale: "fr" }), /locale/);
  assert.throws(() => validatePreferences({ channels: { fax: true } }), /unknown channels/);
  assert.throws(() => validatePreferences({ quietHours: { enabled: true, start: "22:00", end: "22:00" } }),
    /must differ/);
  assert.throws(() => validatePreferences({ quietHours: { start: "25:00" } }), /HH:MM/);
});

// ---- retry / backoff ------------------------------------------------------
test("backoff policy: exponential, capped, retryable classification", () => {
  const p = createRetryPolicy({ maxAttempts: 5, baseMs: 1000, factor: 2, maxMs: 10000 });
  const noJitter = () => 0.5;
  assert.deepEqual([1, 2, 3, 4, 5].map((a) => p.delayFor(a, noJitter)),
    [1000, 2000, 4000, 8000, 10000]);
  assert.equal(p.isRetryable({ statusCode: 503 }), true);
  assert.equal(p.isRetryable({ statusCode: 429 }), true);
  assert.equal(p.isRetryable({ statusCode: 400 }), false);
  assert.equal(p.isRetryable({ code: "ECONNRESET" }), true);
  assert.equal(p.isRetryable({ code: "INVALID_DESTINATION" }), false);
  assert.equal(p.isRetryable(new Error("mystery")), false);
});

test("retryable failure requeues with backoff, then succeeds", async () => {
  let calls = 0;
  const flaky = createEmailProvider({ transport: async () => {
    calls++;
    if (calls < 3) { const e = new Error("gateway down"); e.statusCode = 503; throw e; }
    return { providerMessageId: "ses-late" };
  } });
  const { svc, advanceMs } = harness({ providers: { email: flaky } });
  const { notification } = svc.enqueue(welcome({ channels: ["email"], destinations: { email: "a@b.com" } }));
  let s = await svc.processQueue();
  assert.equal(s.retried, 1);
  let d = svc.getNotification(notification.id).deliveries[0];
  assert.equal(d.status, "queued");
  assert.equal(d.nextAttemptAt, "2026-12-20T04:00:01.000Z"); // +1s backoff
  assert.equal((await svc.processQueue()).considered, 0); // not due yet
  advanceMs(1000);
  await svc.processQueue(); // second failure, +2s
  advanceMs(2000);
  s = await svc.processQueue();
  assert.equal(s.sent, 1);
  d = svc.getNotification(notification.id).deliveries[0];
  assert.deepEqual([d.status, d.attempts, d.providerMessageId], ["sent", 3, "ses-late"]);
  assert.equal(svc.stats().attempts, 3);
});

test("permanent failure and exhausted retries land in failed, never sent", async () => {
  const permanent = harness({ providers: { email: createEmailProvider({
    transport: async () => { const e = new Error("bad request"); e.statusCode = 400; throw e; } }) } });
  const a = permanent.svc.enqueue(welcome({ channels: ["email"], destinations: { email: "a@b.com" } }));
  await permanent.svc.processQueue();
  let d = permanent.svc.getNotification(a.notification.id).deliveries[0];
  assert.deepEqual([d.status, d.reason, d.attempts], ["failed", "permanent_failure", 1]);

  const alwaysDown = harness({
    retryPolicy: createRetryPolicy({ maxAttempts: 2, baseMs: 100 }),
    providers: { email: createEmailProvider({
      transport: async () => { const e = new Error("down"); e.statusCode = 500; throw e; } }) },
  });
  const b = alwaysDown.svc.enqueue(welcome({ channels: ["email"], destinations: { email: "a@b.com" } }));
  await alwaysDown.svc.processQueue();
  alwaysDown.advanceMs(1000);
  await alwaysDown.svc.processQueue();
  d = alwaysDown.svc.getNotification(b.notification.id).deliveries[0];
  assert.deepEqual([d.status, d.reason, d.attempts], ["failed", "attempts_exhausted", 2]);
});

test("provider timeout is retryable, not sent", async () => {
  const slow = createEmailProvider({ transport: () => new Promise(() => {}) });
  const { svc } = harness({ providers: { email: slow } });
  svc.providerTimeoutMs = 20;
  const { notification } = svc.enqueue(welcome({ channels: ["email"], destinations: { email: "a@b.com" } }));
  const s = await svc.processQueue();
  assert.equal(s.retried, 1);
  assert.equal(svc.getNotification(notification.id).deliveries[0].status, "queued");
});

// ---- kill-switch ----------------------------------------------------------
test("kill-switch holds queue honestly (global + per channel), resumes after release", async () => {
  const { svc } = harness({ providers: { email: okEmail() } });
  const a = svc.enqueue(welcome({ channels: ["in_app", "email"], destinations: { email: "a@b.com" } }));
  svc.setKillSwitch({ enabled: true });
  let s = await svc.processQueue();
  assert.deepEqual([s.skippedKillSwitch, s.sent, s.delivered], [2, 0, 0]);
  assert.ok(svc.getNotification(a.notification.id).deliveries.every((d) => d.status === "queued"));
  svc.setKillSwitch({ enabled: false });
  svc.setKillSwitch({ channel: "email", enabled: true });
  s = await svc.processQueue();
  assert.deepEqual([s.delivered, s.skippedKillSwitch], [1, 1]);
  svc.setKillSwitch({ channel: "email", enabled: false });
  s = await svc.processQueue();
  assert.equal(s.sent, 1);
  assert.throws(() => svc.setKillSwitch({ channel: "fax", enabled: true }), /unknown channel/);
});

// ---- queue behaviour ------------------------------------------------------
test("scheduled future work is not dispatched early; cancel rules", async () => {
  const { svc, advanceMs } = harness();
  const future = svc.enqueue(welcome({ scheduledFor: "2026-12-20T06:00:00Z" }));
  assert.equal((await svc.processQueue()).considered, 0);
  const cancelled = svc.cancel(future.notification.id);
  assert.equal(cancelled.deliveries[0].status, "cancelled");
  advanceMs(3 * 3600000);
  assert.equal((await svc.processQueue()).considered, 0);

  const done = svc.enqueue(welcome());
  await svc.processQueue();
  assert.throws(() => svc.cancel(done.notification.id), (e) => e.code === "NOT_CANCELLABLE");
});

test("priority ordering: higher priority dispatched first", async () => {
  const order = [];
  const email = createEmailProvider({ transport: async (p) => {
    order.push(p.subject); return { providerMessageId: `m-${order.length}` }; } });
  const { svc } = harness({ providers: { email } });
  svc.setPreferences("t1", "u1", { locale: "en" });
  svc.enqueue(welcome({ channels: ["email"], destinations: { email: "a@b.com" }, priority: 0 }));
  svc.enqueue({ tenantId: "t1", userId: "u1", templateId: "otp_code",
    vars: { name: "M", code: "333333", minutes: 5 },
    channels: ["email"], destinations: { email: "a@b.com" }, priority: 10 });
  await svc.processQueue();
  assert.match(order[0], /verification/i);
});

test("stats count deliveries by honest status", async () => {
  const { svc } = harness(); // no email provider
  svc.enqueue(welcome({ channels: ["in_app", "email"], destinations: { email: "a@b.com" } }));
  svc.enqueue(welcome({ channels: ["email"] })); // missing destination
  await svc.processQueue();
  const stats = svc.stats();
  assert.equal(stats.notifications, 2);
  assert.deepEqual(stats.byStatus, { delivered: 1, no_provider: 1, failed: 1 });
});

test("SEC-17: idempotency/dedupe scope is tenant+principal+operation, no cross-user replay/oracle/suppression", () => {
  const { svc } = harness();
  // System enqueue (no sender): principal is the recipient.
  const mine = svc.enqueue(welcome({ idempotencyKey: "sec17-key", dedupeKey: "sec17-dedupe" }));
  const replay = svc.enqueue(welcome({ idempotencyKey: "sec17-key" }));
  assert.equal(replay.duplicate, true);
  assert.equal(replay.notification.id, mine.notification.id);
  // Same key + same payload for another recipient: separate
  // notification, never a replay of u1's.
  const theirs = svc.enqueue(welcome({ userId: "u2", idempotencyKey: "sec17-key" }));
  assert.notEqual(theirs.notification.id, mine.notification.id);
  assert.equal(theirs.notification.userId, "u2");
  assert.equal(theirs.duplicate, false);
  // Same key + different payload for another recipient: no oracle.
  const other = svc.enqueue(welcome({ userId: "u3", idempotencyKey: "sec17-key", vars: { name: "Other" } }));
  assert.equal(other.duplicate, false);
  // Own conflicting reuse still conflicts.
  assert.throws(() => svc.enqueue(welcome({ idempotencyKey: "sec17-key", vars: { name: "Changed" } })),
    (e) => e.code === "IDEMPOTENCY_CONFLICT");
  // Dedupe key cannot suppress a different recipient's notification.
  const dedupedOther = svc.enqueue(welcome({ userId: "u2", dedupeKey: "sec17-dedupe" }));
  assert.equal(dedupedOther.deduped, false);
  assert.notEqual(dedupedOther.notification.id, mine.notification.id);
  // Same recipient + dedupe key inside the window still suppresses.
  const dedupedMine = svc.enqueue(welcome({ dedupeKey: "sec17-dedupe", idempotencyKey: "fresh-1" }));
  assert.equal(dedupedMine.deduped, true);
  assert.equal(dedupedMine.notification.id, mine.notification.id);

  // Named sender: principal is the sender account. Another sender
  // reusing the key to the same recipient gets their own
  // notification (no replay, no conflict oracle, no blocking).
  const sent = svc.enqueue(welcome({ senderId: "manager-1", idempotencyKey: "sec17-sent" }));
  const sentReplay = svc.enqueue(welcome({ senderId: "manager-1", idempotencyKey: "sec17-sent" }));
  assert.equal(sentReplay.duplicate, true);
  assert.equal(sentReplay.notification.id, sent.notification.id);
  const sentOther = svc.enqueue(welcome({ senderId: "manager-2",
    idempotencyKey: "sec17-sent", vars: { name: "Different" } }));
  assert.equal(sentOther.duplicate, false);
  assert.notEqual(sentOther.notification.id, sent.notification.id);
  assert.equal(sentOther.notification.senderId, "manager-2");
  assert.throws(() => svc.enqueue(welcome({ senderId: "manager-1",
    idempotencyKey: "sec17-sent", vars: { name: "Changed" } })),
    (e) => e.code === "IDEMPOTENCY_CONFLICT");
  // Separator forgery: crafted ids cannot alias another scope.
  const forged = svc.enqueue(welcome({ userId: 'u1","notification.enqueue","sec17-key',
    idempotencyKey: "x" }));
  assert.equal(forged.duplicate, false);
});
