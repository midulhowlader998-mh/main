/** Ops summary state + flow (Wave 28 Dev5).
 *
 * One read-only summary for platform operators: server readiness
 * gates (GET /health/ready) + module state (GET /health/modules),
 * behind the platform gate.
 *
 * Platform gate, exactly like kill-switch.js:
 *  - The viewer's own platform permissions are read first
 *    (GET /rbac/me/effective?scope=platform). Without
 *    platform.audit.read the phase is "forbidden" and NEITHER
 *    health endpoint is called — zero network beyond the
 *    permission read, no counts shown, nothing inferred.
 *  - The server is still the real gate (SEC-19): detail behind
 *    each readiness check and the module name lists are returned
 *    only to a verified ops caller. If the answer arrives in the
 *    public shape anyway (session not ops-verified server-side),
 *    detailLevel says "public" and the screen states the detail
 *    was withheld — it is never upgraded or guessed.
 *
 * Honesty rules:
 *  - ready is the server's boolean, cross-checked against every
 *    check's ok in the API client; a failing gate renders
 *    not-ready with the failing check names, never a green lie.
 *    503-with-body is that answer, not an error phase.
 *  - Module counts are counted from the records the server sent,
 *    cross-read against the catalog: a catalog module the server
 *    did not report is "not-reported", a reported name outside
 *    the catalog is named as unknown (drift made visible), and
 *    only a literal wired:true counts as wired (modules.js).
 *  - Partial failure stays partial: readiness failing to load
 *    does not hide a loaded module list and vice versa; each
 *    section carries its own verbatim error. Both failing is the
 *    error phase with nothing claimed.
 *  - Nothing here toggles or writes anything. Kill-switch stays
 *    its own gated screen; this summary only reads.
 */
import { MODULE_SLUGS, moduleState } from "./modules.js";
import { PLATFORM_AUDIT_READ } from "./kill-switch.js";

export { PLATFORM_AUDIT_READ };

export const OPS_SUMMARY_UNKNOWN = Object.freeze({
  // unknown|loading|ready|forbidden|error
  phase: "unknown",
  platformPermissions: null, // string[], null = unknown
  readiness: null, // { ready, checks, detailLevel } server answer
  readinessError: null, // verbatim; module section still stands
  modules: null, // { records: Map, total, summary } server answer
  modulesError: null, // verbatim; readiness section still stands
  error: null, // both sections failed / permission read failed
});

export function opsSummaryReducer(state, event) {
  switch (event?.type) {
    case "load-started":
      // A refresh keeps the previous answer standing until the
      // server answers again; first load stays honestly null.
      return { ...state, phase: "loading", error: null };
    case "permissions-ok":
      return { ...state, platformPermissions: event.permissions };
    case "forbidden":
      // No gate, no data: previously loaded sections are dropped
      // too — a revoked permission must not keep showing ops data.
      return { ...state, phase: "forbidden", readiness: null,
        readinessError: null, modules: null, modulesError: null,
        error: null };
    case "loaded": {
      const readiness = event.readiness ?? null;
      const modules = event.modules ?? null;
      return { ...state,
        phase: readiness === null && modules === null ? "error" : "ready",
        readiness, readinessError: event.readinessError ?? null,
        modules, modulesError: event.modulesError ?? null,
        error: readiness === null && modules === null
          ? (event.readinessError ?? event.modulesError ?? null) : null };
    }
    case "error":
      return { ...state, phase: "error", error: event.error ?? null };
    case "reset":
      return { ...OPS_SUMMARY_UNKNOWN };
    default:
      return state;
  }
}

/** platform.audit.read is the only signal that may offer the ops
 * summary (same permission the server uses for ops detail). */
export function canReadOpsSummary(platformPermissions) {
  return Array.isArray(platformPermissions)
    && platformPermissions.includes(PLATFORM_AUDIT_READ);
}

/** Load the ops summary behind the platform gate. Without
 * platform.audit.read: forbidden, zero health calls. With it:
 * readiness + modules are read; each section's failure is kept
 * verbatim beside the other section's real answer. */
export async function loadOpsSummary(api, state = OPS_SUMMARY_UNKNOWN) {
  let next = opsSummaryReducer(state, { type: "load-started" });
  let permissions;
  try {
    ({ permissions } = await api.platformPermissions());
  } catch (error) {
    return { state: opsSummaryReducer(next, { type: "error", error }),
      readiness: null, modules: null, error };
  }
  next = opsSummaryReducer(next, { type: "permissions-ok", permissions });
  if (!canReadOpsSummary(permissions)) {
    return { state: opsSummaryReducer(next, { type: "forbidden" }),
      readiness: null, modules: null, error: null };
  }
  const [readyResult, modulesResult] = await Promise.allSettled([
    api.opsReadiness(),
    api.modules(),
  ]);
  const readiness = readyResult.status === "fulfilled"
    ? readyResult.value : null;
  const modules = modulesResult.status === "fulfilled"
    ? modulesResult.value : null;
  const loaded = opsSummaryReducer(next, {
    type: "loaded", readiness, modules,
    readinessError: readyResult.status === "rejected"
      ? readyResult.reason : null,
    modulesError: modulesResult.status === "rejected"
      ? modulesResult.reason : null,
  });
  return { state: loaded, readiness, modules,
    error: loaded.phase === "error" ? loaded.error : null };
}

/** Counted view of a loaded summary. Every number is counted from
 * the server's own rows; null sections count as null (unknown),
 * never as zero. Module kinds follow modules.moduleState over
 * the catalog, so not-reported catalog modules and unknown
 * reported names are both visible instead of silently absorbed. */
export function opsSummaryCounts(state) {
  const readiness = state?.readiness ?? null;
  const modules = state?.modules ?? null;
  let moduleCounts = null;
  if (modules !== null) {
    const recordsState = { status: "ready", records: modules.records };
    const byKind = { wired: [], "not-wired": [], "load-failed": [],
      "not-reported": [] };
    for (const slug of MODULE_SLUGS) {
      byKind[moduleState(recordsState, slug).kind].push(slug);
    }
    const unknownNames = [...modules.records.keys()]
      .filter((name) => !MODULE_SLUGS.includes(name)).sort();
    moduleCounts = {
      reportedTotal: modules.total,
      catalogTotal: MODULE_SLUGS.length,
      wired: byKind.wired,
      notWired: byKind["not-wired"],
      loadFailed: byKind["load-failed"],
      notReported: byKind["not-reported"],
      unknownNames,
      summary: modules.summary ?? null,
    };
  }
  return {
    ready: readiness === null ? null : readiness.ready,
    checksTotal: readiness === null ? null : readiness.checks.length,
    checksOk: readiness === null ? null
      : readiness.checks.filter((c) => c.ok).length,
    failedChecks: readiness === null ? null
      : readiness.checks.filter((c) => !c.ok).map((c) => c.name),
    detailLevel: readiness === null ? null : readiness.detailLevel,
    modules: moduleCounts,
  };
}
