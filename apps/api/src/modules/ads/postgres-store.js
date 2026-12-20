import { AdsError } from "./errors.js";
import { AdsService } from "./service.js";
import { KillSwitch } from "./kill-switch.js";

/**
 * PostgreSQL persistence for Ads over the packages/db adapter port.
 *
 * Host wiring (coordinator-owned):
 *   import { createPostgresAdapter } from ".../packages/db/src/index.js";
 *   const pg = new PostgresAdsStore(createPostgresAdapter({ env }));
 *   const service = await pg.hydrate({ serviceOptions }); // AdsService
 * Requires migration 0001 applied.
 *
 * Honest scope: AdsService is synchronous over in-memory Maps, so
 * this adapter is the durable layer beside it, NOT a drop-in store:
 * hydrate() loads a snapshot at boot and the write methods persist
 * each record in the exact shapes the service produces. Wiring every
 * service mutation through to these writes is host/coordinator work;
 * nothing here claims the live service is already database-backed,
 * no money is collected here (budgets are caps, spend is derived
 * from recorded billable events), and no live PostgreSQL has been
 * exercised by the tests (recording fake pool).
 *
 * Isolation: ads_* tables carry no tenant_id and no RLS in 0001
 * (advertisers are the isolation unit), so this adapter must only
 * run on the service connection. Events are append-only and
 * idempotent by client_event_id exactly like the service: same id +
 * same fingerprint returns the original as duplicateDelivery, same
 * id + different fingerprint is EVENT_ID_CONFLICT. viewer/ip are
 * SHA-256 hashes in the record shape; raw viewer/ip keys are
 * refused. Money is integer minor units, BIGINT in SQL (pg returns
 * strings), converted with safe-integer checks.
 *
 * Kill switch: ads_kill_switch stores current flag state only (no
 * history table in 0001), so hydrate restores flags with an empty
 * history -- stated, not hidden.
 */

const ADVERTISER_COLS =
  "id, owner_id, name, contact_email, status, suspended_reason, created_at, updated_at";
const CAMPAIGN_COLS =
  "id, advertiser_id, name, pricing_model, bid_minor, currency, " +
  "total_budget_minor, daily_budget_minor, starts_at, ends_at, targeting, " +
  "frequency_cap_per_day, status, submitted_at, reviewed_by, reviewed_at, " +
  "review_reason, suspended_from, completed_reason, created_at, updated_at";
const AD_COLS =
  "id, campaign_id, advertiser_id, headline, body, destination_url, status, " +
  "submitted_at, reviewed_by, reviewed_at, review_reason, created_at, updated_at";
const EVENT_COLS =
  "id, client_event_id, fingerprint, type, ad_id, campaign_id, " +
  "advertiser_id, status, invalid_reason, billable, cost_minor, currency, " +
  "context, impression_client_event_id, viewer_hash, ip_hash, recorded_at";

function iso(value) {
  if (value instanceof Date) return value.toISOString();
  return new Date(value).toISOString();
}
function isoOpt(value) {
  return value === null || value === undefined ? null : iso(value);
}
function bigint(value, field) {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isSafeInteger(n)) {
    throw new Error(`ads ${field} is not a safe integer: ${String(value)}`);
  }
  return n;
}
function bigintOpt(value, field) {
  return value === null || value === undefined ? null : bigint(value, field);
}

function toAdvertiser(r) {
  return {
    id: r.id, ownerId: r.owner_id, name: r.name,
    contactEmail: r.contact_email ?? null, status: r.status,
    suspendedReason: r.suspended_reason ?? null,
    createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
  };
}
function toCampaign(r) {
  return {
    id: r.id, advertiserId: r.advertiser_id, name: r.name,
    pricingModel: r.pricing_model, bidMinor: bigint(r.bid_minor, "bid_minor"),
    currency: r.currency,
    totalBudgetMinor: bigint(r.total_budget_minor, "total_budget_minor"),
    dailyBudgetMinor: bigintOpt(r.daily_budget_minor, "daily_budget_minor"),
    startsAt: isoOpt(r.starts_at), endsAt: isoOpt(r.ends_at),
    targeting: structuredClone(r.targeting),
    frequencyCapPerDay: r.frequency_cap_per_day ?? null,
    status: r.status, submittedAt: isoOpt(r.submitted_at),
    reviewedBy: r.reviewed_by ?? null, reviewedAt: isoOpt(r.reviewed_at),
    reviewReason: r.review_reason ?? null,
    suspendedFrom: r.suspended_from ?? null,
    completedReason: r.completed_reason ?? null,
    createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
  };
}
function toAd(r) {
  return {
    id: r.id, campaignId: r.campaign_id, advertiserId: r.advertiser_id,
    headline: r.headline, body: r.body ?? null,
    destinationUrl: r.destination_url, status: r.status,
    submittedAt: isoOpt(r.submitted_at),
    reviewedBy: r.reviewed_by ?? null, reviewedAt: isoOpt(r.reviewed_at),
    reviewReason: r.review_reason ?? null,
    createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
  };
}
function toEvent(r) {
  return {
    id: r.id, clientEventId: r.client_event_id, type: r.type,
    adId: r.ad_id, campaignId: r.campaign_id,
    advertiserId: r.advertiser_id, status: r.status,
    invalidReason: r.invalid_reason ?? null, billable: r.billable,
    costMinor: bigint(r.cost_minor, "cost_minor"), currency: r.currency,
    context: r.context ? structuredClone(r.context) : null,
    impressionEventId: r.impression_client_event_id ?? null,
    viewerHash: r.viewer_hash, ipHash: r.ip_hash ?? null,
    fingerprint: r.fingerprint, at: iso(r.recorded_at),
  };
}

function mapDbError(err) {
  if (err instanceof AdsError) return err;
  const cause = err?.cause ?? err;
  if (cause?.code === "23505") {
    return new AdsError("CONFLICT",
      `unique constraint violated (${String(cause.constraint ?? "unknown")}); re-read and retry`);
  }
  return null;
}

const placeholders = (n) =>
  Array.from({ length: n }, (_, i) => `$${i + 1}`).join(",");

export class PostgresAdsStore {
  constructor(db) {
    if (!db || typeof db.query !== "function" ||
        typeof db.transaction !== "function") {
      throw new TypeError(
        "PostgresAdsStore needs a packages/db adapter ({ query, transaction })");
    }
    this.db = db;
  }

  async #guard(fn) {
    try { return await fn(); }
    catch (err) { throw mapDbError(err) ?? err; }
  }

  async #upsert(table, cols, params) {
    const sets = cols.split(", ")
      .filter((col) => col !== "id" && col !== "created_at")
      .map((col) => `${col} = EXCLUDED.${col}`).join(", ");
    const { rows } = await this.db.query(
      `INSERT INTO ${table} (${cols}) VALUES (${placeholders(params.length)}) ` +
        `ON CONFLICT (id) DO UPDATE SET ${sets} RETURNING ${cols}`,
      params);
    return rows[0];
  }

  async upsertAdvertiser(advertiser) {
    return this.#guard(async () => toAdvertiser(await this.#upsert(
      "ads_advertisers", ADVERTISER_COLS,
      [advertiser.id, advertiser.ownerId, advertiser.name,
        advertiser.contactEmail ?? null, advertiser.status,
        advertiser.suspendedReason ?? null, advertiser.createdAt,
        advertiser.updatedAt])));
  }

  async upsertCampaign(campaign) {
    return this.#guard(async () => toCampaign(await this.#upsert(
      "ads_campaigns", CAMPAIGN_COLS,
      [campaign.id, campaign.advertiserId, campaign.name,
        campaign.pricingModel, campaign.bidMinor, campaign.currency,
        campaign.totalBudgetMinor, campaign.dailyBudgetMinor ?? null,
        campaign.startsAt ?? null, campaign.endsAt ?? null,
        JSON.stringify(campaign.targeting),
        campaign.frequencyCapPerDay ?? null, campaign.status,
        campaign.submittedAt ?? null, campaign.reviewedBy ?? null,
        campaign.reviewedAt ?? null, campaign.reviewReason ?? null,
        campaign.suspendedFrom ?? null, campaign.completedReason ?? null,
        campaign.createdAt, campaign.updatedAt])));
  }

  async upsertAd(ad) {
    return this.#guard(async () => toAd(await this.#upsert(
      "ads_ads", AD_COLS,
      [ad.id, ad.campaignId, ad.advertiserId, ad.headline, ad.body ?? null,
        ad.destinationUrl, ad.status, ad.submittedAt ?? null,
        ad.reviewedBy ?? null, ad.reviewedAt ?? null,
        ad.reviewReason ?? null, ad.createdAt, ad.updatedAt])));
  }

  /**
   * Append one recorded event (internal shape, hashes kept).
   * Idempotent by clientEventId + fingerprint, exactly like
   * recordEvent's redelivery rule.
   */
  async insertEvent(event) {
    for (const field of ["viewerKey", "ipKey", "viewerUserId"]) {
      if (field in event) {
        throw new AdsError("VALIDATION",
          `ads events persist hashes only; refusing raw field: ${field}`);
      }
    }
    return this.#guard(async () => {
      const inserted = await this.db.query(
        `INSERT INTO ads_events (${EVENT_COLS}) VALUES (${placeholders(17)}) ` +
          `ON CONFLICT (client_event_id) DO NOTHING RETURNING ${EVENT_COLS}`,
        [event.id, event.clientEventId, event.fingerprint, event.type,
          event.adId, event.campaignId, event.advertiserId, event.status,
          event.invalidReason ?? null, Boolean(event.billable),
          event.costMinor, event.currency,
          event.context ? JSON.stringify(event.context) : null,
          event.impressionEventId ?? null, event.viewerHash,
          event.ipHash ?? null, event.at]);
      if (inserted.rows.length) {
        return { ...toEvent(inserted.rows[0]), duplicateDelivery: false };
      }
      const { rows } = await this.db.query(
        `SELECT ${EVENT_COLS} FROM ads_events WHERE client_event_id = $1`,
        [event.clientEventId]);
      const existing = toEvent(rows[0]);
      if (existing.fingerprint !== event.fingerprint) {
        throw new AdsError("EVENT_ID_CONFLICT",
          "eventId already used with a different payload");
      }
      return { ...existing, duplicateDelivery: true };
    });
  }

  async insertAudit(entry) {
    return this.#guard(async () => {
      await this.db.query(
        "INSERT INTO ads_audit_log (id, actor_id, action, entity_kind, entity_id, detail, created_at) " +
          `VALUES (${placeholders(7)}) ON CONFLICT (id) DO NOTHING`,
        [entry.id, entry.actorId, entry.action, entry.entityKind,
          entry.entityId, JSON.stringify(entry.detail ?? {}), entry.at]);
    });
  }

  async setKillSwitchFlag(record) {
    return this.#guard(async () => {
      await this.db.query(
        "INSERT INTO ads_kill_switch (flag, enabled, changed_by, reason, changed_at) " +
          "VALUES ($1,$2,$3,$4,$5) ON CONFLICT (flag) DO UPDATE SET " +
          "enabled = EXCLUDED.enabled, changed_by = EXCLUDED.changed_by, " +
          "reason = EXCLUDED.reason, changed_at = EXCLUDED.changed_at",
        [record.flag, Boolean(record.value), record.by,
          record.reason ?? null, record.at]);
      return { ...record };
    });
  }

  // ---- snapshot / hydrate (service connection only; see header) ----

  async loadSnapshot() {
    return this.#guard(async () => {
      const advertisers = await this.db.query(
        `SELECT ${ADVERTISER_COLS} FROM ads_advertisers ORDER BY created_at, id`);
      const campaigns = await this.db.query(
        `SELECT ${CAMPAIGN_COLS} FROM ads_campaigns ORDER BY created_at, id`);
      const ads = await this.db.query(
        `SELECT ${AD_COLS} FROM ads_ads ORDER BY created_at, id`);
      const events = await this.db.query(
        `SELECT ${EVENT_COLS} FROM ads_events ORDER BY recorded_at, id`);
      const audit = await this.db.query(
        "SELECT id, actor_id, action, entity_kind, entity_id, detail, created_at " +
          "FROM ads_audit_log ORDER BY created_at, id");
      const killSwitch = await this.db.query(
        "SELECT flag, enabled FROM ads_kill_switch");
      return {
        advertisers: advertisers.rows.map(toAdvertiser),
        campaigns: campaigns.rows.map(toCampaign),
        ads: ads.rows.map(toAd),
        events: events.rows.map(toEvent),
        audit: audit.rows.map((r) => ({
          id: r.id, actorId: r.actor_id, action: r.action,
          entityKind: r.entity_kind, entityId: r.entity_id,
          detail: structuredClone(r.detail ?? {}), at: iso(r.created_at),
        })),
        killSwitchFlags: Object.fromEntries(
          killSwitch.rows.map((r) => [r.flag, r.enabled])),
      };
    });
  }

  async hydrate({ serviceOptions = {} } = {}) {
    const snapshot = await this.loadSnapshot();
    const killSwitch = serviceOptions.killSwitch ?? new KillSwitch();
    for (const [flag, value] of Object.entries(snapshot.killSwitchFlags)) {
      if (flag in killSwitch.flags) killSwitch.flags[flag] = value;
    }
    const service = new AdsService({ ...serviceOptions, killSwitch });
    for (const a of snapshot.advertisers) service.advertisers.set(a.id, a);
    for (const c of snapshot.campaigns) service.campaigns.set(c.id, c);
    for (const a of snapshot.ads) service.ads.set(a.id, a);
    service.events = snapshot.events;
    service.eventsByClientId = new Map(
      snapshot.events.map((e) => [e.clientEventId, e]));
    service.audit = snapshot.audit;
    return service;
  }
}

export function createPostgresAdsStore(db) {
  return new PostgresAdsStore(db);
}
