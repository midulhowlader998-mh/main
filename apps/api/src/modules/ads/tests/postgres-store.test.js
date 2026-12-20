import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
// Real packages/db adapter over a recording fake pool. No live
// PostgreSQL is claimed.
import { createPostgresAdapter } from "../../../../../../packages/db/src/index.js";
import { PostgresAdsStore } from "../postgres-store.js";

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
  return { store: new PostgresAdsStore(createPostgresAdapter({ pool })), calls, queue };
}

const AT = "2026-12-20T10:00:00.000Z";
const hash = (s) => createHash("sha256").update(s).digest("hex");
const event = {
  id: "evt_1", clientEventId: "client-event-1", type: "click",
  adId: "ad_1", campaignId: "camp_1", advertiserId: "adv_1",
  status: "valid", invalidReason: null, billable: true, costMinor: 500,
  currency: "BDT", context: { category: "education" },
  impressionEventId: "client-imp-1", viewerHash: hash("viewer-key-1"),
  ipHash: null,
  fingerprint: hash(["click", "ad_1", hash("viewer-key-1"), "client-imp-1"].join("|")),
  at: AT,
};
const eventRow = {
  id: "evt_1", client_event_id: "client-event-1",
  fingerprint: event.fingerprint, type: "click", ad_id: "ad_1",
  campaign_id: "camp_1", advertiser_id: "adv_1", status: "valid",
  invalid_reason: null, billable: true, cost_minor: "500", currency: "BDT",
  context: { category: "education" }, impression_client_event_id: "client-imp-1",
  viewer_hash: event.viewerHash, ip_hash: null, recorded_at: new Date(AT),
};

test("constructor refuses a missing packages/db adapter", () => {
  assert.throws(() => new PostgresAdsStore(null), TypeError);
  assert.throws(() => new PostgresAdsStore({}), TypeError);
});

test("insertEvent idempotent by clientEventId+fingerprint; mismatch conflicts", async () => {
  const { store } = fakeStore([
    { match: "INSERT INTO ads_events", rows: [eventRow] },
    { match: "INSERT INTO ads_events", rows: [] },
    { match: "FROM ads_events WHERE client_event_id", rows: [eventRow] },
    { match: "INSERT INTO ads_events", rows: [] },
    { match: "FROM ads_events WHERE client_event_id",
      rows: [{ ...eventRow, fingerprint: hash("other") }] },
  ]);
  const first = await store.insertEvent(event);
  assert.equal(first.duplicateDelivery, false);
  assert.equal(first.costMinor, 500);
  assert.equal((await store.insertEvent(event)).duplicateDelivery, true);
  await assert.rejects(store.insertEvent(event),
    (err) => err.code === "EVENT_ID_CONFLICT");
});

test("raw viewer/ip keys are refused before any SQL", async () => {
  const { store, calls } = fakeStore([]);
  await assert.rejects(store.insertEvent({ ...event, viewerKey: "raw-user" }),
    (err) => err.code === "VALIDATION");
  assert.equal(calls.length, 0);
});

test("hydrate: spend derived from billable events, serving flag restored", async () => {
  const { store, queue } = fakeStore([
    { match: "FROM ads_advertisers ORDER BY", rows: [{
      id: "adv_1", owner_id: "owner-1", name: "Advertiser",
      contact_email: null, status: "active", suspended_reason: null,
      created_at: new Date(AT), updated_at: new Date(AT) }] },
    { match: "FROM ads_campaigns ORDER BY", rows: [{
      id: "camp_1", advertiser_id: "adv_1", name: "Campaign",
      pricing_model: "cpc", bid_minor: "500", currency: "BDT",
      total_budget_minor: "10000", daily_budget_minor: null,
      starts_at: null, ends_at: null,
      targeting: { categories: [], languages: [], ageBands: [] },
      frequency_cap_per_day: null, status: "active", submitted_at: null,
      reviewed_by: null, reviewed_at: null, review_reason: null,
      suspended_from: null, completed_reason: null,
      created_at: new Date(AT), updated_at: new Date(AT) }] },
    { match: "FROM ads_ads ORDER BY", rows: [{
      id: "ad_1", campaign_id: "camp_1", advertiser_id: "adv_1",
      headline: "Learn Bangla", body: null,
      destination_url: "https://example.com", status: "approved",
      submitted_at: null, reviewed_by: null, reviewed_at: null,
      review_reason: null, created_at: new Date(AT),
      updated_at: new Date(AT) }] },
    { match: "FROM ads_events ORDER BY", rows: [eventRow] },
    { match: "FROM ads_audit_log ORDER BY", rows: [] },
    { match: "FROM ads_kill_switch", rows: [{ flag: "serving", enabled: false }] },
  ]);
  const service = await store.hydrate({ serviceOptions: { now: () => AT } });
  assert.equal(queue.length, 0);
  const campaign = service.getCampaign("camp_1");
  assert.equal(campaign.spendMinor, 500);
  assert.equal(campaign.remainingMinor, 9500);
  // Serving killed: honest empty, never backfilled.
  assert.deepEqual(service.eligibleAds({ context: {} }),
    { servingEnabled: false, ads: [] });
  // Redelivery of the recorded event is still recognised after restart.
  const replay = service.recordEvent({
    eventId: "client-event-1", type: "click", adId: "ad_1",
    viewerKey: "viewer-key-1", impressionEventId: "client-imp-1",
  });
  assert.equal(replay.duplicateDelivery, true);
});
