import { SearchError } from "./errors.js";
import { SearchService } from "./service.js";
import { tokenize, detectLanguage } from "./normalize.js";

/**
 * PostgreSQL persistence for Search over the packages/db adapter port.
 *
 * Host wiring (coordinator-owned):
 *   import { createPostgresAdapter } from ".../packages/db/src/index.js";
 *   const pg = new PostgresSearchStore(createPostgresAdapter({ env }));
 *   const service = await pg.hydrate({ serviceOptions }); // SearchService
 * Requires migrations 0001 + 0002 applied.
 *
 * Honest scope: SearchService is synchronous over private in-memory
 * Maps, so this adapter is the durable layer beside it, NOT a drop-in
 * store and NOT a SQL search engine: hydrate() re-indexes every
 * stored document through the service's own indexDocument (so
 * postings/BM25/visibility behave exactly as in memory) and the
 * write methods persist documents + postings in the shapes the
 * service produces. Wiring every service mutation through to these
 * writes is host/coordinator work; nothing here claims the live
 * service is already database-backed, and no live PostgreSQL has
 * been exercised by the tests (recording fake pool).
 *
 * Isolation: search_documents/search_postings are FORCE RLS (0002).
 * A tenant document's writes run through db.withTenant(tenantId);
 * tenantless (public/private/shared) writes and the whole-index
 * hydrate run on the plain connection, which must therefore be the
 * BYPASSRLS service role -- under the app role hydrate would see
 * only published-public + own-tenant documents and must not be used
 * to build the index. canView() in the service remains the privacy
 * gate for results/counts/facets/suggestions; this layer never
 * returns documents to a viewer. tenant/owner/shared ids are UUID
 * columns, so they must be UUIDs in production.
 *
 * Postings store normalized/stemmed terms from normalize.js only,
 * never raw user text (0001). reputation is NUMERIC(4,3): values
 * round-trip at 3 decimal places. price_minor is BIGINT (pg returns
 * strings); converted with a safe-integer check.
 */

const GLOBAL_TENANT = "00000000-0000-0000-0000-000000000000";
const DOC_COLS =
  "id, tenant_id, owner_id, status, visibility, shared_with, doc_type, " +
  "title, body, tags, category, language, level, price_minor, reputation, " +
  "title_len, tags_len, body_len, published_at, created_at, updated_at";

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
    throw new Error(`search ${field} is not a safe integer: ${String(value)}`);
  }
  return n;
}

/** Service document shape (the indexDocument input/stored shape). */
function toDocument(r) {
  return {
    id: r.id, type: r.doc_type, title: r.title, body: r.body,
    tags: [...(r.tags ?? [])], ownerId: r.owner_id,
    tenantId: r.tenant_id ?? null, visibility: r.visibility,
    status: r.status, sharedWith: [...(r.shared_with ?? [])],
    reputation: Number(r.reputation), category: r.category ?? null,
    level: r.level ?? null, language: r.language ?? null,
    priceMinor: r.price_minor === null || r.price_minor === undefined
      ? null : bigint(r.price_minor, "price_minor"),
    publishedAt: isoOpt(r.published_at),
    createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
  };
}

/** Field token counts exactly as SearchService.indexDocument computes them. */
function fieldTokens(doc) {
  return {
    title: tokenize(doc.title),
    tags: (doc.tags ?? []).flatMap((t) => tokenize(t)),
    body: tokenize(doc.body ?? ""),
  };
}

function mapDbError(err) {
  if (err instanceof SearchError) return err;
  const cause = err?.cause ?? err;
  if (cause?.code === "23505") {
    return new SearchError("CONFLICT",
      `unique constraint violated (${String(cause.constraint ?? "unknown")}); re-read and retry`);
  }
  return null;
}

const placeholders = (n) =>
  Array.from({ length: n }, (_, i) => `$${i + 1}`).join(",");

export class PostgresSearchStore {
  constructor(db) {
    if (!db || typeof db.query !== "function" ||
        typeof db.transaction !== "function") {
      throw new TypeError(
        "PostgresSearchStore needs a packages/db adapter ({ query, transaction, withTenant })");
    }
    this.db = db;
  }

  async #guard(fn) {
    try { return await fn(); }
    catch (err) { throw mapDbError(err) ?? err; }
  }

  /** Tenant document: RLS context. Tenantless: service connection. */
  async #scoped(tenantId, fn) {
    if (tenantId !== null && tenantId !== undefined &&
        typeof this.db.withTenant === "function") {
      return this.db.withTenant(tenantId, fn);
    }
    return this.db.transaction(fn);
  }

  /**
   * Upsert one document and replace its postings atomically, so the
   * inverted index can never point at stale terms after a re-index.
   * Accepts the service document shape; defaults mirror
   * validateDocument (visibility private, status published).
   */
  async upsertDocument(doc, { at } = {}) {
    return this.#guard(() => this.#scoped(doc.tenantId ?? null, async (tx) => {
      const fields = fieldTokens(doc);
      const now = at ?? new Date().toISOString();
      const params = [
        doc.id, doc.tenantId ?? null, doc.ownerId,
        doc.status ?? "published", doc.visibility ?? "private",
        doc.sharedWith ?? [], doc.type, doc.title, doc.body ?? "",
        doc.tags ?? [], doc.category ?? null,
        doc.language ?? detectLanguage(`${doc.title} ${doc.body ?? ""}`),
        doc.level ?? null, doc.priceMinor ?? null, doc.reputation ?? 0,
        fields.title.length, fields.tags.length, fields.body.length,
        doc.publishedAt ?? doc.createdAt ?? null,
        doc.createdAt ?? now, now,
      ];
      const sets = DOC_COLS.split(", ").slice(1)
        .filter((col) => col !== "created_at")
        .map((col) => `${col} = EXCLUDED.${col}`).join(", ");
      await tx.query(
        `INSERT INTO search_documents (${DOC_COLS}) ` +
          `VALUES (${placeholders(21)}) ON CONFLICT (id) DO UPDATE SET ${sets}, ` +
          "version_no = search_documents.version_no + 1",
        params);
      await tx.query(
        "DELETE FROM search_postings WHERE document_id = $1", [doc.id]);
      const tf = new Map(); // term -> {title,tags,body}
      for (const [field, tokens] of Object.entries(fields)) {
        for (const term of tokens) {
          let counts = tf.get(term);
          if (!counts) tf.set(term, (counts = { title: 0, tags: 0, body: 0 }));
          counts[field]++;
        }
      }
      for (const [term, counts] of tf) {
        for (const field of ["title", "tags", "body"]) {
          if (counts[field] === 0) continue;
          await tx.query(
            "INSERT INTO search_postings (term, document_id, field, tf) " +
              `VALUES (${placeholders(4)})`,
            [term, doc.id, field, counts[field]]);
        }
      }
      return { id: doc.id, indexedTerms: tf.size };
    }));
  }

  /** Privacy deletion; postings cascade. Works while killed, like the service. */
  async deleteDocument(id, { tenantId = null } = {}) {
    return this.#guard(() => this.#scoped(tenantId, async (tx) => {
      const { rows } = await tx.query(
        "DELETE FROM search_documents WHERE id = $1 RETURNING id", [id]);
      return rows.length > 0;
    }));
  }

  /** Owner-scoped privacy deletion across every document of a user. */
  async deleteOwnerDocuments(ownerId) {
    return this.#guard(async () => {
      const { rows } = await this.db.query(
        "DELETE FROM search_documents WHERE owner_id = $1 RETURNING id",
        [ownerId]);
      return rows.length;
    });
  }

  // ---- kill switch (settings: global sentinel + per-tenant rows) ----

  async setKillSwitch(killed, { tenantId = null, reason = null,
    updatedBy = null, at } = {}) {
    return this.#guard(async () => {
      await this.db.query(
        "INSERT INTO search_settings (tenant_id, killed, reason, updated_at, updated_by) " +
          "VALUES ($1,$2,$3,$4,$5) ON CONFLICT (tenant_id) DO UPDATE SET " +
          "killed = EXCLUDED.killed, reason = EXCLUDED.reason, " +
          "updated_at = EXCLUDED.updated_at, updated_by = EXCLUDED.updated_by",
        [tenantId ?? GLOBAL_TENANT, Boolean(killed), reason,
          at ?? new Date().toISOString(), updatedBy]);
    });
  }

  // ---- snapshot / hydrate (service connection only; see header) ----

  async loadSnapshot() {
    return this.#guard(async () => {
      const docs = await this.db.query(
        `SELECT ${DOC_COLS} FROM search_documents ORDER BY created_at, id`);
      const settings = await this.db.query(
        "SELECT tenant_id, killed FROM search_settings");
      return {
        documents: docs.rows.map(toDocument),
        killed: settings.rows.some(
          (r) => r.tenant_id === GLOBAL_TENANT && r.killed),
        killedTenants: settings.rows
          .filter((r) => r.tenant_id !== GLOBAL_TENANT && r.killed)
          .map((r) => r.tenant_id),
      };
    });
  }

  /**
   * Re-index through the service itself (private Maps stay private),
   * then apply the kill switch -- indexing first, because a killed
   * tenant's documents must still load for when it is re-enabled.
   */
  async hydrate({ serviceOptions = {} } = {}) {
    const snapshot = await this.loadSnapshot();
    const service = new SearchService({ ...serviceOptions, enabled: true });
    for (const doc of snapshot.documents) service.indexDocument(doc);
    if (snapshot.killed || serviceOptions.enabled === false) {
      service.setKillSwitch(true);
    }
    for (const tenantId of snapshot.killedTenants) {
      service.setKillSwitch(true, { tenantId });
    }
    return service;
  }
}

export function createPostgresSearchStore(db) {
  return new PostgresSearchStore(db);
}
