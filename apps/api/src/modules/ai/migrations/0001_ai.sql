-- AI module schema (PostgreSQL). Owner: ai module only.
-- Mirrors router.js/quota.js/provider.js/eval.js: an operator-configured
-- model catalogue, a per-user integer micro-USD budget ledger with
-- reserve -> settle/release, a metadata record of every completion
-- attempt, and eval-run history for the quality gate.
--
-- Honesty rules carried into the schema:
--   * No seed rows. Model ids/prices are operator facts injected as
--     config (router.js); this migration invents no catalogue. An empty
--     ai_models table means "no model configured", never a fake default.
--   * No prompt or response text columns anywhere. Learner content is
--     PII-redacted before the provider call (guardrails.js) and is not
--     retained here; ai_requests stores only task/model/tokens/cost and
--     the redaction count, so spend is auditable without hoarding text.
--   * Money is integer micro-USD only; there is no float column.
--   * A reservation cannot be inserted past the user's budget: the
--     trigger locks the budget row and re-counts spent + live reserved,
--     which is exactly CostLedger.reserve(), made race-safe. Settle caps
--     charged at the remaining budget (charged_micro <= actual_micro,
--     capped records that it happened) instead of silently overspending.
--
-- Platform-level, user-scoped module: there is no tenant_id in the domain
-- (budgets belong to a user, models to the operator), so tenant RLS does
-- not apply. Like identity, these tables are reachable only through the
-- ai service path, never directly from user APIs; the database role
-- separation that enforces that is server/coordinator work and is not
-- claimed by this migration.
--
-- Adapter contract: upsert the ai_budgets row (with the configured
-- default budget) before the first reservation for a user; settle/release
-- and the spent_micro update happen in one transaction that locks the
-- budget row. Tutor prompts and quiz validation are stateless builders
-- (tutor.js) and deliberately have no tables.

BEGIN;

-- Operator catalogue. Shape mirrors createRouter() validation exactly:
-- tasks non-empty, cost a non-negative integer, quality 0..100,
-- context a positive integer.
CREATE TABLE ai_models (
  id                text PRIMARY KEY CHECK (char_length(btrim(id)) > 0),
  tasks             text[] NOT NULL CHECK (cardinality(tasks) >= 1),
  cost_per_1k_micro bigint NOT NULL CHECK (cost_per_1k_micro >= 0),
  quality           numeric(5,2) NOT NULL CHECK (quality BETWEEN 0 AND 100),
  context_tokens    integer NOT NULL CHECK (context_tokens > 0),
  active            boolean NOT NULL DEFAULT true,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CHECK (updated_at >= created_at)
);
CREATE INDEX ai_models_active_cost
  ON ai_models (active, cost_per_1k_micro) WHERE active;

-- Per-user budget. spent_micro is the settled total; live reservations
-- are counted from ai_reservations, never duplicated into a counter that
-- could drift. spent may exceed budget only if an operator lowers the
-- budget below what was already spent (setBudget has no such guard in
-- quota.js), so there is deliberately no spent <= budget CHECK.
CREATE TABLE ai_budgets (
  user_id      text PRIMARY KEY CHECK (char_length(btrim(user_id)) > 0),
  budget_micro bigint NOT NULL CHECK (budget_micro >= 0),
  spent_micro  bigint NOT NULL DEFAULT 0 CHECK (spent_micro >= 0),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  CHECK (updated_at >= created_at)
);

CREATE TABLE ai_reservations (
  id              text PRIMARY KEY,
  user_id         text NOT NULL REFERENCES ai_budgets(user_id) ON DELETE RESTRICT,
  model_id        text REFERENCES ai_models(id) ON DELETE RESTRICT,
  task            text CHECK (task IS NULL OR char_length(btrim(task)) > 0),
  estimated_micro bigint NOT NULL CHECK (estimated_micro >= 0),
  status          text NOT NULL DEFAULT 'reserved'
                    CHECK (status IN ('reserved','settled','released')),
  -- Settle outcome. actual is what the usage really cost; charged is
  -- what the budget could bear; capped says the two differ.
  actual_micro    bigint CHECK (actual_micro >= 0),
  charged_micro   bigint CHECK (charged_micro >= 0),
  capped          boolean NOT NULL DEFAULT false,
  created_at      timestamptz NOT NULL DEFAULT now(),
  settled_at      timestamptz,
  released_at     timestamptz,
  CHECK (status <> 'settled'
         OR (actual_micro IS NOT NULL AND charged_micro IS NOT NULL
             AND settled_at IS NOT NULL AND released_at IS NULL)),
  CHECK (status <> 'released'
         OR (released_at IS NOT NULL AND settled_at IS NULL
             AND actual_micro IS NULL AND charged_micro IS NULL
             AND NOT capped)),
  CHECK (status <> 'reserved'
         OR (settled_at IS NULL AND released_at IS NULL
             AND actual_micro IS NULL AND charged_micro IS NULL
             AND NOT capped)),
  CHECK (charged_micro IS NULL OR actual_micro IS NULL
         OR charged_micro <= actual_micro),
  CHECK (NOT capped OR charged_micro < actual_micro)
);
CREATE INDEX ai_reservations_user_live
  ON ai_reservations (user_id) WHERE status = 'reserved';
CREATE INDEX ai_reservations_user_created
  ON ai_reservations (user_id, created_at DESC);

-- CostLedger.reserve() at the database level: spent + live reserved +
-- new estimate must fit the budget, checked while holding the budget
-- row lock so parallel completions for one user cannot overspend.
CREATE OR REPLACE FUNCTION ai_guard_reservation_budget() RETURNS trigger AS $$
DECLARE
  budget bigint;
  spent bigint;
  held bigint;
BEGIN
  SELECT budget_micro, spent_micro INTO budget, spent
    FROM ai_budgets WHERE user_id = NEW.user_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'no ai budget row for user %', NEW.user_id
      USING ERRCODE = 'foreign_key_violation';
  END IF;
  SELECT COALESCE(sum(estimated_micro), 0) INTO held
    FROM ai_reservations
    WHERE user_id = NEW.user_id AND status = 'reserved';
  IF spent + held + NEW.estimated_micro > budget THEN
    RAISE EXCEPTION 'ai budget exceeded for user %', NEW.user_id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER ai_reservations_budget_guard
  BEFORE INSERT ON ai_reservations
  FOR EACH ROW EXECUTE FUNCTION ai_guard_reservation_budget();

-- One row per AiService.complete() attempt that reached routing,
-- including failures: a provider error, timeout, bad response or budget
-- refusal is recorded as what it was, never as a success. Blocked
-- prompt-injection attempts may also be recorded with status 'blocked'
-- and no reservation. No prompt/response text (see header).
CREATE TABLE ai_requests (
  id             text PRIMARY KEY,
  user_id        text NOT NULL CHECK (char_length(btrim(user_id)) > 0),
  task           text NOT NULL CHECK (char_length(btrim(task)) > 0),
  model_id       text REFERENCES ai_models(id) ON DELETE RESTRICT,
  reservation_id text UNIQUE REFERENCES ai_reservations(id) ON DELETE RESTRICT,
  status         text NOT NULL CHECK (status IN
                   ('succeeded','failed','blocked','budget_exceeded')),
  usage_tokens   integer CHECK (usage_tokens >= 0),
  charged_micro  bigint CHECK (charged_micro >= 0),
  capped         boolean NOT NULL DEFAULT false,
  redactions     integer NOT NULL DEFAULT 0 CHECK (redactions >= 0),
  error_code     text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  -- Success is only claimable with a model, real usage and a charge
  -- record; every other outcome must name its error code.
  CHECK (status <> 'succeeded'
         OR (model_id IS NOT NULL AND usage_tokens IS NOT NULL
             AND charged_micro IS NOT NULL AND error_code IS NULL)),
  CHECK (status = 'succeeded' OR error_code IS NOT NULL),
  CHECK (status <> 'blocked' OR reservation_id IS NULL)
);
CREATE INDEX ai_requests_user_created
  ON ai_requests (user_id, created_at DESC);
CREATE INDEX ai_requests_model_created
  ON ai_requests (model_id, created_at DESC) WHERE model_id IS NOT NULL;

-- Eval gate history (eval.js): totals plus per-case pass/fail. Case
-- inputs/outputs are not stored; the error text is, so a failing gate
-- stays explainable.
CREATE TABLE ai_eval_runs (
  id            text PRIMARY KEY,
  suite         text NOT NULL CHECK (char_length(btrim(suite)) > 0),
  total         integer NOT NULL CHECK (total > 0),
  passed        integer NOT NULL CHECK (passed >= 0 AND passed <= total),
  min_pass_rate numeric(5,4) CHECK (min_pass_rate BETWEEN 0 AND 1),
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ai_eval_runs_suite_created
  ON ai_eval_runs (suite, created_at DESC);

CREATE TABLE ai_eval_results (
  run_id  text NOT NULL REFERENCES ai_eval_runs(id) ON DELETE RESTRICT,
  ordinal integer NOT NULL CHECK (ordinal >= 1),
  name    text NOT NULL CHECK (char_length(btrim(name)) > 0),
  passed  boolean NOT NULL,
  error   text,
  PRIMARY KEY (run_id, ordinal),
  CHECK (NOT passed OR error IS NULL)
);

COMMIT;
