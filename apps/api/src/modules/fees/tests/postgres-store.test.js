import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
// Real packages/db adapter over a recording fake pool. No live
// PostgreSQL is claimed.
import { createPostgresAdapter } from "../../../../../../packages/db/src/index.js";
import { PostgresFeesStore } from "../postgres-store.js";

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
  return { store: new PostgresFeesStore(createPostgresAdapter({ pool })), calls, queue };
}

const AT = "2026-12-20T10:00:00.000Z";
const ITEMS = [{ code: "tuition", label: "Tuition", amountMinor: 500000, kind: "fee" }];

test("constructor refuses a missing packages/db adapter", () => {
  assert.throws(() => new PostgresFeesStore(null), TypeError);
  assert.throws(() => new PostgresFeesStore({}), TypeError);
});

test("upsertInvoice scopes RLS by tenant; BIGINT minor strings round-trip", async () => {
  const { store, calls } = fakeStore([
    { match: "INSERT INTO fees_invoices", rows: [{
      tenant_id: "school-1", id: "inv_1", payer_account_id: "student-1",
      fee_plan_id: null, period_label: "2026-12", currency: "BDT",
      items: ITEMS, total_minor: "500000", waiver_minor: "0",
      status: "issued", invoice_number: "FEE-000001", due_date: "2027-01-10",
      issued_at: new Date(AT), void_reason: null, created_by: "staff-1",
      created_at: new Date(AT), updated_at: new Date(AT) }] }]);
  const invoice = await store.upsertInvoice({
    id: "inv_1", tenantId: "school-1", payerAccountId: "student-1",
    feePlanId: null, periodLabel: "2026-12", currency: "BDT", items: ITEMS,
    totalMinor: 500000, waiverMinor: 0, status: "issued",
    invoiceNumber: "FEE-000001", dueDate: "2027-01-10", issuedAt: AT,
    voidReason: null, createdBy: "staff-1", createdAt: AT, updatedAt: AT });
  assert.equal(invoice.totalMinor, 500000);
  assert.equal(invoice.status, "issued"); // never a derived "paid"
  assert.deepEqual(calls[1].params, ["school-1"]);
});

test("collection cap trigger refusal maps to OVERPAYMENT", async () => {
  const err = Object.assign(new Error("collection exceeds payable amount"),
    { code: "P0001" });
  const { store } = fakeStore([
    { match: "INSERT INTO fees_collections", error: err }]);
  await assert.rejects(store.upsertCollection({
    id: "col_1", tenantId: "school-1", invoiceId: "inv_1",
    amountMinor: 600000, currency: "BDT", method: "cash", reference: "r1",
    status: "pending_verification", recordedBy: "staff-1",
    createdAt: AT, updatedAt: AT,
  }), (e) => e.code === "OVERPAYMENT");
});

test("claimIdempotency: duplicate replay, conflict on different payload", async () => {
  const claim = { tenantId: "school-1", principal: "account:student-1",
    operation: "createInvoice", key: "k1", fingerprint: "fp1",
    kind: "invoice", id: "inv_1" };
  const dup = fakeStore([
    { match: "INSERT INTO fees_idempotency_keys", rows: [] },
    { match: "SELECT fingerprint, entity_kind, entity_id", rows: [
      { fingerprint: "fp1", entity_kind: "invoice", entity_id: "inv_1" }] },
  ]);
  assert.deepEqual(await dup.store.claimIdempotency(claim),
    { duplicate: true, kind: "invoice", id: "inv_1" });
  const conflict = fakeStore([
    { match: "INSERT INTO fees_idempotency_keys", rows: [] },
    { match: "SELECT fingerprint, entity_kind, entity_id", rows: [
      { fingerprint: "other", entity_kind: "invoice", entity_id: "inv_1" }] },
  ]);
  await assert.rejects(conflict.store.claimIdempotency(claim),
    (e) => e.code === "IDEMPOTENCY_CONFLICT");
});

test("hydrate: paid only from settled proof, sequences never reissued", async () => {
  const { store, queue } = fakeStore([
    { match: "FROM fees_plans ORDER BY", rows: [] },
    { match: "FROM fees_invoices ORDER BY", rows: [{
      tenant_id: "school-1", id: "inv_1", payer_account_id: "student-1",
      fee_plan_id: null, period_label: "2026-12", currency: "BDT",
      items: ITEMS, total_minor: "500000", waiver_minor: "0",
      status: "issued", invoice_number: "FEE-000007", due_date: "2027-01-10",
      issued_at: new Date(AT), void_reason: null, created_by: "staff-1",
      created_at: new Date(AT), updated_at: new Date(AT) }] },
    { match: "FROM fees_collections ORDER BY", rows: [{
      tenant_id: "school-1", id: "col_1", invoice_id: "inv_1",
      amount_minor: "500000", currency: "BDT", method: "cash",
      reference: "r1", status: "settled", recorded_by: "staff-1",
      verified_by: "staff-2", verified_at: new Date(AT),
      receipt_number: "RCPT-000003", gateway_ref: null, mismatch: null,
      last_error: null, reject_reason: null, reversal: null,
      created_at: new Date(AT), updated_at: new Date(AT) }] },
    { match: "FROM fees_discounts ORDER BY", rows: [] },
    { match: "FROM fees_idempotency_keys ORDER BY", rows: [{
      tenant_id: "school-1", principal: "account:student-1",
      operation: "createInvoice", idempotency_key: "k1",
      fingerprint: "fp1", entity_kind: "invoice", entity_id: "inv_1" }] },
    { match: "FROM fees_audit_log ORDER BY", rows: [] },
    { match: "FROM fees_kill_switch_history", rows: [{
      flag: "collection", value: false, actor_id: "ops-1",
      reason: "incident", created_at: new Date(AT) }] },
  ]);
  const service = await store.hydrate({ serviceOptions: { now: () => AT } });
  assert.equal(queue.length, 0);
  const view = service.getInvoice({
    tenantId: "school-1",
    actor: { accountId: "staff-1", tenantId: "school-1", role: "accountant" },
    invoiceId: "inv_1" });
  assert.equal(view.status, "paid");
  assert.equal(view.settledMinor, 500000);
  assert.equal(service.invoiceSeq.get("school-1"), 7);
  assert.equal(service.receiptSeq.get("school-1"), 3);
  assert.equal(service.killSwitch.isEnabled("collection"), false);
  assert.equal(service.paymentVerifier, null); // no gateway invented
});

test("migration 0003 persists kill-switch history", () => {
  const up = readFileSync(new URL(
    "../migrations/0003_fees_pg_adapter.sql", import.meta.url), "utf8");
  const down = readFileSync(new URL(
    "../migrations/0003_fees_pg_adapter.down.sql", import.meta.url), "utf8");
  assert.match(up, /CREATE TABLE fees_kill_switch_history/);
  assert.match(down, /DROP TABLE IF EXISTS fees_kill_switch_history/);
});
