import { AiError } from "./errors.js";
import { CostLedger } from "./quota.js";
import { createRouter } from "./router.js";
import { KillSwitch } from "./kill-switch.js";

/**
 * PostgreSQL persistence for AI over the packages/db adapter port.
 *
 * Host wiring (coordinator-owned):
 *   import { createPostgresAdapter } from ".../packages/db/src/index.js";
 *   const pg = new PostgresAiStore(createPostgresAdapter({ env }));
 *   const ledger = await pg.hydrateLedger({ defaultBudgetMicro });
 *   const router = await pg.hydrateRouter(); // null when no active model
 * Requires migrations 0001+0002 applied (0002: kill-switch history).
 *
 * Honest scope: CostLedger/AiService are synchronous-ish over
 * in-memory Maps, so this adapter is the durable layer beside them,
 * NOT a drop-in store: hydrateLedger() loads budgets/spend/live
 * reservations at boot and the write methods persist each record.
 * Wiring every AiService attempt through reserve/settle/recordRequest
 * (or making the ledger async) is host/coordinator work; nothing
 * here claims the live service is already database-backed, no
 * provider is configured by this layer, and no live PostgreSQL has
 * been exercised by the tests (recording fake pool).
 *
 * Isolation: platform-level, user-scoped, no tenant_id and no RLS in
 * 0001, so this adapter must only run on the service connection.
 * No prompt/response text is accepted or stored anywhere here
 * (0001 honesty rule); recordRequest takes metadata only and
 * refuses text-shaped fields outright.
 *
 * Money: integer micro-USD, BIGINT columns (pg returns strings);
 * converted with safe-integer checks, never floats.
 */

const MODEL_COLS =
  "id, tasks, cost_per_1k_micro, quality, context_tokens, active, created_at, updated_at";
const BUDGET_COLS = "user_id, budget_micro, spent_micro, created_at, updated_at";
const RESERVATION_COLS =
  "id, user_id, model_id, task, estimated_micro, status, actual_micro, " +
  "charged_micro, capped, created_at, settled_at, released_at";
const REQUEST_COLS =
  "id, user_id, task, model_id, reservation_id, status, usage_tokens, " +
  "charged_micro, capped, redactions, error_code, created_at";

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
    throw new Error(`ai ${field} is not a safe integer: ${String(value)}`);
  }
  return n;
}
function micro(value, field) {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new AiError("INVALID_AMOUNT", `${field} must be a non-negative integer (micro-USD)`);
  }
  return value;
}

function toModel(r) {
  return {
    id: r.id, tasks: [...(r.tasks ?? [])],
    costPer1kMicro: bigint(r.cost_per_1k_micro, "cost_per_1k_micro"),
    quality: Number(r.quality), contextTokens: r.context_tokens,
    active: r.active, createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
  };
}
function toBudget(r) {
  return {
    userId: r.user_id,
    budgetMicro: bigint(r.budget_micro, "budget_micro"),
    spentMicro: bigint(r.spent_micro, "spent_micro"),
    createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
  };
}
function toReservation(r) {
  return {
    id: r.id, userId: r.user_id, modelId: r.model_id ?? null,
    task: r.task ?? null,
    estimatedMicro: bigint(r.estimated_micro, "estimated_micro"),
    status: r.status,
    actualMicro: r.actual_micro === null || r.actual_micro === undefined
      ? null : bigint(r.actual_micro, "actual_micro"),
    chargedMicro: r.charged_micro === null || r.charged_micro === undefined
      ? null : bigint(r.charged_micro, "charged_micro"),
    capped: r.capped, createdAt: iso(r.created_at),
    settledAt: isoOpt(r.settled_at), releasedAt: isoOpt(r.released_at),
  };
}
function toRequest(r) {
  return {
    id: r.id, userId: r.user_id, task: r.task,
    modelId: r.model_id ?? null, reservationId: r.reservation_id ?? null,
    status: r.status, usageTokens: r.usage_tokens ?? null,
    chargedMicro: r.charged_micro === null || r.charged_micro === undefined
      ? null : bigint(r.charged_micro, "charged_micro"),
    capped: r.capped, redactions: r.redactions,
    errorCode: r.error_code ?? null, createdAt: iso(r.created_at),
  };
}

function mapDbError(err) {
  if (err instanceof AiError) return err;
  const cause = err?.cause ?? err;
  // The 0001 budget-guard trigger raises check_violation when a
  // reservation would overspend: that is BUDGET_EXCEEDED, not a 500.
  if (cause?.code === "23514" &&
      String(cause.message ?? "").includes("ai budget exceeded")) {
    return new AiError("BUDGET_EXCEEDED", "AI budget exceeded");
  }
  if (cause?.code === "23505") {
    return new AiError("CONFLICT",
      `unique constraint violated (${String(cause.constraint ?? "unknown")}); re-read and retry`);
  }
  return null;
}

const placeholders = (n) =>
  Array.from({ length: n }, (_, i) => `$${i + 1}`).join(",");

export class PostgresAiStore {
  constructor(db) {
    if (!db || typeof db.query !== "function" ||
        typeof db.transaction !== "function") {
      throw new TypeError(
        "PostgresAiStore needs a packages/db adapter ({ query, transaction })");
    }
    this.db = db;
  }

  async #guard(fn) {
    try { return await fn(); }
    catch (err) { throw mapDbError(err) ?? err; }
  }

  // ---- operator model catalogue (no seed rows are invented) ----

  async upsertModel(model) {
    return this.#guard(async () => {
      const { rows } = await this.db.query(
        "INSERT INTO ai_models (id, tasks, cost_per_1k_micro, quality, " +
          "context_tokens, active) VALUES ($1,$2,$3,$4,$5,$6) " +
          "ON CONFLICT (id) DO UPDATE SET tasks = EXCLUDED.tasks, " +
          "cost_per_1k_micro = EXCLUDED.cost_per_1k_micro, " +
          "quality = EXCLUDED.quality, " +
          "context_tokens = EXCLUDED.context_tokens, " +
          "active = EXCLUDED.active, updated_at = now() " +
          `RETURNING ${MODEL_COLS}`,
        [model.id, model.tasks, micro(model.costPer1kMicro, "costPer1kMicro"),
          model.quality, model.contextTokens, model.active !== false]);
      return toModel(rows[0]);
    });
  }

  async listModels({ activeOnly = false } = {}) {
    return this.#guard(async () => {
      const { rows } = await this.db.query(
        `SELECT ${MODEL_COLS} FROM ai_models ` +
          (activeOnly ? "WHERE active " : "") +
          "ORDER BY cost_per_1k_micro, id");
      return rows.map(toModel);
    });
  }

  /** Router over active models, or null when none configured (never a fake default). */
  async hydrateRouter() {
    const models = await this.listModels({ activeOnly: true });
    if (!models.length) return null;
    return createRouter(models.map((m) => ({
      id: m.id, tasks: m.tasks, costPer1kMicro: m.costPer1kMicro,
      quality: m.quality, contextTokens: m.contextTokens,
    })));
  }

  // ---- budgets ----

  /** Set/raise/lower a user's budget; spent is preserved. */
  async setBudget(userId, budgetMicro) {
    return this.#guard(async () => {
      const { rows } = await this.db.query(
        "INSERT INTO ai_budgets (user_id, budget_micro) VALUES ($1,$2) " +
          "ON CONFLICT (user_id) DO UPDATE SET " +
          "budget_micro = EXCLUDED.budget_micro, updated_at = now() " +
          `RETURNING ${BUDGET_COLS}`,
        [userId, micro(budgetMicro, "budgetMicro")]);
      return toBudget(rows[0]);
    });
  }

  async usage(userId, { defaultBudgetMicro = 0 } = {}) {
    return this.#guard(async () => {
      const budget = await this.db.query(
        `SELECT ${BUDGET_COLS} FROM ai_budgets WHERE user_id = $1`, [userId]);
      const held = await this.db.query(
        "SELECT COALESCE(sum(estimated_micro), 0) AS held FROM ai_reservations " +
          "WHERE user_id = $1 AND status = 'reserved'",
        [userId]);
      const row = budget.rows[0];
      return {
        budgetMicro: row ? bigint(row.budget_micro, "budget_micro")
          : defaultBudgetMicro,
        spentMicro: row ? bigint(row.spent_micro, "spent_micro") : 0,
        reservedMicro: bigint(held.rows[0].held, "held"),
      };
    });
  }

  // ---- reservations: reserve -> settle/release ----

  /**
   * Insert a reservation; the 0001 trigger re-checks spent + live
   * reserved + estimate under the budget row lock, so parallel
   * completions cannot overspend. Ensures the budget row first with
   * the configured default (0001 adapter contract).
   */
  async reserve({ id, userId, modelId = null, task = null, estimatedMicro,
    defaultBudgetMicro = 0, at }) {
    return this.#guard(() => this.db.transaction(async (tx) => {
      await tx.query(
        "INSERT INTO ai_budgets (user_id, budget_micro) VALUES ($1,$2) " +
          "ON CONFLICT (user_id) DO NOTHING",
        [userId, micro(defaultBudgetMicro, "defaultBudgetMicro")]);
      const { rows } = await tx.query(
        "INSERT INTO ai_reservations (id, user_id, model_id, task, " +
          "estimated_micro, status, created_at) " +
          `VALUES ($1,$2,$3,$4,$5,'reserved',$6) RETURNING ${RESERVATION_COLS}`,
        [id, userId, modelId, task,
          micro(estimatedMicro, "estimatedMicro"),
          at ?? new Date().toISOString()]);
      return toReservation(rows[0]);
    }));
  }

  /**
   * Settle exactly like CostLedger.settle: charged is capped at the
   * remaining budget (budget - spent - other live reservations),
   * capped records the difference, spent moves in the same
   * transaction under the budget row lock. A second settle of the
   * same reservation is UNKNOWN_RESERVATION, never a double charge.
   */
  async settle(reservationId, actualMicro, { at } = {}) {
    micro(actualMicro, "actualMicro");
    return this.#guard(() => this.db.transaction(async (tx) => {
      const found = await tx.query(
        `SELECT ${RESERVATION_COLS} FROM ai_reservations WHERE id = $1 FOR UPDATE`,
        [reservationId]);
      const reservation = found.rows[0];
      if (!reservation || reservation.status !== "reserved") {
        throw new AiError("UNKNOWN_RESERVATION", reservationId);
      }
      const budget = await tx.query(
        "SELECT budget_micro, spent_micro FROM ai_budgets " +
          "WHERE user_id = $1 FOR UPDATE",
        [reservation.user_id]);
      const held = await tx.query(
        "SELECT COALESCE(sum(estimated_micro), 0) AS held FROM ai_reservations " +
          "WHERE user_id = $1 AND status = 'reserved' AND id <> $2",
        [reservation.user_id, reservationId]);
      const budgetMicro = bigint(budget.rows[0].budget_micro, "budget_micro");
      const spentMicro = bigint(budget.rows[0].spent_micro, "spent_micro");
      const heldMicro = bigint(held.rows[0].held, "held");
      const chargedMicro = Math.min(actualMicro,
        Math.max(0, budgetMicro - spentMicro - heldMicro));
      const capped = chargedMicro < actualMicro;
      await tx.query(
        "UPDATE ai_reservations SET status = 'settled', actual_micro = $2, " +
          "charged_micro = $3, capped = $4, settled_at = $5 WHERE id = $1",
        [reservationId, actualMicro, chargedMicro, capped,
          at ?? new Date().toISOString()]);
      await tx.query(
        "UPDATE ai_budgets SET spent_micro = spent_micro + $2, " +
          "updated_at = now() WHERE user_id = $1",
        [reservation.user_id, chargedMicro]);
      return { chargedMicro, capped };
    }));
  }

  /** Release a live reservation; false when already settled/released/unknown. */
  async release(reservationId, { at } = {}) {
    return this.#guard(async () => {
      const { rows } = await this.db.query(
        "UPDATE ai_reservations SET status = 'released', released_at = $2 " +
          "WHERE id = $1 AND status = 'reserved' RETURNING id",
        [reservationId, at ?? new Date().toISOString()]);
      return rows.length > 0;
    });
  }

  // ---- request metadata (never prompt/response text) ----

  async recordRequest(request) {
    for (const field of ["prompt", "text", "response", "system"]) {
      if (field in request) {
        throw new AiError("INVALID_REQUEST",
          `ai_requests stores metadata only; refusing field: ${field}`);
      }
    }
    return this.#guard(async () => {
      const { rows } = await this.db.query(
        "INSERT INTO ai_requests (id, user_id, task, model_id, " +
          "reservation_id, status, usage_tokens, charged_micro, capped, " +
          `redactions, error_code, created_at) VALUES (${placeholders(12)}) ` +
          `RETURNING ${REQUEST_COLS}`,
        [request.id, request.userId, request.task, request.modelId ?? null,
          request.reservationId ?? null, request.status,
          request.usageTokens ?? null,
          request.chargedMicro === null || request.chargedMicro === undefined
            ? null : micro(request.chargedMicro, "chargedMicro"),
          Boolean(request.capped), request.redactions ?? 0,
          request.errorCode ?? null,
          request.createdAt ?? new Date().toISOString()]);
      return toRequest(rows[0]);
    });
  }

  // ---- eval history ----

  async insertEvalRun({ id, suite, report, minPassRate = null, at }) {
    return this.#guard(() => this.db.transaction(async (tx) => {
      await tx.query(
        "INSERT INTO ai_eval_runs (id, suite, total, passed, min_pass_rate, created_at) " +
          `VALUES (${placeholders(6)})`,
        [id, suite, report.total, report.passed, minPassRate,
          at ?? new Date().toISOString()]);
      for (const [i, result] of report.results.entries()) {
        await tx.query(
          "INSERT INTO ai_eval_results (run_id, ordinal, name, passed, error) " +
            `VALUES (${placeholders(5)})`,
          [id, i + 1, result.name, Boolean(result.passed),
            result.passed ? null : (result.error ?? null)]);
      }
      return { id, suite, total: report.total, passed: report.passed,
        passRate: report.passRate };
    }));
  }

  // ---- kill switch (0002; deny-all RLS, service connection only) ----

  async setKillSwitchFlag(record) {
    return this.#guard(async () => {
      await this.db.query(
        "INSERT INTO ai_kill_switch_history " +
          "(flag, value, actor_id, reason, created_at) VALUES ($1,$2,$3,$4,$5)",
        [record.flag, Boolean(record.value), record.by,
          record.reason ?? null, record.at]);
      return { ...record };
    });
  }

  async loadKillSwitchHistory() {
    return this.#guard(async () => {
      const { rows } = await this.db.query(
        "SELECT flag, value, actor_id, reason, created_at " +
          "FROM ai_kill_switch_history ORDER BY id");
      return rows.map((r) => ({
        flag: r.flag, value: r.value, by: r.actor_id,
        reason: r.reason ?? null,
        at: r.created_at instanceof Date
          ? r.created_at.toISOString() : String(r.created_at),
      }));
    });
  }

  /** KillSwitch with persisted flags replayed (latest per flag wins). */
  async hydrateKillSwitch() {
    const killSwitch = new KillSwitch();
    killSwitch.restoreHistory(await this.loadKillSwitchHistory());
    return killSwitch;
  }

  // ---- snapshot / hydrate ----

  async loadSnapshot() {
    return this.#guard(async () => {
      const models = await this.listModels();
      const budgets = await this.db.query(
        `SELECT ${BUDGET_COLS} FROM ai_budgets ORDER BY user_id`);
      const live = await this.db.query(
        `SELECT ${RESERVATION_COLS} FROM ai_reservations ` +
          "WHERE status = 'reserved' ORDER BY created_at, id");
      const seqRow = await this.db.query(
        "SELECT COALESCE(max(substring(id from 'res_([0-9]+)')::bigint), 0) AS seq " +
          "FROM ai_reservations");
      return {
        models,
        budgets: budgets.rows.map(toBudget),
        liveReservations: live.rows.map(toReservation),
        seq: bigint(seqRow.rows[0].seq, "seq"),
      };
    });
  }

  /**
   * CostLedger with persisted budgets/spend/live reservations. Live
   * reservations keep holding budget across the restart, and seq is
   * restored so res_N ids are never re-minted.
   */
  async hydrateLedger({ defaultBudgetMicro } = {}) {
    const snapshot = await this.loadSnapshot();
    const ledger = new CostLedger({ defaultBudgetMicro });
    for (const budget of snapshot.budgets) {
      ledger.budgets.set(budget.userId, budget.budgetMicro);
      if (budget.spentMicro > 0) ledger.spent.set(budget.userId, budget.spentMicro);
    }
    for (const reservation of snapshot.liveReservations) {
      ledger.reserved.set(reservation.id,
        { userId: reservation.userId, micro: reservation.estimatedMicro });
    }
    ledger.seq = snapshot.seq;
    return ledger;
  }
}

export function createPostgresAiStore(db) {
  return new PostgresAiStore(db);
}
