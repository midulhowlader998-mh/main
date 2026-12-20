import { AiError } from "./errors.js";
/** Per-user AI spend budget in integer micro-USD: reserve -> settle/release. */
export class CostLedger {
  constructor({ defaultBudgetMicro }) {
    if (!Number.isInteger(defaultBudgetMicro) || defaultBudgetMicro < 0)
      throw new AiError("INVALID_BUDGET", "defaultBudgetMicro must be a non-negative integer");
    this.defaultBudgetMicro = defaultBudgetMicro;
    this.budgets = new Map(); this.spent = new Map(); this.reserved = new Map(); this.seq = 0;
  }
  setBudget(userId, micro) { this.budgets.set(userId, micro); }
  budgetOf(userId) { return this.budgets.get(userId) ?? this.defaultBudgetMicro; }
  usage(userId) {
    let held = 0;
    for (const r of this.reserved.values()) if (r.userId === userId) held += r.micro;
    return { budgetMicro: this.budgetOf(userId), spentMicro: this.spent.get(userId) ?? 0, reservedMicro: held };
  }
  reserve(userId, micro) {
    if (!Number.isInteger(micro) || micro < 0) throw new AiError("INVALID_AMOUNT", "micro must be a non-negative integer");
    const u = this.usage(userId);
    if (u.spentMicro + u.reservedMicro + micro > u.budgetMicro)
      throw new AiError("BUDGET_EXCEEDED", `AI budget exceeded for ${userId}`);
    const id = `res_${++this.seq}`;
    this.reserved.set(id, { userId, micro });
    return id;
  }
  settle(id, actualMicro) {
    const r = this.reserved.get(id);
    if (!r) throw new AiError("UNKNOWN_RESERVATION", id);
    if (!Number.isInteger(actualMicro) || actualMicro < 0) throw new AiError("INVALID_AMOUNT", "actualMicro invalid");
    this.reserved.delete(id);
    // Actual may exceed estimate only up to remaining budget; never silently overspend.
    const u = this.usage(r.userId);
    const charged = Math.min(actualMicro, Math.max(0, u.budgetMicro - u.spentMicro - u.reservedMicro));
    this.spent.set(r.userId, (this.spent.get(r.userId) ?? 0) + charged);
    return { chargedMicro: charged, capped: charged < actualMicro };
  }
  release(id) { this.reserved.delete(id); }
}
