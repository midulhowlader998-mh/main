import test from "node:test";
import assert from "node:assert/strict";
import { NotificationService } from "../../modules/notifications/service.js";
import { createEmailProvider } from "../../modules/notifications/providers.js";
import {
  createMailHonestStateWiring, mailProofFromDescribe,
  redactedMailDescribe,
  MAIL_PLATFORM_PERMISSION, MAIL_TENANT_PERMISSION,
} from "../wiring-steps-0076-0080.js";

const mail = (svc, over = {}) => svc.enqueue({
  tenantId: "t1", userId: "u1", templateId: "otp_code",
  vars: { name: "Midul", code: "731905", minutes: 10 },
  channels: ["email"], destinations: { email: "midul@example.com" },
  ...over,
});
const emailId = (view) =>
  view.deliveries.find((d) => d.channel === "email").id;
const route = (routes, method, path) =>
  routes.find((r) => r.method === method && r.path === path);
const ctx = (over = {}) =>
  ({ accountId: null, tenantId: null, query: {}, params: {}, body: {}, ...over });

// Real-RBAC-shaped fake: records every (accountId, code, tenantId).
const fakeRbac = (grants) => {
  const calls = [];
  return {
    calls,
    can(accountId, code, { tenantId } = {}) {
      calls.push({ accountId, code, tenantId });
      return grants.some(([a, c, t]) =>
        a === accountId && c === code && t === tenantId);
    },
  };
};
const OPS = ["ops", MAIL_PLATFORM_PERMISSION, null];
const ADMIN_T1 = ["admin1", MAIL_TENANT_PERMISSION, "t1"];

test("route table: 5 routes, reads authenticated, actions platform-only", () => {
  const { routes } = createMailHonestStateWiring({
    notifications: new NotificationService(), rbac: fakeRbac([OPS]),
  });
  assert.deepEqual(routes.map((r) => `${r.method} ${r.path} ${r.permission}`), [
    "GET /api/v1/mail/status authenticated",
    "GET /api/v1/mail/outbox authenticated",
    "GET /api/v1/mail/outbox/:deliveryId authenticated",
    "POST /api/v1/mail/requeue-no-provider platform.system.configure",
    "POST /api/v1/mail/recover-stuck platform.system.configure",
  ]);
  assert.throws(() => createMailHonestStateWiring({}), TypeError);
  assert.throws(
    () => createMailHonestStateWiring({ notifications: {} }), TypeError);
});

test("anon 401 everywhere, member 403, no RBAC injected = default deny", async () => {
  const svc = new NotificationService();
  mail(svc);
  const { routes } = createMailHonestStateWiring({
    notifications: svc, rbac: fakeRbac([OPS, ADMIN_T1]),
  });
  for (const r of routes)
    await assert.rejects(r.handler(ctx()), (e) => e.status === 401, r.path);
  const member = ctx({ accountId: "member1", tenantId: "t1" });
  await assert.rejects(
    route(routes, "GET", "/api/v1/mail/outbox").handler(member),
    (e) => e.status === 403);
  // Coordinator forgot rbac: mounts, but nothing passes.
  const bare = createMailHonestStateWiring({ notifications: svc }).routes;
  await assert.rejects(
    route(bare, "GET", "/api/v1/mail/status")
      .handler(ctx({ accountId: "ops" })),
    (e) => e.status === 403);
  await assert.rejects(
    route(bare, "POST", "/api/v1/mail/requeue-no-provider")
      .handler(ctx({ accountId: "ops" })),
    (e) => e.status === 403);
});

test("no provider: status/outbox honest, masked, no OTP or full address", async () => {
  const svc = new NotificationService();
  const view = mail(svc);
  await svc.processQueue();
  const { routes } = createMailHonestStateWiring({
    notifications: svc, rbac: fakeRbac([OPS]),
  });
  const status = await route(routes, "GET", "/api/v1/mail/status")
    .handler(ctx({ accountId: "ops" }));
  assert.equal(status.body.provider.state, "not_configured");
  assert.equal(status.body.summary.byStatus.no_provider, 1);
  assert.equal(status.body.summary.byStatus.sent, 0);
  const outbox = await route(routes, "GET", "/api/v1/mail/outbox")
    .handler(ctx({ accountId: "ops" }));
  assert.equal(outbox.body.items.length, 1);
  assert.equal(outbox.body.items[0].displayState, "no_provider");
  assert.equal(outbox.body.items[0].recipient, "m***@example.com");
  assert.match(outbox.body.items[0].label, /পাঠানো হয়নি/);
  const wire = JSON.stringify([status.body, outbox.body]);
  assert.ok(!wire.includes("731905"), "OTP code leaked");
  assert.ok(!wire.includes("midul@example.com"), "full address leaked");
  const detail = await route(routes, "GET", "/api/v1/mail/outbox/:deliveryId")
    .handler(ctx({ accountId: "ops", params: { deliveryId: emailId(view) } }));
  assert.equal(detail.body.mail.displayState, "no_provider");
});

test("tenant admin: bound tenant only, RBAC checked with bound tenant, query/body cannot widen", async () => {
  const svc = new NotificationService();
  const mine = mail(svc);
  const theirs = mail(svc, {
    tenantId: "t2", userId: "u2",
    destinations: { email: "other@example.com" },
  });
  await svc.processQueue();
  const rbac = fakeRbac([ADMIN_T1]);
  const { routes } = createMailHonestStateWiring({ notifications: svc, rbac });
  const admin = ctx({
    accountId: "admin1", tenantId: "t1",
    query: { tenantId: "t2" }, body: { tenantId: "t2", accountId: "ops" },
  });
  const outbox = await route(routes, "GET", "/api/v1/mail/outbox")
    .handler(admin);
  assert.equal(outbox.body.scope, "tenant");
  assert.equal(outbox.body.total, 1);
  assert.equal(outbox.body.items[0].deliveryId, emailId(mine));
  // Platform code checked at null scope, tenant code at bound t1 only.
  assert.ok(rbac.calls.some((c) =>
    c.code === MAIL_PLATFORM_PERMISSION && c.tenantId === null));
  assert.ok(rbac.calls.some((c) =>
    c.code === MAIL_TENANT_PERMISSION && c.tenantId === "t1"));
  assert.ok(!rbac.calls.some((c) => c.tenantId === "t2"));
  await assert.rejects(
    route(routes, "GET", "/api/v1/mail/outbox/:deliveryId").handler(ctx({
      accountId: "admin1", tenantId: "t1",
      params: { deliveryId: emailId(theirs) },
    })),
    (e) => e.status === 404);
  // Tenant admin cannot run platform actions.
  for (const p of ["/api/v1/mail/requeue-no-provider",
                   "/api/v1/mail/recover-stuck"])
    await assert.rejects(
      route(routes, "POST", p)
        .handler(ctx({ accountId: "admin1", tenantId: "t1" })),
      (e) => e.status === 403, p);
});

test("revoked tenant membership strips the binding (403); platform unaffected", async () => {
  const svc = new NotificationService();
  mail(svc);
  const tenant = { membershipRole: async () => null };
  const { routes } = createMailHonestStateWiring({
    notifications: svc, rbac: fakeRbac([OPS, ADMIN_T1]), tenant,
  });
  await assert.rejects(
    route(routes, "GET", "/api/v1/mail/outbox")
      .handler(ctx({ accountId: "admin1", tenantId: "t1" })),
    (e) => e.status === 403);
  const ok = await route(routes, "GET", "/api/v1/mail/outbox")
    .handler(ctx({ accountId: "ops", tenantId: "t1" }));
  assert.equal(ok.body.scope, "platform");
  assert.equal(ok.body.total, 1);
});

test("requeue: no provider -> 503 and mail stays no_provider; provider -> queued, sent stays 0", async () => {
  const svc = new NotificationService();
  const view = mail(svc);
  await svc.processQueue();
  const { routes } = createMailHonestStateWiring({
    notifications: svc, rbac: fakeRbac([OPS]),
  });
  const requeue = route(routes, "POST", "/api/v1/mail/requeue-no-provider");
  await assert.rejects(requeue.handler(ctx({ accountId: "ops" })),
    (e) => e.status === 503 && e.code === "NO_PROVIDER");
  assert.equal(svc.store.deliveries.get(emailId(view)).status, "no_provider");
  svc.setProvider("email", createEmailProvider({
    name: "fake", transport: async () => ({ providerMessageId: "pm-1" }),
  }));
  const res = await requeue.handler(ctx({ accountId: "ops" }));
  assert.equal(res.body.requeued, 1);
  assert.equal(res.body.sent, 0);
  assert.equal(svc.store.deliveries.get(emailId(view)).status, "queued");
});

test("recover-stuck: platform only, small threshold 400, recovered is queued not sent", async () => {
  const svc = new NotificationService();
  const view = mail(svc);
  const d = svc.store.deliveries.get(emailId(view));
  d.status = "sending";
  d.updatedAt = new Date(Date.now() - 60 * 60 * 1000).toISOString();
  const { routes } = createMailHonestStateWiring({
    notifications: svc, rbac: fakeRbac([OPS]),
  });
  const recover = route(routes, "POST", "/api/v1/mail/recover-stuck");
  await assert.rejects(
    recover.handler(ctx({ accountId: "ops", body: { olderThanMs: 1000 } })),
    (e) => e.status === 400);
  assert.equal(d.status, "sending");
  const res = await recover.handler(ctx({ accountId: "ops" }));
  assert.equal(res.body.recovered, 1);
  assert.equal(res.body.sent, 0);
  assert.equal(d.status, "queued");
});

test("provider proof from serverMail bundle: unverified until real evidence, stale proof invalidated, describe redacted", async () => {
  const svc = new NotificationService({
    providers: { email: createEmailProvider({
      name: "fake", transport: async () => ({ providerMessageId: "pm-1" }) }) },
  });
  let describe = {
    state: "configured_unverified", provider: "resend",
    from: "noreply@example.com", host: "smtp.example.com",
    provenAt: null, provenBy: null, lastFailureAt: null,
  };
  const serverMail = { describe: () => describe };
  const { routes } = createMailHonestStateWiring({
    notifications: svc, rbac: fakeRbac([OPS]), serverMail,
  });
  const status = () => route(routes, "GET", "/api/v1/mail/status")
    .handler(ctx({ accountId: "ops" }));
  let res = await status();
  assert.equal(res.body.provider.state, "configured_unverified");
  assert.equal(res.body.provider.proof, null);
  assert.ok(!JSON.stringify(res.body).includes("noreply@example.com"));
  assert.ok(!JSON.stringify(res.body).includes("smtp.example.com"));
  describe = { ...describe, provenAt: "2026-12-21T00:00:00.000Z",
    provenBy: "send" };
  res = await status();
  assert.equal(res.body.provider.state, "proven");
  assert.deepEqual(res.body.provider.proof,
    { at: "2026-12-21T00:00:00.000Z", evidence: "provider_acceptance" });
  describe = { ...describe, lastFailureAt: "2026-12-21T01:00:00.000Z" };
  res = await status();
  assert.equal(res.body.provider.state, "configured_unverified");
  assert.equal(mailProofFromDescribe(
    { provenAt: "2026-12-21T00:00:00.000Z", provenBy: "verify" }).evidence,
    "smtp_verify");
  assert.equal(mailProofFromDescribe(
    { provenAt: "2026-12-21T00:00:00.000Z", provenBy: "config_saved" }),
    null);
  assert.deepEqual(redactedMailDescribe(
    { state: "configured_unverified", provider: "smtp", from: "x@y.z" }),
    { state: "configured_unverified", provider: "smtp" });
});

test("inconsistent sent row is shown unknown through the wiring, never sent", async () => {
  const svc = new NotificationService();
  const view = mail(svc);
  const d = svc.store.deliveries.get(emailId(view));
  d.status = "sent"; // no providerMessageId / sentAt: claim unsupported
  const { routes } = createMailHonestStateWiring({
    notifications: svc, rbac: fakeRbac([OPS]),
  });
  const outbox = await route(routes, "GET", "/api/v1/mail/outbox")
    .handler(ctx({ accountId: "ops" }));
  assert.equal(outbox.body.items[0].displayState, "unknown");
  assert.equal(outbox.body.items[0].inconsistent, true);
  assert.equal(outbox.body.summary.inconsistent, 1);
});
