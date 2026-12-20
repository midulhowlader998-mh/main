# AI module

Provider-injected AI core. No provider = loud `AI_PROVIDER_NOT_CONFIGURED`,
never a fabricated answer. Model catalogue/prices are operator config,
never invented in code. Includes: cheapest-adequate model routing, integer
micro-USD reserve/settle budget ledger (no silent overspend), prompt
injection detection, PII redaction (email/Luhn card/phone) before provider
calls, untrusted-content wrapping, Bangla/English tutor prompt builder
(socratic/explain/quiz), strict quiz-JSON validation, eval harness + gate.

Parent wires a real provider + HTTP routes + persistent ledger.
Run: `node --test tests/*.test.js`
