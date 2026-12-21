/**
 * Steps 96-100 — balance shared-wiring follow-up.
 *
 * The balance module passed QA/Security at module level
 * (docs/qa/steps-0096-0100-qa.md,
 * docs/security/steps-0096-0100-security.md; design
 * docs/architecture/steps-0096-0100-balance-design.md). What
 * remained was the shared wiring. This module is that wiring, as a
 * drop-in route table; it does not edit wiring.js / infra-wiring.js /
 * money-wiring.js itself — the coordinator mounts it there (exact
 * instructions below).
 *
 * COORDINATOR INSTRUCTIONS (mandatory, in order):
 *  1. Construct ONE instance, bound to the SAME WalletService the
 *     money wiring created (registerMoneyModules returns it as
 *     `wallet`): a second WalletService is a second store, and every
 *     balance read would honestly 404 against it.
 *       const balance96 = createBalanceWiring({
 *         walletService: money.wallet, // real instance, adapter path
 *         rbac,                        // same RBAC service as elsewhere
 *         membershipRole,              // (tenantId, accountId) -> role|null,
 *                                      // same re-read infra-wiring does
 *         snapshots,                   // BalanceSnapshotStore (see 4)
 *         onAlert: (alert) => auditLedger.append(...), // see 5
 *       });
 *     Alternatives: `ledger` (a direct LedgerBalancePort from the
 *     ledger team, no adapter needed) or a prebuilt balance
 *     `service` (alone — service-shaping deps with it fail at boot).
 *     Exactly one source; none or two throws TypeError at boot.
 *  2. Mount `balance96.routes` (app.registry.registerModule, name
 *     "balance") and add the three method+path -> permission entries
 *     exactly as exported in BALANCE_ROUTE_PERMISSIONS wherever the
 *     host keeps its permission table. The gates are EXISTING catalog
 *     codes (tenant.wallet.read / platform.wallet.operate), so no
 *     RBAC catalog change is needed: the module's colon permissions
 *     (balance:read / balance:ops) cannot gate server routes
 *     (permissions.js rejects colons), so this layer derives them
 *     per request from the caller's dotted grants — never from the
 *     request. Derivation (BALANCE_PERMISSION_DERIVATION):
 *       tenant.wallet.read      -> balance:read + wallet:read
 *       platform.wallet.operate -> balance:ops  + wallet:ops
 *     BOTH ops codes are required on the adapter path: balance:ops
 *     passes this module's gate, wallet:ops passes the ledger's own
 *     owner check — balance:ops alone answers 404 from the real
 *     WalletService (QA probe, steps-0096-0100-qa.md). An operator
 *     reading through the read route also needs tenant.wallet.read
 *     membership in the bound tenant (same rule as money-wiring:
 *     wallet records are tenant-scoped, ops included); verify and
 *     snapshot refresh need only platform.wallet.operate plus the
 *     bound tenant context.
 *  3. Pass `rbac` ({ effectivePermissions } and/or { can } /
 *     { explain }, the real service). Grants are then re-read fresh
 *     per request. Without it, derivation falls back to the exact
 *     dotted codes the auth verifier put on ctx.permissions
 *     (app.js, sanitized) — still session-derived, never body/query,
 *     but potentially staler than an RBAC re-read. With neither,
 *     nobody derives a colon permission and every route answers 403
 *     before the ledger port is touched: fail-closed, by design.
 *  4. Snapshot store: pass the PostgreSQL BalanceSnapshotStore once
 *     balance/migrations/0001 is sequenced and live-proven. With NO
 *     store, reads still work (ledger recompute is the truth) and
 *     snapshot refresh honestly answers 503
 *     snapshot_store_not_configured. InMemoryBalanceSnapshotStore is
 *     dev/test only, never production persistence.
 *  5. Alert sink: bind `onAlert` (or `alertSink`, a function or an
 *     object with record/append/alert) to the audit ledger. Alerts
 *     carry kind/tenant/wallet/field names only, never amounts. With
 *     no sink, alerts are dropped (alertSinkConfigured: false) but a
 *     mismatch still answers 409 with no amount shown; a throwing
 *     sink never masks or converts the mismatch (module behaviour).
 *  6. Remaining coordinator work, not claimed here: OpenAPI entries,
 *     PROGRESS-BANGLA.md, packages/db pg-proof migration-scope count
 *     41 -> 42, snapshot migration in sequence + live PostgreSQL
 *     proof, mobile presentation browser check.
 *
 * Routes (module table in balance/routes.ts, gates translated here):
 *  - GET  /api/v1/balance/wallets/:walletId                  tenant.wallet.read
 *  - GET  /api/v1/balance/wallets/:walletId/verify           platform.wallet.operate
 *  - POST /api/v1/balance/wallets/:walletId/snapshot/refresh platform.wallet.operate
 * Verify returns counts only (no amounts); refresh writes the
 * snapshot cache from the ledger recompute, never from a client
 * number. The table is built from the module's own balanceRoutes, so
 * a module route with no gate here — or a changed colon permission —
 * fails at boot instead of mounting ungated or mis-gated.
 *
 * Actor identity is the verified session only (ctx.accountId +
 * ctx.tenantId). Body/query fields naming an actor, tenant, owner or
 * permissions are never read and never forwarded. Another owner's,
 * another tenant's and a missing wallet all answer the same 404
 * BALANCE_NOT_FOUND (the port enforces it; a WALLET_NOT_FOUND racing
 * out of the adapter mid-read is translated to that same shape, so
 * the two modules' not-founds are indistinguishable). No session or
 * no bound tenant answers 401 before anything else; a supplied
 * membershipRole re-read answers 403 for a non-member before the
 * module is touched. Error details are allowlisted to
 * walletId/fields/field/reason: amounts never ride an error.
 *
 * Honest limits: no snapshot store and no alert sink are configured
 * by this file; both are coordinator bindings above. Customers 0,
 * revenue 0, pilot 0.
 */
import { HttpError } from "./errors.js";
import {
  BALANCE_PERMISSIONS, BalanceService, balanceRoutes,
  createWalletLedgerBalancePort,
} from "../modules/balance/index.ts";

/** Every balance route and its dotted gate; the coordinator mounts
 *  exactly these, so route-table drift is visible in one place. */
export const BALANCE_ROUTE_PERMISSIONS = Object.freeze({
  "GET /api/v1/balance/wallets/:walletId": "tenant.wallet.read",
  "GET /api/v1/balance/wallets/:walletId/verify": "platform.wallet.operate",
  "POST /api/v1/balance/wallets/:walletId/snapshot/refresh":
    "platform.wallet.operate",
});

/** Dotted catalog code -> module colon permissions it derives.
 *  platform.wallet.operate derives balance:ops AND wallet:ops: the
 *  adapter path needs both (QA probe — see header step 2). */
export const BALANCE_PERMISSION_DERIVATION = Object.freeze({
  "tenant.wallet.read": Object.freeze([
    BALANCE_PERMISSIONS.read, BALANCE_PERMISSIONS.walletRead]),
  "platform.wallet.operate": Object.freeze([
    BALANCE_PERMISSIONS.ops, BALANCE_PERMISSIONS.walletOps]),
});

/** Pure derivation: exact dotted grants in, colon permissions out.
 *  Unknown codes derive nothing; there are no wildcards. */
export function balanceColonPermissions(dotted) {
  const out = [];
  for (const code of Array.isArray(dotted) ? dotted : []) {
    for (const colon of BALANCE_PERMISSION_DERIVATION[code] ?? [])
      if (!out.includes(colon)) out.push(colon);
  }
  return out;
}

const BN_BY_STATUS = {
  400: "তথ্য ঠিকভাবে দেওয়া হয়নি",
  401: "প্রথমে লগইন করতে হবে",
  403: "এই কাজের অনুমতি আপনার নেই",
  404: "ওয়ালেট পাওয়া যায়নি।",
  409: "খাতার হিসাব মিলছে না, তাই ব্যালেন্স দেখানো হচ্ছে না।",
  413: "খতিয়ান এত বড় যে এই পথে পুনঃহিসাব করা যাচ্ছে না",
  503: "ব্যালেন্স সেবা বন্ধ আছে।",
};
const DETAIL_KEYS = ["walletId", "fields", "field", "reason"];

/** Translate a balance (or racing wallet) module error into the
 *  server HttpError. Details are allowlisted: amounts, entry data
 *  and provider internals never leave on an error. */
export function balanceWiringHttpError(err) {
  if (err instanceof HttpError) return err;
  if (err && typeof err.code === "string" && err.code) {
    // A wallet deleted/frozen out from under the adapter mid-read
    // must look exactly like the balance module's own not-found.
    if (err.code === "WALLET_NOT_FOUND")
      return new HttpError(404, "BALANCE_NOT_FOUND",
        "Wallet not found.", BN_BY_STATUS[404]);
    const status = err.status ?? err.statusCode ?? 400;
    const details = {};
    if (err.details && typeof err.details === "object") {
      for (const key of DETAIL_KEYS) {
        const value = err.details[key];
        if (typeof value === "string") details[key] = value;
        else if (key === "fields" && Array.isArray(value))
          details.fields = value.filter((f) => typeof f === "string");
      }
    }
    return new HttpError(status, err.code,
      String(err.message ?? err.code),
      err.messageBn ?? BN_BY_STATUS[status] ?? BN_BY_STATUS[400],
      Object.keys(details).length ? details : undefined);
  }
  return err;
}

function requireMethods(obj, methods, what) {
  for (const method of methods)
    if (typeof obj?.[method] !== "function")
      throw new TypeError(
        `createBalanceWiring needs ${what} (missing ${method})`);
}

/** onAlert / alertSink (function, or { record|append|alert }) -> fn|null. */
function normalizeAlertSink(deps) {
  const sink = deps.onAlert ?? deps.alertSink ?? null;
  if (sink === null) return null;
  if (typeof sink === "function") return sink;
  for (const method of ["record", "append", "alert"])
    if (typeof sink?.[method] === "function")
      return (alert) => sink[method](alert);
  throw new TypeError(
    "createBalanceWiring onAlert/alertSink must be a function or " +
    "an object with record/append/alert");
}

/**
 * Build the steps 96-100 balance wiring.
 * deps: { walletService | ledger | service, rbac?, membershipRole?,
 *         snapshots?, onAlert?|alertSink?, enabled?, maxEntries?,
 *         now? }
 * Exactly one ledger source: the real WalletService (adapter path),
 * a direct LedgerBalancePort, or a prebuilt BalanceService alone.
 * A present-but-malformed dep throws TypeError at construction: a
 * half-configured host fails at boot, never silently degrades.
 * Returns { routes, service, ledgerPort, alertSinkConfigured,
 * snapshotStoreConfigured, actorForCtx }.
 */
export function createBalanceWiring(deps = {}) {
  const sources = ["service", "ledger", "walletService"]
    .filter((key) => deps[key] !== undefined && deps[key] !== null);
  if (sources.length !== 1)
    throw new TypeError(
      "createBalanceWiring needs exactly one of deps.walletService " +
      "(real WalletService), deps.ledger (LedgerBalancePort) or " +
      `deps.service (prebuilt BalanceService); got ${sources.length}`);
  if (deps.rbac !== undefined && deps.rbac !== null &&
      typeof deps.rbac.effectivePermissions !== "function" &&
      typeof deps.rbac.can !== "function" &&
      typeof deps.rbac.explain !== "function")
    throw new TypeError(
      "createBalanceWiring deps.rbac must provide " +
      "effectivePermissions, can or explain");
  if (deps.membershipRole !== undefined && deps.membershipRole !== null &&
      typeof deps.membershipRole !== "function")
    throw new TypeError(
      "createBalanceWiring deps.membershipRole must be a function");
  if (deps.enabled !== undefined && typeof deps.enabled !== "boolean")
    throw new TypeError("createBalanceWiring deps.enabled must be boolean");
  if (deps.maxEntries !== undefined &&
      (!Number.isSafeInteger(deps.maxEntries) || deps.maxEntries < 1))
    throw new TypeError(
      "createBalanceWiring deps.maxEntries must be a positive integer");
  const onAlert = normalizeAlertSink(deps);
  if (deps.snapshots !== undefined && deps.snapshots !== null)
    requireMethods(deps.snapshots, ["get", "put"],
      "a snapshot store with get/put");

  let service;
  let ledgerPort = null;
  if (deps.service) {
    // A prebuilt service already carries its ledger/store/sink;
    // shaping deps beside it would be silently ignored, so refuse.
    for (const key of ["snapshots", "enabled", "maxEntries", "now"])
      if (deps[key] !== undefined)
        throw new TypeError(
          `createBalanceWiring: deps.${key} cannot reshape a ` +
          "prebuilt deps.service; configure the service itself");
    if (onAlert)
      throw new TypeError(
        "createBalanceWiring: onAlert/alertSink cannot be retrofitted " +
        "to a prebuilt deps.service; configure the service itself");
    requireMethods(deps.service,
      ["getBalance", "verifyBalance", "refreshSnapshot"],
      "a balance service");
    service = deps.service;
  } else {
    if (deps.walletService) {
      requireMethods(deps.walletService,
        ["getWallet", "getBalance", "getStatement"],
        "the real WalletService (public read methods)");
      // The adapter is the only coupling to the ledger module, and
      // its paging cap matches the service recompute cap.
      ledgerPort = createWalletLedgerBalancePort(deps.walletService,
        deps.maxEntries ? { maxEntries: deps.maxEntries } : {});
    } else {
      requireMethods(deps.ledger, ["readWalletLedger"],
        "a LedgerBalancePort");
      ledgerPort = deps.ledger;
    }
    service = new BalanceService({
      ledger: ledgerPort,
      snapshots: deps.snapshots ?? null,
      ...(deps.enabled !== undefined ? { enabled: deps.enabled } : {}),
      ...(deps.maxEntries ? { maxEntries: deps.maxEntries } : {}),
      ...(onAlert ? { onAlert } : {}),
      ...(deps.now ? { now: deps.now } : {}),
    });
  }

  const requireSession = (ctx) => {
    if (!ctx?.accountId || !ctx?.tenantId)
      throw new HttpError(401, "UNAUTHENTICATED",
        "authentication required", BN_BY_STATUS[401]);
    return { accountId: ctx.accountId, tenantId: ctx.tenantId };
  };
  const checkMembership = async (ctx) => {
    if (typeof deps.membershipRole !== "function") return;
    const role = await deps.membershipRole(ctx.tenantId, ctx.accountId);
    if (!role)
      throw new HttpError(403, "PERMISSION_DENIED",
        "this module requires membership of the bound tenant",
        "এই প্রতিষ্ঠানের সদস্য না হলে এই অংশ ব্যবহার করা যাবে না",
        { reason: "not_tenant_member" });
  };

  /** Dotted grants for this session: fresh RBAC re-read when wired,
   *  else the verifier's exact ctx.permissions list. A throwing
   *  RBAC source denies (empty grants), never waves through. */
  const dottedGrants = async (ctx) => {
    const rbac = deps.rbac;
    if (!rbac) return Array.isArray(ctx.permissions) ? ctx.permissions : [];
    try {
      if (typeof rbac.effectivePermissions === "function") {
        const [tenant, platform] = await Promise.all([
          rbac.effectivePermissions(ctx.accountId,
            { scope: "tenant", tenantId: ctx.tenantId }),
          rbac.effectivePermissions(ctx.accountId, { scope: "platform" }),
        ]);
        return [...(tenant ?? []), ...(platform ?? [])];
      }
      const granted = [];
      for (const code of Object.keys(BALANCE_PERMISSION_DERIVATION)) {
        const tenantId = code.startsWith("tenant.") ? ctx.tenantId : null;
        const decision = typeof rbac.explain === "function"
          ? await rbac.explain(ctx.accountId, code, { tenantId })
          : await rbac.can(ctx.accountId, code, { tenantId });
        if (decision === true || decision?.allowed === true)
          granted.push(code);
      }
      return granted;
    } catch {
      return [];
    }
  };

  /** Session actor for the balance module: identity from the
   *  verified session, colon permissions derived as above. Body/
   *  query identity or permission claims are never read. */
  const actorForCtx = async (ctx) => {
    requireSession(ctx);
    return {
      accountId: ctx.accountId,
      tenantId: ctx.tenantId,
      permissions: balanceColonPermissions(await dottedGrants(ctx)),
      requestId: typeof ctx.requestId === "string" ? ctx.requestId : "",
    };
  };

  // Build from the module's own route table: an unmapped module
  // route, or a colon permission that drifted from the gate's
  // meaning, fails at boot instead of mounting mis-gated.
  const EXPECTED_COLON = {
    "tenant.wallet.read": BALANCE_PERMISSIONS.read,
    "platform.wallet.operate": BALANCE_PERMISSIONS.ops,
  };
  const routes = balanceRoutes.map((moduleRoute) => {
    const key = `${moduleRoute.method} ${moduleRoute.pattern}`;
    const permission = BALANCE_ROUTE_PERMISSIONS[key];
    if (!permission)
      throw new TypeError(
        `wiring-steps-0096-0100: no gate declared for ${key}`);
    if (moduleRoute.permission !== EXPECTED_COLON[permission])
      throw new TypeError(
        `wiring-steps-0096-0100: gate ${permission} does not match ` +
        `module permission ${moduleRoute.permission} for ${key}`);
    return {
      method: moduleRoute.method,
      path: moduleRoute.pattern,
      permission,
      handler: async (ctx) => {
        requireSession(ctx);
        await checkMembership(ctx);
        const actor = await actorForCtx(ctx);
        try {
          const { status, data } = await moduleRoute.handler(service, {
            method: moduleRoute.method,
            path: moduleRoute.pattern,
            actor,
            query: {}, // query identity/permission claims never forwarded
          }, { walletId: ctx.params?.walletId ?? "" });
          return { status, body: data };
        } catch (err) {
          throw balanceWiringHttpError(err);
        }
      },
    };
  });
  if (routes.length !== Object.keys(BALANCE_ROUTE_PERMISSIONS).length)
    throw new TypeError(
      "wiring-steps-0096-0100: gate map and module route table differ");

  return {
    routes,
    service,
    ledgerPort,
    alertSinkConfigured: Boolean(onAlert),
    snapshotStoreConfigured: Boolean(deps.snapshots),
    actorForCtx,
  };
}
