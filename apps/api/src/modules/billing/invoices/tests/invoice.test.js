import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { InvoiceService, createInvoiceRoutes, invoiceBadge,
         invoiceListScreen, invoiceDetailScreen } from "../index.js";

const owner = { tenantId: "t1", accountId: "owner1", role: "tenant_owner" };
const owner2 = { tenantId: "t2", accountId: "owner2", role: "tenant_owner" };
const accountant = { tenantId: "t1", accountId: "acc1", role: "accountant" };
const admin = { tenantId: "platform", accountId: "admin1", role: "platform_admin" };
const system = { tenantId: "platform", accountId: "system", role: "system" };
const member = { tenantId: "t1", accountId: "m1", role: "member" };

function harness(over = {}) {
  let clock = Date.parse("2026-12-21T00:00:00Z"); let seq = 0;
  const ledgerPosts = []; const checkouts = [];
  const s = new InvoiceService({
    now: () => clock, idGen: () => `inv-${++seq}`,
    priceBook: { resolve: async ({ ref }) => ({
      plan_pro: { description: "Pro plan", unitAmountMinor: 49_900, currency: "BDT" },
      seats: { description: "Extra seat", unitAmountMinor: 1_001, currency: "BDT" },
      free: { description: "Free", unitAmountMinor: 0, currency: "BDT" },
    }[ref] ?? null) },
    taxEngine: { rateBps: async () => 1500 }, // 15%
    ledger: { post: async (p) => { ledgerPosts.push(p); return { ok: true }; } },
    paymentGateway: { createCheckout: async (p) => {
      checkouts.push(p); return { checkoutRef: "chk-1", redirectUrl: "https://pay.example/x" }; } },
    ...over });
  return { s, ledgerPosts, checkouts, advance: (ms) => { clock += ms; } };
}
const draftInput = (over = {}) => ({ tenantId: "t1", subscriptionId: "sub1",
  subscriptionEventId: "evt1", lines: [{ ref: "plan_pro", quantity: 1 },
  { ref: "seats", quantity: 2 }], billing: { name: "Acme", email: "a@acme.example" },
  idempotencyKey: "create-1", ...over });
async function issued(h, over = {}) {
  const { invoice } = await h.s.createDraft(system, draftInput(over));
  const r = await h.s.issue(admin, invoice.id, { idempotencyKey: `issue-${invoice.id}` });
  return r.invoice;
}
const code = async (p) => { try { await p; return null; } catch (e) { return e.code; } };

// 49900 + 2*1001 = 51902 subtotal; tax 7485 + round(2002*.15=300.3)=300 => 7785; total 59687
test("happy path: subscription event -> draft -> issued -> checkout -> verified paid, ledger balanced", async () => {
  const h = harness();
  const { invoice: draft } = await h.s.createDraft(system, draftInput());
  assert.equal(draft.status, "draft"); assert.equal(draft.number, null);
  assert.equal(draft.subtotalMinor, 51_902); assert.equal(draft.taxMinor, 7_785);
  assert.equal(draft.totalMinor, 59_687);
  assert.equal(draft.lines[1].taxMinor, 300); // per-line tax separate
  const inv = (await h.s.issue(admin, draft.id, { idempotencyKey: "i1" })).invoice;
  assert.equal(inv.number, "INV-000001"); assert.equal(inv.status, "issued");
  const pay = await h.s.pay(owner, inv.id, { idempotencyKey: "p1" });
  assert.equal(pay.invoice.status, "issued"); // checkout alone never pays
  assert.equal(h.checkouts[0].amountMinor, 59_687); // server total to gateway
  const paid = await h.s.recordVerifiedPayment(system, { gatewayEventId: "gw1",
    invoiceId: inv.id, amountMinor: 59_687, currency: "BDT",
    gatewayRef: "ref1", signatureVerified: true });
  assert.equal(paid.invoice.status, "paid"); assert.equal(paid.invoice.amountPaidMinor, 59_687);
  for (const post of h.ledgerPosts) {
    const d = post.entries.reduce((a, e) => a + e.debitMinor, 0);
    const c = post.entries.reduce((a, e) => a + e.creditMinor, 0);
    assert.equal(d, c, post.kind);
  }
  assert.deepEqual(h.ledgerPosts.map((p) => p.kind), ["invoice_issued", "invoice_paid"]);
});

test("hand-entered amounts and unknown refs rejected; missing ports block honestly", async () => {
  const h = harness();
  assert.equal(await code(h.s.createDraft(system,
    draftInput({ lines: [{ ref: "plan_pro", quantity: 1, amountMinor: 1 }] }))),
    "HAND_ENTERED_AMOUNT");
  assert.equal(await code(h.s.createDraft(system,
    draftInput({ idempotencyKey: "c2", lines: [{ ref: "nope", quantity: 1 }] }))),
    "PRICE_NOT_FOUND");
  const bare = new InvoiceService({});
  assert.equal(await code(bare.createDraft(system, draftInput())), "DEPENDENCY_UNAVAILABLE");
  assert.equal(h.s.listInvoices(admin).items.length, 0); // nothing half-created
});

test("same subscription event: replay dedupes, different data conflicts; idempotency scope", async () => {
  const h = harness();
  const a = await h.s.createDraft(system, draftInput());
  const b = await h.s.createDraft(system, draftInput({ idempotencyKey: "create-2" }));
  assert.equal(b.deduplicated, true); assert.equal(b.invoice.id, a.invoice.id);
  assert.equal(await code(h.s.createDraft(system, draftInput({
    idempotencyKey: "create-3", lines: [{ ref: "plan_pro", quantity: 2 }] }))),
    "SUBSCRIPTION_EVENT_CONFLICT");
  const replay = await h.s.createDraft(system, draftInput());
  assert.equal(replay.deduplicated, true);
  assert.equal(await code(h.s.createDraft(system,
    draftInput({ subscriptionEventId: "evt9" }))), "IDEMPOTENCY_CONFLICT");
  assert.equal(await code(h.s.createDraft(system,
    draftInput({ idempotencyKey: undefined, subscriptionEventId: "evt8" }))),
    "IDEMPOTENCY_KEY_REQUIRED");
  assert.equal(h.s.listInvoices(admin).items.length, 1);
});

test("issued invoice immutable; draft lines replaceable with server recompute", async () => {
  const h = harness();
  const { invoice: draft } = await h.s.createDraft(system, draftInput());
  const replaced = await h.s.replaceDraftLines(admin, draft.id,
    { lines: [{ ref: "seats", quantity: 1 }], idempotencyKey: "r1" });
  assert.equal(replaced.invoice.totalMinor, 1_001 + 150); // 1001 + round(150.15)
  const inv = (await h.s.issue(admin, draft.id, { idempotencyKey: "i1" })).invoice;
  assert.equal(await code(h.s.replaceDraftLines(admin, inv.id,
    { lines: [{ ref: "seats", quantity: 9 }], idempotencyKey: "r2" })), "INVOICE_IMMUTABLE");
  assert.equal(h.s.getInvoice(owner, inv.id).totalMinor, 1_151);
});

test("void: unpaid voided with reversal + number kept; void/draft/paid pay attempts rejected", async () => {
  const h = harness();
  const inv = await issued(h);
  assert.equal(await code(h.s.pay(owner, inv.id, { idempotencyKey: "px", amountMinor: 1 })),
    "AMOUNT_MISMATCH"); // reduced amount never reaches gateway
  assert.equal(h.checkouts.length, 0);
  const v = await h.s.voidInvoice(admin, inv.id, { reason: "wrong plan", idempotencyKey: "v1" });
  assert.equal(v.invoice.status, "void"); assert.equal(v.invoice.number, "INV-000001");
  assert.equal(h.ledgerPosts.at(-1).kind, "invoice_voided");
  assert.equal(await code(h.s.pay(owner, inv.id, { idempotencyKey: "p2" })),
    "INVOICE_STATE_INVALID");
  const { invoice: draft } = await h.s.createDraft(system,
    draftInput({ subscriptionEventId: "evt2", idempotencyKey: "c2" }));
  assert.equal(await code(h.s.pay(owner, draft.id, { idempotencyKey: "p3" })),
    "INVOICE_STATE_INVALID");
  const inv2 = await issued(h, { subscriptionEventId: "evt3", idempotencyKey: "c3" });
  assert.equal(inv2.number, "INV-000002"); // sequence never reuses voided number
  await h.s.recordVerifiedPayment(system, { gatewayEventId: "gw9", invoiceId: inv2.id,
    amountMinor: inv2.totalMinor, currency: "BDT", gatewayRef: "r9", signatureVerified: true });
  assert.equal(await code(h.s.voidInvoice(admin, inv2.id,
    { reason: "oops", idempotencyKey: "v2" })), "INVOICE_STATE_INVALID"); // paid -> credit note
  assert.equal(await code(h.s.pay(owner, inv2.id, { idempotencyKey: "p4" })),
    "INVOICE_STATE_INVALID");
});

test("paid only from verified exact payment; replay dedupes, second event cannot double-pay", async () => {
  const h = harness();
  const inv = await issued(h);
  assert.equal(await code(h.s.recordVerifiedPayment(system, { gatewayEventId: "g1",
    invoiceId: inv.id, amountMinor: inv.totalMinor, currency: "BDT",
    gatewayRef: "r1", signatureVerified: false })), "PAYMENT_NOT_VERIFIED");
  assert.equal(await code(h.s.recordVerifiedPayment(system, { gatewayEventId: "g2",
    invoiceId: inv.id, amountMinor: inv.totalMinor - 1, currency: "BDT",
    gatewayRef: "r2", signatureVerified: true })), "AMOUNT_MISMATCH");
  assert.equal(h.s.getInvoice(owner, inv.id).status, "issued");
  const ok = { gatewayEventId: "g3", invoiceId: inv.id, amountMinor: inv.totalMinor,
    currency: "BDT", gatewayRef: "r3", signatureVerified: true };
  await h.s.recordVerifiedPayment(system, ok);
  const replay = await h.s.recordVerifiedPayment(system, ok);
  assert.equal(replay.deduplicated, true);
  assert.equal(await code(h.s.recordVerifiedPayment(system,
    { ...ok, gatewayEventId: "g4" })), "INVOICE_STATE_INVALID");
  assert.equal(h.ledgerPosts.filter((p) => p.kind === "invoice_paid").length, 1);
});

test("no gateway / ledger failure: honest block, state unchanged, retry completes", async () => {
  const noGw = harness({ paymentGateway: null });
  const inv = await issued(noGw);
  assert.equal(await code(noGw.s.pay(owner, inv.id, { idempotencyKey: "p1" })),
    "GATEWAY_UNAVAILABLE");
  assert.equal(noGw.s.getInvoice(owner, inv.id).status, "issued");

  let failLedger = true;
  const h = harness({ ledger: { post: async () => {
    if (failLedger) throw new Error("down"); return { ok: true }; } } });
  const { invoice: draft } = await h.s.createDraft(system, draftInput());
  assert.equal(await code(h.s.issue(admin, draft.id, { idempotencyKey: "i1" })),
    "DEPENDENCY_UNAVAILABLE");
  assert.equal(h.s.getInvoice(admin, draft.id).status, "draft");
  assert.equal(h.s.getInvoice(admin, draft.id).number, null); // no number burned
  failLedger = false;
  const inv2 = (await h.s.issue(admin, draft.id, { idempotencyKey: "i2" })).invoice;
  assert.equal(inv2.number, "INV-000001");
  failLedger = true;
  const evt = { gatewayEventId: "gw1", invoiceId: inv2.id, amountMinor: inv2.totalMinor,
    currency: "BDT", gatewayRef: "r1", signatureVerified: true };
  assert.equal(await code(h.s.recordVerifiedPayment(system, evt)), "DEPENDENCY_UNAVAILABLE");
  assert.equal(h.s.getInvoice(owner, inv2.id).status, "issued"); // event not consumed
  failLedger = false;
  assert.equal((await h.s.recordVerifiedPayment(system, evt)).invoice.status, "paid");
});

test("credit note: from original lines, capped per line, ledger reversal, original stays paid", async () => {
  const h = harness();
  const inv = await issued(h);
  await h.s.recordVerifiedPayment(system, { gatewayEventId: "gw1", invoiceId: inv.id,
    amountMinor: inv.totalMinor, currency: "BDT", gatewayRef: "r1", signatureVerified: true });
  const note = await h.s.createCreditNote(admin, inv.id,
    { lines: [{ lineIndex: 1, quantity: 1 }], reason: "seat removed", idempotencyKey: "cn1" });
  assert.equal(note.invoice.type, "credit_note"); assert.equal(note.invoice.number, "CN-000001");
  assert.equal(note.invoice.totalMinor, 1_001 + 150);
  assert.equal(h.ledgerPosts.at(-1).kind, "credit_note_issued");
  const after = h.s.getInvoice(owner, inv.id);
  assert.equal(after.status, "paid"); assert.equal(after.creditedMinor, 1_151);
  assert.equal(await code(h.s.createCreditNote(admin, inv.id,
    { lines: [{ lineIndex: 1, quantity: 2 }], reason: "too much", idempotencyKey: "cn2" })),
    "VALIDATION_FAILED"); // only 1 seat left uncredited
  assert.equal(await code(h.s.createCreditNote(admin, inv.id,
    { lines: [{ lineIndex: 0, quantity: 1, amountMinor: 1 }], reason: "hand amount",
      idempotencyKey: "cn3" })), "HAND_ENTERED_AMOUNT");
});

test("roles + tenant isolation: accountant read-only, admin cannot pay, cross-tenant 404", async () => {
  const h = harness();
  const inv = await issued(h);
  assert.equal(h.s.getInvoice(accountant, inv.id).number, "INV-000001");
  assert.equal(h.s.listInvoices(accountant).items.length, 1);
  assert.equal(await code(h.s.pay(accountant, inv.id, { idempotencyKey: "pa" })), "FORBIDDEN");
  assert.equal(await code(h.s.pay(admin, inv.id, { idempotencyKey: "pb" })), "FORBIDDEN");
  assert.equal(await code(h.s.voidInvoice(owner, inv.id,
    { reason: "mine", idempotencyKey: "v1" })), "FORBIDDEN");
  assert.equal(codeSync(() => h.s.getInvoice(member, inv.id)), "FORBIDDEN");
  // Cross-tenant by id and by guessed sequential number: same 404.
  assert.equal(codeSync(() => h.s.getInvoice(owner2, inv.id)), "INVOICE_NOT_FOUND");
  assert.equal(codeSync(() => h.s.getInvoice(owner2, "INV-000001")), "INVOICE_NOT_FOUND");
  assert.equal(await code(h.s.getPdf(owner2, inv.id)), "INVOICE_NOT_FOUND");
  assert.equal(h.s.listInvoices(owner2).items.length, 0);
  assert.equal(h.s.listInvoices(admin).items.length, 1); // platform oversight
  const view = h.s.getInvoice(owner, inv.id);
  assert.equal("gatewayRef" in view, false); assert.equal("checkoutRef" in view, false);
});
const codeSync = (fn) => { try { fn(); return null; } catch (e) { return e.code; } };

test("sequential-number probing is rate-limited", async () => {
  const h = harness({ probeLimit: 3 });
  await issued(h);
  for (let i = 1; i <= 3; i++)
    assert.equal(codeSync(() => h.s.getInvoice(owner2, `INV-00000${i}`)), "INVOICE_NOT_FOUND");
  assert.equal(codeSync(() => h.s.getInvoice(owner2, "INV-000004")), "RATE_LIMITED");
  h.advance(61_000);
  assert.equal(codeSync(() => h.s.getInvoice(owner2, "INV-000004")), "INVOICE_NOT_FOUND");
});

test("PDF: real bytes for issued, draft refused, renderer failure honest + retry", async () => {
  const h = harness();
  const { invoice: draft } = await h.s.createDraft(system, draftInput());
  assert.equal(await code(h.s.getPdf(owner, draft.id)), "INVOICE_STATE_INVALID");
  const inv = (await h.s.issue(admin, draft.id, { idempotencyKey: "i1" })).invoice;
  const pdf = await h.s.getPdf(accountant, inv.id);
  assert.equal(pdf.filename, "INV-000001.pdf");
  assert.equal(new TextDecoder().decode(pdf.bytes.slice(0, 5)), "%PDF-");
  assert.match(new TextDecoder().decode(pdf.bytes), /INV-000001/);
  let failOnce = true;
  const flaky = harness({ pdfRenderer: () => {
    if (failOnce) { failOnce = false; throw new Error("render died midway"); }
    return new TextEncoder().encode("%PDF-1.4 ok"); } });
  const inv2 = await issued(flaky);
  assert.equal(await code(flaky.s.getPdf(owner, inv2.id)), "PDF_FAILED");
  assert.equal(flaky.s.getInvoice(owner, inv2.id).status, "issued"); // unchanged
  assert.equal((await flaky.s.getPdf(owner, inv2.id)).filename, "INV-000001.pdf"); // retry
});

test("line-sum integrity tamper blocks issue/pay/pdf", async () => {
  const h = harness();
  const inv = await issued(h);
  h.s.invoices.get(inv.id).totalMinor -= 100; // simulate corrupted store
  assert.equal(await code(h.s.pay(owner, inv.id, { idempotencyKey: "p1" })),
    "INTEGRITY_MISMATCH");
  assert.equal(await code(h.s.getPdf(owner, inv.id)), "INTEGRITY_MISMATCH");
  assert.equal(h.checkouts.length, 0);
});

test("routes: four spec paths, session actor wins over body, bn/en errors", async () => {
  const h = harness();
  const inv = await issued(h);
  const handle = createInvoiceRoutes(h.s);
  const list = await handle({ method: "GET", path: "/billing/invoices", actor: owner });
  assert.equal(list.status, 200); assert.equal(list.body.items.length, 1);
  const detail = await handle({ method: "GET", path: `/billing/invoices/${inv.id}?locale=en`,
    actor: accountant, query: { locale: "en" } });
  assert.equal(detail.body.invoice.message, "Issued — payment due");
  const spoof = await handle({ method: "POST", path: `/billing/invoices/${inv.id}/pay`,
    actor: owner2, body: { tenantId: "t1", accountId: "owner1", role: "tenant_owner" },
    headers: { "idempotency-key": "spoof-1" } });
  assert.equal(spoof.status, 404); // body impersonation ignored
  const pay = await handle({ method: "POST", path: `/billing/invoices/${inv.id}/pay`,
    actor: owner, headers: { "idempotency-key": "pay-1" } });
  assert.equal(pay.status, 200); assert.equal(pay.body.invoice.status, "issued");
  const pdf = await handle({ method: "GET", path: `/billing/invoices/${inv.id}/pdf`, actor: owner });
  assert.equal(pdf.headers["content-type"], "application/pdf");
  assert.equal(new TextDecoder().decode(pdf.bodyBytes.slice(0, 5)), "%PDF-");
  assert.equal((await handle({ method: "GET", path: "/billing/invoices", actor: null })).status, 401);
  assert.equal((await handle({ method: "DELETE", path: `/billing/invoices/${inv.id}`,
    actor: admin })).status, 405);
});

test("screen model: badge/list/detail bn+en, empty/loading/error distinct, buttons by state", async () => {
  const h = harness();
  const inv = await issued(h);
  const view = h.s.getInvoice(owner, inv.id);
  assert.equal(invoiceBadge(view, "bn").label, "জারি করা — পরিশোধ বাকি");
  assert.equal(invoiceBadge(view, "en").label, "Issued — payment due");
  assert.equal(invoiceBadge({ status: "weird" }).state, "unknown");
  assert.equal(invoiceListScreen({ kind: "loading" }).kind, "loading");
  assert.equal(invoiceListScreen({ kind: "error" }).canRetry, true);
  assert.equal(invoiceListScreen({ kind: "ready", items: [] }).kind, "empty");
  const list = invoiceListScreen({ kind: "ready", items: [view] }, "en");
  assert.equal(list.rows[0].totalLabel, "BDT 596.87");
  assert.equal(list.rows[0].minTouchTargetPx, 44);
  const detail = invoiceDetailScreen(view, "bn");
  assert.equal(detail.payButton.visible, true);
  assert.equal(detail.pdfButton.visible, true);
  assert.equal(detail.totals.at(-1).value, "BDT 596.87");
  const accDetail = invoiceDetailScreen(h.s.getInvoice(accountant, inv.id));
  assert.equal(accDetail.payButton.visible, false); // read-only role
});

test("kill-switch and zero-total issue blocked; migration mirrors honesty rules", async () => {
  const off = harness({ enabled: false });
  assert.equal(await code(off.s.createDraft(system, draftInput())), "INVOICE_DISABLED");
  const h = harness();
  const { invoice: free } = await h.s.createDraft(system, draftInput({
    lines: [{ ref: "free", quantity: 1 }] }));
  assert.equal(await code(h.s.issue(admin, free.id, { idempotencyKey: "i1" })),
    "VALIDATION_FAILED");
  const sql = readFileSync(new URL("../migrations/0001_invoice.sql", import.meta.url), "utf8");
  for (const needle of ["billing_invoice_records", "billing_invoice_lines",
      "billing_invoice_events", "billing_invoice_ledger_entries",
      "UNIQUE (tenant_id, number)", "UNIQUE (tenant_id, subscription_event_id)",
      "subtotal_minor + tax_minor = total_minor", "FORCE ROW LEVEL SECURITY",
      "issued invoice is immutable", "append-only"])
    assert.ok(sql.includes(needle), needle);
});

test("concurrency: parallel issue/pay cannot double-post ledger or checkout; pay replay dedupes", async () => {
  const h = harness();
  const { invoice: draft } = await h.s.createDraft(system, draftInput());
  const issues = await Promise.allSettled([
    h.s.issue(admin, draft.id, { idempotencyKey: "i-a" }),
    h.s.issue(admin, draft.id, { idempotencyKey: "i-b" })]);
  assert.equal(issues.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(h.ledgerPosts.filter((p) => p.kind === "invoice_issued").length, 1);
  const pays = await Promise.all([
    h.s.pay(owner, draft.id, { idempotencyKey: "p-a" }),
    h.s.pay(owner, draft.id, { idempotencyKey: "p-a" })]);
  assert.equal(h.checkouts.length, 1);
  assert.equal(pays.filter((p) => p.deduplicated).length, 1);
  // Same payload, different key order in nested lines: replay, not conflict.
  const replay = await h.s.createDraft(system, draftInput({
    lines: [{ quantity: 1, ref: "plan_pro" }, { quantity: 2, ref: "seats" }] }));
  assert.equal(replay.deduplicated, true);
});

test("list pagination + status filter; credit-note PDF; audit trail recorded", async () => {
  const h = harness();
  const a = await issued(h);
  await issued(h, { subscriptionEventId: "evt2", idempotencyKey: "c2" });
  const page1 = h.s.listInvoices(owner, { limit: 1 });
  assert.equal(page1.items.length, 1); assert.ok(page1.nextCursor);
  const page2 = h.s.listInvoices(owner, { limit: 1, cursor: page1.nextCursor });
  assert.equal(page2.items.length, 1); assert.notEqual(page1.items[0].id, page2.items[0].id);
  assert.equal(h.s.listInvoices(owner, { status: "paid" }).items.length, 0);
  assert.equal(codeSync(() => h.s.listInvoices(owner, { status: "bogus" })), "VALIDATION_FAILED");
  await h.s.recordVerifiedPayment(system, { gatewayEventId: "gw1", invoiceId: a.id,
    amountMinor: a.totalMinor, currency: "BDT", gatewayRef: "r1", signatureVerified: true });
  const note = await h.s.createCreditNote(admin, a.id,
    { lines: [{ lineIndex: 0, quantity: 1 }], reason: "full plan credit", idempotencyKey: "cn1" });
  const pdf = await h.s.getPdf(owner, note.invoice.id);
  assert.match(new TextDecoder().decode(pdf.bytes), /CREDIT NOTE/);
  const actions = h.s.auditLog.map((e) => e.action);
  for (const expected of ["invoice.draft_created", "invoice.issued", "invoice.paid",
      "invoice.credit_note_issued", "invoice.pdf_downloaded"])
    assert.ok(actions.includes(expected), expected);
});
