import { BooksError } from "./errors.js";
import { BooksService } from "./service.js";

/**
 * PostgreSQL persistence for Books over the packages/db adapter port.
 *
 * Host wiring (coordinator-owned):
 *   import { createPostgresAdapter } from ".../packages/db/src/index.js";
 *   const pg = new PostgresBooksStore(createPostgresAdapter({ env }));
 *   const service = await pg.hydrate({ serviceOptions }); // BooksService
 * Requires migrations 0001 + 0002 + 0003 + 0004 applied (0003
 * persists the chapter insertion seq so reading order round-trips
 * exactly; 0004 makes the user-scoped tables deny-all for
 * main_app).
 *
 * Honest scope: BooksService is synchronous over private in-memory
 * Maps, so this adapter is the durable layer beside it, NOT a drop-in
 * store: hydrate() loads a snapshot at boot through the service's
 * snapshot()/restoreSnapshot() seam and the write methods persist
 * each record in the exact shapes the service produces. Wave 18 Dev3
 * wired every service mutation through to these writes in the live
 * server (server/money-content-write-through.js); no live PostgreSQL has
 * been exercised by the tests (recording fake pool).
 *
 * Paid gate: loadSnapshot/hydrate necessarily read chapter bodies --
 * that is server-side state loading, never a reader response. No
 * method here returns a chapter body to a viewer; decideAccess in
 * the service remains the only gate, exactly as 0001 states.
 *
 * Isolation: books/book_chapters are FORCE RLS (0002): a tenant
 * book's writes run through db.withTenant(tenantId, ...); public
 * catalogue (tenant_id NULL) writes and the whole-store hydrate run
 * on the plain connection, which must therefore be the BYPASSRLS
 * service role -- under the app role hydrate would see only
 * published-public + own-tenant books and must not be used to build
 * the catalogue. Entitlements/progress/bookmarks/saves are
 * user-scoped with no tenant policy by design (0002) and deny-all
 * for main_app since 0004; every statement filters user_id
 * explicitly and runs plain, so with the tenant module adapter
 * (Wave 30 app-path routing) they stay on main_service while
 * tenant book/chapter writes run under main_app + app.tenant_id.
 * A tenant book id claimed by another tenant fails closed (RLS /
 * unique refusal on the global id), never a takeover; tenantId is
 * immutable in the service, so there is no public<->tenant
 * boundary transition to route. tenant/owner/user ids are UUID
 * columns, so they must be UUIDs in production.
 *
 * Money/percent: price_minor and reading_seconds are BIGINT (pg
 * returns strings), percents NUMERIC; converted with checks.
 */

const GLOBAL_TENANT = "00000000-0000-0000-0000-000000000000";
const BOOK_COLS =
  "id, tenant_id, owner_id, title, subtitle, author, description, " +
  "category, language, tags, isbn13, price_minor, currency, status, " +
  "visibility, preview_chapters, created_at, updated_at";
const CHAPTER_COLS = "book_id, id, title, body, sort_order, seq";
const ENTITLEMENT_COLS =
  "id, user_id, book_id, source, source_ref, expires_at, granted_at, " +
  "granted_by, revoked_at, revoke_reason";
const PROGRESS_COLS =
  "user_id, book_id, chapter_id, position_chars, current_percent, " +
  "furthest_percent, completed, completed_at, reading_seconds, " +
  "started_at, last_read_at";
const BOOKMARK_COLS =
  "id, user_id, book_id, chapter_id, position_chars, note, label, created_at";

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
    throw new Error(`books ${field} is not a safe integer: ${String(value)}`);
  }
  return n;
}

function toBook(r, chapters = []) {
  return {
    id: r.id, ownerId: r.owner_id, tenantId: r.tenant_id ?? null,
    title: r.title, subtitle: r.subtitle ?? null, author: r.author,
    description: r.description, category: r.category ?? null,
    language: r.language ?? null, tags: [...(r.tags ?? [])],
    isbn13: r.isbn13 ?? null,
    priceMinor: bigint(r.price_minor, "price_minor"),
    currency: r.currency ?? null, status: r.status,
    visibility: r.visibility, previewChapters: r.preview_chapters,
    chapters, createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
  };
}
function bookParams(b) {
  return [b.id, b.tenantId ?? null, b.ownerId, b.title, b.subtitle ?? null,
    b.author, b.description ?? "", b.category ?? null, b.language ?? null,
    b.tags ?? [], b.isbn13 ?? null, b.priceMinor, b.currency ?? null,
    b.status, b.visibility, b.previewChapters, b.createdAt, b.updatedAt];
}
function toChapter(r) {
  return { id: r.id, title: r.title, body: r.body, order: r.sort_order,
    seq: bigint(r.seq ?? 0, "seq") };
}
function toEntitlement(r) {
  return {
    id: r.id, userId: r.user_id, bookId: r.book_id, source: r.source,
    sourceRef: r.source_ref ?? null, expiresAt: isoOpt(r.expires_at),
    grantedAt: iso(r.granted_at), grantedBy: r.granted_by,
    revokedAt: isoOpt(r.revoked_at), revokeReason: r.revoke_reason ?? null,
  };
}
function toProgress(r) {
  return {
    userId: r.user_id, bookId: r.book_id, chapterId: r.chapter_id,
    positionChars: r.position_chars,
    currentPercent: Number(r.current_percent),
    furthestPercent: Number(r.furthest_percent),
    completed: r.completed, completedAt: isoOpt(r.completed_at),
    readingSeconds: bigint(r.reading_seconds, "reading_seconds"),
    startedAt: iso(r.started_at), lastReadAt: iso(r.last_read_at),
  };
}
function toBookmark(r) {
  return {
    id: r.id, userId: r.user_id, bookId: r.book_id,
    chapterId: r.chapter_id, positionChars: r.position_chars,
    note: r.note ?? null, label: r.label ?? null,
    createdAt: iso(r.created_at),
  };
}

function pgCause(err) {
  return err?.cause ?? err;
}
function mapDbError(err) {
  if (err instanceof BooksError) return err;
  const cause = pgCause(err);
  if (cause?.code === "23505") {
    return new BooksError("CONFLICT",
      `unique constraint violated (${String(cause.constraint ?? "unknown")}); re-read and retry`);
  }
  return null;
}

const placeholders = (n) => Array.from({ length: n }, (_, i) => `$${i + 1}`).join(",");

export class PostgresBooksStore {
  constructor(db) {
    if (!db || typeof db.query !== "function" || typeof db.transaction !== "function") {
      throw new TypeError(
        "PostgresBooksStore needs a packages/db adapter ({ query, transaction, withTenant })");
    }
    this.db = db;
  }

  async #guard(fn) {
    try { return await fn(); }
    catch (err) { throw mapDbError(err) ?? err; }
  }

  /** Tenant book: RLS context. Public catalogue: service connection. */
  async #scopedBook(tenantId, fn) {
    if (tenantId !== null && tenantId !== undefined &&
        typeof this.db.withTenant === "function") {
      return this.db.withTenant(tenantId, fn);
    }
    return this.db.transaction(fn);
  }

  // ---- books + chapters (chapter set replaced atomically) ----
  async upsertBook(book) {
    return this.#guard(() => this.#scopedBook(book.tenantId, async (tx) => {
      const sets = BOOK_COLS.split(", ").slice(1)
        .map((col) => `${col} = EXCLUDED.${col}`).join(", ");
      await tx.query(
        `INSERT INTO books (${BOOK_COLS}) VALUES (${placeholders(18)}) ` +
          `ON CONFLICT (id) DO UPDATE SET ${sets}, ` +
          "version_no = books.version_no + 1",
        bookParams(book));
      const chapters = book.chapters ?? [];
      await tx.query(
        "DELETE FROM book_chapters WHERE book_id = $1 AND id <> ALL($2::text[])",
        [book.id, chapters.map((ch) => ch.id)]);
      for (const ch of chapters) {
        await tx.query(
          `INSERT INTO book_chapters (${CHAPTER_COLS}) VALUES (${placeholders(6)}) ` +
            "ON CONFLICT (book_id, id) DO UPDATE SET title = EXCLUDED.title, " +
            "body = EXCLUDED.body, sort_order = EXCLUDED.sort_order, " +
            "seq = EXCLUDED.seq, updated_at = now()",
          [book.id, ch.id, ch.title, ch.body, ch.order, ch.seq ?? 0]);
      }
      return structuredClone(book);
    }));
  }

  // ---- entitlements (the paid gate; replay never resurrects) ----
  async grantEntitlement(entitlement) {
    return this.#guard(async () => {
      const inserted = await this.db.query(
        `INSERT INTO book_entitlements (${ENTITLEMENT_COLS}) ` +
          `VALUES (${placeholders(10)}) ` +
          "ON CONFLICT (source, source_ref) WHERE source_ref IS NOT NULL " +
          `DO NOTHING RETURNING ${ENTITLEMENT_COLS}`,
        [entitlement.id, entitlement.userId, entitlement.bookId,
          entitlement.source, entitlement.sourceRef ?? null,
          entitlement.expiresAt ?? null, entitlement.grantedAt,
          entitlement.grantedBy, entitlement.revokedAt ?? null,
          entitlement.revokeReason ?? null]);
      if (inserted.rows.length) {
        return { ...toEntitlement(inserted.rows[0]), duplicate: false };
      }
      const { rows } = await this.db.query(
        `SELECT ${ENTITLEMENT_COLS} FROM book_entitlements ` +
          "WHERE source = $1 AND source_ref = $2",
        [entitlement.source, entitlement.sourceRef]);
      const existing = toEntitlement(rows[0]);
      if (existing.userId !== entitlement.userId ||
          existing.bookId !== entitlement.bookId) {
        throw new BooksError("CONFLICT",
          "sourceRef already used for another grant");
      }
      // Includes the revoked case: a replayed webhook returns the
      // original row as-is, never un-revokes a refund.
      return { ...existing, duplicate: true };
    });
  }

  /** Conditional revoke; already-revoked returns the row unchanged. */
  async revokeEntitlement(entitlementId, { reason = null, at } = {}) {
    return this.#guard(async () => {
      const { rows } = await this.db.query(
        "UPDATE book_entitlements SET revoked_at = $2, revoke_reason = $3 " +
          `WHERE id = $1 AND revoked_at IS NULL RETURNING ${ENTITLEMENT_COLS}`,
        [entitlementId, at ?? new Date().toISOString(), reason]);
      if (rows.length) return toEntitlement(rows[0]);
      const existing = await this.db.query(
        `SELECT ${ENTITLEMENT_COLS} FROM book_entitlements WHERE id = $1`,
        [entitlementId]);
      if (!existing.rows.length) {
        throw new BooksError("NOT_FOUND", "entitlement not found");
      }
      return toEntitlement(existing.rows[0]);
    });
  }

  async listEntitlements(userId) {
    return this.#guard(async () => {
      const { rows } = await this.db.query(
        `SELECT ${ENTITLEMENT_COLS} FROM book_entitlements WHERE user_id = $1 ` +
          "ORDER BY granted_at, id",
        [userId]);
      return rows.map(toEntitlement);
    });
  }

  // ---- progress / bookmarks / saves (user-scoped) ----
  async upsertProgress(progress) {
    return this.#guard(async () => {
      const sets = PROGRESS_COLS.split(", ").slice(2)
        .map((col) => `${col} = EXCLUDED.${col}`).join(", ");
      await this.db.query(
        `INSERT INTO book_progress (${PROGRESS_COLS}) VALUES (${placeholders(11)}) ` +
          `ON CONFLICT (user_id, book_id) DO UPDATE SET ${sets}`,
        [progress.userId, progress.bookId, progress.chapterId,
          progress.positionChars, progress.currentPercent,
          progress.furthestPercent, Boolean(progress.completed),
          progress.completedAt ?? null, progress.readingSeconds,
          progress.startedAt, progress.lastReadAt]);
      return { ...progress };
    });
  }

  async insertBookmark(bookmark) {
    return this.#guard(async () => {
      const inserted = await this.db.query(
        `INSERT INTO book_bookmarks (${BOOKMARK_COLS}) VALUES (${placeholders(8)}) ` +
          "ON CONFLICT (user_id, book_id, chapter_id, position_chars) " +
          `DO NOTHING RETURNING ${BOOKMARK_COLS}`,
        [bookmark.id, bookmark.userId, bookmark.bookId, bookmark.chapterId,
          bookmark.positionChars, bookmark.note ?? null,
          bookmark.label ?? null, bookmark.createdAt]);
      if (inserted.rows.length) {
        return { ...toBookmark(inserted.rows[0]), duplicate: false };
      }
      const { rows } = await this.db.query(
        `SELECT ${BOOKMARK_COLS} FROM book_bookmarks WHERE user_id = $1 ` +
          "AND book_id = $2 AND chapter_id = $3 AND position_chars = $4",
        [bookmark.userId, bookmark.bookId, bookmark.chapterId,
          bookmark.positionChars]);
      return { ...toBookmark(rows[0]), duplicate: true };
    });
  }

  /** Owner-scoped delete; false when absent or another user's. */
  async deleteBookmark(userId, bookmarkId) {
    return this.#guard(async () => {
      const { rows } = await this.db.query(
        "DELETE FROM book_bookmarks WHERE id = $1 AND user_id = $2 RETURNING id",
        [bookmarkId, userId]);
      return rows.length > 0;
    });
  }

  async saveToLibrary(userId, bookId, savedAt) {
    return this.#guard(async () => {
      const { rows } = await this.db.query(
        "INSERT INTO book_library_saves (user_id, book_id, saved_at) " +
          "VALUES ($1,$2,$3) ON CONFLICT (user_id, book_id) DO NOTHING " +
          "RETURNING saved_at",
        [userId, bookId, savedAt]);
      if (rows.length) return { bookId, saved: true, savedAt: iso(rows[0].saved_at) };
      const existing = await this.db.query(
        "SELECT saved_at FROM book_library_saves WHERE user_id = $1 AND book_id = $2",
        [userId, bookId]);
      return { bookId, saved: true, savedAt: iso(existing.rows[0].saved_at) };
    });
  }

  async removeFromLibrary(userId, bookId) {
    return this.#guard(async () => {
      const { rows } = await this.db.query(
        "DELETE FROM book_library_saves WHERE user_id = $1 AND book_id = $2 " +
          "RETURNING book_id",
        [userId, bookId]);
      return rows.length > 0;
    });
  }

  /** Privacy deletion; entitlements retained for refund/audit. */
  async deleteUserData(userId) {
    return this.#guard(() => this.db.transaction(async (tx) => {
      const progress = await tx.query(
        "DELETE FROM book_progress WHERE user_id = $1 RETURNING book_id",
        [userId]);
      const bookmarks = await tx.query(
        "DELETE FROM book_bookmarks WHERE user_id = $1 RETURNING id",
        [userId]);
      const saves = await tx.query(
        "DELETE FROM book_library_saves WHERE user_id = $1 RETURNING book_id",
        [userId]);
      const retained = await tx.query(
        "SELECT count(*)::int AS n FROM book_entitlements WHERE user_id = $1",
        [userId]);
      return {
        progress: progress.rows.length, bookmarks: bookmarks.rows.length,
        saves: saves.rows.length,
        entitlementsRetained: retained.rows[0].n,
      };
    }));
  }

  // ---- kill switch (settings: global sentinel + per-tenant rows) ----
  async setKillSwitch(killed, { tenantId = null, reason = null,
    updatedBy = null, at } = {}) {
    return this.#guard(async () => {
      await this.db.query(
        "INSERT INTO books_settings (tenant_id, killed, reason, updated_at, updated_by) " +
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
      const books = await this.db.query(
        `SELECT ${BOOK_COLS} FROM books ORDER BY created_at, id`);
      const chapters = await this.db.query(
        `SELECT ${CHAPTER_COLS} FROM book_chapters ` +
          "ORDER BY book_id, sort_order, seq, id");
      const byBook = new Map(books.rows.map((r) => [r.id, []]));
      for (const r of chapters.rows) byBook.get(r.book_id)?.push(toChapter(r));
      const entitlements = await this.db.query(
        `SELECT ${ENTITLEMENT_COLS} FROM book_entitlements ORDER BY granted_at, id`);
      const progress = await this.db.query(
        `SELECT ${PROGRESS_COLS} FROM book_progress ORDER BY user_id, book_id`);
      const bookmarks = await this.db.query(
        `SELECT ${BOOKMARK_COLS} FROM book_bookmarks ORDER BY created_at, id`);
      const saves = await this.db.query(
        "SELECT user_id, book_id, saved_at FROM book_library_saves " +
          "ORDER BY user_id, book_id");
      const settings = await this.db.query(
        "SELECT tenant_id, killed FROM books_settings");
      const bookRows = books.rows.map((r) => toBook(r, byBook.get(r.id) ?? []));
      const entitlementRows = entitlements.rows.map(toEntitlement);
      const bookmarkRows = bookmarks.rows.map(toBookmark);
      // Service seq also mints ent_N / bm_N ids; never hand one out twice.
      const suffix = (id) => Number(/_(\d+)$/.exec(id)?.[1] ?? 0);
      const seq = Math.max(0,
        ...bookRows.flatMap((b) => b.chapters.map((ch) => ch.seq)),
        ...entitlementRows.map((e) => suffix(e.id)),
        ...bookmarkRows.map((b) => suffix(b.id)));
      return {
        books: bookRows,
        entitlements: entitlementRows,
        progress: progress.rows.map(toProgress),
        bookmarks: bookmarkRows,
        saves: saves.rows.map((r) => ({
          userId: r.user_id, bookId: r.book_id, savedAt: iso(r.saved_at),
        })),
        killed: settings.rows.some(
          (r) => r.tenant_id === GLOBAL_TENANT && r.killed),
        killedTenants: settings.rows
          .filter((r) => r.tenant_id !== GLOBAL_TENANT && r.killed)
          .map((r) => r.tenant_id),
        seq,
      };
    });
  }

  async hydrate({ serviceOptions = {} } = {}) {
    const snapshot = await this.loadSnapshot();
    return new BooksService(serviceOptions).restoreSnapshot(snapshot);
  }
}

export function createPostgresBooksStore(db) {
  return new PostgresBooksStore(db);
}
