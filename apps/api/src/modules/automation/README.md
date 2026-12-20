# Automation module (workflow automation marketplace core)

Declarative, digital-only workflow automation: trigger/action definitions, a
validated workflow builder graph, a run engine with honest step states,
idempotency, quota/cost caps, signed webhooks, a marketplace for workflow
templates, and a kill-switch. Plain JS ESM, zero dependencies.

## No arbitrary code execution — by construction

- Workflows are **data**: trigger + steps whose `config` is validated against
  the action definition's declarative field schema (strict, unknown keys fail).
- Forbidden actions (`code`, `script`, `eval`, `shell`, `sql`, …) and
  forbidden keys anywhere in a definition (`script`, `handler`, `__proto__`,
  …) are rejected. A definition cannot carry a handler/script field at all.
- Behaviour comes only from (a) the fixed pure actions (`condition`,
  `transform`, `set_variable`, `log`, `delay`) or (b) **host-injected handler
  functions** keyed by action id. A `handlerRequired` action with no handler
  ends the step `no_handler` — never a fake success.
- Expressions are declarative only: `{{trigger.a.b}}`, `{{vars.x}}`,
  `{{steps.id.output.y}}` templates and `{field, op, value}` conditions
  (`eq ne gt gte lt lte contains in exists truthy`). No calls, no operators.
- Outbound URLs must be public https (private/loopback/credential URLs
  rejected, re-checked after template resolution). Auth headers are forbidden
  in config; credentials come from `secretRef`, resolved by the host secret
  store. Secret values are never stored on workflows, templates, or runs.

## Builder validation (`validateWorkflow`)

1–50 steps, unique ids, entry step, edges `next` / condition `onTrue`+`onFalse`
/ `onError: "fail"|"continue"|{goto}`, **no cycles** (a workflow is a DAG,
which bounds cost), no unreachable steps, retry 1–3 attempts, trigger config
per type (5-field cron + IANA timezone for `schedule`, `secretRef` for
`webhook`, dotted event name + declarative filter for `event`), template
references checked against real step ids, size/depth caps, and a worst-path
cost estimate that must fit `limits.maxCostUnitsPerRun`.

## Run engine — honest states

```
run:  queued -> running -> succeeded | failed | quota_exceeded | cancelled
      queued|running -> held_disabled   (kill-switch; resumable, not dropped)
      running -> waiting (delay step, resumeAt) -> running
step: pending -> running -> succeeded | failed | no_handler | quota_exceeded
      pending -> skipped (branch not taken / run ended) | waiting | cancelled
```

- Idempotency: `triggerRun` dedupes on `(tenant, workflow, idempotencyKey)`;
  same key + different payload = `IDEMPOTENCY_CONFLICT`. Handlers receive a
  stable step key `${runId}:${stepId}` so retries cannot double-apply at a
  handler that honours idempotency. Concurrent `executeRun` calls share one
  execution. Step output is capped at 64KB; attempts are recorded.
- Retry only on `retryable` errors / 408/429/5xx, with capped backoff.
  `onError` continue/goto/fail per step. Cancel is cooperative between steps
  (immediate for queued/held/waiting).
- Quota/cost caps (`quota.js`): per-tenant monthly runs/steps/cost-units plus
  concurrency, and per-run `maxStepsPerRun`/`maxCostUnitsPerRun`. Each action
  definition declares `costUnits`; charging is all-or-nothing and metered per
  attempted step (a failed attempt consumed resources — stated, not hidden).
  Quota failure means the step **never ran** (`quota_exceeded`).
- Delay parks the run as `waiting` with `resumeAt` instead of sleeping
  in-process; the host worker re-executes due runs.

## Webhooks

Header `t=<unix>,v1=<hmac-sha256 hex>` over `${t}.${rawBody}`, constant-time
verify, 300s freshness window. Inbound: `receiveWebhook` verifies against the
host-resolved secret and uses the event id as the idempotency key
(replay-safe). Outbound `send_webhook`: the engine signs
`{event, runId, stepId, data}` and hands `{url, headers, body}` to the host
transport handler; no transport/resolver = `no_handler`, nothing sent.

## Marketplace templates

`publishTemplate` snapshots a workflow, strips every `secretRef` into a named
`$secret:<name>` placeholder, requires BN **and** EN name/description,
category, integer minor-unit price, and a strictly newer version per
(author, slug). Review is `pending_review -> approved|rejected` by someone
other than the author. `installTemplate` requires approval, a secret mapping
for every placeholder, and — for paid templates — a host-verified
`paymentConfirmation` matching price/currency exactly; without it nothing is
installed (never fake-paid). Installs create a **draft** workflow the tenant
enables explicitly. Install count increments only on a real install.

## Kill-switch

Flags `module`, `executions`, `webhookInbound`, `marketplacePublishing`.
Executions off holds runs as `held_disabled` (including mid-run, between
steps); reads stay available; disabling requires actor + reason; changes are
audited. Nothing silently succeeds while disabled.

## Pieces

`definitions.js` catalogue + registry · `schema.js` config validation ·
`expressions.js` templates/conditions · `validation.js` builder graph ·
`engine.js` runs · `quota.js` caps · `webhook.js` signing/SSRF guard ·
`kill-switch.js` · `store.js` in-memory reference store · `service.js` facade.
Migration `migrations/0001_automation.sql` (+ down) mirrors the same states,
uniqueness, and tenant RLS; there is no code column and no secret-value column.

Honest limits: storage is in-memory here; scheduling (firing `schedule`
triggers), the worker loop for due `queued`/`waiting` runs, HTTP routes/auth,
DNS-rebinding checks in the outbound transport, and real payment verification
are the parent app's job. Nothing here claims a live scheduler, mailer, or
payment gateway.

Run: `node --test tests/*.test.js`

## PostgreSQL adapter (Wave 16)

`postgres-store.js` exports `PostgresAutomationStore` over the `packages/db` adapter port,
persisting tenant-scoped workflows/templates/installs/runs+steps (idempotent run creation), quota usage/limits, audit and current kill-switch flags (history is not stored in the existing schema). `hydrate()` loads a snapshot at boot into the existing
synchronous service; the write methods persist each record in the exact
shapes the service produces. Honest scope: this is the durable layer
beside the in-memory service, not yet a drop-in database-backed service —
wiring every mutation through to these writes (and the service/BYPASSRLS
connection for hydrate) is host/coordinator work. Tests
(`tests/postgres-store.test.js`) run the real `packages/db` adapter over a
recording fake pool; no live PostgreSQL has been exercised.
