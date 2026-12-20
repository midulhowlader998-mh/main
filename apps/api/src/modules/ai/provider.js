import { AiError } from "./errors.js";
import { detectInjection, redactPii } from "./guardrails.js";
/**
 * Provider is injected: { complete({model, system, prompt, task}) ->
 * {text, usageTokens} }. With no provider configured this FAILS LOUDLY
 * (AI_PROVIDER_NOT_CONFIGURED) — it never fabricates an answer.
 */
export class AiService {
  constructor({ provider = null, router, ledger, timeoutMs = 30000, blockOnInjection = true }) {
    this.provider = provider; this.router = router; this.ledger = ledger;
    this.timeoutMs = timeoutMs; this.blockOnInjection = blockOnInjection;
  }
  async complete({ userId, task, prompt, system = "", minQuality = 0, estTokens = 1000 }) {
    if (!this.provider || typeof this.provider.complete !== "function")
      throw new AiError("AI_PROVIDER_NOT_CONFIGURED", "No AI provider is configured; refusing to fabricate a response");
    if (!userId || typeof prompt !== "string" || !prompt.trim())
      throw new AiError("INVALID_REQUEST", "userId and non-empty prompt are required");
    const injection = detectInjection(prompt);
    if (injection.flagged && this.blockOnInjection)
      throw new AiError("PROMPT_INJECTION_SUSPECTED", `blocked: ${injection.reasons.join(",")}`);
    const { text: safePrompt, redactions } = redactPii(prompt);
    const model = this.router.choose({ task, minQuality, estTokens });
    const estimate = this.router.estimateCostMicro(model, estTokens);
    const reservation = this.ledger.reserve(userId, estimate);
    let timer;
    try {
      const res = await Promise.race([
        this.provider.complete({ model: model.id, system, prompt: safePrompt, task }),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new AiError("AI_TIMEOUT", `provider exceeded ${this.timeoutMs}ms`)), this.timeoutMs); }),
      ]);
      if (!res || typeof res.text !== "string" || !Number.isInteger(res.usageTokens) || res.usageTokens < 0)
        throw new AiError("AI_BAD_RESPONSE", "provider must return {text, usageTokens:int}");
      const actual = this.router.estimateCostMicro(model, res.usageTokens);
      const { chargedMicro, capped } = this.ledger.settle(reservation, actual);
      return { text: res.text, model: model.id, usageTokens: res.usageTokens, chargedMicro, capped, redactions };
    } catch (err) {
      this.ledger.release(reservation);
      if (err instanceof AiError) throw err;
      throw new AiError("AI_PROVIDER_ERROR", `provider failed: ${err?.message ?? err}`);
    } finally { clearTimeout(timer); }
  }
}
