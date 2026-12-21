import type { ReservedCategory } from "./catalog.ts";

/** The three entry points one joint service guards (steps 46-50). */
export type NameContext = "subdomain" | "handle" | "institution";

export const NAME_CONTEXTS: readonly NameContext[] = Object.freeze([
  "subdomain",
  "handle",
  "institution",
]);

export type VerdictStatus = "allowed" | "reserved" | "invalid" | "unavailable";

export type ReservedReason =
  | "exact"
  | "confusable"
  | "lookalike"
  | "critical_token"
  | "embedded_critical"
  | "infrastructure_pattern"
  | "all_numeric"
  | "punycode_label"
  | "authority_token"
  | "brand_token"
  | "dynamic";

/**
 * Internal verdict. `matched`/`category` are for server-side audit and
 * ops review only; the public view (routes) strips them so an
 * ops-added brand-protection target is never leaked to the checker.
 */
export interface NameVerdict {
  context: NameContext;
  status: VerdictStatus;
  /** Normalized form when the shape is valid, else null. */
  normalized: string | null;
  reason: ReservedReason | null;
  matched: string | null;
  category: ReservedCategory | "dynamic" | null;
  message: { en: string; bn: string } | null;
}

export interface PublicNameVerdict {
  context: NameContext;
  status: VerdictStatus;
  message: { en: string; bn: string } | null;
}

export interface DynamicReservedName {
  name: string;
  category: string;
  /** Empty means every context. */
  contexts: readonly NameContext[];
  addedBy: string;
  reason: string;
  addedAt: string;
}

export interface ReservedAuditRecord {
  id: string;
  at: string;
  actorId: string;
  action: "reserved.added" | "reserved.removed";
  name: string;
  detail: Record<string, unknown>;
}

/** Persistence port for ops-added names + audit. Static list is code. */
export interface ReservedNamesStore {
  listDynamic(): Promise<DynamicReservedName[]>;
  /**
   * Name + audit land together or not at all: a persisted name with
   * no audit record, or an audit record for a name never added, are
   * both unacceptable states.
   */
  addDynamicWithAudit(
    record: DynamicReservedName,
    audit: ReservedAuditRecord,
  ): Promise<void>;
  /** Returns false (and writes no audit) when the name was absent. */
  removeDynamicWithAudit(
    name: string,
    audit: ReservedAuditRecord,
  ): Promise<boolean>;
  listAudit(): Promise<ReservedAuditRecord[]>;
}

/**
 * Existing-name lookup for conflict reporting when ops adds a name.
 * Coordinator binds real slugs/handles/institution names; when the
 * port is absent the service reports "not_checked", never an empty
 * conflict list it did not actually verify.
 */
export type ListExistingNames = (
  context: NameContext,
) => Promise<readonly string[]> | readonly string[];

export interface AddReservedResult {
  name: string;
  duplicate: boolean;
  version: number;
  conflicts: { context: NameContext; name: string }[] | "not_checked";
}
