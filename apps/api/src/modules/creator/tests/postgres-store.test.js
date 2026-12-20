import { test } from "node:test";
import assert from "node:assert/strict";
// Real packages/db adapter over a recording fake pool: transaction
// framing and DbError wrapping are genuine, only the server is
// scripted. No live PostgreSQL is claimed.
import { createPostgresAdapter } from "../../../../../../packages/db/src/index.js";
import { PostgresCreatorStore } from "../postgres-store.js";

function fakeStore(script) {
  const calls = [];
  const queue = [...script];
  async function query(text, params = []) {
    calls.push({ sql: text, params });
    const maxPlaceholder = Math.max(0, ...[...text.matchAll(/\$(\d+)/g)].map((m) => Number(m[1])));
    assert.equal(params.length, maxPlaceholder,
      `placeholder count ${maxPlaceholder} != params ${params.length}: ${text}`);
    if (["BEGIN", "COMMIT", "ROLLBACK"].includes(text.trim())) {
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
  return { store: new PostgresCreatorStore(createPostgresAdapter({ pool })), calls, queue };
}

const AT = "2026-12-20T10:00:00.000Z";
const profile = {
  id: "creator_1", ownerId: "owner_1", handle: "midul-teaches",
  displayName: "Midul", bio: "শিক্ষক", categories: ["education"],
  languages: ["bn"], status: "active", payoutEligibility: "verified",
  payoutEligibilityRef: "kyc_1", payoutEligibilityReason: null,
  suspendedReason: null, closedReason: null,
  version: 3, createdAt: AT, updatedAt: AT,
};
const profileRow = {
  id: "creator_1", owner_id: "owner_1", handle: "midul-teaches",
  display_name: "Midul", bio: "শিক্ষক", categories: ["education"],
  languages: ["bn"], status: "active", payout_eligibility: "verified",
  payout_eligibility_ref: "kyc_1", payout_eligibility_reason: null,
  suspended_reason: null, closed_reason: null, version: 3,
  created_at: new Date(AT), updated_at: new Date(AT),
};
const earning = {
  id: "earning_1", profileId: "creator_1", sourceKind: "content-sale",
  sourceRef: "pay_1", contentId: "content_1", tierId: null,
  grossMinor: 10000, feeBps: 1000, feeMinor: 1000, netMinor: 9000,
  currency: "BDT", status: "available", availableAt: AT,
  reversedMinor: 0, allocatedMinor: 0, paidOutMinor: 0,
  settledCoverMinor: 0, reversals: [], occurredAt: AT,
  version: 2, createdAt: AT, updatedAt: AT,
};
const earningRow = {
  id: "earning_1", profile_id: "creator_1", source_kind: "content-sale",
  source_ref: "pay_1", content_id: "content_1", tier_id: null,
  gross_minor: "10000", fee_bps: 1000, fee_minor: "1000", net_minor: "9000",
  currency: "BDT", status: "available", available_at: new Date(AT),
  reversed_minor: "0", allocated_minor: "0", paid_out_minor: "0",
  settled_cover_minor: "0", reversals: [], occurred_at: new Date(AT),
  version: 2, created_at: new Date(AT), updated_at: new Date(AT),
};

test("constructor refuses a missing packages/db adapter", () => {
  assert.throws(() => new PostgresCreatorStore(null), TypeError);
  assert.throws(() => new PostgresCreatorStore({}), TypeError);
});

test("upsertProfile maps a taken handle to HANDLE_TAKEN", async () => {
  const taken = Object.assign(new Error("duplicate key"), {
    code: "23505", constraint: "creator_profiles_handle_key",
  });
  const { store } = fakeStore([
    { match: "INSERT INTO creator_profiles" },
    { match: "INSERT INTO creator_profiles", error: taken },
  ]);
  assert.deepEqual(await store.upsertProfile(profile), profile);
  await assert.rejects(store.upsertProfile({ ...profile, id: "creator_2" }),
    (err) => err.code === "HANDLE_TAKEN");
});

test("insertEarning replay returns original; disagreeing replay conflicts", async () => {
  const { store } = fakeStore([
    { match: "INSERT INTO creator_earnings", rows: [earningRow] },
    { match: "INSERT INTO creator_earnings", rows: [] },
    { match: "FROM creator_earnings WHERE source_ref", rows: [earningRow] },
    { match: "INSERT INTO creator_earnings", rows: [] },
    { match: "FROM creator_earnings WHERE source_ref", rows: [earningRow] },
  ]);
  assert.deepEqual(await store.insertEarning(earning),
    { ...earning, duplicate: false });
  assert.deepEqual(await store.insertEarning({ ...earning, id: "earning_9" }),
    { ...earning, duplicate: true }); // never double-credits
  await assert.rejects(
    store.insertEarning({ ...earning, grossMinor: 5 }),
    (err) => err.code === "CONFLICT");
});

test("upsertPayout syncs allocations atomically in one transaction", async () => {
  const payout = {
    id: "payout_1", profileId: "creator_1", methodId: "method_1",
    amountMinor: 9000, currency: "BDT", idempotencyKey: "payout-key-1",
    status: "requested",
    allocations: [{ earningId: "earning_1", amountMinor: 9000, status: "reserved" }],
    debitCoverMinor: 0, approvedBy: null, rejectedReason: null,
    cancelledBy: null, providerRef: null, processingStartedAt: null,
    confirmationRef: null, paidAt: null, failureReason: null,
    providerFailureRef: null, version: 1, createdAt: AT, updatedAt: AT,
  };
  const payoutRow = {
    id: "payout_1", profile_id: "creator_1", method_id: "method_1",
    amount_minor: "9000", currency: "BDT", idempotency_key: "payout-key-1",
    status: "requested", debit_cover_minor: "0", approved_by: null,
    rejected_reason: null, cancelled_by: null, provider_ref: null,
    processing_started_at: null, confirmation_ref: null, paid_at: null,
    failure_reason: null, provider_failure_ref: null, version: 1,
    created_at: new Date(AT), updated_at: new Date(AT),
  };
  const { store, calls } = fakeStore([
    { match: "INSERT INTO creator_payouts", rows: [payoutRow] },
    { match: "DELETE FROM creator_payout_allocations" },
    { match: "INSERT INTO creator_payout_allocations" },
  ]);
  assert.deepEqual(await store.upsertPayout(payout), payout);
  assert.equal(calls[0].sql, "BEGIN");
  assert.equal(calls.at(-1).sql, "COMMIT");
  const del = calls.find((c) => c.sql.includes("DELETE FROM creator_payout_allocations"));
  assert.deepEqual(del.params, ["payout_1", ["earning_1"]]);
});

test("hydrate: paid body stays gated, follower count and kill switch restored", async () => {
  const contentRow = {
    id: "content_1", profile_id: "creator_1", kind: "article",
    title: "গভীর পাঠ", summary: null, body_ref: null, body_text: "paid body",
    category: "education", languages: ["bn"], tags: [], access: "paid",
    price_minor: "10000", currency: "BDT", tier_id: null,
    delivery_mode: "digital", status: "published", review_status: "approved",
    review_reason: null, reviewed_by: "ops_1", rejected_at_version: null,
    takedown_reason: null, takedown_appeal: null, publish_at: null,
    published_at: new Date(AT), version: 2,
    created_at: new Date(AT), updated_at: new Date(AT),
  };
  const { store, queue } = fakeStore([
    { match: "FROM creator_profiles ORDER BY", rows: [profileRow] },
    { match: "FROM creator_tiers ORDER BY", rows: [] },
    { match: "FROM creator_contents ORDER BY", rows: [contentRow] },
    { match: "FROM creator_follows ORDER BY", rows: [
      { follower_id: "fan_1", profile_id: "creator_1", created_at: new Date(AT) },
    ] },
    { match: "FROM creator_earnings ORDER BY", rows: [earningRow] },
    { match: "FROM creator_payout_methods ORDER BY", rows: [] },
    { match: "FROM creator_payouts ORDER BY", rows: [] },
    { match: "FROM creator_payout_allocations ORDER BY", rows: [] },
    { match: "FROM creator_debits ORDER BY", rows: [] },
    { match: "FROM creator_audit_log ORDER BY", rows: [] },
    { match: "FROM creator_kill_switch ORDER BY",
      rows: [{ flag: "payouts", enabled: false }] },
  ]);
  const service = await store.hydrate();
  assert.equal(queue.length, 0);
  assert.equal(service.followerCount("creator_1"), 1);
  assert.equal(service.killSwitch.isEnabled("payouts"), false);
  // Stranger sees metadata only; the paid body never leaks.
  const stranger = service.getContent("content_1", { viewerId: "stranger_1" });
  assert.equal(JSON.stringify(stranger).includes("paid body"), false);
  const entitled = service.getContent("content_1",
    { viewerId: "buyer_1", entitlementRef: "pay_1" });
  assert.equal(entitled.bodyText, "paid body");
  // Balance derives from the restored earning row, per currency.
  assert.equal(service.balanceFor("creator_1").byCurrency.BDT.availableMinor, 9000);
});
