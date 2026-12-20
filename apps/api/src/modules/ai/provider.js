import { AiError } from "./errors.js";
import { detectInjection, filterOutput, redactPii } from "./guardrails.js";
import { KillSwitch } from "./kill-switch.js";
/**
 * Provider is injected: { complete({model, system, prompt, task,
 * maxTokens, signal}) -> {text, usageTokens} }. With no provider
 * configured this FAILS LOUDLY (AI_PROVIDER_NOT_CONFIGURED) — it
 * never fabricates an answer.
 *
 * SEC-24 spend safety: the client never sets the reservation.
 * `estTokens` from a caller is treated only as a requested output
 * cap, clamped to [1, maxOutputTokens]; the reservation itself is
 * computed server-side from the actual prompt+system length plus
 * that output cap, and the cap is handed to the provider as
 * maxTokens. A caller asking for estTokens=1 therefore cannot
 * reserve almost nothing and run up uncharged provider cost — the
 * worst case is reserved before the call, and settle charges the
 * real usage (capped at budget, flagged when capped).
 *
 * Timeout aborts: the provider receives an AbortSignal that fires
 * at timeoutMs, so a hung call is cancelled instead of running (and
 * billing) in the background after Promise.race gives up.
 */
export const MAX_PROMPT_CHARS = 32_000;
export const DEFAULT_MAX_OUTPUT_TOKENS = 2048;

/** Conservative server-side input-token estimate (~3 chars/token). */
export function estimateInputTokens(...texts) {
  const chars = texts.reduce((n, t) => n + String(t ?? "").length, 0);
  return Math.max(1, Math.ceil(chars / 3));
}

export class AiService {
  constructor({
    provider = null, router, ledger, timeoutMs = 30000,
    blockOnInjection = true, maxOutputTokens = DEFAULT_MAX_OUTPUT_TOKENS,
    killSwitch = null,
  }) {
    this.provider = provider; this.router = router; this.ledger = ledger;
    this.killSwitch = killSwitch ?? new KillSwitch();
    this.timeoutMs = timeoutMs; this.blockOnInjection = blockOnInjection;
    this.maxOutputTokens = maxOutputTokens;
  }
  async complete({ userId, task, prompt, system = "", minQuality = 0, estTokens = null, maxOutputTokens = null }) {
    // Kill switch first: a disabled module must not reserve budget or
    // touch the provider, and must say so (MODULE_DISABLED -> 503).
    this.killSwitch.assertEnabled("completions");
    if (!this.provider || typeof this.provider.complete !== "function")
      throw new AiError("AI_PROVIDER_NOT_CONFIGURED", "No AI provider is configured; refusing to fabricate a response");
    if (!userId || typeof prompt !== "string" || !prompt.trim())
      throw new AiError("INVALID_REQUEST", "userId and non-empty prompt are required");
    if (prompt.length > MAX_PROMPT_CHARS || String(system).length > MAX_PROMPT_CHARS)
      throw new AiError("INVALID_REQUEST", `prompt/system must be at most ${MAX_PROMPT_CHARS} chars`);
    const injection = detectInjection(prompt);
    if (injection.flagged && this.blockOnInjection)
      throw new AiError("PROMPT_INJECTION_SUSPECTED", `blocked: ${injection.reasons.join(",")}`);
    const { text: safePrompt, redactions } = redactPii(prompt);
    // Caller influence is only a requested output cap, clamped.
    const requestedCap = maxOutputTokens ?? estTokens ?? this.maxOutputTokens;
    const outputCap = Math.min(
      this.maxOutputTokens,
      Math.max(1, Number.isInteger(requestedCap) ? requestedCap : this.maxOutputTokens),
    );
    const inputTokens = estimateInputTokens(system, safePrompt);
    const reserveTokens = inputTokens + outputCap;
    const model = this.router.choose({ task, minQuality, estTokens: reserveTokens });
    const estimate = this.router.estimateCostMicro(model, reserveTokens);
    const reservation = await this.ledger.reserve(userId, estimate);
    const controller = new AbortController();
    let timer;
    try {
      const res = await Promise.race([
        this.provider.complete({
          model: model.id, system, prompt: safePrompt, task,
          maxTokens: outputCap, signal: controller.signal,
        }),
        new Promise((_, reject) => {
          timer = setTimeout(() => {
            controller.abort();
            reject(new AiError("AI_TIMEOUT", `provider exceeded ${this.timeoutMs}ms`));
          }, this.timeoutMs);
        }),
      ]);
      if (!res || typeof res.text !== "string" || !Number.isInteger(res.usageTokens) || res.usageTokens < 0)
        throw new AiError("AI_BAD_RESPONSE", "provider must return {text, usageTokens:int}");
      const actual = this.router.estimateCostMicro(model, res.usageTokens);
      const { chargedMicro, capped } = await this.ledger.settle(reservation, actual);
      const filtered = filterOutput(res.text, { system });
      if (filtered.blocked)
        throw new AiError("AI_OUTPUT_BLOCKED", `provider output withheld: ${filtered.reason}`);
      return {
        text: filtered.text, model: model.id, usageTokens: res.usageTokens,
        chargedMicro, capped, redactions: redactions + filtered.redactions,
        reservedTokens: reserveTokens, maxOutputTokens: outputCap,
      };
    } catch (err) {
      // settle() already consumed the reservation on the output-block
      // path; release() of a settled id is a no-op in the ledger.
      try { await this.ledger.release(reservation); } catch { /* keep original error */ }
      if (err instanceof AiError) throw err;
      if (controller.signal.aborted)
        throw new AiError("AI_TIMEOUT", `provider exceeded ${this.timeoutMs}ms`);
      throw new AiError("AI_PROVIDER_ERROR", `provider failed: ${err?.message ?? err}`);
    } finally { clearTimeout(timer); }
  }
}
