import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
// Real packages/db adapter over a recording fake pool: transaction
// framing and DbError wrapping are genuine, only the server is
// scripted. No live PostgreSQL is claimed.
import { createPostgresAdapter } from "../../../../../../packages/db/src/index.js";
import { PostgresPortfolioStore } from "../postgres-store.js";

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
  return { store: new PostgresPortfolioStore(createPostgresAdapter({ pool })), calls, queue };
}

const AT = "2026-12-20T10:00:00.000Z";
const HASH = "a".repeat(64);
const snapshotContent = {
  slug: "midul-howlader", displayName: "Midul Howlader",
  headline: "শিক্ষা প্রযুক্তি নির্মাতা", bio: "x".repeat(50),
  locationText: null, avatarFileRef: null, links: [], theme: "minimal",
  sections: ["about", "projects", "cv", "skills", "contact"],
  contact: {}, // email not opted in: never public
  projects: [{
    slug: "ukeea", title: "UKEEA", summary: "Education SaaS",
    description: null, role: null, skills: ["javascript"], liveUrl: null,
    repoUrl: null, media: [], startDate: "2026-01-01", endDate: null,
    current: true, featured: true, provenance: "self_reported",
  }],
  cv: [], skills: [],
};
const portfolio = {
  id: "portfolio_1", ownerId: "owner_1", slug: "midul-howlader",
  displayName: "Midul Howlader", headline: "শিক্ষা প্রযুক্তি নির্মাতা",
  bio: "x".repeat(50), locationText: null, avatarFileRef: null,
  contactEmail: "private@example.com", contactPhone: null,
  showEmail: false, showPhone: false, links: [], theme: "minimal",
  sections: ["about", "projects", "cv", "skills", "contact"]
    .map((key) => ({ key, visible: true })),
  status: "published", version: 4, publishVersion: 1,
  publishedSnapshot: {
    publishVersion: 1, contentHash: HASH, publishedAt: AT,
    content: snapshotContent,
  },
  publishHistory: [{
    publishVersion: 1, contentHash: HASH, publishedAt: AT, by: "owner_1",
  }],
  firstPublishedAt: AT, publishedAt: AT, suspensionReason: null,
  createdAt: AT, updatedAt: AT,
};
const portfolioRow = {
  id: "portfolio_1", owner_id: "owner_1", slug: "midul-howlader",
  display_name: "Midul Howlader", headline: portfolio.headline,
  bio: portfolio.bio, location_text: null, avatar_file_ref: null,
  contact_email: "private@example.com", contact_phone: null,
  show_email: false, show_phone: false, links: [], theme: "minimal",
  sections: portfolio.sections, status: "published", publish_version: 1,
  first_published_at: new Date(AT), published_at: new Date(AT),
  suspension_reason: null, version: 4,
  created_at: new Date(AT), updated_at: new Date(AT),
};

test("constructor refuses a missing packages/db adapter", () => {
  assert.throws(() => new PostgresPortfolioStore(null), TypeError);
  assert.throws(() => new PostgresPortfolioStore({}), TypeError);
});

test("upsertPortfolio inserts the immutable snapshot row insert-only", async () => {
  const { store, calls } = fakeStore([
    { match: "INSERT INTO portfolios (" },
    { match: "INSERT INTO portfolio_publish_snapshots" },
  ]);
  assert.deepEqual(await store.upsertPortfolio(portfolio), portfolio);
  const snap = calls.find((c) => c.sql.includes("portfolio_publish_snapshots"));
  assert.match(snap.sql, /ON CONFLICT \(portfolio_id, publish_version\) DO NOTHING/);
  assert.equal(snap.params[4], "owner_1"); // publisher from publishHistory
  assert.equal(calls.at(-1).sql, "COMMIT");
});

test("upsertPortfolio maps a taken slug to SLUG_TAKEN", async () => {
  const taken = Object.assign(new Error("duplicate key"), {
    code: "23505", constraint: "portfolios_slug_key",
  });
  const { store } = fakeStore([
    { match: "INSERT INTO portfolios (", error: taken },
  ]);
  await assert.rejects(store.upsertPortfolio(portfolio),
    (err) => err.code === "SLUG_TAKEN");
});

test("hydrate: public site reads snapshot only, private contact stays out", async () => {
  const projectRow = {
    id: "project_1", portfolio_id: "portfolio_1", owner_id: "owner_1",
    slug: "ukeea", title: "UKEEA", summary: "Education SaaS",
    description: null, role: null, skills: ["javascript"], live_url: null,
    repo_url: null, media: [], start_date: new Date(2026, 0, 1),
    end_date: null, current: true, featured: true, visibility: "public",
    sort_order: 0, status: "published", provenance: "self_reported",
    verified_by: null, verified_at: null, evidence_ref: null, version: 2,
    created_at: new Date(AT), updated_at: new Date(AT),
  };
  const { store, queue } = fakeStore([
    { match: "FROM portfolios ORDER BY", rows: [portfolioRow] },
    { match: "FROM portfolio_publish_snapshots ORDER BY", rows: [{
      portfolio_id: "portfolio_1", publish_version: 1, content_hash: HASH,
      content: snapshotContent, published_by: "owner_1",
      published_at: new Date(AT),
    }] },
    { match: "FROM portfolio_projects ORDER BY", rows: [projectRow] },
    { match: "FROM portfolio_cv_entries ORDER BY", rows: [] },
    { match: "FROM portfolio_skills ORDER BY", rows: [] },
    { match: "FROM portfolio_reports ORDER BY", rows: [] },
    { match: "FROM portfolio_audit_log ORDER BY", rows: [] },
    { match: "FROM portfolio_idempotency ORDER BY", rows: [{
      map_key: "owner_1:portfolio:key-1", fingerprint: "fp",
      result: { id: "portfolio_1" },
    }] },
    { match: "FROM portfolio_kill_switch ORDER BY",
      rows: [{ flag: "publishing", enabled: false }] },
  ]);
  const service = await store.hydrate();
  assert.equal(queue.length, 0);
  const site = service.getPublicSite("midul-howlader");
  assert.equal(site.publishVersion, 1);
  assert.equal(site.projects[0].title, "UKEEA");
  assert.equal(JSON.stringify(site).includes("private@example.com"), false);
  // DATE column round-trips as YYYY-MM-DD; idempotency + flags restored.
  assert.equal(service.listProjects(
    { portfolioId: "portfolio_1", actorId: "owner_1" })[0].startDate,
    "2026-01-01");
  assert.equal(service.idempotency.get("owner_1:portfolio:key-1").fingerprint, "fp");
  assert.equal(service.killSwitch.isEnabled("publishing"), false);
});

test("migration 0002 adds kill-switch and idempotency tables", () => {
  const up = readFileSync(new URL(
    "../migrations/0002_portfolio_pg_adapter.sql", import.meta.url), "utf8");
  const down = readFileSync(new URL(
    "../migrations/0002_portfolio_pg_adapter.down.sql", import.meta.url), "utf8");
  assert.match(up, /CREATE TABLE portfolio_kill_switch/);
  assert.match(up, /CREATE TABLE portfolio_idempotency/);
  assert.match(down, /DROP TABLE IF EXISTS portfolio_idempotency/);
});
