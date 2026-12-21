// Empty-state service (steps 361-365): classifies a list screen into
// exactly one honest state and resolves its bn+en template. The
// classification order is the honesty rule: an error is never shown
// as empty, a blocked dependency is never shown as empty, and a
// no-permission answer is byte-identical whether or not data exists
// behind it (no existence leak, no counts, no owner hints). Items
// are never invented: the payload always carries items: [] and
// demoData: false, and a non-empty list classifies as "ready".
// Registration is host-only; there is no write route.
import {
  CORE_TEMPLATES, CONTEXTS, EMPTY_STATES, validateTemplate,
} from "./registry.js";

export class EmptyStateError extends Error {
  constructor(code, details) {
    super(code);
    this.name = "EmptyStateError";
    this.code = code;
    if (details) this.details = details;
  }
}
const fail = (code, details) => { throw new EmptyStateError(code, details); };
const REQUEST_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;

export function createEmptyStateService({ extraTemplates = [], legacyTemplates = [] } = {}) {
  const byKey = new Map();
  const keyOf = (tenantId, context, state) =>
    `${tenantId ?? ""}|${context}|${state}`;
  for (const entry of CORE_TEMPLATES)
    byKey.set(keyOf(null, entry.context, entry.state), entry);
  // Legacy rows may be missing one locale; served with an honest
  // localeFallback flag, never blank and never silently.
  for (const entry of legacyTemplates) {
    if (entry && EMPTY_STATES.includes(entry.state) &&
        typeof entry.context === "string")
      byKey.set(keyOf(entry.tenantId ?? null, entry.context, entry.state), entry);
  }

  function register(entry) {
    const problems = validateTemplate(entry);
    if (problems.length) fail("VALIDATION_FAILED", { problems });
    const key = keyOf(entry.tenantId ?? null, entry.context, entry.state);
    if (byKey.has(key)) fail("DUPLICATE", { context: entry.context, state: entry.state });
    for (const locale of ["bn", "en"]) Object.freeze(entry.messages[locale]);
    Object.freeze(entry.messages);
    Object.freeze(entry.nextAction);
    byKey.set(key, Object.freeze(entry));
    return { context: entry.context, state: entry.state,
      tenantScoped: Boolean(entry.tenantId) };
  }
  for (const entry of extraTemplates) register(entry);

  function findTemplate(actor, context, state) {
    // Tenant override only for that tenant's own actor. Another
    // tenant receives the platform template exactly as if the
    // override did not exist -- its existence is not revealed.
    if (actor?.tenantId) {
      const own = byKey.get(keyOf(actor.tenantId, context, state));
      if (own) return own;
    }
    return byKey.get(keyOf(null, context, state)) ??
      byKey.get(keyOf(null, "generic_list", state));
  }

  function present(entry, { state, context, knownContext }) {
    const out = { bn: {}, en: {} };
    let fallback = false;
    for (const locale of ["bn", "en"]) {
      const other = locale === "bn" ? "en" : "bn";
      const m = entry.messages?.[locale]?.title
        ? entry.messages[locale] : entry.messages?.[other];
      if (!entry.messages?.[locale]?.title) fallback = true;
      out[locale] = {
        title: m?.title ?? "", message: m?.message ?? "",
        actionLabel: m?.actionLabel ?? "",
      };
    }
    return {
      state,
      context,
      knownContext,
      isEmpty: state === "empty" || state === "filtered_empty",
      items: [],          // never demo rows, never invented counts
      demoData: false,
      title: { bn: out.bn.title, en: out.en.title },
      message: { bn: out.bn.message, en: out.en.message },
      nextAction: {
        type: entry.nextAction?.type ?? "none",
        href: entry.nextAction?.href ?? null,
        label: { bn: out.bn.actionLabel, en: out.en.actionLabel },
      },
      ...(fallback ? { localeFallback: true } : {}),
    };
  }

  // Classify + resolve. Inputs are server-side facts from the host
  // (permission already checked, load outcome already known); this
  // service decides only what the screen may honestly claim.
  function resolve({
    actor, context, itemCount = 0, filterActive = false,
    permission = "granted", loadStatus = "ok", requestId,
  } = {}) {
    if (!actor?.accountId) fail("UNAUTHENTICATED");
    if (!["granted", "denied"].includes(permission)) fail("VALIDATION_FAILED");
    if (!["ok", "loading", "error", "blocked"].includes(loadStatus))
      fail("VALIDATION_FAILED");
    if (!Number.isInteger(itemCount) || itemCount < 0) fail("VALIDATION_FAILED");

    // 1. Error first: a failed load is never "empty".
    if (loadStatus === "error") {
      const body = present(findTemplate(actor, "generic_list", "error"),
        { state: "error", context: null, knownContext: false });
      if (typeof requestId === "string" && REQUEST_ID_RE.test(requestId))
        body.requestId = requestId;
      return body;
    }
    // 2. Blocked dependency/feature: unavailable, not empty.
    if (loadStatus === "blocked")
      return present(findTemplate(actor, "generic_list", "blocked"),
        { state: "blocked", context: null, knownContext: false });
    // 3. No permission: identical answer regardless of itemCount,
    //    context validity or tenant overrides. itemCount is not
    //    read past this point for this branch, by construction.
    if (permission === "denied")
      return present(byKey.get(keyOf(null, "generic_list", "no_permission")),
        { state: "no_permission", context: null, knownContext: false });
    // 4. Still loading: claim nothing about emptiness yet.
    if (loadStatus === "loading")
      return present(findTemplate(actor, "generic_list", "loading"),
        { state: "loading", context: null, knownContext: false });
    // 5. Real data present: not an empty state at all.
    if (itemCount > 0)
      return { state: "ready", context: CONTEXTS.includes(context) ? context : null,
        knownContext: CONTEXTS.includes(context), isEmpty: false,
        items: null, demoData: false, itemCount };
    // 6. Genuinely empty: filtered vs never-had-anything differ,
    //    because the next step differs (clear filter vs create).
    const knownContext = CONTEXTS.includes(context);
    const ctx = knownContext ? context : "generic_list";
    const state = filterActive ? "filtered_empty" : "empty";
    // Unknown context input is never echoed back.
    return present(findTemplate(actor, ctx, state),
      { state, context: knownContext ? ctx : null, knownContext });
  }

  // Honest placeholder for a card/section whose data source is not
  // connected yet: says so plainly instead of showing demo figures.
  function honestPlaceholder({ actor } = {}) {
    if (!actor?.accountId) fail("UNAUTHENTICATED");
    return present(findTemplate(actor, "dashboard_card", "empty"),
      { state: "empty", context: "dashboard_card", knownContext: true });
  }

  // Admin message list (spec: প্রশাসক বার্তার তালিকা দেখবে). Counts and
  // scope only -- raw tenant ids never leave through this surface.
  function catalogForAdmin(actor) {
    if (!actor?.accountId) fail("UNAUTHENTICATED");
    if (actor.role !== "platform_admin") fail("FORBIDDEN");
    const rows = [...byKey.values()].map((e) => ({
      context: e.context, state: e.state,
      tenantScoped: Boolean(e.tenantId),
      locales: ["bn", "en"].filter((l) => Boolean(e.messages?.[l]?.title)),
      nextActionType: e.nextAction?.type ?? "none",
    })).sort((a, b) =>
      `${a.context}/${a.state}`.localeCompare(`${b.context}/${b.state}`));
    return { count: rows.length, templates: rows };
  }

  return { register, resolve, honestPlaceholder, catalogForAdmin };
}
