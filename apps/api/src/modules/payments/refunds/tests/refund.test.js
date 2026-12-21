// Steps 121-125 refunds: counted QA + security probes.
// Fake provider/invoice/ledger/entitlement ports only — no real
// gateway, no money.
import { test } from "node:test";
import assert from "node:assert/strict";
import { RefundService } from "../service.js";
import { createRefundRoutes } from "../routes.js";
import { screenForRefund, screenForRefundList, screenForError } from "../screen.js";

const owner = { tenantId: "t1", accountId: "u1", role: "tenant_owner" };
const buyer = { tenantId: "t1", accountId: "u1", role: "buyer" };
const otherPayer = { tenantId: "t1", accountId: "u2", role: "buyer" };
const otherTenant = { tenantId: "t2", accountId: "u1", role: "tenant_owner" };
const admin = { tenantId: "t1", accountId: "admin1", role: "platform_admin" };
const admin2 = { tenantId: "t1", accountId: "admin2", role: "platform_admin" };
const staff = { tenantId: "t1", accountId: "s1", role: "staff" };

function harness({ provider, invoice, ledger = true, entitlement = true,
                   recordRefund = true } = {}) {
  const calls = { create: [], fetch: [], ledger: [], invoice: [], entitlement: [] };
  const inv = invoice ?? { id: "inv1", tenantId: "t1", payerId: "u1",
    status: "paid", amountPaidMinor: 50000, currency: "BDT",
    providerId: "gw", providerSessionId: "sess1" };
  const svc = new RefundService({
    invoicePort: {
      getPaidInvoice: async ({ invoiceId }) => (invoiceId === inv.id ? inv : null),
      ...(recordRefund ? { recordRefund: async (x) => { calls.invoice.push(x); } } : {}),
    },
    ledgerPort: ledger ? { postDoubleEntry: async (x) => { calls.ledger.push(x); } } : null,
    entitlementPort: entitlement
      ? { applyRefundEffect: async (x) => { calls.entitlement.push(x); } } : null,
  });
  if (provider !== null) {
    svc.registerProvider({ id: "gw", currencies: ["BDT"], adapter: provider ?? {
      createRefund: async (x) => { calls.create.push(x);
        return { providerRefundId: `pr-${calls.create.length}`, status: "pending" }; },
      fetchRefundStatus: async (x) => { calls.fetch.push(x);
        const r = [...svc.refunds.values()]
          .find((v) => v.providerRefundId === x.providerRefundId);
        return { providerRefundId: x.providerRefundId, status: "succeeded",
                 amountMinor: r.amountMinor, currency: "BDT", reference: "inv1" }; },
    }});
  }
  return { svc, calls, inv };
}
let seq = 0;
const req = (svc, extra = {}) => svc.requestRefund({ actor: buyer,
  invoiceId: "inv1", amountMinor: 20000, reason: "সেবা পাইনি",
  idempotencyKey: `key-${++seq}-refund`, ...extra });
const rejects = async (p, code) => assert.rejects(p, (e) => e.code === code);

/* ---- 122: main flow ---- */
test("full flow: request -> approve -> provider -> verify echo -> reversal+effects once -> completed", async () => {
  const { svc, calls } = harness();
  const { refund } = await req(svc);
  assert.equal(refund.status, "pending_approval");
  assert.equal(refund.paidAmountMinor, 50000);
  const approved = await svc.approveRefund({ actor: admin, refundId: refund.id });
  assert.equal(approved.refund.status, "provider_pending");
  assert.equal(calls.create[0].amountMinor, 20000);
  assert.equal(calls.create[0].idempotencyKey, `refund:${refund.id}`);
  const done = await svc.verifyRefund({ actor: admin, refundId: refund.id });
  assert.equal(done.refund.status, "completed");
  assert.equal(done.refund.fullyRefunded, false);
  assert.equal(calls.ledger.length, 1);
  assert.deepEqual(calls.ledger[0].entries.map((e) => [e.account, e.direction]),
    [["invoice_receivable", "debit"], ["provider_clearing", "credit"]]);
  assert.equal(calls.invoice.length, 1);
  assert.equal(calls.entitlement.length, 1);
  const again = await svc.verifyRefund({ actor: admin, refundId: refund.id });
  assert.equal(again.deduplicated, true);
  assert.equal(calls.ledger.length, 1);
});
test("partial then remaining full: ceiling sums counting refunds; fullyRefunded at paid total", async () => {
  const { svc } = harness();
  const a = (await req(svc, { amountMinor: 20000 })).refund;
  await svc.approveRefund({ actor: admin, refundId: a.id });
  await svc.verifyRefund({ actor: admin, refundId: a.id });
  const b = (await req(svc, { amountMinor: 30000 })).refund;
  await svc.approveRefund({ actor: admin, refundId: b.id });
  const done = await svc.verifyRefund({ actor: admin, refundId: b.id });
  assert.equal(done.refund.status, "completed");
  assert.equal(done.refund.fullyRefunded, true);
  assert.equal(done.refund.refundedTotalMinor, 50000);
  await rejects(req(svc, { amountMinor: 1 }), "REFUND_EXCEEDS_PAID");
});
test("provider succeeded claim at dispatch is not completed until verify", async () => {
  const { svc, calls } = harness({ provider: {
    createRefund: async () => ({ providerRefundId: "pr1", status: "succeeded" }),
    fetchRefundStatus: async () => ({ providerRefundId: "pr1", status: "pending" }),
  }});
  const { refund } = await req(svc);
  const approved = await svc.approveRefund({ actor: admin, refundId: refund.id });
  assert.equal(approved.refund.status, "awaiting_verification");
  assert.equal(calls.ledger.length, 0);
  const v = await svc.verifyRefund({ actor: admin, refundId: refund.id });
  assert.equal(v.refund.status, "quarantined"); // pending after success claim
});
test("no provider: approved waits honestly, later registration + approve retry dispatches", async () => {
  const { svc, calls } = harness({ provider: null });
  const { refund } = await req(svc);
  const approved = await svc.approveRefund({ actor: admin, refundId: refund.id });
  assert.equal(approved.refund.status, "approved_awaiting_provider");
  assert.equal(approved.refund.lastErrorCategory, "provider_not_configured");
  assert.equal(screenForRefund(approved.refund).state, "not_configured");
  svc.registerProvider({ id: "gw", currencies: ["BDT"], adapter: {
    createRefund: async (x) => { calls.create.push(x);
      return { providerRefundId: "pr1", status: "pending" }; },
  }});
  const retried = await svc.approveRefund({ actor: admin2, refundId: refund.id });
  assert.equal(retried.refund.status, "provider_pending");
  assert.equal(calls.create.length, 1);
  assert.equal(retried.refund.approvals.length, 1); // no second approval needed
});
test("reject with reason frees the ceiling; reject without reason refused", async () => {
  const { svc } = harness();
  const { refund } = await req(svc, { amountMinor: 50000 });
  await rejects(svc.rejectRefund({ actor: admin, refundId: refund.id, reason: " " }),
    "REASON_REQUIRED");
  const rejected = await svc.rejectRefund(
    { actor: admin, refundId: refund.id, reason: "নীতি অনুযায়ী নয়" });
  assert.equal(rejected.refund.status, "rejected");
  const again = await req(svc, { amountMinor: 50000 });
  assert.equal(again.refund.status, "pending_approval");
});

/* ---- 123: screen/API ---- */
test("routes: request 201/replay 200, list, approve; body actor/paid fields ignored", async () => {
  const { svc } = harness();
  const handle = createRefundRoutes(svc);
  const body = { amountMinor: 10000, reason: "কারণ", idempotencyKey: "route-key-1",
    actor: { accountId: "evil", role: "platform_admin" },
    amountPaidMinor: 1, currency: "USD", tenantId: "t9" };
  const created = await handle({ method: "POST", actor: buyer, body,
    path: "/api/billing/invoices/inv1/refunds" });
  assert.equal(created.status, 201);
  assert.equal(created.body.refund.requesterId, "u1");
  assert.equal(created.body.refund.paidAmountMinor, 50000);
  assert.equal(created.body.refund.currency, "BDT");
  assert.equal(created.body.screen.state, "pending_approval");
  assert.ok(created.body.screen.labels.bn && created.body.screen.labels.en);
  const replay = await handle({ method: "POST", actor: buyer, body,
    path: "/api/billing/invoices/inv1/refunds" });
  assert.equal(replay.status, 200);
  assert.equal(replay.body.deduplicated, true);
  const list = await handle({ method: "GET", actor: buyer,
    path: "/api/billing/refunds", query: { locale: "en" } });
  assert.equal(list.body.refunds.length, 1);
  assert.equal(list.body.screen.items[0].label, "Awaiting approval");
  const approved = await handle({ method: "POST", actor: admin, body: {},
    path: `/api/admin/refunds/${created.body.refund.id}/approve` });
  assert.equal(approved.body.refund.status, "provider_pending");
  const unauth = await handle({ method: "GET", path: "/api/billing/refunds" });
  assert.equal(unauth.status, 401);
  const wrong = await handle({ method: "DELETE", actor: buyer,
    path: "/api/billing/refunds" });
  assert.equal(wrong.status, 405);
});
test("screen success only for completed; empty list and error screens honest", () => {
  for (const status of ["pending_approval", "pending_second_approval",
      "approved_awaiting_provider", "provider_pending", "awaiting_verification",
      "settlement_pending", "quarantined", "provider_error", "rejected"])
    assert.notEqual(screenForRefund({ status, amountMinor: 1, currency: "BDT",
      approvals: [] }).state, "completed", status);
  const done = screenForRefund({ status: "completed", amountMinor: 50000,
    currency: "BDT", approvals: [] }, "en");
  assert.equal(done.state, "completed");
  assert.ok(done.amount.includes("500"));
  assert.equal(done.minTouchTargetPx, 44);
  assert.equal(screenForRefundList([]).state, "empty");
  assert.equal(screenForError("PROVIDER_NOT_CONFIGURED").state, "not_configured");
  const second = screenForRefund({ status: "pending_second_approval",
    amountMinor: 1, currency: "BDT", approvals: [{ accountId: "admin1" }] },
    "bn", admin2);
  assert.equal(second.needsSecondApproval, true);
  assert.equal(second.canApprove, true);
});

/* ---- 124: edge cases ---- */
test("over-paid request and second partial over ceiling refused with counted details", async () => {
  const { svc } = harness();
  await rejects(req(svc, { amountMinor: 50001 }), "REFUND_EXCEEDS_PAID");
  await req(svc, { amountMinor: 40000 });
  await assert.rejects(req(svc, { amountMinor: 10001 }),
    (e) => e.code === "REFUND_EXCEEDS_PAID" &&
      e.details.alreadyRefundedMinor === 40000 &&
      e.details.paidAmountMinor === 50000);
  assert.equal(svc.counts().refunds, 1);
});
test("unpaid and void invoices cannot be refunded", async () => {
  for (const status of ["issued", "void", "draft"]) {
    const { svc } = harness({ invoice: { id: "inv1", tenantId: "t1",
      payerId: "u1", status, amountPaidMinor: 50000, currency: "BDT" } });
    await rejects(req(svc), "INVOICE_NOT_REFUNDABLE");
    assert.equal(svc.counts().refunds, 0);
  }
});
test("double submit replay, conflict, and concurrent requests respect ceiling once", async () => {
  const { svc } = harness();
  const key = "double-key-1";
  const a = await req(svc, { idempotencyKey: key });
  const b = await req(svc, { idempotencyKey: key });
  assert.equal(b.deduplicated, true);
  assert.equal(b.refund.id, a.refund.id);
  await rejects(req(svc, { idempotencyKey: key, amountMinor: 1 }),
    "IDEMPOTENCY_CONFLICT");
  const results = await Promise.allSettled([
    req(svc, { amountMinor: 20000 }), req(svc, { amountMinor: 20000 })]);
  // 20000 already counting; only one more 20000 fits under 50000.
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(results.filter((r) => r.status === "rejected").length, 1);
});
test("refund lines must sum to amount; valid lines stored", async () => {
  const { svc } = harness();
  await rejects(req(svc, { lines: [{ lineId: "l1", amountMinor: 1 }] }),
    "VALIDATION_FAILED");
  await rejects(req(svc, { lines: [{ lineId: "l1", amountMinor: 10000 },
    { lineId: "l1", amountMinor: 10000 }] }), "VALIDATION_FAILED");
  const ok = await req(svc, { lines: [{ lineId: "l1", amountMinor: 12000 },
    { lineId: "l2", amountMinor: 8000 }] });
  assert.equal(ok.refund.lines.length, 2);
});
test("provider rejection frees ceiling; provider throw holds it and retries same key", async () => {
  let mode = "reject";
  const seenKeys = [];
  const { svc } = harness({ provider: {
    createRefund: async (x) => { seenKeys.push(x.idempotencyKey);
      if (mode === "throw") throw new Error("down");
      return { providerRefundId: `pr-${seenKeys.length}`,
               status: mode === "reject" ? "rejected" : "pending" }; },
  }});
  const a = (await req(svc, { amountMinor: 50000 })).refund;
  const approved = await svc.approveRefund({ actor: admin, refundId: a.id });
  assert.equal(approved.refund.status, "provider_rejected");
  mode = "throw";
  const b = (await req(svc, { amountMinor: 50000 })).refund;
  await rejects(svc.approveRefund({ actor: admin, refundId: b.id }),
    "PROVIDER_UNAVAILABLE");
  assert.equal(svc.getRefund({ actor: admin, refundId: b.id }).status, "provider_error");
  await rejects(req(svc, { amountMinor: 1 }), "REFUND_EXCEEDS_PAID");
  mode = "pending";
  const retried = await svc.approveRefund({ actor: admin, refundId: b.id });
  assert.equal(retried.refund.status, "provider_pending");
  assert.equal(seenKeys[1], seenKeys[2]); // same refund:{id} key
});
test("verify echo mismatch quarantines, exact echo later settles; missing echo pending", async () => {
  let obs = { providerRefundId: "pr1", status: "succeeded",
              amountMinor: 1, currency: "BDT", reference: "inv1" };
  const { svc, calls } = harness({ provider: {
    createRefund: async () => ({ providerRefundId: "pr1", status: "pending" }),
    fetchRefundStatus: async () => obs,
  }});
  const { refund } = await req(svc);
  await svc.approveRefund({ actor: admin, refundId: refund.id });
  const q = await svc.verifyRefund({ actor: admin, refundId: refund.id });
  assert.equal(q.refund.status, "quarantined");
  assert.equal(q.refund.mismatchCategory, "amount");
  assert.equal(calls.ledger.length, 0);
  obs = { providerRefundId: "pr1", status: "succeeded" };
  const p = await svc.verifyRefund({ actor: admin, refundId: refund.id });
  assert.equal(p.refund.status, "quarantined"); // stays held, not completed
  obs = { providerRefundId: "pr1", status: "succeeded",
          amountMinor: 20000, currency: "BDT", reference: "inv1" };
  const done = await svc.verifyRefund({ actor: admin, refundId: refund.id });
  assert.equal(done.refund.status, "completed");
});
test("no fetchRefundStatus: pending_verification, never completed; webhook event settles", async () => {
  const { svc } = harness({ provider: {
    createRefund: async () => ({ providerRefundId: "pr1", status: "succeeded" }),
  }});
  const { refund } = await req(svc);
  await svc.approveRefund({ actor: admin, refundId: refund.id });
  const v = await svc.verifyRefund({ actor: admin, refundId: refund.id });
  assert.equal(v.refund.status, "pending_verification");
  const done = await svc.applyProviderEvent({ refundId: refund.id,
    providerRefundId: "pr1", status: "succeeded", amountMinor: 20000,
    currency: "BDT", reference: "inv1" });
  assert.equal(done.refund.status, "completed");
});
test("settlement port missing/failing: settlement_pending, retry completes once", async () => {
  const missing = harness({ entitlement: false });
  const a = (await req(missing.svc)).refund;
  await missing.svc.approveRefund({ actor: admin, refundId: a.id });
  const held = await missing.svc.verifyRefund({ actor: admin, refundId: a.id });
  assert.equal(held.refund.status, "settlement_pending");
  assert.equal(held.refund.lastErrorCategory, "settlement_not_configured");
  assert.equal(missing.calls.ledger.length, 0);

  let failOnce = true;
  const { svc, calls } = harness();
  const orig = svc.entitlementPort.applyRefundEffect;
  svc.entitlementPort.applyRefundEffect = async (x) => {
    if (failOnce) { failOnce = false; throw new Error("down"); }
    return orig(x);
  };
  const b = (await req(svc)).refund;
  await svc.approveRefund({ actor: admin, refundId: b.id });
  await rejects(svc.verifyRefund({ actor: admin, refundId: b.id }),
    "SETTLEMENT_PENDING");
  const done = await svc.verifyRefund({ actor: admin, refundId: b.id });
  assert.equal(done.refund.status, "completed");
  assert.equal(calls.entitlement.length, 1);
  assert.ok(calls.ledger.every((c) => c.idempotencyKey === `refund:${b.id}:settlement`));
});
test("request rate limit brakes abuse", async () => {
  const { svc } = harness();
  for (let i = 0; i < 10; i++) {
    const r = (await req(svc, { amountMinor: 100 })).refund;
    await svc.rejectRefund({ actor: admin, refundId: r.id, reason: "না" });
  }
  await rejects(req(svc, { amountMinor: 100 }), "RATE_LIMITED");
});

/* ---- 125: security ---- */
test("self-approval needs second different admin; same admin twice does not count", async () => {
  const { svc, calls } = harness();
  const { refund } = await svc.requestRefund({ actor: admin, tenantId: "t1",
    invoiceId: "inv1", amountMinor: 10000, reason: "admin আবেদন",
    idempotencyKey: "admin-req-1" });
  const first = await svc.approveRefund({ actor: admin, refundId: refund.id });
  assert.equal(first.refund.status, "pending_second_approval");
  assert.equal(calls.create.length, 0);
  const dup = await svc.approveRefund({ actor: admin, refundId: refund.id });
  assert.equal(dup.deduplicated, true);
  assert.equal(dup.refund.status, "pending_second_approval");
  const second = await svc.approveRefund({ actor: admin2, refundId: refund.id });
  assert.equal(second.refund.status, "provider_pending");
  assert.equal(calls.create.length, 1);
});
test("other payer/tenant cannot request, read or list; oracle-free not-found", async () => {
  const { svc } = harness();
  await rejects(req(svc, { actor: otherPayer }), "INVOICE_NOT_FOUND");
  await rejects(req(svc, { actor: otherTenant }), "INVOICE_NOT_FOUND");
  const { refund } = await req(svc);
  assert.throws(() => svc.getRefund({ actor: otherPayer, refundId: refund.id }),
    (e) => e.code === "REFUND_NOT_FOUND");
  assert.equal(svc.listRefunds({ actor: otherTenant }).length, 0);
  assert.equal(svc.listRefunds({ actor: buyer }).length, 1);
  assert.equal(svc.listRefunds({ actor: admin }).length, 1);
});
test("role matrix: staff cannot request/approve, buyer cannot approve/verify", async () => {
  const { svc } = harness();
  await rejects(req(svc, { actor: staff }), "FORBIDDEN");
  const { refund } = await req(svc);
  await rejects(svc.approveRefund({ actor: buyer, refundId: refund.id }), "FORBIDDEN");
  await rejects(svc.rejectRefund({ actor: owner, refundId: refund.id, reason: "x" }),
    "FORBIDDEN");
  await svc.approveRefund({ actor: admin, refundId: refund.id });
  await rejects(svc.verifyRefund({ actor: buyer, refundId: refund.id }), "FORBIDDEN");
});
test("card/secret fields refused anywhere; secret registration refused and never echoed", async () => {
  const { svc } = harness();
  await rejects(req(svc, { cardNumber: "4111" }), "CARD_DATA_FORBIDDEN");
  await rejects(req(svc, { meta: [{ apiKey: "x" }] }), "SECRET_DATA_FORBIDDEN");
  assert.throws(() => svc.registerProvider({ id: "gw2", currencies: ["BDT"],
    apiKey: "shh", adapter: { createRefund: async () => {} } }),
    (e) => e.code === "INVALID_PROVIDER");
  const { refund } = await req(svc);
  await svc.approveRefund({ actor: admin, refundId: refund.id });
  const blob = JSON.stringify([svc.listProviders(),
    svc.getRefund({ actor: admin, refundId: refund.id }),
    svc.listEvents({ actor: admin, refundId: refund.id })]);
  assert.ok(!blob.includes("shh"));
});
test("concurrent approve dispatches provider exactly once", async () => {
  let createCalls = 0;
  const { svc } = harness({ provider: {
    createRefund: async () => { createCalls++;
      await new Promise((r) => setTimeout(r, 10));
      return { providerRefundId: "pr1", status: "pending" }; },
  }});
  const { refund } = await req(svc);
  const [a, b] = await Promise.all([
    svc.approveRefund({ actor: admin, refundId: refund.id }),
    svc.approveRefund({ actor: admin2, refundId: refund.id })]);
  assert.equal(createCalls, 1);
  assert.ok([a.refund.status, b.refund.status].includes("provider_pending"));
});
