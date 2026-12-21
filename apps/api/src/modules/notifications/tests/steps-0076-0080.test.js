import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { NotificationService } from "../service.js";
import { createEmailProvider } from "../providers.js";
import {
  presentMailDelivery, mailUserNotice, presentProviderState,
  summarizeMailOutbox, recoverStuckSending, mailEvidenceProblems,
} from "../mail-status.js";
import { createMailRoutes } from "../mail-routes.js";

const mail = (svc, over = {}) => svc.enqueue({
  tenantId: "t1", userId: "u1", templateId: "otp_code",
  vars: { name: "Midul", code: "731905", minutes: 10 },
  channels: ["email"], destinations: { email: "midul@example.com" },
  ...over,
});
const emailDelivery = (svc, view) => view.deliveries.find((d) => d.channel === "email");
const route = (routes, method, path) =>
  routes.find((r) => r.method === method && r.path === path);
const platform = { accountId: "ops", tenantId: null, query: {}, params: {} };
const canPlatform = (id, code) => id === "ops" && code === "platform.system.configure";

test("no provider: mail is no_provider and every wording says NOT sent (bn+en)", async () => {
  const svc = new NotificationService();
  const view = mail(svc);
  const summary = await svc.processQueue();
  assert.equal(summary.noProvider, 1);
  assert.equal(summary.sent, 0);
  const d = svc.store.deliveries.get(emailDelivery(svc, view).id);
  assert.equal(d.status, "no_provider");
  for (const locale of ["bn", "en"]) {
    const notice = mailUserNotice(d, { locale });
    assert.equal(notice.sent, false);
    assert.equal(notice.delivered, false);
    assert.match(notice.message, locale === "bn" ? /পাঠানো হয়নি/ : /NOT sent/);
  }
  const row = presentMailDelivery(d, svc.store.notifications.get(d.notificationId));
  assert.equal(row.displayState, "no_provider");
  assert.equal(row.recipient, "m***@example.com");
  assert.equal(row.reason, "no_provider_configured");
});

test("provider acceptance is sent, never delivered; only a receipt delivers", async () => {
  const svc = new NotificationService({
    providers: { email: createEmailProvider({
      name: "fake", transport: async () => ({ providerMessageId: "pmid-abcdef1234" }) }) },
  });
  const view = mail(svc);
  await svc.processQueue();
  const d = svc.store.deliveries.get(emailDelivery(svc, view).id);
  assert.equal(d.status, "sent");
  let notice = mailUserNotice(d, { locale: "en" });
  assert.equal(notice.sent, true);
  assert.equal(notice.delivered, false);
  assert.match(notice.message, /not confirmed/);
  assert.throws(
    () => svc.recordReceipt({ deliveryId: d.id, providerMessageId: "wrong", status: "delivered" }),
    (e) => e.code === "RECEIPT_MISMATCH");
  assert.equal(mailUserNotice(d).delivered, false);
  svc.recordReceipt({ deliveryId: d.id, providerMessageId: "pmid-abcdef1234", status: "delivered" });
  notice = mailUserNotice(d, { locale: "en" });
  assert.equal(notice.delivered, true);
  const row = presentMailDelivery(d, null, { locale: "en" });
  assert.equal(row.providerMessageIdMasked, "…1234");
  assert.ok(!JSON.stringify(row).includes("pmid-abcdef1234"));
});

test("provider silence / bad response / rejection never become sent", async () => {
  const cases = [
    { transport: async () => { throw Object.assign(new Error("timed out"), { code: "ETIMEDOUT", retryable: true }); },
      status: "queued", errorClass: "provider_timeout" },
    { transport: async () => ({}), status: "queued", errorClass: "provider_bad_response" },
    { transport: async () => { throw Object.assign(new Error("550 rejected"), { retryable: false }); },
      status: "failed", errorClass: "provider_rejected" },
  ];
  for (const c of cases) {
    const svc = new NotificationService({
      providers: { email: createEmailProvider({ name: "fake", transport: c.transport }) } });
    const view = mail(svc);
    await svc.processQueue();
    const d = svc.store.deliveries.get(emailDelivery(svc, view).id);
    assert.equal(d.status, c.status);
    assert.equal(mailUserNotice(d).sent, false);
    assert.equal(presentMailDelivery(d).errorClass, c.errorClass);
  }
});

test("invalid recipient fails honestly with a reason, not a fake queue success", async () => {
  const svc = new NotificationService({
    providers: { email: createEmailProvider({
      name: "fake", transport: async () => ({ providerMessageId: "x1" }) }) } });
  const view = mail(svc, { destinations: { email: "not-an-email" } });
  await svc.processQueue();
  const d = svc.store.deliveries.get(emailDelivery(svc, view).id);
  assert.equal(d.status, "failed");
  assert.equal(mailUserNotice(d).sent, false);
  assert.equal(presentMailDelivery(d).errorClass, "invalid_destination");
});

test("inconsistent rows are downgraded to unknown, never repeated as sent/delivered", () => {
  const base = { id: "d1", notificationId: "n1", tenantId: "t1", channel: "email",
    destination: "a@example.com", attempts: 1, createdAt: "2026-12-21T00:00:00Z" };
  const bad = [
    { ...base, status: "sent", providerMessageId: null, sentAt: "2026-12-21T00:01:00Z" },
    { ...base, status: "sent", providerMessageId: "p1", sentAt: null },
    { ...base, status: "delivered", providerMessageId: "p1", deliveredAt: null },
    { ...base, status: "queued", sentAt: "2026-12-21T00:01:00Z" },
    { ...base, status: "mystery" },
  ];
  for (const d of bad) {
    assert.ok(mailEvidenceProblems(d).length > 0, d.status);
    const row = presentMailDelivery(d);
    assert.equal(row.displayState, "unknown");
    assert.equal(row.inconsistent, true);
    assert.equal(mailUserNotice(d).sent, false);
  }
});

test("provider state: configured is not proven; proof needs real evidence", () => {
  assert.equal(presentProviderState({}).state, "not_configured");
  assert.match(presentProviderState({}, { locale: "en" }).warnings[0], /no mail is being sent/i);
  const unverified = presentProviderState({ providerConfigured: true });
  assert.equal(unverified.state, "configured_unverified");
  assert.equal(unverified.proof, null);
  const fakeProof = presentProviderState({
    providerConfigured: true, proof: { at: "2026-12-21T00:00:00Z", evidence: "config_saved" } });
  assert.equal(fakeProof.state, "configured_unverified");
  const proven = presentProviderState({
    providerConfigured: true,
    proof: { at: "2026-12-21T00:00:00Z", evidence: "provider_acceptance" } });
  assert.equal(proven.state, "proven");
  const held = presentProviderState({ providerConfigured: true, killSwitch: true },
    { locale: "en" });
  assert.match(held.warnings.join(" "), /NOT been sent/);
});

test("summary zero-fills every status and counts backlog + oldest queued age", () => {
  const now = new Date("2026-12-21T01:00:00Z");
  const rows = [
    { status: "queued", createdAt: "2026-12-21T00:00:00Z" },
    { status: "no_provider", createdAt: "2026-12-21T00:30:00Z" },
    { status: "failed", createdAt: "2026-12-21T00:30:00Z" },
    { status: "sent", providerMessageId: null, createdAt: "2026-12-21T00:30:00Z" },
  ];
  const s = summarizeMailOutbox(rows, { now });
  assert.equal(s.total, 4);
  assert.equal(s.byStatus.delivered, 0);
  assert.equal(s.byStatus.queued, 1);
  assert.equal(s.backlog, 2);
  assert.equal(s.inconsistent, 1);
  assert.equal(s.oldestQueuedAgeSeconds, 3600);
  assert.equal(summarizeMailOutbox([], { now }).oldestQueuedAgeSeconds, null);
});

test("stuck sending recovers to queued only when old; fresh/other channels untouched", () => {
  const now = new Date("2026-12-21T01:00:00Z");
  const rows = [
    { channel: "email", status: "sending", updatedAt: "2026-12-21T00:00:00Z" },
    { channel: "email", status: "sending", updatedAt: "2026-12-21T00:59:00Z" },
    { channel: "sms", status: "sending", updatedAt: "2026-12-21T00:00:00Z" },
  ];
  assert.equal(recoverStuckSending(rows, { now }), 1);
  assert.equal(rows[0].status, "queued");
  assert.equal(rows[0].reason, "recovered_stuck_sending");
  assert.equal(rows[1].status, "sending");
  assert.equal(rows[2].status, "sending");
  assert.throws(() => recoverStuckSending(rows, { olderThanMs: 1000 }),
    (e) => e.code === "INVALID_REQUEST");
});

test("routes: auth, tenant isolation, no oracle, query cannot widen scope", async () => {
  const svc = new NotificationService();
  mail(svc);
  mail(svc, { tenantId: "t2", userId: "u2", destinations: { email: "other@example.com" } });
  await svc.processQueue();
  const can = (id, code) => canPlatform(id, code)
    || (id === "admin1" && code === "tenant.content.moderate");
  const routes = createMailRoutes(svc, { can });
  const outbox = route(routes, "GET", "/api/v1/mail/outbox");
  await assert.rejects(outbox.handler({ query: {}, params: {} }),
    (e) => e.status === 401);
  await assert.rejects(
    outbox.handler({ accountId: "member", tenantId: "t1", query: {}, params: {} }),
    (e) => e.status === 403);
  const tenantView = await outbox.handler({
    accountId: "admin1", tenantId: "t1",
    query: { tenantId: "t2" }, params: {} }); // widening attempt ignored
  assert.equal(tenantView.body.scope, "tenant");
  assert.equal(tenantView.body.total, 1);
  assert.equal(tenantView.body.items[0].tenantId, "t1");
  assert.equal(tenantView.body.summary.byStatus.no_provider, 1);
  const platformView = await outbox.handler({ ...platform, query: { tenantId: "t2" } });
  assert.equal(platformView.body.total, 1);
  assert.equal(platformView.body.items[0].tenantId, "t2");
  const detail = route(routes, "GET", "/api/v1/mail/outbox/:deliveryId");
  const t2id = platformView.body.items[0].deliveryId;
  await assert.rejects(detail.handler({
    accountId: "admin1", tenantId: "t1", query: {}, params: { deliveryId: t2id } }),
    (e) => e.status === 404);
  await assert.rejects(detail.handler({
    ...platform, params: { deliveryId: "missing" } }), (e) => e.status === 404);
});

test("routes: redaction — no OTP code, full address, body or raw error anywhere", async () => {
  const svc = new NotificationService();
  const view = mail(svc);
  await svc.processQueue();
  const d = svc.store.deliveries.get(emailDelivery(svc, view).id);
  d.lastError = "provider echoed secret-token-xyz for midul@example.com";
  const routes = createMailRoutes(svc, { can: canPlatform });
  for (const path of ["/api/v1/mail/status", "/api/v1/mail/outbox"]) {
    const res = await route(routes, "GET", path).handler({ ...platform });
    const json = JSON.stringify(res.body);
    assert.ok(!json.includes("731905"), path);
    assert.ok(!json.includes("midul@example.com"), path);
    assert.ok(!json.includes("secret-token-xyz"), path);
  }
  const detail = await route(routes, "GET", "/api/v1/mail/outbox/:deliveryId")
    .handler({ ...platform, params: { deliveryId: d.id } });
  assert.equal(detail.body.mail.errorClass, "unknown"); // honest unknown
  assert.ok(!JSON.stringify(detail.body).includes("731905"));
});

test("routes: validation, empty state, bn/en carry the same facts", async () => {
  const svc = new NotificationService();
  const routes = createMailRoutes(svc, { can: canPlatform });
  const outbox = route(routes, "GET", "/api/v1/mail/outbox");
  const bn = await outbox.handler({ ...platform, query: { locale: "bn" } });
  const en = await outbox.handler({ ...platform, query: { locale: "en" } });
  assert.equal(bn.body.total, 0);
  assert.match(bn.body.emptyMessage, /কোনো মেইল নেই/);
  assert.match(en.body.emptyMessage, /no mail/i);
  assert.deepEqual(bn.body.summary.byStatus, en.body.summary.byStatus);
  assert.equal(bn.body.provider.state, "not_configured");
  for (const query of [{ status: "delivered-ish" }, { locale: "fr" },
      { limit: "0" }, { limit: "101" }, { offset: "-1" }])
    await assert.rejects(outbox.handler({ ...platform, query }),
      (e) => e.status === 400, JSON.stringify(query));
});

test("routes: requeue without provider is 503 and mail stays no_provider; with provider it queues, not sends", async () => {
  const svc = new NotificationService();
  const view = mail(svc);
  await svc.processQueue();
  const routes = createMailRoutes(svc, { can: canPlatform });
  const requeue = route(routes, "POST", "/api/v1/mail/requeue-no-provider");
  await assert.rejects(requeue.handler({ ...platform }),
    (e) => e.status === 503 && e.code === "NO_PROVIDER");
  const d = svc.store.deliveries.get(emailDelivery(svc, view).id);
  assert.equal(d.status, "no_provider");
  await assert.rejects(requeue.handler({
    accountId: "admin1", tenantId: "t1", query: {}, params: {} }),
    (e) => e.status === 403);
  svc.setProvider("email", createEmailProvider({
    name: "fake", transport: async () => ({ providerMessageId: "pmid-9999" }) }));
  const res = await requeue.handler({ ...platform });
  assert.equal(res.body.requeued, 1);
  assert.equal(res.body.sent, 0);
  assert.equal(d.status, "queued"); // queued, still not sent
  await svc.processQueue();
  assert.equal(d.status, "sent");
});

test("routes: recover-stuck is platform-only and reports queued, not sent", async () => {
  const svc = new NotificationService();
  const view = mail(svc);
  const d = svc.store.deliveries.get(emailDelivery(svc, view).id);
  d.status = "sending";
  d.updatedAt = "2026-12-21T00:00:00Z";
  const routes = createMailRoutes(svc, {
    can: canPlatform, clock: () => new Date("2026-12-21T01:00:00Z") });
  const recover = route(routes, "POST", "/api/v1/mail/recover-stuck");
  await assert.rejects(recover.handler({
    accountId: "admin1", tenantId: "t1", query: {}, params: {}, body: {} }),
    (e) => e.status === 403);
  const res = await recover.handler({ ...platform, body: {} });
  assert.equal(res.body.recovered, 1);
  assert.equal(res.body.sent, 0);
  assert.equal(d.status, "queued");
});

test("migration 0005: security_invoker view, no secret columns, down drops it", async () => {
  const up = await readFile(new URL(
    "../migrations/0005_mail_outbox_view.sql", import.meta.url), "utf8");
  const down = await readFile(new URL(
    "../migrations/0005_mail_outbox_view.down.sql", import.meta.url), "utf8");
  assert.match(up, /security_invoker = true/);
  assert.match(up, /channel = 'email'/);
  const sql = up.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");
  for (const secret of ["n.vars", "n.rendered", "d.last_error"])
    assert.ok(!sql.includes(secret), secret);
  // destination / provider_message_id may only appear inside masking
  // expressions, never as bare selected columns.
  assert.ok(!/^\s*d\.(destination|provider_message_id),?\s*$/m.test(sql));
  assert.match(up, /recipient_masked/);
  assert.match(down, /DROP VIEW mail_outbox/);
});
