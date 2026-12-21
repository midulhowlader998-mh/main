import {
  CATALOG_VERSION,
  RESERVED_CATEGORIES,
  RESERVED_NAMES,
  catalogIntegrityOk,
  type ReservedCategory,
} from "./catalog.ts";
import { checkName, foldName, normalizeDynamicName } from "./check.ts";
import { ReservedNamesError } from "./errors.ts";
import { InMemoryReservedNamesStore } from "./memory-store.ts";
import {
  NAME_CONTEXTS,
  type AddReservedResult,
  type DynamicReservedName,
  type ListExistingNames,
  type NameContext,
  type NameVerdict,
  type PublicNameVerdict,
  type ReservedNamesStore,
} from "./types.ts";

/**
 * ReservedNamesService (steps 46-50): the one joint validation
 * service for subdomain, handle and institution names.
 *
 * Fail-closed is the core rule: if the catalog integrity gate fails
 * (empty/truncated list), every verdict is "unavailable" and
 * assertAllowed throws 503 -- an empty list never releases all names.
 * The dynamic (ops-added) list is loaded from the store and cached;
 * add/remove write through the store first, then refresh the cache,
 * so a store failure cannot leave the cache claiming a name is
 * reserved (or freed) when persistence says otherwise.
 */

export interface ReservedNamesDeps {
  store?: ReservedNamesStore;
  listExistingNames?: ListExistingNames;
  now?: () => Date;
  /** Availability-check budget per actor per window (server config). */
  checkLimit?: number;
  checkWindowMs?: number;
  /**
   * Test seam for the fail-closed gate: inject a catalog to prove an
   * empty/truncated list approves nothing. Production omits this.
   */
  catalogOverride?: readonly string[];
}

const STATIC_SET = new Set(RESERVED_NAMES);
const CATEGORY_NAMES = new Set(Object.keys(RESERVED_CATEGORIES));

export class ReservedNamesService {
  private readonly store: ReservedNamesStore;
  private readonly listExistingNames: ListExistingNames | undefined;
  private readonly nowFn: () => Date;
  private readonly checkLimit: number;
  private readonly checkWindowMs: number;
  private readonly available: boolean;
  private dynamic: DynamicReservedName[] = [];
  private dynamicLoaded = false;
  private version = CATALOG_VERSION;
  private seq = 0;
  /** Serializes add/remove so parallel ops cannot duplicate cache/audit. */
  private mutationChain: Promise<unknown> = Promise.resolve();
  private readonly checkWindows = new Map<
    string,
    { windowStart: number; count: number }
  >();

  constructor(deps: ReservedNamesDeps = {}) {
    this.store = deps.store ?? new InMemoryReservedNamesStore();
    this.listExistingNames = deps.listExistingNames;
    this.nowFn = deps.now ?? (() => new Date());
    this.checkLimit = deps.checkLimit ?? 60;
    this.checkWindowMs = deps.checkWindowMs ?? 60_000;
    this.available = catalogIntegrityOk(deps.catalogOverride ?? RESERVED_NAMES);
  }

  /** Load the dynamic list from the store. Call once at boot. */
  async hydrate(): Promise<void> {
    this.dynamic = await this.store.listDynamic();
    this.dynamicLoaded = true;
  }

  private async ensureLoaded(): Promise<void> {
    if (!this.dynamicLoaded) await this.hydrate();
  }

  private unavailableVerdict(context: NameContext): NameVerdict {
    return {
      context,
      status: "unavailable",
      normalized: null,
      reason: null,
      matched: null,
      category: null,
      message: {
        en: "Name checking is temporarily unavailable. No name was approved.",
        bn: "নাম যাচাই সাময়িকভাবে বন্ধ আছে। কোনো নাম অনুমোদিত হয়নি।",
      },
    };
  }

  private assertContext(context: unknown): NameContext {
    if (
      typeof context !== "string" ||
      !(NAME_CONTEXTS as readonly string[]).includes(context)
    ) {
      throw new ReservedNamesError("VALIDATION_ERROR", { field: "context" });
    }
    return context as NameContext;
  }

  /**
   * Internal verdict (includes matched/category for audit/ops).
   * Never returns "allowed" when the catalog gate failed.
   */
  async check(context: NameContext, raw: unknown): Promise<NameVerdict> {
    const ctx = this.assertContext(context);
    if (!this.available) return this.unavailableVerdict(ctx);
    await this.ensureLoaded();
    return checkName(ctx, raw, this.dynamic);
  }

  /**
   * Gate for entry points: returns the normalized name or throws.
   * Coordinator wiring calls this from subdomain claim, handle
   * registration and institution create/rename alike.
   */
  async assertAllowed(context: NameContext, raw: unknown): Promise<string> {
    const verdict = await this.check(context, raw);
    if (verdict.status === "allowed" && verdict.normalized !== null) {
      return verdict.normalized;
    }
    if (verdict.status === "unavailable") {
      throw new ReservedNamesError("RESERVED_LIST_UNAVAILABLE", {
        field: context,
      });
    }
    if (verdict.status === "reserved") {
      throw new ReservedNamesError("NAME_RESERVED", { field: context });
    }
    throw new ReservedNamesError("VALIDATION_ERROR", { field: context });
  }

  /**
   * Public availability check: rate-limited per actor, and the reply
   * never carries the matched word or category, so ops-added
   * brand-protection targets are not leaked to whoever is probing.
   */
  async checkPublic(
    actorKey: string,
    context: NameContext,
    raw: unknown,
  ): Promise<PublicNameVerdict> {
    if (typeof actorKey !== "string" || actorKey.trim().length === 0) {
      throw new ReservedNamesError("VALIDATION_ERROR", { field: "actor" });
    }
    const now = this.nowFn().getTime();
    const window = this.checkWindows.get(actorKey);
    if (!window || now - window.windowStart >= this.checkWindowMs) {
      this.checkWindows.set(actorKey, { windowStart: now, count: 1 });
    } else if (window.count >= this.checkLimit) {
      throw new ReservedNamesError("RESERVED_RATE_LIMITED");
    } else {
      window.count += 1;
    }
    const verdict = await this.check(context, raw);
    return {
      context: verdict.context,
      status: verdict.status,
      message: verdict.message,
    };
  }

  /** Counts only; safe to show anyone. No name list leaves here. */
  snapshot(): {
    catalogVersion: number;
    version: number;
    staticCount: number;
    dynamicCount: number;
    categories: Record<string, number>;
    available: boolean;
  } {
    const categories: Record<string, number> = {};
    for (const [category, names] of Object.entries(RESERVED_CATEGORIES)) {
      categories[category] = names.length;
    }
    return {
      catalogVersion: CATALOG_VERSION,
      version: this.version,
      staticCount: RESERVED_NAMES.length,
      dynamicCount: this.dynamic.length,
      categories,
      available: this.available,
    };
  }

  /** Ops view of the dynamic list. Route layer enforces permission. */
  async listDynamic(): Promise<DynamicReservedName[]> {
    await this.ensureLoaded();
    return this.dynamic.map((r) => ({ ...r }));
  }

  async auditLog() {
    return this.store.listAudit();
  }

  private serialize<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.mutationChain.then(fn, fn);
    this.mutationChain = run.catch(() => undefined);
    return run;
  }

  private requireActorReason(
    by: unknown,
    reason: unknown,
  ): { by: string; reason: string } {
    if (typeof by !== "string" || by.trim().length === 0 || by.length > 200) {
      throw new ReservedNamesError("ACTOR_REQUIRED");
    }
    if (
      typeof reason !== "string" ||
      reason.trim().length === 0 ||
      reason.length > 500
    ) {
      throw new ReservedNamesError("REASON_REQUIRED");
    }
    return { by: by.trim(), reason: reason.trim() };
  }

  /**
   * Add an ops reserved name. Existing names that now match are
   * reported as conflicts for ops review across all three contexts;
   * they are never silently revoked. Without the existing-names port
   * the result honestly says "not_checked".
   */
  async addDynamic(input: {
    name: unknown;
    category?: unknown;
    contexts?: unknown;
    by: unknown;
    reason: unknown;
  }): Promise<AddReservedResult> {
    return this.serialize(() => this.addDynamicLocked(input));
  }

  private async addDynamicLocked(input: {
    name: unknown;
    category?: unknown;
    contexts?: unknown;
    by: unknown;
    reason: unknown;
  }): Promise<AddReservedResult> {
    const { by, reason } = this.requireActorReason(input.by, input.reason);
    const name = normalizeDynamicName(input.name);
    if (name === null) {
      throw new ReservedNamesError("VALIDATION_ERROR", { field: "name" });
    }
    const category =
      input.category === undefined ? "authority" : input.category;
    if (typeof category !== "string" || !CATEGORY_NAMES.has(category)) {
      throw new ReservedNamesError("VALIDATION_ERROR", { field: "category" });
    }
    let contexts: NameContext[] = [];
    if (input.contexts !== undefined) {
      if (!Array.isArray(input.contexts)) {
        throw new ReservedNamesError("VALIDATION_ERROR", { field: "contexts" });
      }
      contexts = [...new Set(input.contexts.map((c) => this.assertContext(c)))];
    }
    await this.ensureLoaded();
    const existing = this.dynamic.find((d) => d.name === name);
    if (existing || STATIC_SET.has(name)) {
      return {
        name,
        duplicate: true,
        version: this.version,
        conflicts: await this.findConflicts(name, contexts),
      };
    }
    const record: DynamicReservedName = {
      name,
      category: category as ReservedCategory,
      contexts,
      addedBy: by,
      reason,
      addedAt: this.nowFn().toISOString(),
    };
    await this.store.addDynamicWithAudit(record, {
      id: `rn_${++this.seq}`,
      at: record.addedAt,
      actorId: by,
      action: "reserved.added",
      name,
      detail: { reason, category, contexts },
    });
    this.dynamic = [...this.dynamic, record];
    this.version += 1;
    return {
      name,
      duplicate: false,
      version: this.version,
      conflicts: await this.findConflicts(name, contexts),
    };
  }

  /**
   * Remove an ops-added name. Built-in names can never be removed;
   * removal is audited and takes effect for new checks immediately.
   * Names refused while the entry existed stay refused history --
   * removal does not retroactively create anything.
   */
  async removeDynamic(input: {
    name: unknown;
    by: unknown;
    reason: unknown;
  }): Promise<{ name: string; version: number }> {
    return this.serialize(() => this.removeDynamicLocked(input));
  }

  private async removeDynamicLocked(input: {
    name: unknown;
    by: unknown;
    reason: unknown;
  }): Promise<{ name: string; version: number }> {
    const { by, reason } = this.requireActorReason(input.by, input.reason);
    const name = normalizeDynamicName(input.name);
    if (name === null) {
      throw new ReservedNamesError("VALIDATION_ERROR", { field: "name" });
    }
    if (STATIC_SET.has(name) || STATIC_SET.has(foldName(name))) {
      throw new ReservedNamesError("STATIC_NAME_NOT_REMOVABLE", { name });
    }
    await this.ensureLoaded();
    const removed = await this.store.removeDynamicWithAudit(name, {
      id: `rn_${++this.seq}`,
      at: this.nowFn().toISOString(),
      actorId: by,
      action: "reserved.removed",
      name,
      detail: { reason },
    });
    if (!removed) {
      throw new ReservedNamesError("DYNAMIC_NAME_NOT_FOUND", { name });
    }
    this.dynamic = this.dynamic.filter((d) => d.name !== name);
    this.version += 1;
    return { name, version: this.version };
  }

  private async findConflicts(
    addedName: string,
    contexts: readonly NameContext[],
  ): Promise<AddReservedResult["conflicts"]> {
    if (!this.listExistingNames) return "not_checked";
    const scope = contexts.length === 0 ? NAME_CONTEXTS : contexts;
    const probe: DynamicReservedName = {
      name: addedName,
      category: "authority",
      contexts,
      addedBy: "conflict-scan",
      reason: "conflict-scan",
      addedAt: this.nowFn().toISOString(),
    };
    const conflicts: { context: NameContext; name: string }[] = [];
    for (const context of scope) {
      const existing = await this.listExistingNames(context);
      for (const name of existing) {
        // Only names this addition newly refuses are its conflicts;
        // a name already reserved statically is not attributed to it.
        if (
          checkName(context, name, []).status !== "reserved" &&
          checkName(context, name, [probe]).status === "reserved"
        ) {
          conflicts.push({ context, name });
        }
      }
    }
    return conflicts;
  }
}
