# AI module

Provider-injected AI core. No provider = loud `AI_PROVIDER_NOT_CONFIGURED`,
never a fabricated answer. Model catalogue/prices are operator config,
never invented in code. Includes: cheapest-adequate model routing, integer
micro-USD reserve/settle budget ledger (no silent overspend), prompt
injection detection, PII redaction (email/Luhn card/phone) before provider
calls, untrusted-content wrapping, Bangla/English tutor prompt builder
(socratic/explain/quiz), strict quiz-JSON validation, eval harness + gate.

Schema: `migrations/0001_ai.sql` (model catalogue with no seed rows,
per-user micro-USD budgets/reservations with a race-safe budget guard,
request metadata with no prompt/response text, eval history). HTTP is
wired (Wave 13 Dev4, `apps/api/src/server/ai-earning-wiring.js`):
`GET /api/v1/ai/status|usage`, `POST /api/v1/ai/complete|tutor`,
budget grants behind `platform.system.configure`. The default wired
app still has **no provider, no models and a 0 default budget**, so
calls answer 503 `AI_PROVIDER_NOT_CONFIGURED` until the host injects
`aiDeps { provider, models, defaultBudgetMicro }`. The ledger is in-memory until the host wires the PostgreSQL adapter below.
Run: `node --test tests/*.test.js`

## PostgreSQL adapter (Wave 16)

`postgres-store.js` exports `PostgresAiStore` over the `packages/db` adapter port,
persisting the model catalogue (no seed rows invented; empty catalogue hydrates to no router), micro-USD budgets/reservations with the DB budget guard, request metadata (prompt/response text refused before SQL) and eval history. `hydrate()` loads a snapshot at boot into the existing
synchronous service; the write methods persist each record in the exact
shapes the service produces. Honest scope: this is the durable layer
beside the in-memory service, not yet a drop-in database-backed service —
wiring every mutation through to these writes (and the service/BYPASSRLS
connection for hydrate) is host/coordinator work. Tests
(`tests/postgres-store.test.js`) run the real `packages/db` adapter over a
recording fake pool; no live PostgreSQL has been exercised.
