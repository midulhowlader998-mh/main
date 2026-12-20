import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DIGITAL_CATEGORIES } from "../types.ts";

// Static migration proof: no live PostgreSQL exists in this workspace, so
// these tests pin the SQL to types.ts and the money rules instead of
// claiming a server applied it. Runner-level proof:
// packages/db/tests/apply-proof.test.js.

const up = readFileSync(new URL("../migrations/0001_earning.sql", import.meta.url), "utf8");
const down = readFileSync(new URL("../migrations/0001_earning.down.sql", import.meta.url), "utf8");
const tablesOf = (sql: string, verb: string) =>
  [...sql.matchAll(new RegExp(`${verb} TABLE (?:IF EXISTS )?([a-z_]+)`, "g"))].map((m) => m[1]);

test("migration shape: wrapper, prefix, down drops exactly what up creates", () => {
  for (const sql of [up, down]) {
    assert.match(sql, /\nBEGIN;\n/);
    assert.match(sql.trimEnd(), /COMMIT;$/);
    assert.doesNotMatch(sql, /CONCURRENTLY|CREATE EXTENSION/);
  }
  const created = tablesOf(up, "CREATE");
  assert.deepEqual(created, [
    "earning_listings", "earning_coupons", "earning_affiliate_accounts",
    "earning_orders", "earning_entitlements", "earning_payouts",
    "earning_ledger_entries", "earning_refunds", "earning_reviews",
  ]);
  assert.deepEqual(tablesOf(down, "DROP"), [...created].reverse());
  for (const m of up.matchAll(/REFERENCES ([a-z_]+)/g))
    assert.ok(created.includes(m[1]), `foreign reference to ${m[1]}`);
});

test("categories and statuses equal the code; digital-only, no floats", () => {
  for (const category of DIGITAL_CATEGORIES)
    assert.ok(up.includes(`'${category}'`), category);
  for (const status of ["draft", "in_review", "published", "rejected", "suspended", "archived"])
    assert.ok(up.includes(`'${status}'`), status);
  for (const status of ["pending_payment", "paid", "cancelled", "expired", "partially_refunded", "refunded"])
    assert.ok(up.includes(`'${status}'`), status);
  for (const type of ["sale_credit", "platform_fee", "affiliate_commission", "refund_debit", "payout_debit", "payout_reversal"])
    assert.ok(up.includes(`'${type}'`), type);
  assert.doesNotMatch(up, /^\s+\w+\s+(real|double precision|float)\b/mi);
  assert.doesNotMatch(up, /^\s+(shipping|stock|weight|dimensions)\w*\s+\w+/m);
});

test("money invariants are CHECKs, ledger is append-only, keys idempotent", () => {
  assert.match(up, /list_price_minor - discount_minor = total_minor/);
  assert.match(up, /platform_fee_minor \+ affiliate_minor \+ seller_minor = total_minor/);
  assert.match(up, /UNIQUE \(buyer_id, idempotency_key\)/);
  assert.match(up, /UNIQUE \(order_id, idempotency_key\)/);
  assert.match(up, /earning_orders_provider_ref_once/);
  assert.match(up, /provider_ref <> 'free'/);
  assert.match(up, /reserved_count \+ redeemed_count <= max_redemptions/);
  assert.match(up, /buyer_id <> seller_id/);
  assert.match(up, /earning_ledger_append_only/);
  assert.match(up, /NEW\.available_at > OLD\.available_at/);
  // Paid order / paid payout only with provider proof.
  assert.match(up, /status NOT IN \('paid','partially_refunded','refunded'\)/);
  assert.match(up, /status <> 'paid'\n\s+OR \(provider_ref IS NOT NULL AND paid_at IS NOT NULL/);
  assert.doesNotMatch(up, /ON DELETE CASCADE/);
});
