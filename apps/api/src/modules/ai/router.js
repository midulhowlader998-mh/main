import { AiError } from "./errors.js";
/**
 * Model catalogue is INJECTED config (ids/prices are operator facts, never
 * invented here). Chooses the cheapest model meeting task+quality+context.
 * costPer1kMicro: integer micro-USD per 1k tokens.
 */
export function createRouter(models) {
  if (!Array.isArray(models) || models.length === 0) throw new AiError("NO_MODELS", "model catalogue is empty");
  for (const m of models) {
    if (!m.id || !Array.isArray(m.tasks) || !Number.isInteger(m.costPer1kMicro) || m.costPer1kMicro < 0
      || !(m.quality >= 0 && m.quality <= 100) || !Number.isInteger(m.contextTokens) || m.contextTokens <= 0)
      throw new AiError("INVALID_MODEL", `invalid model config: ${JSON.stringify(m)}`);
  }
  return Object.freeze({
    choose({ task, minQuality = 0, estTokens = 1000, maxCostPer1kMicro = Infinity }) {
      const candidates = models
        .filter((m) => m.tasks.includes(task) && m.quality >= minQuality
          && m.contextTokens >= estTokens && m.costPer1kMicro <= maxCostPer1kMicro)
        .sort((a, b) => a.costPer1kMicro - b.costPer1kMicro || b.quality - a.quality);
      if (!candidates.length) throw new AiError("NO_MODEL", `no model for task=${task} minQuality=${minQuality}`);
      return candidates[0];
    },
    estimateCostMicro(model, tokens) {
      if (!Number.isInteger(tokens) || tokens < 0) throw new AiError("INVALID_TOKENS", "tokens must be a non-negative integer");
      return Math.ceil((tokens / 1000) * model.costPer1kMicro);
    },
  });
}
